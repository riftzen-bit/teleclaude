# TeleClaude Implementation Plan

> **For agentic workers:** REQUIRED: Use superpowers:subagent-driven-development (if subagents available) or superpowers:executing-plans to implement this plan. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a Telegram bot that enables remote control of Claude Code CLI from a phone, with multi-session support, streaming responses, and permission approval/denial.

**Architecture:** Modular three-layer design (Session Manager + Gateway + Channel Adapter) within a single Node.js process. Session Manager wraps Claude Code CLI processes using stream-json I/O. Gateway routes messages and handles auth. Telegram adapter formats output and handles bot interactions.

**Tech Stack:** TypeScript, Node.js ≥20, pnpm, grammY (Telegram), Zod (validation), pino (logging), tsup (build), Vitest (test)

**Spec:** `docs/superpowers/specs/2026-03-12-teleclaude-design.md`

---

## Chunk 1: Project Setup + Core Types

### Task 1: Project Scaffolding

**Files:**
- Create: `package.json`
- Create: `tsconfig.json`
- Create: `vitest.config.ts`
- Create: `.gitignore`
- Create: `src/core/types.ts`

- [ ] **Step 1: Initialize pnpm project**

```bash
cd /home/paul/Projects/teleclaude
pnpm init
```

- [ ] **Step 2: Install dependencies**

```bash
pnpm add grammy zod pino
pnpm add -D typescript vitest tsup @types/node
```

- [ ] **Step 3: Create tsconfig.json**

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "lib": ["ES2022"],
    "outDir": "dist",
    "rootDir": ".",
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "forceConsistentCasingInFileNames": true,
    "resolveJsonModule": true,
    "declaration": true,
    "declarationMap": true,
    "sourceMap": true,
    "isolatedModules": true
  },
  "include": ["src/**/*", "bin/**/*"],
  "exclude": ["node_modules", "dist", "tests"]
}
```

- [ ] **Step 4: Create vitest.config.ts**

```typescript
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/index.ts'],
      thresholds: { lines: 80, functions: 80, branches: 80 },
    },
  },
});
```

- [ ] **Step 5: Create .gitignore**

```
node_modules/
dist/
*.tgz
.env
coverage/
```

- [ ] **Step 6: Commit scaffolding**

```bash
git add package.json pnpm-lock.yaml tsconfig.json vitest.config.ts .gitignore
git commit -m "chore: initialize project with pnpm, TypeScript, Vitest"
```

### Task 2: Core Types

**Files:**
- Create: `src/core/types.ts`
- Create: `tests/unit/core/types.test.ts`

- [ ] **Step 1: Write type validation tests**

```typescript
// tests/unit/core/types.test.ts
import { describe, it, expect } from 'vitest';
import {
  SessionState,
  type SessionInfo,
  type ClaudeStreamEvent,
  type AssistantEvent,
  type ResultEvent,
  type SystemEvent,
} from '../../../src/core/types.js';

describe('SessionState', () => {
  it('should define all valid session states', () => {
    expect(SessionState.Idle).toBe('idle');
    expect(SessionState.Busy).toBe('busy');
    expect(SessionState.WaitingApproval).toBe('waiting-approval');
    expect(SessionState.Crashed).toBe('crashed');
  });
});

describe('SessionInfo', () => {
  it('should accept valid session info', () => {
    const info: SessionInfo = {
      id: 1,
      sessionId: 'abc-123',
      cwd: '/home/user/project',
      state: SessionState.Idle,
      model: 'sonnet',
      createdAt: new Date(),
    };
    expect(info.id).toBe(1);
    expect(info.state).toBe('idle');
  });
});

describe('ClaudeStreamEvent type guards', () => {
  it('should identify assistant events', () => {
    const event: AssistantEvent = {
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'Hello' }],
      },
      session_id: 'abc',
    };
    expect(event.type).toBe('assistant');
  });

  it('should identify result events', () => {
    const event: ResultEvent = {
      type: 'result',
      subtype: 'success',
      is_error: false,
      duration_ms: 1000,
      result: 'done',
      session_id: 'abc',
      total_cost_usd: 0.01,
    };
    expect(event.type).toBe('result');
    expect(event.is_error).toBe(false);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

```bash
pnpm vitest run tests/unit/core/types.test.ts
```

Expected: FAIL (module not found)

- [ ] **Step 3: Implement core types**

```typescript
// src/core/types.ts

// --- Session State ---
export const SessionState = {
  Idle: 'idle',
  Busy: 'busy',
  WaitingApproval: 'waiting-approval',
  Crashed: 'crashed',
} as const;

export type SessionStateType = (typeof SessionState)[keyof typeof SessionState];

export interface SessionInfo {
  id: number;
  sessionId: string; // UUID for Claude Code --session-id
  cwd: string;
  state: SessionStateType;
  model: string;
  createdAt: Date;
  label?: string; // user-friendly name like "backend"
}

// --- Claude Code Stream Events ---
export interface TextContent {
  type: 'text';
  text: string;
}

export interface ToolUseContent {
  type: 'tool_use';
  id: string;
  name: string;
  input: Record<string, unknown>;
}

export type ContentBlock = TextContent | ToolUseContent;

export interface AssistantEvent {
  type: 'assistant';
  message: {
    role: 'assistant';
    content: ContentBlock[];
    model?: string;
  };
  session_id: string;
}

export interface SystemEvent {
  type: 'system';
  subtype: string;
  session_id?: string;
  [key: string]: unknown;
}

export interface ResultEvent {
  type: 'result';
  subtype: 'success' | 'error';
  is_error: boolean;
  duration_ms: number;
  result: string;
  session_id: string;
  total_cost_usd: number;
  usage?: Record<string, unknown>;
}

export interface RateLimitEvent {
  type: 'rate_limit_event';
  rate_limit_info: {
    status: string;
    resetsAt: number;
  };
}

export type ClaudeStreamEvent =
  | AssistantEvent
  | SystemEvent
  | ResultEvent
  | RateLimitEvent;

// --- Type Guards ---
export function isAssistantEvent(event: ClaudeStreamEvent): event is AssistantEvent {
  return event.type === 'assistant';
}

export function isResultEvent(event: ClaudeStreamEvent): event is ResultEvent {
  return event.type === 'result';
}

export function isSystemEvent(event: ClaudeStreamEvent): event is SystemEvent {
  return event.type === 'system';
}

export function isRateLimitEvent(event: ClaudeStreamEvent): event is RateLimitEvent {
  return event.type === 'rate_limit_event';
}

// --- Gateway Events (internal) ---
export interface GatewayMessage {
  type: 'prompt' | 'command' | 'permission-response';
  userId: number; // Telegram user ID
  sessionId?: number;
  content: string;
  data?: Record<string, unknown>;
}

export interface GatewayResponse {
  type: 'text' | 'tool-use' | 'permission-request' | 'error' | 'complete' | 'status';
  sessionId: number;
  content: string;
  data?: Record<string, unknown>;
}
```

- [ ] **Step 4: Run tests to verify they pass**

```bash
pnpm vitest run tests/unit/core/types.test.ts
```

Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/core/types.ts tests/unit/core/types.test.ts
git commit -m "feat: add core type definitions and type guards"
```

---

## Chunk 2: Stream Parser

### Task 3: Stream Parser

**Files:**
- Create: `src/core/stream-parser.ts`
- Create: `tests/unit/core/stream-parser.test.ts`
- Create: `tests/fixtures/stream-output.jsonl`

- [ ] **Step 1: Create test fixtures from real Claude Code output**

```jsonl
{"type":"system","subtype":"init","cwd":"/home/user/project","session_id":"abc-123","tools":["Bash","Edit"],"model":"claude-opus-4-6"}
{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"Hello! I'll help you fix that bug."}],"model":"claude-opus-4-6"},"session_id":"abc-123"}
{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"tool_1","name":"Edit","input":{"file_path":"/src/app.ts","old_string":"bug","new_string":"fix"}}]},"session_id":"abc-123"}
{"type":"result","subtype":"success","is_error":false,"duration_ms":4123,"result":"Done!","session_id":"abc-123","total_cost_usd":0.17}
{"type":"rate_limit_event","rate_limit_info":{"status":"allowed","resetsAt":1773367200}}
```

Save to: `tests/fixtures/stream-output.jsonl`

- [ ] **Step 2: Write stream parser tests**

```typescript
// tests/unit/core/stream-parser.test.ts
import { describe, it, expect, vi } from 'vitest';
import { StreamParser } from '../../../src/core/stream-parser.js';
import type { ClaudeStreamEvent } from '../../../src/core/types.js';

