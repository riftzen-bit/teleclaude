// src/core/session-manager.ts
import { EventEmitter } from 'node:events';
import { Session, type SessionOptions } from './session.js';
import type { SessionInfo } from './types.js';

export interface SessionManagerOptions {
  maxSessions: number;
  defaultModel: string;
  permissionMode?: string;
  extraArgs?: string[];
}

export class SessionManager extends EventEmitter {
  private sessions = new Map<number, Session>();
  private activeSessionId: number | null = null;
  private nextId = 1;
  private options: SessionManagerOptions;

  constructor(options: SessionManagerOptions) {
    super();
    this.options = options;
  }

  createSession(cwd: string, model?: string): Session {
    if (this.sessions.size >= this.options.maxSessions) {
      throw new Error(`Maximum sessions (${this.options.maxSessions}) reached. Kill a session first.`);
    }

    const id = this.nextId++;
    const session = new Session({
      id,
      cwd,
      model: model ?? this.options.defaultModel,
      permissionMode: this.options.permissionMode,
      extraArgs: this.options.extraArgs,
    });

    session.start();
    this.sessions.set(id, session);

    // Forward session events with session id
    for (const event of ['assistant-text', 'tool-use', 'result', 'crashed', 'exit', 'raw-event'] as const) {
      session.on(event, (data: unknown) => {
        this.emit(event, { sessionId: id, data });
      });
    }

    // Auto-set as active if first session
    if (this.activeSessionId === null) {
      this.activeSessionId = id;
    }

    return session;
  }

  getActiveSession(): Session | null {
    if (this.activeSessionId === null) return null;
    return this.sessions.get(this.activeSessionId) ?? null;
  }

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

    session.kill();
    session.removeAllListeners();
    this.sessions.delete(id);

    // If killed the active session, switch to another
    if (this.activeSessionId === id) {
      const remaining = [...this.sessions.keys()];
      this.activeSessionId = remaining.length > 0 ? remaining[0] : null;
    }
  }

  listSessions(): SessionInfo[] {
    return [...this.sessions.values()].map((s) => s.getInfo());
  }

  async shutdownAll(): Promise<void> {
    const sessions = [...this.sessions.values()];

    // Wait up to 5s for graceful exit
    await new Promise<void>((resolve) => {
      let remaining = sessions.length;
      if (remaining === 0) {
        resolve();
        return;
      }

      const timeout = setTimeout(() => {
        for (const session of sessions) {
          session.kill();
        }
        resolve();
      }, 5000);

      // Register listeners BEFORE sending SIGINT to avoid race
      for (const session of sessions) {
        session.once('exit', () => {
          remaining--;
          if (remaining <= 0) {
            clearTimeout(timeout);
            resolve();
          }
        });
      }

      // Now send SIGINT to all sessions
      for (const session of sessions) {
        session.stop();
      }
    });

    this.sessions.clear();
    this.activeSessionId = null;
  }
}
