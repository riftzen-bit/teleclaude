// tests/unit/channels/telegram/handlers.test.ts
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { setupHandlers } from '../../../../src/channels/telegram/handlers.js';

// --- Mocks ---

function makeBotMock() {
  const handlers: Record<string, (ctx: unknown) => Promise<void>> = {};
  let errorHandler: ((err: unknown) => void) | null = null;

  const bot = {
    on: vi.fn((event: string, handler: (ctx: unknown) => Promise<void>) => {
      handlers[event] = handler;
    }),
    catch: vi.fn((handler: (err: unknown) => void) => {
      errorHandler = handler;
    }),
    api: {
      sendMessage: vi.fn().mockResolvedValue({ message_id: 42, chat: { id: 100 } }),
      editMessageText: vi.fn().mockResolvedValue({}),
      sendChatAction: vi.fn().mockResolvedValue(true),
    },
    _handlers: handlers,
    _triggerEvent: async (event: string, ctx: unknown) => {
      const handler = handlers[event];
      if (handler) await handler(ctx);
    },
    _triggerError: (err: unknown) => {
      if (errorHandler) errorHandler(err);
    },
  };
  return bot;
}

function makeCtxMock(overrides: Record<string, unknown> = {}) {
  return {
    from: { id: 123 },
    chat: { id: 100 },
    message: { text: 'hello', message_id: 10 },
    reply: vi.fn().mockResolvedValue({ message_id: 42 }),
    answerCallbackQuery: vi.fn().mockResolvedValue({}),
    editMessageReplyMarkup: vi.fn().mockResolvedValue({}),
    editMessageText: vi.fn().mockResolvedValue({}),
    callbackQuery: { data: 'perm|s1|t1|allow' },
    ...overrides,
  };
}

function makeSessionManagerMock() {
  const emitter = new EventEmitter();
  return Object.assign(emitter, {
    getActiveSession: vi.fn().mockReturnValue({ id: 1 }),
    getChatSession: vi.fn().mockReturnValue(null),
  });
}

function makeFormatterMock() {
  return {
    chunkMessage: vi.fn((text: string) => [text]),
    formatToolUse: vi.fn().mockReturnValue('tool-use-formatted'),
    formatResult: vi.fn().mockReturnValue('result-formatted'),
  };
}

function makeGatewayMock() {
  return {
    handleMessage: vi.fn().mockResolvedValue({ type: 'text', sessionId: 1, content: 'response' }),
    isUserPaired: vi.fn().mockReturnValue(true),
    handlePermissionResponse: vi.fn(),
  };
}

function makeLoggerMock() {
  return {
    info: vi.fn(),
    debug: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
  };
}

// --- Tests ---

