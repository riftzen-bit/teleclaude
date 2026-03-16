// src/core/session-manager.ts
import { EventEmitter } from 'node:events';
import * as os from 'node:os';
import * as path from 'node:path';
import { Session } from './session.js';
import type { ISessionManager, ResultEvent, SessionInfo } from './types.js';

export interface SessionManagerOptions {
  maxSessions: number;
  getModel: () => string;
  getEffortArgs: () => string[];
  permissionMode?: string;
  extraArgs?: string[];
  chatSystemPrompt?: string;
  autoRecoverChatSession?: boolean;
  chatRecoveryBaseDelayMs?: number;
  chatRecoveryMaxDelayMs?: number;
}

const CHAT_CRASH_LIMIT = 3;
const CHAT_CRASH_WINDOW_MS = 60_000;
const DEFAULT_CHAT_RECOVERY_BASE_DELAY_MS = 2000;
const DEFAULT_CHAT_RECOVERY_MAX_DELAY_MS = 30_000;

/**
 * Manages a pool of Claude Code sessions and one persistent chat session.
 * Re-emits all session events enriched with `{ sessionId, data }`.
 * Also emits: `chat-reset`, `chat-recovery-scheduled`, `chat-recovered`,
 * `chat-recovery-failed`, `session-auto-cleaned`.
 */
export class SessionManager extends EventEmitter implements ISessionManager {
  private sessions = new Map<number, Session>();
  private chatSession: Session | null = null;
  private chatCrashTimes: number[] = [];
  private chatRecoveryTimer: ReturnType<typeof setTimeout> | null = null;
  private chatRecoveryAttempt = 0;
  private isShuttingDown = false;
  private lastChatPrompt?: string;
  private activeSessionId: number | null = null;
  private nextId = 1;
  private options: SessionManagerOptions;

  // Cost tracking
  private sessionCosts = new Map<number, { totalCost: number; totalDuration: number; turnCount: number }>();
  private globalCost = { totalCost: 0, totalDuration: 0, turnCount: 0 };

  // Auto-cleanup
  private sessionLastActivity = new Map<number, number>();
  private cleanupInterval: ReturnType<typeof setInterval> | null = null;

  constructor(options: SessionManagerOptions) {
    super();
    this.setMaxListeners(20);
    this.options = options;
    this.startCleanupTimer();
  }

  /**
   * Create, start, and register a new session at `cwd`.
   * Throws if `maxSessions` is already reached.
   * Automatically becomes the active session if none exists.
   */
  createSession(cwd: string, model?: string, label?: string): Session {
    if (this.sessions.size >= this.options.maxSessions) {
      throw new Error(`Maximum sessions (${this.options.maxSessions}) reached. Kill a session first.`);
    }

    const id = this.nextId++;
    const session = new Session({
      id,
      cwd,
      model: model ?? this.options.getModel(),
      permissionMode: this.options.permissionMode,
      extraArgs: [...(this.options.extraArgs ?? []), ...this.options.getEffortArgs()],
      label: label ?? (path.basename(cwd) || undefined),
    });

    session.start();
    this.sessions.set(id, session);
    this.sessionLastActivity.set(id, Date.now());

    // Forward session events with session id
    for (const event of ['assistant-text', 'tool-use', 'permission-request', 'permission-timeout', 'prompt-timeout', 'result', 'crashed', 'exit', 'raw-event', 'stderr', 'parse-error'] as const) {
      session.on(event, (data: unknown) => {
        this.emit(event, { sessionId: id, data });
      });
    }

    // Update activity on streaming output and completed results
    session.on('assistant-text', () => {
      this.updateSessionActivity(id);
    });

    // Accumulate costs on result events
    session.on('result', (data: ResultEvent) => {
      this.updateSessionActivity(id);
      if (data?.total_cost_usd !== undefined) {
        const sessionCost = this.sessionCosts.get(id) ?? { totalCost: 0, totalDuration: 0, turnCount: 0 };
        sessionCost.totalCost += data.total_cost_usd;
        sessionCost.totalDuration += data.duration_ms ?? 0;
        sessionCost.turnCount += 1;
        this.sessionCosts.set(id, sessionCost);

        this.globalCost.totalCost += data.total_cost_usd;
        this.globalCost.totalDuration += data.duration_ms ?? 0;
        this.globalCost.turnCount += 1;
      }
    });

    // Auto-set as active if first session
    if (this.activeSessionId === null) {
      this.activeSessionId = id;
    }

    session.once('exit', () => {
      if (this.sessions.get(id) !== session) return;
      this.sessions.delete(id);
      this.sessionLastActivity.delete(id);
      this.sessionCosts.delete(id);

      if (this.activeSessionId === id) {
        const remaining = [...this.sessions.keys()];
        this.activeSessionId = remaining.length > 0 ? remaining[0] : null;
      }

      session.removeAllListeners();
    });

    return session;
  }

