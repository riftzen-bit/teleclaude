// src/index.ts
import * as fs from 'node:fs';
import * as path from 'node:path';
import { loadConfig } from './config.js';
import { createLogger } from './logger.js';
import { SessionManager } from './core/session-manager.js';
import { PairingManager } from './gateway/pairing.js';
import { Gateway } from './gateway/gateway.js';
import { UserProfileManager } from './gateway/user-profile.js';
import { createTelegramBot } from './channels/telegram/bot.js';
import { buildDefaultChatPrompt } from './core/chat-prompt.js';
import { SettingsManager } from './gateway/settings.js';

async function main() {
  const config = loadConfig();
  const logger = createLogger();

  logger.info('Starting TeleClaude...');

  const memoriesDir = path.resolve(config.security.dataDir, 'memories');
  fs.mkdirSync(memoriesDir, { recursive: true, mode: 0o700 });

  const settings = new SettingsManager(config.security.dataDir, config.claude.defaultModel);

  const sessionManager = new SessionManager({
    maxSessions: config.claude.maxSessions,
    getModel: () => settings.getModel(),
    getEffortArgs: () => settings.getEffortArgs(),
    permissionMode: config.claude.permissionMode,
    extraArgs: config.claude.extraArgs,
    chatSystemPrompt: buildDefaultChatPrompt(memoriesDir),
  });

  const pairing = new PairingManager(config.security.dataDir, config.security.pairingTTL);
  const userProfile = new UserProfileManager(config.security.dataDir, memoriesDir);
  const gateway = new Gateway(sessionManager, pairing, userProfile, settings);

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

  await bot.api.setMyCommands([
    { command: 'start', description: 'Get started with TeleClaude' },
    { command: 'pair', description: 'Pair with host: /pair <code>' },
    { command: 'setup', description: 'Set up bot personality' },
    { command: 'new', description: 'Create session: /new <path>' },
    { command: 'sessions', description: 'List active sessions' },
    { command: 'switch', description: 'Switch session: /switch <id>' },
    { command: 'stop', description: 'Stop current execution' },
    { command: 'kill', description: 'Kill session: /kill <id>' },
    { command: 'compact', description: 'Compact context' },
    { command: 'model', description: 'Show/set model' },
    { command: 'thinking', description: 'Show/set thinking level' },
    { command: 'status', description: 'Show bot status' },
    { command: 'unpair', description: 'Disconnect from host' },
    { command: 'help', description: 'Show all commands' },
  ]);
  await bot.start();
  logger.info('TeleClaude bot started');
}

main().catch((err) => {
  const msg = String(err?.message ?? err).replace(/\d{8,}:[A-Za-z0-9_-]{35}/g, '[REDACTED]');
  console.error('Fatal error:', msg);
  process.exit(1);
});
