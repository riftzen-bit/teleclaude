// tests/unit/gateway/gateway.test.ts
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Gateway } from '../../../src/gateway/gateway.js';

// Mock dependencies
const mockSessionManager = {
  createSession: vi.fn().mockReturnValue({ id: 1, getInfo: () => ({ id: 1, cwd: '/tmp', state: 'idle', model: 'sonnet' }) }),
  getActiveSession: vi.fn().mockReturnValue({
    id: 1,
    sendPrompt: vi.fn(),
    stop: vi.fn(),
    getInfo: () => ({ id: 1, cwd: '/tmp', state: 'idle', model: 'sonnet' }),
  }),
  switchSession: vi.fn(),
  killSession: vi.fn(),
  listSessions: vi.fn().mockReturnValue([]),
  getChatSession: vi.fn().mockReturnValue(null),
  createChatSession: vi.fn().mockReturnValue({ id: 100, sendPrompt: vi.fn(), kill: vi.fn() }),
};

const mockPairing = {
  isPaired: vi.fn().mockReturnValue(true),
  validateCode: vi.fn().mockReturnValue(true),
  unpair: vi.fn(),
  generateCode: vi.fn().mockReturnValue('ABC123'),
};

const mockUserProfile = {
  isSetupComplete: vi.fn().mockReturnValue(true),
  getProfile: vi.fn().mockReturnValue(null),
  setProfile: vi.fn(),
  deleteProfile: vi.fn(),
  buildSystemPrompt: vi.fn().mockReturnValue('custom prompt'),
};

const mockSettings = {
  getModel: vi.fn().mockReturnValue('sonnet'),
  getEffort: vi.fn().mockReturnValue(null),
  getEffortArgs: vi.fn().mockReturnValue([]),
  setModel: vi.fn(),
  setEffort: vi.fn(),
};