  getChatSession(): Session | null {
    return this.chatSession;
  }

  resetChatSession(): void {
    this.clearChatRecoveryTimer();
    this.chatRecoveryAttempt = 0;

    const session = this.chatSession;
    if (!session) return;

    this.emit('chat-reset', { sessionId: session.id, data: null });
    this.chatSession = null;

    session.kill();
  }

  /**
   * Create (or replace) the singleton chat session.
   * Unlike `createSession`, uses `$HOME` as cwd and supports auto-recovery after crashes.
   * Pass `resumeSessionId` to continue a previous Claude Code session.
   * Throws if the crash-rate limit has been exceeded.
   */
  createChatSession(customPrompt?: string, resumeSessionId?: string): Session {
    this.clearChatRecoveryTimer();
    if (customPrompt !== undefined) {
      this.lastChatPrompt = customPrompt;
    }

    // Rate-limit respawning after crashes
    const now = Date.now();
    this.chatCrashTimes = this.chatCrashTimes.filter((t) => now - t < CHAT_CRASH_WINDOW_MS);
    if (this.chatCrashTimes.length >= CHAT_CRASH_LIMIT) {
      throw new Error('Chat session crashed too many times. Try again later.');
    }

    const effectivePrompt = customPrompt ?? this.lastChatPrompt ?? this.options.chatSystemPrompt;

    const id = this.nextId++;
    const session = new Session({
      id,
      cwd: os.homedir(),
      model: this.options.getModel(),
      permissionMode: this.options.permissionMode ?? 'default',
      systemPrompt: effectivePrompt,
      extraArgs: [...(this.options.extraArgs ?? []), ...this.options.getEffortArgs()],
      sessionId: resumeSessionId,
    });

    session.start();
    this.chatSession = session;
    let crashed = false;

    // Forward events
    for (const event of ['assistant-text', 'tool-use', 'permission-request', 'permission-timeout', 'prompt-timeout', 'result', 'crashed', 'exit', 'raw-event', 'stderr', 'parse-error'] as const) {
      session.on(event, (data: unknown) => {
        this.emit(event, { sessionId: id, data });
      });
    }

    session.on('crashed', () => {
      crashed = true;
    });

    session.once('exit', (code, signal) => {
      session.removeAllListeners();
      if (this.chatSession === session) {
        this.chatSession = null;
        if (crashed) {
          this.chatCrashTimes.push(Date.now());
          this.scheduleChatRecovery(session.sessionUUID);
        } else {
          this.chatRecoveryAttempt = 0;
        }
      }
    });

    return session;
  }

  /** Return the currently active session, or `null` if none exist. */
  getActiveSession(): Session | null {
    if (this.activeSessionId === null) return null;
    return this.sessions.get(this.activeSessionId) ?? null;
  }

  /** Make session `id` the active session. Throws if the session does not exist. */
  switchSession(id: number): void {
    if (!this.sessions.has(id)) {
      throw new Error(`Session ${id} not found`);
    }
    this.activeSessionId = id;
  }

  getSession(id: number): Session | null {
    return this.sessions.get(id) ?? null;
  }

  killSession(id: number): void {
    const session = this.sessions.get(id);
    if (!session) throw new Error(`Session ${id} not found`);

    // Clean up state maps before killing — the once('exit') listener
    // registered in createSession guards against double-cleanup via
    // the `sessions.get(id) !== session` check.
    this.sessions.delete(id);
    this.sessionLastActivity.delete(id);
    this.sessionCosts.delete(id);

    // If killed the active session, switch to another
    if (this.activeSessionId === id) {
      const remaining = [...this.sessions.keys()];
      this.activeSessionId = remaining.length > 0 ? remaining[0] : null;
    }

    session.removeAllListeners();
    session.kill();
    this.emit('exit', { sessionId: id, data: null });
  }

  listSessions(): SessionInfo[] {
    return [...this.sessions.values()].map((s) => s.getInfo());
  }

  /** Accumulated cost/duration stats for a single session, or `undefined` if the session is unknown. */
  getSessionCost(sessionId: number): { totalCost: number; totalDuration: number; turnCount: number } | undefined {
    return this.sessionCosts.get(sessionId);
  }

  /** Accumulated cost/duration stats across all sessions since this manager was created. */
  getGlobalCost(): { totalCost: number; totalDuration: number; turnCount: number } {
    return { ...this.globalCost };
  }

