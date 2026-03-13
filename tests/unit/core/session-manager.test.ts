// tests/unit/core/session-manager.test.ts
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SessionManager } from '../../../src/core/session-manager.js';

// Mock Session class
vi.mock('../../../src/core/session.js', () => {
  const { EventEmitter } = require('node:events');
  class MockSession extends EventEmitter {
    id: number;
    cwd: string;
    model: string;
    permissionMode: string;
    extraArgs: string[];
    state = 'idle';
    sessionUUID = 'mock-uuid';
    createdAt = new Date();

    constructor(opts: any) {
      super();
      this.id = opts.id;
      this.cwd = opts.cwd;
      this.model = opts.model;
      this.permissionMode = opts.permissionMode ?? 'default';
      this.extraArgs = opts.extraArgs ?? [];
    }
    start() {}
    stop() { this.state = 'idle'; queueMicrotask(() => this.emit('exit', 0)); }
    kill() { this.state = 'idle'; }
    sendPrompt(p: string) { this.state = 'busy'; }
    getInfo() {
      return { id: this.id, sessionId: this.sessionUUID, cwd: this.cwd, state: this.state, model: this.model, createdAt: this.createdAt };
    }
  }
  return { Session: MockSession };
});

describe('SessionManager', () => {
  let manager: SessionManager;

  beforeEach(() => {
    manager = new SessionManager({ maxSessions: 3, getModel: () => 'sonnet', getEffortArgs: () => [] });
  });

  it('should create a new session', () => {
    const session = manager.createSession('/home/user/project');
    expect(session.id).toBe(1);
    expect(session.cwd).toBe('/home/user/project');
  });

  it('should auto-set first session as active', () => {
    manager.createSession('/tmp');
    expect(manager.getActiveSession()?.id).toBe(1);
  });

  it('should increment session IDs', () => {
    manager.createSession('/tmp/a');
    manager.createSession('/tmp/b');
    const sessions = manager.listSessions();
    expect(sessions.map(s => s.id)).toEqual([1, 2]);
  });

  it('should enforce maxSessions limit', () => {
    manager.createSession('/tmp/a');
    manager.createSession('/tmp/b');
    manager.createSession('/tmp/c');
    expect(() => manager.createSession('/tmp/d')).toThrow('Maximum sessions');
  });

  it('should switch active session', () => {
    manager.createSession('/tmp/a');
    manager.createSession('/tmp/b');
    manager.switchSession(2);
    expect(manager.getActiveSession()?.id).toBe(2);
  });

  it('should throw when switching to non-existent session', () => {
    manager.createSession('/tmp');
    expect(() => manager.switchSession(99)).toThrow('not found');
  });

  it('should kill a session and remove it', () => {
    manager.createSession('/tmp/a');
    manager.createSession('/tmp/b');
    manager.killSession(1);
    expect(manager.listSessions()).toHaveLength(1);
  });

  it('should switch active to next session when active is killed', () => {
    manager.createSession('/tmp/a');
    manager.createSession('/tmp/b');
    manager.killSession(1);
    expect(manager.getActiveSession()?.id).toBe(2);
  });

  it('should list all sessions', () => {
    manager.createSession('/tmp/a');
    manager.createSession('/tmp/b');
    const list = manager.listSessions();
    expect(list).toHaveLength(2);
  });

  it('should shutdown all sessions gracefully', async () => {
    manager.createSession('/tmp/a');
    manager.createSession('/tmp/b');
    await manager.shutdownAll();
    expect(manager.listSessions()).toHaveLength(0);
  });

  it('should forward exit event from sessions with session id', () => {
    const session = manager.createSession('/tmp/a');
    const exitEvents: any[] = [];
    manager.on('exit', (payload) => exitEvents.push(payload));

    (session as any).emit('exit', 0);

    expect(exitEvents).toHaveLength(1);
    expect(exitEvents[0]).toEqual({ sessionId: 1, data: 0 });
  });

  it('should use getModel() at session creation time', () => {
    let currentModel = 'sonnet';
    const dynamicManager = new SessionManager({ maxSessions: 3, getModel: () => currentModel, getEffortArgs: () => [] });
    const s1 = dynamicManager.createSession('/tmp/a');
    expect((s1 as any).model).toBe('sonnet');

    currentModel = 'opus';
    const s2 = dynamicManager.createSession('/tmp/b');
    expect((s2 as any).model).toBe('opus');
  });

  it('should merge config extraArgs with effort args for code sessions', () => {
    const mgr = new SessionManager({
      maxSessions: 3,
      getModel: () => 'sonnet',
      getEffortArgs: () => ['--effort', 'high'],
      extraArgs: ['--verbose'],
    });
    const session = mgr.createSession('/tmp/a');
    expect((session as any).extraArgs).toEqual(['--verbose', '--effort', 'high']);
  });

  it('should pass only effort args to chat sessions (no config extraArgs)', () => {
    const mgr = new SessionManager({
      maxSessions: 3,
      getModel: () => 'sonnet',
      getEffortArgs: () => ['--effort', 'max'],
      extraArgs: ['--verbose'],
    });
    const chat = mgr.createChatSession();
    expect((chat as any).extraArgs).toEqual(['--effort', 'max']);
  });

  describe('Chat Session', () => {
    it('should return null when no chat session exists', () => {
      expect(manager.getChatSession()).toBeNull();
    });

    it('should create and return a chat session', () => {
      const chat = manager.createChatSession();
      expect(chat).toBeDefined();
      expect(manager.getChatSession()).toBe(chat);
    });

    it('should null chat session after exit', () => {
      const chat = manager.createChatSession();
      (chat as any).emit('exit', 0);
      expect(manager.getChatSession()).toBeNull();
    });

    it('should not count chat session in maxSessions limit', () => {
      manager.createChatSession();
      manager.createSession('/tmp/a');
      manager.createSession('/tmp/b');
      manager.createSession('/tmp/c');
      // maxSessions is 3, chat session should not count
      expect(manager.listSessions()).toHaveLength(3);
    });

    it('should not include chat session in listSessions', () => {
      manager.createChatSession();
      manager.createSession('/tmp/a');
      const list = manager.listSessions();
      expect(list).toHaveLength(1);
    });

    it('should shutdown chat session along with code sessions', async () => {
      manager.createChatSession();
      manager.createSession('/tmp/a');
      await manager.shutdownAll();
      expect(manager.getChatSession()).toBeNull();
      expect(manager.listSessions()).toHaveLength(0);
    });

    it('should create chat session with default permission mode', () => {
      const chat = manager.createChatSession();
      expect((chat as any).permissionMode).toBe('default');
    });

    it('should forward events from chat session', () => {
      const chat = manager.createChatSession();
      const texts: any[] = [];
      manager.on('assistant-text', (payload) => texts.push(payload));

      (chat as any).emit('assistant-text', 'hello');

      expect(texts).toHaveLength(1);
      expect(texts[0].data).toBe('hello');
    });
  });
});
