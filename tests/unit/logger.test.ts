import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { pinoMock } = vi.hoisted(() => ({
  pinoMock: vi.fn(() => ({ info: vi.fn() })),
}));

vi.mock('pino', () => ({
  default: pinoMock,
}));

import { createLogger } from '../../src/logger.js';

describe('createLogger', () => {
  const originalIsTTY = process.stdout.isTTY;
  const originalLogLevel = process.env.LOG_LEVEL;

  beforeEach(() => {
    pinoMock.mockClear();
    delete process.env.LOG_LEVEL;
    Object.defineProperty(process.stdout, 'isTTY', {
      configurable: true,
      value: false,
    });
  });

  afterEach(() => {
    if (originalLogLevel === undefined) {
      delete process.env.LOG_LEVEL;
    } else {
      process.env.LOG_LEVEL = originalLogLevel;
    }
    Object.defineProperty(process.stdout, 'isTTY', {
      configurable: true,
      value: originalIsTTY,
    });
  });

  it('uses explicit level argument over env', () => {
    process.env.LOG_LEVEL = 'debug';
    createLogger('warn');

    expect(pinoMock).toHaveBeenCalledWith(expect.objectContaining({ level: 'warn' }));
  });

  it('uses LOG_LEVEL when explicit level is not provided', () => {
    process.env.LOG_LEVEL = 'error';
    createLogger();

    expect(pinoMock).toHaveBeenCalledWith(expect.objectContaining({ level: 'error' }));
  });

  it('defaults level to info when no level is configured', () => {
    createLogger();

    expect(pinoMock).toHaveBeenCalledWith(expect.objectContaining({ level: 'info' }));
  });

  it('enables pretty transport in TTY mode', () => {
    Object.defineProperty(process.stdout, 'isTTY', {
      configurable: true,
      value: true,
    });

    createLogger();

    expect(pinoMock).toHaveBeenCalledWith(expect.objectContaining({
      transport: {
        target: 'pino-pretty',
        options: { colorize: true },
      },
    }));
  });

  it('sets token redaction keys', () => {
    createLogger();

    expect(pinoMock).toHaveBeenCalledWith(expect.objectContaining({
      redact: [
        'botToken', '*.botToken', '*.*.botToken',
        'pairingCode', '*.pairingCode', '*.*.pairingCode',
        'token', '*.token', '*.*.token',
        'secretToken', '*.secretToken', '*.*.secretToken',
      ],
    }));
  });
});