describe('StreamParser', () => {
  it('should parse a complete JSON line', () => {
    const parser = new StreamParser();
    const events: ClaudeStreamEvent[] = [];
    parser.on('event', (e) => events.push(e));

    parser.feed('{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"Hi"}]},"session_id":"abc"}\n');

    expect(events).toHaveLength(1);
    expect(events[0].type).toBe('assistant');
  });

  it('should handle partial lines across multiple feeds', () => {
    const parser = new StreamParser();
    const events: ClaudeStreamEvent[] = [];
    parser.on('event', (e) => events.push(e));

    parser.feed('{"type":"result","sub');
    parser.feed('type":"success","is_error":false,"duration_ms":100,"result":"ok","session_id":"x","total_cost_usd":0.01}\n');

    expect(events).toHaveLength(1);
    expect(events[0].type).toBe('result');
  });

  it('should emit multiple events from multi-line input', () => {
    const parser = new StreamParser();
    const events: ClaudeStreamEvent[] = [];
    parser.on('event', (e) => events.push(e));

    parser.feed('{"type":"system","subtype":"init","session_id":"x"}\n{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"Hi"}]},"session_id":"x"}\n');

    expect(events).toHaveLength(2);
    expect(events[0].type).toBe('system');
    expect(events[1].type).toBe('assistant');
  });

  it('should emit error for invalid JSON', () => {
    const parser = new StreamParser();
    const errors: Error[] = [];
    parser.on('error', (e) => errors.push(e));

    parser.feed('not valid json\n');

    expect(errors).toHaveLength(1);
  });

  it('should filter system hook events when filterHooks is true', () => {
    const parser = new StreamParser({ filterHooks: true });
    const events: ClaudeStreamEvent[] = [];
    parser.on('event', (e) => events.push(e));

    parser.feed('{"type":"system","subtype":"hook_started","hook_id":"h1","hook_name":"test"}\n');
    parser.feed('{"type":"system","subtype":"hook_response","hook_id":"h1"}\n');
    parser.feed('{"type":"system","subtype":"init","session_id":"x"}\n');

    expect(events).toHaveLength(1);
    expect(events[0].type).toBe('system');
  });

  it('should extract text content from assistant events', () => {
    const parser = new StreamParser();
    const event = parser.extractText({
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [
          { type: 'text', text: 'Hello ' },
          { type: 'text', text: 'World' },
        ],
      },
      session_id: 'x',
    });

    expect(event).toBe('Hello World');
  });

  it('should extract tool use info from assistant events', () => {
    const parser = new StreamParser();
    const tools = parser.extractToolUse({
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [
          { type: 'tool_use', id: 't1', name: 'Edit', input: { file_path: '/src/app.ts' } },
        ],
      },
      session_id: 'x',
    });

    expect(tools).toHaveLength(1);
    expect(tools[0].name).toBe('Edit');
  });
});
```

- [ ] **Step 3: Run tests to verify they fail**

```bash
pnpm vitest run tests/unit/core/stream-parser.test.ts
```

Expected: FAIL

- [ ] **Step 4: Implement StreamParser**

```typescript
// src/core/stream-parser.ts
import { EventEmitter } from 'node:events';
import type { AssistantEvent, ClaudeStreamEvent, ToolUseContent } from './types.js';

export interface StreamParserOptions {
  filterHooks?: boolean;
}

export class StreamParser extends EventEmitter {
  private buffer = '';
  private filterHooks: boolean;

  constructor(options: StreamParserOptions = {}) {
    super();
    this.filterHooks = options.filterHooks ?? false;
  }

  feed(chunk: string): void {
    this.buffer += chunk;
    const lines = this.buffer.split('\n');
    // Keep the last incomplete line in the buffer
    this.buffer = lines.pop() ?? '';

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;

      try {
        const event = JSON.parse(trimmed) as ClaudeStreamEvent;
        if (this.shouldFilter(event)) continue;
        this.emit('event', event);
      } catch (err) {
        this.emit('error', new Error(`Failed to parse stream line: ${trimmed.slice(0, 100)}`));
      }
    }
  }

  private shouldFilter(event: ClaudeStreamEvent): boolean {
    if (!this.filterHooks) return false;
    if (event.type !== 'system') return false;
    const subtype = (event as { subtype?: string }).subtype;
    return subtype === 'hook_started' || subtype === 'hook_response';
  }

  extractText(event: AssistantEvent): string {
    return event.message.content
      .filter((c): c is { type: 'text'; text: string } => c.type === 'text')
      .map((c) => c.text)
      .join('');
  }

  extractToolUse(event: AssistantEvent): ToolUseContent[] {
    return event.message.content.filter(
      (c): c is ToolUseContent => c.type === 'tool_use',
    );
  }

  reset(): void {
    this.buffer = '';
  }
}
```

- [ ] **Step 5: Run tests to verify they pass**

```bash
pnpm vitest run tests/unit/core/stream-parser.test.ts
```

Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add src/core/stream-parser.ts tests/unit/core/stream-parser.test.ts tests/fixtures/stream-output.jsonl
git commit -m "feat: add stream parser for Claude Code JSON output"
```

---

## Chunk 3: Config + Logging

### Task 4: Configuration Module

**Files:**
- Create: `src/config.ts`
- Create: `tests/unit/config.test.ts`

- [ ] **Step 1: Write config tests**

```typescript
// tests/unit/config.test.ts
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { loadConfig, type TeleClaudeConfig } from '../../src/config.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

vi.mock('node:fs');
vi.mock('node:os');

describe('loadConfig', () => {
  beforeEach(() => {
    vi.mocked(os.homedir).mockReturnValue('/home/testuser');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.TELEGRAM_BOT_TOKEN;
  });

  it('should return defaults when no config file exists', () => {
    vi.mocked(fs.existsSync).mockReturnValue(false);
    process.env.TELEGRAM_BOT_TOKEN = 'test-token-123';

    const config = loadConfig();

    expect(config.telegram.botToken).toBe('test-token-123');
    expect(config.claude.defaultModel).toBe('sonnet');
    expect(config.claude.maxSessions).toBe(5);
    expect(config.security.pairingTTL).toBe(300);
  });

  it('should throw if TELEGRAM_BOT_TOKEN is missing', () => {
    vi.mocked(fs.existsSync).mockReturnValue(false);

    expect(() => loadConfig()).toThrow('TELEGRAM_BOT_TOKEN');
  });

  it('should merge file config with defaults', () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({
      claude: { defaultModel: 'opus', maxSessions: 3 },
    }));
    process.env.TELEGRAM_BOT_TOKEN = 'test-token';

    const config = loadConfig();

    expect(config.claude.defaultModel).toBe('opus');
    expect(config.claude.maxSessions).toBe(3);
    expect(config.security.pairingTTL).toBe(300); // default kept
  });

  it('should resolve dataDir with home directory', () => {
    vi.mocked(fs.existsSync).mockReturnValue(false);
    process.env.TELEGRAM_BOT_TOKEN = 'test-token';

    const config = loadConfig();

    expect(config.security.dataDir).toBe('/home/testuser/.teleclaude');
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

```bash
pnpm vitest run tests/unit/config.test.ts
```

Expected: FAIL

- [ ] **Step 3: Implement config module**

```typescript
// src/config.ts
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { z } from 'zod';

const ConfigSchema = z.object({
  telegram: z.object({
    botToken: z.string().min(1),
  }),
  claude: z.object({
    defaultModel: z.string().default('sonnet'),
    permissionMode: z.string().default('default'),
    maxSessions: z.number().int().min(1).max(20).default(5),
    extraArgs: z.array(z.string()).default([]),
  }).default({}),
  security: z.object({
    pairingTTL: z.number().int().min(60).max(3600).default(300),
    dataDir: z.string().default('~/.teleclaude'),
  }).default({}),
});

export type TeleClaudeConfig = z.infer<typeof ConfigSchema>;

export function loadConfig(): TeleClaudeConfig {
  const home = os.homedir();
  const configPath = path.join(home, '.teleclaude', 'config.json');

  let fileConfig: Record<string, unknown> = {};
  if (fs.existsSync(configPath)) {
    const raw = fs.readFileSync(configPath, 'utf-8');
    fileConfig = JSON.parse(raw);
  }

  const botToken = process.env.TELEGRAM_BOT_TOKEN;
  if (!botToken) {
    throw new Error(
      'TELEGRAM_BOT_TOKEN environment variable is required. ' +
      'Create a bot via @BotFather on Telegram and set the token.',
    );
  }

  const merged = {
    ...fileConfig,
    telegram: { botToken, ...(fileConfig.telegram as object ?? {}) },
  };

  const config = ConfigSchema.parse(merged);

  // Resolve ~ in dataDir
  config.security.dataDir = config.security.dataDir.replace('~', home);

  return config;
}
```

- [ ] **Step 4: Run tests to verify they pass**

```bash
pnpm vitest run tests/unit/config.test.ts
```

Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/config.ts tests/unit/config.test.ts
git commit -m "feat: add config module with Zod validation"
```

### Task 5: Logger Setup

**Files:**
- Create: `src/logger.ts`

- [ ] **Step 1: Create logger module**

```typescript
// src/logger.ts
import pino from 'pino';

export function createLogger(level?: string) {
  return pino({
    level: level ?? process.env.LOG_LEVEL ?? 'info',
    transport: process.stdout.isTTY
      ? { target: 'pino-pretty', options: { colorize: true } }
      : undefined,
    redact: ['botToken', 'pairingCode', 'token'],
  });
}

export type Logger = ReturnType<typeof createLogger>;
```

- [ ] **Step 2: Commit**

```bash
git add src/logger.ts
git commit -m "feat: add pino logger with redaction"
```

