# TeleClaude Enhancement Pack Implementation Plan

> **For agentic workers:** REQUIRED: Use superpowers:subagent-driven-development (if subagents available) or superpowers:executing-plans to implement this plan. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add 6 production-ready features: session labels, Telegram API retry, prompt timeout, message queue, crash auto-recovery, and permission request UI.

**Architecture:** Incremental enhancement of existing 3-layer architecture. Two new files (`message-queue.ts`, `retry.ts`), modifications to existing modules. Each feature is self-contained with its own tests.

**Tech Stack:** TypeScript, Vitest, grammY, pino, Node.js EventEmitter

**Test commands:** `pnpm test` (run all), `pnpm lint` (type check)

---

## Chunk 1: Feature E — Session Labels

### Task 1: Add label to Session

**Files:**
- Modify: `src/core/session.ts:14-23` (SessionOptions)
- Modify: `src/core/session.ts:127-136` (getInfo)
- Test: `tests/unit/core/session.test.ts`

- [ ] **Step 1: Write failing tests for label support**

Add to `tests/unit/core/session.test.ts` at the end of the describe block:

```typescript
it('should include label in session info when provided', () => {
  const session = new Session({ id: 1, cwd: '/home/user/project', model: 'sonnet', label: 'backend' });
  const info = session.getInfo();
  expect(info.label).toBe('backend');
});

it('should return undefined label when not provided', () => {
  const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet' });
  const info = session.getInfo();
  expect(info.label).toBeUndefined();
});
```

- [ ] **Step 2: Run tests — expect FAIL**

Run: `pnpm test -- tests/unit/core/session.test.ts`
Expected: FAIL — `label` not in SessionOptions or getInfo

- [ ] **Step 3: Add label to Session**

In `src/core/session.ts`, add `label` to SessionOptions (after line 22):
```typescript
export interface SessionOptions {
  id: number;
  cwd: string;
  model: string;
  permissionMode?: string;
  extraArgs?: string[];
  sessionId?: string; // for resume
  /** Built from user profile fields (sanitized on input). Single-owner trust model. */
  systemPrompt?: string;
  label?: string;
}
```

Add field to the class (after line 30):
```typescript
readonly label?: string;
```

Set in constructor (after line 48):
```typescript
this.label = options.label;
```

Include in getInfo (line 127-136):
```typescript
getInfo(): SessionInfo {
  return {
    id: this.id,
    sessionId: this.sessionUUID,
    cwd: this.cwd,
    state: this._state,
    model: this.model,
    createdAt: this.createdAt,
    label: this.label,
  };
}
```

- [ ] **Step 4: Run tests — expect PASS**

Run: `pnpm test -- tests/unit/core/session.test.ts`
Expected: All PASS

### Task 2: Pass label from SessionManager

**Files:**
- Modify: `src/core/session-manager.ts:32-44` (createSession)
- Test: `tests/unit/core/session-manager.test.ts`

- [ ] **Step 5: Write failing tests for label in createSession**

Add to `tests/unit/core/session-manager.test.ts` at the end of the top describe block:

```typescript
it('should auto-extract label from path basename', () => {
  const session = manager.createSession('/home/user/projects/backend');
  const info = session.getInfo();
  expect(info.label).toBe('backend');
});

it('should use custom label when provided', () => {
  const session = manager.createSession('/home/user/projects/backend', undefined, 'api-server');
  const info = session.getInfo();
  expect(info.label).toBe('api-server');
});
```

- [ ] **Step 6: Run tests — expect FAIL**

Run: `pnpm test -- tests/unit/core/session-manager.test.ts`
Expected: FAIL — createSession doesn't accept/pass label

- [ ] **Step 7: Update SessionManager.createSession to pass label**

In `src/core/session-manager.ts`, modify `createSession` signature and body:

```typescript
createSession(cwd: string, model?: string, label?: string): Session {
  if (this.sessions.size >= this.options.maxSessions) {
    throw new Error(`Maximum sessions (${this.options.maxSessions}) reached. Kill a session first.`);
  }

  const id = this.nextId++;
  const session = new Session({
    id,
    cwd,
    model: model ?? this.options.getModel(),
    permissionMode: this.options.permissionMode,
    extraArgs: [...(this.options.extraArgs ?? []), ...this.options.getEffortArgs()],
    label: label ?? path.basename(cwd) || undefined,
  });
```

Add import at top of file:
```typescript
import * as path from 'node:path';
```

Note: `path` import replaces `os` only if `os` is still needed — keep both since `os.homedir()` is used in `createChatSession`.

- [ ] **Step 8: Update MockSession in test to store label**

In `tests/unit/core/session-manager.test.ts`, update MockSession constructor to store label:

```typescript
constructor(opts: any) {
  super();
  this.id = opts.id;
  this.cwd = opts.cwd;
  this.model = opts.model;
  this.permissionMode = opts.permissionMode ?? 'default';
  this.extraArgs = opts.extraArgs ?? [];
  this.label = opts.label;
}
```

And add `label` to the class fields and `getInfo()`:
```typescript
label?: string;
// ...
getInfo() {
  return { id: this.id, sessionId: this.sessionUUID, cwd: this.cwd, state: this.state, model: this.model, createdAt: this.createdAt, label: this.label };
}
```

- [ ] **Step 9: Run tests — expect PASS**

Run: `pnpm test -- tests/unit/core/session-manager.test.ts`
Expected: All PASS

### Task 3: Update Gateway for labels in /new and /sessions

**Files:**
- Modify: `src/gateway/gateway.ts:89-118` (/new and /sessions commands)
- Test: `tests/unit/gateway/gateway.test.ts`

- [ ] **Step 10: Write failing tests for label in /new and /sessions**

Add to `tests/unit/gateway/gateway.test.ts`:

```typescript
it('should pass custom label to createSession from /new', async () => {
  const result = await gateway.handleMessage(123, '/new /tmp my-label');
  expect(mockSessionManager.createSession).toHaveBeenCalledWith('/tmp', undefined, 'my-label');
});

it('should pass undefined label when not provided in /new', async () => {
  const result = await gateway.handleMessage(123, '/new /tmp');
  expect(mockSessionManager.createSession).toHaveBeenCalledWith('/tmp', undefined, undefined);
});

it('should display label in /sessions output', async () => {
  mockSessionManager.listSessions.mockReturnValueOnce([
    { id: 1, cwd: '/tmp/a', state: 'idle', model: 'sonnet', label: 'backend' },
    { id: 2, cwd: '/tmp/b', state: 'busy', model: 'opus', label: 'frontend' },
  ]);
  const result = await gateway.handleMessage(123, '/sessions');
  expect(result.content).toContain('[backend]');
  expect(result.content).toContain('[frontend]');
});
```

- [ ] **Step 11: Run tests — expect FAIL**

Run: `pnpm test -- tests/unit/gateway/gateway.test.ts`
Expected: FAIL

- [ ] **Step 12: Update Gateway /new to pass label**

In `src/gateway/gateway.ts`, modify the `case 'new':` block:

