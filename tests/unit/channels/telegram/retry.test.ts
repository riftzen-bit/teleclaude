import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  withRetry,
  CircuitBreaker,
  classifyError,
  isIgnorableTelegramError,
  isPermanentTelegramError,
  isSafeToRetry,
  ErrorCategory,
} from '../../../../src/channels/telegram/retry.js';

// ---------------------------------------------------------------------------
// Error factory helpers
// ---------------------------------------------------------------------------

function tgError(code: number, message = 'Telegram error', retryAfter?: number) {
  return Object.assign(new Error(message), {
    error_code: code,
    parameters: retryAfter !== undefined ? { retry_after: retryAfter } : undefined,
  });
}

function nodeError(code: string, message = `Node error: ${code}`) {
  return Object.assign(new Error(message), { code });
}

// ---------------------------------------------------------------------------
// classifyError
// ---------------------------------------------------------------------------

describe('classifyError', () => {
  it('classifies 429 as RATE_LIMITED', () => {
    expect(classifyError(tgError(429))).toBe(ErrorCategory.RATE_LIMITED);
  });

  it('classifies 500 as SERVER_ERROR', () => {
    expect(classifyError(tgError(500))).toBe(ErrorCategory.SERVER_ERROR);
  });

  it('classifies 503 as SERVER_ERROR', () => {
    expect(classifyError(tgError(503))).toBe(ErrorCategory.SERVER_ERROR);
  });

  it('classifies 400 as CLIENT_REJECTION', () => {
    expect(classifyError(tgError(400))).toBe(ErrorCategory.CLIENT_REJECTION);
  });

  it('classifies 401 as CLIENT_REJECTION', () => {
    expect(classifyError(tgError(401))).toBe(ErrorCategory.CLIENT_REJECTION);
  });

  it('classifies 403 as CLIENT_REJECTION', () => {
    expect(classifyError(tgError(403))).toBe(ErrorCategory.CLIENT_REJECTION);
  });

  it('classifies ECONNREFUSED as PRE_CONNECT', () => {
    expect(classifyError(nodeError('ECONNREFUSED'))).toBe(ErrorCategory.PRE_CONNECT);
  });

  it('classifies ENOTFOUND as PRE_CONNECT', () => {
    expect(classifyError(nodeError('ENOTFOUND'))).toBe(ErrorCategory.PRE_CONNECT);
  });

  it('classifies EAI_AGAIN as PRE_CONNECT', () => {
    expect(classifyError(nodeError('EAI_AGAIN'))).toBe(ErrorCategory.PRE_CONNECT);
  });

  it('classifies ENETUNREACH as PRE_CONNECT', () => {
    expect(classifyError(nodeError('ENETUNREACH'))).toBe(ErrorCategory.PRE_CONNECT);
  });

  it('classifies EHOSTUNREACH as PRE_CONNECT', () => {
    expect(classifyError(nodeError('EHOSTUNREACH'))).toBe(ErrorCategory.PRE_CONNECT);
  });

  it('classifies ECONNRESET as RECOVERABLE', () => {
    expect(classifyError(nodeError('ECONNRESET'))).toBe(ErrorCategory.RECOVERABLE);
  });

  it('classifies EPIPE as RECOVERABLE', () => {
    expect(classifyError(nodeError('EPIPE'))).toBe(ErrorCategory.RECOVERABLE);
  });

  it('classifies ETIMEDOUT as RECOVERABLE', () => {
    expect(classifyError(nodeError('ETIMEDOUT'))).toBe(ErrorCategory.RECOVERABLE);
  });

  it('classifies ESOCKETTIMEDOUT as RECOVERABLE', () => {
    expect(classifyError(nodeError('ESOCKETTIMEDOUT'))).toBe(ErrorCategory.RECOVERABLE);
  });

  it('classifies unknown error as UNKNOWN', () => {
    expect(classifyError(new Error('mystery'))).toBe(ErrorCategory.UNKNOWN);
  });

  it('classifies non-error values as UNKNOWN', () => {
    expect(classifyError(null)).toBe(ErrorCategory.UNKNOWN);
    expect(classifyError(undefined)).toBe(ErrorCategory.UNKNOWN);
    expect(classifyError('string error')).toBe(ErrorCategory.UNKNOWN);
  });
});