describe('Gateway', () => {
  let gateway: Gateway;

  beforeEach(() => {
    vi.clearAllMocks();
    mockSettings.getModel.mockReturnValue('sonnet');
    mockSettings.getEffort.mockReturnValue(null);
    mockSettings.getEffortArgs.mockReturnValue([]);
    gateway = new Gateway(mockSessionManager as any, mockPairing as any, mockUserProfile as any, mockSettings as any);
  });

  it('should reject unpaired users for non-pair commands', async () => {
    mockPairing.isPaired.mockReturnValueOnce(false);
    const result = await gateway.handleMessage(999, 'hello');
    expect(result.type).toBe('error');
    expect(result.content).toContain('pair');
  });

  it('should allow /pair from unpaired users', async () => {
    mockPairing.isPaired.mockReturnValueOnce(false);
    const result = await gateway.handleMessage(999, '/pair ABC123');
    expect(mockPairing.validateCode).toHaveBeenCalledWith('ABC123', 999);
  });

  it('should allow /start from unpaired users', async () => {
    mockPairing.isPaired.mockReturnValueOnce(false);
    const result = await gateway.handleMessage(999, '/start');
    expect(result.type).toBe('text');
  });

  it('should forward prompt to active session', async () => {
    const result = await gateway.handleMessage(123, 'fix the bug');
    expect(mockSessionManager.getActiveSession().sendPrompt).toHaveBeenCalledWith('fix the bug');
  });

  it('should handle /new command', async () => {
    const result = await gateway.handleMessage(123, '/new /tmp');
    expect(mockSessionManager.createSession).toHaveBeenCalledWith('/tmp');
  });

  it('should reject /new with non-existent directory', async () => {
    const result = await gateway.handleMessage(123, '/new /nonexistent/path');
    expect(result.type).toBe('error');
    expect(result.content).toContain('does not exist');
  });

  it('should handle /stop command', async () => {
    const result = await gateway.handleMessage(123, '/stop');
    expect(mockSessionManager.getActiveSession().stop).toHaveBeenCalled();
  });

  it('should handle /switch command', async () => {
    const result = await gateway.handleMessage(123, '/switch 2');
    expect(mockSessionManager.switchSession).toHaveBeenCalledWith(2);
  });

  it('should handle /kill command', async () => {
    const result = await gateway.handleMessage(123, '/kill 2');
    expect(mockSessionManager.killSession).toHaveBeenCalledWith(2);
  });

  it('should handle /sessions command', async () => {
    mockSessionManager.listSessions.mockReturnValueOnce([
      { id: 1, cwd: '/tmp/a', state: 'idle', model: 'sonnet' },
      { id: 2, cwd: '/tmp/b', state: 'busy', model: 'opus' },
    ]);
    const result = await gateway.handleMessage(123, '/sessions');
    expect(result.type).toBe('text');
    expect(result.content).toContain('#1');
    expect(result.content).toContain('#2');
  });

  it('should handle /unpair command', async () => {
    const result = await gateway.handleMessage(123, '/unpair');
    expect(mockPairing.unpair).toHaveBeenCalled();
  });

  it('should handle /help command', async () => {
    const result = await gateway.handleMessage(123, '/help');
    expect(result.type).toBe('text');
    expect(result.content).toContain('/new');
    expect(result.content).toContain('/stop');
    expect(result.content).toContain('/thinking');
  });

  it('should route to auto-created chat session when no code session active', async () => {
    // getActiveSession called twice: once in setup gate, once in handlePrompt
    mockSessionManager.getActiveSession.mockReturnValue(null);
    mockSessionManager.getChatSession.mockReturnValueOnce(null);
    mockSessionManager.createChatSession.mockReturnValueOnce({
      id: 100,
      sendPrompt: vi.fn(),
      kill: vi.fn(),
    });
    const result = await gateway.handleMessage(123, 'xin chào');
    mockSessionManager.getActiveSession.mockReturnValue({ id: 1, sendPrompt: vi.fn(), stop: vi.fn() }); // restore
    expect(result.type).toBe('text');
    expect(result.sessionId).toBe(100);
  });

  it('should reuse existing chat session for casual messages', async () => {
    const chatSession = { id: 100, sendPrompt: vi.fn(), kill: vi.fn() };
    mockSessionManager.getActiveSession.mockReturnValue(null);
    mockSessionManager.getChatSession.mockReturnValueOnce(chatSession);
    const result = await gateway.handleMessage(123, 'bạn khỏe không?');
    mockSessionManager.getActiveSession.mockReturnValue({ id: 1, sendPrompt: vi.fn(), stop: vi.fn() }); // restore
    expect(chatSession.sendPrompt).toHaveBeenCalledWith('bạn khỏe không?');
    expect(mockSessionManager.createChatSession).not.toHaveBeenCalled();
  });

  it('should forward prompt to active code session over chat session', async () => {
    const result = await gateway.handleMessage(123, 'fix the bug');
    expect(mockSessionManager.getActiveSession().sendPrompt).toHaveBeenCalledWith('fix the bug');
    expect(mockSessionManager.getChatSession).not.toHaveBeenCalled();
  });

  it('should require setup before chat (no code session)', async () => {
    mockSessionManager.getActiveSession.mockReturnValueOnce(null);
    mockUserProfile.isSetupComplete.mockReturnValueOnce(false);
    const result = await gateway.handleMessage(123, 'hello');
    expect(result.type).toBe('setup_required');
  });

  it('should allow /setup command', async () => {
    const result = await gateway.handleMessage(123, '/setup Luna | cute and playful | Paul | anh/em | vi');
    expect(mockUserProfile.setProfile).toHaveBeenCalledWith(123, expect.objectContaining({
      botName: 'Luna',
      userName: 'Paul',
    }));
    expect(result.type).toBe('text');
  });

  it('should pass custom system prompt to createChatSession', async () => {
    mockSessionManager.getActiveSession.mockReturnValue(null);
    mockSessionManager.getChatSession.mockReturnValueOnce(null);
    mockSessionManager.createChatSession.mockReturnValueOnce({ id: 100, sendPrompt: vi.fn(), kill: vi.fn() });
    mockUserProfile.buildSystemPrompt.mockReturnValueOnce('You are Luna...');
    await gateway.handleMessage(123, 'xin chào');
    mockSessionManager.getActiveSession.mockReturnValue({ id: 1, sendPrompt: vi.fn(), stop: vi.fn() }); // restore
    expect(mockSessionManager.createChatSession).toHaveBeenCalledWith('You are Luna...');
  });

  it('should reject /setup with fewer than 5 parts', async () => {
    const result = await gateway.handleMessage(123, '/setup Luna | cute | Paul');
    expect(result.type).toBe('error');
    expect(result.content).toContain('Usage');
  });

  it('should allow /setup from user without setup', async () => {
    mockUserProfile.isSetupComplete.mockReturnValue(false);
    const result = await gateway.handleMessage(123, '/setup Luna | cute | Paul | anh/em | vi');
    expect(result.type).toBe('text');
  });

  describe('/model command', () => {
    it('should show current model when no arg given', async () => {
      const result = await gateway.handleMessage(123, '/model');
      expect(result.type).toBe('text');
      expect(result.content).toContain('sonnet');
    });

    it('should set model and return confirmation', async () => {
      mockSettings.setModel.mockImplementationOnce((m: string) => { mockSettings.getModel.mockReturnValue(m); });
      const result = await gateway.handleMessage(123, '/model opus');
      expect(result.type).toBe('text');
      expect(mockSettings.setModel).toHaveBeenCalledWith('opus');
      expect(result.content).toContain('opus');
    });

    it('should kill existing chat session on model change', async () => {
      const mockChat = { kill: vi.fn() };
      mockSessionManager.getChatSession.mockReturnValueOnce(mockChat);
      await gateway.handleMessage(123, '/model opus');
      expect(mockChat.kill).toHaveBeenCalled();
    });

    it('should return error when setModel throws', async () => {
      mockSettings.setModel.mockImplementationOnce(() => { throw new Error('Bad model'); });
      const result = await gateway.handleMessage(123, '/model bad-model');
      expect(result.type).toBe('error');
      expect(result.content).toContain('Bad model');
    });
  });

  describe('/thinking command', () => {
    it('should show current thinking when no arg given (default)', async () => {
      const result = await gateway.handleMessage(123, '/thinking');
      expect(result.type).toBe('text');
      expect(result.content).toContain('default');
    });

    it('should show current thinking level when set', async () => {
      mockSettings.getEffort.mockReturnValueOnce('high');
      const result = await gateway.handleMessage(123, '/thinking');
      expect(result.type).toBe('text');
      expect(result.content).toContain('high');
    });

    it('should set effort and return confirmation', async () => {
      const result = await gateway.handleMessage(123, '/thinking max');
      expect(result.type).toBe('text');
      expect(mockSettings.setEffort).toHaveBeenCalledWith('max');
      expect(result.content).toContain('max');
    });

    it('should kill existing chat session on thinking change', async () => {
      const mockChat = { kill: vi.fn() };
      mockSessionManager.getChatSession.mockReturnValueOnce(mockChat);
      await gateway.handleMessage(123, '/thinking high');
      expect(mockChat.kill).toHaveBeenCalled();
    });

    it('should return error when setEffort throws', async () => {
      mockSettings.setEffort.mockImplementationOnce(() => { throw new Error('Invalid effort level: bad'); });
      const result = await gateway.handleMessage(123, '/thinking bad');
      expect(result.type).toBe('error');
      expect(result.content).toContain('Invalid effort level');
    });
  });
});