```typescript
case 'new': {
  if (!args[0]) return { type: 'error', sessionId: 0, content: 'Usage: /new <directory_path> [label]' };
  const raw = args[0];
  const cwd = nodePath.resolve(raw.startsWith('~') ? os.homedir() + raw.slice(1) : raw);
  const label = args[1] || undefined;
  try {
    const stat = fs.statSync(cwd);
    if (!stat.isDirectory()) {
      return { type: 'error', sessionId: 0, content: 'Path is not a directory.' };
    }
  } catch {
    return { type: 'error', sessionId: 0, content: 'Directory does not exist.' };
  }
  try {
    const session = this.sessionManager.createSession(cwd, undefined, label);
    const info = session.getInfo();
    return { type: 'text', sessionId: session.id, content: `Session #${session.id} [${info.label ?? nodePath.basename(cwd)}] created at \`${cwd}\`` };
  } catch (err: unknown) {
    return { type: 'error', sessionId: 0, content: err instanceof Error ? err.message : String(err) };
  }
}
```

- [ ] **Step 13: Update Gateway /sessions to show labels**

In `src/gateway/gateway.ts`, modify the `case 'sessions':` block:

```typescript
case 'sessions': {
  const sessions = this.sessionManager.listSessions();
  if (sessions.length === 0) return { type: 'text', sessionId: 0, content: 'No active sessions. Use /new <path> to create one.' };
  const active = this.sessionManager.getActiveSession();
  const list = sessions.map((s) => {
    const marker = s.id === active?.id ? ' <- active' : '';
    const stateIcon = s.state === 'busy' ? '[busy]' : s.state === 'idle' ? '[idle]' : '[warn]';
    const label = s.label ?? nodePath.basename(s.cwd);
    return `#${s.id} [${label}] ${stateIcon} (${s.model})${marker}`;
  }).join('\n');
  return { type: 'text', sessionId: 0, content: `Sessions:\n${list}` };
}
```

- [ ] **Step 14: Run tests — expect PASS**

Run: `pnpm test -- tests/unit/gateway/gateway.test.ts`
Expected: All PASS

- [ ] **Step 15: Run full test suite + lint**

Run: `pnpm test && pnpm lint`
Expected: All PASS, no type errors

- [ ] **Step 16: Commit Feature E**

```bash
git add src/core/session.ts src/core/session-manager.ts src/gateway/gateway.ts \
  tests/unit/core/session.test.ts tests/unit/core/session-manager.test.ts \
  tests/unit/gateway/gateway.test.ts
git commit -m "feat: add session labels with auto-extraction from path"
```

---

## Chunk 2: Feature D — Telegram API Resilience

### Task 4: Create retry utility

**Files:**
- Create: `src/channels/telegram/retry.ts`
- Create: `tests/unit/channels/telegram/retry.test.ts`

- [ ] **Step 17: Write failing tests for withRetry**

Create `tests/unit/channels/telegram/retry.test.ts`:

```typescript
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { withRetry } from '../../../../src/channels/telegram/retry.js';

