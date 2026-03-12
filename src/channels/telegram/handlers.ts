// src/channels/telegram/handlers.ts
import type { Bot } from 'grammy';
import type { Gateway } from '../../gateway/gateway.js';
import type { SessionManager } from '../../core/session-manager.js';
import type { TelegramFormatter } from './formatter.js';
import type { Logger } from '../../logger.js';
import type { ToolUseContent, ResultEvent } from '../../core/types.js';
import { parseCallbackData } from './keyboard.js';

const THROTTLE_MS = 500;

export function setupHandlers(
  bot: Bot,
  gateway: Gateway,
  sessionManager: SessionManager,
  formatter: TelegramFormatter,
  logger: Logger,
): void {
  // Streaming state — tracks the active user chat for out-of-band event delivery
  let activeChatId: number | null = null;
  let streamingMsgId: number | null = null;
  let accumulatedText = '';
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  let typingInterval: ReturnType<typeof setInterval> | null = null;

  function stopTypingIndicator(): void {
    if (typingInterval !== null) {
      clearInterval(typingInterval);
      typingInterval = null;
    }
  }

  function startTypingIndicator(chatId: number): void {
    stopTypingIndicator();
    bot.api.sendChatAction(chatId, 'typing').catch(() => {});
    typingInterval = setInterval(() => {
      bot.api.sendChatAction(chatId, 'typing').catch(() => {});
    }, 4000);
  }

  function resetStreamingState(): void {
    if (flushTimer !== null) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    stopTypingIndicator();
    streamingMsgId = null;
    accumulatedText = '';
  }

  async function flushAccumulatedText(): Promise<void> {
    flushTimer = null;
    if (!activeChatId || !accumulatedText) return;

    const text = accumulatedText;

    if (streamingMsgId === null) {
      try {
        const sent = await bot.api.sendMessage(activeChatId, text);
        streamingMsgId = sent.message_id;
      } catch (err) {
        logger.error({ error: err }, 'Failed to send streaming message');
      }
    } else {
      try {
        await bot.api.editMessageText(activeChatId, streamingMsgId, text);
      } catch (err) {
        logger.error({ error: err }, 'Failed to edit streaming message');
      }
    }
  }

  function scheduleFlush(): void {
    if (flushTimer !== null) return;
    flushTimer = setTimeout(() => {
      flushAccumulatedText().catch((err) => {
        logger.error({ error: err }, 'Flush error');
      });
    }, THROTTLE_MS);
  }

  // Handle text messages (commands + prompts)
  bot.on('message:text', async (ctx) => {
    const userId = ctx.from?.id;
    if (!userId) return;
    const text = ctx.message.text;
    activeChatId = ctx.chat.id;

    logger.info({ userId, text: text.slice(0, 50) }, 'Received message');

    const response = await gateway.handleMessage(userId, text);

    if (response.content) {
      const chunks = formatter.chunkMessage(response.content);
      for (const chunk of chunks) {
        await ctx.reply(chunk, { parse_mode: 'MarkdownV2' }).catch(() => {
          return ctx.reply(chunk);
        });
      }
    } else {
      // Empty response means a prompt was forwarded — show typing indicator
      resetStreamingState();
      startTypingIndicator(activeChatId);
    }
  });

  // Handle callback queries (permission approve/deny)
  bot.on('callback_query:data', async (ctx) => {
    // Auth check: only paired user can approve/deny permissions
    const userId = ctx.from?.id;
    if (!userId || !gateway.isUserPaired(userId)) {
      await ctx.answerCallbackQuery({ text: 'Unauthorized' });
      return;
    }

    const data = parseCallbackData(ctx.callbackQuery.data);
    if (!data) {
      await ctx.answerCallbackQuery({ text: 'Invalid action' });
      return;
    }

    logger.info({ data }, 'Permission response');
    await ctx.answerCallbackQuery({ text: data.action === 'allow' ? 'Allowed' : 'Denied' });

    await ctx.editMessageReplyMarkup({ reply_markup: { inline_keyboard: [] } });
    const actionLabel = data.action === 'allow' ? 'allowed' : 'denied';
    await ctx.editMessageText(`Permission ${actionLabel}`);

    // Forward the permission decision to the session so Claude Code can proceed
    gateway.handlePermissionResponse(data.sessionId, data.toolId, data.action);
  });

  // Only forward events from the active or chat session to avoid cross-session output leaking
  function isRelevantSession(sessionId: number): boolean {
    const active = sessionManager.getActiveSession();
    if (active && active.id === sessionId) return true;
    const chatSession = sessionManager.getChatSession();
    return !!chatSession && chatSession.id === sessionId;
  }

  function isChatSession(sessionId: number): boolean {
    const chatSession = sessionManager.getChatSession();
    return !!chatSession && chatSession.id === sessionId;
  }

  // Set up session event forwarding
  sessionManager.on('assistant-text', ({ sessionId, data }: { sessionId: number; data: unknown }) => {
    if (!activeChatId || !isRelevantSession(sessionId)) return;
    logger.debug({ sessionId }, 'Assistant text event');

    if (typeof data === 'string') {
      accumulatedText += data;
    }

    scheduleFlush();
  });

  sessionManager.on('tool-use', ({ sessionId, data }: { sessionId: number; data: unknown }) => {
    if (!activeChatId || !isRelevantSession(sessionId)) return;
    if (isChatSession(sessionId)) return; // suppress tool-use for chat sessions
    logger.debug({ sessionId }, 'Tool use event');

    const chatId = activeChatId;
    const formatted = formatter.formatToolUse(data as ToolUseContent);
    bot.api.sendMessage(chatId, formatted).catch((err) => {
      logger.error({ error: err }, 'Failed to send tool use message');
    });
  });

  sessionManager.on('result', ({ sessionId, data }: { sessionId: number; data: unknown }) => {
    if (!activeChatId || !isRelevantSession(sessionId)) return;

    resetStreamingState();

    // Suppress "Done (X.Xs, $Y.YY)" for chat sessions — just reset state
    if (isChatSession(sessionId)) return;

    logger.debug({ sessionId }, 'Result event');
    const chatId = activeChatId;
    const formatted = formatter.formatResult(data as ResultEvent);
    bot.api.sendMessage(chatId, formatted).catch((err) => {
      logger.error({ error: err }, 'Failed to send result message');
    });
  });

  sessionManager.on('crashed', ({ sessionId }: { sessionId: number; data: unknown }) => {
    if (!activeChatId) return;  // crash notifications always delivered regardless of active session
    logger.debug({ sessionId }, 'Session crashed');

    const chatId = activeChatId;
    resetStreamingState();

    bot.api.sendMessage(chatId, `Session #${sessionId} crashed`).catch((err) => {
      logger.error({ error: err }, 'Failed to send crash notification');
    });
  });

  bot.catch((err) => {
    logger.error({ error: err }, 'Bot error');
  });
}
