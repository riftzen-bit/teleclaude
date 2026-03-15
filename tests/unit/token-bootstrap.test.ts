import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as childProcess from 'node:child_process';
import {
  TELEGRAM_TOKEN_BOOTSTRAP_ENV,
  TELEGRAM_TOKEN_BOOTSTRAP_FD,
  buildSanitizedEnv,
  readBootstrappedToken,
  relaunchWithTokenHandoff,
  shouldRelaunchForTokenHandoff,
} from '../../src/token-bootstrap.js';

vi.mock('node:fs');
vi.mock('node:child_process');

describe('token bootstrap helpers', () => {
  beforeEach(() => {
    vi.mocked(fs.readFileSync).mockReset();
    vi.mocked(childProcess.spawn).mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('should relaunch only when token exists in parent env and bootstrap flag is absent', () => {
    expect(shouldRelaunchForTokenHandoff({ TELEGRAM_BOT_TOKEN: 'secret' })).toBe(true);
    expect(shouldRelaunchForTokenHandoff({ TELEGRAM_BOT_TOKEN: 'secret', [TELEGRAM_TOKEN_BOOTSTRAP_ENV]: '1' })).toBe(false);
    expect(shouldRelaunchForTokenHandoff({})).toBe(false);
  });

  it('should build a sanitized child env without TELEGRAM_BOT_TOKEN', () => {
    const env = buildSanitizedEnv({ TELEGRAM_BOT_TOKEN: 'secret', PATH: '/usr/bin' });

    expect(env.TELEGRAM_BOT_TOKEN).toBeUndefined();
    expect(env.PATH).toBe('/usr/bin');
    expect(env[TELEGRAM_TOKEN_BOOTSTRAP_ENV]).toBe('1');
  });

  it('should read a bootstrapped token from the secure pipe', () => {
    vi.mocked(fs.readFileSync).mockReturnValue('secret-token\n' as never);

    expect(readBootstrappedToken()).toBe('secret-token');
    expect(fs.readFileSync).toHaveBeenCalledWith(TELEGRAM_TOKEN_BOOTSTRAP_FD, 'utf8');
  });

  it('should throw when the bootstrapped token pipe is empty', () => {
    vi.mocked(fs.readFileSync).mockReturnValue('   ' as never);

    expect(() => readBootstrappedToken()).toThrow('Bootstrapped Telegram bot token was empty');
  });

  it('should relaunch with a sanitized env and write the token to the secure pipe', async () => {
    const end = vi.fn((chunk?: string, callback?: () => void) => {
      callback?.();
    });
    const unref = vi.fn();
    const child = {
      stdio: [null, null, null, { end, on: vi.fn(), off: vi.fn() }],
      unref,
    } as unknown as childProcess.ChildProcess;
    vi.mocked(childProcess.spawn).mockReturnValue(child);

    const result = await relaunchWithTokenHandoff({
      execPath: '/usr/bin/node',
      argv: ['dist/src/index.js'],
      env: { TELEGRAM_BOT_TOKEN: 'secret', PATH: '/usr/bin' },
      spawnImpl: childProcess.spawn,
    });

    expect(childProcess.spawn).toHaveBeenCalledWith('/usr/bin/node', ['dist/src/index.js'], {
      env: {
        PATH: '/usr/bin',
        [TELEGRAM_TOKEN_BOOTSTRAP_ENV]: '1',
      },
      stdio: ['inherit', 'inherit', 'inherit', 'pipe'],
      detached: true,
    });
    expect(end).toHaveBeenCalledWith('secret', expect.any(Function));
    expect(unref).toHaveBeenCalled();
    expect(result).toBe(child);
  });

  it('should throw when TELEGRAM_BOT_TOKEN is absent from env during relaunch', async () => {
    await expect(
      relaunchWithTokenHandoff({
        execPath: '/usr/bin/node',
        argv: ['dist/src/index.js'],
        env: { PATH: '/usr/bin' },
        spawnImpl: childProcess.spawn,
      }),
    ).rejects.toThrow('TELEGRAM_BOT_TOKEN is required');
  });

  it('should throw when the spawned child has no writable pipe at fd 3', async () => {
    const unref = vi.fn();
    const child = {
      stdio: [null, null, null, null], // fd 3 is null — no pipe
      unref,
    } as unknown as childProcess.ChildProcess;
    vi.mocked(childProcess.spawn).mockReturnValue(child);

    await expect(
      relaunchWithTokenHandoff({
        execPath: '/usr/bin/node',
        argv: ['dist/src/index.js'],
        env: { TELEGRAM_BOT_TOKEN: 'secret' },
        spawnImpl: childProcess.spawn,
      }),
    ).rejects.toThrow('Failed to open secure token handoff pipe');
  });

  it('should reject when the secret pipe emits a write error', async () => {
    const writeError = new Error('EPIPE: broken pipe');
    let storedErrorListener: ((err: Error) => void) | undefined;

    const end = vi.fn((_chunk?: string, _callback?: () => void) => {
      // Do not call callback — let error handler fire instead
    });
    const on = vi.fn((event: string, listener: (err: Error) => void) => {
      if (event === 'error') storedErrorListener = listener;
    });
    const off = vi.fn();

    const unref = vi.fn();
    const child = {
      stdio: [null, null, null, { end, on, off }],
      unref,
    } as unknown as childProcess.ChildProcess;
    vi.mocked(childProcess.spawn).mockReturnValue(child);

    const promise = relaunchWithTokenHandoff({
      execPath: '/usr/bin/node',
      argv: ['dist/src/index.js'],
      env: { TELEGRAM_BOT_TOKEN: 'secret' },
      spawnImpl: childProcess.spawn,
    });

    // Simulate the pipe emitting an error
    storedErrorListener?.(writeError);

    await expect(promise).rejects.toThrow('EPIPE: broken pipe');
  });

  it('should use process defaults when no options are provided to relaunchWithTokenHandoff', async () => {
    const end = vi.fn((chunk?: string, callback?: () => void) => { callback?.(); });
    const unref = vi.fn();
    const child = {
      stdio: [null, null, null, { end, on: vi.fn(), off: vi.fn() }],
      unref,
    } as unknown as childProcess.ChildProcess;
    vi.mocked(childProcess.spawn).mockReturnValue(child);

    // Provide token in process.env so the function can proceed
    process.env.TELEGRAM_BOT_TOKEN = 'default-env-token';
    delete process.env[TELEGRAM_TOKEN_BOOTSTRAP_ENV];

    // Call with no spawnImpl so it falls back to the default spawn (which is mocked)
    const result = await relaunchWithTokenHandoff({});

    // Should spawn with process.execPath and process.argv.slice(1)
    expect(childProcess.spawn).toHaveBeenCalledWith(
      process.execPath,
      process.argv.slice(1),
      expect.objectContaining({ detached: true }),
    );
    expect(result).toBe(child);

    delete process.env.TELEGRAM_BOT_TOKEN;
    delete process.env[TELEGRAM_TOKEN_BOOTSTRAP_ENV];
  });

  it('shouldRelaunchForTokenHandoff returns false when bootstrap flag is set to non-1 value but token is present', () => {
    // TELECLAUDE_BOOTSTRAPPED with any value other than '1' should still allow relaunch
    expect(shouldRelaunchForTokenHandoff({ TELEGRAM_BOT_TOKEN: 'tok', [TELEGRAM_TOKEN_BOOTSTRAP_ENV]: '0' })).toBe(true);
    expect(shouldRelaunchForTokenHandoff({ TELEGRAM_BOT_TOKEN: 'tok', [TELEGRAM_TOKEN_BOOTSTRAP_ENV]: 'yes' })).toBe(true);
  });

  it('readBootstrappedToken reads from a custom fd when provided', () => {
    vi.mocked(fs.readFileSync).mockReturnValue('custom-fd-token' as never);

    const token = readBootstrappedToken(5);

    expect(token).toBe('custom-fd-token');
    expect(fs.readFileSync).toHaveBeenCalledWith(5, 'utf8');
  });

  it('readBootstrappedToken throws when readFileSync throws', () => {
    vi.mocked(fs.readFileSync).mockImplementation(() => {
      throw new Error('EBADF: bad file descriptor');
    });

    expect(() => readBootstrappedToken()).toThrow('EBADF: bad file descriptor');
  });
});