describe('withRetry', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('should return result on first success', async () => {
    const fn = vi.fn().mockResolvedValue('ok');
    const result = await withRetry(fn);
    expect(result).toBe('ok');
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('should retry on 429 and succeed', async () => {
    const error429 = Object.assign(new Error('Too Many Requests'), {
      error_code: 429,
      parameters: { retry_after: 1 },
    });
    const fn = vi.fn()
      .mockRejectedValueOnce(error429)
      .mockResolvedValueOnce('ok');

    const promise = withRetry(fn);
    await vi.advanceTimersByTimeAsync(1100);
    const result = await promise;

    expect(result).toBe('ok');
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('should retry on 5xx errors', async () => {
    const error500 = Object.assign(new Error('Internal Server Error'), { error_code: 500 });
    const fn = vi.fn()
      .mockRejectedValueOnce(error500)
      .mockResolvedValueOnce('ok');

    const promise = withRetry(fn);
    await vi.advanceTimersByTimeAsync(1500);
    const result = await promise;

    expect(result).toBe('ok');
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('should NOT retry on 4xx errors (except 429)', async () => {
    const error400 = Object.assign(new Error('Bad Request'), { error_code: 400 });
    const fn = vi.fn().mockRejectedValue(error400);

    await expect(withRetry(fn)).rejects.toThrow('Bad Request');
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('should throw after max retries exceeded', async () => {
    const error500 = Object.assign(new Error('Server Error'), { error_code: 500 });
    const fn = vi.fn().mockRejectedValue(error500);

    const promise = withRetry(fn, { maxRetries: 2 });
    // Advance through all retry delays
    await vi.advanceTimersByTimeAsync(10000);

    await expect(promise).rejects.toThrow('Server Error');
    expect(fn).toHaveBeenCalledTimes(3); // 1 initial + 2 retries
  });

  it('should use exponential backoff delays', async () => {
    const error500 = Object.assign(new Error('fail'), { error_code: 500 });
    const fn = vi.fn().mockRejectedValue(error500);

    const promise = withRetry(fn, { maxRetries: 3, baseDelayMs: 1000, maxDelayMs: 10000 });

    // Track when each call happens
    expect(fn).toHaveBeenCalledTimes(1); // initial call

    // After ~1s (first retry)
    await vi.advanceTimersByTimeAsync(1500);
    expect(fn).toHaveBeenCalledTimes(2);

    // After ~2s more (second retry)
    await vi.advanceTimersByTimeAsync(2500);
    expect(fn).toHaveBeenCalledTimes(3);

    // After ~4s more (third retry)
    await vi.advanceTimersByTimeAsync(5000);
    expect(fn).toHaveBeenCalledTimes(4);

    await expect(promise).rejects.toThrow('fail');
  });

  it('should respect retry_after from 429 response', async () => {
    const error429 = Object.assign(new Error('rate limited'), {
      error_code: 429,
      parameters: { retry_after: 5 },
    });
    const fn = vi.fn()
      .mockRejectedValueOnce(error429)
      .mockResolvedValueOnce('ok');

    const promise = withRetry(fn);

    // Should not retry before retry_after
    await vi.advanceTimersByTimeAsync(4000);
    expect(fn).toHaveBeenCalledTimes(1);

    // Should retry after retry_after
    await vi.advanceTimersByTimeAsync(1500);
    const result = await promise;
    expect(result).toBe('ok');
  });

  it('should call logger.warn on each retry', async () => {
    const logger = { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() };
    const error500 = Object.assign(new Error('fail'), { error_code: 500 });
    const fn = vi.fn()
      .mockRejectedValueOnce(error500)
      .mockResolvedValueOnce('ok');

    const promise = withRetry(fn, undefined, logger as any);
    await vi.advanceTimersByTimeAsync(2000);
    await promise;

    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ attempt: 1 }),
      expect.stringContaining('Retrying'),
    );
  });

  it('should not retry errors without error_code (non-Telegram errors)', async () => {
    const genericError = new Error('network failure');
    const fn = vi.fn().mockRejectedValue(genericError);

    await expect(withRetry(fn)).rejects.toThrow('network failure');
    expect(fn).toHaveBeenCalledTimes(1);
  });
});
```

- [ ] **Step 18: Run tests — expect FAIL**

Run: `pnpm test -- tests/unit/channels/telegram/retry.test.ts`
Expected: FAIL — module doesn't exist

- [ ] **Step 19: Implement withRetry**

Create `src/channels/telegram/retry.ts`:

```typescript
// src/channels/telegram/retry.ts
import type { Logger } from '../../logger.js';

export interface RetryOptions {
  maxRetries: number;
  baseDelayMs: number;
  maxDelayMs: number;
}

const DEFAULT_OPTIONS: RetryOptions = {
  maxRetries: 3,
  baseDelayMs: 1000,
  maxDelayMs: 10000,
};

interface TelegramError extends Error {
  error_code?: number;
  parameters?: { retry_after?: number };
}

function isRetryable(err: unknown): { retryable: boolean; retryAfterMs?: number } {
  const tgErr = err as TelegramError;
  const code = tgErr?.error_code;
  if (code === undefined) return { retryable: false };
  if (code === 429) {
    const retryAfter = tgErr.parameters?.retry_after;
    return { retryable: true, retryAfterMs: retryAfter ? retryAfter * 1000 : undefined };
  }
  if (code >= 500) return { retryable: true };
  return { retryable: false };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function jitter(ms: number): number {
  // ±25% jitter
  const factor = 0.75 + Math.random() * 0.5;
  return Math.round(ms * factor);
}

export async function withRetry<T>(
  fn: () => Promise<T>,
  options?: Partial<RetryOptions>,
  logger?: Logger,
): Promise<T> {
  const opts = { ...DEFAULT_OPTIONS, ...options };
  let lastError: unknown;

  for (let attempt = 0; attempt <= opts.maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;

      if (attempt >= opts.maxRetries) break;

      const { retryable, retryAfterMs } = isRetryable(err);
      if (!retryable) throw err;

      const backoffMs = Math.min(opts.baseDelayMs * 2 ** attempt, opts.maxDelayMs);
      const waitMs = retryAfterMs ?? jitter(backoffMs);

      logger?.warn(
        { attempt: attempt + 1, maxRetries: opts.maxRetries, waitMs, error: (err as Error).message },
        'Retrying Telegram API call',
      );

      await delay(waitMs);
    }
  }

  throw lastError;
}
```

- [ ] **Step 20: Run tests — expect PASS**

Run: `pnpm test -- tests/unit/channels/telegram/retry.test.ts`
Expected: All PASS

### Task 5: Wrap handlers API calls with retry

**Files:**
- Modify: `src/channels/telegram/handlers.ts`
- Test: `tests/unit/channels/telegram/handlers.test.ts`

- [ ] **Step 21: Update handlers.ts to import and use withRetry**

In `src/channels/telegram/handlers.ts`, add import:
```typescript
import { withRetry } from './retry.js';
```

Replace the 3 bare `bot.api.*` calls (NOT `sendChatAction`) with `withRetry` wrappers:

1. In `flushAccumulatedText` (lines 59, 66):
```typescript
const sent = await withRetry(() => bot.api.sendMessage(activeChatId!, text), undefined, logger);
```
```typescript
await withRetry(() => bot.api.editMessageText(activeChatId!, streamingMsgId!, text), undefined, logger);
```

2. In `tool-use` event handler (line 165):
```typescript
withRetry(() => bot.api.sendMessage(chatId, formatted), undefined, logger).catch((err) => {
  logger.error({ error: err }, 'Failed to send tool use message');
});
```

3. In `result` event handler (line 181):
```typescript
withRetry(() => bot.api.sendMessage(chatId, formatted), undefined, logger).catch((err) => {
  logger.error({ error: err }, 'Failed to send result message');
});
```

4. In `crashed` event handler (line 193):
```typescript
withRetry(() => bot.api.sendMessage(chatId, `Session #${sessionId} crashed`), undefined, logger).catch((err) => {
  logger.error({ error: err }, 'Failed to send crash notification');
});
```

Do NOT wrap `sendChatAction` — it's best-effort with `.catch(() => {})`.

- [ ] **Step 22: Run full test suite + lint**

Run: `pnpm test && pnpm lint`
Expected: All PASS. Existing handler tests should still pass since withRetry passes through on success.

- [ ] **Step 23: Commit Feature D**

```bash
git add src/channels/telegram/retry.ts tests/unit/channels/telegram/retry.test.ts \
  src/channels/telegram/handlers.ts
git commit -m "feat: add Telegram API retry with exponential backoff"
```

---

## Chunk 3: Feature F — Prompt Timeout

### Task 6: Add promptTimeout to config

**Files:**
- Modify: `src/config.ts:7-12` (ClaudeSchema)
- Test: `tests/unit/config.test.ts`

- [ ] **Step 24: Write failing test for promptTimeout config**

Add to `tests/unit/config.test.ts`:

```typescript
it('should default promptTimeout to 300', () => {
  process.env.TELEGRAM_BOT_TOKEN = 'test-token';
  const config = loadConfig();
  expect(config.claude.promptTimeout).toBe(300);
});
```

- [ ] **Step 25: Run test — expect FAIL**

Run: `pnpm test -- tests/unit/config.test.ts`
Expected: FAIL — promptTimeout doesn't exist

- [ ] **Step 26: Add promptTimeout to ClaudeSchema**

In `src/config.ts`, add to ClaudeSchema:
```typescript
const ClaudeSchema = z.object({
  defaultModel: z.string().default('sonnet'),
  permissionMode: z.enum(['default', 'acceptEdits', 'plan']).default('default'),
  maxSessions: z.number().int().min(1).max(20).default(5),
  extraArgs: z.array(z.string()).default([]),
  promptTimeout: z.number().int().min(30).max(3600).default(300),
});
```

- [ ] **Step 27: Run tests — expect PASS**

Run: `pnpm test -- tests/unit/config.test.ts`
Expected: All PASS

### Task 7: Add timeout logic to Session

**Files:**
- Modify: `src/core/session.ts`
- Test: `tests/unit/core/session.test.ts`

- [ ] **Step 28: Write failing tests for prompt timeout**

Add to `tests/unit/core/session.test.ts`:

```typescript
describe('prompt timeout', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('should emit prompt-timeout after configured delay', () => {
    const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet', promptTimeoutMs: 5000 });
    const timeouts: number[] = [];
    session.on('prompt-timeout', () => timeouts.push(1));
    session.start();
    session.sendPrompt('hello');

    vi.advanceTimersByTime(5000);

    expect(timeouts).toHaveLength(1);
  });

  it('should reset timeout on assistant-text event', () => {
    const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet', promptTimeoutMs: 5000 });
    const timeouts: number[] = [];
    session.on('prompt-timeout', () => timeouts.push(1));
    session.start();
    session.sendPrompt('hello');

    // Advance 3s, then receive text — should reset
    vi.advanceTimersByTime(3000);
    mockProc.stdout.emit('data', Buffer.from(
      '{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"Hi"}]},"session_id":"x"}\n'
    ));

    // Advance another 3s — should NOT fire (was reset)
    vi.advanceTimersByTime(3000);
    expect(timeouts).toHaveLength(0);
  });

  it('should clear timeout on result event', () => {
    const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet', promptTimeoutMs: 5000 });
    const timeouts: number[] = [];
    session.on('prompt-timeout', () => timeouts.push(1));
    session.start();
    session.sendPrompt('hello');

    mockProc.stdout.emit('data', Buffer.from(
      '{"type":"result","subtype":"success","is_error":false,"duration_ms":100,"result":"done","session_id":"x","total_cost_usd":0.01}\n'
    ));

    vi.advanceTimersByTime(10000);
    expect(timeouts).toHaveLength(0);
  });

  it('should clear timeout on kill()', () => {
    const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet', promptTimeoutMs: 5000 });
    const timeouts: number[] = [];
    session.on('prompt-timeout', () => timeouts.push(1));
    session.start();
    session.sendPrompt('hello');

    session.kill();
    vi.advanceTimersByTime(10000);
    expect(timeouts).toHaveLength(0);
  });

  it('should clear timeout on stop()', () => {
    const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet', promptTimeoutMs: 5000 });
    const timeouts: number[] = [];
    session.on('prompt-timeout', () => timeouts.push(1));
    session.start();
    session.sendPrompt('hello');

    session.stop();
    vi.advanceTimersByTime(10000);
    expect(timeouts).toHaveLength(0);
  });

  it('should clear timeout on exit event', () => {
    const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet', promptTimeoutMs: 5000 });
    const timeouts: number[] = [];
    session.on('prompt-timeout', () => timeouts.push(1));
    session.start();
    session.sendPrompt('hello');

    mockProc.emit('exit', 0, null);
    vi.advanceTimersByTime(10000);
    expect(timeouts).toHaveLength(0);
  });

  it('should not start timeout when promptTimeoutMs is 0', () => {
    const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet', promptTimeoutMs: 0 });
    const timeouts: number[] = [];
    session.on('prompt-timeout', () => timeouts.push(1));
    session.start();
    session.sendPrompt('hello');

    vi.advanceTimersByTime(999999);
    expect(timeouts).toHaveLength(0);
  });
});
```

- [ ] **Step 29: Run tests — expect FAIL**

Run: `pnpm test -- tests/unit/core/session.test.ts`
Expected: FAIL — promptTimeoutMs not in SessionOptions

- [ ] **Step 30: Implement timeout in Session**

In `src/core/session.ts`:

Add to SessionOptions:
```typescript
promptTimeoutMs?: number;
```

Add fields to the class:
```typescript
private promptTimeoutMs: number;
private promptTimer: ReturnType<typeof setTimeout> | null = null;
```

Set in constructor:
```typescript
this.promptTimeoutMs = options.promptTimeoutMs ?? 0;
```

Add helper methods:
```typescript
private startPromptTimer(): void {
  this.clearPromptTimer();
  if (this.promptTimeoutMs <= 0) return;
  this.promptTimer = setTimeout(() => {
    this.emit('prompt-timeout');
  }, this.promptTimeoutMs);
}

private resetPromptTimer(): void {
  if (this.promptTimer === null) return;
  this.startPromptTimer();
}

private clearPromptTimer(): void {
  if (this.promptTimer !== null) {
    clearTimeout(this.promptTimer);
    this.promptTimer = null;
  }
}
```

Call `startPromptTimer()` in `sendPrompt()` after setting state:
```typescript
this._state = SessionState.Busy;
this.startPromptTimer();
```

Call `clearPromptTimer()` in `stop()`, `kill()`, and the exit handler:
```typescript
stop(): void {
  this.clearPromptTimer();
  this.process?.kill('SIGINT');
}

kill(): void {
  this.clearPromptTimer();
  this._killed = true;
  this.process?.kill('SIGKILL');
  this._state = SessionState.Idle;
}
```

In the exit handler (inside `start()`):
```typescript
this.process.on('exit', (code, _signal) => {
  this.clearPromptTimer();
  // ... rest unchanged
});
```

In `setupParserListeners`, reset timer on assistant events and clear on result:
```typescript
private setupParserListeners(): void {
  this.parser.on('event', (event) => {
    if (isAssistantEvent(event)) {
      this.resetPromptTimer();
      const text = this.parser.extractText(event);
      if (text) this.emit('assistant-text', text);

      const tools = this.parser.extractToolUse(event);
      for (const tool of tools) {
        this.emit('tool-use', tool);
      }
    } else if (isResultEvent(event)) {
      this.clearPromptTimer();
      this._state = SessionState.Idle;
      this.emit('result', event);
    }

    this.emit('raw-event', event);
  });

  this.parser.on('error', (err) => {
    this.emit('parse-error', err);
  });
}
```

- [ ] **Step 31: Run tests — expect PASS**

Run: `pnpm test -- tests/unit/core/session.test.ts`
Expected: All PASS

### Task 8: Forward timeout + handler notification

**Files:**
- Modify: `src/core/session-manager.ts:50` (forwarded events)
- Modify: `src/channels/telegram/handlers.ts`
- Modify: `src/index.ts` (pass promptTimeout config)
- Test: `tests/unit/channels/telegram/handlers.test.ts`

- [ ] **Step 32: Add prompt-timeout to forwarded events**

In `src/core/session-manager.ts`, update both event forwarding lists (lines 50 and 92):

```typescript
for (const event of ['assistant-text', 'tool-use', 'result', 'crashed', 'exit', 'raw-event', 'prompt-timeout'] as const) {
```

- [ ] **Step 33: Add promptTimeoutMs to SessionManagerOptions and pass to sessions**

In `src/core/session-manager.ts`, add to `SessionManagerOptions`:
```typescript
export interface SessionManagerOptions {
  maxSessions: number;
  getModel: () => string;
  getEffortArgs: () => string[];
  permissionMode?: string;
  extraArgs?: string[];
  chatSystemPrompt?: string;
  promptTimeoutMs?: number;
}
```

In `createSession`, pass it to Session:
```typescript
const session = new Session({
  id,
  cwd,
  model: model ?? this.options.getModel(),
  permissionMode: this.options.permissionMode,
  extraArgs: [...(this.options.extraArgs ?? []), ...this.options.getEffortArgs()],
  label: label ?? path.basename(cwd) || undefined,
  promptTimeoutMs: this.options.promptTimeoutMs,
});
```

In `createChatSession`, also pass it (chat sessions can also timeout):
```typescript
promptTimeoutMs: this.options.promptTimeoutMs,
```

- [ ] **Step 34: Write failing test for timeout handler notification**

Add to `tests/unit/channels/telegram/handlers.test.ts`:

```typescript
describe('prompt-timeout event forwarding', () => {
  it('sends timeout notification to user', async () => {
    gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
    await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

    sessionManager.emit('prompt-timeout', { sessionId: 1, data: undefined });

    expect(bot.api.sendMessage).toHaveBeenCalledWith(100, expect.stringContaining('hasn\'t responded'));
  });

  it('does not send when no activeChatId is set', () => {
    sessionManager.emit('prompt-timeout', { sessionId: 1, data: undefined });
    // Only sendChatAction might have been called, not sendMessage
    const msgCalls = bot.api.sendMessage.mock.calls.filter(
      (c: unknown[]) => typeof c[1] === 'string' && c[1].includes('responded')
    );
    expect(msgCalls).toHaveLength(0);
  });
});
```

- [ ] **Step 35: Run tests — expect FAIL**

Run: `pnpm test -- tests/unit/channels/telegram/handlers.test.ts`
Expected: FAIL — no prompt-timeout listener

- [ ] **Step 36: Add prompt-timeout listener to handlers**

In `src/channels/telegram/handlers.ts`, add after the crashed handler:

```typescript
sessionManager.on('prompt-timeout', ({ sessionId }: { sessionId: number; data: unknown }) => {
  if (!activeChatId) return;
  const chatId = activeChatId;
  withRetry(
    () => bot.api.sendMessage(chatId, `⏰ Session #${sessionId} hasn't responded for a while.\nUse /stop to cancel or keep waiting.`),
    undefined,
    logger,
  ).catch((err) => {
    logger.error({ error: err }, 'Failed to send timeout notification');
  });
});
```

- [ ] **Step 37: Pass promptTimeout from config to SessionManager in index.ts**

Read `src/index.ts` first, then add `promptTimeoutMs: config.claude.promptTimeout * 1000` to the SessionManager constructor options.

- [ ] **Step 38: Run full test suite + lint**

Run: `pnpm test && pnpm lint`
Expected: All PASS

- [ ] **Step 39: Commit Feature F**

```bash
git add src/core/session.ts src/core/session-manager.ts src/channels/telegram/handlers.ts \
  src/config.ts src/index.ts \
  tests/unit/core/session.test.ts tests/unit/channels/telegram/handlers.test.ts \
  tests/unit/config.test.ts
git commit -m "feat: add configurable prompt timeout with user notification"
```

---

## Chunk 4: Feature C — Message Queue

### Task 9: Create MessageQueue class

**Files:**
- Create: `src/core/message-queue.ts`
- Create: `tests/unit/core/message-queue.test.ts`

- [ ] **Step 40: Write failing tests for MessageQueue**

Create `tests/unit/core/message-queue.test.ts`:

```typescript
import { describe, it, expect } from 'vitest';
import { MessageQueue } from '../../../src/core/message-queue.js';

describe('MessageQueue', () => {
  it('should enqueue and drain messages', () => {
    const queue = new MessageQueue();
    queue.enqueue(1, { type: 'assistant-text', content: 'hello', timestamp: new Date() });
    queue.enqueue(1, { type: 'tool-use', content: 'Edit file.ts', timestamp: new Date() });

    const messages = queue.drain(1);
    expect(messages).toHaveLength(2);
    expect(messages[0].content).toBe('hello');
    expect(messages[1].content).toBe('Edit file.ts');
  });

  it('should clear queue after drain', () => {
    const queue = new MessageQueue();
    queue.enqueue(1, { type: 'assistant-text', content: 'hello', timestamp: new Date() });
    queue.drain(1);

    expect(queue.count(1)).toBe(0);
    expect(queue.drain(1)).toHaveLength(0);
  });

  it('should keep separate queues per session', () => {
    const queue = new MessageQueue();
    queue.enqueue(1, { type: 'assistant-text', content: 'session1', timestamp: new Date() });
    queue.enqueue(2, { type: 'assistant-text', content: 'session2', timestamp: new Date() });

    expect(queue.count(1)).toBe(1);
    expect(queue.count(2)).toBe(1);
    expect(queue.drain(1)[0].content).toBe('session1');
    expect(queue.drain(2)[0].content).toBe('session2');
  });

  it('should drop oldest messages when exceeding max', () => {
    const queue = new MessageQueue(3); // max 3 per session
    queue.enqueue(1, { type: 'assistant-text', content: 'msg1', timestamp: new Date() });
    queue.enqueue(1, { type: 'assistant-text', content: 'msg2', timestamp: new Date() });
    queue.enqueue(1, { type: 'assistant-text', content: 'msg3', timestamp: new Date() });
    queue.enqueue(1, { type: 'assistant-text', content: 'msg4', timestamp: new Date() });

    const messages = queue.drain(1);
    expect(messages).toHaveLength(3);
    expect(messages[0].content).toBe('msg2'); // msg1 dropped
    expect(messages[2].content).toBe('msg4');
  });

  it('should return 0 count for unknown session', () => {
    const queue = new MessageQueue();
    expect(queue.count(99)).toBe(0);
  });

  it('should return empty array when draining unknown session', () => {
    const queue = new MessageQueue();
    expect(queue.drain(99)).toEqual([]);
  });

  it('should clear specific session queue', () => {
    const queue = new MessageQueue();
    queue.enqueue(1, { type: 'assistant-text', content: 'hello', timestamp: new Date() });
    queue.enqueue(2, { type: 'assistant-text', content: 'world', timestamp: new Date() });

    queue.clear(1);
    expect(queue.count(1)).toBe(0);
    expect(queue.count(2)).toBe(1);
  });
});
```

- [ ] **Step 41: Run tests — expect FAIL**

Run: `pnpm test -- tests/unit/core/message-queue.test.ts`
Expected: FAIL — module doesn't exist

- [ ] **Step 42: Implement MessageQueue**

Create `src/core/message-queue.ts`:

```typescript
// src/core/message-queue.ts

export interface QueuedMessage {
  type: 'assistant-text' | 'tool-use' | 'result';
  content: string;
  timestamp: Date;
}

export class MessageQueue {
  private queues = new Map<number, QueuedMessage[]>();
  private maxPerSession: number;

  constructor(maxPerSession = 50) {
    this.maxPerSession = maxPerSession;
  }

  enqueue(sessionId: number, message: QueuedMessage): void {
    let queue = this.queues.get(sessionId);
    if (!queue) {
      queue = [];
      this.queues.set(sessionId, queue);
    }
    queue.push(message);
    // Drop oldest when over limit
    while (queue.length > this.maxPerSession) {
      queue.shift();
    }
  }

  drain(sessionId: number): QueuedMessage[] {
    const queue = this.queues.get(sessionId);
    if (!queue) return [];
    this.queues.delete(sessionId);
    return queue;
  }

  count(sessionId: number): number {
    return this.queues.get(sessionId)?.length ?? 0;
  }

  clear(sessionId: number): void {
    this.queues.delete(sessionId);
  }
}
```

- [ ] **Step 43: Run tests — expect PASS**

Run: `pnpm test -- tests/unit/core/message-queue.test.ts`
Expected: All PASS

### Task 10: Integrate queue into handlers

**Files:**
- Modify: `src/channels/telegram/handlers.ts`
- Test: `tests/unit/channels/telegram/handlers.test.ts`

- [ ] **Step 44: Write failing tests for queue integration**

Add to `tests/unit/channels/telegram/handlers.test.ts`:

```typescript
describe('message queue for background sessions', () => {
  it('should not send assistant-text from non-active, non-chat session', async () => {
    gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
    await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

    // Session 5 is neither active (1) nor chat (null)
    sessionManager.emit('assistant-text', { sessionId: 5, data: 'background text' });
    await vi.advanceTimersByTimeAsync(600);

    // sendMessage should not be called with background text
    const bgCalls = bot.api.sendMessage.mock.calls.filter(
      (c: unknown[]) => c[1] === 'background text'
    );
    expect(bgCalls).toHaveLength(0);
  });

  it('should deliver queued messages on switch', async () => {
    // Establish chat id
    gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
    await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

    // Emit background session event (session 5 not active)
    sessionManager.emit('assistant-text', { sessionId: 5, data: 'queued msg' });

    // Now switch to session 5
    gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 5, content: 'Switched to session #5' });
    sessionManager.getActiveSession.mockReturnValue({ id: 5 });
    await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 }, message: { text: '/switch 5' } }));

    // Should have delivered queued messages
    const queueCalls = bot.api.sendMessage.mock.calls.filter(
      (c: unknown[]) => typeof c[1] === 'string' && c[1].includes('queued')
    );
    expect(queueCalls.length).toBeGreaterThan(0);
  });
});
```

- [ ] **Step 45: Run tests — expect FAIL**

Run: `pnpm test -- tests/unit/channels/telegram/handlers.test.ts`
Expected: FAIL — background sessions still send messages

- [ ] **Step 46: Integrate MessageQueue into handlers**

In `src/channels/telegram/handlers.ts`:

Add import:
```typescript
import { MessageQueue } from '../../core/message-queue.js';
```

Create queue instance at the top of `setupHandlers`:
```typescript
const messageQueue = new MessageQueue();
```

Modify the `assistant-text` listener — enqueue if not relevant:
```typescript
sessionManager.on('assistant-text', ({ sessionId, data }: { sessionId: number; data: unknown }) => {
  if (!activeChatId) return;

  if (!isRelevantSession(sessionId)) {
    // Queue for background sessions
    if (typeof data === 'string') {
      messageQueue.enqueue(sessionId, { type: 'assistant-text', content: data, timestamp: new Date() });
    }
    return;
  }

  logger.debug({ sessionId }, 'Assistant text event');
  if (typeof data === 'string') {
    accumulatedText += data;
  }
  scheduleFlush();
});
```

Modify the `tool-use` listener similarly:
```typescript
sessionManager.on('tool-use', ({ sessionId, data }: { sessionId: number; data: unknown }) => {
  if (!activeChatId) return;

  if (!isRelevantSession(sessionId)) {
    const formatted = formatter.formatToolUse(data as ToolUseContent);
    messageQueue.enqueue(sessionId, { type: 'tool-use', content: formatted, timestamp: new Date() });
    return;
  }

  if (isChatSession(sessionId)) return;
  logger.debug({ sessionId }, 'Tool use event');
  const chatId = activeChatId;
  const formatted = formatter.formatToolUse(data as ToolUseContent);
  withRetry(() => bot.api.sendMessage(chatId, formatted), undefined, logger).catch((err) => {
    logger.error({ error: err }, 'Failed to send tool use message');
  });
});
```

Modify `result` listener similarly (for non-relevant sessions):
```typescript
sessionManager.on('result', ({ sessionId, data }: { sessionId: number; data: unknown }) => {
  if (!activeChatId) return;

  if (!isRelevantSession(sessionId)) {
    const formatted = formatter.formatResult(data as ResultEvent);
    messageQueue.enqueue(sessionId, { type: 'result', content: formatted, timestamp: new Date() });
    return;
  }

  resetStreamingState();
  if (isChatSession(sessionId)) return;
  // ... rest unchanged
});
```

Add queue drain after switch command response in the `message:text` handler:
```typescript
if (response.content) {
  const chunks = formatter.chunkMessage(response.content);
  for (const chunk of chunks) {
    await ctx.reply(chunk, { parse_mode: 'MarkdownV2' }).catch(() => {
      return ctx.reply(chunk);
    });
  }

  // Drain queued messages after /switch
  if (response.content.startsWith('Switched to session')) {
    const active = sessionManager.getActiveSession();
    if (active) {
      const queued = messageQueue.drain(active.id);
      if (queued.length > 0) {
        const header = `📬 ${queued.length} queued message${queued.length > 1 ? 's' : ''}:`;
        const body = queued.map((m) => m.content).join('\n');
        await withRetry(
          () => bot.api.sendMessage(ctx.chat.id, `${header}\n─────────────────────────\n${body}`),
          undefined,
          logger,
        ).catch((err) => {
          logger.error({ error: err }, 'Failed to send queued messages');
        });
      }
    }
  }
}
```

- [ ] **Step 47: Run full test suite + lint**

Run: `pnpm test && pnpm lint`
Expected: All PASS

- [ ] **Step 48: Commit Feature C**

```bash
git add src/core/message-queue.ts tests/unit/core/message-queue.test.ts \
  src/channels/telegram/handlers.ts tests/unit/channels/telegram/handlers.test.ts
