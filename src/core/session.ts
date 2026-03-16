// src/core/session.ts
import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { StreamParser } from './stream-parser.js';
import {
  SessionState,
  type PermissionRequest,
  type PermissionTimeoutEvent,
  type SessionInfo,
  type SessionStateType,
  type ToolUseContent,
  type UserMessageContent,
  isAssistantEvent,
  isRateLimitEvent,
  isResultEvent,
  isSystemEvent,
} from './types.js';

const PERMISSION_REQUEST_HEURISTIC_MS = 2000;
const DEFAULT_APPROVAL_TIMEOUT_MS = 5 * 60 * 1000;
const DEFAULT_PROMPT_TIMEOUT_MS = 5 * 60 * 1000;
const HEURISTIC_PERMISSION_TOOLS = new Set(['Bash', 'Create', 'Edit', 'MultiEdit', 'NotebookEdit', 'Write']);

export interface SessionOptions {
  id: number;
  cwd: string;
  model: string;
  permissionMode?: string;
  extraArgs?: string[];
  sessionId?: string; // for resume
  /** Built from user profile fields (sanitized on input). Single-owner trust model. */
  systemPrompt?: string;
  label?: string;
  approvalTimeoutMs?: number;
  promptTimeoutMs?: number;
}

/**
 * Wraps a single `claude` child process.
 * Emits: `assistant-text`, `tool-use`, `permission-request`, `permission-timeout`,
 * `prompt-timeout`, `result`, `raw-event`, `crashed`, `exit`, `stderr`, `parse-error`.
 */
export class Session extends EventEmitter {
  readonly id: number;
  readonly cwd: string;
  readonly model: string;
  readonly sessionUUID: string;
  readonly createdAt = new Date();
  readonly label?: string;

  private process: ChildProcess | null = null;
  private parser: StreamParser;
  private _state: SessionStateType = SessionState.Idle;
  private permissionMode: string;
  private extraArgs: string[];
  private systemPrompt?: string;
  private approvalTimeoutMs: number;
  private promptTimeoutMs: number;
  private permissionDetectTimer: ReturnType<typeof setTimeout> | null = null;
  private approvalTimeoutTimer: ReturnType<typeof setTimeout> | null = null;
  private promptTimeoutTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingPermission: PermissionRequest | null = null;
  private expectedStop = false;
  private _killed = false;
  private sendingPermission = false;

  constructor(options: SessionOptions) {
    super();
    this.id = options.id;
    this.cwd = options.cwd;
    this.model = options.model;
    this.sessionUUID = options.sessionId ?? randomUUID();
    this.permissionMode = options.permissionMode ?? 'default';
    this.extraArgs = options.extraArgs ?? [];
    this.systemPrompt = options.systemPrompt;
    this.label = options.label;
    this.approvalTimeoutMs = options.approvalTimeoutMs ?? DEFAULT_APPROVAL_TIMEOUT_MS;
    this.promptTimeoutMs = options.promptTimeoutMs ?? DEFAULT_PROMPT_TIMEOUT_MS;
    this.parser = new StreamParser({ filterHooks: true });
    this.setupParserListeners();
  }

  get state(): SessionStateType {
    return this._state;
  }