---

## Chunk 4: Session (Process Wrapper)

### Task 6: Session Class

**Files:**
- Create: `src/core/session.ts`
- Create: `tests/unit/core/session.test.ts`

- [ ] **Step 1: Write session tests**

```typescript
// tests/unit/core/session.test.ts
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Session } from '../../../src/core/session.js';
import { SessionState } from '../../../src/core/types.js';
import { EventEmitter } from 'node:events';
import * as child_process from 'node:child_process';

vi.mock('node:child_process');

function createMockProcess() {
  const proc = new EventEmitter() as any;
  proc.stdin = { write: vi.fn(), end: vi.fn() };
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  proc.pid = 12345;
  proc.kill = vi.fn();
  return proc;
}

describe('Session', () => {
  let mockProc: any;

  beforeEach(() => {
    mockProc = createMockProcess();
    vi.mocked(child_process.spawn).mockReturnValue(mockProc);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('should spawn claude process with correct args', () => {
    const session = new Session({
      id: 1,
      cwd: '/home/user/project',
      model: 'sonnet',
    });
    session.start();

    expect(child_process.spawn).toHaveBeenCalledWith(
      'claude',
      expect.arrayContaining([
        '-p',
        '--output-format', 'stream-json',
        '--input-format', 'stream-json',
        '--verbose',
        '--model', 'sonnet',
      ]),
      expect.objectContaining({
        cwd: '/home/user/project',
        env: expect.objectContaining({ CLAUDECODE: '' }),
      }),
    );
  });

  it('should start in idle state', () => {
    const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet' });
    expect(session.state).toBe(SessionState.Idle);
  });

  it('should send prompt to stdin as JSON', () => {
    const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet' });
    session.start();
    session.sendPrompt('fix the bug');

    expect(mockProc.stdin.write).toHaveBeenCalledWith(
      JSON.stringify({ type: 'user', message: { role: 'user', content: 'fix the bug' } }) + '\n',
    );
  });

  it('should transition to busy when prompt is sent', () => {
    const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet' });
    session.start();
    session.sendPrompt('hello');

    expect(session.state).toBe(SessionState.Busy);
  });

  it('should transition to idle when result event is received', () => {
    const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet' });
    session.start();
    session.sendPrompt('hello');

    // Simulate result event from Claude Code
    mockProc.stdout.emit('data', Buffer.from(
      '{"type":"result","subtype":"success","is_error":false,"duration_ms":100,"result":"done","session_id":"x","total_cost_usd":0.01}\n'
    ));

    expect(session.state).toBe(SessionState.Idle);
  });

  it('should emit assistant-text events', () => {
    const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet' });
    const texts: string[] = [];
    session.on('assistant-text', (text) => texts.push(text));
    session.start();

    mockProc.stdout.emit('data', Buffer.from(
      '{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"Hello!"}]},"session_id":"x"}\n'
    ));

    expect(texts).toEqual(['Hello!']);
  });

  it('should emit tool-use events', () => {
    const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet' });
    const tools: any[] = [];
    session.on('tool-use', (tool) => tools.push(tool));
    session.start();

    mockProc.stdout.emit('data', Buffer.from(
      '{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"t1","name":"Edit","input":{"file":"/a.ts"}}]},"session_id":"x"}\n'
    ));

    expect(tools).toHaveLength(1);
    expect(tools[0].name).toBe('Edit');
  });

  it('should handle process crash and emit crashed event', () => {
    const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet' });
    const crashes: number[] = [];
    session.on('crashed', (code) => crashes.push(code));
    session.start();

    mockProc.emit('exit', 1, null);

    expect(session.state).toBe(SessionState.Crashed);
    expect(crashes).toEqual([1]);
  });

  it('should stop process with SIGINT', () => {
    const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet' });
    session.start();
    session.stop();

    expect(mockProc.kill).toHaveBeenCalledWith('SIGINT');
  });

  it('should provide session info', () => {
    const session = new Session({ id: 1, cwd: '/home/user/project', model: 'opus' });
    const info = session.getInfo();

    expect(info.id).toBe(1);
    expect(info.cwd).toBe('/home/user/project');
    expect(info.model).toBe('opus');
    expect(info.state).toBe(SessionState.Idle);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

```bash
pnpm vitest run tests/unit/core/session.test.ts
```

Expected: FAIL

- [ ] **Step 3: Implement Session class**

```typescript
// src/core/session.ts
import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { StreamParser } from './stream-parser.js';
import { SessionState, type SessionInfo, type SessionStateType, isAssistantEvent, isResultEvent } from './types.js';

export interface SessionOptions {
  id: number;
  cwd: string;
  model: string;
  permissionMode?: string;
  extraArgs?: string[];
  sessionId?: string; // for resume
}

export class Session extends EventEmitter {
  readonly id: number;
  readonly cwd: string;
  readonly model: string;
  readonly sessionUUID: string;
  readonly createdAt = new Date();

  private process: ChildProcess | null = null;
  private parser: StreamParser;
  private _state: SessionStateType = SessionState.Idle;
  private permissionMode: string;
  private extraArgs: string[];

  constructor(options: SessionOptions) {
    super();
    this.id = options.id;
    this.cwd = options.cwd;
    this.model = options.model;
    this.sessionUUID = options.sessionId ?? randomUUID();
    this.permissionMode = options.permissionMode ?? 'default';
    this.extraArgs = options.extraArgs ?? [];
    this.parser = new StreamParser({ filterHooks: true });
    this.setupParserListeners();
  }

  get state(): SessionStateType {
    return this._state;
  }

