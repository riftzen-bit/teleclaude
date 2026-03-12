// src/index.ts
import { loadConfig } from './config.js';
import { createLogger } from './logger.js';
import { SessionManager } from './core/session-manager.js';
import { PairingManager } from './gateway/pairing.js';
import { Gateway } from './gateway/gateway.js';
import { UserProfileManager } from './gateway/user-profile.js';
import { createTelegramBot } from './channels/telegram/bot.js';
import { CHAT_SYSTEM_PROMPT } from './core/chat-prompt.js';

async function main() {
  const config = loadConfig();
  const logger = createLogger();

  logger.info('Starting TeleClaude...');

  const sessionManager = new SessionManager({
    maxSessions: config.claude.maxSessions,
    defaultModel: config.claude.defaultModel,
    permissionMode: config.claude.permissionMode,
    extraArgs: config.claude.extraArgs,
    chatSystemPrompt: CHAT_SYSTEM_PROMPT,
  });

  const pairing = new PairingManager(config.security.dataDir, config.security.pairingTTL);
  const userProfile = new UserProfileManager(config.security.dataDir);
  const gateway = new Gateway(sessionManager, pairing, userProfile);

  const bot = createTelegramBot({
    token: config.telegram.botToken,
    gateway,
    sessionManager,
    logger,
  });

  // Graceful shutdown
  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'Shutting down...');
    await bot.stop();
    await sessionManager.shutdownAll();
    logger.info('Shutdown complete');
    process.exit(0);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  await bot.start();
  logger.info('TeleClaude bot started');
}

main().catch((err) => {
  const msg = String(err?.message ?? err).replace(/\d{8,}:[A-Za-z0-9_-]{35}/g, '[REDACTED]');
  console.error('Fatal error:', msg);
  process.exit(1);
});