git commit -m "feat: add message queue for background session output"
```

---

## Chunk 5: Feature B — Auto-Recovery After Crash

### Task 11: Add resume flag to Session

**Files:**
- Modify: `src/core/session.ts`
- Test: `tests/unit/core/session.test.ts`

- [ ] **Step 49: Write failing test for resume flag**

Add to `tests/unit/core/session.test.ts`:

```typescript
it('should pass --resume flag when resume option is true', () => {
  const session = new Session({
    id: 1,
    cwd: '/tmp',
    model: 'sonnet',
    sessionId: 'existing-uuid',
    resume: true,
  });
  session.start();

  const args = vi.mocked(child_process.spawn).mock.calls[0][1] as string[];
  expect(args).toContain('--resume');
  expect(args).toContain('--session-id');
  expect(args).toContain('existing-uuid');
});

it('should not pass --resume flag when resume is false', () => {
  const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet' });
  session.start();

  const args = vi.mocked(child_process.spawn).mock.calls[0][1] as string[];
  expect(args).not.toContain('--resume');
});
```

- [ ] **Step 50: Run tests — expect FAIL**

Run: `pnpm test -- tests/unit/core/session.test.ts`
Expected: FAIL — resume not in SessionOptions

- [ ] **Step 51: Implement resume flag in Session**

In `src/core/session.ts`:

Add to SessionOptions:
```typescript
resume?: boolean;
```

Add field:
```typescript
private resume: boolean;
```

Set in constructor:
```typescript
this.resume = options.resume ?? false;
```

In `start()`, add `--resume` flag conditionally (after `--permission-mode` line):
```typescript
...(this.resume ? ['--resume'] : []),
```

- [ ] **Step 52: Run tests — expect PASS**

Run: `pnpm test -- tests/unit/core/session.test.ts`
Expected: All PASS

### Task 12: Add auto-recovery to SessionManager

**Files:**
- Modify: `src/core/session-manager.ts`
- Test: `tests/unit/core/session-manager.test.ts`

- [ ] **Step 53: Write failing tests for auto-recovery**

Add to `tests/unit/core/session-manager.test.ts`:

```typescript
describe('Auto-Recovery', () => {
  it('should emit recovery-started when code session crashes', () => {
    const events: any[] = [];
    manager.on('recovery-started', (data) => events.push(data));

    const session = manager.createSession('/tmp/a');
    (session as any).emit('crashed', 1);

    expect(events).toHaveLength(1);
    expect(events[0].sessionId).toBe(1);
  });

  it('should replace crashed session with new resumed one', () => {
    const session = manager.createSession('/tmp/a');
    const originalUUID = (session as any).sessionUUID;

    (session as any).emit('crashed', 1);

    // Session should still exist in map with same id
    const recovered = manager.getSession(1);
    expect(recovered).not.toBeNull();
    expect(recovered).not.toBe(session); // different instance
  });

  it('should emit recovery-failed after max attempts', () => {
    const events: any[] = [];
    manager.on('recovery-failed', (data) => events.push(data));

    const session = manager.createSession('/tmp/a');

    // Crash 3 times rapidly
    for (let i = 0; i < 3; i++) {
      const current = manager.getSession(1)!;
      (current as any).emit('crashed', 1);
    }

    // 4th crash should fail recovery
    const current = manager.getSession(1);
    if (current) {
      (current as any).emit('crashed', 1);
    }

    expect(events.length).toBeGreaterThan(0);
  });

  it('should preserve session id after recovery', () => {
    const session = manager.createSession('/tmp/a');
    expect(session.id).toBe(1);

    (session as any).emit('crashed', 1);

    const recovered = manager.getSession(1);
    expect(recovered).not.toBeNull();
    expect(recovered!.id).toBe(1);
  });

  it('should not auto-recover chat sessions', () => {
    const events: any[] = [];
    manager.on('recovery-started', (data) => events.push(data));

    const chat = manager.createChatSession();
    (chat as any).emit('crashed', 1);

    expect(events).toHaveLength(0);
  });
});
```

- [ ] **Step 54: Run tests — expect FAIL**

Run: `pnpm test -- tests/unit/core/session-manager.test.ts`
Expected: FAIL — no recovery events emitted

- [ ] **Step 55: Implement auto-recovery in SessionManager**

In `src/core/session-manager.ts`:

Add recovery state tracking:
```typescript
private recoveryAttempts = new Map<number, number[]>();

