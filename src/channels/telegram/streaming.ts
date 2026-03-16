// src/channels/telegram/streaming.ts
import type { Bot } from 'grammy';
import type { TelegramFormatter } from './formatter.js';
import { PARSE_MODE } from './formatter.js';
import type { Logger } from '../../logger.js';
import { withRetry } from './retry.js';

// ---------------------------------------------------------------------------
// Throttle configuration
// ---------------------------------------------------------------------------

/** Fast interval for the first few edits — user sees response quickly. */
const THROTTLE_FAST_MS = 300;
/** Slower interval after enough edits — reduce API call volume for long responses. */
const THROTTLE_SLOW_MS = 1000;
/** Switch to slow throttle after this many edits on one draft message. */
const THROTTLE_FAST_EDIT_LIMIT = 5;
// ---------------------------------------------------------------------------
// Message chain configuration
// ---------------------------------------------------------------------------

/** Leave chars margin below Telegram's 4096 char limit before splitting. */
const TELEGRAM_CHAR_LIMIT = 4000;
/** Maximum messages in a response chain to prevent runaway output. */
const MAX_CHAIN_LENGTH = 10;
/** Guard cap to prevent unbounded memory growth. */
const MAX_ACCUMULATED_TEXT = 256 * 1024; // 256 KB

// ---------------------------------------------------------------------------
// DraftMessage — tracks a single in-flight Telegram message being edited
// ---------------------------------------------------------------------------

interface DraftMessage {
  messageId: number;
  /** Characters of this draft's content slice that have been flushed. */
  lastFlushedLength: number;
  /** Offset into accumulatedText where this draft's content begins. */
  startOffset: number;
  /** Number of times this draft has been edited. */
  editCount: number;
}

// ---------------------------------------------------------------------------
// StreamingController
// ---------------------------------------------------------------------------

export class StreamingController {
  private streamingSessionId: number | null = null;
  private streamingGeneration = 0;

  /** All text accumulated for this streaming session. */
  private accumulatedText = '';

  /** Current draft Telegram message being edited in place. */
  private currentDraft: DraftMessage | null = null;
  /** All draft messages in this chain. */
  private messageChain: DraftMessage[] = [];

  /** Pending scheduled flush timer handle. */
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  /** Serialises concurrent flushes. */
  private flushInFlight: Promise<void> | null = null;

  /** Typing indicator interval handle. */
  private typingInterval: ReturnType<typeof setInterval> | null = null;

  constructor(
    private bot: Bot,
    private formatter: TelegramFormatter,
    private logger: Logger,
    private getActiveChatId: () => number | null,
  ) {}

  // ---------------------------------------------------------------------------
  // Public accessors
  // ---------------------------------------------------------------------------

  getStreamingSessionId(): number | null {
    return this.streamingSessionId;
  }

  setStreamingSessionId(sessionId: number): void {
    this.streamingSessionId = sessionId;
  }

  // ---------------------------------------------------------------------------
  // Text accumulation
  // ---------------------------------------------------------------------------

  /**
   * Append a text chunk. Text is immediately visible in accumulatedText so
   * getPendingTail() reflects it at once. Paragraph breaks trigger an early
   * flush schedule to minimise perceived latency.
   */
  appendText(data: string): void {
    if (!data) return;

    this.accumulatedText += data;

    if (this.accumulatedText.length > MAX_ACCUMULATED_TEXT) {
      this.accumulatedText = this.accumulatedText.slice(-MAX_ACCUMULATED_TEXT);
      // Offsets are no longer valid after truncation
      this.currentDraft = null;
      this.messageChain = [];
    }

    // Natural paragraph boundary — schedule early if nothing is pending yet
    if (data.includes('\n\n') && this.flushTimer === null) {
      this.scheduleFlush();
    }
  }

  // ---------------------------------------------------------------------------
  // Pending text helpers
  // ---------------------------------------------------------------------------

  getPendingTail(): string {
    if (!this.currentDraft) return this.accumulatedText;
    const { startOffset, lastFlushedLength } = this.currentDraft;
    return this.accumulatedText.slice(startOffset + lastFlushedLength);
  }

  hasPendingText(sessionId: number): boolean {
    if (this.streamingSessionId !== sessionId) return false;
    if (!this.accumulatedText) return false;
    if (this.currentDraft === null) return true;
    const { startOffset, lastFlushedLength } = this.currentDraft;
    return lastFlushedLength < this.accumulatedText.length - startOffset;
  }

