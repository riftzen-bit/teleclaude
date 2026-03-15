// src/config.ts
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { z } from 'zod';

const ClaudeSchema = z.object({
  defaultModel: z.string().default('sonnet'),
  permissionMode: z.enum(['default', 'acceptEdits', 'plan', 'dontAsk', 'auto', 'bypassPermissions']).default('default'),
  maxSessions: z.number().int().min(1).max(20).default(5),
  extraArgs: z.array(z.string()).default([]),
});

const SecuritySchema = z.object({
  pairingTTL: z.number().int().min(60).max(3600).default(300),
  dataDir: z.string().default('~/.teleclaude'),
});

// BUG 2 & 3 FIX: Webhook schema with valid port guard
const WebhookSchema = z.object({
  url: z.string().url(),
  port: z.number().int().min(1).max(65535).optional(),
  secretToken: z.string().optional(),
});

// BUG 2 FIX: refine ensures webhook config is present when mode=webhook
const TelegramSchema = z
  .object({
    botToken: z.string().min(1),
    mode: z.enum(['polling', 'webhook']).default('polling'),
    webhook: WebhookSchema.optional(),
  })
  .refine((t) => t.mode !== 'webhook' || t.webhook !== undefined, {
    message: 'TELEGRAM_WEBHOOK_URL is required when TELEGRAM_MODE=webhook',
  });

// BUG 1 FIX: use factory function so Zod creates fresh default objects on each parse
const ConfigSchema = z.object({
  telegram: TelegramSchema,
  claude: ClaudeSchema.default(() => ClaudeSchema.parse({})),
  security: SecuritySchema.default(() => SecuritySchema.parse({})),
});

export type TeleClaudeConfig = z.infer<typeof ConfigSchema>;

function loadRawConfig(configPath: string): Record<string, unknown> {
  if (!fs.existsSync(configPath)) return {};

  const raw = fs.readFileSync(configPath, 'utf-8');
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`Invalid JSON in config file: ${configPath}`);
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Config file root must be a JSON object: ${configPath}`);
  }

  return parsed as Record<string, unknown>;
}

function loadSecurityConfig(): z.infer<typeof SecuritySchema> {
  const home = os.homedir();
  const configPath = path.join(home, '.teleclaude', 'config.json');

  const fileConfig = loadRawConfig(configPath);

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

export function loadConfig(botTokenOverride?: string): TeleClaudeConfig {
  const home = os.homedir();
  const configPath = path.join(home, '.teleclaude', 'config.json');

  const fileConfig = loadRawConfig(configPath);

  const botToken = botTokenOverride ?? process.env.TELEGRAM_BOT_TOKEN;
  if (!botToken) {
    throw new Error(
      'TELEGRAM_BOT_TOKEN environment variable is required. ' +
      'Create a bot via @BotFather on Telegram and set the token.',
    );
  }

  // BUG 3 FIX: parse TELEGRAM_WEBHOOK_PORT with isNaN guard
  const rawMode = process.env.TELEGRAM_MODE;
  const rawWebhookUrl = process.env.TELEGRAM_WEBHOOK_URL;
  const rawWebhookPort = process.env.TELEGRAM_WEBHOOK_PORT;
  const rawSecretToken = process.env.TELEGRAM_WEBHOOK_SECRET;

  const envTelegram: Record<string, unknown> = {};
  if (rawMode) envTelegram.mode = rawMode;
  if (rawWebhookUrl) {
    const webhook: Record<string, unknown> = { url: rawWebhookUrl };
    if (rawWebhookPort !== undefined) {
      const parsedPort = parseInt(rawWebhookPort, 10);
      if (!isNaN(parsedPort)) webhook.port = parsedPort;
    }
    if (rawSecretToken) webhook.secretToken = rawSecretToken;
    envTelegram.webhook = webhook;
  }

  const merged = {
    ...fileConfig,
    telegram: { ...(fileConfig.telegram as object ?? {}), ...envTelegram, botToken },
  };

  const config = ConfigSchema.parse(merged);

  // Resolve ~ in dataDir
  config.security.dataDir = config.security.dataDir.startsWith('~')
    ? home + config.security.dataDir.slice(1)
    : config.security.dataDir;

  return config;
}
