import type { Logger } from '../../logger.js';

// ---------------------------------------------------------------------------
// Error classification
// ---------------------------------------------------------------------------

export enum ErrorCategory {
  PRE_CONNECT = 'pre_connect',        // DNS fail, connection refused — safe to retry sends
  RECOVERABLE = 'recoverable',         // Connection reset / timeout — may have been processed
  CLIENT_REJECTION = 'client_rejection', // 4xx — permanent, don't retry
  SERVER_ERROR = 'server_error',       // 5xx — may have been processed
  RATE_LIMITED = 'rate_limited',       // 429 — retry after delay
  UNKNOWN = 'unknown',
}

// Errors that happened before the request left the machine — safe to retry any operation
const PRE_CONNECT_CODES = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH']);

// Errors where the server may have already processed the request
const RECOVERABLE_CODES = new Set([
  'ECONNRESET', 'EPIPE', 'ETIMEDOUT', 'ESOCKETTIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET',
]);

// Telegram error messages that signal permanent / ignorable failures
const IGNORED_TELEGRAM_MESSAGES = new Set([
  'message is not modified',
  'message to edit not found',
  'message not found',
]);

const PERMANENT_TELEGRAM_MESSAGES = new Set([
  'file is too big',
  'wrong file id',
  'wrong type of the web page content',
  'chat not found',
]);

interface TelegramLikeError extends Error {
  error_code?: number;
  parameters?: { retry_after?: number };
}

function toTelegramError(error: unknown): TelegramLikeError {
  return error as TelegramLikeError;
}

function getNodeCode(error: unknown): string | undefined {
  return (error as { code?: unknown })?.code as string | undefined;
}

export function classifyError(error: unknown): ErrorCategory {
  if (error == null) return ErrorCategory.UNKNOWN;
  const tgError = toTelegramError(error);
  const code = tgError.error_code;

  if (typeof code === 'number') {
    if (code === 429) return ErrorCategory.RATE_LIMITED;
    if (code >= 500) return ErrorCategory.SERVER_ERROR;
    if (code >= 400) return ErrorCategory.CLIENT_REJECTION;
  }

  const nodeCode = getNodeCode(error);
  if (nodeCode) {
    if (PRE_CONNECT_CODES.has(nodeCode)) return ErrorCategory.PRE_CONNECT;
    if (RECOVERABLE_CODES.has(nodeCode)) return ErrorCategory.RECOVERABLE;
  }

  return ErrorCategory.UNKNOWN;
}

export function isIgnorableTelegramError(error: unknown): boolean {
  const message = (error as Error)?.message?.toLowerCase() ?? '';
  for (const ignored of IGNORED_TELEGRAM_MESSAGES) {
    if (message.includes(ignored)) return true;
  }
  return false;
}

export function isPermanentTelegramError(error: unknown): boolean {
  const message = (error as Error)?.message?.toLowerCase() ?? '';
  for (const perm of PERMANENT_TELEGRAM_MESSAGES) {
    if (message.includes(perm)) return true;
  }
  return false;
}

/** Returns true for 4xx Telegram HTTP status codes — permanent client-side rejection. */
export function isTelegramClientError(statusCode: number): boolean {
  return statusCode >= 400 && statusCode < 500;
}

/** Returns true for 5xx Telegram HTTP status codes — server-side error that may retry. */
export function isTelegramServerError(statusCode: number): boolean {
  return statusCode >= 500 && statusCode < 600;
}

export type OperationType = 'send' | 'edit' | 'query' | 'action';

/**
 * Returns true when it is safe to retry an operation after this error.
 *
 * Sends are only safe to retry if the error was pre-connect (message never
 * left the machine).  Edit / query / action operations are idempotent and can
 * always be retried on recoverable or server errors.
 */
export function isSafeToRetry(error: unknown, operationType: OperationType): boolean {
  if (isIgnorableTelegramError(error) || isPermanentTelegramError(error)) return false;

  const category = classifyError(error);

  switch (category) {
    case ErrorCategory.PRE_CONNECT:
      return true; // safe for all operation types
    case ErrorCategory.RATE_LIMITED:
      return true; // always retry with delay
    case ErrorCategory.SERVER_ERROR:
    case ErrorCategory.RECOVERABLE:
      // Only safe for idempotent operations
      return operationType !== 'send';
    case ErrorCategory.CLIENT_REJECTION:
    case ErrorCategory.UNKNOWN:
      return false;
  }
}