  /** Spawn the Claude Code process at `cwd`. Emits `exit` (and `crashed` if unexpected) on termination. */
  start(): void {
    const { TELEGRAM_BOT_TOKEN: _telegramBotToken, ...childEnv } = process.env;
    const args = [
      '-p',
      '--output-format', 'stream-json',
      '--input-format', 'stream-json',
      '--include-partial-messages',
      '--verbose',
      '--model', this.model,
      '--session-id', this.sessionUUID,
      '--permission-mode', this.permissionMode,
      ...(this.systemPrompt ? ['--append-system-prompt', this.systemPrompt] : []),
      ...this.extraArgs,
    ];

    this.process = spawn('claude', args, {
      cwd: this.cwd,
      env: {
        ...childEnv,
        CLAUDECODE: '',
        TELECLAUDE: '1', // Hooks can check this to skip TeleClaude sessions
        // Explicitly forward TMUX so Claude Code can dispatch to Gemini via tmux panes.
        ...(process.env.TMUX ? { TMUX: process.env.TMUX } : {}),
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    this.process.on('error', () => {
      // Guard: if exit already fired (process is null), skip
      if (!this.process) return;
      this._state = SessionState.Crashed;
      this.clearPermissionState();
      this.clearPromptTimeoutTimer();
      this.process = null;
      this.emit('crashed', -1);
      this.emit('exit', -1, null);
    });

    this.process.stdout?.on('data', (data: Buffer) => {
      this.parser.feed(data.toString());
    });

    this.process.stderr?.on('data', (data: Buffer) => {
      this.emit('stderr', data.toString());
    });

    this.process.stdin?.on('error', () => {
      // EPIPE is expected when child dies - handled by exit event
    });

    this.process.on('exit', (code, signal) => {
      // Guard: if error handler already cleaned up, skip
      if (!this.process) return;
      this.clearPermissionState();
      this.clearPromptTimeoutTimer();
      this.process = null;
      const expectedStop = this.expectedStop;
      this.expectedStop = false;
      const crashedUnexpectedly = !expectedStop && (signal !== null || (code !== 0 && code !== null));
      if (!this._killed && crashedUnexpectedly) {
        this._state = SessionState.Crashed;
        this.emit('crashed', code ?? -1);
      } else if (!this._killed) {
        this._state = SessionState.Idle;
      }
      this.emit('exit', code, signal);
    });
  }

  /** Send a plain-text prompt. Throws if the session is busy or not started. */
  sendPrompt(prompt: string): void {
    this.sendUserMessage(prompt);
  }

  sendUserMessage(content: UserMessageContent): void {
    if (!this.process?.stdin) {
      throw new Error('Session not started');
    }
    if (
      this._state === SessionState.Busy
      || this._state === SessionState.WaitingApproval
      || this._state === SessionState.TimedOut
    ) {
      throw new Error('Session is busy. Use /stop to cancel or wait for completion.');
    }
    this.clearPermissionState();
    const message = JSON.stringify({
      type: 'user',
      message: { role: 'user', content },
    });
    this.process.stdin.write(message + '\n');
    this._state = SessionState.Busy;
    this.startPromptTimeout();
  }


  /**
   * Forward a raw JSON permission-response string to the Claude process.
   * Call only while the session is in `waiting-approval` state.
   * Returns `false` if there is no pending permission or a concurrent call is in progress.
   */
  sendPermissionResponse(response: string): boolean {
    if (!this.process?.stdin) {
      throw new Error('Session not started');
    }

    if (this.sendingPermission) return false;
    this.sendingPermission = true;
    try {
      if (!this.pendingPermission || this._state !== SessionState.WaitingApproval) {
        return false;
      }

      const responseId = this.extractPermissionResponseId(response);
      if (responseId && responseId !== this.pendingPermission.id) {
        this.emit('parse-error', new Error(`Permission response id mismatch: expected ${this.pendingPermission.id}, got ${responseId}`));
        return false;
      }

      this.process.stdin.write(response + '\n');
      this.clearPermissionState();
      this._state = SessionState.Busy;
      this.startPromptTimeout();
      return true;
    } finally {
      this.sendingPermission = false;
    }
  }

  /** Send SIGINT for a graceful shutdown; the process may flush remaining output before exiting. */
  stop(): void {
    this.clearPermissionState();
    this.clearPromptTimeoutTimer();
    this.expectedStop = true;
    this.process?.kill('SIGINT');
  }

  /** Send SIGKILL for immediate termination; no `crashed` event is emitted. Use when `stop()` is insufficient. */
  kill(): void {
    this.clearPermissionState();
    this.clearPromptTimeoutTimer();
    this.expectedStop = false;
    this._killed = true;
    this.process?.kill('SIGKILL');
    this._state = SessionState.Idle;
  }

  getInfo(): SessionInfo {
    return {
      id: this.id,
      sessionId: this.sessionUUID,
      cwd: this.cwd,
      state: this._state,
      model: this.model,
      createdAt: this.createdAt,
      label: this.label,
    };
  }

  private setupParserListeners(): void {
    this.parser.on('event', (event) => {
      if (isAssistantEvent(event)) {
        this.touchPromptTimeout();
        const text = this.parser.extractText(event);
        if (text) this.emit('assistant-text', text);

        const tools = this.parser.extractToolUse(event);
        for (const tool of tools) {
          this.emit('tool-use', tool);
          this.schedulePermissionRequest(tool);
        }
      } else if (isSystemEvent(event)) {
        this.touchPromptTimeout();
        this.handleSystemPermissionEvent(event);
      } else if (isRateLimitEvent(event)) {
        this.touchPromptTimeout();
      } else if (isResultEvent(event)) {
        this.clearPermissionState();
        this.clearPromptTimeoutTimer();
        this._state = SessionState.Idle;
        this.emit('result', event);
      }

      this.emit('raw-event', event);
    });

    this.parser.on('error', (err) => {
      this.emit('parse-error', err);
    });
  }

  private schedulePermissionRequest(tool: ToolUseContent): void {
    if (this.permissionMode !== 'default' && this.permissionMode !== 'plan') return;
    if (!HEURISTIC_PERMISSION_TOOLS.has(tool.name)) return;
    if (this.permissionDetectTimer !== null || this.pendingPermission !== null) return;

    this.permissionDetectTimer = setTimeout(() => {
      if (this._state !== SessionState.Busy) return;
      if (this.pendingPermission?.id === tool.id) return;

      const request: PermissionRequest = {
        id: tool.id,
        tool,
        sessionId: this.id,
        source: 'heuristic',
      };

      this.pendingPermission = request;
      this._state = SessionState.WaitingApproval;
      this.clearPromptTimeoutTimer();
      this.emit('permission-request', request);
      this.startApprovalTimeout();
    }, PERMISSION_REQUEST_HEURISTIC_MS);
  }

  private handleSystemPermissionEvent(event: { subtype?: string; [key: string]: unknown }): void {
    const subtype = typeof event.subtype === 'string' ? event.subtype : '';
    if (!/permission|approval/i.test(subtype)) return;

    const toolId = this.extractToolId(event) ?? this.pendingPermission?.id;
    if (!toolId) return;

    const toolName = this.extractToolName(event) ?? this.pendingPermission?.tool.name ?? 'Unknown';
    const input = this.extractToolInput(event) ?? this.pendingPermission?.tool.input ?? {};
    const tool: ToolUseContent = { type: 'tool_use', id: toolId, name: toolName, input };

    this.clearPermissionDetectTimer();
    if (this.pendingPermission?.id === toolId && this._state === SessionState.WaitingApproval) {
      this.pendingPermission = {
        ...this.pendingPermission,
        tool,
        source: 'system',
        subtype,
      };
      return;
    }

    const request: PermissionRequest = {
      id: toolId,
      tool,
      sessionId: this.id,
      source: 'system',
      subtype,
    };

    this.pendingPermission = request;
    this._state = SessionState.WaitingApproval;
    this.clearPromptTimeoutTimer();
    this.emit('permission-request', request);
    this.startApprovalTimeout();
  }

  private extractToolId(event: { [key: string]: unknown }): string | null {
    const candidates = [
      event.id,
      event.tool_id,
      event.toolId,
      event.permission_id,
      event.permissionId,
      event.tool_use_id,
      event.toolUseId,
    ];
    for (const value of candidates) {
      if (typeof value === 'string' && value.trim()) return value;
    }
    return null;
  }

  private extractToolName(event: { [key: string]: unknown }): string | null {
    const candidates = [event.tool_name, event.toolName, event.name];
    for (const value of candidates) {
      if (typeof value === 'string' && value.trim()) return value;
    }
    return null;
  }

  private extractToolInput(event: { [key: string]: unknown }): Record<string, unknown> | null {
    const candidates = [event.input, event.tool_input, event.toolInput];
    for (const value of candidates) {
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        return value as Record<string, unknown>;
      }
    }
    return null;
  }

  private extractPermissionResponseId(response: string): string | null {
    try {
      const parsed = JSON.parse(response) as {
        permission_response?: { id?: unknown };
      };
      const id = parsed?.permission_response?.id;
      return typeof id === 'string' && id.trim() ? id : null;
    } catch {
      return null;
    }
  }

  private startApprovalTimeout(): void {
    this.clearApprovalTimeoutTimer();
    if (!this.pendingPermission || this.approvalTimeoutMs <= 0) return;

    this.approvalTimeoutTimer = setTimeout(() => {
      if (!this.pendingPermission) return;
      const request = this.pendingPermission;
      const resolution: PermissionTimeoutEvent = {
        ...request,
        allowed: false,
      };

      this.sendRawPermissionDecision(request.id, resolution.allowed);
      this.clearPermissionState();
      this._state = SessionState.Busy;
      this.startPromptTimeout();
      this.emit('permission-timeout', resolution);
    }, this.approvalTimeoutMs);
  }

  private sendRawPermissionDecision(toolId: string, allowed: boolean): void {
    if (!this.process?.stdin) return;
    const payload = JSON.stringify({
      type: 'permission_response',
      permission_response: { id: toolId, allowed },
    });
    this.process.stdin.write(payload + '\n');
  }

  private clearPermissionDetectTimer(): void {
    if (this.permissionDetectTimer !== null) {
      clearTimeout(this.permissionDetectTimer);
      this.permissionDetectTimer = null;
    }
  }

  private clearApprovalTimeoutTimer(): void {
    if (this.approvalTimeoutTimer !== null) {
      clearTimeout(this.approvalTimeoutTimer);
      this.approvalTimeoutTimer = null;
    }
  }

  private clearPermissionState(): void {
    this.clearPermissionDetectTimer();
    this.clearApprovalTimeoutTimer();
    this.pendingPermission = null;
  }

  private startPromptTimeout(): void {
    this.clearPromptTimeoutTimer();
    if (this.promptTimeoutMs <= 0) return;

    this.promptTimeoutTimer = setTimeout(() => {
      if (this._state !== SessionState.Busy) return;
      this._state = SessionState.TimedOut;
      this.emit('prompt-timeout', {
        sessionId: this.id,
        timeoutMs: this.promptTimeoutMs,
      });
    }, this.promptTimeoutMs);
  }

  private touchPromptTimeout(): void {
    if (this._state === SessionState.Busy || this._state === SessionState.TimedOut) {
      this._state = SessionState.Busy;
      this.startPromptTimeout();
    }
  }

  private clearPromptTimeoutTimer(): void {
    if (this.promptTimeoutTimer !== null) {
      clearTimeout(this.promptTimeoutTimer);
      this.promptTimeoutTimer = null;
    }
  }
}