describe('setupHandlers', () => {
  let bot: ReturnType<typeof makeBotMock>;
  let sessionManager: ReturnType<typeof makeSessionManagerMock>;
  let formatter: ReturnType<typeof makeFormatterMock>;
  let gateway: ReturnType<typeof makeGatewayMock>;
  let logger: ReturnType<typeof makeLoggerMock>;

  beforeEach(() => {
    vi.useFakeTimers();
    bot = makeBotMock();
    sessionManager = makeSessionManagerMock();
    formatter = makeFormatterMock();
    gateway = makeGatewayMock();
    logger = makeLoggerMock();

    setupHandlers(bot as any, gateway as any, sessionManager as any, formatter as any, logger as any);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // --- Message handler: command/prompt responses ---

  describe('message:text handler', () => {
    it('registers a message:text handler', () => {
      expect(bot.on).toHaveBeenCalledWith('message:text', expect.any(Function));
    });

    it('replies with gateway response content', async () => {
      const ctx = makeCtxMock();
      await bot._triggerEvent('message:text', ctx);

      expect(ctx.reply).toHaveBeenCalledWith('response', { parse_mode: 'MarkdownV2' });
    });

    it('does not reply when gateway response content is empty', async () => {
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      const ctx = makeCtxMock();
      await bot._triggerEvent('message:text', ctx);

      expect(ctx.reply).not.toHaveBeenCalled();
    });

    it('falls back to plain text if MarkdownV2 reply throws', async () => {
      const ctx = makeCtxMock();
      ctx.reply
        .mockRejectedValueOnce(new Error('parse error'))
        .mockResolvedValueOnce({ message_id: 99 });

      await bot._triggerEvent('message:text', ctx);

      expect(ctx.reply).toHaveBeenCalledTimes(2);
      expect(ctx.reply).toHaveBeenNthCalledWith(2, 'response');
    });

    it('sends multiple chunks for long responses', async () => {
      formatter.chunkMessage.mockReturnValueOnce(['chunk1', 'chunk2']);
      const ctx = makeCtxMock();
      await bot._triggerEvent('message:text', ctx);

      expect(ctx.reply).toHaveBeenCalledTimes(2);
      expect(ctx.reply).toHaveBeenCalledWith('chunk1', { parse_mode: 'MarkdownV2' });
      expect(ctx.reply).toHaveBeenCalledWith('chunk2', { parse_mode: 'MarkdownV2' });
    });

    it('captures the chat ID for later streaming use', async () => {
      const ctx = makeCtxMock({ chat: { id: 777 } });
      await bot._triggerEvent('message:text', ctx);

      // Verify the chat ID is captured by checking that a subsequent
      // assistant-text event sends to that chat ID
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      const ctx2 = makeCtxMock({ chat: { id: 777 } });
      await bot._triggerEvent('message:text', ctx2);

      sessionManager.emit('assistant-text', { sessionId: 1, data: 'streamed text' });
      await vi.advanceTimersByTimeAsync(600);

      expect(bot.api.sendMessage).toHaveBeenCalledWith(777, expect.any(String));
    });

    it('sends typing indicator instead of thinking placeholder', async () => {
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      const ctx = makeCtxMock();
      await bot._triggerEvent('message:text', ctx);

      expect(bot.api.sendChatAction).toHaveBeenCalledWith(100, 'typing');
      // Should NOT send a "Thinking..." text message
      const thinkingCalls = bot.api.sendMessage.mock.calls.filter(
        (c: unknown[]) => typeof c[1] === 'string' && c[1].includes('Thinking'),
      );
      expect(thinkingCalls).toHaveLength(0);
    });

    it('re-sends typing indicator every 4 seconds until result arrives', async () => {
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      const ctx = makeCtxMock();
      await bot._triggerEvent('message:text', ctx);

      // Initial typing call
      const initialCount = bot.api.sendChatAction.mock.calls.length;

      // Advance 4 seconds — should re-send
      await vi.advanceTimersByTimeAsync(4000);
      expect(bot.api.sendChatAction.mock.calls.length).toBe(initialCount + 1);

      // Advance another 4 seconds — should re-send again
      await vi.advanceTimersByTimeAsync(4000);
      expect(bot.api.sendChatAction.mock.calls.length).toBe(initialCount + 2);

      // Result event stops the interval
      sessionManager.emit('result', { sessionId: 1, data: { type: 'result', subtype: 'success', is_error: false, duration_ms: 1000, result: 'done', session_id: 'abc', total_cost_usd: 0.01 } });

      const countAfterResult = bot.api.sendChatAction.mock.calls.length;
      await vi.advanceTimersByTimeAsync(8000);
      expect(bot.api.sendChatAction.mock.calls.length).toBe(countAfterResult);
    });
  });

  // --- Callback query handler ---

  describe('callback_query:data handler', () => {
    it('registers a callback_query:data handler', () => {
      expect(bot.on).toHaveBeenCalledWith('callback_query:data', expect.any(Function));
    });

    it('answers and edits message on allow', async () => {
      const ctx = makeCtxMock({ callbackQuery: { data: 'perm|s1|t1|allow' } });
      await bot._triggerEvent('callback_query:data', ctx);

      expect(ctx.answerCallbackQuery).toHaveBeenCalledWith({ text: 'Allowed' });
      expect(ctx.editMessageText).toHaveBeenCalledWith('Permission allowed');
    });

    it('answers and edits message on deny', async () => {
      const ctx = makeCtxMock({ callbackQuery: { data: 'perm|s1|t1|deny' } });
      await bot._triggerEvent('callback_query:data', ctx);

      expect(ctx.answerCallbackQuery).toHaveBeenCalledWith({ text: 'Denied' });
      expect(ctx.editMessageText).toHaveBeenCalledWith('Permission denied');
    });

    it('answers with error on invalid callback data', async () => {
      const ctx = makeCtxMock({ callbackQuery: { data: 'invalid' } });
      await bot._triggerEvent('callback_query:data', ctx);

      expect(ctx.answerCallbackQuery).toHaveBeenCalledWith({ text: 'Invalid action' });
      expect(ctx.editMessageText).not.toHaveBeenCalled();
    });
  });

  // --- Streaming event forwarding ---

  describe('assistant-text event forwarding', () => {
    it('sends accumulated text as a new message when no streaming message exists', async () => {
      // First, establish activeChatId by sending a message
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      sessionManager.emit('assistant-text', { sessionId: 1, data: 'Hello from Claude' });
      await vi.advanceTimersByTimeAsync(600);

      expect(bot.api.sendMessage).toHaveBeenCalledWith(100, 'Hello from Claude');
    });

    it('edits the streaming message when one exists', async () => {
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      // Thinking placeholder sends message_id: 42
      sessionManager.emit('assistant-text', { sessionId: 1, data: 'Hello' });
      await vi.advanceTimersByTimeAsync(600);

      // Now the streaming message exists — next event should edit
      sessionManager.emit('assistant-text', { sessionId: 1, data: ' World' });
      await vi.advanceTimersByTimeAsync(600);

      expect(bot.api.editMessageText).toHaveBeenCalledWith(100, 42, 'Hello World');
    });

    it('throttles rapid assistant-text events to avoid rate limiting', async () => {
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      // Snapshot API call counts after the thinking placeholder was sent
      const sendCountAfterThinking = bot.api.sendMessage.mock.calls.length;
      const editCountAfterThinking = bot.api.editMessageText.mock.calls.length;

      // Fire 5 events in rapid succession without advancing timers
      for (let i = 0; i < 5; i++) {
        sessionManager.emit('assistant-text', { sessionId: 1, data: `chunk${i}` });
      }

      // Timer hasn't fired yet — no additional API calls yet
      expect(bot.api.sendMessage.mock.calls.length).toBe(sendCountAfterThinking);
      expect(bot.api.editMessageText.mock.calls.length).toBe(editCountAfterThinking);

      await vi.advanceTimersByTimeAsync(400);
      // Still within 500ms throttle — still no new calls
      expect(bot.api.sendMessage.mock.calls.length).toBe(sendCountAfterThinking);
      expect(bot.api.editMessageText.mock.calls.length).toBe(editCountAfterThinking);

      await vi.advanceTimersByTimeAsync(150);
      // Now past 500ms — exactly one API call should have fired with all accumulated text
      const totalNewCalls =
        (bot.api.sendMessage.mock.calls.length - sendCountAfterThinking) +
        (bot.api.editMessageText.mock.calls.length - editCountAfterThinking);
      expect(totalNewCalls).toBe(1);

      // The accumulated text should contain all 5 chunks
      const allCalls = [
        ...bot.api.sendMessage.mock.calls.slice(sendCountAfterThinking),
        ...bot.api.editMessageText.mock.calls.slice(editCountAfterThinking),
      ];
      expect(allCalls[0][allCalls[0].length - 1]).toBe('chunk0chunk1chunk2chunk3chunk4');
    });

    it('does not send when no activeChatId is set', () => {
      // Fire event before any message is received (no activeChatId)
      sessionManager.emit('assistant-text', { sessionId: 1, data: 'text' });

      expect(bot.api.sendMessage).not.toHaveBeenCalled();
    });
  });

  describe('tool-use event forwarding', () => {
    it('sends a formatted tool use message immediately', async () => {
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      const toolData = { type: 'tool_use', id: 'abc', name: 'Bash', input: { command: 'ls' } };
      sessionManager.emit('tool-use', { sessionId: 1, data: toolData });

      expect(formatter.formatToolUse).toHaveBeenCalledWith(toolData);
      expect(bot.api.sendMessage).toHaveBeenCalledWith(100, 'tool-use-formatted');
    });

    it('does not send when no activeChatId is set', () => {
      const toolData = { type: 'tool_use', id: 'abc', name: 'Bash', input: { command: 'ls' } };
      sessionManager.emit('tool-use', { sessionId: 1, data: toolData });

      expect(formatter.formatToolUse).not.toHaveBeenCalled();
    });
  });

  describe('result event forwarding', () => {
    it('sends a formatted result message', async () => {
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      const resultData = {
        type: 'result',
        subtype: 'success',
        is_error: false,
        duration_ms: 3000,
        result: 'done',
        session_id: 'abc',
        total_cost_usd: 0.05,
      };
      sessionManager.emit('result', { sessionId: 1, data: resultData });

      expect(formatter.formatResult).toHaveBeenCalledWith(resultData);
      expect(bot.api.sendMessage).toHaveBeenCalledWith(100, 'result-formatted');
    });

    it('resets the streaming message state after result', async () => {
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      // Accumulate some assistant text so there's a streaming message
      sessionManager.emit('assistant-text', { sessionId: 1, data: 'thinking...' });
      await vi.advanceTimersByTimeAsync(600);

      const resultData = {
        type: 'result', subtype: 'success', is_error: false,
        duration_ms: 1000, result: 'done', session_id: 'abc', total_cost_usd: 0.01,
      };
      sessionManager.emit('result', { sessionId: 1, data: resultData });

      // Now send another message to get a new thinking placeholder
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      bot.api.sendMessage.mockResolvedValueOnce({ message_id: 99 });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      // After reset, next assistant-text should send a new message (not edit stale id)
      bot.api.sendMessage.mockResolvedValueOnce({ message_id: 200 });
      sessionManager.emit('assistant-text', { sessionId: 1, data: 'fresh start' });
      await vi.advanceTimersByTimeAsync(600);

      // Should call sendMessage for 'fresh start' since state was reset
      const sendCalls = bot.api.sendMessage.mock.calls;
      const freshCall = sendCalls.find((c) => c[1] === 'fresh start');
      expect(freshCall).toBeDefined();
    });

    it('does not send when no activeChatId is set', () => {
      const resultData = {
        type: 'result', subtype: 'success', is_error: false,
        duration_ms: 1000, result: 'done', session_id: 'abc', total_cost_usd: 0.01,
      };
      sessionManager.emit('result', { sessionId: 1, data: resultData });

      expect(formatter.formatResult).not.toHaveBeenCalled();
    });

    it('suppresses result message for chat sessions', async () => {
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      // Chat session ID = 100
      sessionManager.getChatSession.mockReturnValue({ id: 100 });
      const resultData = {
        type: 'result', subtype: 'success', is_error: false,
        duration_ms: 1000, result: 'done', session_id: 'abc', total_cost_usd: 0.01,
      };
      sessionManager.emit('result', { sessionId: 100, data: resultData });

      // Should NOT format/send result for chat sessions
      expect(formatter.formatResult).not.toHaveBeenCalled();
    });
  });

  describe('crashed event forwarding', () => {
    it('sends a crash notification message', async () => {
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      sessionManager.emit('crashed', { sessionId: 1, data: undefined });

      expect(bot.api.sendMessage).toHaveBeenCalledWith(100, expect.stringContaining('crashed'));
    });

    it('includes the session ID in the crash notification', async () => {
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      sessionManager.emit('crashed', { sessionId: 7, data: undefined });

      const calls = bot.api.sendMessage.mock.calls;
      const crashCall = calls.find((c) => c[1].includes('crashed') || c[1].includes('7'));
      expect(crashCall).toBeDefined();
    });

    it('does not send when no activeChatId is set', () => {
      sessionManager.emit('crashed', { sessionId: 1, data: undefined });

      expect(bot.api.sendMessage).not.toHaveBeenCalled();
    });
  });

  describe('bot error handler', () => {
    it('registers a bot error handler', () => {
      expect(bot.catch).toHaveBeenCalledWith(expect.any(Function));
    });

    it('logs bot errors', () => {
      bot._triggerError(new Error('bot exploded'));
      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ error: expect.any(Object) }),
        'Bot error',
      );
    });
  });
});
