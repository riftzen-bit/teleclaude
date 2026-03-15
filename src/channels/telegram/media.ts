import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const MAX_MEDIA_BYTES = 10 * 1024 * 1024;
const TEMP_MEDIA_PREFIX = path.join(os.tmpdir(), 'teleclaude-media-');
const FALLBACK_RETENTION_MS = 10 * 60 * 1000;
const FILE_DOWNLOAD_TIMEOUT_MS = 15_000;
const MEDIA_TOO_LARGE_ERROR = 'Media file exceeds 10MB limit';

interface TelegramApiLike {
  token?: string;
  getFile(fileId: string): Promise<{ file_path?: string; filePath?: string }>;
}

export async function downloadTelegramFile(api: TelegramApiLike, fileId: string): Promise<Uint8Array> {
  const file = await api.getFile(fileId);
  const filePath =
    typeof file.file_path === 'string' ? file.file_path
      : typeof file.filePath === 'string' ? file.filePath
        : null;

  if (!filePath) {
    throw new Error('Telegram did not return a downloadable file path');
  }

  if (!(/^[\w/\-.]+$/).test(filePath) || filePath.includes('..') || filePath.startsWith('/') || filePath.includes('?')) {
    throw new Error('Invalid file path returned from Telegram API');
  }

  const token = typeof api.token === 'string' && api.token.trim() ? api.token : null;
  if (!token) {
    throw new Error('Bot token not available from API context');
  }

  const url = `https://api.telegram.org/file/bot${token}/${filePath}`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FILE_DOWNLOAD_TIMEOUT_MS);

  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) {
      throw new Error(`Failed to download Telegram file (${response.status})`);
    }

    return await readResponseBytes(response, controller);
  } catch (err) {
    if ((err as { name?: string }).name === 'AbortError') {
      throw new Error('Telegram file download timed out');
    }
    throw err;
  } finally {
    clearTimeout(timeout);
  }
}

async function readResponseBytes(response: Response, controller: AbortController): Promise<Uint8Array> {
  const contentLength = getContentLength(response);
  if (contentLength !== null && contentLength > MAX_MEDIA_BYTES) {
    throw new Error(MEDIA_TOO_LARGE_ERROR);
  }

  if (!response.body || typeof response.body.getReader !== 'function') {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength === 0) {
      throw new Error('Downloaded media is empty');
    }
    if (bytes.byteLength > MAX_MEDIA_BYTES) {
      throw new Error(MEDIA_TOO_LARGE_ERROR);
    }
    return bytes;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
      total += chunk.byteLength;
      if (total > MAX_MEDIA_BYTES) {
        void reader.cancel(MEDIA_TOO_LARGE_ERROR).catch(() => {});
        controller.abort();
        throw new Error(MEDIA_TOO_LARGE_ERROR);
      }

      chunks.push(chunk);
    }
  } finally {
    reader.releaseLock();
  }

  if (total === 0) {
    throw new Error('Downloaded media is empty');
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function getContentLength(response: Response): number | null {
  const headerValue = (response as { headers?: { get?: (name: string) => string | null } }).headers?.get?.('content-length');
  if (typeof headerValue !== 'string') {
    return null;
  }

  const parsed = Number.parseInt(headerValue, 10);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return null;
  }

  return parsed;
}

export function toBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64');
}

async function createTempMediaDir(): Promise<string> {
  const dirPath = await fs.mkdtemp(TEMP_MEDIA_PREFIX);
  await fs.chmod(dirPath, 0o700);
  return dirPath;
}

export async function extractVideoFrame(videoBytes: Uint8Array): Promise<Uint8Array> {
  const tempDir = await createTempMediaDir();
  const inputPath = path.join(tempDir, `${randomUUID()}.mp4`);
  const outputPath = path.join(tempDir, `${randomUUID()}.jpg`);

  await fs.writeFile(inputPath, Buffer.from(videoBytes), { mode: 0o600 });

  try {
    await execFileAsync(
      'ffmpeg',
      ['-y', '-hide_banner', '-loglevel', 'error', '-i', inputPath, '-frames:v', '1', outputPath],
      { timeout: 15_000, maxBuffer: 1024 * 1024 },
    );
    const frame = await fs.readFile(outputPath);
    if (frame.byteLength === 0) {
      throw new Error('Extracted frame is empty');
    }
    if (frame.byteLength > MAX_MEDIA_BYTES) {
      throw new Error(MEDIA_TOO_LARGE_ERROR);
    }
    return new Uint8Array(frame);
  } finally {
    void fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function persistFallbackFile(bytes: Uint8Array, extension: string): Promise<string> {
  const sanitizedExt = sanitizeExtension(extension);
  const tempDir = await createTempMediaDir();
  const filePath = path.join(tempDir, `${randomUUID()}.${sanitizedExt}`);

  try {
    await fs.writeFile(filePath, Buffer.from(bytes), { mode: 0o600 });
  } catch (err) {
    void fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }

  const timer = setTimeout(() => {
    void fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }, FALLBACK_RETENTION_MS);
  timer.unref?.();

  return filePath;
}

function sanitizeExtension(extension: string): string {
  const normalized = extension.trim().replace(/^\./, '').toLowerCase();
  if (!normalized) return 'bin';
  return normalized.replace(/[^a-z0-9]/g, '') || 'bin';
}
