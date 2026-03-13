// src/core/session-manager.ts
import { EventEmitter } from 'node:events';
import * as os from 'node:os';
import { Session, type SessionOptions } from './session.js';
import type { SessionInfo } from './types.js';

export interface SessionManagerOptions {
  maxSessions: number;
  getModel: () => string;
  getEffortArgs: () => string[];
  permissionMode?: string;
  extraArgs?: string[];
  chatSystemPrompt?: string;
}

const CHAT_CRASH_LIMIT = 3;
const CHAT_CRASH_WINDOW_MS = 60_000;

export class SessionManager extends EventEmitter {
  private sessions = new Map<number, Session>();
  private chatSession: Session | null = null;
  private chatCrashTimes: number[] = [];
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
      model: model ?? this.options.getModel(),
      permissionMode: this.options.permissionMode,
      extraArgs: [...(this.options.extraArgs ?? []), ...this.options.getEffortArgs()],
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

  getChatSession(): Session | null {
    return this.chatSession;
  }

  createChatSession(customPrompt?: string): Session {
    // Rate-limit respawning after crashes
    const now = Date.now();
    this.chatCrashTimes = this.chatCrashTimes.filter((t) => now - t < CHAT_CRASH_WINDOW_MS);
    if (this.chatCrashTimes.length >= CHAT_CRASH_LIMIT) {
      throw new Error('Chat session crashed too many times. Try again later.');
    }

    const id = this.nextId++;
    const session = new Session({
      id,
      cwd: os.homedir(),
      model: this.options.getModel(),
      // Always 'default' — chat bot needs Read/Write/Bash to manage memory files.
      // Intentionally ignores config permissionMode. Single-owner trust model.
      permissionMode: 'default',
      systemPrompt: customPrompt ?? this.options.chatSystemPrompt,
      extraArgs: this.options.getEffortArgs(),
    });

    session.start();
    this.chatSession = session;

    // Forward events
    for (const event of ['assistant-text', 'tool-use', 'result', 'crashed', 'exit', 'raw-event'] as const) {
      session.on(event, (data: unknown) => {
        this.emit(event, { sessionId: id, data });
      });
    }

    session.once('exit', (code) => {
      session.removeAllListeners();
      if (this.chatSession === session) {
        this.chatSession = null;
        if (code !== 0 && code !== null) {
          this.chatCrashTimes.push(Date.now());
        }
      }
    });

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
    const allSessions = [...this.sessions.values()];
    if (this.chatSession) allSessions.push(this.chatSession);

    // Wait up to 5s for graceful exit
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

    this.sessions.clear();
    this.activeSessionId = null;
    this.chatSession = null;
  }
}