private static readonly RECOVERY_LIMIT = 3;
private static readonly RECOVERY_WINDOW_MS = 60_000;
```

Add recovery method:
```typescript
private attemptRecovery(id: number, session: Session): void {
  // Rate-limit recovery
  const now = Date.now();
  let attempts = this.recoveryAttempts.get(id) ?? [];
  attempts = attempts.filter((t) => now - t < SessionManager.RECOVERY_WINDOW_MS);
  this.recoveryAttempts.set(id, attempts);

  if (attempts.length >= SessionManager.RECOVERY_LIMIT) {
    this.emit('recovery-failed', { sessionId: id, data: undefined });
    return;
  }

  attempts.push(now);
  this.emit('recovery-started', { sessionId: id, data: undefined });

  // Create new session with resume flag
  const newSession = new Session({
    id,
    cwd: session.cwd,
    model: session.model,
    permissionMode: this.options.permissionMode,
    extraArgs: [...(this.options.extraArgs ?? []), ...this.options.getEffortArgs()],
    label: session.label,
    promptTimeoutMs: this.options.promptTimeoutMs,
    sessionId: session.sessionUUID, // reuse original UUID
    resume: true,
  });

  // Replace in map
  session.removeAllListeners();
  this.sessions.set(id, newSession);

  // Re-wire event forwarding
  for (const event of ['assistant-text', 'tool-use', 'result', 'crashed', 'exit', 'raw-event', 'prompt-timeout'] as const) {
    newSession.on(event, (data: unknown) => {
      this.emit(event, { sessionId: id, data });
    });
  }

  newSession.start();
  this.emit('recovery-complete', { sessionId: id, data: undefined });
}
```

Modify `createSession` to hook up recovery on crash (replace the existing event forwarding):
```typescript
// Forward session events with session id
for (const event of ['assistant-text', 'tool-use', 'result', 'exit', 'raw-event', 'prompt-timeout'] as const) {
  session.on(event, (data: unknown) => {
    this.emit(event, { sessionId: id, data });
  });
}

