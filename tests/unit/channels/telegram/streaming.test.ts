// tests/unit/channels/telegram/streaming.test.ts
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { StreamingController } from '../../../../src/channels/telegram/streaming.js';

// --- Helpers ---

function makeBotMock() {
  return {
    api: {
      sendMessage: vi.fn().mockResolvedValue({ message_id: 42 }),
      editMessageText: vi.fn().mockResolvedValue({}),
      sendChatAction: vi.fn().mockResolvedValue(true),
    },
  };
}

function makeFormatterMock() {
  return {
    formatText: vi.fn((text: string) => `formatted:${text}`),
  };
}

function makeLoggerMock() {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  };
}

function makeController(overrides: {
  activeChatId?: number | null;
  bot?: ReturnType<typeof makeBotMock>;
  formatter?: ReturnType<typeof makeFormatterMock>;
  logger?: ReturnType<typeof makeLoggerMock>;
} = {}) {
  const bot = overrides.bot ?? makeBotMock();
  const formatter = overrides.formatter ?? makeFormatterMock();
  const logger = overrides.logger ?? makeLoggerMock();
  let chatId = overrides.activeChatId !== undefined ? overrides.activeChatId : 100;
  const getActiveChatId = vi.fn(() => chatId);

  const controller = new StreamingController(
    bot as any,
    formatter as any,
    logger as any,
    getActiveChatId,
  );

  return { controller, bot, formatter, logger, getActiveChatId, setChatId: (id: number | null) => { chatId = id; } };
}

// --- Tests ---