  // ---------------------------------------------------------------------------
  // Flush scheduling
  // ---------------------------------------------------------------------------

  scheduleFlush(): void {
    if (this.flushTimer !== null) return;
    const interval = this._throttleInterval();
    this.flushTimer = setTimeout(() => {
      this._runFlush(true).catch((err) => {
        this.logger.error({ error: err }, 'Flush error');
      });
    }, interval);
  }

  private _throttleInterval(): number {
    if (!this.currentDraft) return THROTTLE_FAST_MS;
    return this.currentDraft.editCount < THROTTLE_FAST_EDIT_LIMIT
      ? THROTTLE_FAST_MS
      : THROTTLE_SLOW_MS;
  }

  // ---------------------------------------------------------------------------
  // Core flush — draft stream pattern
  // ---------------------------------------------------------------------------

  /**
   * Flush all accumulated text to Telegram immediately (non-throttled).
   * Safe to call at any time; waits for any in-flight flush before proceeding.
   */
  async flushAccumulatedText(): Promise<void> {
    clearTimeout(this.flushTimer ?? undefined);
    this.flushTimer = null;
    await this._runFlush(false);
  }

  /**
   * Internal flush runner.
   * @param _throttled Reserved for future use; currently unused. The adaptive
   *   timer interval (300ms → 1000ms) already coalesces small updates without
   *   needing an explicit content-size gate (which would break finalization).
   */
  private async _runFlush(_throttled: boolean): Promise<void> {
    this.flushTimer = null;

    // Serialise: wait for any in-flight flush before starting another
    if (this.flushInFlight !== null) {
      await this.flushInFlight;
      // Re-check after await: another flush may have been set while we waited
      if (this.flushInFlight !== null) return;
    }

    const activeChatId = this.getActiveChatId();
    if (!activeChatId || !this.accumulatedText) return;

    // Guard: nothing new to send
    if (this.currentDraft !== null) {
      const { startOffset, lastFlushedLength } = this.currentDraft;
      const delta = this.accumulatedText.length - startOffset - lastFlushedLength;
      if (delta <= 0) return;
    }

    const generation = this.streamingGeneration;
    const chatId = activeChatId;

    const pendingFlush = (async () => {
      try {
        await this._doFlush(chatId, generation);
      } catch (err) {
        this.logger.error({ error: err }, 'Flush error in draft stream');
      }
    })();

    // Set synchronously BEFORE any await to prevent concurrent entry
    this.flushInFlight = pendingFlush;
    try {
      await pendingFlush;
    } finally {
      if (this.flushInFlight === pendingFlush) {
        this.flushInFlight = null;
      }
    }
  }

  private async _doFlush(chatId: number, generation: number): Promise<void> {
    if (!this.currentDraft) {
      await this._sendInitialDraft(chatId, generation);
      return;
    }

    const { startOffset } = this.currentDraft;
    const currentText = this.accumulatedText.slice(startOffset);

    if (currentText.length > TELEGRAM_CHAR_LIMIT) {
      if (this.messageChain.length >= MAX_CHAIN_LENGTH) {
        this.logger.warn({ chainLength: this.messageChain.length }, 'Max message chain reached, truncating');
        return;
      }
      await this._splitDraft(chatId, generation, startOffset, currentText);
      return;
    }

    await this._editCurrentDraft(chatId, generation, currentText);
  }

  private async _sendInitialDraft(chatId: number, generation: number): Promise<void> {
    const text = this.accumulatedText.length > TELEGRAM_CHAR_LIMIT
      ? this.accumulatedText.slice(0, TELEGRAM_CHAR_LIMIT)
      : this.accumulatedText;

    let sent: { message_id: number };
    try {
      const formatted = this.formatter.formatText(text);
      sent = await withRetry(
        () => this.bot.api.sendMessage(chatId, formatted, { parse_mode: PARSE_MODE }),
        { operationType: 'send' },
        this.logger,
      );
    } catch {
      sent = await withRetry(
        () => this.bot.api.sendMessage(chatId, text),
        { operationType: 'send' },
        this.logger,
      );
    }

    if (generation !== this.streamingGeneration) return;

    const draft: DraftMessage = {
      messageId: sent.message_id,
      lastFlushedLength: text.length,
      startOffset: 0,
      editCount: 0,
    };
    this.currentDraft = draft;
    this.messageChain = [draft];

    // Handle any overflow beyond the initial send
    if (this.accumulatedText.length > TELEGRAM_CHAR_LIMIT && this.messageChain.length < MAX_CHAIN_LENGTH) {
      await this._startNewDraft(chatId, generation, TELEGRAM_CHAR_LIMIT);
    }
  }