  start(): void {
    const args = [
      '-p',
      '--output-format', 'stream-json',
      '--input-format', 'stream-json',
      '--verbose',
      '--model', this.model,
      '--session-id', this.sessionUUID,
      '--permission-mode', this.permissionMode,
      ...this.extraArgs,
    ];

    this.process = spawn('claude', args, {
      cwd: this.cwd,
      env: { ...process.env, CLAUDECODE: '' },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    this.process.stdout?.on('data', (data: Buffer) => {
      this.parser.feed(data.toString());
    });

    this.process.stderr?.on('data', (data: Buffer) => {
      this.emit('stderr', data.toString());
    });

    this.process.on('exit', (code, signal) => {
      if (this._state !== SessionState.Idle) {
        this._state = SessionState.Crashed;
        this.emit('crashed', code);
      }
    });
  }

  sendPrompt(prompt: string): void {
    if (!this.process?.stdin) {
      throw new Error('Session not started');
    }
    const message = JSON.stringify({
      type: 'user',
      message: { role: 'user', content: prompt },
    });
    this.process.stdin.write(message + '\n');
    this._state = SessionState.Busy;
  }

  stop(): void {
    this.process?.kill('SIGINT');
  }

  kill(): void {
    this.process?.kill('SIGKILL');
    this._state = SessionState.Idle;
  }

  getInfo(): SessionInfo {
    return {
      id: this.id,
      sessionId: this.sessionUUID,
      cwd: this.cwd,
      state: this._state,
      model: this.model,
      createdAt: this.createdAt,
    };
  }

  private setupParserListeners(): void {
    this.parser.on('event', (event) => {
      if (isAssistantEvent(event)) {
        const text = this.parser.extractText(event);
        if (text) this.emit('assistant-text', text);

        const tools = this.parser.extractToolUse(event);
        for (const tool of tools) {
          this.emit('tool-use', tool);
        }
      } else if (isResultEvent(event)) {
        this._state = SessionState.Idle;
        this.emit('result', event);
      }

      this.emit('raw-event', event);
    });

    this.parser.on('error', (err) => {
      this.emit('parse-error', err);
    });
  }
}
```

- [ ] **Step 4: Run tests to verify they pass**

```bash
pnpm vitest run tests/unit/core/session.test.ts
```

Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/core/session.ts tests/unit/core/session.test.ts
git commit -m "feat: add Session class wrapping Claude Code process"
```

---

## Chunk 5: Session Manager

### Task 7: Session Manager

**Files:**
- Create: `src/core/session-manager.ts`
- Create: `tests/unit/core/session-manager.test.ts`

- [ ] **Step 1: Write session manager tests**

```typescript
// tests/unit/core/session-manager.test.ts
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { SessionManager } from '../../../src/core/session-manager.js';
import { SessionState } from '../../../src/core/types.js';

// Mock Session class
vi.mock('../../../src/core/session.js', () => {
  const { EventEmitter } = require('node:events');
  class MockSession extends EventEmitter {
    id: number;
    cwd: string;
    model: string;
    state = 'idle';
    sessionUUID = 'mock-uuid';
    createdAt = new Date();

    constructor(opts: any) {
      super();
      this.id = opts.id;
      this.cwd = opts.cwd;
      this.model = opts.model;
    }
    start() {}
    stop() { this.state = 'idle'; }
    kill() { this.state = 'idle'; }
    sendPrompt(p: string) { this.state = 'busy'; }
    getInfo() {
      return { id: this.id, sessionId: this.sessionUUID, cwd: this.cwd, state: this.state, model: this.model, createdAt: this.createdAt };
    }
  }
  return { Session: MockSession };
});

describe('SessionManager', () => {
  let manager: SessionManager;

  beforeEach(() => {
    manager = new SessionManager({ maxSessions: 3, defaultModel: 'sonnet' });
  });

  it('should create a new session', () => {
    const session = manager.createSession('/home/user/project');
    expect(session.id).toBe(1);
    expect(session.cwd).toBe('/home/user/project');
  });

  it('should auto-set first session as active', () => {
    manager.createSession('/tmp');
    expect(manager.getActiveSession()?.id).toBe(1);
  });

  it('should increment session IDs', () => {
    manager.createSession('/tmp/a');
    manager.createSession('/tmp/b');
    const sessions = manager.listSessions();
    expect(sessions.map(s => s.id)).toEqual([1, 2]);
  });

  it('should enforce maxSessions limit', () => {
    manager.createSession('/tmp/a');
    manager.createSession('/tmp/b');
    manager.createSession('/tmp/c');
    expect(() => manager.createSession('/tmp/d')).toThrow('Maximum sessions');
  });

  it('should switch active session', () => {
    manager.createSession('/tmp/a');
    manager.createSession('/tmp/b');
    manager.switchSession(2);
    expect(manager.getActiveSession()?.id).toBe(2);
  });

  it('should throw when switching to non-existent session', () => {
    manager.createSession('/tmp');
    expect(() => manager.switchSession(99)).toThrow('not found');
  });

  it('should kill a session and remove it', () => {
    manager.createSession('/tmp/a');
    manager.createSession('/tmp/b');
    manager.killSession(1);
    expect(manager.listSessions()).toHaveLength(1);
  });

  it('should switch active to next session when active is killed', () => {
    manager.createSession('/tmp/a');
    manager.createSession('/tmp/b');
    manager.killSession(1);
    expect(manager.getActiveSession()?.id).toBe(2);
  });

  it('should list all sessions', () => {
    manager.createSession('/tmp/a');
    manager.createSession('/tmp/b');
    const list = manager.listSessions();
    expect(list).toHaveLength(2);
  });

  it('should shutdown all sessions gracefully', async () => {
    manager.createSession('/tmp/a');
    manager.createSession('/tmp/b');
    await manager.shutdownAll();
    expect(manager.listSessions()).toHaveLength(0);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

```bash
pnpm vitest run tests/unit/core/session-manager.test.ts
```

Expected: FAIL

- [ ] **Step 3: Implement SessionManager**

```typescript
// src/core/session-manager.ts
import { EventEmitter } from 'node:events';
import { Session, type SessionOptions } from './session.js';
import type { SessionInfo } from './types.js';

export interface SessionManagerOptions {
  maxSessions: number;
  defaultModel: string;
  permissionMode?: string;
  extraArgs?: string[];
}

export class SessionManager extends EventEmitter {
  private sessions = new Map<number, Session>();
  private activeSessionId: number | null = null;
  private nextId = 1;
  private options: SessionManagerOptions;

  constructor(options: SessionManagerOptions) {
    super();
    this.options = options;
  }

  createSession(cwd: string, model?: string): Session {
    if (this.sessions.size >= this.options.maxSessions) {
      throw new Error(`Maximum sessions (${this.options.maxSessions}) reached. Kill a session first.`);
    }

    const id = this.nextId++;
    const session = new Session({
      id,
      cwd,
      model: model ?? this.options.defaultModel,
      permissionMode: this.options.permissionMode,
      extraArgs: this.options.extraArgs,
    });

    session.start();
    this.sessions.set(id, session);

    // Forward session events with session id
    for (const event of ['assistant-text', 'tool-use', 'result', 'crashed', 'raw-event'] as const) {
      session.on(event, (data: unknown) => {
        this.emit(event, { sessionId: id, data });
      });
    }

    // Auto-set as active if first session
    if (this.activeSessionId === null) {
      this.activeSessionId = id;
    }

    return session;
  }

  getActiveSession(): Session | null {
    if (this.activeSessionId === null) return null;
    return this.sessions.get(this.activeSessionId) ?? null;
  }

  switchSession(id: number): void {
    if (!this.sessions.has(id)) {
      throw new Error(`Session ${id} not found`);
    }
    this.activeSessionId = id;
  }

  getSession(id: number): Session | null {
    return this.sessions.get(id) ?? null;
  }

  killSession(id: number): void {
    const session = this.sessions.get(id);
    if (!session) throw new Error(`Session ${id} not found`);

    session.kill();
    session.removeAllListeners();
    this.sessions.delete(id);

    // If killed the active session, switch to another
    if (this.activeSessionId === id) {
      const remaining = [...this.sessions.keys()];
      this.activeSessionId = remaining.length > 0 ? remaining[0] : null;
    }
  }

  listSessions(): SessionInfo[] {
    return [...this.sessions.values()].map((s) => s.getInfo());
  }

  async shutdownAll(): Promise<void> {
    const sessions = [...this.sessions.values()];
    for (const session of sessions) {
      session.stop();
    }

    // Wait up to 5s for graceful exit
    await new Promise<void>((resolve) => {
      const timeout = setTimeout(() => {
        for (const session of sessions) {
          session.kill();
        }
        resolve();
      }, 5000);

      let remaining = sessions.length;
      if (remaining === 0) {
        clearTimeout(timeout);
        resolve();
        return;
      }

      for (const session of sessions) {
        session.once('crashed', () => {
          remaining--;
          if (remaining <= 0) {
            clearTimeout(timeout);
            resolve();
          }
        });
      }
    });

    this.sessions.clear();
    this.activeSessionId = null;
  }
}
```

- [ ] **Step 4: Run tests to verify they pass**

```bash
pnpm vitest run tests/unit/core/session-manager.test.ts
```

Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/core/session-manager.ts tests/unit/core/session-manager.test.ts
git commit -m "feat: add SessionManager for multi-session lifecycle"
```

---

## Chunk 6: Pairing System

### Task 8: Pairing Module

**Files:**
- Create: `src/gateway/pairing.ts`
- Create: `tests/unit/gateway/pairing.test.ts`

- [ ] **Step 1: Write pairing tests**

```typescript
// tests/unit/gateway/pairing.test.ts
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { PairingManager } from '../../../src/gateway/pairing.js';
import * as fs from 'node:fs';

vi.mock('node:fs');

describe('PairingManager', () => {
  let pairing: PairingManager;
  const dataDir = '/tmp/.teleclaude-test';

  beforeEach(() => {
    pairing = new PairingManager(dataDir, 300);
    vi.mocked(fs.existsSync).mockReturnValue(false);
    vi.mocked(fs.mkdirSync).mockReturnValue(undefined);
    vi.mocked(fs.writeFileSync).mockReturnValue(undefined);
    vi.mocked(fs.unlinkSync).mockReturnValue(undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('should generate a 6-character alphanumeric pairing code', () => {
    const code = pairing.generateCode();
    expect(code).toMatch(/^[A-Z0-9]{6}$/);
  });

  it('should write pending pairing to filesystem', () => {
    pairing.generateCode();
    expect(fs.writeFileSync).toHaveBeenCalledWith(
      expect.stringContaining('pending-pairing.json'),
      expect.any(String),
      'utf-8',
    );
  });

  it('should validate correct pairing code', () => {
    const code = pairing.generateCode();
    // Mock reading the pending file
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({
      code,
      expiresAt: Date.now() + 300000,
    }));

    const result = pairing.validateCode(code, 123456);
    expect(result).toBe(true);
  });

  it('should reject expired pairing code', () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({
      code: 'ABC123',
      expiresAt: Date.now() - 1000, // expired
    }));

    const result = pairing.validateCode('ABC123', 123456);
    expect(result).toBe(false);
  });

  it('should reject wrong pairing code', () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({
      code: 'ABC123',
      expiresAt: Date.now() + 300000,
    }));

    const result = pairing.validateCode('WRONG1', 123456);
    expect(result).toBe(false);
  });

  it('should save paired user after successful validation', () => {
    const code = pairing.generateCode();
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({
      code,
      expiresAt: Date.now() + 300000,
    }));

    pairing.validateCode(code, 789);

    expect(fs.writeFileSync).toHaveBeenCalledWith(
      expect.stringContaining('paired.json'),
      expect.stringContaining('"telegramUserId":789'),
      'utf-8',
    );
  });

  it('should check if user is paired', () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({
      telegramUserId: 789,
      pairedAt: Date.now(),
    }));

    expect(pairing.isPaired(789)).toBe(true);
    expect(pairing.isPaired(999)).toBe(false);
  });

  it('should unpair user', () => {
    pairing.unpair();
    expect(fs.unlinkSync).toHaveBeenCalledWith(
      expect.stringContaining('paired.json'),
    );
  });

  it('should rate limit pairing attempts', () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({
      code: 'ABC123',
      expiresAt: Date.now() + 300000,
    }));

    // 5 attempts should be fine
    for (let i = 0; i < 5; i++) {
      pairing.validateCode('WRONG1', 123);
    }

    // 6th should be rate limited
    expect(() => pairing.validateCode('WRONG1', 123)).toThrow('Rate limit');
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

```bash
pnpm vitest run tests/unit/gateway/pairing.test.ts
```

Expected: FAIL

- [ ] **Step 3: Implement PairingManager**

```typescript
// src/gateway/pairing.ts
import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomBytes } from 'node:crypto';

interface PendingPairing {
  code: string;
  expiresAt: number;
}

interface PairedUser {
  telegramUserId: number;
  pairedAt: number;
}

export class PairingManager {
  private dataDir: string;
  private ttl: number;
  private attempts = new Map<number, { count: number; resetAt: number }>();
  private currentCode: string | null = null;

