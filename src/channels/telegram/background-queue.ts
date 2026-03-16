// src/channels/telegram/background-queue.ts
import type { Bot } from 'grammy';
import type { Logger } from '../../logger.js';
import { withRetry } from './retry.js';

const BACKGROUND_QUEUE_LIMIT = 20;

interface QueuedTelegramMessage {
  text: string;
  parseMode?: 'HTML';
}

export class BackgroundQueueManager {
  private backgroundMessageQueue = new Map<number, QueuedTelegramMessage[]>();
  private backgroundTextBuffer = new Map<number, string>();
  private backgroundFlushInFlight = new Map<number, Promise<void>>();

  constructor(
    private bot: Bot,
    private logger: Logger,
    private getActiveChatId: () => number | null,
  ) {}

  queueMessage(sessionId: number, message: QueuedTelegramMessage | string): void {
    const entry = typeof message === 'string' ? { text: message } : message;
    const trimmed = entry.text.trim();
    if (!trimmed) return;

    const queue = this.backgroundMessageQueue.get(sessionId) ?? [];
    queue.push({ ...entry, text: trimmed });
    while (queue.length > BACKGROUND_QUEUE_LIMIT) queue.shift();
    this.backgroundMessageQueue.set(sessionId, queue);
  }

  appendText(sessionId: number, chunk: string): void {
    if (!chunk) return;
    const current = this.backgroundTextBuffer.get(sessionId) ?? '';
    const next = (current + chunk).slice(-4000);
    this.backgroundTextBuffer.set(sessionId, next);
  }

  flushBufferedText(sessionId: number): void {
    const bufferedText = this.backgroundTextBuffer.get(sessionId);
    if (!bufferedText?.trim()) return;

    this.queueMessage(sessionId, { text: bufferedText });
    this.backgroundTextBuffer.delete(sessionId);
  }

  clearSession(sessionId: number): void {
    this.backgroundMessageQueue.delete(sessionId);
    this.backgroundTextBuffer.delete(sessionId);
    this.backgroundFlushInFlight.delete(sessionId);
  }

  async flushForSession(sessionId: number): Promise<void> {
    const existingFlush = this.backgroundFlushInFlight.get(sessionId);
    if (existingFlush) {
      await existingFlush;
      // Re-check after await: another flush may have been set while we waited
      if (this.backgroundFlushInFlight.has(sessionId)) return;
    }

    const activeChatId = this.getActiveChatId();
    if (!activeChatId) return;
    const chatId = activeChatId;

    this.flushBufferedText(sessionId);

    const snapshot = this.backgroundMessageQueue.get(sessionId);
    if (!snapshot || snapshot.length === 0) return;

    // Delete before starting so new messages queued during flush go into a fresh entry
    this.backgroundMessageQueue.delete(sessionId);

    const queuedMessages = snapshot;
    const pendingFlush = (async () => {
      let nextIndex = 0;
      while (nextIndex < queuedMessages.length) {
        const message = queuedMessages[nextIndex];
        try {
          await withRetry(
            () => message.parseMode
              ? this.bot.api.sendMessage(chatId, message.text, { parse_mode: message.parseMode })
              : this.bot.api.sendMessage(chatId, message.text),
            undefined,
            this.logger,
          );
          nextIndex++;
        } catch (error) {
          // Re-add unsent messages, prepending them before any newly queued messages
          const remainingMessages = queuedMessages.slice(nextIndex);
          const newlyQueued = this.backgroundMessageQueue.get(sessionId) ?? [];
          this.backgroundMessageQueue.set(sessionId, [...remainingMessages, ...newlyQueued]);
          throw error;
        }
      }
    })();

    this.backgroundFlushInFlight.set(sessionId, pendingFlush);
    try {
      await pendingFlush;
    } finally {
      if (this.backgroundFlushInFlight.get(sessionId) === pendingFlush) {
        this.backgroundFlushInFlight.delete(sessionId);
      }
    }
  }
}