  private async _editCurrentDraft(chatId: number, generation: number, text: string): Promise<void> {
    if (!this.currentDraft) return;
    const draft = this.currentDraft;

    try {
      const formatted = this.formatter.formatText(text);
      await withRetry(
        () => this.bot.api.editMessageText(chatId, draft.messageId, formatted, { parse_mode: PARSE_MODE }),
        { operationType: 'edit' },
        this.logger,
      );
    } catch {
      await withRetry(
        () => this.bot.api.editMessageText(chatId, draft.messageId, text),
        { operationType: 'edit' },
        this.logger,
      );
    }

    if (generation !== this.streamingGeneration) return;
    draft.lastFlushedLength = text.length;
    draft.editCount++;
  }

  private async _splitDraft(
    chatId: number,
    generation: number,
    startOffset: number,
    currentText: string,
  ): Promise<void> {
    const finalText = currentText.slice(0, TELEGRAM_CHAR_LIMIT);
    await this._editCurrentDraft(chatId, generation, finalText);
    if (generation !== this.streamingGeneration) return;

    const newStartOffset = startOffset + TELEGRAM_CHAR_LIMIT;
    await this._startNewDraft(chatId, generation, newStartOffset);
  }

  private async _startNewDraft(chatId: number, generation: number, startOffset: number): Promise<void> {
    const overflowText = this.accumulatedText.slice(startOffset);
    if (!overflowText) return;

    const textToSend = overflowText.length > TELEGRAM_CHAR_LIMIT
      ? overflowText.slice(0, TELEGRAM_CHAR_LIMIT)
      : overflowText;

    let sent: { message_id: number };
    try {
      const formatted = this.formatter.formatText(textToSend);
      sent = await withRetry(
        () => this.bot.api.sendMessage(chatId, formatted, { parse_mode: PARSE_MODE }),
        { operationType: 'send' },
        this.logger,
      );
    } catch {
      sent = await withRetry(
        () => this.bot.api.sendMessage(chatId, textToSend),
        { operationType: 'send' },
        this.logger,
      );
    }

    if (generation !== this.streamingGeneration) return;

    const newDraft: DraftMessage = {
      messageId: sent.message_id,
      lastFlushedLength: textToSend.length,
      startOffset,
      editCount: 0,
    };
    this.currentDraft = newDraft;
    this.messageChain.push(newDraft);
  }

  // ---------------------------------------------------------------------------
  // Session lifecycle
  // ---------------------------------------------------------------------------

  reset(): void {
    this.streamingGeneration++;

    if (this.flushTimer !== null) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }

    this.stopTyping();
    this.streamingSessionId = null;
    this.accumulatedText = '';
    this.currentDraft = null;
    this.messageChain = [];
  }

  async resetSafely(): Promise<void> {
    if (this.flushTimer !== null) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }

    if (this.flushInFlight !== null) {
      await this.flushInFlight;
    }

    this.reset();
  }

  async finalizeSession(sessionId: number): Promise<void> {
    try {
      if (this.hasPendingText(sessionId)) {
        if (this.flushTimer !== null) {
          clearTimeout(this.flushTimer);
          this.flushTimer = null;
        }
        await this.flushAccumulatedText();
      }
    } finally {
      this.reset();
    }
  }

  // ---------------------------------------------------------------------------
  // Typing indicator
  // ---------------------------------------------------------------------------

  startTyping(chatId: number): void {
    this.stopTyping();
    this.bot.api.sendChatAction(chatId, 'typing').catch(() => {});
    this.typingInterval = setInterval(() => {
      this.bot.api.sendChatAction(chatId, 'typing').catch(() => {});
    }, 4000);
  }

  stopTyping(): void {
    if (this.typingInterval !== null) {
      clearInterval(this.typingInterval);
      this.typingInterval = null;
    }
  }
}