  constructor(dataDir: string, ttlSeconds: number) {
    this.dataDir = dataDir;
    this.ttl = ttlSeconds * 1000;
  }

  generateCode(): string {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no I/1/O/0 for clarity
    const bytes = randomBytes(6);
    this.currentCode = Array.from(bytes)
      .map((b) => chars[b % chars.length])
      .join('');

    const pending: PendingPairing = {
      code: this.currentCode,
      expiresAt: Date.now() + this.ttl,
    };

    this.ensureDataDir();
    fs.writeFileSync(
      path.join(this.dataDir, 'pending-pairing.json'),
      JSON.stringify(pending),
      'utf-8',
    );

    return this.currentCode;
  }

  validateCode(code: string, telegramUserId: number): boolean {
    this.checkRateLimit(telegramUserId);

    const pendingPath = path.join(this.dataDir, 'pending-pairing.json');
    if (!fs.existsSync(pendingPath)) return false;

    const raw = fs.readFileSync(pendingPath, 'utf-8');
    const pending: PendingPairing = JSON.parse(raw);

    if (Date.now() > pending.expiresAt) return false;
    if (code.toUpperCase() !== pending.code) return false;

    // Success - save pairing
    const paired: PairedUser = {
      telegramUserId,
      pairedAt: Date.now(),
    };

    fs.writeFileSync(
      path.join(this.dataDir, 'paired.json'),
      JSON.stringify(paired),
      'utf-8',
    );

    // Clean up pending
    try { fs.unlinkSync(pendingPath); } catch {}

    return true;
  }

  isPaired(telegramUserId: number): boolean {
    const pairedPath = path.join(this.dataDir, 'paired.json');
    if (!fs.existsSync(pairedPath)) return false;

    try {
      const raw = fs.readFileSync(pairedPath, 'utf-8');
      const paired: PairedUser = JSON.parse(raw);
      return paired.telegramUserId === telegramUserId;
    } catch {
      return false;
    }
  }

  unpair(): void {
    try {
      fs.unlinkSync(path.join(this.dataDir, 'paired.json'));
    } catch {}
  }

  private checkRateLimit(userId: number): void {
    const now = Date.now();
    const entry = this.attempts.get(userId);

    if (!entry || now > entry.resetAt) {
      this.attempts.set(userId, { count: 1, resetAt: now + 60000 });
      return;
    }

    entry.count++;
    if (entry.count > 5) {
      throw new Error('Rate limit exceeded. Try again in 1 minute.');
    }
  }

  private ensureDataDir(): void {
    if (!fs.existsSync(this.dataDir)) {
      fs.mkdirSync(this.dataDir, { recursive: true });
    }
  }
}
```

- [ ] **Step 4: Run tests to verify they pass**

```bash
pnpm vitest run tests/unit/gateway/pairing.test.ts
```

Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/gateway/pairing.ts tests/unit/gateway/pairing.test.ts
git commit -m "feat: add pairing system with rate limiting"
```

---

## Chunk 7: Telegram Formatter

### Task 9: Telegram Message Formatter

**Files:**
- Create: `src/channels/telegram/formatter.ts`
- Create: `tests/unit/channels/telegram/formatter.test.ts`

- [ ] **Step 1: Write formatter tests**

```typescript
// tests/unit/channels/telegram/formatter.test.ts
import { describe, it, expect } from 'vitest';
import { TelegramFormatter } from '../../../../src/channels/telegram/formatter.js';

describe('TelegramFormatter', () => {
  const formatter = new TelegramFormatter();

  describe('escapeMarkdownV2', () => {
    it('should escape special characters', () => {
      const result = formatter.escapeMarkdownV2('Hello_World! [test](link)');
      expect(result).toBe('Hello\\_World\\! \\[test\\]\\(link\\)');
    });

    it('should not escape inside code blocks', () => {
      const result = formatter.formatText('Use `array[0]` to access');
      expect(result).toContain('`array[0]`');
    });
  });

  describe('formatText', () => {
    it('should preserve code blocks', () => {
      const input = 'Here is code:\n```typescript\nconst x = 1;\n```\nDone.';
      const result = formatter.formatText(input);
      expect(result).toContain('```typescript\nconst x = 1;\n```');
    });

    it('should handle inline code', () => {
      const result = formatter.formatText('Use `npm install` command');
      expect(result).toContain('`npm install`');
    });
  });

  describe('formatToolUse', () => {
    it('should format Edit tool use', () => {
      const result = formatter.formatToolUse({
        type: 'tool_use',
        id: 't1',
        name: 'Edit',
        input: { file_path: '/src/app.ts', old_string: 'bug', new_string: 'fix' },
      });
      expect(result).toContain('Edit');
      expect(result).toContain('src/app.ts');
    });

    it('should format Bash tool use', () => {
      const result = formatter.formatToolUse({
        type: 'tool_use',
        id: 't2',
        name: 'Bash',
        input: { command: 'npm test' },
      });
      expect(result).toContain('Bash');
      expect(result).toContain('npm test');
    });

    it('should format Read tool use', () => {
      const result = formatter.formatToolUse({
        type: 'tool_use',
        id: 't3',
        name: 'Read',
        input: { file_path: '/src/index.ts' },
      });
      expect(result).toContain('Read');
      expect(result).toContain('index.ts');
    });
  });

  describe('chunkMessage', () => {
    it('should not chunk short messages', () => {
      const chunks = formatter.chunkMessage('short message');
      expect(chunks).toHaveLength(1);
      expect(chunks[0]).toBe('short message');
    });

    it('should chunk at 4096 character boundary', () => {
      const longMsg = 'a'.repeat(5000);
      const chunks = formatter.chunkMessage(longMsg);
      expect(chunks.length).toBeGreaterThan(1);
      for (const chunk of chunks) {
        expect(chunk.length).toBeLessThanOrEqual(4096);
      }
    });

    it('should prefer chunking at newlines', () => {
      const msg = 'line1\n' + 'a'.repeat(4090) + '\nline3';
      const chunks = formatter.chunkMessage(msg);
      expect(chunks[0]).toBe('line1');
    });
  });

  describe('formatResult', () => {
    it('should format success result', () => {
      const result = formatter.formatResult({
        type: 'result',
        subtype: 'success',
        is_error: false,
        duration_ms: 5000,
        result: 'Task completed',
        session_id: 'abc',
        total_cost_usd: 0.15,
      });
      expect(result).toContain('5.0s');
      expect(result).toContain('$0.15');
    });
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

```bash
pnpm vitest run tests/unit/channels/telegram/formatter.test.ts
```

Expected: FAIL

- [ ] **Step 3: Implement TelegramFormatter**

```typescript
// src/channels/telegram/formatter.ts
import type { ToolUseContent, ResultEvent } from '../../core/types.js';

const TELEGRAM_MAX_LENGTH = 4096;

// MarkdownV2 special chars that need escaping (outside code blocks)
const SPECIAL_CHARS = /([_*\[\]()~`>#+\-=|{}.!\\])/g;

export class TelegramFormatter {
  escapeMarkdownV2(text: string): string {
    return text.replace(SPECIAL_CHARS, '\\$1');
  }

  formatText(text: string): string {
    // Split by code blocks, escape only non-code parts
    const parts = text.split(/(```[\s\S]*?```|`[^`]+`)/g);
    return parts
      .map((part) => {
        if (part.startsWith('```') || part.startsWith('`')) {
          return part; // preserve code blocks
        }
        return this.escapeMarkdownV2(part);
      })
      .join('');
  }

  formatToolUse(tool: ToolUseContent): string {
    const input = tool.input;
    switch (tool.name) {
      case 'Edit':
        return `🔧 *Edit* \`${this.shortPath(input.file_path as string)}\``;
      case 'Write':
        return `📝 *Write* \`${this.shortPath(input.file_path as string)}\``;
      case 'Read':
        return `📖 *Read* \`${this.shortPath(input.file_path as string)}\``;
      case 'Bash':
        return `💻 *Bash* \`${this.truncate(input.command as string, 60)}\``;
      case 'Glob':
        return `🔍 *Glob* \`${input.pattern}\``;
      case 'Grep':
        return `🔍 *Grep* \`${input.pattern}\``;
      default:
        return `🔧 *${this.escapeMarkdownV2(tool.name)}*`;
    }
  }

  formatResult(event: ResultEvent): string {
    const duration = (event.duration_ms / 1000).toFixed(1);
    const cost = event.total_cost_usd.toFixed(2);
    const status = event.is_error ? '❌' : '✅';
    return `${status} Done \\(${duration}s, \\$${cost}\\)`;
  }