// ---------------------------------------------------------------------------
// Retry options & delay calculation
// ---------------------------------------------------------------------------

export interface RetryOptions {
  maxRetries: number;
  baseDelayMs: number;
  maxDelayMs: number;
}

const DEFAULT_OPTIONS: RetryOptions = {
  maxRetries: 3,
  baseDelayMs: 1000,
  maxDelayMs: 10_000,
};

function getRetryDelay(error: unknown, attempt: number, options: RetryOptions): number {
  const tgError = toTelegramError(error);
  const category = classifyError(error);

  if (category === ErrorCategory.RATE_LIMITED) {
    const retryAfter = tgError.parameters?.retry_after;
    if (typeof retryAfter === 'number' && retryAfter > 0) {
      return Math.min(retryAfter * 1000, 120_000);
    }
  }

  const backoff = Math.min(options.baseDelayMs * 2 ** attempt, options.maxDelayMs);
  const jitterFactor = 0.75 + Math.random() * 0.5;
  return Math.max(1, Math.round(backoff * jitterFactor));
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ---------------------------------------------------------------------------
// Circuit Breaker
// ---------------------------------------------------------------------------

export class CircuitBreaker {
  private failures = 0;
  private lastFailureTime = 0;
  private state: 'closed' | 'open' | 'half-open' = 'closed';

  constructor(
    private readonly threshold: number = 5,
    private readonly resetTimeMs: number = 60_000,
  ) {}

  recordSuccess(): void {
    this.failures = 0;
    this.state = 'closed';
  }

  recordFailure(): void {
    this.failures++;
    this.lastFailureTime = Date.now();
    if (this.failures >= this.threshold) {
      this.state = 'open';
    }
  }

  canAttempt(): boolean {
    if (this.state === 'closed') return true;
    if (this.state === 'open') {
      if (Date.now() - this.lastFailureTime >= this.resetTimeMs) {
        this.state = 'half-open';
        return true;
      }
      return false;
    }
    return true; // half-open: allow one probe attempt
  }

  isOpen(): boolean {
    return this.state === 'open' && Date.now() - this.lastFailureTime < this.resetTimeMs;
  }

  async execute<T>(fn: () => Promise<T>): Promise<T> {
    if (!this.canAttempt()) {
      throw new Error('Circuit breaker is open');
    }
    try {
      const result = await fn();
      this.recordSuccess();
      return result;
    } catch (err) {
      this.recordFailure();
      throw err;
    }
  }
}

export const circuitBreaker = new CircuitBreaker();

// ---------------------------------------------------------------------------
// withRetry — main retry wrapper
// ---------------------------------------------------------------------------

export async function withRetry<T>(
  operation: () => Promise<T>,
  options: Partial<RetryOptions> & { operationType?: OperationType } = {},
  logger?: Pick<Logger, 'warn'>,
  cb: CircuitBreaker = circuitBreaker,
): Promise<T> {
  const { operationType = 'send', ...retryOpts } = options;
  const resolved: RetryOptions = { ...DEFAULT_OPTIONS, ...retryOpts };
  let lastError: unknown;

  for (let attempt = 0; attempt <= resolved.maxRetries; attempt++) {
    if (!cb.canAttempt()) {
      throw lastError ?? new Error('Circuit breaker is open');
    }

    try {
      const result = await operation();
      cb.recordSuccess();
      return result;
    } catch (error) {
      lastError = error;

      // Ignorable errors are silently swallowed — return undefined cast as T
      if (isIgnorableTelegramError(error)) {
        cb.recordSuccess();
        return undefined as unknown as T;
      }

      // 401 on action operations (e.g. sendChatAction) → trip circuit breaker immediately.
      // This prevents retry storms when the bot token is invalid or revoked.
      const tgCode = toTelegramError(error).error_code;
      if (operationType === 'action' && tgCode === 401) {
        cb.recordFailure();
        throw error;
      }

      if (attempt >= resolved.maxRetries) break;

      if (!isSafeToRetry(error, operationType)) {
        cb.recordFailure();
        throw error;
      }

      const delay = getRetryDelay(error, attempt, resolved);

      logger?.warn(
        {
          attempt: attempt + 1,
          maxRetries: resolved.maxRetries,
          waitMs: delay,
          errorCode: toTelegramError(error).error_code,
          errorCategory: classifyError(error),
          operationType,
          error: (error as Error).message,
        },
        'Retrying Telegram API call',
      );
      await wait(delay);
    }
  }

  cb.recordFailure();
  throw lastError;
}
