// tests/unit/core/session-store.test.ts
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { SessionStore, type PersistedSession } from '../../../src/core/session-store.js';
import * as fs from 'node:fs';

vi.mock('node:fs');

const DATA_DIR = '/tmp/.teleclaude-test';
const FILE_PATH = `${DATA_DIR}/sessions.json`;
const TMP_PATH = `${FILE_PATH}.tmp`;

function makeSession(overrides: Partial<PersistedSession> = {}): PersistedSession {
  return {
    id: 1,
    type: 'code',
    projectPath: '/home/user/project',
    claudeSessionId: 'uuid-1234',
    model: 'sonnet',
    createdAt: 1000,
    lastActiveAt: 2000,
    state: 'idle',
    totalCostUsd: 0,
    totalDurationMs: 0,
    ...overrides,
  };
}

describe('SessionStore', () => {
  beforeEach(() => {
    vi.mocked(fs.mkdirSync).mockReturnValue(undefined);
    vi.mocked(fs.writeFileSync).mockReturnValue(undefined);
    vi.mocked(fs.renameSync).mockReturnValue(undefined);
    // Default: file does not exist → readFileSync throws ENOENT
    const enoent = Object.assign(new Error('ENOENT: no such file or directory'), { code: 'ENOENT' });
    vi.mocked(fs.readFileSync).mockImplementation(() => { throw enoent; });
  });

  afterEach(() => {
    vi.resetAllMocks();
  });

  describe('constructor / load', () => {
    it('returns empty array when file does not exist', () => {
      // beforeEach already sets readFileSync to throw ENOENT
      const store = new SessionStore(DATA_DIR);
      expect(store.getAll()).toEqual([]);
    });

    it('loads sessions from existing file', () => {
      const session = makeSession();
      vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify([session]));

      const store = new SessionStore(DATA_DIR);
      expect(store.getAll()).toHaveLength(1);
      expect(store.getAll()[0].id).toBe(1);
    });

    it('returns empty array and does not throw on corrupt JSON', () => {
      vi.mocked(fs.readFileSync).mockReturnValue('{ this is not json }');

      const store = new SessionStore(DATA_DIR);
      expect(store.getAll()).toEqual([]);
    });

    it('returns empty array when file contains non-array JSON', () => {
      vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({ not: 'an array' }));

      const store = new SessionStore(DATA_DIR);
      expect(store.getAll()).toEqual([]);
    });

    it('silently skips invalid session entries', () => {
      const valid = makeSession({ id: 1 });
      const invalid = { id: 2, missing: 'fields' };
      vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify([valid, invalid]));

      const store = new SessionStore(DATA_DIR);
      expect(store.getAll()).toHaveLength(1);
      expect(store.getAll()[0].id).toBe(1);
    });

    it('rethrows real I/O errors (not SyntaxError)', () => {
      const eacces = Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
      vi.mocked(fs.readFileSync).mockImplementation(() => { throw eacces; });

      expect(() => new SessionStore(DATA_DIR)).toThrow('EACCES');
    });
  });

  describe('save', () => {
    it('stores a session in memory', () => {
      const store = new SessionStore(DATA_DIR);
      store.save(makeSession({ id: 1 }));

      expect(store.get(1)).toBeDefined();
      expect(store.get(1)?.claudeSessionId).toBe('uuid-1234');
    });

    it('overwrites existing session with same id', () => {
      const store = new SessionStore(DATA_DIR);
      store.save(makeSession({ id: 1, model: 'sonnet' }));
      store.save(makeSession({ id: 1, model: 'opus' }));

      expect(store.getAll()).toHaveLength(1);
      expect(store.get(1)?.model).toBe('opus');
    });

    it('performs atomic write via temp file then rename', () => {
      const store = new SessionStore(DATA_DIR);
      store.save(makeSession());

      expect(fs.writeFileSync).toHaveBeenCalledWith(
        TMP_PATH,
        expect.any(String),
        expect.objectContaining({ encoding: 'utf-8' }),
      );
      expect(fs.renameSync).toHaveBeenCalledWith(TMP_PATH, FILE_PATH);
    });

    it('writes sessions as JSON array', () => {
      const store = new SessionStore(DATA_DIR);
      store.save(makeSession({ id: 1 }));
      store.save(makeSession({ id: 2, claudeSessionId: 'uuid-5678' }));

      const written = vi.mocked(fs.writeFileSync).mock.calls.at(-1)?.[1] as string;
      const parsed = JSON.parse(written);
      expect(Array.isArray(parsed)).toBe(true);
      expect(parsed).toHaveLength(2);
    });

    it('ensures data directory exists on write', () => {
      const store = new SessionStore(DATA_DIR);
      store.save(makeSession());

      expect(fs.mkdirSync).toHaveBeenCalledWith(
        DATA_DIR,
        expect.objectContaining({ recursive: true }),
      );
    });

    it('makes a defensive copy so external mutation does not affect store', () => {
      const store = new SessionStore(DATA_DIR);
      const session = makeSession({ id: 1, model: 'sonnet' });
      store.save(session);

      session.model = 'mutated';
      expect(store.get(1)?.model).toBe('sonnet');
    });
  });

  describe('remove', () => {
    it('removes session from memory', () => {
      const store = new SessionStore(DATA_DIR);
      store.save(makeSession({ id: 1 }));
      store.remove(1);

      expect(store.get(1)).toBeUndefined();
      expect(store.getAll()).toHaveLength(0);
    });

    it('is a no-op when session does not exist', () => {
      const store = new SessionStore(DATA_DIR);
      expect(() => store.remove(99)).not.toThrow();
    });

    it('persists the removal to disk', () => {
      const store = new SessionStore(DATA_DIR);
      store.save(makeSession({ id: 1 }));
      vi.mocked(fs.writeFileSync).mockClear();

      store.remove(1);
      expect(fs.writeFileSync).toHaveBeenCalled();
    });
  });

  describe('clear', () => {
    it('removes all sessions from memory', () => {
      const store = new SessionStore(DATA_DIR);
      store.save(makeSession({ id: 1 }));
      store.save(makeSession({ id: 2, claudeSessionId: 'uuid-2' }));
      store.clear();

      expect(store.getAll()).toHaveLength(0);
    });

    it('persists empty array to disk', () => {
      const store = new SessionStore(DATA_DIR);
      store.save(makeSession({ id: 1 }));
      vi.mocked(fs.writeFileSync).mockClear();

      store.clear();
      const written = vi.mocked(fs.writeFileSync).mock.calls.at(-1)?.[1] as string;
      expect(JSON.parse(written)).toEqual([]);
    });
  });

  describe('get', () => {
    it('returns undefined for unknown id', () => {
      const store = new SessionStore(DATA_DIR);
      expect(store.get(99)).toBeUndefined();
    });

    it('returns session by id', () => {
      const store = new SessionStore(DATA_DIR);
      store.save(makeSession({ id: 42, claudeSessionId: 'special-uuid' }));

      expect(store.get(42)?.claudeSessionId).toBe('special-uuid');
    });
  });
});
