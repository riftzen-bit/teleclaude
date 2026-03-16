// src/channels/telegram/approvals.ts
import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

const APPROVAL_TOKEN_TTL_MS = 10 * 60 * 1000;
const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const CACHE_FILENAME = 'approval-cache.json';

interface ApprovalEntry {
  sessionId: string;
  toolId: string;
  toolName: string;
  commandPattern: string;
  expiresAt: number;
}

interface CacheEntry {
  allowed: boolean;
  timestamp: number;
}

type CacheStore = Record<string, CacheEntry>;

export class ApprovalCache {
  private cache = new Map<string, CacheEntry>();
  private readonly cachePath: string;

  constructor(dataDir: string) {
    this.cachePath = path.join(dataDir, CACHE_FILENAME);
    this.load();
  }

  private load(): void {
    try {
      const raw = fs.readFileSync(this.cachePath, 'utf-8');
      const store = JSON.parse(raw) as CacheStore;
      const now = Date.now();
      for (const [key, entry] of Object.entries(store)) {
        if (entry.timestamp + CACHE_TTL_MS > now) {
          this.cache.set(key, entry);
        }
      }
    } catch {
      // File may not exist yet — start with empty cache
    }
  }

  private save(): void {
    this.pruneExpired();
    const store: CacheStore = {};
    for (const [key, entry] of this.cache.entries()) {
      store[key] = entry;
    }
    try {
      fs.writeFileSync(this.cachePath, JSON.stringify(store, null, 2), { mode: 0o600 });
    } catch {
      // Non-fatal — cache is still valid in memory
    }
  }

  private makeKey(toolName: string, commandPattern: string): string {
    return JSON.stringify([toolName, commandPattern]);
  }

  set(toolName: string, commandPattern: string, allowed: boolean): void {
    const key = this.makeKey(toolName, commandPattern);
    this.cache.set(key, { allowed, timestamp: Date.now() });
    this.save();
  }

  check(toolName: string, commandPattern: string): boolean | null {
    const key = this.makeKey(toolName, commandPattern);
    const entry = this.cache.get(key);
    if (!entry) return null;
    if (entry.timestamp + CACHE_TTL_MS <= Date.now()) {
      this.cache.delete(key);
      return null;
    }
    return entry.allowed;
  }

  pruneExpired(): void {
    const now = Date.now();
    for (const [key, entry] of this.cache.entries()) {
      if (entry.timestamp + CACHE_TTL_MS <= now) {
        this.cache.delete(key);
      }
    }
  }
}

export class ApprovalManager {
  private pendingApprovals = new Map<string, ApprovalEntry>();

  createToken(): string {
    return `tok-${randomBytes(8).toString('hex')}`;
  }

  pruneExpired(): void {
    const now = Date.now();
    for (const [token, entry] of this.pendingApprovals.entries()) {
      if (entry.expiresAt <= now) {
        this.pendingApprovals.delete(token);
      }
    }
  }

  add(token: string, sessionId: string, toolId: string, toolName = '', commandPattern = ''): void {
    this.pendingApprovals.set(token, {
      sessionId,
      toolId,
      toolName,
      commandPattern,
      expiresAt: Date.now() + APPROVAL_TOKEN_TTL_MS,
    });
  }

  get(token: string): ApprovalEntry | undefined {
    const entry = this.pendingApprovals.get(token);
    if (!entry) return undefined;
    if (entry.expiresAt <= Date.now()) {
      this.pendingApprovals.delete(token);
      return undefined;
    }
    return entry;
  }

  getForSession(token: string, sessionId: string): ApprovalEntry | undefined {
    const entry = this.get(token);
    if (!entry || entry.sessionId !== sessionId) return undefined;
    return entry;
  }

  delete(token: string): void {
    this.pendingApprovals.delete(token);
  }

  deleteBySessionAndTool(sessionId: string, toolId: string): void {
    for (const [token, entry] of this.pendingApprovals.entries()) {
      if (entry.sessionId === sessionId && entry.toolId === toolId) {
        this.pendingApprovals.delete(token);
      }
    }
  }

  deleteBySession(sessionId: string): void {
    for (const [token, entry] of this.pendingApprovals.entries()) {
      if (entry.sessionId === sessionId) {
        this.pendingApprovals.delete(token);
      }
    }
  }
}
