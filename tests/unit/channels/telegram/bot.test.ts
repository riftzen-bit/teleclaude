import { describe, it, expect, vi, beforeEach } from 'vitest';

const { BotMock, setupHandlersMock } = vi.hoisted(() => ({
  BotMock: vi.fn(function MockBot(this: Record<string, unknown>, token: string) {
    this.token = token;
  }),
  setupHandlersMock: vi.fn(),
}));

vi.mock('grammy', () => ({
  Bot: BotMock,
}));

vi.mock('../../../../src/channels/telegram/handlers.js', () => ({
  setupHandlers: setupHandlersMock,
}));

import { createTelegramBot } from '../../../../src/channels/telegram/bot.js';

describe('createTelegramBot', () => {
  beforeEach(() => {
    BotMock.mockClear();
    setupHandlersMock.mockClear();
  });

  it('creates grammy bot and wires handlers', () => {
    const gateway = { handleMessage: vi.fn() } as any;
    const sessionManager = {} as any;
    const logger = { info: vi.fn() } as any;

    const bot = createTelegramBot({
      token: 'telegram-token',
      gateway,
      sessionManager,
      logger,
      dataDir: '/tmp/test-data',
    }) as unknown as { token: string };

    expect(BotMock).toHaveBeenCalledWith('telegram-token');
    expect(setupHandlersMock).toHaveBeenCalledTimes(1);
    expect(setupHandlersMock).toHaveBeenCalledWith(
      bot,
      gateway,
      sessionManager,
      expect.anything(),
      logger,
      '/tmp/test-data',
    );
    expect(bot.token).toBe('telegram-token');
  });
});
