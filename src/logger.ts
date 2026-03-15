import pino from 'pino';

export function createLogger(level?: string) {
  return pino({
    level: level ?? process.env.LOG_LEVEL ?? 'info',
    transport: process.stdout.isTTY
      ? { target: 'pino-pretty', options: { colorize: true } }
      : undefined,
    redact: [
      'botToken', '*.botToken', '*.*.botToken',
      'pairingCode', '*.pairingCode', '*.*.pairingCode',
      'token', '*.token', '*.*.token',
      'secretToken', '*.secretToken', '*.*.secretToken',
    ],
  });
}

export type Logger = ReturnType<typeof createLogger>;
