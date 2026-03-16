// tests/unit/core/session-manager.test.ts
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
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
    label?: string;
    state = 'idle';
    sessionUUID: string;
    createdAt = new Date();

    constructor(opts: any) {
      super();
      this.id = opts.id;
      this.cwd = opts.cwd;
      this.model = opts.model;
      this.permissionMode = opts.permissionMode ?? 'default';
      this.extraArgs = opts.extraArgs ?? [];
      this.label = opts.label;
      this.sessionUUID = opts.sessionId ?? `mock-uuid-${opts.id}`;
    }
    start() {}
    stop() { this.state = 'idle'; queueMicrotask(() => this.emit('exit', 0)); }
    kill() { this.state = 'idle'; }
    sendPrompt(p: string) { this.state = 'busy'; }
    getInfo() {
      return { id: this.id, sessionId: this.sessionUUID, cwd: this.cwd, state: this.state, model: this.model, createdAt: this.createdAt, label: this.label };
    }
  }
  return { Session: MockSession };
});

describe('SessionManager', () => {
  let manager: SessionManager;

  beforeEach(() => {
    manager = new SessionManager({ maxSessions: 3, getModel: () => 'sonnet', getEffortArgs: () => [] });
  });

  afterEach(async () => {
    await manager.shutdownAll();
  });

  it('should create a new session', () => {
    const session = manager.createSession('/home/user/project');
    expect(session.id).toBe(1);
    expect(session.cwd).toBe('/home/user/project');
  });

  it('should set maxListeners to 20 to avoid Node.js warnings', () => {
    const mgr = new SessionManager({ maxSessions: 3, getModel: () => 'sonnet', getEffortArgs: () => [] });
    expect(mgr.getMaxListeners()).toBe(20);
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

  it('should remove a code session after it exits cleanly', () => {
    const session = manager.createSession('/tmp/a');

    (session as any).emit('exit', 0);

    expect(manager.listSessions()).toHaveLength(0);
    expect(manager.getActiveSession()).toBeNull();
  });

  it('should emit exit event when killing a session', () => {
    manager.createSession('/tmp/a');
    const exits: any[] = [];
    manager.on('exit', (payload) => exits.push(payload));

    manager.killSession(1);

    expect(exits).toContainEqual({ sessionId: 1, data: null });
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

  it('should forward permission-request events from sessions', () => {
    const session = manager.createSession('/tmp/a');
    const permissionEvents: any[] = [];
    manager.on('permission-request', (payload) => permissionEvents.push(payload));

    (session as any).emit('permission-request', { id: 'tool-1', sessionId: 1 });

    expect(permissionEvents).toHaveLength(1);
    expect(permissionEvents[0]).toEqual({ sessionId: 1, data: { id: 'tool-1', sessionId: 1 } });
  });

  it('should forward permission-timeout events from sessions', () => {
    const session = manager.createSession('/tmp/a');
    const permissionEvents: any[] = [];
    manager.on('permission-timeout', (payload) => permissionEvents.push(payload));

    (session as any).emit('permission-timeout', { id: 'tool-1', sessionId: 1, allowed: false });

    expect(permissionEvents).toHaveLength(1);
    expect(permissionEvents[0]).toEqual({ sessionId: 1, data: { id: 'tool-1', sessionId: 1, allowed: false } });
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

  it('should auto-extract label from path basename', () => {
    const session = manager.createSession('/home/user/projects/backend');
    const info = session.getInfo();
    expect(info.label).toBe('backend');
  });

  it('should use custom label when provided', () => {
    const session = manager.createSession('/home/user/projects/backend', undefined, 'api-server');
    const info = session.getInfo();
    expect(info.label).toBe('api-server');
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

  it('should pass extraArgs and effort args to chat sessions', () => {
    const mgr = new SessionManager({
      maxSessions: 3,
      getModel: () => 'sonnet',
      getEffortArgs: () => ['--effort', 'max'],
      extraArgs: ['--verbose'],
    });
    const chat = mgr.createChatSession();
    expect((chat as any).extraArgs).toEqual(['--verbose', '--effort', 'max']);
  });

  describe('Cost Tracking', () => {
    it('should return undefined cost for session with no result events', () => {
      manager.createSession('/tmp/a');
      expect(manager.getSessionCost(1)).toBeUndefined();
    });

    it('should accumulate cost on result events', () => {
      const session = manager.createSession('/tmp/a');
      (session as any).emit('result', { total_cost_usd: 0.01, duration_ms: 1000 });
      (session as any).emit('result', { total_cost_usd: 0.02, duration_ms: 2000 });

      const cost = manager.getSessionCost(1);
      expect(cost).toEqual({ totalCost: 0.03, totalDuration: 3000, turnCount: 2 });
    });

    it('should ignore result events without total_cost_usd', () => {
      const session = manager.createSession('/tmp/a');
      (session as any).emit('result', { duration_ms: 1000 });

      expect(manager.getSessionCost(1)).toBeUndefined();
      expect(manager.getGlobalCost().turnCount).toBe(0);
    });

    it('should track global cost across multiple sessions', () => {
      const s1 = manager.createSession('/tmp/a');
      const s2 = manager.createSession('/tmp/b');

      (s1 as any).emit('result', { total_cost_usd: 0.05, duration_ms: 500 });
      (s2 as any).emit('result', { total_cost_usd: 0.10, duration_ms: 1500 });

      const global = manager.getGlobalCost();
      expect(global.totalCost).toBeCloseTo(0.15);
      expect(global.totalDuration).toBe(2000);
      expect(global.turnCount).toBe(2);
    });

    it('should return copy of global cost (not mutable reference)', () => {
      const cost = manager.getGlobalCost();
      cost.totalCost = 999;
      expect(manager.getGlobalCost().totalCost).toBe(0);
    });

    it('should delete session cost when session is killed', () => {
      const session = manager.createSession('/tmp/a');
      (session as any).emit('result', { total_cost_usd: 0.05, duration_ms: 500 });

      expect(manager.getSessionCost(1)).toBeDefined();
      manager.killSession(1);
      expect(manager.getSessionCost(1)).toBeUndefined();
    });

    it('should delete session cost when session exits cleanly', () => {
      const session = manager.createSession('/tmp/a');
      (session as any).emit('result', { total_cost_usd: 0.05, duration_ms: 500 });

      expect(manager.getSessionCost(1)).toBeDefined();
      (session as any).emit('exit', 0);
      expect(manager.getSessionCost(1)).toBeUndefined();
    });

    it('should preserve global cost totals after session is killed', () => {
      const session = manager.createSession('/tmp/a');
      (session as any).emit('result', { total_cost_usd: 0.05, duration_ms: 500 });
      manager.killSession(1);

      // Global cost persists even after session is removed
      expect(manager.getGlobalCost().totalCost).toBeCloseTo(0.05);
      expect(manager.getGlobalCost().turnCount).toBe(1);
    });
  });

  describe('stderr and parse-error event forwarding', () => {
    it('should forward stderr events from code sessions', () => {
      const session = manager.createSession('/tmp/a');
      const events: any[] = [];
      manager.on('stderr', (payload) => events.push(payload));

      (session as any).emit('stderr', 'error output');

      expect(events).toHaveLength(1);
      expect(events[0]).toEqual({ sessionId: 1, data: 'error output' });
    });

    it('should forward parse-error events from code sessions', () => {
      const session = manager.createSession('/tmp/a');
      const events: any[] = [];
      manager.on('parse-error', (payload) => events.push(payload));

      (session as any).emit('parse-error', { message: 'bad json' });

      expect(events).toHaveLength(1);
      expect(events[0]).toEqual({ sessionId: 1, data: { message: 'bad json' } });
    });

    it('should forward stderr events from chat sessions', () => {
      const chat = manager.createChatSession();
      const events: any[] = [];
      manager.on('stderr', (payload) => events.push(payload));

      (chat as any).emit('stderr', 'chat error output');

      expect(events).toHaveLength(1);
      expect(events[0].data).toBe('chat error output');
    });

    it('should forward parse-error events from chat sessions', () => {
      const chat = manager.createChatSession();
      const events: any[] = [];
      manager.on('parse-error', (payload) => events.push(payload));

      (chat as any).emit('parse-error', { raw: '!!!' });

      expect(events).toHaveLength(1);
      expect(events[0].data).toEqual({ raw: '!!!' });
    });
  });

  describe('updateSessionActivity', () => {
    it('should call updateSessionActivity on result event', () => {
      vi.useFakeTimers();
      const mgr = new SessionManager({ maxSessions: 3, getModel: () => 'sonnet', getEffortArgs: () => [] });
      const session = mgr.createSession('/tmp/a');

      // Advance 20 hours, then fire a result event (simulating activity)
      vi.advanceTimersByTime(20 * 60 * 60 * 1000);
      (session as any).emit('result', { total_cost_usd: 0.01, duration_ms: 100 });

      // Advance another 20 hours (40h total, but only 20h since last result)
      vi.advanceTimersByTime(20 * 60 * 60 * 1000);
      vi.advanceTimersByTime(5 * 60 * 1000);

      // Session should still be alive because result event refreshed activity
      expect(mgr.listSessions()).toHaveLength(1);
      vi.useRealTimers();
    });

    it('should call updateSessionActivity on assistant-text event', () => {
      vi.useFakeTimers();
      const mgr = new SessionManager({ maxSessions: 3, getModel: () => 'sonnet', getEffortArgs: () => [] });
      const session = mgr.createSession('/tmp/a');

      // Advance 20 hours, then fire an assistant-text event (streaming = active)
      vi.advanceTimersByTime(20 * 60 * 60 * 1000);
      (session as any).emit('assistant-text', 'hello');

      // Advance another 20 hours (40h total, but only 20h since last text)
      vi.advanceTimersByTime(20 * 60 * 60 * 1000);
      vi.advanceTimersByTime(5 * 60 * 1000);

      // Session should still be alive because assistant-text refreshed activity
      expect(mgr.listSessions()).toHaveLength(1);
      vi.useRealTimers();
    });
  });

  describe('Cleanup interval unref', () => {
    it('should unref the cleanup interval so Node.js can exit cleanly', () => {
      const unrefSpy = vi.fn();
      const originalSetInterval = globalThis.setInterval;
      vi.spyOn(globalThis, 'setInterval').mockImplementationOnce((...args: Parameters<typeof setInterval>) => {
        const timer = originalSetInterval(...args);
        (timer as any).unref = unrefSpy;
        return timer;
      });

      const mgr = new SessionManager({ maxSessions: 3, getModel: () => 'sonnet', getEffortArgs: () => [] });
      expect(unrefSpy).toHaveBeenCalledOnce();

      vi.restoreAllMocks();
      mgr.shutdownAll();
    });
  });

  describe('Session Auto-Cleanup', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('should auto-kill session idle longer than 24 hours', () => {
      vi.useFakeTimers();
      const mgr = new SessionManager({ maxSessions: 3, getModel: () => 'sonnet', getEffortArgs: () => [] });

      mgr.createSession('/tmp/a');
      expect(mgr.listSessions()).toHaveLength(1);

      // Advance past 24 hours to trigger idle threshold, then trigger cleanup
      vi.advanceTimersByTime(24 * 60 * 60 * 1000 + 1);
      vi.advanceTimersByTime(5 * 60 * 1000); // trigger cleanup interval

      expect(mgr.listSessions()).toHaveLength(0);
    });

    it('should emit session-auto-cleaned event when auto-killing idle session', () => {
      vi.useFakeTimers();
      const mgr = new SessionManager({ maxSessions: 3, getModel: () => 'sonnet', getEffortArgs: () => [] });

      mgr.createSession('/tmp/a');
      const cleanedEvents: any[] = [];
      mgr.on('session-auto-cleaned', (payload) => cleanedEvents.push(payload));

      vi.advanceTimersByTime(24 * 60 * 60 * 1000 + 1);
      vi.advanceTimersByTime(5 * 60 * 1000);

      expect(cleanedEvents).toHaveLength(1);
      expect(cleanedEvents[0].sessionId).toBe(1);
      expect(cleanedEvents[0].idleMs).toBeGreaterThan(24 * 60 * 60 * 1000);
    });

    it('should not auto-kill session active within 24 hours', () => {
      vi.useFakeTimers();
      const mgr = new SessionManager({ maxSessions: 3, getModel: () => 'sonnet', getEffortArgs: () => [] });

      mgr.createSession('/tmp/a');

      // Advance only 23 hours
      vi.advanceTimersByTime(23 * 60 * 60 * 1000);
      vi.advanceTimersByTime(5 * 60 * 1000);

      expect(mgr.listSessions()).toHaveLength(1);
    });

    it('should reset idle timer when activity is updated', () => {
      vi.useFakeTimers();
      const mgr = new SessionManager({ maxSessions: 3, getModel: () => 'sonnet', getEffortArgs: () => [] });

      mgr.createSession('/tmp/a');

      // Advance 20 hours, then update activity
      vi.advanceTimersByTime(20 * 60 * 60 * 1000);
      mgr.updateSessionActivity(1);

      // Advance another 20 hours (40h total, but only 20h since last activity)
      vi.advanceTimersByTime(20 * 60 * 60 * 1000);
      vi.advanceTimersByTime(5 * 60 * 1000);

      expect(mgr.listSessions()).toHaveLength(1);
    });

    it('should clear cleanup interval on shutdownAll', async () => {
      vi.useFakeTimers();
      const mgr = new SessionManager({ maxSessions: 3, getModel: () => 'sonnet', getEffortArgs: () => [] });

      mgr.createSession('/tmp/a');
      await mgr.shutdownAll();

      // After shutdown, advancing time should not cause errors
      vi.advanceTimersByTime(24 * 60 * 60 * 1000 + 5 * 60 * 1000);
      expect(mgr.listSessions()).toHaveLength(0);
    });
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

    it('should emit chat-reset when resetting the chat session', () => {
      const chat = manager.createChatSession();
      const resets: any[] = [];
      manager.on('chat-reset', (payload) => resets.push(payload));

      manager.resetChatSession();

      expect(resets).toEqual([{ sessionId: chat.id, data: null }]);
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

    it('should not auto-recover crashed chat sessions during shutdownAll', async () => {
      vi.useFakeTimers();
      const mgr = new SessionManager({
        maxSessions: 3,
        getModel: () => 'sonnet',
        getEffortArgs: () => [],
        chatRecoveryBaseDelayMs: 100,
      });

      const chat = mgr.createChatSession();
      (chat as any).emit('crashed', 1);

      await mgr.shutdownAll();
      vi.advanceTimersByTime(150);

      expect(mgr.getChatSession()).toBeNull();
      vi.useRealTimers();
    });

    it('should create chat session with default permission mode', () => {
      const chat = manager.createChatSession();
      expect((chat as any).permissionMode).toBe('default');
    });

    it('should create chat session with configured permission mode', () => {
      const mgr = new SessionManager({
        maxSessions: 3,
        getModel: () => 'sonnet',
        getEffortArgs: () => [],
        permissionMode: 'bypassPermissions',
      });

      const chat = mgr.createChatSession();

      expect((chat as any).permissionMode).toBe('bypassPermissions');
    });

    it('should forward events from chat session', () => {
      const chat = manager.createChatSession();
      const texts: any[] = [];
      manager.on('assistant-text', (payload) => texts.push(payload));

      (chat as any).emit('assistant-text', 'hello');

      expect(texts).toHaveLength(1);
      expect(texts[0].data).toBe('hello');
    });

    it('should auto-recover crashed chat session with same session UUID', () => {
      vi.useFakeTimers();
      const mgr = new SessionManager({
        maxSessions: 3,
        getModel: () => 'sonnet',
        getEffortArgs: () => [],
        chatRecoveryBaseDelayMs: 100,
      });

      const chat = mgr.createChatSession();
      const originalUUID = (chat as any).sessionUUID;
      (chat as any).emit('crashed', 1);
      (chat as any).emit('exit', 1);

      expect(mgr.getChatSession()).toBeNull();

      vi.advanceTimersByTime(150);
      const recovered = mgr.getChatSession();
      expect(recovered).toBeTruthy();
      expect((recovered as any).sessionUUID).toBe(originalUUID);
      vi.useRealTimers();
    });

    it('should auto-recover crashed chat session after signal-based exit', () => {
      vi.useFakeTimers();
      const mgr = new SessionManager({
        maxSessions: 3,
        getModel: () => 'sonnet',
        getEffortArgs: () => [],
        chatRecoveryBaseDelayMs: 100,
      });

      const chat = mgr.createChatSession();
      const originalUUID = (chat as any).sessionUUID;
      (chat as any).emit('crashed', -1);
      (chat as any).emit('exit', null, 'SIGKILL');

      vi.advanceTimersByTime(150);
      const recovered = mgr.getChatSession();

      expect(recovered).toBeTruthy();
      expect((recovered as any).sessionUUID).toBe(originalUUID);
      vi.useRealTimers();
    });

    it('should not auto-recover intentionally killed chat sessions', () => {
      vi.useFakeTimers();
      const mgr = new SessionManager({
        maxSessions: 3,
        getModel: () => 'sonnet',
        getEffortArgs: () => [],
        chatRecoveryBaseDelayMs: 100,
      });

      const chat = mgr.createChatSession();
      (chat as any).kill();
      (chat as any).emit('exit', null, 'SIGKILL');

      vi.advanceTimersByTime(150);

      expect(mgr.getChatSession()).toBeNull();
      vi.useRealTimers();
    });

    it('should not auto-recover when disabled', () => {
      vi.useFakeTimers();
      const mgr = new SessionManager({
        maxSessions: 3,
        getModel: () => 'sonnet',
        getEffortArgs: () => [],
        autoRecoverChatSession: false,
        chatRecoveryBaseDelayMs: 100,
      });

      const chat = mgr.createChatSession();
      (chat as any).emit('crashed', 1);
      (chat as any).emit('exit', 1);
      vi.advanceTimersByTime(1000);

      expect(mgr.getChatSession()).toBeNull();
      vi.useRealTimers();
    });
  });
});
