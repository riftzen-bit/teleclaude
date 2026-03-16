// src/channels/telegram/webhook.ts
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import type { Bot } from 'grammy';
import type { Logger } from '../../logger.js';

const MAX_BODY_SIZE = 1_048_576; // 1 MB

export interface WebhookOptions {
  port: number;
  path: string;
  secretToken?: string;
}

export async function startWebhookServer(
  bot: Bot,
  options: WebhookOptions,
  logger: Logger,
): Promise<{ close: () => Promise<void> }> {
  const { port, path: webhookPath, secretToken } = options;

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    if (req.method !== 'POST' || req.url !== webhookPath) {
      res.writeHead(404).end();
      return;
    }

    if (secretToken !== undefined) {
      const header = req.headers['x-telegram-bot-api-secret-token'];
      if (typeof header !== 'string') {
        res.writeHead(403).end();
        return;
      }
      // Hash both to fixed length before comparing — avoids leaking token length via timing
      const hashA = createHash('sha256').update(header).digest();
      const hashB = createHash('sha256').update(secretToken).digest();
      if (!timingSafeEqual(hashA, hashB)) {
        res.writeHead(403).end();
        return;
      }
    }

    const chunks: Buffer[] = [];
    let size = 0;
    let aborted = false;

    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_SIZE) {
        aborted = true;
        res.writeHead(413).end('Request too large');
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (aborted) return;

      const body = Buffer.concat(chunks);
      try {
        const update = JSON.parse(body.toString('utf-8'));
        bot.handleUpdate(update);
        res.writeHead(200).end('OK');
      } catch {
        res.writeHead(400).end('Invalid JSON');
      }
    });

    req.on('error', (err) => {
      logger.error({ err }, 'Error reading webhook request body');
      if (!res.headersSent) {
        res.writeHead(500).end();
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.listen(port, resolve);
    server.once('error', reject);
  });

  logger.info({ port, path: webhookPath }, 'Webhook server listening');

  return {
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
