import { describe, it, expect, vi, afterEach } from 'vitest';
import http from 'node:http';
import { startWebhookServer, type WebhookOptions } from '../../../../src/channels/telegram/webhook.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeBot() {
  return { handleUpdate: vi.fn() } as unknown as import('grammy').Bot;
}

function makeLogger() {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  } as unknown as import('../../../../src/logger.js').Logger;
}

function post(port: number, path: string, body: string, headers: Record<string, string> = {}): Promise<{ statusCode: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: '127.0.0.1', port, path, method: 'POST', headers: { 'content-type': 'application/json', ...headers } },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => resolve({ statusCode: res.statusCode ?? 0, body: Buffer.concat(chunks).toString() }));
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}

function get(port: number, path: string): Promise<{ statusCode: number }> {
  return new Promise((resolve, reject) => {
    http.get({ hostname: '127.0.0.1', port, path }, (res) => {
      res.resume();
      res.on('end', () => resolve({ statusCode: res.statusCode ?? 0 }));
    }).on('error', reject);
  });
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('startWebhookServer', () => {
  let closeServer: (() => Promise<void>) | null = null;

  afterEach(async () => {
    if (closeServer) {
      await closeServer();
      closeServer = null;
    }
  });

  it('accepts valid POST with JSON body', async () => {
    const bot = makeBot();
    const logger = makeLogger();
    const options: WebhookOptions = { port: 0, path: '/webhook' };

    // Use port 0 for auto-assign
    const { close } = await startWebhookServer(bot, { ...options, port: 49123 }, logger);
    closeServer = close;

    const update = { update_id: 1, message: { text: 'hi' } };
    const res = await post(49123, '/webhook', JSON.stringify(update));

    expect(res.statusCode).toBe(200);
    expect(res.body).toBe('OK');
    expect(bot.handleUpdate).toHaveBeenCalledWith(update);
  });

  it('returns 404 for wrong path', async () => {
    const bot = makeBot();
    const logger = makeLogger();

    const { close } = await startWebhookServer(bot, { port: 49124, path: '/webhook' }, logger);
    closeServer = close;

    const res = await post(49124, '/wrong', '{}');
    expect(res.statusCode).toBe(404);
  });

  it('returns 404 for GET request', async () => {
    const bot = makeBot();
    const logger = makeLogger();

    const { close } = await startWebhookServer(bot, { port: 49125, path: '/webhook' }, logger);
    closeServer = close;

    const res = await get(49125, '/webhook');
    expect(res.statusCode).toBe(404);
  });

  it('returns 400 for invalid JSON', async () => {
    const bot = makeBot();
    const logger = makeLogger();

    const { close } = await startWebhookServer(bot, { port: 49126, path: '/webhook' }, logger);
    closeServer = close;

    const res = await post(49126, '/webhook', 'not json');
    expect(res.statusCode).toBe(400);
    expect(res.body).toBe('Invalid JSON');
  });

  it('validates secret token with timing-safe comparison', async () => {
    const bot = makeBot();
    const logger = makeLogger();

    const { close } = await startWebhookServer(
      bot,
      { port: 49127, path: '/webhook', secretToken: 'my-secret-123' },
      logger,
    );
    closeServer = close;

    // Correct token
    const ok = await post(49127, '/webhook', '{"update_id":1}', {
      'x-telegram-bot-api-secret-token': 'my-secret-123',
    });
    expect(ok.statusCode).toBe(200);

    // Wrong token
    const bad = await post(49127, '/webhook', '{"update_id":2}', {
      'x-telegram-bot-api-secret-token': 'wrong-token',
    });
    expect(bad.statusCode).toBe(403);

    // Missing token header
    const missing = await post(49127, '/webhook', '{"update_id":3}');
    expect(missing.statusCode).toBe(403);
  });

  it('rejects secret token of different length (no timing leak)', async () => {
    const bot = makeBot();
    const logger = makeLogger();

    const { close } = await startWebhookServer(
      bot,
      { port: 49128, path: '/webhook', secretToken: 'short' },
      logger,
    );
    closeServer = close;

    // Much longer token — should still get 403, not a crash
    const res = await post(49128, '/webhook', '{"update_id":1}', {
      'x-telegram-bot-api-secret-token': 'a-much-longer-secret-token-that-differs-in-length',
    });
    expect(res.statusCode).toBe(403);

    // Much shorter token
    const res2 = await post(49128, '/webhook', '{"update_id":2}', {
      'x-telegram-bot-api-secret-token': 'x',
    });
    expect(res2.statusCode).toBe(403);
  });

  it('allows requests when no secretToken is configured', async () => {
    const bot = makeBot();
    const logger = makeLogger();

    const { close } = await startWebhookServer(
      bot,
      { port: 49129, path: '/hook' },
      logger,
    );
    closeServer = close;

    const res = await post(49129, '/hook', '{"update_id":1}');
    expect(res.statusCode).toBe(200);
  });

  it('close() shuts down the server', async () => {
    const bot = makeBot();
    const logger = makeLogger();

    const { close } = await startWebhookServer(bot, { port: 49130, path: '/webhook' }, logger);

    await close();
    closeServer = null;

    // Server should be down — connection refused
    await expect(post(49130, '/webhook', '{}')).rejects.toThrow();
  });
});