// Auto-recovery on crash (code sessions only)
session.on('crashed', (data: unknown) => {
  this.emit('crashed', { sessionId: id, data });
  this.attemptRecovery(id, session);
});
```

- [ ] **Step 56: Run tests — expect PASS**

Run: `pnpm test -- tests/unit/core/session-manager.test.ts`
Expected: All PASS

### Task 13: Add recovery notifications to handlers

**Files:**
- Modify: `src/channels/telegram/handlers.ts`
- Test: `tests/unit/channels/telegram/handlers.test.ts`

- [ ] **Step 57: Write failing tests for recovery notifications**

Add to `tests/unit/channels/telegram/handlers.test.ts`:

```typescript
describe('recovery event forwarding', () => {
  it('sends recovery-started notification', async () => {
    gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
    await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

    sessionManager.emit('recovery-started', { sessionId: 2, data: undefined });

    const calls = bot.api.sendMessage.mock.calls;
    const recoveryCall = calls.find((c) => typeof c[1] === 'string' && c[1].includes('recovering'));
    expect(recoveryCall).toBeDefined();
  });

  it('sends recovery-complete notification', async () => {
    gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
    await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

    sessionManager.emit('recovery-complete', { sessionId: 2, data: undefined });

    const calls = bot.api.sendMessage.mock.calls;
    const recoveredCall = calls.find((c) => typeof c[1] === 'string' && c[1].includes('recovered'));
    expect(recoveredCall).toBeDefined();
  });

  it('sends recovery-failed notification', async () => {
    gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
    await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

    sessionManager.emit('recovery-failed', { sessionId: 2, data: undefined });

    const calls = bot.api.sendMessage.mock.calls;
    const failedCall = calls.find((c) => typeof c[1] === 'string' && c[1].includes('failed'));
    expect(failedCall).toBeDefined();
  });
});
```

- [ ] **Step 58: Run tests — expect FAIL**

Run: `pnpm test -- tests/unit/channels/telegram/handlers.test.ts`
Expected: FAIL

- [ ] **Step 59: Add recovery listeners to handlers**

In `src/channels/telegram/handlers.ts`, add after the prompt-timeout listener:

```typescript
sessionManager.on('recovery-started', ({ sessionId }: { sessionId: number; data: unknown }) => {
  if (!activeChatId) return;
  const chatId = activeChatId;
  withRetry(
    () => bot.api.sendMessage(chatId, `🔄 Session #${sessionId} crashed, auto-recovering...`),
    undefined, logger,
  ).catch((err) => {
    logger.error({ error: err }, 'Failed to send recovery-started notification');
  });
});

