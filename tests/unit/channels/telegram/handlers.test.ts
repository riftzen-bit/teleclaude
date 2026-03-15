// tests/unit/channels/telegram/handlers.test.ts
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import * as os from 'node:os';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { setupHandlers } from '../../../../src/channels/telegram/handlers.js';
import * as mediaModule from '../../../../src/channels/telegram/media.js';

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
      deleteMessage: vi.fn().mockResolvedValue(true),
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
    formatText: vi.fn((text: string) => text),
    formatToolUse: vi.fn().mockReturnValue('tool-use-formatted'),
    formatResult: vi.fn().mockReturnValue('result-formatted'),
    formatPermissionRequest: vi.fn().mockReturnValue('permission-request-formatted'),
  };
}

function makeGatewayMock() {
  return {
    handleMessage: vi.fn().mockResolvedValue({ type: 'text', sessionId: 1, content: 'response' }),
    handleMediaMessage: vi.fn().mockResolvedValue({ type: 'text', sessionId: 1, content: '' }),
    isUserPaired: vi.fn().mockReturnValue(true),
    handlePermissionResponse: vi.fn().mockReturnValue(true),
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

    setupHandlers(bot as any, gateway as any, sessionManager as any, formatter as any, logger as any, os.tmpdir());
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    // Clean up approval cache file written to disk during tests
    try { fs.unlinkSync(path.join(os.tmpdir(), 'approval-cache.json')); } catch { /* ignore */ }
  });

  // --- Message handler: command/prompt responses ---

  describe('message:text handler', () => {
    it('registers a message:text handler', () => {
      expect(bot.on).toHaveBeenCalledWith('message:text', expect.any(Function));
    });

    it('replies with gateway response content', async () => {
      const ctx = makeCtxMock();
      await bot._triggerEvent('message:text', ctx);

      expect(ctx.reply).toHaveBeenCalledWith('response', { parse_mode: 'HTML' });
    });

    it('logs message metadata without raw text content', async () => {
      const ctx = makeCtxMock({ message: { text: 'super secret token', message_id: 10 } });

      await bot._triggerEvent('message:text', ctx);

      const payload = logger.info.mock.calls[0]?.[0];
      expect(payload).toMatchObject({ userId: 123, messageLength: 18 });
      expect(payload).not.toHaveProperty('text');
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
      expect(ctx.reply).toHaveBeenCalledWith('chunk1', { parse_mode: 'HTML' });
      expect(ctx.reply).toHaveBeenCalledWith('chunk2', { parse_mode: 'HTML' });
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

      expect(bot.api.sendMessage).toHaveBeenCalledWith(777, expect.any(String), expect.any(Object));
    });

    it('stops typing when switching away before the first streamed chunk arrives', async () => {
      sessionManager.getActiveSession.mockReturnValue({ id: 1 });
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      const typingCallCount = bot.api.sendChatAction.mock.calls.length;

      gateway.handleMessage.mockResolvedValueOnce({
        type: 'text',
        sessionId: 2,
        content: 'Switched',
        switchedSessionId: 2,
      });
      await bot._triggerEvent('message:text', makeCtxMock({ message: { text: '/switch 2', message_id: 96 } }));

      await vi.advanceTimersByTimeAsync(8000);
      expect(bot.api.sendChatAction.mock.calls.length).toBe(typingCallCount);
    });

    it('does not overwrite active chat when an unpaired user sends text', async () => {
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ from: { id: 123 }, chat: { id: 100 } }));

      bot.api.sendMessage.mockClear();
      gateway.isUserPaired.mockImplementation((id: number) => id === 123);
      gateway.handleMessage.mockResolvedValueOnce({
        type: 'error',
        sessionId: 0,
        content: 'You are not paired. Use /pair <code> to connect, or /start for instructions.',
      });

      await bot._triggerEvent('message:text', makeCtxMock({
        from: { id: 999 },
        chat: { id: 777 },
        message: { text: 'intrude', message_id: 50 },
      }));

      sessionManager.emit('assistant-text', { sessionId: 1, data: 'safe output' });
      await vi.advanceTimersByTimeAsync(600);

      expect(bot.api.sendMessage).toHaveBeenCalledWith(100, 'safe output', { parse_mode: 'HTML' });
      expect(bot.api.sendMessage).not.toHaveBeenCalledWith(777, 'safe output', { parse_mode: 'HTML' });
    });

    it('rejects non-private chats and keeps the active private chat unchanged', async () => {
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100, type: 'private' } }));

      bot.api.sendMessage.mockClear();
      const ctx = makeCtxMock({
        chat: { id: -200, type: 'group' },
        message: { text: 'group hello', message_id: 50 },
      });

      await bot._triggerEvent('message:text', ctx);

      expect(ctx.reply).toHaveBeenCalledWith('Please message me in a private chat.');
      expect(gateway.handleMessage).toHaveBeenCalledTimes(1);

      sessionManager.emit('assistant-text', { sessionId: 1, data: 'safe output' });
      await vi.advanceTimersByTimeAsync(600);

      expect(bot.api.sendMessage).toHaveBeenCalledWith(100, 'safe output', { parse_mode: 'HTML' });
      expect(bot.api.sendMessage).not.toHaveBeenCalledWith(-200, expect.anything());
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

  describe('media handlers', () => {
    it('registers message:photo, message:document, and message:video handlers', () => {
      expect(bot.on).toHaveBeenCalledWith('message:photo', expect.any(Function));
      expect(bot.on).toHaveBeenCalledWith('message:document', expect.any(Function));
      expect(bot.on).toHaveBeenCalledWith('message:video', expect.any(Function));
    });

    it('forwards photo messages to gateway.handleMediaMessage', async () => {
      const originalFetch = globalThis.fetch;
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        arrayBuffer: async () => Uint8Array.from([1, 2, 3]).buffer,
      } as any);

      const ctx = makeCtxMock({
        api: {
          token: 'test-token',
          getFile: vi.fn().mockResolvedValue({ file_path: 'photos/test.jpg' }),
        },
        message: {
          message_id: 22,
          caption: 'analyze this photo',
          photo: [
            { file_id: 'small-file', file_size: 10 },
            { file_id: 'large-file', file_size: 100 },
          ],
        },
      });

      await bot._triggerEvent('message:photo', ctx);

      expect(gateway.handleMediaMessage).toHaveBeenCalledWith(
        123,
        expect.objectContaining({
          caption: 'analyze this photo',
          attachments: [
            expect.objectContaining({ kind: 'image', mimeType: 'image/jpeg', base64Data: 'AQID' }),
          ],
        }),
      );

      globalThis.fetch = originalFetch;
    });

    it('rejects media messages early when user is not paired', async () => {
      gateway.isUserPaired.mockReturnValue(false);
      const ctx = makeCtxMock({
        api: {
          token: 'test-token',
          getFile: vi.fn().mockResolvedValue({ file_path: 'photos/test.jpg' }),
        },
        message: {
          message_id: 25,
          photo: [{ file_id: 'photo-id', file_size: 10 }],
        },
      });

      await bot._triggerEvent('message:photo', ctx);

      expect(ctx.reply).toHaveBeenCalledWith('You are not paired. Use /pair <code> to connect.');
      expect(ctx.api.getFile).not.toHaveBeenCalled();
      expect(gateway.handleMediaMessage).not.toHaveBeenCalled();
    });

    it('forwards image documents to gateway.handleMediaMessage', async () => {
      const originalFetch = globalThis.fetch;
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        arrayBuffer: async () => Uint8Array.from([4, 5, 6]).buffer,
      } as any);

      const ctx = makeCtxMock({
        api: {
          token: 'test-token',
          getFile: vi.fn().mockResolvedValue({ file_path: 'docs/test.png' }),
        },
        message: {
          message_id: 23,
          caption: 'analyze this document image',
          document: {
            file_id: 'doc-file',
            mime_type: 'image/png',
            file_name: 'test.png',
          },
        },
      });

      await bot._triggerEvent('message:document', ctx);

      expect(gateway.handleMediaMessage).toHaveBeenCalledWith(
        123,
        expect.objectContaining({
          caption: 'analyze this document image',
          attachments: [
            expect.objectContaining({ kind: 'image', mimeType: 'image/png', base64Data: 'BAUG' }),
          ],
        }),
      );

      globalThis.fetch = originalFetch;
    });

    it('forwards video messages to gateway.handleMediaMessage', async () => {
      const originalFetch = globalThis.fetch;
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        arrayBuffer: async () => Uint8Array.from([7, 8, 9]).buffer,
      } as any);

      const ctx = makeCtxMock({
        api: {
          token: 'test-token',
          getFile: vi.fn().mockResolvedValue({ file_path: 'videos/test.mp4' }),
        },
        message: {
          message_id: 24,
          caption: 'extract frame from this video',
          video: {
            file_id: 'video-file',
            mime_type: 'video/mp4',
            file_name: 'test.mp4',
          },
        },
      });

      await bot._triggerEvent('message:video', ctx);

      expect(gateway.handleMediaMessage).toHaveBeenCalledWith(
        123,
        expect.objectContaining({
          caption: 'extract frame from this video',
          attachments: [expect.objectContaining({ kind: expect.any(String) })],
        }),
      );

      globalThis.fetch = originalFetch;
    });

    it('uses extracted frame output for video happy path when frame extraction succeeds', async () => {
      const downloadedVideo = Uint8Array.from([7, 8, 9]);
      const extractedFrame = Uint8Array.from([10, 11, 12]);

      vi.spyOn(mediaModule, 'downloadTelegramFile').mockResolvedValueOnce(downloadedVideo);
      const extractSpy = vi.spyOn(mediaModule, 'extractVideoFrame').mockResolvedValueOnce(extractedFrame);
      const fallbackSpy = vi.spyOn(mediaModule, 'persistFallbackFile');

      const ctx = makeCtxMock({
        api: {
          token: 'test-token',
          getFile: vi.fn().mockResolvedValue({ file_path: 'videos/test.mp4' }),
        },
        message: {
          message_id: 124,
          caption: 'video happy path',
          video: {
            file_id: 'video-happy',
            mime_type: 'video/mp4',
            file_name: 'happy.mp4',
          },
        },
      });

      await bot._triggerEvent('message:video', ctx);

      expect(extractSpy).toHaveBeenCalledWith(downloadedVideo);
      expect(fallbackSpy).not.toHaveBeenCalled();
      expect(gateway.handleMediaMessage).toHaveBeenCalledWith(
        123,
        expect.objectContaining({
          caption: 'video happy path',
          attachments: [
            expect.objectContaining({ kind: 'image', mimeType: 'image/jpeg', base64Data: 'CgsM' }),
          ],
        }),
      );
    });

    it('uses kind: file (not image) for video fallback when frame extraction fails', async () => {
      const downloadedVideo = Uint8Array.from([7, 8, 9]);

      vi.spyOn(mediaModule, 'downloadTelegramFile').mockResolvedValueOnce(downloadedVideo);
      vi.spyOn(mediaModule, 'extractVideoFrame').mockRejectedValueOnce(new Error('ffmpeg not found'));
      vi.spyOn(mediaModule, 'persistFallbackFile').mockResolvedValueOnce('/tmp/fallback.mp4');

      const ctx = makeCtxMock({
        api: {
          token: 'test-token',
          getFile: vi.fn().mockResolvedValue({ file_path: 'videos/test.mp4' }),
        },
        message: {
          message_id: 125,
          caption: 'video fallback test',
          video: {
            file_id: 'video-fallback',
            mime_type: 'video/mp4',
            file_name: 'fallback.mp4',
          },
        },
      });

      await bot._triggerEvent('message:video', ctx);

      expect(gateway.handleMediaMessage).toHaveBeenCalledWith(
        123,
        expect.objectContaining({
          attachments: [
            expect.objectContaining({ kind: 'file', mimeType: 'video/mp4', filePath: '/tmp/fallback.mp4' }),
          ],
        }),
      );
    });
  });

  // --- Callback query handler ---

  describe('callback_query:data handler', () => {
    it('registers a callback_query:data handler', () => {
      expect(bot.on).toHaveBeenCalledWith('callback_query:data', expect.any(Function));
    });

    async function issuePermissionRequestAndGetCallbackData(sessionId: number, toolId: string): Promise<string> {
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      sessionManager.emit('permission-request', {
        sessionId,
        data: {
          id: toolId,
          tool: { type: 'tool_use', id: toolId, name: 'Bash', input: { command: 'ls' } },
        },
      });

      const callbackCall = bot.api.sendMessage.mock.calls.find(
        (c) => c[1] === 'permission-request-formatted' && c[2]?.reply_markup,
      );
      const callbackData = callbackCall?.[2]?.reply_markup?.inline_keyboard?.[0]?.[0]?.callback_data;
      expect(typeof callbackData).toBe('string');
      return callbackData as string;
    }

    it('rejects callback actions from unpaired users and does not forward permissions', async () => {
      gateway.isUserPaired.mockReturnValue(false);
      const ctx = makeCtxMock({
        from: { id: 999 },
        callbackQuery: { data: 'perm|s1|t1|allow' },
      });

      await bot._triggerEvent('callback_query:data', ctx);

      expect(ctx.answerCallbackQuery).toHaveBeenCalledWith({ text: 'Unauthorized' });
      expect(gateway.handlePermissionResponse).not.toHaveBeenCalled();
      expect(ctx.editMessageReplyMarkup).not.toHaveBeenCalled();
      expect(ctx.editMessageText).not.toHaveBeenCalled();
    });

    it('rejects callback payloads that do not use mapped approval tokens', async () => {
      const ctx = makeCtxMock({ callbackQuery: { data: 'perm|s1|t1|allow' } });

      await bot._triggerEvent('callback_query:data', ctx);

      expect(ctx.answerCallbackQuery).toHaveBeenCalledWith({ text: 'Approval expired' });
      expect(gateway.handlePermissionResponse).not.toHaveBeenCalled();
      expect(ctx.editMessageReplyMarkup).not.toHaveBeenCalled();
      expect(ctx.editMessageText).not.toHaveBeenCalled();
    });

    it('answers and edits message on allow', async () => {
      const callbackData = await issuePermissionRequestAndGetCallbackData(4, 'tool-allow');
      const ctx = makeCtxMock({ callbackQuery: { data: callbackData } });
      await bot._triggerEvent('callback_query:data', ctx);

      expect(gateway.handlePermissionResponse).toHaveBeenCalledWith('4', 'tool-allow', 'allow');
      expect(ctx.answerCallbackQuery).toHaveBeenCalledWith({ text: 'Allowed' });
      expect(ctx.editMessageText).toHaveBeenCalledWith('Permission allowed');
    });

    it('logs resolved permission metadata without the approval token', async () => {
      const callbackData = await issuePermissionRequestAndGetCallbackData(11, 'tool-safe-log');
      const ctx = makeCtxMock({ callbackQuery: { data: callbackData } });

      await bot._triggerEvent('callback_query:data', ctx);

      const logCall = logger.info.mock.calls.find(([, message]) => message === 'Permission response');
      expect(logCall).toBeDefined();
      expect(logCall?.[0]).toMatchObject({ action: 'allow', sessionId: '11', toolId: 'tool-safe-log' });
      expect(logCall?.[0]).not.toHaveProperty('data');
    });

    it('answers and edits message on deny', async () => {
      const callbackData = await issuePermissionRequestAndGetCallbackData(5, 'tool-deny');
      const denyCallbackData = callbackData.replace(/\|allow$/, '|deny');
      const ctx = makeCtxMock({ callbackQuery: { data: denyCallbackData } });
      await bot._triggerEvent('callback_query:data', ctx);

      expect(gateway.handlePermissionResponse).toHaveBeenCalledWith('5', 'tool-deny', 'deny');
      expect(ctx.answerCallbackQuery).toHaveBeenCalledWith({ text: 'Denied' });
      expect(ctx.editMessageText).toHaveBeenCalledWith('Permission denied');
    });

    it('consumes mapped approval token exactly once', async () => {
      const callbackData = await issuePermissionRequestAndGetCallbackData(7, 'tool-once');

      const firstCtx = makeCtxMock({ callbackQuery: { data: callbackData } });
      await bot._triggerEvent('callback_query:data', firstCtx);
      expect(gateway.handlePermissionResponse).toHaveBeenCalledWith('7', 'tool-once', 'allow');

      gateway.handlePermissionResponse.mockClear();
      const secondCtx = makeCtxMock({ callbackQuery: { data: callbackData } });
      await bot._triggerEvent('callback_query:data', secondCtx);

      expect(secondCtx.answerCallbackQuery).toHaveBeenCalledWith({ text: 'Approval expired' });
      expect(gateway.handlePermissionResponse).not.toHaveBeenCalled();
    });

    it('uses mapped session/tool identifiers even when callback payload session is tampered', async () => {
      const callbackData = await issuePermissionRequestAndGetCallbackData(9, 'tool-tamper');
      const token = callbackData.split('|')[2];
      const tampered = `perm|999|${token}|deny`;

      const ctx = makeCtxMock({ callbackQuery: { data: tampered } });
      await bot._triggerEvent('callback_query:data', ctx);

      expect(gateway.handlePermissionResponse).toHaveBeenCalledWith('9', 'tool-tamper', 'deny');
      expect(ctx.answerCallbackQuery).toHaveBeenCalledWith({ text: 'Denied' });
    });

    it('answers with error on invalid callback data', async () => {
      const ctx = makeCtxMock({ callbackQuery: { data: 'invalid' } });
      await bot._triggerEvent('callback_query:data', ctx);

      expect(ctx.answerCallbackQuery).toHaveBeenCalledWith({ text: 'Invalid action' });
      expect(ctx.editMessageText).not.toHaveBeenCalled();
    });

    it('forwards permission decision even if Telegram message edit fails', async () => {
      const callbackData = await issuePermissionRequestAndGetCallbackData(6, 'tool-edit-fail');
      const ctx = makeCtxMock({ callbackQuery: { data: callbackData } });
      ctx.editMessageReplyMarkup.mockRejectedValueOnce(Object.assign(new Error('edit failed'), { error_code: 400 }));

      await expect(bot._triggerEvent('callback_query:data', ctx)).resolves.toBeUndefined();

      expect(gateway.handlePermissionResponse).toHaveBeenCalledWith('6', 'tool-edit-fail', 'allow');
    });

    it('treats rejected permission responses as expired approvals', async () => {
      gateway.handlePermissionResponse.mockReturnValueOnce(false);
      const callbackData = await issuePermissionRequestAndGetCallbackData(12, 'tool-stale');
      const ctx = makeCtxMock({ callbackQuery: { data: callbackData } });

      await bot._triggerEvent('callback_query:data', ctx);

      expect(ctx.answerCallbackQuery).toHaveBeenCalledWith({ text: 'Approval expired' });
      expect(ctx.editMessageReplyMarkup).not.toHaveBeenCalled();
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

      expect(bot.api.sendMessage).toHaveBeenCalledWith(100, 'Hello from Claude', { parse_mode: 'HTML' });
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

      expect(bot.api.editMessageText).toHaveBeenCalledWith(100, 42, 'Hello World', { parse_mode: 'HTML' });
    });

    it('resets streaming state after /switch so new session starts fresh', async () => {
      sessionManager.getActiveSession.mockReturnValue({ id: 1 });
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      sessionManager.emit('assistant-text', { sessionId: 1, data: 'old' });
      await vi.advanceTimersByTimeAsync(600);

      gateway.handleMessage.mockResolvedValueOnce({
        type: 'text',
        sessionId: 2,
        content: 'Session changed',
        switchedSessionId: 2,
      });
      await bot._triggerEvent('message:text', makeCtxMock({ message: { text: '/switch 2', message_id: 88 } }));

      sessionManager.getActiveSession.mockReturnValue({ id: 2 });
      sessionManager.emit('assistant-text', { sessionId: 2, data: 'fresh' });
      await vi.advanceTimersByTimeAsync(600);

      expect(bot.api.sendMessage).toHaveBeenCalledWith(100, 'fresh', { parse_mode: 'HTML' });
      expect(bot.api.editMessageText).not.toHaveBeenCalledWith(100, 42, 'oldfresh', { parse_mode: 'HTML' });
    });

    it('resets streaming state immediately when the chat session is reset', async () => {
      sessionManager.getChatSession.mockReturnValue({ id: 100 });
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 100, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      sessionManager.emit('assistant-text', { sessionId: 100, data: 'old chat' });
      await vi.advanceTimersByTimeAsync(600);

      sessionManager.emit('chat-reset', { sessionId: 100, data: null });
      sessionManager.getChatSession.mockReturnValue({ id: 101 });

      sessionManager.emit('assistant-text', { sessionId: 101, data: 'new chat' });
      await vi.advanceTimersByTimeAsync(600);

      expect(bot.api.sendMessage).toHaveBeenCalledWith(100, 'new chat', { parse_mode: 'HTML' });
      expect(bot.api.editMessageText).not.toHaveBeenCalledWith(100, 42, 'old chatnew chat', { parse_mode: 'HTML' });
    });

    it('waits for an in-flight flush before switching sessions', async () => {
      sessionManager.getActiveSession.mockReturnValue({ id: 1 });
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      let resolveFlush!: (value: { message_id: number; chat: { id: number } }) => void;
      bot.api.sendMessage.mockImplementationOnce(() => new Promise((resolve) => {
        resolveFlush = resolve as (value: { message_id: number; chat: { id: number } }) => void;
      }));

      sessionManager.emit('assistant-text', { sessionId: 1, data: 'slow flush' });
      await vi.advanceTimersByTimeAsync(600);

      gateway.handleMessage.mockResolvedValueOnce({
        type: 'text',
        sessionId: 2,
        content: 'Switched',
        switchedSessionId: 2,
      });
      const switchPromise = bot._triggerEvent('message:text', makeCtxMock({ message: { text: '/switch 2', message_id: 87 } }));

      await Promise.resolve();
      expect(bot.api.sendMessage).toHaveBeenCalledTimes(1);

      resolveFlush({ message_id: 42, chat: { id: 100 } });
      await switchPromise;

      expect(bot.api.sendMessage).toHaveBeenCalledTimes(1);
      expect(bot.api.editMessageText).not.toHaveBeenCalledWith(100, 42, 'slow flush', { parse_mode: 'HTML' });
    });

    it('preserves throttled output when switching sessions before flush', async () => {
      sessionManager.getActiveSession.mockReturnValue({ id: 1 });
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      sessionManager.emit('assistant-text', { sessionId: 1, data: 'pending old' });
      await vi.advanceTimersByTimeAsync(200);

      gateway.handleMessage.mockResolvedValueOnce({
        type: 'text',
        sessionId: 2,
        content: 'Switched away',
        switchedSessionId: 2,
      });
      await bot._triggerEvent('message:text', makeCtxMock({ message: { text: '/switch 2', message_id: 89 } }));

      gateway.handleMessage.mockResolvedValueOnce({
        type: 'text',
        sessionId: 1,
        content: 'Switched back',
        switchedSessionId: 1,
      });
      await bot._triggerEvent('message:text', makeCtxMock({ message: { text: '/switch 1', message_id: 90 } }));

      expect(bot.api.sendMessage).toHaveBeenCalledWith(100, expect.stringContaining('pending old'));
    });

    it('does not replay already delivered text after switching away and back', async () => {
      sessionManager.getActiveSession.mockReturnValue({ id: 1 });
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      sessionManager.emit('assistant-text', { sessionId: 1, data: 'already delivered' });
      await vi.advanceTimersByTimeAsync(600);

      sessionManager.emit('assistant-text', { sessionId: 1, data: ' and more' });
      await vi.advanceTimersByTimeAsync(200);

      gateway.handleMessage.mockResolvedValueOnce({
        type: 'text',
        sessionId: 2,
        content: 'Switched away',
        switchedSessionId: 2,
      });
      await bot._triggerEvent('message:text', makeCtxMock({ message: { text: '/switch 2', message_id: 92 } }));

      gateway.handleMessage.mockResolvedValueOnce({
        type: 'text',
        sessionId: 1,
        content: 'Switched back',
        switchedSessionId: 1,
      });
      await bot._triggerEvent('message:text', makeCtxMock({ message: { text: '/switch 1', message_id: 93 } }));

      const backgroundCalls = bot.api.sendMessage.mock.calls.filter(
        (call) => call[1] === 'already delivered' || call[1] === 'and more' || call[1] === 'already delivered and more',
      );

      expect(backgroundCalls.filter((call) => call[1] === 'already delivered')).toHaveLength(1);
      expect(backgroundCalls).toContainEqual([100, 'and more']);
      expect(backgroundCalls.find((call) => call[1] === 'already delivered and more')).toBeUndefined();
    });

    it('keeps pending output when switching to the already active session', async () => {
      sessionManager.getActiveSession.mockReturnValue({ id: 1 });
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      sessionManager.emit('assistant-text', { sessionId: 1, data: 'still pending' });
      await vi.advanceTimersByTimeAsync(200);

      gateway.handleMessage.mockResolvedValueOnce({
        type: 'text',
        sessionId: 1,
        content: 'Still active',
        switchedSessionId: 1,
      });
      await bot._triggerEvent('message:text', makeCtxMock({ message: { text: '/switch 1', message_id: 94 } }));

      await vi.advanceTimersByTimeAsync(400);
      expect(bot.api.sendMessage).toHaveBeenCalledWith(100, 'still pending', { parse_mode: 'HTML' });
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

      await vi.advanceTimersByTimeAsync(200);
      // Still within 300ms throttle — still no new calls
      expect(bot.api.sendMessage.mock.calls.length).toBe(sendCountAfterThinking);
      expect(bot.api.editMessageText.mock.calls.length).toBe(editCountAfterThinking);

      await vi.advanceTimersByTimeAsync(150);
      // Now past 300ms — exactly one API call should have fired with all accumulated text
      const totalNewCalls =
        (bot.api.sendMessage.mock.calls.length - sendCountAfterThinking) +
        (bot.api.editMessageText.mock.calls.length - editCountAfterThinking);
      expect(totalNewCalls).toBe(1);

      // The accumulated text should contain all 5 chunks
      const allCalls = [
        ...bot.api.sendMessage.mock.calls.slice(sendCountAfterThinking),
        ...bot.api.editMessageText.mock.calls.slice(editCountAfterThinking),
      ];
      // arg[1] is always the text for both sendMessage(chatId, text, opts) and editMessageText(chatId, msgId, text, opts)
      expect(allCalls[0][1] === 'chunk0chunk1chunk2chunk3chunk4' || allCalls[0][2] === 'chunk0chunk1chunk2chunk3chunk4').toBe(true);
    });

    it('does not send when no activeChatId is set', () => {
      // Fire event before any message is received (no activeChatId)
      sessionManager.emit('assistant-text', { sessionId: 1, data: 'text' });

      expect(bot.api.sendMessage).not.toHaveBeenCalled();
    });

    it('sends streaming text with MarkdownV2 parse mode', async () => {
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      sessionManager.emit('assistant-text', { sessionId: 1, data: 'streamed text' });
      await vi.advanceTimersByTimeAsync(600);

      expect(bot.api.sendMessage).toHaveBeenCalledWith(100, 'streamed text', { parse_mode: 'HTML' });
    });

    it('edits streaming message with MarkdownV2 parse mode', async () => {
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      sessionManager.emit('assistant-text', { sessionId: 1, data: 'first' });
      await vi.advanceTimersByTimeAsync(600);

      sessionManager.emit('assistant-text', { sessionId: 1, data: ' second' });
      await vi.advanceTimersByTimeAsync(600);

      expect(bot.api.editMessageText).toHaveBeenCalledWith(100, 42, 'first second', { parse_mode: 'HTML' });
    });

    it('falls back to plain text when MarkdownV2 send fails', async () => {
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      bot.api.sendMessage
        .mockRejectedValueOnce(Object.assign(new Error('bad formatting'), { error_code: 400 }))
        .mockResolvedValueOnce({ message_id: 43, chat: { id: 100 } });

      sessionManager.emit('assistant-text', { sessionId: 1, data: 'fallback text' });
      await vi.advanceTimersByTimeAsync(600);

      expect(bot.api.sendMessage).toHaveBeenLastCalledWith(100, 'fallback text');
    });

    it('falls back to plain text when MarkdownV2 edit fails', async () => {
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      sessionManager.emit('assistant-text', { sessionId: 1, data: 'first' });
      await vi.advanceTimersByTimeAsync(600);

      bot.api.editMessageText
        .mockRejectedValueOnce(Object.assign(new Error('bad formatting'), { error_code: 400 }))
        .mockResolvedValueOnce({});

      sessionManager.emit('assistant-text', { sessionId: 1, data: ' second' });
      await vi.advanceTimersByTimeAsync(600);

      expect(bot.api.editMessageText).toHaveBeenLastCalledWith(100, 42, 'first second');
    });
  });

  describe('tool-use event forwarding', () => {
    it('sends a single status hint for tool use instead of full formatted message', async () => {
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      const toolData = { type: 'tool_use', id: 'abc', name: 'Bash', input: { command: 'ls' } };
      sessionManager.emit('tool-use', { sessionId: 1, data: toolData });

      // Should send a brief hint, not the full formatted tool-use
      const calls = bot.api.sendMessage.mock.calls;
      const hintCall = calls.find((c: unknown[]) => typeof c[1] === 'string' && c[1].includes('Running'));
      expect(hintCall).toBeDefined();
    });

    it('does not send when no activeChatId is set', () => {
      const toolData = { type: 'tool_use', id: 'abc', name: 'Bash', input: { command: 'ls' } };
      sessionManager.emit('tool-use', { sessionId: 1, data: toolData });

      expect(formatter.formatToolUse).not.toHaveBeenCalled();
    });

    it('sends a brief hint (not formatted tool use) for chat sessions', async () => {
      sessionManager.getChatSession.mockReturnValue({ id: 100 });
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 100, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      const toolData = { type: 'tool_use', id: 'abc', name: 'Read', input: { file_path: '/foo' } };
      sessionManager.emit('tool-use', { sessionId: 100, data: toolData });
      // flush microtasks so the async withRetry promise resolves
      await Promise.resolve();
      await Promise.resolve();

      expect(formatter.formatToolUse).not.toHaveBeenCalled();
      const calls = bot.api.sendMessage.mock.calls;
      const hintCall = calls.find((c) => typeof c[1] === 'string' && c[1].includes('Reading'));
      expect(hintCall).toBeDefined();
    });

    it('shows correct hints per tool name and edits in-place after first', async () => {
      sessionManager.getChatSession.mockReturnValue({ id: 100 });
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 100, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      // First tool: sends a new message
      const toolData1 = { type: 'tool_use', id: 'x', name: 'Bash', input: {} };
      sessionManager.emit('tool-use', { sessionId: 100, data: toolData1 });
      await Promise.resolve();
      await Promise.resolve();
      const sendCalls = bot.api.sendMessage.mock.calls.filter((c: unknown[]) => typeof c[1] === 'string' && c[1].includes('Running'));
      expect(sendCalls.length).toBeGreaterThan(0);

      // Second tool: edits the existing hint message instead of sending new one
      bot.api.editMessageText.mockClear();
      const toolData2 = { type: 'tool_use', id: 'y', name: 'Edit', input: {} };
      sessionManager.emit('tool-use', { sessionId: 100, data: toolData2 });
      await Promise.resolve();
      await Promise.resolve();
      const editCalls = bot.api.editMessageText.mock.calls.filter((c: unknown[]) => typeof c[2] === 'string' && c[2].includes('Editing'));
      expect(editCalls.length).toBeGreaterThan(0);
    });

    it('flushes buffered background text before later tool notifications', async () => {
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      sessionManager.emit('assistant-text', { sessionId: 2, data: 'background first' });
      sessionManager.emit('tool-use', {
        sessionId: 2,
        data: { type: 'tool_use', id: 'bg-tool', name: 'Bash', input: { command: 'ls' } },
      });

      gateway.handleMessage.mockResolvedValueOnce({
        type: 'text',
        sessionId: 2,
        content: 'Switched',
        switchedSessionId: 2,
      });
      await bot._triggerEvent('message:text', makeCtxMock({ message: { text: '/switch 2', message_id: 91 } }));

      const flushedCalls = bot.api.sendMessage.mock.calls.filter(
        (call) => call[1] === 'background first' || call[1] === 'tool-use-formatted',
      );

      expect(flushedCalls).toEqual([
        [100, 'background first'],
        [100, 'tool-use-formatted', { parse_mode: 'HTML' }],
      ]);
    });

    it('deletes the tool hint when the first assistant-text arrives for a chat session', async () => {
      sessionManager.getChatSession.mockReturnValue({ id: 100 });
      bot.api.sendMessage.mockResolvedValueOnce({ message_id: 77, chat: { id: 100 } });
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 100, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      // Tool hint is sent — sendMessage resolves with message_id 77
      const toolData = { type: 'tool_use', id: 'h1', name: 'Read', input: {} };
      sessionManager.emit('tool-use', { sessionId: 100, data: toolData });
      // Allow withRetry + .then to complete (multiple microtask hops)
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();

      // First assistant-text should delete the hint message (id 77)
      sessionManager.emit('assistant-text', { sessionId: 100, data: 'response' });

      expect(bot.api.deleteMessage).toHaveBeenCalledWith(100, 77);
    });

    it('only deletes the hint once (not on subsequent assistant-text events)', async () => {
      sessionManager.getChatSession.mockReturnValue({ id: 100 });
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 100, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      const toolData = { type: 'tool_use', id: 'h2', name: 'Read', input: {} };
      sessionManager.emit('tool-use', { sessionId: 100, data: toolData });
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();

      sessionManager.emit('assistant-text', { sessionId: 100, data: 'first' });
      sessionManager.emit('assistant-text', { sessionId: 100, data: ' second' });

      expect(bot.api.deleteMessage).toHaveBeenCalledTimes(1);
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
      await Promise.resolve();

      expect(formatter.formatResult).toHaveBeenCalledWith(resultData);
      expect(bot.api.sendMessage).toHaveBeenCalledWith(100, 'result-formatted', { parse_mode: 'HTML' });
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

    it('flushes the last pending streamed chunk before sending the result message', async () => {
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      sessionManager.emit('assistant-text', { sessionId: 1, data: 'tail text' });
      await vi.advanceTimersByTimeAsync(200);

      const resultData = {
        type: 'result',
        subtype: 'success',
        is_error: false,
        duration_ms: 1000,
        result: 'done',
        session_id: 'abc',
        total_cost_usd: 0.01,
      };
      sessionManager.emit('result', { sessionId: 1, data: resultData });
      await vi.advanceTimersByTimeAsync(0);

      const relevantCalls = bot.api.sendMessage.mock.calls.filter(
        (call) => call[1] === 'tail text' || call[1] === 'result-formatted',
      );

      expect(relevantCalls).toEqual([
        [100, 'tail text', { parse_mode: 'HTML' }],
        [100, 'result-formatted', { parse_mode: 'HTML' }],
      ]);
    });

    it('waits for in-flight flush completions before starting the next chat prompt', async () => {
      sessionManager.getChatSession.mockReturnValue({ id: 100 });
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 100, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      let resolveFlush!: (value: { message_id: number; chat: { id: number } }) => void;
      bot.api.sendMessage.mockImplementationOnce(() => new Promise((resolve) => {
        resolveFlush = resolve as (value: { message_id: number; chat: { id: number } }) => void;
      }));

      sessionManager.emit('assistant-text', { sessionId: 100, data: 'slow flush' });
      await vi.advanceTimersByTimeAsync(600);

      sessionManager.emit('result', {
        sessionId: 100,
        data: {
          type: 'result',
          subtype: 'success',
          is_error: false,
          duration_ms: 1000,
          result: 'done',
          session_id: 'chat-session',
          total_cost_usd: 0.01,
        },
      });

      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 100, content: '' });
      const nextPromptPromise = bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 }, message: { text: 'next prompt', message_id: 97 } }));

      await vi.advanceTimersByTimeAsync(0);
      expect(bot.api.sendMessage).toHaveBeenCalledTimes(1);

      resolveFlush({ message_id: 42, chat: { id: 100 } });
      await nextPromptPromise;
      await vi.advanceTimersByTimeAsync(0);

      bot.api.sendMessage.mockResolvedValueOnce({ message_id: 99, chat: { id: 100 } });
      sessionManager.emit('assistant-text', { sessionId: 100, data: 'fresh chat' });
      await vi.advanceTimersByTimeAsync(600);

      expect(bot.api.sendMessage).toHaveBeenCalledWith(100, 'fresh chat', { parse_mode: 'HTML' });
      expect(bot.api.editMessageText).not.toHaveBeenCalledWith(100, 42, 'fresh chat', { parse_mode: 'HTML' });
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

    it('does not retry sendMessage on 5xx (send is not idempotent)', async () => {
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      const transientError = Object.assign(new Error('temporary'), { error_code: 500 });
      bot.api.sendMessage.mockRejectedValueOnce(transientError);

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

      await vi.advanceTimersByTimeAsync(3000);
      // 5xx is not retried for send operations — only one attempt is made
      expect(bot.api.sendMessage).toHaveBeenCalledTimes(1);
    });

    it('queues background session updates and flushes them after /switch', async () => {
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      const resultData = {
        type: 'result',
        subtype: 'success',
        is_error: false,
        duration_ms: 1200,
        result: 'bg done',
        session_id: 'bg',
        total_cost_usd: 0.01,
      };

      sessionManager.emit('assistant-text', { sessionId: 2, data: 'background chunk' });
      sessionManager.emit('result', { sessionId: 2, data: resultData });

      expect(bot.api.sendMessage).not.toHaveBeenCalled();

      gateway.handleMessage.mockResolvedValueOnce({
        type: 'text',
        sessionId: 2,
        content: 'Session switched',
        switchedSessionId: 2,
      });
      await bot._triggerEvent('message:text', makeCtxMock({ message: { text: '/switch 2', message_id: 99 } }));

      expect(bot.api.sendMessage).toHaveBeenCalledWith(100, expect.stringContaining('background chunk'));
    });

    it('sends a brief completion notification when a background session completes', async () => {
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      const resultData = {
        type: 'result', subtype: 'success', is_error: false,
        duration_ms: 2000, result: 'done', session_id: 'bg', total_cost_usd: 0.01,
      };
      sessionManager.emit('result', { sessionId: 2, data: resultData });

      // Completion notification is queued (not sent immediately)
      expect(bot.api.sendMessage).not.toHaveBeenCalled();

      // It flushes when switching to that session
      gateway.handleMessage.mockResolvedValueOnce({
        type: 'text', sessionId: 2, content: 'Switched', switchedSessionId: 2,
      });
      await bot._triggerEvent('message:text', makeCtxMock({ message: { text: '/switch 2', message_id: 100 } }));

      const completedCalls = bot.api.sendMessage.mock.calls.filter(
        (c) => typeof c[1] === 'string' && c[1].includes('Session #2 completed'),
      );
      expect(completedCalls).toHaveLength(1);
    });
  });

  describe('prompt-timeout event forwarding', () => {
    it('sends timeout notification for active session', async () => {
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      sessionManager.emit('prompt-timeout', { sessionId: 1, data: { timeoutMs: 60000 } });
      await Promise.resolve();

      expect(bot.api.sendMessage).toHaveBeenCalledWith(100, expect.stringContaining('timed out'));
    });

    it('stops typing indicator after timeout notification', async () => {
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      const beforeTimeout = bot.api.sendChatAction.mock.calls.length;
      sessionManager.emit('prompt-timeout', { sessionId: 1, data: { timeoutMs: 60000 } });

      await vi.advanceTimersByTimeAsync(8000);
      expect(bot.api.sendChatAction.mock.calls.length).toBe(beforeTimeout);
    });

    it('keeps queued background updates when first flush fails', async () => {
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      sessionManager.emit('prompt-timeout', { sessionId: 2, data: { timeoutMs: 5000 } });

      bot.api.sendMessage.mockRejectedValueOnce(Object.assign(new Error('bad request'), { error_code: 400 }));
      gateway.handleMessage.mockResolvedValueOnce({
        type: 'text',
        sessionId: 2,
        content: 'Switch accepted',
        switchedSessionId: 2,
      });
      await bot._triggerEvent('message:text', makeCtxMock({ message: { text: '/switch 2', message_id: 30 } }));

      bot.api.sendMessage.mockResolvedValueOnce({ message_id: 101, chat: { id: 100 } });
      gateway.handleMessage.mockResolvedValueOnce({
        type: 'text',
        sessionId: 2,
        content: 'Switch accepted',
        switchedSessionId: 2,
      });
      await bot._triggerEvent('message:text', makeCtxMock({ message: { text: '/switch 2', message_id: 31 } }));

      expect(bot.api.sendMessage).toHaveBeenCalledTimes(2);
      expect(bot.api.sendMessage).toHaveBeenLastCalledWith(100, expect.stringContaining('Session #2 timed out'));
    });

    it('clears queued background updates when session exits but sends exit notification', async () => {
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      sessionManager.emit('prompt-timeout', { sessionId: 2, data: { timeoutMs: 5000 } });
      sessionManager.emit('exit', { sessionId: 2, data: 0 });
      await Promise.resolve();
      await Promise.resolve();

      // Exit notification is sent immediately for background sessions
      const exitCalls = bot.api.sendMessage.mock.calls.filter(
        (c) => typeof c[1] === 'string' && c[1].includes('Session #2 exited'),
      );
      expect(exitCalls).toHaveLength(1);

      bot.api.sendMessage.mockClear();

      gateway.handleMessage.mockResolvedValueOnce({
        type: 'text',
        sessionId: 2,
        content: 'Switched',
        switchedSessionId: 2,
      });
      await bot._triggerEvent('message:text', makeCtxMock({ message: { text: '/switch 2', message_id: 32 } }));

      // Old queued messages (prompt-timeout) are cleared — not sent after switch
      const timeoutCalls = bot.api.sendMessage.mock.calls.filter(
        (c) => typeof c[1] === 'string' && c[1].includes('timed out'),
      );
      expect(timeoutCalls).toHaveLength(0);
    });
  });

  describe('crashed event forwarding', () => {
    it('sends a crash notification message', async () => {
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      sessionManager.emit('crashed', { sessionId: 1, data: undefined });
      await Promise.resolve();

      expect(bot.api.sendMessage).toHaveBeenCalledWith(100, expect.stringContaining('crashed'));
    });

    it('includes the session ID in the crash notification', async () => {
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      sessionManager.emit('crashed', { sessionId: 7, data: undefined });
      await Promise.resolve();

      const calls = bot.api.sendMessage.mock.calls;
      const crashCall = calls.find((c) => c[1].includes('crashed') || c[1].includes('7'));
      expect(crashCall).toBeDefined();
    });

    it('does not send when no activeChatId is set', () => {
      sessionManager.emit('crashed', { sessionId: 1, data: undefined });

      expect(bot.api.sendMessage).not.toHaveBeenCalled();
    });

    it('stops typing indicator when the active session exits', async () => {
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      const sendChatActionCount = bot.api.sendChatAction.mock.calls.length;
      sessionManager.emit('exit', { sessionId: 1, data: 0 });

      await vi.advanceTimersByTimeAsync(8000);
      expect(bot.api.sendChatAction.mock.calls.length).toBe(sendChatActionCount);
    });

    it('flushes queued output for a newly active session after implicit exit-based switch', async () => {
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      sessionManager.emit('assistant-text', { sessionId: 2, data: 'background after exit' });
      sessionManager.getActiveSession.mockReturnValue({ id: 2 });

      sessionManager.emit('exit', { sessionId: 1, data: 0 });
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();

      expect(bot.api.sendMessage).toHaveBeenCalledWith(100, 'background after exit');
    });

    it('does not duplicate background queue sends when switch and exit flush concurrently', async () => {
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      sessionManager.emit('prompt-timeout', { sessionId: 2, data: { timeoutMs: 5000 } });

      let resolveSend!: (value: { message_id: number; chat: { id: number } }) => void;
      let notifySendStarted!: () => void;
      const sendStarted = new Promise<void>((resolve) => {
        notifySendStarted = resolve;
      });
      bot.api.sendMessage.mockImplementationOnce(() => new Promise((resolve) => {
        notifySendStarted();
        resolveSend = resolve as (value: { message_id: number; chat: { id: number } }) => void;
      }));

      gateway.handleMessage.mockResolvedValueOnce({
        type: 'text',
        sessionId: 2,
        content: 'Switched',
        switchedSessionId: 2,
      });
      const switchPromise = bot._triggerEvent('message:text', makeCtxMock({ message: { text: '/switch 2', message_id: 98 } }));
      await sendStarted;

      sessionManager.getActiveSession.mockReturnValue({ id: 2 });
      sessionManager.emit('exit', { sessionId: 1, data: 0 });

      resolveSend({ message_id: 101, chat: { id: 100 } });
      await switchPromise;
      await Promise.resolve();
      await Promise.resolve();

      const timeoutCalls = bot.api.sendMessage.mock.calls.filter(
        (call) => typeof call[1] === 'string' && call[1].includes('Session #2 timed out'),
      );
      expect(timeoutCalls).toHaveLength(1);
    });

    it('sends an exit notification immediately when a background session exits', async () => {
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      sessionManager.emit('exit', { sessionId: 2, data: 0 });
      await Promise.resolve();
      await Promise.resolve();

      const exitCalls = bot.api.sendMessage.mock.calls.filter(
        (c) => typeof c[1] === 'string' && c[1].includes('Session #2 exited'),
      );
      expect(exitCalls).toHaveLength(1);
    });

    it('does not send exit notification when the active session itself exits', async () => {
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      sessionManager.emit('exit', { sessionId: 1, data: 0 });
      await Promise.resolve();
      await Promise.resolve();

      const exitCalls = bot.api.sendMessage.mock.calls.filter(
        (c) => typeof c[1] === 'string' && c[1].includes('exited'),
      );
      expect(exitCalls).toHaveLength(0);
    });
  });

  describe('permission-request event forwarding', () => {
    it('sends permission request with inline keyboard', async () => {
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      const requestData = {
        id: 'tool-123',
        tool: { type: 'tool_use', id: 'tool-123', name: 'Bash', input: { command: 'rm -rf /tmp/x' } },
      };
      sessionManager.emit('permission-request', { sessionId: 2, data: requestData });

      expect(formatter.formatPermissionRequest).toHaveBeenCalledWith(requestData, 2);
      expect(bot.api.sendMessage).toHaveBeenCalledWith(
        100,
        'permission-request-formatted',
        expect.objectContaining({ reply_markup: expect.any(Object) }),
      );
    });

    it('forwards callback response using mapped session/tool identifiers', async () => {
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      const requestData = {
        id: 'tool-real-999',
        tool: { type: 'tool_use', id: 'tool-real-999', name: 'Bash', input: { command: 'ls' } },
      };
      sessionManager.emit('permission-request', { sessionId: 7, data: requestData });

      const callbackCall = bot.api.sendMessage.mock.calls.find(
        (c) => c[1] === 'permission-request-formatted' && c[2]?.reply_markup,
      );
      const callbackData = callbackCall?.[2]?.reply_markup?.inline_keyboard?.[0]?.[0]?.callback_data;
      expect(typeof callbackData).toBe('string');

      const ctx = makeCtxMock({ callbackQuery: { data: callbackData } });
      await bot._triggerEvent('callback_query:data', ctx);

      expect(gateway.handlePermissionResponse).toHaveBeenCalledWith('7', 'tool-real-999', 'allow');
    });

    it('notifies when permission was auto-denied after timeout', async () => {
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      sessionManager.emit('permission-timeout', {
        sessionId: 2,
        data: { id: 'tool-123', tool: { name: 'Bash' }, allowed: false },
      });

      const timeoutCall = bot.api.sendMessage.mock.calls.find(
        (c) => typeof c[1] === 'string' && c[1].includes('Auto-denied'),
      );
      expect(timeoutCall).toBeDefined();
    });

    it('never reports permission timeout as auto-allowed', async () => {
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      sessionManager.emit('permission-timeout', {
        sessionId: 2,
        data: { id: 'tool-allowed', tool: { name: 'Bash' }, allowed: true } as any,
      });

      expect(bot.api.sendMessage).toHaveBeenCalledWith(
        100,
        '⚠️ Auto-denied after timeout for Session #2: Bash (tool-allowed)',
      );

      const autoAllowedCall = bot.api.sendMessage.mock.calls.find(
        (c) => typeof c[1] === 'string' && c[1].includes('Auto-allowed'),
      );
      expect(autoAllowedCall).toBeUndefined();
    });

    it('rejects expired mapped approval token', async () => {
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      sessionManager.emit('permission-request', {
        sessionId: 3,
        data: {
          id: 'tool-expired',
          tool: { type: 'tool_use', id: 'tool-expired', name: 'Bash', input: { command: 'ls' } },
        },
      });

      const callbackCall = bot.api.sendMessage.mock.calls.find(
        (c) => c[1] === 'permission-request-formatted' && c[2]?.reply_markup,
      );
      const callbackData = callbackCall?.[2]?.reply_markup?.inline_keyboard?.[0]?.[0]?.callback_data;
      expect(typeof callbackData).toBe('string');

      vi.advanceTimersByTime(10 * 60 * 1000 + 1);
      const ctx = makeCtxMock({ callbackQuery: { data: callbackData } });
      await bot._triggerEvent('callback_query:data', ctx);

      expect(ctx.answerCallbackQuery).toHaveBeenCalledWith({ text: 'Approval expired' });
      expect(gateway.handlePermissionResponse).not.toHaveBeenCalledWith('3', 'tool-expired', 'allow');
    });

    it('invalidates mapped approval token after permission-timeout event', async () => {
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      sessionManager.emit('permission-request', {
        sessionId: 8,
        data: {
          id: 'tool-auto',
          tool: { type: 'tool_use', id: 'tool-auto', name: 'Bash', input: { command: 'ls' } },
        },
      });

      const callbackCall = bot.api.sendMessage.mock.calls.find(
        (c) => c[1] === 'permission-request-formatted' && c[2]?.reply_markup,
      );
      const callbackData = callbackCall?.[2]?.reply_markup?.inline_keyboard?.[0]?.[0]?.callback_data;
      expect(typeof callbackData).toBe('string');

      sessionManager.emit('permission-timeout', {
        sessionId: 8,
        data: { id: 'tool-auto', tool: { name: 'Bash' }, allowed: false },
      });

      gateway.handlePermissionResponse.mockClear();
      const ctx = makeCtxMock({ callbackQuery: { data: callbackData } });
      await bot._triggerEvent('callback_query:data', ctx);

      expect(gateway.handlePermissionResponse).not.toHaveBeenCalled();
      expect(ctx.answerCallbackQuery).toHaveBeenCalledWith({ text: 'Approval expired' });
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

  // --- Additional branch coverage ---

  describe('message:text handler - edge cases', () => {
    it('does nothing when ctx.from is missing', async () => {
      const ctx = makeCtxMock({ from: undefined });
      await bot._triggerEvent('message:text', ctx);
      expect(ctx.reply).not.toHaveBeenCalled();
      expect(gateway.handleMessage).not.toHaveBeenCalled();
    });

    it('flushes accumulated chat session text when switching away from a chat session', async () => {
      sessionManager.getChatSession.mockReturnValue({ id: 1 });
      sessionManager.getActiveSession.mockReturnValue({ id: 1 });

      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      sessionManager.emit('assistant-text', { sessionId: 1, data: 'partial chat text' });
      await vi.advanceTimersByTimeAsync(200);

      sessionManager.getActiveSession.mockReturnValue({ id: 2 });
      // Use non-empty content so sendGatewayResponse skips resetSafely,
      // preserving the streaming state so switchedSessionId branch can flush it
      gateway.handleMessage.mockResolvedValueOnce({
        type: 'text',
        sessionId: 2,
        content: 'Switched to session 2',
        switchedSessionId: 2,
      });
      await bot._triggerEvent('message:text', makeCtxMock({ message: { text: '/switch 2', message_id: 5200 } }));

      expect(bot.api.sendMessage).toHaveBeenCalledWith(100, 'partial chat text', { parse_mode: 'HTML' });
    });

    it('does not set activeChatId when user is never paired', async () => {
      gateway.isUserPaired.mockReturnValue(false);
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 0, content: 'not paired' });

      const ctx = makeCtxMock({ chat: { id: 9999 } });
      await bot._triggerEvent('message:text', ctx);

      bot.api.sendMessage.mockClear();
      sessionManager.emit('assistant-text', { sessionId: 1, data: 'should not go to 9999' });
      await vi.advanceTimersByTimeAsync(600);

      const callsTo9999 = bot.api.sendMessage.mock.calls.filter((c) => c[0] === 9999);
      expect(callsTo9999).toHaveLength(0);
    });

    it('sendGatewayResponse does not set streaming session when sessionId is 0', async () => {
      // First set activeChatId
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      // Response with sessionId=0 should skip setStreamingSessionId
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 0, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({
        chat: { id: 100 },
        message: { text: '/help', message_id: 5202 },
      }));

      expect(gateway.handleMessage).toHaveBeenCalledTimes(2);
    });
  });

  describe('message:photo handler - edge cases', () => {
    it('does nothing when ctx.from is missing', async () => {
      const ctx = makeCtxMock({ from: undefined, message: { message_id: 5030, photo: [] } });
      await bot._triggerEvent('message:photo', ctx);
      expect(ctx.reply).not.toHaveBeenCalled();
    });

    it('rejects non-private photo messages', async () => {
      const ctx = makeCtxMock({
        chat: { id: -200, type: 'group' },
        message: { message_id: 5031, photo: [{ file_id: 'x', file_size: 10 }] },
      });
      await bot._triggerEvent('message:photo', ctx);
      expect(ctx.reply).toHaveBeenCalledWith('Please message me in a private chat.');
      expect(gateway.handleMediaMessage).not.toHaveBeenCalled();
    });

    it('replies with error when photos array is empty', async () => {
      const ctx = makeCtxMock({
        message: { message_id: 5032, photo: [] },
      });
      await bot._triggerEvent('message:photo', ctx);
      expect(ctx.reply).toHaveBeenCalledWith('No photo received.');
    });

    it('replies with error when photos field is undefined', async () => {
      const ctx = makeCtxMock({
        message: { message_id: 5033 },
      });
      await bot._triggerEvent('message:photo', ctx);
      expect(ctx.reply).toHaveBeenCalledWith('No photo received.');
    });

    it('catches download errors and replies with failure message', async () => {
      vi.spyOn(mediaModule, 'downloadTelegramFile').mockRejectedValueOnce(new Error('network error'));

      const ctx = makeCtxMock({
        api: { token: 'test', getFile: vi.fn().mockResolvedValue({ file_path: 'x.jpg' }) },
        message: {
          message_id: 5034,
          photo: [{ file_id: 'photo-err', file_size: 10 }],
        },
      });
      await bot._triggerEvent('message:photo', ctx);
      expect(ctx.reply).toHaveBeenCalledWith('Failed to process photo. Please try again.');
      expect(logger.error).toHaveBeenCalled();
    });

    it('selects the photo with largest file_size', async () => {
      const downloadSpy = vi.spyOn(mediaModule, 'downloadTelegramFile').mockResolvedValueOnce(Uint8Array.from([1]));

      const ctx = makeCtxMock({
        api: { token: 'test', getFile: vi.fn().mockResolvedValue({ file_path: 'x.jpg' }) },
        message: {
          message_id: 5035,
          photo: [
            { file_id: 'small', file_size: 5 },
            { file_id: 'large', file_size: 500 },
            { file_id: 'medium', file_size: 50 },
          ],
        },
      });
      await bot._triggerEvent('message:photo', ctx);
      expect(downloadSpy).toHaveBeenCalledWith(expect.anything(), 'large');
    });

    it('handles photos with undefined file_size (defaults to 0)', async () => {
      const downloadSpy = vi.spyOn(mediaModule, 'downloadTelegramFile').mockResolvedValueOnce(Uint8Array.from([1]));

      const ctx = makeCtxMock({
        api: { token: 'test', getFile: vi.fn().mockResolvedValue({ file_path: 'x.jpg' }) },
        message: {
          message_id: 5036,
          photo: [{ file_id: 'no-size-1' }, { file_id: 'no-size-2' }],
        },
      });
      await bot._triggerEvent('message:photo', ctx);
      expect(downloadSpy).toHaveBeenCalled();
    });
  });

  describe('message:document handler - edge cases', () => {
    it('does nothing when ctx.from is missing', async () => {
      const ctx = makeCtxMock({
        from: undefined,
        message: { message_id: 5040, document: { file_id: 'doc1', mime_type: 'image/png' } },
      });
      await bot._triggerEvent('message:document', ctx);
      expect(ctx.reply).not.toHaveBeenCalled();
    });

    it('rejects non-private document messages', async () => {
      const ctx = makeCtxMock({
        chat: { id: -200, type: 'group' },
        message: { message_id: 5041, document: { file_id: 'doc1', mime_type: 'image/png' } },
      });
      await bot._triggerEvent('message:document', ctx);
      expect(ctx.reply).toHaveBeenCalledWith('Please message me in a private chat.');
    });

    it('replies with error when document has no file_id', async () => {
      const ctx = makeCtxMock({
        message: { message_id: 5042, document: { mime_type: 'image/png' } },
      });
      await bot._triggerEvent('message:document', ctx);
      expect(ctx.reply).toHaveBeenCalledWith('No document received.');
    });

    it('replies with error when document is undefined', async () => {
      const ctx = makeCtxMock({
        message: { message_id: 5043 },
      });
      await bot._triggerEvent('message:document', ctx);
      expect(ctx.reply).toHaveBeenCalledWith('No document received.');
    });

    it('rejects non-image MIME types', async () => {
      const ctx = makeCtxMock({
        message: {
          message_id: 5044,
          document: { file_id: 'doc2', mime_type: 'application/pdf' },
        },
      });
      await bot._triggerEvent('message:document', ctx);
      expect(ctx.reply).toHaveBeenCalledWith('Only image documents are supported right now.');
      expect(gateway.handleMediaMessage).not.toHaveBeenCalled();
    });

    it('rejects document with undefined mime_type (defaults to empty string)', async () => {
      const ctx = makeCtxMock({
        message: {
          message_id: 5045,
          document: { file_id: 'doc3' },
        },
      });
      await bot._triggerEvent('message:document', ctx);
      expect(ctx.reply).toHaveBeenCalledWith('Only image documents are supported right now.');
    });

    it('catches download errors and replies with failure message', async () => {
      vi.spyOn(mediaModule, 'downloadTelegramFile').mockRejectedValueOnce(new Error('network'));

      const ctx = makeCtxMock({
        api: { token: 'test', getFile: vi.fn().mockResolvedValue({ file_path: 'doc.png' }) },
        message: {
          message_id: 5046,
          document: { file_id: 'doc-err', mime_type: 'image/png' },
        },
      });
      await bot._triggerEvent('message:document', ctx);
      expect(ctx.reply).toHaveBeenCalledWith('Failed to process document image. Please try again.');
      expect(logger.error).toHaveBeenCalled();
    });
  });

  describe('message:video handler - edge cases', () => {
    it('does nothing when ctx.from is missing', async () => {
      const ctx = makeCtxMock({
        from: undefined,
        message: { message_id: 5050, video: { file_id: 'vid1' } },
      });
      await bot._triggerEvent('message:video', ctx);
      expect(ctx.reply).not.toHaveBeenCalled();
    });

    it('rejects non-private video messages', async () => {
      const ctx = makeCtxMock({
        chat: { id: -300, type: 'group' },
        message: { message_id: 5051, video: { file_id: 'vid1' } },
      });
      await bot._triggerEvent('message:video', ctx);
      expect(ctx.reply).toHaveBeenCalledWith('Please message me in a private chat.');
    });

    it('replies with error when video has no file_id', async () => {
      const ctx = makeCtxMock({
        message: { message_id: 5052, video: {} },
      });
      await bot._triggerEvent('message:video', ctx);
      expect(ctx.reply).toHaveBeenCalledWith('No video received.');
    });

    it('replies with error when video field is undefined', async () => {
      const ctx = makeCtxMock({
        message: { message_id: 5053 },
      });
      await bot._triggerEvent('message:video', ctx);
      expect(ctx.reply).toHaveBeenCalledWith('No video received.');
    });

    it('catches outer download error and replies with failure message', async () => {
      vi.spyOn(mediaModule, 'downloadTelegramFile').mockRejectedValueOnce(new Error('network'));

      const ctx = makeCtxMock({
        api: { token: 'test', getFile: vi.fn().mockResolvedValue({ file_path: 'vid.mp4' }) },
        message: {
          message_id: 5054,
          video: { file_id: 'vid-err' },
        },
      });
      await bot._triggerEvent('message:video', ctx);
      expect(ctx.reply).toHaveBeenCalledWith('Failed to process video. Please try again.');
      expect(logger.error).toHaveBeenCalled();
    });
  });

  describe('callback_query:data - approval expiry by TTL', () => {
    it('rejects an approval that has passed its TTL', async () => {
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      sessionManager.emit('permission-request', {
        sessionId: 20,
        data: {
          id: 'tool-ttl',
          tool: { type: 'tool_use', id: 'tool-ttl', name: 'Bash', input: {} },
        },
      });

      const callbackCall = bot.api.sendMessage.mock.calls.find(
        (c) => c[1] === 'permission-request-formatted' && c[2]?.reply_markup,
      );
      const callbackData = callbackCall?.[2]?.reply_markup?.inline_keyboard?.[0]?.[0]?.callback_data;
      expect(typeof callbackData).toBe('string');

      vi.advanceTimersByTime(10 * 60 * 1000 + 1);

      const ctx = makeCtxMock({ callbackQuery: { data: callbackData } });
      await bot._triggerEvent('callback_query:data', ctx);

      expect(ctx.answerCallbackQuery).toHaveBeenCalledWith({ text: 'Approval expired' });
      expect(gateway.handlePermissionResponse).not.toHaveBeenCalled();
    });
  });

  describe('assistant-text - non-string data', () => {
    it('does not throw when data is a non-string value', async () => {
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      expect(() => {
        sessionManager.emit('assistant-text', { sessionId: 1, data: { someField: 'value' } });
      }).not.toThrow();
      await vi.advanceTimersByTimeAsync(600);
    });

    it('does not queue background text when data is not a string', async () => {
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      sessionManager.getActiveSession.mockReturnValue({ id: 1 });
      sessionManager.getChatSession.mockReturnValue(null);

      sessionManager.emit('assistant-text', { sessionId: 2, data: 42 });

      gateway.handleMessage.mockResolvedValueOnce({
        type: 'text', sessionId: 2, content: '', switchedSessionId: 2,
      });
      await bot._triggerEvent('message:text', makeCtxMock({ message: { text: '/switch 2', message_id: 5300 } }));

      const dataCalls = bot.api.sendMessage.mock.calls.filter((c) => c[1] === 42 || c[1] === '42');
      expect(dataCalls).toHaveLength(0);
    });
  });

  describe('isBackgroundCodeSession - no active session', () => {
    it('does not queue tool-use when there is no active session', async () => {
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      sessionManager.getActiveSession.mockReturnValue(null);
      sessionManager.getChatSession.mockReturnValue(null);

      const toolData = { type: 'tool_use', id: 'xyz', name: 'Bash', input: {} };
      sessionManager.emit('tool-use', { sessionId: 5, data: toolData });

      expect(bot.api.sendMessage).not.toHaveBeenCalled();
    });
  });

  describe('chat-reset - streaming session does not match', () => {
    it('does not finalize streaming for a different session on chat-reset', async () => {
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      sessionManager.emit('assistant-text', { sessionId: 1, data: 'active text' });
      await vi.advanceTimersByTimeAsync(600);

      sessionManager.emit('chat-reset', { sessionId: 99, data: null });
      await Promise.resolve();

      sessionManager.emit('assistant-text', { sessionId: 1, data: ' continued' });
      await vi.advanceTimersByTimeAsync(600);

      expect(bot.api.editMessageText).toHaveBeenCalledWith(100, 42, 'active text continued', { parse_mode: 'HTML' });
    });
  });

  describe('prompt-timeout - additional branches', () => {
    it('does nothing when activeChatId is not set', () => {
      sessionManager.emit('prompt-timeout', { sessionId: 1, data: { timeoutMs: 10000 } });
      expect(bot.api.sendMessage).not.toHaveBeenCalled();
    });

    it('uses generic message when timeoutMs is missing', async () => {
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      sessionManager.emit('prompt-timeout', { sessionId: 1, data: {} });
      await Promise.resolve();

      expect(bot.api.sendMessage).toHaveBeenCalledWith(100, expect.stringContaining('timed out waiting for output'));
    });

    it('uses generic message when timeoutMs is zero', async () => {
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      sessionManager.emit('prompt-timeout', { sessionId: 1, data: { timeoutMs: 0 } });
      await Promise.resolve();

      expect(bot.api.sendMessage).toHaveBeenCalledWith(100, expect.stringContaining('timed out waiting for output'));
    });

    it('uses generic message when timeoutMs is negative', async () => {
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      sessionManager.emit('prompt-timeout', { sessionId: 1, data: { timeoutMs: -1 } });
      await Promise.resolve();

      expect(bot.api.sendMessage).toHaveBeenCalledWith(100, expect.stringContaining('timed out waiting for output'));
    });

    it('queues message for background code session on timeout', async () => {
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      sessionManager.getActiveSession.mockReturnValue({ id: 1 });
      sessionManager.getChatSession.mockReturnValue(null);

      sessionManager.emit('prompt-timeout', { sessionId: 2, data: { timeoutMs: 30000 } });

      gateway.handleMessage.mockResolvedValueOnce({
        type: 'text', sessionId: 2, content: '', switchedSessionId: 2,
      });
      await bot._triggerEvent('message:text', makeCtxMock({ message: { text: '/switch 2', message_id: 5400 } }));

      expect(bot.api.sendMessage).toHaveBeenCalledWith(100, expect.stringContaining('Session #2 timed out'));
    });
  });

  describe('permission-request - edge cases', () => {
    it('does nothing when activeChatId is not set', () => {
      sessionManager.emit('permission-request', {
        sessionId: 1,
        data: { id: 'tool-x', tool: { type: 'tool_use', id: 'tool-x', name: 'Bash', input: {} } },
      });
      expect(formatter.formatPermissionRequest).not.toHaveBeenCalled();
      expect(bot.api.sendMessage).not.toHaveBeenCalled();
    });

    it('does nothing when request data has no id', async () => {
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));
      bot.api.sendMessage.mockClear();

      sessionManager.emit('permission-request', {
        sessionId: 1,
        data: { tool: { type: 'tool_use', id: 'tool-y', name: 'Bash', input: {} } },
      });
      expect(formatter.formatPermissionRequest).not.toHaveBeenCalled();
    });

    it('does nothing when request data has no tool', async () => {
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));
      bot.api.sendMessage.mockClear();

      sessionManager.emit('permission-request', {
        sessionId: 1,
        data: { id: 'tool-z' },
      });
      expect(formatter.formatPermissionRequest).not.toHaveBeenCalled();
    });

    it('does nothing when request data is null', async () => {
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));
      bot.api.sendMessage.mockClear();

      sessionManager.emit('permission-request', { sessionId: 1, data: null });
      expect(formatter.formatPermissionRequest).not.toHaveBeenCalled();
    });
  });

  describe('approval cache - allow-always', () => {
    async function issuePermissionAndGetCallbackData(sessionId: number, toolId: string, toolName = 'Bash', command = 'ls'): Promise<string> {
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      bot.api.sendMessage.mockClear();

      sessionManager.emit('permission-request', {
        sessionId,
        data: {
          id: toolId,
          tool: { type: 'tool_use', id: toolId, name: toolName, input: { command } },
        },
      });

      // Flush microtasks to allow withRetry promise chain to resolve
      await Promise.resolve();

      const callbackCall = bot.api.sendMessage.mock.calls.find(
        (c) => c[1] === 'permission-request-formatted' && c[2]?.reply_markup,
      );
      const callbackData = callbackCall?.[2]?.reply_markup?.inline_keyboard?.[0]?.[0]?.callback_data;
      expect(typeof callbackData).toBe('string');
      return callbackData as string;
    }

    it('stores allow-always in cache and auto-approves next identical request', async () => {
      // First request: user clicks "Allow Always"
      const callbackData = await issuePermissionAndGetCallbackData(50, 'tool-cache-1', 'Bash', 'echo hi');
      const allowAlwaysData = callbackData.replace(/\|allow$/, '|allow-always');

      const ctx = makeCtxMock({ callbackQuery: { data: allowAlwaysData } });
      await bot._triggerEvent('callback_query:data', ctx);

      expect(gateway.handlePermissionResponse).toHaveBeenCalledWith('50', 'tool-cache-1', 'allow');
      expect(ctx.answerCallbackQuery).toHaveBeenCalledWith({ text: 'Allowed (always)' });
      expect(ctx.editMessageText).toHaveBeenCalledWith('Permission allowed (always)');

      // Second identical request: should auto-approve without showing UI
      bot.api.sendMessage.mockClear();
      gateway.handlePermissionResponse.mockClear();

      sessionManager.emit('permission-request', {
        sessionId: 50,
        data: {
          id: 'tool-cache-2',
          tool: { type: 'tool_use', id: 'tool-cache-2', name: 'Bash', input: { command: 'echo hi' } },
        },
      });

      // Should auto-approve via cache (gateway called) without showing keyboard
      expect(gateway.handlePermissionResponse).toHaveBeenCalledWith('50', 'tool-cache-2', 'allow');
      // Auto-approve notification message (no keyboard)
      const autoApproveCall = bot.api.sendMessage.mock.calls.find(
        (c) => typeof c[1] === 'string' && c[1].includes('Auto-approved'),
      );
      expect(autoApproveCall).toBeDefined();
      // No permission keyboard should be shown
      const keyboardCall = bot.api.sendMessage.mock.calls.find((c) => c[2]?.reply_markup);
      expect(keyboardCall).toBeUndefined();
    });

    it('shows "Allowed (always)" toast on allow-always', async () => {
      const callbackData = await issuePermissionAndGetCallbackData(51, 'tool-aa', 'Bash', 'pwd');
      const allowAlwaysData = callbackData.replace(/\|allow$/, '|allow-always');

      const ctx = makeCtxMock({ callbackQuery: { data: allowAlwaysData } });
      await bot._triggerEvent('callback_query:data', ctx);

      expect(ctx.answerCallbackQuery).toHaveBeenCalledWith({ text: 'Allowed (always)' });
      expect(ctx.editMessageText).toHaveBeenCalledWith('Permission allowed (always)');
    });

    it('different command for same tool does NOT auto-approve from cache', async () => {
      const callbackData = await issuePermissionAndGetCallbackData(52, 'tool-diff', 'Bash', 'echo test');
      const allowAlwaysData = callbackData.replace(/\|allow$/, '|allow-always');
      const ctx = makeCtxMock({ callbackQuery: { data: allowAlwaysData } });
      await bot._triggerEvent('callback_query:data', ctx);

      bot.api.sendMessage.mockClear();
      gateway.handlePermissionResponse.mockClear();

      // Different command
      sessionManager.emit('permission-request', {
        sessionId: 52,
        data: {
          id: 'tool-diff-other',
          tool: { type: 'tool_use', id: 'tool-diff-other', name: 'Bash', input: { command: 'echo different' } },
        },
      });

      // Should NOT auto-approve — shows permission UI instead
      expect(gateway.handlePermissionResponse).not.toHaveBeenCalled();
      const keyboardCall = bot.api.sendMessage.mock.calls.find((c) => c[2]?.reply_markup);
      expect(keyboardCall).toBeDefined();
    });
  });

  describe('permission-timeout - edge cases', () => {
    it('does nothing when activeChatId is not set', () => {
      sessionManager.emit('permission-timeout', {
        sessionId: 1,
        data: { id: 'tool-a', tool: { name: 'Bash' } },
      });
      expect(bot.api.sendMessage).not.toHaveBeenCalled();
    });

    it('uses fallback "tool" name when payload has no tool property', async () => {
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      sessionManager.emit('permission-timeout', { sessionId: 1, data: {} });
      await Promise.resolve();
      await Promise.resolve();

      const call = bot.api.sendMessage.mock.calls.find(
        (c) => typeof c[1] === 'string' && c[1].includes('Auto-denied'),
      );
      expect(call?.[1]).toContain('tool');
      expect(call?.[1]).not.toMatch(/\([^)]+\)/);
    });

    it('omits tool id suffix when payload has no id', async () => {
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      sessionManager.emit('permission-timeout', {
        sessionId: 5,
        data: { tool: { name: 'Write' } },
      });
      await Promise.resolve();
      await Promise.resolve();

      const call = bot.api.sendMessage.mock.calls.find(
        (c) => typeof c[1] === 'string' && c[1].includes('Auto-denied'),
      );
      expect(call?.[1]).toContain('Write');
      expect(call?.[1]).not.toContain('(');
    });
  });

  describe('result event - background session queuing', () => {
    it('queues result for background code session and flushes on switch', async () => {
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      sessionManager.getActiveSession.mockReturnValue({ id: 1 });
      sessionManager.getChatSession.mockReturnValue(null);

      const resultData = {
        type: 'result', subtype: 'success', is_error: false,
        duration_ms: 1000, result: 'bg result', session_id: 'bg', total_cost_usd: 0.01,
      };
      sessionManager.emit('result', { sessionId: 2, data: resultData });
      await Promise.resolve();

      const directCalls = bot.api.sendMessage.mock.calls.filter((c) => c[1] === 'result-formatted');
      expect(directCalls).toHaveLength(0);

      gateway.handleMessage.mockResolvedValueOnce({
        type: 'text', sessionId: 2, content: '', switchedSessionId: 2,
      });
      await bot._triggerEvent('message:text', makeCtxMock({ message: { text: '/switch 2', message_id: 5500 } }));

      expect(bot.api.sendMessage).toHaveBeenCalledWith(
        100, 'result-formatted', { parse_mode: 'HTML' },
      );
    });
  });

  describe('document and video - not paired branch', () => {
    it('replies with not-paired message for document when user is not paired', async () => {
      gateway.isUserPaired.mockReturnValue(false);
      const ctx = makeCtxMock({
        message: {
          message_id: 5700,
          document: { file_id: 'doc-unpaired', mime_type: 'image/png' },
        },
      });
      await bot._triggerEvent('message:document', ctx);
      expect(ctx.reply).toHaveBeenCalledWith('You are not paired. Use /pair <code> to connect.');
      expect(gateway.handleMediaMessage).not.toHaveBeenCalled();
    });

    it('replies with not-paired message for video when user is not paired', async () => {
      gateway.isUserPaired.mockReturnValue(false);
      const ctx = makeCtxMock({
        message: {
          message_id: 5701,
          video: { file_id: 'vid-unpaired' },
        },
      });
      await bot._triggerEvent('message:video', ctx);
      expect(ctx.reply).toHaveBeenCalledWith('You are not paired. Use /pair <code> to connect.');
      expect(gateway.handleMediaMessage).not.toHaveBeenCalled();
    });
  });

  describe('tool-use hint - no tool name branch', () => {
    it('uses Thinking hint when tool has no name', async () => {
      sessionManager.getChatSession.mockReturnValue({ id: 100 });
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 100, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      // Tool data with no name (name is undefined)
      const toolData = { type: 'tool_use', id: 'no-name', input: {} };
      sessionManager.emit('tool-use', { sessionId: 100, data: toolData });
      await Promise.resolve();
      await Promise.resolve();

      const hintCall = bot.api.sendMessage.mock.calls.find(
        (c) => typeof c[1] === 'string' && c[1].includes('Thinking'),
      );
      expect(hintCall).toBeDefined();
    });
  });

  describe('result - chat session not relevant and not background', () => {
    it('does not send result when session is a chat session but is not the active session', async () => {
      // Active code session: 1, chat session: 99
      // result for session 99 (chat) - isRelevantSession(99): active is 1 (not 99), chat is 99 ✓
      // Actually getChatSession returns { id: 99 } → isRelevantSession(99) = true
      // So we need a scenario where isRelevantSession is false but isChatSession is also true
      // That means: active.id ≠ 99 AND chatSession.id ≠ 99 but chatSession.id === something else
      // This branch is only hit when !isRelevantSession && isBackgroundCodeSession is false
      // (session IS a chat session of some other chat)

      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      // Active session is 1, chat session is 50 (not the one sending events)
      sessionManager.getActiveSession.mockReturnValue({ id: 1 });
      sessionManager.getChatSession.mockReturnValue({ id: 50 });

      // Result from session 99 (not active=1, not chat=50, not background since isChatSession(99) = false)
      // So isBackgroundCodeSession(99) = true... let me test the isChatSession branch instead

      // Result from session 50 (the chat session ID)
      // isRelevantSession(50): active.id=1 ≠ 50, but chatSession.id=50 ✓ → isRelevantSession = true
      // So this IS a relevant session - it goes to streaming.finalizeSession
      const resultData = {
        type: 'result', subtype: 'success', is_error: false,
        duration_ms: 1000, result: 'done', session_id: 'chat', total_cost_usd: 0.01,
      };
      sessionManager.emit('result', { sessionId: 50, data: resultData });
      await Promise.resolve();
      await Promise.resolve();

      // Chat session - result is suppressed
      expect(formatter.formatResult).not.toHaveBeenCalled();
    });
  });

  describe('isBackgroundCodeSession - chat session id branch', () => {
    it('does not treat chat session events as background when different active session exists', async () => {
      gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
      await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

      // Active code session: 1, chat session: 2
      sessionManager.getActiveSession.mockReturnValue({ id: 1 });
      sessionManager.getChatSession.mockReturnValue({ id: 2 });

      // Tool use from session 2 (chat session but not active code session)
      // isBackgroundCodeSession(2): active=1 (exists, ≠ 2), isChatSession(2)=true → returns false
      // → does not queue to background
      const toolData = { type: 'tool_use', id: 'chat-tool', name: 'Read', input: {} };
      sessionManager.emit('tool-use', { sessionId: 2, data: toolData });
      await Promise.resolve();
      await Promise.resolve();

      // The tool-use went through isChatSession path (shows brief hint), NOT background queue
      const hintCall = bot.api.sendMessage.mock.calls.find(
        (c) => typeof c[1] === 'string' && c[1].includes('Reading'),
      );
      expect(hintCall).toBeDefined();
    });
  });
});
