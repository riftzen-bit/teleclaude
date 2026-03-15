import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fsPromises from 'node:fs/promises';
import * as path from 'node:path';
import * as childProcess from 'node:child_process';
import { downloadTelegramFile, extractVideoFrame, persistFallbackFile, toBase64 } from '../../../../src/channels/telegram/media.js';

vi.mock('node:child_process');
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>();
  return { ...real };
});

// Alias for readability — this is the mocked module instance used in the SUT
const fs = fsPromises;

describe('telegram media helpers', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    delete process.env.TELEGRAM_BOT_TOKEN;
  });

  afterEach(() => {
    vi.useRealTimers();
    globalThis.fetch = originalFetch;
    delete process.env.TELEGRAM_BOT_TOKEN;
  });

  it('downloads Telegram file bytes and converts to base64', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      arrayBuffer: async () => Uint8Array.from([1, 2, 3]).buffer,
    } as any);

    const bytes = await downloadTelegramFile(
      {
        token: 'test-token',
        getFile: vi.fn().mockResolvedValue({ file_path: 'photos/a.jpg' }),
      },
      'file-1',
    );

    expect(Array.from(bytes)).toEqual([1, 2, 3]);
    expect(toBase64(bytes)).toBe('AQID');
  });

  it('throws a timeout-style error when fetch is aborted', async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(Object.assign(new Error('aborted'), { name: 'AbortError' }));

    await expect(downloadTelegramFile(
      {
        token: 'test-token',
        getFile: vi.fn().mockResolvedValue({ file_path: 'photos/a.jpg' }),
      },
      'file-1',
    )).rejects.toThrow(/timed out/i);
  });

  it('times out when response body read stalls after headers are received', async () => {
    vi.useFakeTimers();

    globalThis.fetch = vi.fn().mockImplementation((_url, init?: RequestInit) => {
      const signal = init?.signal;
      const reader = {
        read: vi.fn().mockImplementation(async () => {
          return new Promise<{ done: boolean; value?: Uint8Array }>((resolve, reject) => {
            const bodyTimer = setTimeout(() => resolve({ done: true }), 30_000);
            signal?.addEventListener('abort', () => {
              clearTimeout(bodyTimer);
              reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
            }, { once: true });
          });
        }),
        releaseLock: vi.fn(),
        cancel: vi.fn().mockResolvedValue(undefined),
      };

      return Promise.resolve({
        ok: true,
        headers: { get: vi.fn().mockReturnValue(null) },
        body: { getReader: () => reader },
      } as any);
    });

    const download = downloadTelegramFile(
      {
        token: 'test-token',
        getFile: vi.fn().mockResolvedValue({ file_path: 'videos/stalled.mp4' }),
      },
      'file-stalled',
    );
    const assertion = expect(download).rejects.toThrow(/timed out/i);

    await vi.advanceTimersByTimeAsync(30_000);

    await assertion;
  });

  it('throws when telegram file response does not include a file path', async () => {
    await expect(downloadTelegramFile(
      {
        token: 'test-token',
        getFile: vi.fn().mockResolvedValue({}),
      },
      'file-1',
    )).rejects.toThrow(/downloadable file path/i);
  });

  it('accepts camelCase filePath from Telegram API', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      arrayBuffer: async () => Uint8Array.from([9, 8, 7]).buffer,
    } as any);

    const bytes = await downloadTelegramFile(
      {
        token: 'test-token',
        getFile: vi.fn().mockResolvedValue({ filePath: 'docs/file.bin' }),
      },
      'file-2',
    );

    expect(Array.from(bytes)).toEqual([9, 8, 7]);
  });

  it('throws when api token is missing (no env var fallback)', async () => {
    await expect(downloadTelegramFile(
      {
        getFile: vi.fn().mockResolvedValue({ file_path: 'photos/a.jpg' }),
      },
      'file-3',
    )).rejects.toThrow(/bot token not available/i);
  });

  it('throws when Telegram responds with non-ok status', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({ ok: false, status: 404 } as any);

    await expect(downloadTelegramFile(
      {
        token: 'test-token',
        getFile: vi.fn().mockResolvedValue({ file_path: 'photos/missing.jpg' }),
      },
      'file-5',
    )).rejects.toThrow(/\(404\)/);
  });

  it('throws when downloaded bytes are empty', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      arrayBuffer: async () => new ArrayBuffer(0),
    } as any);

    await expect(downloadTelegramFile(
      {
        token: 'test-token',
        getFile: vi.fn().mockResolvedValue({ file_path: 'photos/empty.jpg' }),
      },
      'file-6',
    )).rejects.toThrow(/empty/i);
  });

  it('throws when downloaded bytes exceed size limit', async () => {
    const oversized = new Uint8Array(10 * 1024 * 1024 + 1);
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      arrayBuffer: async () => oversized.buffer,
    } as any);

    await expect(downloadTelegramFile(
      {
        token: 'test-token',
        getFile: vi.fn().mockResolvedValue({ file_path: 'videos/big.mp4' }),
      },
      'file-7',
    )).rejects.toThrow(/10MB/i);
  });

  it('throws when content-length header exceeds size limit before reading body', async () => {
    const arrayBuffer = vi.fn();

    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      headers: { get: vi.fn().mockReturnValue(String(10 * 1024 * 1024 + 1)) },
      body: { getReader: vi.fn() },
      arrayBuffer,
    } as any);

    await expect(downloadTelegramFile(
      {
        token: 'test-token',
        getFile: vi.fn().mockResolvedValue({ file_path: 'videos/content-length-big.mp4' }),
      },
      'file-7a',
    )).rejects.toThrow(/10MB/i);

    expect(arrayBuffer).not.toHaveBeenCalled();
  });

  it('reads streamed chunks, skipping empty values and coercing ArrayBuffer chunks', async () => {
    const reader = {
      read: vi.fn()
        .mockResolvedValueOnce({ done: false, value: new Uint8Array(0) })
        .mockResolvedValueOnce({ done: false, value: Uint8Array.from([4, 5]).buffer })
        .mockResolvedValueOnce({ done: true, value: undefined }),
      releaseLock: vi.fn(),
      cancel: vi.fn().mockResolvedValue(undefined),
    };

    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      headers: { get: vi.fn().mockReturnValue('2') },
      body: { getReader: vi.fn().mockReturnValue(reader) },
      arrayBuffer: vi.fn(),
    } as any);

    const bytes = await downloadTelegramFile(
      {
        token: 'test-token',
        getFile: vi.fn().mockResolvedValue({ file_path: 'videos/stream-small.mp4' }),
      },
      'file-7b',
    );

    expect(Array.from(bytes)).toEqual([4, 5]);
    expect(reader.releaseLock).toHaveBeenCalledTimes(1);
  });

  it('enforces size limit during streaming download when response body is available', async () => {
    const arrayBuffer = vi.fn().mockResolvedValue(Uint8Array.from([1]).buffer);
    const sixMbChunk = new Uint8Array(6 * 1024 * 1024);

    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      headers: { get: vi.fn().mockReturnValue(null) },
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(sixMbChunk);
          controller.enqueue(sixMbChunk);
          controller.close();
        },
      }),
      arrayBuffer,
    } as any);

    await expect(downloadTelegramFile(
      {
        token: 'test-token',
        getFile: vi.fn().mockResolvedValue({ file_path: 'videos/stream.mp4' }),
      },
      'file-stream',
    )).rejects.toThrow(/10MB/i);

    expect(arrayBuffer).not.toHaveBeenCalled();
  });

  it('rethrows non-abort fetch errors', async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new Error('network down'));

    await expect(downloadTelegramFile(
      {
        token: 'test-token',
        getFile: vi.fn().mockResolvedValue({ file_path: 'photos/a.jpg' }),
      },
      'file-8',
    )).rejects.toThrow(/network down/i);
  });

  it('persists fallback file with sanitized extension', async () => {
    const filePath = await persistFallbackFile(Uint8Array.from([4, 5, 6]), 'M-P4');

    expect(filePath.endsWith('.mp4')).toBe(true);
    const bytes = await fs.readFile(filePath);
    expect(Array.from(bytes)).toEqual([4, 5, 6]);

    await fs.unlink(filePath);
  });

  it('uses .bin extension when provided extension is empty', async () => {
    const filePath = await persistFallbackFile(Uint8Array.from([7]), '');

    expect(filePath.endsWith('.bin')).toBe(true);
    await fs.unlink(filePath);
  });

  it('uses .bin extension when sanitized extension becomes empty', async () => {
    const filePath = await persistFallbackFile(Uint8Array.from([8]), '@@@');

    expect(filePath.endsWith('.bin')).toBe(true);
    await fs.unlink(filePath);
  });

  it('isolates fallback files in separate temp directories', async () => {
    const firstPath = await persistFallbackFile(Uint8Array.from([1]), 'txt');
    const secondPath = await persistFallbackFile(Uint8Array.from([2]), 'txt');

    expect(path.dirname(firstPath)).not.toBe(path.dirname(secondPath));

    await fs.unlink(firstPath);
    await fs.unlink(secondPath);
    await fs.rmdir(path.dirname(firstPath));
    await fs.rmdir(path.dirname(secondPath));
  });

  it('throws when extractVideoFrame receives invalid video bytes', async () => {
    vi.mocked(childProcess.execFile).mockImplementation((_cmd, _args, _opts, cb) => {
      const callback = typeof _opts === 'function' ? _opts : cb;
      (callback as Function)(new Error('ffmpeg: Invalid data found'), '', '');
      return {} as childProcess.ChildProcess;
    });

    await expect(extractVideoFrame(Uint8Array.from([1, 2, 3]))).rejects.toThrow();
  });

  it('extractVideoFrame returns frame bytes when ffmpeg succeeds', async () => {
    const fakeFrameBytes = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]); // JPEG magic bytes

    vi.mocked(childProcess.execFile).mockImplementation((_cmd, _args, _opts, cb) => {
      const callback = typeof _opts === 'function' ? _opts : cb;
      // Simulate successful ffmpeg — callback with no error
      (callback as Function)(null, '', '');
      return {} as childProcess.ChildProcess;
    });

    // We need the output file to exist; mock fs.readFile to return frame bytes
    // and mock fs.writeFile/mkdtemp/chmod/rm so real filesystem isn't touched.
    const realMkdtemp = fs.mkdtemp;
    const realChmod = fs.chmod;
    const realWriteFile = fs.writeFile;
    const realReadFile = fs.readFile;
    const realRm = fs.rm;

    let capturedOutputPath: string | undefined;

    vi.spyOn(fs, 'mkdtemp').mockResolvedValue('/tmp/teleclaude-media-test' as any);
    vi.spyOn(fs, 'chmod').mockResolvedValue(undefined);
    vi.spyOn(fs, 'writeFile').mockResolvedValue(undefined);
    vi.spyOn(fs, 'readFile').mockImplementation(async (filePath) => {
      capturedOutputPath = filePath as string;
      return Buffer.from(fakeFrameBytes) as any;
    });
    vi.spyOn(fs, 'rm').mockResolvedValue(undefined);

    const result = await extractVideoFrame(Uint8Array.from([1, 2, 3]));

    expect(Array.from(result)).toEqual(Array.from(fakeFrameBytes));

    vi.restoreAllMocks();
  });

  it('extractVideoFrame throws when ffmpeg produces an empty output frame', async () => {
    vi.mocked(childProcess.execFile).mockImplementation((_cmd, _args, _opts, cb) => {
      const callback = typeof _opts === 'function' ? _opts : cb;
      (callback as Function)(null, '', '');
      return {} as childProcess.ChildProcess;
    });

    vi.spyOn(fs, 'mkdtemp').mockResolvedValue('/tmp/teleclaude-media-test' as any);
    vi.spyOn(fs, 'chmod').mockResolvedValue(undefined);
    vi.spyOn(fs, 'writeFile').mockResolvedValue(undefined);
    vi.spyOn(fs, 'readFile').mockResolvedValue(Buffer.alloc(0) as any);
    vi.spyOn(fs, 'rm').mockResolvedValue(undefined);

    await expect(extractVideoFrame(Uint8Array.from([1, 2, 3]))).rejects.toThrow('Extracted frame is empty');

    vi.restoreAllMocks();
  });

  it('throws "Downloaded media is empty" when all streamed chunks have zero length', async () => {
    // Cover line 100: streaming path where total remains 0 after reading all chunks
    const reader = {
      read: vi.fn()
        .mockResolvedValueOnce({ done: false, value: new Uint8Array(0) })
        .mockResolvedValueOnce({ done: false, value: new Uint8Array(0) })
        .mockResolvedValueOnce({ done: true, value: undefined }),
      releaseLock: vi.fn(),
      cancel: vi.fn().mockResolvedValue(undefined),
    };

    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      headers: { get: vi.fn().mockReturnValue(null) },
      body: { getReader: vi.fn().mockReturnValue(reader) },
      arrayBuffer: vi.fn(),
    } as any);

    await expect(downloadTelegramFile(
      {
        token: 'test-token',
        getFile: vi.fn().mockResolvedValue({ file_path: 'videos/empty-chunks.mp4' }),
      },
      'file-empty-stream',
    )).rejects.toThrow(/empty/i);
  });

  it('getContentLength returns null for non-finite content-length header values', async () => {
    // Cover the !Number.isFinite branch: header is present but not a valid integer
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      headers: { get: vi.fn().mockReturnValue('not-a-number') },
      body: null, // force arrayBuffer path
      arrayBuffer: async () => Uint8Array.from([1, 2, 3]).buffer,
    } as any);

    const bytes = await downloadTelegramFile(
      {
        token: 'test-token',
        getFile: vi.fn().mockResolvedValue({ file_path: 'photos/a.jpg' }),
      },
      'file-content-length-nan',
    );

    // Should succeed — invalid content-length is treated as null (no early check)
    expect(Array.from(bytes)).toEqual([1, 2, 3]);
  });

  it('getContentLength returns null for negative content-length header values', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      headers: { get: vi.fn().mockReturnValue('-1') },
      body: null,
      arrayBuffer: async () => Uint8Array.from([9, 8]).buffer,
    } as any);

    const bytes = await downloadTelegramFile(
      {
        token: 'test-token',
        getFile: vi.fn().mockResolvedValue({ file_path: 'photos/b.jpg' }),
      },
      'file-content-length-negative',
    );

    expect(Array.from(bytes)).toEqual([9, 8]);
  });

  it('persistFallbackFile handles timer.unref call without throwing', async () => {
    // This test ensures the timer.unref?.() call at line 168 is exercised
    vi.useFakeTimers();

    const filePath = await persistFallbackFile(Uint8Array.from([1, 2]), 'dat');

    expect(filePath.endsWith('.dat')).toBe(true);

    vi.useRealTimers();
    const bytes = await fs.readFile(filePath);
    expect(Array.from(bytes)).toEqual([1, 2]);
    await fs.unlink(filePath);
    await fs.rmdir(path.dirname(filePath));
  });

  it('persistFallbackFile cleanup callback fires and removes the temp directory', async () => {
    // Cover the timer callback function (line 166) and the .catch arrow function
    vi.useFakeTimers();

    vi.spyOn(fs, 'mkdtemp').mockResolvedValue('/tmp/teleclaude-media-cleanup-test' as any);
    vi.spyOn(fs, 'chmod').mockResolvedValue(undefined);
    vi.spyOn(fs, 'writeFile').mockResolvedValue(undefined);
    const rmMock = vi.spyOn(fs, 'rm').mockResolvedValue(undefined);

    await persistFallbackFile(Uint8Array.from([9, 9]), 'tmp');

    // Advance time past FALLBACK_RETENTION_MS (10 minutes)
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000 + 1);

    expect(rmMock).toHaveBeenCalledWith(
      '/tmp/teleclaude-media-cleanup-test',
      { recursive: true, force: true },
    );

    vi.restoreAllMocks();
    vi.useRealTimers();
  });
});