  chunkMessage(text: string): string[] {
    if (text.length <= TELEGRAM_MAX_LENGTH) {
      return [text];
    }

    const chunks: string[] = [];
    let remaining = text;

    while (remaining.length > 0) {
      if (remaining.length <= TELEGRAM_MAX_LENGTH) {
        chunks.push(remaining);
        break;
      }

      // Try to break at newline within limit
      let breakAt = remaining.lastIndexOf('\n', TELEGRAM_MAX_LENGTH);
      if (breakAt <= 0) {
        // No good newline break, break at limit
        breakAt = TELEGRAM_MAX_LENGTH;
      }

      chunks.push(remaining.slice(0, breakAt));
      remaining = remaining.slice(breakAt).replace(/^\n/, '');
    }

    return chunks;
  }

  private shortPath(filePath: string): string {
    // Show last 2 path components
    const parts = filePath.split('/').filter(Boolean);
    return parts.slice(-2).join('/');
  }

  private truncate(text: string, maxLen: number): string {
    if (text.length <= maxLen) return text;
    return text.slice(0, maxLen - 3) + '...';
  }
}
```

- [ ] **Step 4: Run tests to verify they pass**

```bash
pnpm vitest run tests/unit/channels/telegram/formatter.test.ts
```

Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/channels/telegram/formatter.ts tests/unit/channels/telegram/formatter.test.ts
git commit -m "feat: add Telegram MarkdownV2 formatter with chunking"
```

---

## Chunk 8: Gateway + Commands

### Task 10: Command Parser

**Files:**
- Create: `src/gateway/commands.ts`
- Create: `tests/unit/gateway/commands.test.ts`

- [ ] **Step 1: Write command parser tests**

```typescript
// tests/unit/gateway/commands.test.ts
import { describe, it, expect } from 'vitest';
import { parseCommand, type ParsedCommand } from '../../../src/gateway/commands.js';

describe('parseCommand', () => {
  it('should parse /new with path', () => {
    const cmd = parseCommand('/new ~/Projects/myapp');
    expect(cmd).toEqual({ command: 'new', args: ['~/Projects/myapp'] });
  });

  it('should parse /switch with id', () => {
    const cmd = parseCommand('/switch 2');
    expect(cmd).toEqual({ command: 'switch', args: ['2'] });
  });

  it('should parse /stop with no args', () => {
    const cmd = parseCommand('/stop');
    expect(cmd).toEqual({ command: 'stop', args: [] });
  });

  it('should parse /model with name', () => {
    const cmd = parseCommand('/model opus');
    expect(cmd).toEqual({ command: 'model', args: ['opus'] });
  });

  it('should parse /pair with code', () => {
    const cmd = parseCommand('/pair A7X9K2');
    expect(cmd).toEqual({ command: 'pair', args: ['A7X9K2'] });
  });

  it('should parse /kill with id', () => {
    const cmd = parseCommand('/kill 3');
    expect(cmd).toEqual({ command: 'kill', args: ['3'] });
  });

  it('should return null for non-command text', () => {
    const cmd = parseCommand('fix the login bug');
    expect(cmd).toBeNull();
  });

  it('should return null for empty string', () => {
    const cmd = parseCommand('');
    expect(cmd).toBeNull();
  });

  it('should handle commands with extra whitespace', () => {
    const cmd = parseCommand('/new   ~/Projects/myapp  ');
    expect(cmd).toEqual({ command: 'new', args: ['~/Projects/myapp'] });
  });

  it('should recognize all valid commands', () => {
    const validCommands = ['start', 'pair', 'unpair', 'new', 'sessions', 'switch', 'stop', 'kill', 'compact', 'model', 'status', 'help'];
    for (const name of validCommands) {
      const cmd = parseCommand(`/${name}`);
      expect(cmd?.command).toBe(name);
    }
  });

  it('should return null for unknown commands', () => {
    const cmd = parseCommand('/unknown');
    expect(cmd).toBeNull();
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

```bash
pnpm vitest run tests/unit/gateway/commands.test.ts
```

Expected: FAIL

- [ ] **Step 3: Implement command parser**

```typescript
// src/gateway/commands.ts

const VALID_COMMANDS = new Set([
  'start', 'pair', 'unpair',
  'new', 'sessions', 'switch',
  'stop', 'kill', 'compact',
  'model', 'status', 'help',
]);

export interface ParsedCommand {
  command: string;
  args: string[];
}

export function parseCommand(text: string): ParsedCommand | null {
  const trimmed = text.trim();
  if (!trimmed || !trimmed.startsWith('/')) return null;

  const parts = trimmed.split(/\s+/).filter(Boolean);
  const command = parts[0].slice(1).toLowerCase(); // remove /

  if (!VALID_COMMANDS.has(command)) return null;

  return {
    command,
    args: parts.slice(1),
  };
}
```

- [ ] **Step 4: Run tests to verify they pass**

```bash
pnpm vitest run tests/unit/gateway/commands.test.ts
```

Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/gateway/commands.ts tests/unit/gateway/commands.test.ts
git commit -m "feat: add command parser for Telegram bot commands"
```

### Task 11: Gateway Router

**Files:**
- Create: `src/gateway/gateway.ts`
- Create: `tests/unit/gateway/gateway.test.ts`

- [ ] **Step 1: Write gateway tests**

```typescript
// tests/unit/gateway/gateway.test.ts
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Gateway } from '../../../src/gateway/gateway.js';

// Mock dependencies
const mockSessionManager = {
  createSession: vi.fn().mockReturnValue({ id: 1, getInfo: () => ({ id: 1, cwd: '/tmp', state: 'idle', model: 'sonnet' }) }),
  getActiveSession: vi.fn().mockReturnValue({
    id: 1,
    sendPrompt: vi.fn(),
    stop: vi.fn(),
    getInfo: () => ({ id: 1, cwd: '/tmp', state: 'idle', model: 'sonnet' }),
  }),
  switchSession: vi.fn(),
  killSession: vi.fn(),
  listSessions: vi.fn().mockReturnValue([]),
};

const mockPairing = {
  isPaired: vi.fn().mockReturnValue(true),
  validateCode: vi.fn().mockReturnValue(true),
  unpair: vi.fn(),
  generateCode: vi.fn().mockReturnValue('ABC123'),
};

describe('Gateway', () => {
  let gateway: Gateway;

  beforeEach(() => {
    vi.clearAllMocks();
    gateway = new Gateway(mockSessionManager as any, mockPairing as any);
  });

  it('should reject unpaired users for non-pair commands', async () => {
    mockPairing.isPaired.mockReturnValueOnce(false);
    const result = await gateway.handleMessage(999, 'hello');
    expect(result.type).toBe('error');
    expect(result.content).toContain('pair');
  });

  it('should allow /pair from unpaired users', async () => {
    mockPairing.isPaired.mockReturnValueOnce(false);
    const result = await gateway.handleMessage(999, '/pair ABC123');
    expect(mockPairing.validateCode).toHaveBeenCalledWith('ABC123', 999);
  });

  it('should allow /start from unpaired users', async () => {
    mockPairing.isPaired.mockReturnValueOnce(false);
    const result = await gateway.handleMessage(999, '/start');
    expect(result.type).toBe('text');
  });

  it('should forward prompt to active session', async () => {
    const result = await gateway.handleMessage(123, 'fix the bug');
    expect(mockSessionManager.getActiveSession().sendPrompt).toHaveBeenCalledWith('fix the bug');
  });

  it('should handle /new command', async () => {
    const result = await gateway.handleMessage(123, '/new ~/Projects/myapp');
    expect(mockSessionManager.createSession).toHaveBeenCalledWith(
      expect.stringContaining('Projects/myapp'),
    );
  });

  it('should handle /stop command', async () => {
    const result = await gateway.handleMessage(123, '/stop');
    expect(mockSessionManager.getActiveSession().stop).toHaveBeenCalled();
  });

  it('should handle /switch command', async () => {
    const result = await gateway.handleMessage(123, '/switch 2');
    expect(mockSessionManager.switchSession).toHaveBeenCalledWith(2);
  });

  it('should handle /kill command', async () => {
    const result = await gateway.handleMessage(123, '/kill 2');
    expect(mockSessionManager.killSession).toHaveBeenCalledWith(2);
  });

  it('should handle /sessions command', async () => {
    mockSessionManager.listSessions.mockReturnValueOnce([
      { id: 1, cwd: '/tmp/a', state: 'idle', model: 'sonnet' },
      { id: 2, cwd: '/tmp/b', state: 'busy', model: 'opus' },
    ]);
    const result = await gateway.handleMessage(123, '/sessions');
    expect(result.type).toBe('text');
    expect(result.content).toContain('#1');
    expect(result.content).toContain('#2');
  });

  it('should handle /unpair command', async () => {
    const result = await gateway.handleMessage(123, '/unpair');
    expect(mockPairing.unpair).toHaveBeenCalled();
  });

  it('should handle /help command', async () => {
    const result = await gateway.handleMessage(123, '/help');
    expect(result.type).toBe('text');
    expect(result.content).toContain('/new');
    expect(result.content).toContain('/stop');
  });

  it('should report error when no active session for prompt', async () => {
    mockSessionManager.getActiveSession.mockReturnValueOnce(null);
    const result = await gateway.handleMessage(123, 'fix something');
    expect(result.type).toBe('error');
    expect(result.content).toContain('/new');
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

```bash
pnpm vitest run tests/unit/gateway/gateway.test.ts
```

Expected: FAIL

- [ ] **Step 3: Implement Gateway**

```typescript
// src/gateway/gateway.ts
import * as os from 'node:os';
import * as path from 'node:path';
import { parseCommand } from './commands.js';
import type { PairingManager } from './pairing.js';
import type { SessionManager } from '../core/session-manager.js';
import type { GatewayResponse } from '../core/types.js';