describe('StreamingController', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // ────────────────────────────────────────────────────────────
  // appendText
  // ────────────────────────────────────────────────────────────
  describe('appendText', () => {
    it('accumulates text on successive calls', () => {
      const { controller } = makeController();
      controller.appendText('Hello');
      controller.appendText(', ');
      controller.appendText('world');
      expect(controller.getPendingTail()).toBe('Hello, world');
    });

    it('treats empty string append as no-op', () => {
      const { controller } = makeController();
      controller.appendText('abc');
      controller.appendText('');
      expect(controller.getPendingTail()).toBe('abc');
    });

    it('starts with empty pending tail before any append', () => {
      const { controller } = makeController();
      expect(controller.getPendingTail()).toBe('');
    });
  });

  // ────────────────────────────────────────────────────────────
  // getPendingTail
  // ────────────────────────────────────────────────────────────
  describe('getPendingTail', () => {
    it('returns only the unflushed portion after a flush', async () => {
      const { controller } = makeController();
      controller.appendText('First chunk');
      await controller.flushAccumulatedText();
      controller.appendText(' second chunk');
      expect(controller.getPendingTail()).toBe(' second chunk');
    });

    it('returns full text before any flush', () => {
      const { controller } = makeController();
      controller.appendText('all pending');
      expect(controller.getPendingTail()).toBe('all pending');
    });

    it('returns empty string after reset', async () => {
      const { controller } = makeController();
      controller.appendText('some text');
      controller.reset();
      expect(controller.getPendingTail()).toBe('');
    });
  });

  // ────────────────────────────────────────────────────────────
  // hasPendingText
  // ────────────────────────────────────────────────────────────
  describe('hasPendingText', () => {
    it('returns false when session id does not match', () => {
      const { controller } = makeController();
      controller.setStreamingSessionId(1);
      controller.appendText('hello');
      expect(controller.hasPendingText(2)).toBe(false);
    });

    it('returns false when no text has been accumulated', () => {
      const { controller } = makeController();
      controller.setStreamingSessionId(5);
      expect(controller.hasPendingText(5)).toBe(false);
    });

    it('returns true when no message has been sent yet', () => {
      const { controller } = makeController();
      controller.setStreamingSessionId(5);
      controller.appendText('something');
      expect(controller.hasPendingText(5)).toBe(true);
    });

    it('returns true when accumulated text exceeds flushed length', async () => {
      const { controller } = makeController();
      controller.setStreamingSessionId(5);
      controller.appendText('initial');
      await controller.flushAccumulatedText();
      controller.appendText(' more');
      expect(controller.hasPendingText(5)).toBe(true);
    });

    it('returns false when everything has been flushed', async () => {
      const { controller } = makeController();
      controller.setStreamingSessionId(5);
      controller.appendText('all flushed');
      await controller.flushAccumulatedText();
      expect(controller.hasPendingText(5)).toBe(false);
    });
  });

  // ────────────────────────────────────────────────────────────
  // flushAccumulatedText — send vs edit
  // ────────────────────────────────────────────────────────────
  describe('flushAccumulatedText', () => {
    it('sends a new message on the first flush', async () => {
      const { controller, bot, formatter } = makeController();
      controller.appendText('Hello Telegram');
      await controller.flushAccumulatedText();

      expect(bot.api.sendMessage).toHaveBeenCalledTimes(1);
      expect(bot.api.editMessageText).not.toHaveBeenCalled();
      expect(formatter.formatText).toHaveBeenCalledWith('Hello Telegram');
    });

    it('edits the existing message on subsequent flushes', async () => {
      const { controller, bot } = makeController();
      controller.appendText('first');
      await controller.flushAccumulatedText();
      controller.appendText(' second');
      await controller.flushAccumulatedText();

      expect(bot.api.sendMessage).toHaveBeenCalledTimes(1);
      expect(bot.api.editMessageText).toHaveBeenCalledTimes(1);
    });

    it('uses the message_id returned by sendMessage for subsequent edits', async () => {
      const { controller, bot } = makeController();
      bot.api.sendMessage.mockResolvedValue({ message_id: 99 });
      controller.appendText('text');
      await controller.flushAccumulatedText();
      controller.appendText(' more');
      await controller.flushAccumulatedText();

      expect(bot.api.editMessageText).toHaveBeenCalledWith(
        100,
        99,
        expect.any(String),
        expect.objectContaining({ parse_mode: 'HTML' }),
      );
    });

    it('does nothing when there is no active chat id', async () => {
      const { controller, bot } = makeController({ activeChatId: null });
      controller.appendText('hello');
      await controller.flushAccumulatedText();
      expect(bot.api.sendMessage).not.toHaveBeenCalled();
    });

    it('does nothing when accumulated text is empty', async () => {
      const { controller, bot } = makeController();
      await controller.flushAccumulatedText();
      expect(bot.api.sendMessage).not.toHaveBeenCalled();
    });

    it('does nothing when flushed length equals accumulated length', async () => {
      const { controller, bot } = makeController();
      controller.appendText('abc');
      await controller.flushAccumulatedText();
      const sendCalls = bot.api.sendMessage.mock.calls.length;
      const editCalls = bot.api.editMessageText.mock.calls.length;
      // second flush with no new text
      await controller.flushAccumulatedText();
      expect(bot.api.sendMessage).toHaveBeenCalledTimes(sendCalls);
      expect(bot.api.editMessageText).toHaveBeenCalledTimes(editCalls);
    });

    it('clears flushTimer before executing', async () => {
      const { controller, bot } = makeController();
      controller.appendText('scheduled');
      controller.scheduleFlush(); // sets a timer
      // flush manually before timer fires
      await controller.flushAccumulatedText();
      expect(bot.api.sendMessage).toHaveBeenCalledTimes(1);
      // advancing timer should NOT cause a second send
      await vi.advanceTimersByTimeAsync(600);
      expect(bot.api.sendMessage).toHaveBeenCalledTimes(1);
    });

    it('logs error when sendMessage throws a non-retryable error', async () => {
      const { controller, bot, logger } = makeController();
      const err = Object.assign(new Error('bad request'), { error_code: 400 });
      bot.api.sendMessage.mockRejectedValue(err);
      controller.appendText('text');
      await controller.flushAccumulatedText();
      expect(logger.error).toHaveBeenCalled();
    });

    it('logs error when editMessageText throws a non-retryable error', async () => {
      const { controller, bot, logger } = makeController();
      controller.appendText('first');
      await controller.flushAccumulatedText();
      const err = Object.assign(new Error('message not modified'), { error_code: 400 });
      bot.api.editMessageText.mockRejectedValue(err);
      controller.appendText(' second');
      await controller.flushAccumulatedText();
      expect(logger.error).toHaveBeenCalled();
    });
  });

  // ────────────────────────────────────────────────────────────
  // HTML with plain-text fallback
  // ────────────────────────────────────────────────────────────
  describe('HTML with plain-text fallback', () => {
    it('uses HTML parse mode when formatText succeeds for sendMessage', async () => {
      const { controller, bot } = makeController();
      controller.appendText('hello');
      await controller.flushAccumulatedText();
      expect(bot.api.sendMessage).toHaveBeenCalledWith(
        100,
        'formatted:hello',
        { parse_mode: 'HTML' },
      );
    });

    it('falls back to plain text for sendMessage when HTML fails', async () => {
      const { controller, bot, formatter } = makeController();
      // formatter works fine, but the HTML API call fails
      bot.api.sendMessage
        .mockRejectedValueOnce(Object.assign(new Error('parse error'), { error_code: 400 }))
        .mockResolvedValueOnce({ message_id: 55 });
      controller.appendText('raw text');
      await controller.flushAccumulatedText();
      // second call is the plain-text fallback (no parse_mode)
      expect(bot.api.sendMessage).toHaveBeenCalledTimes(2);
      const secondCall = bot.api.sendMessage.mock.calls[1];
      expect(secondCall[2]).toBeUndefined();
    });

    it('uses HTML parse mode for editMessageText', async () => {
      const { controller, bot } = makeController();
      controller.appendText('first');
      await controller.flushAccumulatedText();
      controller.appendText(' edit');
      await controller.flushAccumulatedText();
      expect(bot.api.editMessageText).toHaveBeenCalledWith(
        100,
        42,
        'formatted:first edit',
        { parse_mode: 'HTML' },
      );
    });

    it('falls back to plain text for editMessageText when MarkdownV2 fails', async () => {
      const { controller, bot } = makeController();
      controller.appendText('first');
      await controller.flushAccumulatedText();
      bot.api.editMessageText
        .mockRejectedValueOnce(Object.assign(new Error('parse error'), { error_code: 400 }))
        .mockResolvedValueOnce({});
      controller.appendText(' edit');
      await controller.flushAccumulatedText();
      expect(bot.api.editMessageText).toHaveBeenCalledTimes(2);
      const secondCall = bot.api.editMessageText.mock.calls[1];
      expect(secondCall[3]).toBeUndefined();
    });
  });

  // ────────────────────────────────────────────────────────────
  // scheduleFlush
  // ────────────────────────────────────────────────────────────
  describe('scheduleFlush', () => {
    it('triggers a flush after 500ms', async () => {
      const { controller, bot } = makeController();
      controller.appendText('delayed');
      controller.scheduleFlush();
      expect(bot.api.sendMessage).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(500);
      expect(bot.api.sendMessage).toHaveBeenCalledTimes(1);
    });

    it('does not schedule a second timer when one is already pending', async () => {
      const { controller, bot } = makeController();
      controller.appendText('a');
      controller.scheduleFlush();
      controller.scheduleFlush(); // duplicate call
      await vi.advanceTimersByTimeAsync(500);
      expect(bot.api.sendMessage).toHaveBeenCalledTimes(1);
    });

    it('allows scheduling again after the first timer fires', async () => {
      const { controller, bot } = makeController();
      controller.appendText('first');
      controller.scheduleFlush();
      await vi.advanceTimersByTimeAsync(500);
      expect(bot.api.sendMessage).toHaveBeenCalledTimes(1);

      controller.appendText(' second');
      controller.scheduleFlush();
      await vi.advanceTimersByTimeAsync(500);
      expect(bot.api.editMessageText).toHaveBeenCalledTimes(1);
    });

    it('logs error when scheduled flush fails', async () => {
      const { controller, bot, logger } = makeController();
      // Use a non-retryable 4xx so withRetry throws immediately without internal timers
      const err = Object.assign(new Error('bad request'), { error_code: 400 });
      bot.api.sendMessage.mockRejectedValue(err);
      controller.appendText('will fail');
      controller.scheduleFlush();
      // Advance past the 500ms throttle to fire the scheduled flush
      await vi.advanceTimersByTimeAsync(600);
      expect(logger.error).toHaveBeenCalled();
    });
  });

  // ────────────────────────────────────────────────────────────
  // Stale flush discard (generation counter)
  // ────────────────────────────────────────────────────────────
  describe('stale flush discard', () => {
    it('does not update streamingMsgId when generation changes mid-flight for sendMessage', async () => {
      const { controller, bot } = makeController();

      // Delay the sendMessage resolution so we can bump the generation in-between
      let resolveSend!: (value: { message_id: number }) => void;
      bot.api.sendMessage.mockReturnValueOnce(
        new Promise<{ message_id: number }>((res) => { resolveSend = res; }),
      );

      controller.appendText('stale text');
      const flushPromise = controller.flushAccumulatedText();

      // Bump the generation (simulates a reset while flush is in-flight)
      controller.reset();

      // Now resolve the send
      resolveSend({ message_id: 77 });
      await flushPromise;

      // After reset, a new flush should use sendMessage again (not editMessageText),
      // proving streamingMsgId was NOT updated by the stale generation
      controller.appendText('fresh text');
      await controller.flushAccumulatedText();
      expect(bot.api.sendMessage).toHaveBeenCalledTimes(2);
      expect(bot.api.editMessageText).not.toHaveBeenCalled();
    });

    it('does not update lastFlushedLength when generation changes mid-flight for editMessageText', async () => {
      const { controller, bot } = makeController();

      // First flush succeeds normally to establish streamingMsgId
      controller.appendText('base');
      await controller.flushAccumulatedText();

      let resolveEdit!: (value: unknown) => void;
      bot.api.editMessageText.mockReturnValueOnce(
        new Promise((res) => { resolveEdit = res; }),
      );

      controller.appendText(' update');
      const flushPromise = controller.flushAccumulatedText();

      // Reset bumps generation
      controller.reset();

      resolveEdit({});
      await flushPromise;

      // getPendingTail should reflect the reset (empty), not the stale update
      expect(controller.getPendingTail()).toBe('');
    });
  });

  // ────────────────────────────────────────────────────────────
  // Concurrent flush prevention (flushInFlight)
  // ────────────────────────────────────────────────────────────
  describe('concurrent flush prevention', () => {
    it('waits for an in-flight flush to finish before starting another', async () => {
      const { controller, bot } = makeController();
      controller.appendText('initial');

      let resolveSend!: (value: { message_id: number }) => void;
      bot.api.sendMessage.mockReturnValueOnce(
        new Promise<{ message_id: number }>((res) => { resolveSend = res; }),
      );

      const flush1 = controller.flushAccumulatedText();
      controller.appendText(' concurrent');
      const flush2 = controller.flushAccumulatedText();

      // sendMessage should only have been called once so far
      expect(bot.api.sendMessage).toHaveBeenCalledTimes(1);

      resolveSend({ message_id: 42 });
      await flush1;
      await flush2;

      // Second flush should have run after first completed
      expect(bot.api.editMessageText).toHaveBeenCalledTimes(1);
    });
  });

  // ────────────────────────────────────────────────────────────
  // reset
  // ────────────────────────────────────────────────────────────
  describe('reset', () => {
    it('clears all state', async () => {
      const { controller } = makeController();
      controller.setStreamingSessionId(7);
      controller.appendText('something');
      await controller.flushAccumulatedText();
      controller.reset();

      expect(controller.getStreamingSessionId()).toBeNull();
      expect(controller.getPendingTail()).toBe('');
      expect(controller.hasPendingText(7)).toBe(false);
    });

    it('increments streamingGeneration to invalidate in-flight flushes', () => {
      const { controller } = makeController();
      controller.appendText('x');
      controller.reset();
      controller.appendText('y');
      controller.reset();
      // No assertions on internal field — tested via stale-flush behavior above.
      // This just verifies reset does not throw.
    });

    it('cancels a pending flush timer', async () => {
      const { controller, bot } = makeController();
      controller.appendText('scheduled');
      controller.scheduleFlush();
      controller.reset();
      await vi.advanceTimersByTimeAsync(600);
      expect(bot.api.sendMessage).not.toHaveBeenCalled();
    });

    it('stops typing indicator', () => {
      const { controller, bot } = makeController();
      controller.startTyping(100);
      controller.reset();
      // After reset, advancing past 4s should NOT trigger more typing actions
      const callsBefore = bot.api.sendChatAction.mock.calls.length;
      vi.advanceTimersByTime(5000);
      expect(bot.api.sendChatAction.mock.calls.length).toBe(callsBefore);
    });
  });

  // ────────────────────────────────────────────────────────────
  // resetSafely
  // ────────────────────────────────────────────────────────────
  describe('resetSafely', () => {
    it('waits for in-flight flush to complete before resetting', async () => {
      const { controller, bot } = makeController();
      controller.appendText('in-flight');

      let resolveSend!: (value: { message_id: number }) => void;
      bot.api.sendMessage.mockReturnValueOnce(
        new Promise<{ message_id: number }>((res) => { resolveSend = res; }),
      );

      const flushPromise = controller.flushAccumulatedText();
      const resetPromise = controller.resetSafely();

      // State should NOT be cleared while flush is in-flight
      resolveSend({ message_id: 10 });
      await flushPromise;
      await resetPromise;

      expect(controller.getPendingTail()).toBe('');
      expect(controller.getStreamingSessionId()).toBeNull();
    });

    it('cancels a pending flush timer before waiting', async () => {
      const { controller, bot } = makeController();
      controller.appendText('scheduled');
      controller.scheduleFlush();
      await controller.resetSafely();
      await vi.advanceTimersByTimeAsync(600);
      // Timer was cancelled — no API call
      expect(bot.api.sendMessage).not.toHaveBeenCalled();
    });

    it('resolves immediately when no flush is in flight', async () => {
      const { controller } = makeController();
      controller.appendText('abc');
      await expect(controller.resetSafely()).resolves.toBeUndefined();
    });
  });

  // ────────────────────────────────────────────────────────────
  // finalizeSession
  // ────────────────────────────────────────────────────────────
  describe('finalizeSession', () => {
    it('flushes pending text for matching session then resets', async () => {
      const { controller, bot } = makeController();
      controller.setStreamingSessionId(3);
      controller.appendText('final content');
      await controller.finalizeSession(3);

      expect(bot.api.sendMessage).toHaveBeenCalledTimes(1);
      expect(controller.getPendingTail()).toBe('');
      expect(controller.getStreamingSessionId()).toBeNull();
    });

    it('does not flush when session id does not match', async () => {
      const { controller, bot } = makeController();
      controller.setStreamingSessionId(3);
      controller.appendText('content');
      await controller.finalizeSession(99);
      expect(bot.api.sendMessage).not.toHaveBeenCalled();
    });

    it('cancels pending flush timer before flushing', async () => {
      const { controller, bot } = makeController();
      controller.setStreamingSessionId(3);
      controller.appendText('scheduled');
      controller.scheduleFlush();
      await controller.finalizeSession(3);
      // timer should have been cancelled; only one send from finalizeSession
      expect(bot.api.sendMessage).toHaveBeenCalledTimes(1);
    });

    it('still resets when there is no pending text', async () => {
      const { controller } = makeController();
      controller.setStreamingSessionId(3);
      // no appendText — nothing to flush
      await controller.finalizeSession(3);
      expect(controller.getStreamingSessionId()).toBeNull();
    });

    it('resets even when session id does not match', async () => {
      const { controller } = makeController();
      controller.setStreamingSessionId(3);
      controller.appendText('something');
      await controller.finalizeSession(99);
      expect(controller.getStreamingSessionId()).toBeNull();
    });
  });

  // ────────────────────────────────────────────────────────────
  // startTyping / stopTyping
  // ────────────────────────────────────────────────────────────
  describe('startTyping', () => {
    it('sends typing action immediately on start', () => {
      const { controller, bot } = makeController();
      controller.startTyping(100);
      expect(bot.api.sendChatAction).toHaveBeenCalledWith(100, 'typing');
    });

    it('sends typing action repeatedly every 4000ms', () => {
      const { controller, bot } = makeController();
      controller.startTyping(100);
      const callsAfterStart = bot.api.sendChatAction.mock.calls.length;
      vi.advanceTimersByTime(4000);
      expect(bot.api.sendChatAction.mock.calls.length).toBe(callsAfterStart + 1);
      vi.advanceTimersByTime(4000);
      expect(bot.api.sendChatAction.mock.calls.length).toBe(callsAfterStart + 2);
    });

    it('stops the previous interval when called again', () => {
      const { controller, bot } = makeController();
      controller.startTyping(100);
      const callsAfterFirst = bot.api.sendChatAction.mock.calls.length;
      controller.startTyping(200); // restarts
      vi.advanceTimersByTime(4000);
      // Only one interval running — expect exactly 1 additional call (for chatId 200)
      const additionalCalls = bot.api.sendChatAction.mock.calls.length - callsAfterFirst;
      // One immediate call for the second startTyping + one interval tick
      expect(additionalCalls).toBe(2);
    });
  });

  describe('stopTyping', () => {
    it('stops the typing interval', () => {
      const { controller, bot } = makeController();
      controller.startTyping(100);
      controller.stopTyping();
      const callsAtStop = bot.api.sendChatAction.mock.calls.length;
      vi.advanceTimersByTime(8000);
      expect(bot.api.sendChatAction.mock.calls.length).toBe(callsAtStop);
    });

    it('is safe to call when not typing', () => {
      const { controller } = makeController();
      expect(() => controller.stopTyping()).not.toThrow();
    });
  });

  // ────────────────────────────────────────────────────────────
  // getStreamingSessionId / setStreamingSessionId
  // ────────────────────────────────────────────────────────────
  describe('session id management', () => {
    it('returns null initially', () => {
      const { controller } = makeController();
      expect(controller.getStreamingSessionId()).toBeNull();
    });

    it('returns the set session id', () => {
      const { controller } = makeController();
      controller.setStreamingSessionId(42);
      expect(controller.getStreamingSessionId()).toBe(42);
    });

    it('is cleared after reset', () => {
      const { controller } = makeController();
      controller.setStreamingSessionId(42);
      controller.reset();
      expect(controller.getStreamingSessionId()).toBeNull();
    });
  });

  // ────────────────────────────────────────────────────────────
  // Edge cases
  // ────────────────────────────────────────────────────────────
  describe('edge cases', () => {
    it('handles very long accumulated text without error', async () => {
      const { controller, bot } = makeController();
      controller.appendText('x'.repeat(10_000));
      await controller.flushAccumulatedText();
      // Long text exceeds TELEGRAM_CHAR_LIMIT so it is split across multiple messages
      expect(bot.api.sendMessage).toHaveBeenCalled();
      for (const call of bot.api.sendMessage.mock.calls) {
        expect(call[1].length).toBeLessThanOrEqual(4096);
      }
    });

    it('handles rapid append + flush cycles correctly', async () => {
      const { controller, bot } = makeController();
      for (let i = 0; i < 5; i++) {
        controller.appendText(`chunk${i} `);
        await controller.flushAccumulatedText();
      }
      // First flush sends, remaining 4 edit
      expect(bot.api.sendMessage).toHaveBeenCalledTimes(1);
      expect(bot.api.editMessageText).toHaveBeenCalledTimes(4);
    });

    it('handles sendMessage returning before editMessageText is called in sequence', async () => {
      const { controller, bot } = makeController();
      bot.api.sendMessage.mockResolvedValue({ message_id: 55 });
      controller.appendText('a');
      await controller.flushAccumulatedText();
      controller.appendText('b');
      await controller.flushAccumulatedText();
      expect(bot.api.editMessageText.mock.calls[0]?.[1]).toBe(55);
    });

    it('streamingMsgId stays null after both MarkdownV2 and fallback sendMessage fail', async () => {
      const { controller, bot, logger } = makeController();
      // Use 400 (non-retryable) so withRetry throws immediately — each flush makes exactly 2
      // sendMessage calls: one MarkdownV2 attempt + one plain-text fallback, both rejected.
      const err = Object.assign(new Error('fatal'), { error_code: 400 });
      bot.api.sendMessage.mockRejectedValue(err);

      controller.appendText('text');
      await controller.flushAccumulatedText();
      expect(logger.error).toHaveBeenCalledTimes(1);
      // 2 calls: MarkdownV2 attempt + plain-text fallback
      expect(bot.api.sendMessage).toHaveBeenCalledTimes(2);

      // streamingMsgId remains null — next flush still tries sendMessage (not editMessageText)
      controller.appendText(' more');
      await controller.flushAccumulatedText();
      expect(bot.api.editMessageText).not.toHaveBeenCalled();
      expect(bot.api.sendMessage).toHaveBeenCalledTimes(4);
    });
  });
});
