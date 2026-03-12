// src/config.ts
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { z } from 'zod';

const ClaudeSchema = z.object({
  defaultModel: z.string().default('sonnet'),
  permissionMode: z.enum(['default', 'acceptEdits', 'plan']).default('default'),
  maxSessions: z.number().int().min(1).max(20).default(5),
  extraArgs: z.array(z.string()).default([]),
});

const SecuritySchema = z.object({
  pairingTTL: z.number().int().min(60).max(3600).default(300),
  dataDir: z.string().default('~/.teleclaude'),
});

const ConfigSchema = z.object({
  telegram: z.object({
    botToken: z.string().min(1),
  }),
  claude: ClaudeSchema.default(ClaudeSchema.parse({})),
  security: SecuritySchema.default(SecuritySchema.parse({})),
});

export type TeleClaudeConfig = z.infer<typeof ConfigSchema>;

function loadSecurityConfig(): z.infer<typeof SecuritySchema> {
  const home = os.homedir();
  const configPath = path.join(home, '.teleclaude', 'config.json');

  let fileConfig: Record<string, unknown> = {};
  if (fs.existsSync(configPath)) {
    const raw = fs.readFileSync(configPath, 'utf-8');
    fileConfig = JSON.parse(raw);
  }

  const parsed = SecuritySchema.parse((fileConfig as { security?: unknown }).security ?? {});
  parsed.dataDir = parsed.dataDir.startsWith('~') ? home + parsed.dataDir.slice(1) : parsed.dataDir;
  return parsed;
}

export function loadDataDir(): string {
  return loadSecurityConfig().dataDir;
}

export function loadSecuritySettings(): { dataDir: string; pairingTTL: number } {
  const config = loadSecurityConfig();
  return { dataDir: config.dataDir, pairingTTL: config.pairingTTL };
}

export function loadConfig(): TeleClaudeConfig {
  const home = os.homedir();
  const configPath = path.join(home, '.teleclaude', 'config.json');

  let fileConfig: Record<string, unknown> = {};
  if (fs.existsSync(configPath)) {
    const raw = fs.readFileSync(configPath, 'utf-8');
    fileConfig = JSON.parse(raw);
  }

  const botToken = process.env.TELEGRAM_BOT_TOKEN;
  if (!botToken) {
    throw new Error(
      'TELEGRAM_BOT_TOKEN environment variable is required. ' +
      'Create a bot via @BotFather on Telegram and set the token.',
    );
  }

  const merged = {
    ...fileConfig,
    telegram: { botToken, ...(fileConfig.telegram as object ?? {}) },
  };

  const config = ConfigSchema.parse(merged);

  // Resolve ~ in dataDir
  config.security.dataDir = config.security.dataDir.startsWith('~')
    ? home + config.security.dataDir.slice(1)
    : config.security.dataDir;

  return config;
}
