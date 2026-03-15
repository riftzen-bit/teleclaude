// src/index.ts
import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { loadConfig } from './config.js';
import { createLogger } from './logger.js';
import { SessionManager } from './core/session-manager.js';
import { PairingManager } from './gateway/pairing.js';
import { Gateway } from './gateway/gateway.js';
import { UserProfileManager } from './gateway/user-profile.js';
import { createTelegramBot } from './channels/telegram/bot.js';
import { buildDefaultChatPrompt } from './core/chat-prompt.js';
import { SettingsManager } from './gateway/settings.js';
import {
  TELEGRAM_TOKEN_BOOTSTRAP_ENV,
  readBootstrappedToken,
  relaunchWithTokenHandoff,
  shouldRelaunchForTokenHandoff,
} from './token-bootstrap.js';

async function main(): Promise<boolean> {
  if (shouldRelaunchForTokenHandoff()) {
    await relaunchWithTokenHandoff();
    return false;
  }

  const bootstrappedToken = process.env[TELEGRAM_TOKEN_BOOTSTRAP_ENV] === '1'
    ? readBootstrappedToken()
    : undefined;

  const config = loadConfig(bootstrappedToken);
  const logger = createLogger();

  // Verify claude binary is in PATH
  try {
    execFileSync('which', ['claude'], { encoding: 'utf-8', stdio: 'pipe' });
  } catch {
    logger.error('Claude Code CLI not found in PATH. Install it first: https://docs.anthropic.com/en/docs/claude-code');
    process.exit(1);
  }

  // Verify data directory is writable
  try {
    fs.accessSync(config.security.dataDir, fs.constants.W_OK);
  } catch {
    try {
      fs.mkdirSync(config.security.dataDir, { recursive: true, mode: 0o700 });
    } catch (err) {
      logger.error({ err, path: config.security.dataDir }, 'Data directory is not writable');
      process.exit(1);
    }
  }

  logger.info({
    nodeVersion: process.version,
    platform: process.platform,
    dataDir: config.security.dataDir,
    maxSessions: config.claude.maxSessions,
    permissionMode: config.claude.permissionMode,
  }, 'TeleClaude starting...');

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
  const gateway = new Gateway(sessionManager, pairing, userProfile, settings, config.security.dataDir);

  const bot = createTelegramBot({
    token: config.telegram.botToken,
    gateway,
    sessionManager,
    logger,
    dataDir: config.security.dataDir,
  });

  const healthFile = path.resolve(config.security.dataDir, 'health');

  // Graceful shutdown
  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'Shutting down...');
    try { fs.unlinkSync(healthFile); } catch {}
    await bot.stop().catch((err) => logger.error({ err }, 'Error stopping bot'));
    await sessionManager.shutdownAll().catch((err) => logger.error({ err }, 'Error shutting down sessions'));
    logger.info('Shutdown complete');
    process.exit(0);
  };

  process.on('SIGINT', () => { shutdown('SIGINT').catch((err) => { logger.error({ err }, 'Error during SIGINT shutdown'); process.exit(1); }); });
  process.on('SIGTERM', () => { shutdown('SIGTERM').catch((err) => { logger.error({ err }, 'Error during SIGTERM shutdown'); process.exit(1); }); });
  process.on('SIGHUP', () => { shutdown('SIGHUP').catch((err) => { logger.error({ err }, 'Error during SIGHUP shutdown'); process.exit(1); }); });

  await bot.api.setMyCommands([
    { command: 'start', description: 'Get started with TeleClaude' },
    { command: 'pair', description: 'Pair with host: /pair <code>' },
    { command: 'setup', description: 'Set up chat style' },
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
  ]).catch((err) => logger.warn({ err }, 'Failed to set bot commands'));
  try {
    await bot.start();
  } catch (err) {
    logger.error({ err }, 'Bot failed to start, rolling back webhook');
    await bot.api.deleteWebhook().catch(() => {});
    throw err;
  }
  fs.writeFileSync(healthFile, new Date().toISOString(), { mode: 0o600 });
  logger.info('TeleClaude bot started');

  return true;
}

main()
  .then((started) => {
    if (started === false) {
      process.exit(0);
    }
  })
  .catch((err) => {
    const msg = String(err?.message ?? err).replace(/\d{8,}:[A-Za-z0-9_-]{35}/g, '[REDACTED]');
    console.error('Fatal error:', msg);
    process.exit(1);
  });

export default main;
