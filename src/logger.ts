import pino from 'pino';

export function createLogger(level?: string) {
  return pino({
    level: level ?? process.env.LOG_LEVEL ?? 'info',
    transport: process.stdout.isTTY
      ? { target: 'pino-pretty', options: { colorize: true } }
      : undefined,
    redact: ['botToken', 'pairingCode', 'token'],
  });
}

export type Logger = ReturnType<typeof createLogger>;