sessionManager.on('recovery-complete', ({ sessionId }: { sessionId: number; data: unknown }) => {
  if (!activeChatId) return;
  const chatId = activeChatId;
  withRetry(
    () => bot.api.sendMessage(chatId, `✅ Session #${sessionId} recovered!`),
    undefined, logger,
  ).catch((err) => {
    logger.error({ error: err }, 'Failed to send recovery-complete notification');
  });
});

sessionManager.on('recovery-failed', ({ sessionId }: { sessionId: number; data: unknown }) => {
  if (!activeChatId) return;
  const chatId = activeChatId;
  withRetry(
    () => bot.api.sendMessage(chatId, `❌ Session #${sessionId} failed to recover. Use /kill ${sessionId} and /new to start fresh.`),
    undefined, logger,
  ).catch((err) => {
    logger.error({ error: err }, 'Failed to send recovery-failed notification');
  });
});
```

- [ ] **Step 60: Run full test suite + lint**

Run: `pnpm test && pnpm lint`
Expected: All PASS

- [ ] **Step 61: Commit Feature B**

```bash
git add src/core/session.ts src/core/session-manager.ts \
  src/channels/telegram/handlers.ts \
  tests/unit/core/session.test.ts tests/unit/core/session-manager.test.ts \
  tests/unit/channels/telegram/handlers.test.ts
git commit -m "feat: add auto-recovery for crashed code sessions with --resume"
```

---

## Chunk 6: Feature A — Permission Request UI (Spike + Implementation)

### Task 14: Spike — Discover permission event format

- [ ] **Step 62: Run Claude Code with stream-json and capture permission events**

Run this command and examine the output:
```bash
echo '{"type":"user","message":{"role":"user","content":"list files in /tmp"}}' | \
  timeout 30 claude -p --output-format stream-json --input-format stream-json --verbose \
  --permission-mode default 2>/dev/null | head -50
