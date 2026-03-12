// src/channels/telegram/handlers.ts
import type { Bot } from 'grammy';
import type { Gateway } from '../../gateway/gateway.js';
import type { SessionManager } from '../../core/session-manager.js';
import type { TelegramFormatter } from './formatter.js';
import type { Logger } from '../../logger.js';
import { parseCallbackData } from './keyboard.js';

export function setupHandlers(
  bot: Bot,
  gateway: Gateway,
  sessionManager: SessionManager,
  formatter: TelegramFormatter,
  logger: Logger,
): void {
  // Handle text messages (commands + prompts)
  bot.on('message:text', async (ctx) => {
    const userId = ctx.from.id;
    const text = ctx.message.text;

    logger.info({ userId, text: text.slice(0, 50) }, 'Received message');

    const response = await gateway.handleMessage(userId, text);

    if (response.content) {
      const chunks = formatter.chunkMessage(response.content);
      for (const chunk of chunks) {
        await ctx.reply(chunk, { parse_mode: 'MarkdownV2' }).catch(() => {
          // Fallback to plain text if markdown fails
          return ctx.reply(chunk);
        });
      }
    }
  });

  // Handle callback queries (permission approve/deny)
  bot.on('callback_query:data', async (ctx) => {
    const data = parseCallbackData(ctx.callbackQuery.data);
    if (!data) {
      await ctx.answerCallbackQuery({ text: 'Invalid action' });
      return;
    }

    logger.info({ data }, 'Permission response');
    await ctx.answerCallbackQuery({ text: data.action === 'allow' ? 'Allowed' : 'Denied' });

    // Update the message to show the decision
    await ctx.editMessageReplyMarkup({ reply_markup: { inline_keyboard: [] } });
    await ctx.editMessageText(
      `Permission ${data.action}ed`,
    );
  });

  // Set up session event forwarding
  sessionManager.on('assistant-text', ({ sessionId, data }: { sessionId: number; data: unknown }) => {
    // This will be enhanced with streaming message updates
    logger.debug({ sessionId }, 'Assistant text event');
  });

  bot.catch((err) => {
    logger.error({ error: err }, 'Bot error');
  });
}