const UNAUTHENTICATED_COMMANDS = new Set(['start', 'pair', 'help']);

export class Gateway {
  constructor(
    private sessionManager: SessionManager,
    private pairing: PairingManager,
  ) {}

  async handleMessage(userId: number, text: string): Promise<GatewayResponse> {
    const parsed = parseCommand(text);

    // Auth check - allow start/pair/help without pairing
    if (!this.pairing.isPaired(userId)) {
      if (!parsed || !UNAUTHENTICATED_COMMANDS.has(parsed.command)) {
        return { type: 'error', sessionId: 0, content: 'You are not paired. Use /pair <code> to connect, or /start for instructions.' };
      }
    }

    // Handle commands
    if (parsed) {
      return this.handleCommand(parsed.command, parsed.args, userId);
    }

    // Forward as prompt
    return this.handlePrompt(text);
  }

  private async handleCommand(command: string, args: string[], userId: number): Promise<GatewayResponse> {
    switch (command) {
      case 'start':
        return { type: 'text', sessionId: 0, content: 'Welcome to TeleClaude! 🤖\n\nTo get started:\n1. Run `teleclaude pair` on your host machine\n2. Send /pair <code> here with the code shown\n\nUse /help for all commands.' };

      case 'pair': {
        if (!args[0]) return { type: 'error', sessionId: 0, content: 'Usage: /pair <code>' };
        try {
          const ok = this.pairing.validateCode(args[0], userId);
          if (ok) return { type: 'text', sessionId: 0, content: '✅ Paired successfully! Use /new <path> to start a session.' };
          return { type: 'error', sessionId: 0, content: '❌ Invalid or expired pairing code.' };
        } catch (err: any) {
          return { type: 'error', sessionId: 0, content: `❌ ${err.message}` };
        }
      }

      case 'unpair':
        this.pairing.unpair();
        return { type: 'text', sessionId: 0, content: '✅ Unpaired. Run `teleclaude pair` on host to reconnect.' };

      case 'new': {
        if (!args[0]) return { type: 'error', sessionId: 0, content: 'Usage: /new <directory_path>' };
        const cwd = args[0].replace('~', os.homedir());
        try {
          const session = this.sessionManager.createSession(cwd);
          return { type: 'text', sessionId: session.id, content: `✅ Session #${session.id} created at \`${cwd}\`` };
        } catch (err: any) {
          return { type: 'error', sessionId: 0, content: `❌ ${err.message}` };
        }
      }

      case 'sessions': {
        const sessions = this.sessionManager.listSessions();
        if (sessions.length === 0) return { type: 'text', sessionId: 0, content: 'No active sessions. Use /new <path> to create one.' };
        const active = this.sessionManager.getActiveSession();
        const list = sessions.map((s) => {
          const marker = s.id === active?.id ? ' ← active' : '';
          const stateIcon = s.state === 'busy' ? '🔄' : s.state === 'idle' ? '💤' : '⚠️';
          return `#${s.id} ${stateIcon} \`${s.cwd}\` (${s.model})${marker}`;
        }).join('\n');
        return { type: 'text', sessionId: 0, content: `Sessions:\n${list}` };
      }

      case 'switch': {
        const id = parseInt(args[0], 10);
        if (isNaN(id)) return { type: 'error', sessionId: 0, content: 'Usage: /switch <session_id>' };
        try {
          this.sessionManager.switchSession(id);
          return { type: 'text', sessionId: id, content: `✅ Switched to session #${id}` };
        } catch (err: any) {
          return { type: 'error', sessionId: 0, content: `❌ ${err.message}` };
        }
      }

      case 'stop': {
        const active = this.sessionManager.getActiveSession();
        if (!active) return { type: 'error', sessionId: 0, content: 'No active session.' };
        active.stop();
        return { type: 'text', sessionId: active.id, content: '⏹️ Stopping current execution...' };
      }

      case 'kill': {
        const killId = parseInt(args[0], 10);
        if (isNaN(killId)) return { type: 'error', sessionId: 0, content: 'Usage: /kill <session_id>' };
        try {
          this.sessionManager.killSession(killId);
          return { type: 'text', sessionId: 0, content: `✅ Session #${killId} killed.` };
        } catch (err: any) {
          return { type: 'error', sessionId: 0, content: `❌ ${err.message}` };
        }
      }

      case 'compact': {
        const active = this.sessionManager.getActiveSession();
        if (!active) return { type: 'error', sessionId: 0, content: 'No active session.' };
        active.sendPrompt('/compact');
        return { type: 'text', sessionId: active.id, content: '🗜️ Compacting context...' };
      }

      case 'model': {
        if (!args[0]) return { type: 'error', sessionId: 0, content: 'Usage: /model <model_name>' };
        return { type: 'text', sessionId: 0, content: `Model will be used for next session: ${args[0]}. Use /new to start a session with this model.` };
      }

      case 'status': {
        const sessions = this.sessionManager.listSessions();
        const active = this.sessionManager.getActiveSession();
        return {
          type: 'status',
          sessionId: 0,
          content: `TeleClaude Status\nSessions: ${sessions.length}\nActive: ${active ? `#${active.id}` : 'none'}`,
        };
      }

      case 'help':
        return {
          type: 'text',
          sessionId: 0,
          content: [
            '📋 *TeleClaude Commands*',
            '',
            '/new <path> \\- Create session at directory',
            '/sessions \\- List active sessions',
            '/switch <id> \\- Switch active session',
            '/stop \\- Stop current execution',
            '/kill <id> \\- Kill a session',
            '/compact \\- Compact context',
            '/model <name> \\- Set model for next session',
            '/status \\- Show status',
            '/unpair \\- Disconnect from host',
            '/help \\- Show this help',
            '',
            'Any other text is sent as a prompt\\.',
          ].join('\n'),
        };

      default:
        return { type: 'error', sessionId: 0, content: `Unknown command: ${command}` };
    }
  }

  private handlePrompt(text: string): GatewayResponse {
    const session = this.sessionManager.getActiveSession();
    if (!session) {
      return { type: 'error', sessionId: 0, content: 'No active session. Use /new <path> to create one.' };
    }

    session.sendPrompt(text);
    return { type: 'text', sessionId: session.id, content: '' }; // empty = no immediate reply, streaming will follow
  }
}
```

- [ ] **Step 4: Run tests to verify they pass**

```bash
pnpm vitest run tests/unit/gateway/gateway.test.ts
```

Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/gateway/gateway.ts tests/unit/gateway/gateway.test.ts
git commit -m "feat: add Gateway router with command handling and auth"
```

---

## Chunk 9: Telegram Bot + Keyboard

### Task 12: Inline Keyboard Builder

**Files:**
- Create: `src/channels/telegram/keyboard.ts`
- Create: `tests/unit/channels/telegram/keyboard.test.ts`

- [ ] **Step 1: Write keyboard tests**

```typescript
// tests/unit/channels/telegram/keyboard.test.ts
import { describe, it, expect } from 'vitest';
import { buildPermissionKeyboard, parseCallbackData } from '../../../../src/channels/telegram/keyboard.js';

describe('buildPermissionKeyboard', () => {
  it('should create allow/deny buttons', () => {
    const kb = buildPermissionKeyboard('session-1', 'tool-abc');
    expect(kb.inline_keyboard).toHaveLength(1);
    expect(kb.inline_keyboard[0]).toHaveLength(2);
    expect(kb.inline_keyboard[0][0].text).toContain('Allow');
    expect(kb.inline_keyboard[0][1].text).toContain('Deny');
  });

  it('should encode session and tool IDs in callback data', () => {
    const kb = buildPermissionKeyboard('s1', 't1');
    const allowData = kb.inline_keyboard[0][0].callback_data;
    expect(allowData).toContain('s1');
    expect(allowData).toContain('t1');
    expect(allowData).toContain('allow');
  });
});

describe('parseCallbackData', () => {
  it('should parse allow callback', () => {
    const result = parseCallbackData('perm:s1:t1:allow');
    expect(result).toEqual({ sessionId: 's1', toolId: 't1', action: 'allow' });
  });

  it('should parse deny callback', () => {
    const result = parseCallbackData('perm:s1:t1:deny');
    expect(result).toEqual({ sessionId: 's1', toolId: 't1', action: 'deny' });
  });

  it('should return null for invalid data', () => {
    expect(parseCallbackData('invalid')).toBeNull();
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

```bash
pnpm vitest run tests/unit/channels/telegram/keyboard.test.ts
```

Expected: FAIL

- [ ] **Step 3: Implement keyboard module**

```typescript
// src/channels/telegram/keyboard.ts
import type { InlineKeyboardMarkup } from 'grammy/types';

