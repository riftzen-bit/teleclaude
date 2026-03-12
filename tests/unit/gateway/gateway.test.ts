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
  createChatSession: vi.fn().mockReturnValue({ id: 100, sendPrompt: vi.fn() }),
};

const mockPairing = {
  isPaired: vi.fn().mockReturnValue(true),
  validateCode: vi.fn().mockReturnValue(true),
  unpair: vi.fn(),
  generateCode: vi.fn().mockReturnValue('ABC123'),
};

describe('Gateway', () => {
  let gateway: Gateway;

  beforeEach(() => {
    vi.clearAllMocks();
    gateway = new Gateway(mockSessionManager as any, mockPairing as any);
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
  });

  it('should route to auto-created chat session when no code session active', async () => {
    mockSessionManager.getActiveSession.mockReturnValueOnce(null);
    mockSessionManager.getChatSession.mockReturnValueOnce(null);
    mockSessionManager.createChatSession.mockReturnValueOnce({
      id: 100,
      sendPrompt: vi.fn(),
    });
    const result = await gateway.handleMessage(123, 'xin chào');
    expect(result.type).toBe('text');
    expect(result.sessionId).toBe(100);
  });

  it('should reuse existing chat session for casual messages', async () => {
    const chatSession = { id: 100, sendPrompt: vi.fn() };
    mockSessionManager.getActiveSession.mockReturnValueOnce(null);
    mockSessionManager.getChatSession.mockReturnValueOnce(chatSession);
    const result = await gateway.handleMessage(123, 'bạn khỏe không?');
    expect(chatSession.sendPrompt).toHaveBeenCalledWith('bạn khỏe không?');
    expect(mockSessionManager.createChatSession).not.toHaveBeenCalled();
  });

  it('should forward prompt to active code session over chat session', async () => {
    const result = await gateway.handleMessage(123, 'fix the bug');
    expect(mockSessionManager.getActiveSession().sendPrompt).toHaveBeenCalledWith('fix the bug');
    expect(mockSessionManager.getChatSession).not.toHaveBeenCalled();
  });
});