// ---------------------------------------------------------------------------
// isIgnorableTelegramError
// ---------------------------------------------------------------------------

describe('isIgnorableTelegramError', () => {
  it('ignores "message is not modified"', () => {
    expect(isIgnorableTelegramError(new Error('Bad Request: message is not modified'))).toBe(true);
  });

  it('ignores "message to edit not found"', () => {
    expect(isIgnorableTelegramError(new Error('Bad Request: message to edit not found'))).toBe(true);
  });

  it('ignores "message not found"', () => {
    expect(isIgnorableTelegramError(new Error('message not found'))).toBe(true);
  });

  it('returns false for non-ignorable errors', () => {
    expect(isIgnorableTelegramError(new Error('Bad Request: chat not found'))).toBe(false);
  });

  it('returns false for non-error values', () => {
    expect(isIgnorableTelegramError(null)).toBe(false);
    expect(isIgnorableTelegramError(undefined)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// isPermanentTelegramError
// ---------------------------------------------------------------------------

describe('isPermanentTelegramError', () => {
  it('identifies "file is too big"', () => {
    expect(isPermanentTelegramError(new Error('Bad Request: file is too big'))).toBe(true);
  });

  it('identifies "wrong file id"', () => {
    expect(isPermanentTelegramError(new Error('Bad Request: wrong file id'))).toBe(true);
  });

  it('identifies "wrong type of the web page content"', () => {
    expect(isPermanentTelegramError(new Error('wrong type of the web page content'))).toBe(true);
  });

  it('returns false for recoverable errors', () => {
    expect(isPermanentTelegramError(new Error('Internal Server Error'))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// isSafeToRetry
// ---------------------------------------------------------------------------

describe('isSafeToRetry', () => {
  describe('send operations', () => {
    it('is safe to retry on PRE_CONNECT error', () => {
      expect(isSafeToRetry(nodeError('ECONNREFUSED'), 'send')).toBe(true);
    });

    it('is safe to retry on RATE_LIMITED', () => {
      expect(isSafeToRetry(tgError(429), 'send')).toBe(true);
    });

    it('is NOT safe to retry on RECOVERABLE error (may have been sent)', () => {
      expect(isSafeToRetry(nodeError('ECONNRESET'), 'send')).toBe(false);
    });

    it('is NOT safe to retry on SERVER_ERROR (may have been processed)', () => {
      expect(isSafeToRetry(tgError(500), 'send')).toBe(false);
    });

    it('is NOT safe to retry on CLIENT_REJECTION', () => {
      expect(isSafeToRetry(tgError(400), 'send')).toBe(false);
    });

    it('is NOT safe to retry on ignorable error', () => {
      expect(isSafeToRetry(new Error('message is not modified'), 'send')).toBe(false);
    });

    it('is NOT safe to retry on permanent error', () => {
      expect(isSafeToRetry(new Error('file is too big'), 'send')).toBe(false);
    });
  });

  describe('edit operations (idempotent)', () => {
    it('is safe to retry on RECOVERABLE error', () => {
      expect(isSafeToRetry(nodeError('ECONNRESET'), 'edit')).toBe(true);
    });

    it('is safe to retry on SERVER_ERROR', () => {
      expect(isSafeToRetry(tgError(500), 'edit')).toBe(true);
    });

    it('is NOT safe to retry on CLIENT_REJECTION', () => {
      expect(isSafeToRetry(tgError(400), 'edit')).toBe(false);
    });

    it('is NOT safe to retry on ignorable error', () => {
      expect(isSafeToRetry(new Error('message is not modified'), 'edit')).toBe(false);
    });
  });

  describe('query operations (idempotent)', () => {
    it('is safe to retry on RECOVERABLE error', () => {
      expect(isSafeToRetry(nodeError('ETIMEDOUT'), 'query')).toBe(true);
    });

    it('is safe to retry on SERVER_ERROR', () => {
      expect(isSafeToRetry(tgError(503), 'query')).toBe(true);
    });
  });

  describe('action operations (idempotent)', () => {
    it('is safe to retry on RECOVERABLE error', () => {
      expect(isSafeToRetry(nodeError('EPIPE'), 'action')).toBe(true);
    });
  });
});

// ---------------------------------------------------------------------------
// withRetry — basic behaviour
// ---------------------------------------------------------------------------

describe('withRetry', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns immediately on first success', async () => {
    const fn = vi.fn().mockResolvedValue('ok');
    await expect(withRetry(fn)).resolves.toBe('ok');
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('retries on 429 and respects retry_after', async () => {
    const err429 = tgError(429, 'Too Many Requests', 1);
    const fn = vi.fn()
      .mockRejectedValueOnce(err429)
      .mockResolvedValueOnce('ok');

    const p = withRetry(fn, { operationType: 'send' });
    await vi.advanceTimersByTimeAsync(1100);
    await expect(p).resolves.toBe('ok');
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('uses retry_after directly for 429, ignoring maxDelayMs (capped at 120s)', async () => {
    const logger = { warn: vi.fn() };
    // retry_after=3 (3s) — should use 3000ms, not be capped by maxDelayMs=1000
    const err429 = tgError(429, 'Too Many Requests', 3);
    const fn = vi.fn()
      .mockRejectedValueOnce(err429)
      .mockResolvedValueOnce('ok');

    const p = withRetry(fn, { maxRetries: 1, baseDelayMs: 100, maxDelayMs: 1000, operationType: 'send' }, logger as any);

    await Promise.resolve();

    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn.mock.calls[0]?.[0]).toMatchObject({ waitMs: 3000, errorCode: 429 });

    await vi.advanceTimersByTimeAsync(3000);
    await expect(p).resolves.toBe('ok');
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('clamps 429 retry_after to 120s absolute maximum', async () => {
    const logger = { warn: vi.fn() };
    // retry_after=200 (200s) — should be capped at 120_000ms
    const err429 = tgError(429, 'Too Many Requests', 200);
    const fn = vi.fn()
      .mockRejectedValueOnce(err429)
      .mockResolvedValueOnce('ok');

    const p = withRetry(fn, { maxRetries: 1, baseDelayMs: 100, maxDelayMs: 1000, operationType: 'send' }, logger as any);

    await Promise.resolve();

    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn.mock.calls[0]?.[0]).toMatchObject({ waitMs: 120_000, errorCode: 429 });

    await vi.advanceTimersByTimeAsync(120_000);
    await expect(p).resolves.toBe('ok');
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('retries on 5xx for edit operations and stops after max retries', async () => {
    const err500 = tgError(500, 'Internal error');
    const fn = vi.fn().mockRejectedValue(err500);

    const p = withRetry(fn, { maxRetries: 2, baseDelayMs: 100, maxDelayMs: 1000, operationType: 'edit' });
    const rejection = expect(p).rejects.toThrow('Internal error');
    await vi.advanceTimersByTimeAsync(5000);
    await rejection;
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it('does NOT retry 5xx for send operations', async () => {
    const err500 = tgError(500, 'Internal error');
    const fn = vi.fn().mockRejectedValue(err500);

    await expect(withRetry(fn, { operationType: 'send' })).rejects.toThrow('Internal error');
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('does not retry non-retryable 4xx', async () => {
    const err400 = tgError(400, 'Bad Request');
    const fn = vi.fn().mockRejectedValue(err400);
    await expect(withRetry(fn)).rejects.toThrow('Bad Request');
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('retries PRE_CONNECT error for send operations', async () => {
    const connRefused = nodeError('ECONNREFUSED');
    const fn = vi.fn()
      .mockRejectedValueOnce(connRefused)
      .mockResolvedValueOnce('ok');

    const p = withRetry(fn, { baseDelayMs: 100, maxDelayMs: 500, operationType: 'send' });
    await vi.advanceTimersByTimeAsync(500);
    await expect(p).resolves.toBe('ok');
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('retries RECOVERABLE error for edit operations', async () => {
    const connReset = nodeError('ECONNRESET');
    const fn = vi.fn()
      .mockRejectedValueOnce(connReset)
      .mockResolvedValueOnce('ok');

    const p = withRetry(fn, { baseDelayMs: 100, maxDelayMs: 500, operationType: 'edit' });
    await vi.advanceTimersByTimeAsync(500);
    await expect(p).resolves.toBe('ok');
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('does NOT retry RECOVERABLE error for send operations', async () => {
    const connReset = nodeError('ECONNRESET');
    const fn = vi.fn().mockRejectedValue(connReset);

    await expect(withRetry(fn, { operationType: 'send' })).rejects.toThrow();
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('silently swallows ignorable "message is not modified" error', async () => {
    const fn = vi.fn().mockRejectedValue(new Error('Bad Request: message is not modified'));
    const result = await withRetry(fn, { operationType: 'edit' });
    expect(result).toBeUndefined();
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('silently swallows "message not found" error', async () => {
    const fn = vi.fn().mockRejectedValue(new Error('message not found'));
    const result = await withRetry(fn, { operationType: 'edit' });
    expect(result).toBeUndefined();
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('does not retry permanent "file is too big" error', async () => {
    const fn = vi.fn().mockRejectedValue(new Error('Bad Request: file is too big'));
    await expect(withRetry(fn, { operationType: 'send' })).rejects.toThrow('file is too big');
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('logs warning on each retry with errorCategory', async () => {
    const logger = { warn: vi.fn() };
    const err500 = tgError(500, 'retry me');
    const fn = vi.fn()
      .mockRejectedValueOnce(err500)
      .mockResolvedValueOnce('ok');

    const p = withRetry(
      fn,
      { baseDelayMs: 100, maxRetries: 2, maxDelayMs: 1000, operationType: 'edit' },
      logger as any,
    );
    await vi.advanceTimersByTimeAsync(1000);
    await expect(p).resolves.toBe('ok');
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn.mock.calls[0]?.[0]).toMatchObject({
      errorCategory: ErrorCategory.SERVER_ERROR,
      operationType: 'edit',
    });
  });

  it('defaults operationType to send when not specified', async () => {
    // ECONNRESET on a default (send) call should NOT retry
    const connReset = nodeError('ECONNRESET');
    const fn = vi.fn().mockRejectedValue(connReset);
    await expect(withRetry(fn)).rejects.toThrow();
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// CircuitBreaker
// ---------------------------------------------------------------------------

describe('CircuitBreaker', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('starts closed and allows attempts', () => {
    const cb = new CircuitBreaker(3, 30_000);
    expect(cb.canAttempt()).toBe(true);
    expect(cb.isOpen()).toBe(false);
  });

  it('opens after reaching the failure threshold', () => {
    const cb = new CircuitBreaker(3, 30_000);
    cb.recordFailure();
    cb.recordFailure();
    expect(cb.isOpen()).toBe(false);
    cb.recordFailure();
    expect(cb.isOpen()).toBe(true);
    expect(cb.canAttempt()).toBe(false);
  });

  it('blocks attempts when open', () => {
    const cb = new CircuitBreaker(2, 30_000);
    cb.recordFailure();
    cb.recordFailure();
    expect(cb.canAttempt()).toBe(false);
  });

  it('transitions to half-open after reset time and allows one attempt', () => {
    const cb = new CircuitBreaker(2, 30_000);
    cb.recordFailure();
    cb.recordFailure();
    expect(cb.canAttempt()).toBe(false);

    vi.advanceTimersByTime(30_000);

    expect(cb.canAttempt()).toBe(true);
    expect(cb.isOpen()).toBe(false);
  });

  it('resets to closed and clears failure count on success', () => {
    const cb = new CircuitBreaker(2, 30_000);
    cb.recordFailure();
    cb.recordFailure();
    expect(cb.isOpen()).toBe(true);

    vi.advanceTimersByTime(30_000);
    cb.canAttempt(); // transitions to half-open
    cb.recordSuccess();

    expect(cb.isOpen()).toBe(false);
    expect(cb.canAttempt()).toBe(true);
  });

  it('re-opens if half-open attempt fails again', () => {
    const cb = new CircuitBreaker(2, 30_000);
    cb.recordFailure();
    cb.recordFailure();

    vi.advanceTimersByTime(30_000);
    cb.canAttempt(); // half-open
    cb.recordFailure(); // fail during half-open → open again

    expect(cb.isOpen()).toBe(true);
    expect(cb.canAttempt()).toBe(false);
  });

  it('uses 60s reset timeout by default', () => {
    const cb = new CircuitBreaker(1);
    cb.recordFailure();
    expect(cb.isOpen()).toBe(true);

    vi.advanceTimersByTime(59_999);
    expect(cb.isOpen()).toBe(true);

    vi.advanceTimersByTime(1);
    expect(cb.isOpen()).toBe(false);
  });

  describe('execute()', () => {
    it('runs the function and returns the result', async () => {
      const cb = new CircuitBreaker(5, 30_000);
      const result = await cb.execute(() => Promise.resolve('value'));
      expect(result).toBe('value');
      expect(cb.isOpen()).toBe(false);
    });

    it('records success on successful call', async () => {
      const cb = new CircuitBreaker(2, 30_000);
      cb.recordFailure(); // 1 failure
      await cb.execute(() => Promise.resolve('ok'));
      // success resets failures
      cb.recordFailure(); // this is 1 again, not 2 — so should not open
      expect(cb.isOpen()).toBe(false);
    });

    it('records failure and rethrows on error', async () => {
      const cb = new CircuitBreaker(2, 30_000);
      await expect(cb.execute(() => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
      expect(cb.isOpen()).toBe(false); // threshold=2, only 1 failure
    });

    it('opens circuit after threshold failures via execute()', async () => {
      const cb = new CircuitBreaker(2, 30_000);
      const fail = () => Promise.reject(new Error('fail'));
      await expect(cb.execute(fail)).rejects.toThrow('fail');
      await expect(cb.execute(fail)).rejects.toThrow('fail');
      expect(cb.isOpen()).toBe(true);
    });

    it('throws immediately without calling fn when open', async () => {
      const cb = new CircuitBreaker(1, 30_000);
      cb.recordFailure(); // open immediately
      const fn = vi.fn().mockResolvedValue('ok');
      await expect(cb.execute(fn)).rejects.toThrow('Circuit breaker is open');
      expect(fn).not.toHaveBeenCalled();
    });
  });
});

// ---------------------------------------------------------------------------
// withRetry + CircuitBreaker integration
// ---------------------------------------------------------------------------

describe('withRetry + CircuitBreaker integration', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('records success on operation success', async () => {
    const cb = new CircuitBreaker(3, 30_000);
    const fn = vi.fn().mockResolvedValue('ok');
    await withRetry(fn, {}, undefined, cb);
    expect(cb.isOpen()).toBe(false);
    expect(cb.canAttempt()).toBe(true);
  });

  it('records failure on non-retryable error', async () => {
    const cb = new CircuitBreaker(2, 30_000);
    const err400 = tgError(400, 'Bad Request');
    const fn = vi.fn().mockRejectedValue(err400);

    await expect(withRetry(fn, {}, undefined, cb)).rejects.toThrow('Bad Request');
    expect(cb.isOpen()).toBe(false); // threshold=2, only 1 failure
  });

  it('opens circuit after threshold non-retryable failures', async () => {
    const cb = new CircuitBreaker(2, 30_000);
    const err400 = tgError(400, 'Bad Request');
    const fn = vi.fn().mockRejectedValue(err400);

    await expect(withRetry(fn, {}, undefined, cb)).rejects.toThrow();
    await expect(withRetry(fn, {}, undefined, cb)).rejects.toThrow();

    expect(cb.isOpen()).toBe(true);
  });

  it('throws immediately when circuit is open without calling operation', async () => {
    const cb = new CircuitBreaker(1, 30_000);
    cb.recordFailure(); // open immediately (threshold=1)

    const fn = vi.fn().mockResolvedValue('ok');
    await expect(withRetry(fn, {}, undefined, cb)).rejects.toThrow('Circuit breaker is open');
    expect(fn).not.toHaveBeenCalled();
  });

  it('records failure after exhausting all retries on 5xx edit', async () => {
    const cb = new CircuitBreaker(5, 30_000);
    const err500 = tgError(500, 'Server Error');
    const fn = vi.fn().mockRejectedValue(err500);

    const rejection = expect(
      withRetry(fn, { maxRetries: 1, baseDelayMs: 100, maxDelayMs: 500, operationType: 'edit' }, undefined, cb),
    ).rejects.toThrow('Server Error');
    await vi.advanceTimersByTimeAsync(1000);
    await rejection;

    expect(cb.isOpen()).toBe(false); // threshold=5, only 1 failure recorded
  });

  it('ignorable errors do not trip the circuit breaker', async () => {
    const cb = new CircuitBreaker(1, 30_000);
    const fn = vi.fn().mockRejectedValue(new Error('message is not modified'));

    // Would open circuit if failure was recorded, but ignorable errors are swallowed
    await withRetry(fn, {}, undefined, cb);
    expect(cb.isOpen()).toBe(false);
    expect(cb.canAttempt()).toBe(true);
  });
});