```

Examine the JSON events. Look for:
- System events with permission-related subtypes
- Whether the process pauses after `tool_use` waiting for stdin input

Save findings and adapt implementation accordingly.

### Task 15: Implement permission request detection

**Files:**
- Modify: `src/core/session.ts`
- Modify: `src/core/session-manager.ts`
- Modify: `src/channels/telegram/handlers.ts`
- Modify: `src/channels/telegram/formatter.ts`
- Test: existing test files

**Note:** The exact implementation depends on spike results. Below is the implementation for Option 2 (heuristic detection — process pauses after tool_use in default mode).

- [ ] **Step 63: Write failing tests for permission request emission**

Add to `tests/unit/core/session.test.ts`:

```typescript
describe('permission request detection', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('should emit permission-request after tool_use in default mode with no quick result', () => {
    const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet', permissionMode: 'default' });
    const requests: any[] = [];
    session.on('permission-request', (data) => requests.push(data));
    session.start();
    session.sendPrompt('delete /tmp/junk');

    // Simulate tool_use event
    mockProc.stdout.emit('data', Buffer.from(
      '{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"tool123","name":"Bash","input":{"command":"rm -rf /tmp/junk"}}]},"session_id":"x"}\n'
    ));

    // Wait for permission detection delay
    vi.advanceTimersByTime(2500);

    expect(requests).toHaveLength(1);
    expect(requests[0].tool.name).toBe('Bash');
    expect(requests[0].tool.id).toBe('tool123');
    expect(session.state).toBe(SessionState.WaitingApproval);
  });

  it('should NOT emit permission-request if result arrives quickly', () => {
    const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet', permissionMode: 'default' });
    const requests: any[] = [];
    session.on('permission-request', (data) => requests.push(data));
    session.start();
    session.sendPrompt('hello');

    // Simulate tool_use
    mockProc.stdout.emit('data', Buffer.from(
      '{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"tool1","name":"Read","input":{"file":"/a.ts"}}]},"session_id":"x"}\n'
    ));

    // Result arrives within 2s
    vi.advanceTimersByTime(500);
    mockProc.stdout.emit('data', Buffer.from(
      '{"type":"result","subtype":"success","is_error":false,"duration_ms":100,"result":"done","session_id":"x","total_cost_usd":0.01}\n'
    ));

    vi.advanceTimersByTime(3000);
    expect(requests).toHaveLength(0);
  });

  it('should NOT emit permission-request in acceptEdits mode', () => {
    const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet', permissionMode: 'acceptEdits' });
    const requests: any[] = [];
    session.on('permission-request', (data) => requests.push(data));
    session.start();
    session.sendPrompt('hello');

    mockProc.stdout.emit('data', Buffer.from(
      '{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"tool1","name":"Bash","input":{"command":"ls"}}]},"session_id":"x"}\n'
    ));

    vi.advanceTimersByTime(5000);
    expect(requests).toHaveLength(0);
  });
});
```

- [ ] **Step 64: Run tests — expect FAIL**

Run: `pnpm test -- tests/unit/core/session.test.ts`
Expected: FAIL

- [ ] **Step 65: Implement permission request detection in Session**

In `src/core/session.ts`:

Add field:
```typescript
private pendingToolUseTimer: ReturnType<typeof setTimeout> | null = null;
private lastToolUse: ToolUseContent | null = null;
```

Add import:
```typescript
import type { ToolUseContent } from './types.js';
```

In `setupParserListeners`, after emitting tool-use:
```typescript
const tools = this.parser.extractToolUse(event);
for (const tool of tools) {
  this.emit('tool-use', tool);

  // Heuristic permission detection: if in default mode,
  // wait 2s — if no result arrives, assume permission is being requested
  if (this.permissionMode === 'default') {
    this.lastToolUse = tool;
    this.clearPendingToolUseTimer();
    this.pendingToolUseTimer = setTimeout(() => {
      if (this._state === SessionState.Busy && this.lastToolUse) {
        this._state = SessionState.WaitingApproval;
        this.emit('permission-request', { tool: this.lastToolUse, sessionId: this.id });
        this.lastToolUse = null;
      }
    }, 2000);
  }
}
```

Clear the timer on result events:
```typescript
} else if (isResultEvent(event)) {
  this.clearPendingToolUseTimer();
  this.lastToolUse = null;
  this.clearPromptTimer();
  this._state = SessionState.Idle;
  this.emit('result', event);
}
```

Add helper:
```typescript
private clearPendingToolUseTimer(): void {
  if (this.pendingToolUseTimer !== null) {
    clearTimeout(this.pendingToolUseTimer);
    this.pendingToolUseTimer = null;
  }
}
```

Clean up in `kill()` and `stop()`:
```typescript
this.clearPendingToolUseTimer();
```

After sending permission response, restore state:
```typescript
sendPermissionResponse(response: string): void {
  if (!this.process?.stdin) {
    throw new Error('Session not started');
  }
  this.process.stdin.write(response + '\n');
  if (this._state === SessionState.WaitingApproval) {
    this._state = SessionState.Busy;
  }
}
```

- [ ] **Step 66: Run tests — expect PASS**

Run: `pnpm test -- tests/unit/core/session.test.ts`
Expected: All PASS

### Task 16: Forward permission-request + render in Telegram

**Files:**
- Modify: `src/core/session-manager.ts`
- Modify: `src/channels/telegram/handlers.ts`
- Modify: `src/channels/telegram/formatter.ts`

- [ ] **Step 67: Add permission-request to forwarded events**

Already done in step 32 — verify `permission-request` is in the forwarded event list. If not, add it.

- [ ] **Step 68: Write failing test for permission request display**

Add to `tests/unit/channels/telegram/handlers.test.ts`:

```typescript
describe('permission-request event forwarding', () => {
  it('sends permission request with inline keyboard', async () => {
    gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
    await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

    sessionManager.emit('permission-request', {
      sessionId: 1,
      data: { tool: { type: 'tool_use', id: 'tool123', name: 'Bash', input: { command: 'rm -rf /tmp' } }, sessionId: 1 },
    });

    const calls = bot.api.sendMessage.mock.calls;
    const permCall = calls.find((c) => typeof c[1] === 'string' && c[1].includes('Permission'));
    expect(permCall).toBeDefined();
    // Should include reply_markup with inline keyboard
    expect(permCall![2]).toHaveProperty('reply_markup');
  });

  it('always delivers permission requests even from background sessions', async () => {
    gateway.handleMessage.mockResolvedValueOnce({ type: 'text', sessionId: 1, content: '' });
    await bot._triggerEvent('message:text', makeCtxMock({ chat: { id: 100 } }));

    // Session 5 is not active, but permission requests bypass queue
    sessionManager.emit('permission-request', {
      sessionId: 5,
      data: { tool: { type: 'tool_use', id: 't5', name: 'Write', input: { file: '/etc/passwd' } }, sessionId: 5 },
    });

    const calls = bot.api.sendMessage.mock.calls;
    const permCall = calls.find((c) => typeof c[1] === 'string' && c[1].includes('Permission'));
    expect(permCall).toBeDefined();
  });
});
```

- [ ] **Step 69: Run tests — expect FAIL**

Run: `pnpm test -- tests/unit/channels/telegram/handlers.test.ts`
Expected: FAIL

- [ ] **Step 70: Add formatPermissionRequest to formatter**

In `src/channels/telegram/formatter.ts`, add method:

```typescript
formatPermissionRequest(tool: ToolUseContent, sessionId: number): string {
  const input = tool.input;
  let detail = '';
  switch (tool.name) {
    case 'Bash':
      detail = `Command: \`${this.truncate(input.command as string, 100)}\``;
      break;
    case 'Edit':
    case 'Write':
    case 'Read':
      detail = `File: \`${this.shortPath(input.file_path as string)}\``;
      break;
    default:
      detail = `Input: ${this.truncate(JSON.stringify(input), 100)}`;
  }
  return `🔐 *Permission Request* \\(Session \\#${sessionId}\\)\n\nTool: *${this.escapeMarkdownV2(tool.name)}*\n${detail}`;
}
```

- [ ] **Step 71: Add permission-request listener to handlers**

In `src/channels/telegram/handlers.ts`, add:

```typescript
import { buildPermissionKeyboard } from './keyboard.js';
```

Then add listener:
```typescript
sessionManager.on('permission-request', ({ sessionId, data }: { sessionId: number; data: unknown }) => {
  if (!activeChatId) return;
  const chatId = activeChatId;
  const { tool } = data as { tool: ToolUseContent; sessionId: number };

  const text = formatter.formatPermissionRequest(tool, sessionId);
  const keyboard = buildPermissionKeyboard(String(sessionId), tool.id);

  withRetry(
    () => bot.api.sendMessage(chatId, text, { parse_mode: 'MarkdownV2', reply_markup: keyboard }),
    undefined, logger,
  ).catch((err) => {
    logger.error({ error: err }, 'Failed to send permission request');
  });
});
```

- [ ] **Step 72: Run full test suite + lint**

Run: `pnpm test && pnpm lint`
Expected: All PASS

- [ ] **Step 73: Commit Feature A**

```bash
git add src/core/session.ts src/core/session-manager.ts \
  src/channels/telegram/handlers.ts src/channels/telegram/formatter.ts \
  tests/unit/core/session.test.ts tests/unit/channels/telegram/handlers.test.ts
git commit -m "feat: add permission request UI with inline keyboard approve/deny"
```

---

## Final: Verification

- [ ] **Step 74: Run full test suite with coverage**

Run: `pnpm test:coverage`
Expected: All tests pass, coverage >= 80%

- [ ] **Step 75: Run type check**

Run: `pnpm lint`
Expected: No type errors

- [ ] **Step 76: Commit any uncommitted changes from prior features**

Verify with `git status` — commit anything remaining.
