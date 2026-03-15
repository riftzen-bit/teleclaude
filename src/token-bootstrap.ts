import * as fs from 'node:fs';
import { spawn, type ChildProcess } from 'node:child_process';

export const TELEGRAM_TOKEN_BOOTSTRAP_ENV = 'TELECLAUDE_BOOTSTRAPPED';
export const TELEGRAM_TOKEN_BOOTSTRAP_FD = 3;

export function shouldRelaunchForTokenHandoff(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.TELEGRAM_BOT_TOKEN && env[TELEGRAM_TOKEN_BOOTSTRAP_ENV] !== '1');
}

export function buildSanitizedEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const { TELEGRAM_BOT_TOKEN: _telegramBotToken, ...rest } = env;
  return {
    ...rest,
    [TELEGRAM_TOKEN_BOOTSTRAP_ENV]: '1',
  };
}

export function readBootstrappedToken(fd: number = TELEGRAM_TOKEN_BOOTSTRAP_FD): string {
  const token = fs.readFileSync(fd, 'utf8').trim();
  fs.closeSync(fd);
  if (!token) {
    throw new Error('Bootstrapped Telegram bot token was empty');
  }
  return token;
}

export async function relaunchWithTokenHandoff(options: {
  execPath?: string;
  argv?: string[];
  env?: NodeJS.ProcessEnv;
  spawnImpl?: typeof spawn;
} = {}): Promise<ChildProcess> {
  const execPath = options.execPath ?? process.execPath;
  const argv = options.argv ?? process.argv.slice(1);
  const env = options.env ?? process.env;
  const spawnImpl = options.spawnImpl ?? spawn;

  const token = env.TELEGRAM_BOT_TOKEN;
  if (!token) {
    throw new Error('TELEGRAM_BOT_TOKEN is required for secure token handoff');
  }

  const child = spawnImpl(execPath, argv, {
    env: buildSanitizedEnv(env),
    stdio: ['inherit', 'inherit', 'inherit', 'pipe'],
    detached: true,
  });

  const secretPipe = child.stdio[TELEGRAM_TOKEN_BOOTSTRAP_FD];
  if (!secretPipe || typeof (secretPipe as NodeJS.WritableStream).end !== 'function') {
    throw new Error('Failed to open secure token handoff pipe');
  }

  await new Promise<void>((resolve, reject) => {
    const writable = secretPipe as NodeJS.WritableStream & {
      on?: (event: string, listener: (error: Error) => void) => void;
      off?: (event: string, listener: (error: Error) => void) => void;
      end: (chunk?: string, callback?: () => void) => void;
    };

    const handleError = (error: Error) => {
      writable.off?.('error', handleError);
      reject(error);
    };

    writable.on?.('error', handleError);
    writable.end(token, () => {
      writable.off?.('error', handleError);
      resolve();
    });
  });

  child.unref();
  return child;
}