export function buildPermissionKeyboard(sessionId: string, toolId: string): InlineKeyboardMarkup {
  return {
    inline_keyboard: [
      [
        { text: '✅ Allow', callback_data: `perm:${sessionId}:${toolId}:allow` },
        { text: '❌ Deny', callback_data: `perm:${sessionId}:${toolId}:deny` },
      ],
    ],
  };
}

export interface CallbackData {
  sessionId: string;
  toolId: string;
  action: 'allow' | 'deny';
}

export function parseCallbackData(data: string): CallbackData | null {
  const parts = data.split(':');
  if (parts.length !== 4 || parts[0] !== 'perm') return null;
  const action = parts[3];
  if (action !== 'allow' && action !== 'deny') return null;
  return { sessionId: parts[1], toolId: parts[2], action };
}
```

- [ ] **Step 4: Run tests to verify they pass**

```bash
pnpm vitest run tests/unit/channels/telegram/keyboard.test.ts
```

Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/channels/telegram/keyboard.ts tests/unit/channels/telegram/keyboard.test.ts
git commit -m "feat: add inline keyboard for permission approval"
```

### Task 13: Telegram Bot + Handlers

**Files:**
- Create: `src/channels/telegram/bot.ts`
- Create: `src/channels/telegram/handlers.ts`

- [ ] **Step 1: Implement Telegram bot setup**

```typescript
// src/channels/telegram/bot.ts
import { Bot } from 'grammy';
import type { Gateway } from '../../gateway/gateway.js';
import type { SessionManager } from '../../core/session-manager.js';
import { TelegramFormatter } from './formatter.js';
import { parseCallbackData } from './keyboard.js';
import type { Logger } from '../../logger.js';
import { setupHandlers } from './handlers.js';

export interface TelegramBotOptions {
  token: string;
  gateway: Gateway;
  sessionManager: SessionManager;
  logger: Logger;
}

export function createTelegramBot(options: TelegramBotOptions): Bot {
  const { token, gateway, sessionManager, logger } = options;
  const bot = new Bot(token);
  const formatter = new TelegramFormatter();

  setupHandlers(bot, gateway, sessionManager, formatter, logger);

  return bot;
}
```

```typescript
// src/channels/telegram/handlers.ts
import type { Bot, Context } from 'grammy';
import type { Gateway } from '../../gateway/gateway.js';
import type { SessionManager } from '../../core/session-manager.js';
import type { TelegramFormatter } from './formatter.js';
import type { Logger } from '../../logger.js';
import { buildPermissionKeyboard, parseCallbackData } from './keyboard.js';

export function setupHandlers(
  bot: Bot,
  gateway: Gateway,
  sessionManager: SessionManager,
  formatter: TelegramFormatter,
  logger: Logger,
): void {
  // Handle text messages (commands + prompts)
  bot.on('message:text', async (ctx) => {
    const userId = ctx.from.id;
    const text = ctx.message.text;

    logger.info({ userId, text: text.slice(0, 50) }, 'Received message');

    const response = await gateway.handleMessage(userId, text);

    if (response.content) {
      const chunks = formatter.chunkMessage(response.content);
      for (const chunk of chunks) {
        await ctx.reply(chunk, { parse_mode: 'MarkdownV2' }).catch(() => {
          // Fallback to plain text if markdown fails
          return ctx.reply(chunk);
        });
      }
    }
  });

  // Handle callback queries (permission approve/deny)
  bot.on('callback_query:data', async (ctx) => {
    const data = parseCallbackData(ctx.callbackQuery.data);
    if (!data) {
      await ctx.answerCallbackQuery({ text: 'Invalid action' });
      return;
    }

    logger.info({ data }, 'Permission response');
    await ctx.answerCallbackQuery({ text: data.action === 'allow' ? '✅ Allowed' : '❌ Denied' });

    // Update the message to show the decision
    await ctx.editMessageReplyMarkup({ reply_markup: { inline_keyboard: [] } });
    await ctx.editMessageText(
      `${data.action === 'allow' ? '✅' : '❌'} Permission ${data.action}ed`,
    );
  });

  // Set up session event forwarding
  sessionManager.on('assistant-text', async ({ sessionId, data }) => {
    // This will be enhanced with streaming message updates
    logger.debug({ sessionId }, 'Assistant text event');
  });

  bot.catch((err) => {
    logger.error({ error: err }, 'Bot error');
  });
}
```

- [ ] **Step 2: Commit**

```bash
git add src/channels/telegram/bot.ts src/channels/telegram/handlers.ts
git commit -m "feat: add Telegram bot setup and message handlers"
```

---

## Chunk 10: Entry Points + Integration

### Task 14: Main Entry Point

**Files:**
- Create: `src/index.ts`

- [ ] **Step 1: Implement main entry**

```typescript
// src/index.ts
import { loadConfig } from './config.js';
import { createLogger } from './logger.js';
import { SessionManager } from './core/session-manager.js';
import { PairingManager } from './gateway/pairing.js';
import { Gateway } from './gateway/gateway.js';
import { createTelegramBot } from './channels/telegram/bot.js';

async function main() {
  const config = loadConfig();
  const logger = createLogger();

  logger.info('Starting TeleClaude...');

  const sessionManager = new SessionManager({
    maxSessions: config.claude.maxSessions,
    defaultModel: config.claude.defaultModel,
    permissionMode: config.claude.permissionMode,
    extraArgs: config.claude.extraArgs,
  });

  const pairing = new PairingManager(config.security.dataDir, config.security.pairingTTL);
  const gateway = new Gateway(sessionManager, pairing);

  const bot = createTelegramBot({
    token: config.telegram.botToken,
    gateway,
    sessionManager,
    logger,
  });

  // Graceful shutdown
  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'Shutting down...');
    await bot.stop();
    await sessionManager.shutdownAll();
    logger.info('Shutdown complete');
    process.exit(0);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  await bot.start();
  logger.info('TeleClaude bot started');
}

main().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
```

- [ ] **Step 2: Commit**

```bash
git add src/index.ts
git commit -m "feat: add main entry point with graceful shutdown"
```

### Task 15: CLI Entry Point

**Files:**
- Create: `bin/teleclaude.ts`

- [ ] **Step 1: Implement CLI**

```typescript
// bin/teleclaude.ts
#!/usr/bin/env node
import { PairingManager } from '../src/gateway/pairing.js';
import { loadConfig } from '../src/config.js';

const args = process.argv.slice(2);
const command = args[0];

if (!command || command === 'help') {
  console.log(`
TeleClaude CLI

Commands:
  start    Start the TeleClaude bot
  pair     Generate a pairing code for Telegram
  unpair   Remove current pairing
  status   Show bot status
  help     Show this help

Usage:
  teleclaude start     # Start the bot
  teleclaude pair      # Generate pairing code
`);
  process.exit(0);
}

if (command === 'start') {
  // Import and run main
  import('../src/index.js');
} else if (command === 'pair') {
  const config = loadConfig();
  const pairing = new PairingManager(config.security.dataDir, config.security.pairingTTL);
  const code = pairing.generateCode();
  const ttlMinutes = Math.floor(config.security.pairingTTL / 60);
  console.log(`\nPairing code: ${code}`);
  console.log(`Expires in ${ttlMinutes} minutes.`);
  console.log(`\nSend /pair ${code} to your Telegram bot.\n`);
} else if (command === 'unpair') {
  const config = loadConfig();
  const pairing = new PairingManager(config.security.dataDir, config.security.pairingTTL);
  pairing.unpair();
  console.log('Unpaired successfully.');
} else {
  console.error(`Unknown command: ${command}. Run 'teleclaude help' for usage.`);
  process.exit(1);
}
```

- [ ] **Step 2: Add bin field and scripts to package.json**

Add to `package.json`:
```json
{
  "type": "module",
  "bin": { "teleclaude": "./dist/bin/teleclaude.js" },
  "scripts": {
    "build": "tsup src/index.ts bin/teleclaude.ts --format esm --dts",
    "dev": "tsx bin/teleclaude.ts start",
    "test": "vitest run",
    "test:watch": "vitest",
    "test:coverage": "vitest run --coverage",
    "lint": "tsc --noEmit"
  }
}
```

- [ ] **Step 3: Install tsx for dev**

```bash
pnpm add -D tsx pino-pretty
```

- [ ] **Step 4: Verify build passes**

```bash
pnpm lint
```

Expected: No errors

- [ ] **Step 5: Commit**

```bash
git add bin/teleclaude.ts package.json
git commit -m "feat: add CLI entry point and build scripts"
```

### Task 16: Build Verification + Final Integration Test

- [ ] **Step 1: Run all tests**

```bash
pnpm test
```

Expected: All tests pass

- [ ] **Step 2: Run type check**

```bash
pnpm lint
```

Expected: No type errors

- [ ] **Step 3: Run test coverage**

```bash
pnpm test:coverage
```

Expected: ≥80% coverage

- [ ] **Step 4: Final commit**

```bash
git add -A
git commit -m "chore: verify full build and test suite"
```