  updateSessionActivity(sessionId: number): void {
    if (this.sessionLastActivity.has(sessionId)) {
      this.sessionLastActivity.set(sessionId, Date.now());
    }
  }

  /**
   * Gracefully stop all sessions (SIGINT), then SIGKILL after 5 s.
   * Clears all internal state including cost tracking and the cleanup timer.
   */
  async shutdownAll(): Promise<void> {
    this.isShuttingDown = true;
    this.clearChatRecoveryTimer();
    const allSessions = [...this.sessions.values()];
    if (this.chatSession) allSessions.push(this.chatSession);

    // Wait up to 5s for graceful exit
    try {
      await new Promise<void>((resolve) => {
        let remaining = allSessions.length;
        if (remaining === 0) {
          resolve();
          return;
        }

        const timeout = setTimeout(() => {
          for (const session of allSessions) {
            session.kill();
          }
          resolve();
        }, 5000);

        // Register listeners BEFORE sending SIGINT to avoid race
        for (const session of allSessions) {
          session.once('exit', () => {
            remaining--;
            if (remaining <= 0) {
              clearTimeout(timeout);
              resolve();
            }
          });
        }

        // Now send SIGINT to all sessions
        for (const session of allSessions) {
          session.stop();
        }
      });
    } finally {
      this.clearChatRecoveryTimer();
      this.stopCleanupTimer();
      this.sessions.clear();
      this.sessionLastActivity.clear();
      this.sessionCosts.clear();
      this.activeSessionId = null;
      this.chatSession = null;
      this.chatRecoveryAttempt = 0;
      this.isShuttingDown = false;
    }
  }

  private scheduleChatRecovery(resumeSessionId: string): void {
    if (this.options.autoRecoverChatSession === false) return;
    if (this.isShuttingDown) return;
    if (this.chatRecoveryTimer !== null) return;

    const now = Date.now();
    this.chatCrashTimes = this.chatCrashTimes.filter((t) => now - t < CHAT_CRASH_WINDOW_MS);
    if (this.chatCrashTimes.length >= CHAT_CRASH_LIMIT) {
      this.emit('chat-recovery-failed', {
        resumedSessionId: resumeSessionId,
        reason: 'crash-limit',
      });
      return;
    }

    const baseDelay = this.options.chatRecoveryBaseDelayMs ?? DEFAULT_CHAT_RECOVERY_BASE_DELAY_MS;
    const maxDelay = this.options.chatRecoveryMaxDelayMs ?? DEFAULT_CHAT_RECOVERY_MAX_DELAY_MS;
    const attempt = this.chatRecoveryAttempt + 1;
    const delayMs = Math.min(baseDelay * 2 ** (attempt - 1), maxDelay);
    this.chatRecoveryAttempt = attempt;

    this.emit('chat-recovery-scheduled', { resumedSessionId: resumeSessionId, attempt, delayMs });

    this.chatRecoveryTimer = setTimeout(() => {
      this.chatRecoveryTimer = null;
      try {
        const recovered = this.createChatSession(undefined, resumeSessionId);
        this.chatRecoveryAttempt = 0;
        this.emit('chat-recovered', {
          sessionId: recovered.id,
          resumedSessionId: resumeSessionId,
        });
      } catch (error) {
        this.emit('chat-recovery-failed', {
          resumedSessionId: resumeSessionId,
          attempt,
          reason: error instanceof Error ? error.message : String(error),
        });
      }
    }, delayMs);
  }

  private startCleanupTimer(): void {
    this.cleanupInterval = setInterval(() => this.cleanupIdleSessions(), 5 * 60 * 1000);
    this.cleanupInterval.unref();
  }

  private stopCleanupTimer(): void {
    if (this.cleanupInterval !== null) {
      clearInterval(this.cleanupInterval);
      this.cleanupInterval = null;
    }
  }

  private cleanupIdleSessions(): void {
    const maxIdleMs = 24 * 60 * 60 * 1000; // 24 hours
    const now = Date.now();
    for (const [id, lastActivity] of Array.from(this.sessionLastActivity)) {
      if (now - lastActivity > maxIdleMs) {
        const idleMs = now - lastActivity;
        try {
          this.killSession(id);
        } catch { continue; }
        this.emit('session-auto-cleaned', { sessionId: id, idleMs });
      }
    }
  }

  private clearChatRecoveryTimer(): void {
    if (this.chatRecoveryTimer !== null) {
      clearTimeout(this.chatRecoveryTimer);
      this.chatRecoveryTimer = null;
    }
  }
}
