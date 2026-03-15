import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock retry to execute the operation directly, no delays
vi.mock('../../../../src/channels/telegram/retry.js', () => ({
  withRetry: vi.fn((operation: () => Promise<unknown>) => operation()),
}));

import { BackgroundQueueManager } from '../../../../src/channels/telegram/background-queue.js';

function makeBot(sendMessage?: ReturnType<typeof vi.fn>) {
  const send = sendMessage ?? vi.fn().mockResolvedValue({});
  return {
    api: { sendMessage: send },
  } as any;
}

function makeLogger() {
  return { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } as any;
}

describe('BackgroundQueueManager', () => {
  const SESSION = 42;

  describe('queueMessage', () => {
    it('adds a string message to the queue', () => {
      const mgr = new BackgroundQueueManager(makeBot(), makeLogger(), () => SESSION);
      mgr.queueMessage(SESSION, 'hello');

      const sendMessage = vi.fn().mockResolvedValue({});
      const bot = makeBot(sendMessage);
      const mgr2 = new BackgroundQueueManager(bot, makeLogger(), () => SESSION);
      mgr2.queueMessage(SESSION, 'hello');
      // Verify it was stored by flushing and checking the send call
      return mgr2.flushForSession(SESSION).then(() => {
        expect(sendMessage).toHaveBeenCalledWith(SESSION, 'hello');
      });
    });

    it('adds an object message with parseMode to the queue', async () => {
      const sendMessage = vi.fn().mockResolvedValue({});
      const mgr = new BackgroundQueueManager(makeBot(sendMessage), makeLogger(), () => SESSION);
      mgr.queueMessage(SESSION, { text: 'bold', parseMode: 'MarkdownV2' });
      await mgr.flushForSession(SESSION);
      expect(sendMessage).toHaveBeenCalledWith(SESSION, 'bold', { parse_mode: 'MarkdownV2' });
    });

    it('trims message text before storing', async () => {
      const sendMessage = vi.fn().mockResolvedValue({});
      const mgr = new BackgroundQueueManager(makeBot(sendMessage), makeLogger(), () => SESSION);
      mgr.queueMessage(SESSION, '  spaced  ');
      await mgr.flushForSession(SESSION);
      expect(sendMessage).toHaveBeenCalledWith(SESSION, 'spaced');
    });

    it('ignores empty or whitespace-only messages', async () => {
      const sendMessage = vi.fn().mockResolvedValue({});
      const mgr = new BackgroundQueueManager(makeBot(sendMessage), makeLogger(), () => SESSION);
      mgr.queueMessage(SESSION, '');
      mgr.queueMessage(SESSION, '   ');
      mgr.queueMessage(SESSION, { text: '  ' });
      await mgr.flushForSession(SESSION);
      expect(sendMessage).not.toHaveBeenCalled();
    });
  });

  describe('queue limit', () => {
    it('drops oldest messages when queue exceeds 20', async () => {
      const sendMessage = vi.fn().mockResolvedValue({});
      const mgr = new BackgroundQueueManager(makeBot(sendMessage), makeLogger(), () => SESSION);

      for (let i = 1; i <= 25; i++) {
        mgr.queueMessage(SESSION, `msg-${i}`);
      }

      await mgr.flushForSession(SESSION);

      // Should have sent exactly 20 messages
      expect(sendMessage).toHaveBeenCalledTimes(20);
      // The oldest 5 (msg-1 through msg-5) should be dropped
      const calls = sendMessage.mock.calls.map((c: unknown[]) => c[1]);
      expect(calls).not.toContain('msg-1');
      expect(calls).not.toContain('msg-5');
      expect(calls).toContain('msg-6');
      expect(calls).toContain('msg-25');
    });
  });

  describe('appendText', () => {
    it('accumulates chunks in the text buffer', async () => {
      const sendMessage = vi.fn().mockResolvedValue({});
      const mgr = new BackgroundQueueManager(makeBot(sendMessage), makeLogger(), () => SESSION);
      mgr.appendText(SESSION, 'hello ');
      mgr.appendText(SESSION, 'world');
      await mgr.flushForSession(SESSION);
      expect(sendMessage).toHaveBeenCalledWith(SESSION, 'hello world');
    });

    it('ignores empty chunks', async () => {
      const sendMessage = vi.fn().mockResolvedValue({});
      const mgr = new BackgroundQueueManager(makeBot(sendMessage), makeLogger(), () => SESSION);
      mgr.appendText(SESSION, '');
      mgr.appendText(SESSION, 'real content');
      await mgr.flushForSession(SESSION);
      expect(sendMessage).toHaveBeenCalledWith(SESSION, 'real content');
    });

    it('truncates buffer to last 4000 characters', async () => {
      const sendMessage = vi.fn().mockResolvedValue({});
      const mgr = new BackgroundQueueManager(makeBot(sendMessage), makeLogger(), () => SESSION);

      const chunk = 'a'.repeat(3000);
      mgr.appendText(SESSION, chunk); // 3000 chars
      mgr.appendText(SESSION, chunk); // total 6000, truncated to last 4000
      await mgr.flushForSession(SESSION);

      const sentText: string = sendMessage.mock.calls[0][1];
      expect(sentText.length).toBe(4000);
      expect(sentText).toBe('a'.repeat(4000));
    });

    it('keeps exactly 4000 chars when input is exactly 4000', async () => {
      const sendMessage = vi.fn().mockResolvedValue({});
      const mgr = new BackgroundQueueManager(makeBot(sendMessage), makeLogger(), () => SESSION);
      mgr.appendText(SESSION, 'b'.repeat(4000));
      await mgr.flushForSession(SESSION);
      expect(sendMessage.mock.calls[0][1]).toBe('b'.repeat(4000));
    });
  });

  describe('flushForSession', () => {
    it('sends all queued messages in order', async () => {
      const sentTexts: string[] = [];
      const sendMessage = vi.fn().mockImplementation((_chatId: number, text: string) => {
        sentTexts.push(text);
        return Promise.resolve({});
      });
      const mgr = new BackgroundQueueManager(makeBot(sendMessage), makeLogger(), () => SESSION);

      mgr.queueMessage(SESSION, 'first');
      mgr.queueMessage(SESSION, 'second');
      mgr.queueMessage(SESSION, 'third');
      await mgr.flushForSession(SESSION);

      expect(sentTexts).toEqual(['first', 'second', 'third']);
    });

    it('flushes text buffer appended after pre-existing queued messages', async () => {
      const sentTexts: string[] = [];
      const sendMessage = vi.fn().mockImplementation((_chatId: number, text: string) => {
        sentTexts.push(text);
        return Promise.resolve({});
      });
      const mgr = new BackgroundQueueManager(makeBot(sendMessage), makeLogger(), () => SESSION);

      // flushBufferedText calls queueMessage internally, which appends to the existing
      // queue — so pre-queued messages come first, buffered text comes last.
      mgr.queueMessage(SESSION, 'queued');
      mgr.appendText(SESSION, 'buffered');
      await mgr.flushForSession(SESSION);

      expect(sentTexts).toEqual(['queued', 'buffered']);
    });

    it('does nothing when activeChatId is null', async () => {
      const sendMessage = vi.fn().mockResolvedValue({});
      const mgr = new BackgroundQueueManager(makeBot(sendMessage), makeLogger(), () => null);
      mgr.queueMessage(SESSION, 'msg');
      await mgr.flushForSession(SESSION);
      expect(sendMessage).not.toHaveBeenCalled();
    });

    it('clears the queue after successful flush', async () => {
      const sendMessage = vi.fn().mockResolvedValue({});
      const mgr = new BackgroundQueueManager(makeBot(sendMessage), makeLogger(), () => SESSION);
      mgr.queueMessage(SESSION, 'msg');
      await mgr.flushForSession(SESSION);
      sendMessage.mockClear();

      // Second flush should send nothing
      await mgr.flushForSession(SESSION);
      expect(sendMessage).not.toHaveBeenCalled();
    });
  });

  describe('flushForSession — only text buffer', () => {
    it('sends buffered text when queue is empty', async () => {
      const sendMessage = vi.fn().mockResolvedValue({});
      const mgr = new BackgroundQueueManager(makeBot(sendMessage), makeLogger(), () => SESSION);
      mgr.appendText(SESSION, 'only buffer');
      await mgr.flushForSession(SESSION);
      expect(sendMessage).toHaveBeenCalledWith(SESSION, 'only buffer');
    });
  });

  describe('flushForSession — only message queue', () => {
    it('sends queued messages when text buffer is empty', async () => {
      const sendMessage = vi.fn().mockResolvedValue({});
      const mgr = new BackgroundQueueManager(makeBot(sendMessage), makeLogger(), () => SESSION);
      mgr.queueMessage(SESSION, 'only queue');
      await mgr.flushForSession(SESSION);
      expect(sendMessage).toHaveBeenCalledWith(SESSION, 'only queue');
    });
  });

  describe('flushForSession — empty queue', () => {
    it('resolves without sending anything when nothing is queued', async () => {
      const sendMessage = vi.fn().mockResolvedValue({});
      const mgr = new BackgroundQueueManager(makeBot(sendMessage), makeLogger(), () => SESSION);
      await mgr.flushForSession(SESSION);
      expect(sendMessage).not.toHaveBeenCalled();
    });
  });

  describe('flushForSession — error handling', () => {
    it('re-queues remaining messages when sendMessage fails mid-queue', async () => {
      const sendError = new Error('send failed');
      let callCount = 0;
      const sendMessage = vi.fn().mockImplementation(() => {
        callCount++;
        if (callCount === 2) return Promise.reject(sendError);
        return Promise.resolve({});
      });

      const mgr = new BackgroundQueueManager(makeBot(sendMessage), makeLogger(), () => SESSION);
      mgr.queueMessage(SESSION, 'msg-1');
      mgr.queueMessage(SESSION, 'msg-2');
      mgr.queueMessage(SESSION, 'msg-3');

      await expect(mgr.flushForSession(SESSION)).rejects.toThrow('send failed');

      // msg-2 and msg-3 should be re-queued; verify by flushing again
      sendMessage.mockResolvedValue({});
      await mgr.flushForSession(SESSION);
      const texts = sendMessage.mock.calls.slice(2).map((c: unknown[]) => c[1]);
      expect(texts).toContain('msg-2');
      expect(texts).toContain('msg-3');
    });

    it('re-queues remaining messages ahead of any newly queued messages', async () => {
      const sendError = new Error('fail');
      let callCount = 0;
      const sendMessage = vi.fn().mockImplementation(() => {
        callCount++;
        if (callCount === 1) return Promise.reject(sendError);
        return Promise.resolve({});
      });

      const mgr = new BackgroundQueueManager(makeBot(sendMessage), makeLogger(), () => SESSION);
      mgr.queueMessage(SESSION, 'original-1');
      mgr.queueMessage(SESSION, 'original-2');

      const flushPromise = mgr.flushForSession(SESSION);
      // Queue a new message while flush is in flight (before it fails)
      mgr.queueMessage(SESSION, 'new-msg');

      await expect(flushPromise).rejects.toThrow('fail');

      sendMessage.mockResolvedValue({});
      const sentTexts: string[] = [];
      sendMessage.mockImplementation((_chatId: number, text: string) => {
        sentTexts.push(text);
        return Promise.resolve({});
      });
      await mgr.flushForSession(SESSION);

      // original messages should appear before the new one
      expect(sentTexts.indexOf('original-1')).toBeLessThan(sentTexts.indexOf('new-msg'));
    });
  });

  describe('concurrent flush guard — backgroundFlushInFlight', () => {
    it('waits for the in-flight flush before starting a new one', async () => {
      const order: string[] = [];
      let resolveFirst!: () => void;

      const sendMessage = vi.fn().mockImplementationOnce(
        () =>
          new Promise<unknown>((resolve) => {
            resolveFirst = () => {
              order.push('first-sent');
              resolve({});
            };
          }),
      ).mockImplementation(() => {
        order.push('second-sent');
        return Promise.resolve({});
      });

      const mgr = new BackgroundQueueManager(makeBot(sendMessage), makeLogger(), () => SESSION);
      mgr.queueMessage(SESSION, 'msg-first');

      const flush1 = mgr.flushForSession(SESSION);
      mgr.queueMessage(SESSION, 'msg-second');
      const flush2 = mgr.flushForSession(SESSION);

      // Allow the second flush to start waiting
      await Promise.resolve();
      await Promise.resolve();

      resolveFirst();
      await flush1;
      await flush2;

      expect(order[0]).toBe('first-sent');
    });
  });

  describe('clearSession', () => {
    it('removes all queued messages and text buffer for a session', async () => {
      const sendMessage = vi.fn().mockResolvedValue({});
      const mgr = new BackgroundQueueManager(makeBot(sendMessage), makeLogger(), () => SESSION);
      mgr.queueMessage(SESSION, 'msg');
      mgr.appendText(SESSION, 'buffer');
      mgr.clearSession(SESSION);
      await mgr.flushForSession(SESSION);
      expect(sendMessage).not.toHaveBeenCalled();
    });

    it('does not affect data for other sessions', async () => {
      const OTHER = 99;
      const sendMessage = vi.fn().mockResolvedValue({});
      const mgr = new BackgroundQueueManager(makeBot(sendMessage), makeLogger(), () => OTHER);
      mgr.queueMessage(SESSION, 'session-msg');
      mgr.queueMessage(OTHER, 'other-msg');
      mgr.clearSession(SESSION);
      await mgr.flushForSession(OTHER);
      expect(sendMessage).toHaveBeenCalledWith(OTHER, 'other-msg');
      expect(sendMessage).not.toHaveBeenCalledWith(OTHER, 'session-msg');
    });
  });
});
