// src/channels/telegram/bot.ts
import { Bot } from 'grammy';
import type { Gateway } from '../../gateway/gateway.js';
import type { SessionManager } from '../../core/session-manager.js';
import { TelegramFormatter } from './formatter.js';
import type { Logger } from '../../logger.js';
import { setupHandlers } from './handlers.js';

export interface TelegramBotOptions {
  token: string;
  gateway: Gateway;
  sessionManager: SessionManager;
  logger: Logger;
}

export function createTelegramBot(options: TelegramBotOptions): Bot {
  const { token, gateway, sessionManager, logger } = options;
  const bot = new Bot(token);
  const formatter = new TelegramFormatter();

  setupHandlers(bot, gateway, sessionManager, formatter, logger);

  return bot;
}
