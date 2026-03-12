// src/core/session.ts
import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { StreamParser } from './stream-parser.js';
import {
  SessionState,
  type SessionInfo,
  type SessionStateType,
  isAssistantEvent,
  isResultEvent,
} from './types.js';

export interface SessionOptions {
  id: number;
  cwd: string;
  model: string;
  permissionMode?: string;
  extraArgs?: string[];
  sessionId?: string; // for resume
  /** Built from user profile fields (sanitized on input). Single-owner trust model. */
  systemPrompt?: string;
}

export class Session extends EventEmitter {
  readonly id: number;
  readonly cwd: string;
  readonly model: string;
  readonly sessionUUID: string;
  readonly createdAt = new Date();

  private process: ChildProcess | null = null;
  private parser: StreamParser;
  private _state: SessionStateType = SessionState.Idle;
  private permissionMode: string;
  private extraArgs: string[];
  private systemPrompt?: string;
  private _killed = false;

  constructor(options: SessionOptions) {
    super();
    this.id = options.id;
    this.cwd = options.cwd;
    this.model = options.model;
    this.sessionUUID = options.sessionId ?? randomUUID();
    this.permissionMode = options.permissionMode ?? 'default';
    this.extraArgs = options.extraArgs ?? [];
    this.systemPrompt = options.systemPrompt;
    this.parser = new StreamParser({ filterHooks: true });
    this.setupParserListeners();
  }

  get state(): SessionStateType {
    return this._state;
  }

  start(): void {
    const args = [
      '-p',
      '--output-format', 'stream-json',
      '--input-format', 'stream-json',
      '--verbose',
      '--model', this.model,
      '--session-id', this.sessionUUID,
      '--permission-mode', this.permissionMode,
      ...(this.systemPrompt ? ['--system-prompt', this.systemPrompt] : []),
      ...this.extraArgs,
    ];

    this.process = spawn('claude', args, {
      cwd: this.cwd,
      env: { ...process.env, CLAUDECODE: '' },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    this.process.stdout?.on('data', (data: Buffer) => {
      this.parser.feed(data.toString());
    });

    this.process.stderr?.on('data', (data: Buffer) => {
      this.emit('stderr', data.toString());
    });

    this.process.on('exit', (code, _signal) => {
      if (!this._killed && code !== 0 && code !== null) {
        this._state = SessionState.Crashed;
        this.emit('crashed', code);
      } else if (!this._killed) {
        this._state = SessionState.Idle;
      }
      this.emit('exit', code);
    });
  }

  sendPrompt(prompt: string): void {
    if (!this.process?.stdin) {
      throw new Error('Session not started');
    }
    if (this._state === SessionState.Busy) {
      throw new Error('Session is busy. Use /stop to cancel or wait for completion.');
    }
    const message = JSON.stringify({
      type: 'user',
      message: { role: 'user', content: prompt },
    });
    this.process.stdin.write(message + '\n');
    this._state = SessionState.Busy;
  }

  sendPermissionResponse(response: string): void {
    if (!this.process?.stdin) {
      throw new Error('Session not started');
    }
    this.process.stdin.write(response + '\n');
  }

  stop(): void {
    this.process?.kill('SIGINT');
  }

  kill(): void {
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
    };
  }

  private setupParserListeners(): void {
    this.parser.on('event', (event) => {
      if (isAssistantEvent(event)) {
        const text = this.parser.extractText(event);
        if (text) this.emit('assistant-text', text);

        const tools = this.parser.extractToolUse(event);
        for (const tool of tools) {
          this.emit('tool-use', tool);
        }
      } else if (isResultEvent(event)) {
        this._state = SessionState.Idle;
        this.emit('result', event);
      }

      this.emit('raw-event', event);
    });

    this.parser.on('error', (err) => {
      this.emit('parse-error', err);
    });
  }
}
