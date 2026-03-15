// src/core/session-store.ts
import * as fs from 'node:fs';
import * as path from 'node:path';

export interface PersistedSession {
  id: number;
  label?: string;
  type: 'chat' | 'code';
  projectPath?: string;
  claudeSessionId: string; // UUID for --session-id recovery
  model: string;
  thinkingLevel?: string;
  createdAt: number;
  lastActiveAt: number;
  state: 'idle' | 'busy' | 'crashed';
  totalCostUsd: number;
  totalDurationMs: number;
}

export class SessionStore {
  private filePath: string;
  private dataDir: string;
  private sessions: Map<number, PersistedSession> = new Map();

  constructor(dataDir: string) {
    this.dataDir = dataDir;
    this.filePath = path.join(dataDir, 'sessions.json');
    this.load();
  }

  load(): PersistedSession[] {
    try {
      const raw = fs.readFileSync(this.filePath, 'utf-8');
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];

      this.sessions.clear();
      for (const item of parsed) {
        if (isValidPersistedSession(item)) {
          this.sessions.set(item.id, item);
        }
      }
    } catch (err) {
      if (err instanceof SyntaxError) {
        // corrupt JSON — start fresh
        this.sessions.clear();
        return [];
      }
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []; // file not yet created
      throw err;
    }
    return [...this.sessions.values()];
  }

  save(session: PersistedSession): void {
    this.sessions.set(session.id, { ...session });
    this.persist();
  }

  remove(sessionId: number): void {
    this.sessions.delete(sessionId);
    this.persist();
  }

  clear(): void {
    this.sessions.clear();
    this.persist();
  }

  getAll(): PersistedSession[] {
    return [...this.sessions.values()];
  }

  get(sessionId: number): PersistedSession | undefined {
    return this.sessions.get(sessionId);
  }

  private persist(): void {
    fs.mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });

    const data = JSON.stringify([...this.sessions.values()], null, 2);
    const tmpPath = this.filePath + '.tmp';

    // Atomic write: write to temp file then rename
    fs.writeFileSync(tmpPath, data, { encoding: 'utf-8', mode: 0o600 });
    try {
      fs.renameSync(tmpPath, this.filePath);
    } catch (err) {
      try { fs.unlinkSync(tmpPath); } catch { /* ignore cleanup errors */ }
      throw err;
    }
  }
}

function isValidPersistedSession(item: unknown): item is PersistedSession {
  if (typeof item !== 'object' || item === null) return false;
  const s = item as Record<string, unknown>;
  return (
    typeof s.id === 'number' &&
    typeof s.claudeSessionId === 'string' &&
    typeof s.model === 'string' &&
    typeof s.createdAt === 'number' &&
    typeof s.lastActiveAt === 'number' &&
    typeof s.totalCostUsd === 'number' &&
    typeof s.totalDurationMs === 'number' &&
    (s.type === 'chat' || s.type === 'code') &&
    (s.state === 'idle' || s.state === 'busy' || s.state === 'crashed')
  );
}
