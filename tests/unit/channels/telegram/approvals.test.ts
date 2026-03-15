import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ApprovalManager, ApprovalCache } from '../../../../src/channels/telegram/approvals.js';

describe('ApprovalManager', () => {
  let mgr: ApprovalManager;

  beforeEach(() => {
    mgr = new ApprovalManager();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // ─── createToken ─────────────────────────────────────────────────────────────

  describe('createToken', () => {
    it('returns a string starting with "tok-"', () => {
      const token = mgr.createToken();
      expect(token).toMatch(/^tok-[0-9a-f]{16}$/);
    });

    it('generates unique tokens on successive calls', () => {
      const tokens = new Set(Array.from({ length: 100 }, () => mgr.createToken()));
      expect(tokens.size).toBe(100);
    });
  });

  // ─── add ─────────────────────────────────────────────────────────────────────

  describe('add', () => {
    it('stores an approval entry that can be retrieved', () => {
      mgr.add('tok-aaa', 'session-1', 'tool-x');
      const entry = mgr.get('tok-aaa');
      expect(entry).toBeDefined();
      expect(entry?.sessionId).toBe('session-1');
      expect(entry?.toolId).toBe('tool-x');
    });

    it('stores an expiresAt in the future', () => {
      const before = Date.now();
      mgr.add('tok-bbb', 'session-1', 'tool-x');
      const after = Date.now();
      const entry = mgr.get('tok-bbb');
      // TTL is 10 minutes = 600_000 ms
      expect(entry!.expiresAt).toBeGreaterThanOrEqual(before + 600_000);
      expect(entry!.expiresAt).toBeLessThanOrEqual(after + 600_000);
    });

    it('overwrites an existing entry with the same token', () => {
      mgr.add('tok-dup', 'session-1', 'tool-a');
      mgr.add('tok-dup', 'session-2', 'tool-b');
      const entry = mgr.get('tok-dup');
      expect(entry?.sessionId).toBe('session-2');
      expect(entry?.toolId).toBe('tool-b');
    });
  });

  // ─── get ──────────────────────────────────────────────────────────────────────

  describe('get', () => {
    it('returns undefined for a non-existent token', () => {
      expect(mgr.get('tok-nonexistent')).toBeUndefined();
    });

    it('returns the entry for a stored token', () => {
      mgr.add('tok-ccc', 'session-3', 'tool-y');
      expect(mgr.get('tok-ccc')).toMatchObject({ sessionId: 'session-3', toolId: 'tool-y' });
    });
  });

  // ─── delete ──────────────────────────────────────────────────────────────────

  describe('delete', () => {
    it('removes the entry for the given token', () => {
      mgr.add('tok-del', 'session-1', 'tool-z');
      mgr.delete('tok-del');
      expect(mgr.get('tok-del')).toBeUndefined();
    });

    it('is a no-op for a non-existent token', () => {
      expect(() => mgr.delete('tok-ghost')).not.toThrow();
    });

    it('does not affect other tokens', () => {
      mgr.add('tok-keep', 'session-1', 'tool-a');
      mgr.add('tok-remove', 'session-1', 'tool-b');
      mgr.delete('tok-remove');
      expect(mgr.get('tok-keep')).toBeDefined();
    });
  });

  // ─── deleteBySession ─────────────────────────────────────────────────────────

  describe('deleteBySession', () => {
    it('removes all entries belonging to the given session', () => {
      mgr.add('tok-s1a', 'session-A', 'tool-1');
      mgr.add('tok-s1b', 'session-A', 'tool-2');
      mgr.add('tok-s2a', 'session-B', 'tool-3');

      mgr.deleteBySession('session-A');

      expect(mgr.get('tok-s1a')).toBeUndefined();
      expect(mgr.get('tok-s1b')).toBeUndefined();
    });

    it('leaves entries from other sessions intact', () => {
      mgr.add('tok-s1a', 'session-A', 'tool-1');
      mgr.add('tok-s2a', 'session-B', 'tool-2');

      mgr.deleteBySession('session-A');

      expect(mgr.get('tok-s2a')).toBeDefined();
    });

    it('is a no-op when session has no entries', () => {
      mgr.add('tok-other', 'session-X', 'tool-1');
      expect(() => mgr.deleteBySession('session-nobody')).not.toThrow();
      expect(mgr.get('tok-other')).toBeDefined();
    });
  });

  // ─── deleteBySessionAndTool ───────────────────────────────────────────────────

  describe('deleteBySessionAndTool', () => {
    it('removes only the entry matching both sessionId and toolId', () => {
      mgr.add('tok-exact', 'session-C', 'tool-target');
      mgr.add('tok-same-session', 'session-C', 'tool-other');
      mgr.add('tok-same-tool', 'session-D', 'tool-target');

      mgr.deleteBySessionAndTool('session-C', 'tool-target');

      expect(mgr.get('tok-exact')).toBeUndefined();
      expect(mgr.get('tok-same-session')).toBeDefined();
      expect(mgr.get('tok-same-tool')).toBeDefined();
    });

    it('removes multiple tokens if both session and tool match', () => {
      mgr.add('tok-dup-1', 'session-E', 'tool-dup');
      mgr.add('tok-dup-2', 'session-E', 'tool-dup');

      mgr.deleteBySessionAndTool('session-E', 'tool-dup');

      expect(mgr.get('tok-dup-1')).toBeUndefined();
      expect(mgr.get('tok-dup-2')).toBeUndefined();
    });

    it('is a no-op when no entry matches', () => {
      mgr.add('tok-unrelated', 'session-F', 'tool-1');
      expect(() => mgr.deleteBySessionAndTool('session-F', 'tool-none')).not.toThrow();
      expect(mgr.get('tok-unrelated')).toBeDefined();
    });
  });

  // ─── getForSession ────────────────────────────────────────────────────────────

  describe('getForSession', () => {
    it('returns the entry when token was created for the given session', () => {
      mgr.add('tok-sess1', 'session-1', 'tool-a');
      const entry = mgr.getForSession('tok-sess1', 'session-1');
      expect(entry).toBeDefined();
      expect(entry?.sessionId).toBe('session-1');
      expect(entry?.toolId).toBe('tool-a');
    });

    it('returns undefined when the token belongs to a different session', () => {
      mgr.add('tok-sess2', 'session-1', 'tool-a');
      expect(mgr.getForSession('tok-sess2', 'session-2')).toBeUndefined();
    });

    it('returns undefined for a non-existent token regardless of sessionId', () => {
      expect(mgr.getForSession('tok-missing', 'session-1')).toBeUndefined();
    });

    it('does not remove the entry from storage on a failed session check', () => {
      mgr.add('tok-intact', 'session-1', 'tool-b');
      mgr.getForSession('tok-intact', 'session-wrong');
      expect(mgr.get('tok-intact')).toBeDefined();
    });
  });

  // ─── pruneExpired ─────────────────────────────────────────────────────────────

  describe('pruneExpired', () => {
    it('removes entries whose expiresAt is in the past', () => {
      vi.useFakeTimers();
      const now = Date.now();
      vi.setSystemTime(now);

      mgr.add('tok-old', 'session-G', 'tool-1');

      // Advance time past TTL (10 minutes)
      vi.setSystemTime(now + 10 * 60 * 1000 + 1);
      mgr.pruneExpired();

      expect(mgr.get('tok-old')).toBeUndefined();
    });

    it('keeps entries that have not yet expired', () => {
      vi.useFakeTimers();
      const now = Date.now();
      vi.setSystemTime(now);

      mgr.add('tok-fresh', 'session-H', 'tool-2');

      // Advance time but stay within TTL
      vi.setSystemTime(now + 5 * 60 * 1000);
      mgr.pruneExpired();

      expect(mgr.get('tok-fresh')).toBeDefined();
    });

    it('removes expired entries while keeping unexpired ones', () => {
      vi.useFakeTimers();
      const now = Date.now();
      vi.setSystemTime(now);

      mgr.add('tok-expired', 'session-I', 'tool-1');

      // Add a second entry later so it has a later expiresAt
      vi.setSystemTime(now + 6 * 60 * 1000);
      mgr.add('tok-live', 'session-I', 'tool-2');

      // Now advance past the first entry's expiry but not the second's
      vi.setSystemTime(now + 11 * 60 * 1000);
      mgr.pruneExpired();

      expect(mgr.get('tok-expired')).toBeUndefined();
      expect(mgr.get('tok-live')).toBeDefined();
    });

    it('does nothing on an empty map', () => {
      expect(() => mgr.pruneExpired()).not.toThrow();
    });

    it('removes an entry exactly at expiry boundary (expiresAt <= now)', () => {
      vi.useFakeTimers();
      const now = Date.now();
      vi.setSystemTime(now);

      mgr.add('tok-boundary', 'session-J', 'tool-1');
      const entry = mgr.get('tok-boundary')!;

      // Set time exactly to expiresAt
      vi.setSystemTime(entry.expiresAt);
      mgr.pruneExpired();

      expect(mgr.get('tok-boundary')).toBeUndefined();
    });
  });
});

describe('ApprovalCache', () => {
  let tmpDir: string;
  let cache: ApprovalCache;

  beforeEach(() => {
    vi.useRealTimers();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'approval-cache-test-'));
    cache = new ApprovalCache(tmpDir);
  });

  afterEach(() => {
    vi.useRealTimers();
    // Clean up temp dir
    try { fs.rmSync(tmpDir, { recursive: true }); } catch {}
  });

  // ─── check / set ─────────────────────────────────────────────────────────────

  describe('check', () => {
    it('returns null for unknown tool+command', () => {
      expect(cache.check('Bash', 'ls -la')).toBeNull();
    });

    it('returns true after set with allowed=true', () => {
      cache.set('Bash', 'ls -la', true);
      expect(cache.check('Bash', 'ls -la')).toBe(true);
    });

    it('returns false after set with allowed=false', () => {
      cache.set('Bash', 'rm -rf /', false);
      expect(cache.check('Bash', 'rm -rf /')).toBe(false);
    });

    it('treats tool+command as a compound key (both must match)', () => {
      cache.set('Bash', 'ls -la', true);
      expect(cache.check('Bash', 'ls -lb')).toBeNull();
      expect(cache.check('Read', 'ls -la')).toBeNull();
    });

    it('returns null for expired entry', () => {
      vi.useFakeTimers();
      const now = Date.now();
      vi.setSystemTime(now);
      cache.set('Bash', 'date', true);

      // Advance past 24h TTL
      vi.setSystemTime(now + 24 * 60 * 60 * 1000 + 1);
      expect(cache.check('Bash', 'date')).toBeNull();
    });
  });

  // ─── set ─────────────────────────────────────────────────────────────────────

  describe('set', () => {
    it('overwrites an existing entry', () => {
      cache.set('Bash', 'echo hi', true);
      cache.set('Bash', 'echo hi', false);
      expect(cache.check('Bash', 'echo hi')).toBe(false);
    });

    it('persists entries to disk', () => {
      cache.set('Bash', 'cat /etc/hosts', true);
      const cachePath = path.join(tmpDir, 'approval-cache.json');
      expect(fs.existsSync(cachePath)).toBe(true);
      const raw = JSON.parse(fs.readFileSync(cachePath, 'utf-8'));
      const keys = Object.keys(raw);
      expect(keys).toHaveLength(1);
      expect(raw[keys[0]].allowed).toBe(true);
    });
  });

  // ─── persistence ─────────────────────────────────────────────────────────────

  describe('persistence', () => {
    it('loads entries from an existing cache file on construction', () => {
      cache.set('Edit', '/some/file', true);
      // Create a new instance pointing at same dir — should load from disk
      const cache2 = new ApprovalCache(tmpDir);
      expect(cache2.check('Edit', '/some/file')).toBe(true);
    });

    it('ignores expired entries when loading from disk', () => {
      vi.useFakeTimers();
      const now = Date.now();
      vi.setSystemTime(now);
      cache.set('Bash', 'old-command', true);

      // Advance past TTL, then create a new instance
      vi.setSystemTime(now + 24 * 60 * 60 * 1000 + 1);
      const cache2 = new ApprovalCache(tmpDir);
      expect(cache2.check('Bash', 'old-command')).toBeNull();
    });

    it('starts with empty cache when file does not exist', () => {
      const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'approval-empty-'));
      try {
        const freshCache = new ApprovalCache(emptyDir);
        expect(freshCache.check('Bash', 'ls')).toBeNull();
      } finally {
        fs.rmSync(emptyDir, { recursive: true });
      }
    });
  });

  // ─── pruneExpired ─────────────────────────────────────────────────────────────

  describe('pruneExpired', () => {
    it('removes entries past their 24h TTL', () => {
      vi.useFakeTimers();
      const now = Date.now();
      vi.setSystemTime(now);
      cache.set('Bash', 'pwd', true);

      vi.setSystemTime(now + 24 * 60 * 60 * 1000 + 1);
      cache.pruneExpired();

      // check returns null because it was pruned from the in-memory map
      vi.setSystemTime(now); // reset so check's own expiry test doesn't interfere
      // re-check: entry is gone from map so check returns null directly
      vi.setSystemTime(now + 24 * 60 * 60 * 1000 + 1);
      expect(cache.check('Bash', 'pwd')).toBeNull();
    });

    it('keeps entries within TTL', () => {
      vi.useFakeTimers();
      const now = Date.now();
      vi.setSystemTime(now);
      cache.set('Read', '/path/to/file', true);

      vi.setSystemTime(now + 12 * 60 * 60 * 1000); // 12h
      cache.pruneExpired();
      expect(cache.check('Read', '/path/to/file')).toBe(true);
    });
  });
});
