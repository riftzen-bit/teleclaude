# /model and /thinking Commands Implementation Plan

> **For agentic workers:** REQUIRED: Use superpowers:subagent-driven-development (if subagents available) or superpowers:executing-plans to implement this plan. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let users change Claude model and thinking effort globally and persistently via `/model` and `/thinking` Telegram commands.

**Architecture:** New `SettingsManager` class persists model/effort to `settings.json`. `SessionManager` reads settings via getter functions at spawn time (not cached). Changing a setting kills the chat session so it respawns with new values.

**Tech Stack:** TypeScript, Vitest, node:fs

**Spec:** `docs/superpowers/specs/2026-03-12-model-thinking-commands-design.md`

---

## File Structure

| File | Role |
|---|---|
| `src/gateway/settings.ts` | **NEW** — `SettingsManager` class: load/save/validate model+effort |
| `src/gateway/commands.ts` | Add `'thinking'` to `VALID_COMMANDS` |
| `src/core/session-manager.ts` | Replace `defaultModel` with `getModel()`/`getEffortArgs()` getters |
| `src/gateway/gateway.ts` | Fix `/model`, add `/thinking`, accept `SettingsManager` as 4th param |
| `src/index.ts` | Wire `SettingsManager` into `SessionManager` and `Gateway` |
| `tests/unit/gateway/settings.test.ts` | **NEW** — SettingsManager unit tests |
| `tests/unit/gateway/commands.test.ts` | Add `'thinking'` to valid commands list |
| `tests/unit/core/session-manager.test.ts` | Update to use getter pattern |
| `tests/unit/gateway/gateway.test.ts` | Add mock SettingsManager, test `/model` and `/thinking` |
| `tests/integration/full-flow.test.ts` | Update `buildStack()` for new interfaces |

---

## Chunk 1: SettingsManager + commands.ts

### Task 1: SettingsManager — persistence and defaults

**Files:**
- Create: `src/gateway/settings.ts`
- Create: `tests/unit/gateway/settings.test.ts`

- [ ] **Step 1: Write the failing tests**

```typescript
// tests/unit/gateway/settings.test.ts
import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as fs from 'node:fs';
import { SettingsManager } from '../../../src/gateway/settings.js';

vi.mock('node:fs');

describe('SettingsManager', () => {
  const dataDir = '/tmp/test-teleclaude';

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(fs.existsSync).mockReturnValue(false);
    vi.mocked(fs.mkdirSync).mockReturnValue(undefined);
    vi.mocked(fs.writeFileSync).mockReturnValue(undefined);
  });

  it('should return default model when no settings file exists', () => {
    const settings = new SettingsManager(dataDir, 'sonnet');
    expect(settings.getModel()).toBe('sonnet');
  });

  it('should return null effort by default (no --effort flag)', () => {
    const settings = new SettingsManager(dataDir, 'sonnet');
    expect(settings.getEffort()).toBeNull();
  });

  it('should return empty array from getEffortArgs when effort is null', () => {
    const settings = new SettingsManager(dataDir, 'sonnet');
    expect(settings.getEffortArgs()).toEqual([]);
  });

  it('should load model from settings file', () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({ model: 'opus', effort: null }));
    const settings = new SettingsManager(dataDir, 'sonnet');
    expect(settings.getModel()).toBe('opus');
  });

  it('should load effort from settings file', () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({ model: 'sonnet', effort: 'max' }));
    const settings = new SettingsManager(dataDir, 'sonnet');
    expect(settings.getEffort()).toBe('max');
    expect(settings.getEffortArgs()).toEqual(['--effort', 'max']);
  });

  it('should persist model to settings file', () => {
    const settings = new SettingsManager(dataDir, 'sonnet');
    settings.setModel('opus');
    expect(settings.getModel()).toBe('opus');
    expect(fs.writeFileSync).toHaveBeenCalledWith(
      expect.stringContaining('settings.json'),
      expect.stringContaining('"model":"opus"'),
      { encoding: 'utf-8', mode: 0o600 },
    );
  });

  it('should persist effort to settings file', () => {
    const settings = new SettingsManager(dataDir, 'sonnet');
    settings.setEffort('high');
    expect(settings.getEffort()).toBe('high');
    expect(fs.writeFileSync).toHaveBeenCalledWith(
      expect.stringContaining('settings.json'),
      expect.stringContaining('"effort":"high"'),
      { encoding: 'utf-8', mode: 0o600 },
    );
  });

  it('should reject empty model name', () => {
    const settings = new SettingsManager(dataDir, 'sonnet');
    expect(() => settings.setModel('')).toThrow();
  });

  it('should reject invalid effort level', () => {
    const settings = new SettingsManager(dataDir, 'sonnet');
    expect(() => settings.setEffort('ultra')).toThrow();
  });

  it('should accept all valid effort levels', () => {
    const settings = new SettingsManager(dataDir, 'sonnet');
    for (const level of ['low', 'medium', 'high', 'max']) {
      settings.setEffort(level);
      expect(settings.getEffort()).toBe(level);
    }
  });

  it('should accept any non-empty string as model', () => {
    const settings = new SettingsManager(dataDir, 'sonnet');
    settings.setModel('claude-sonnet-4-20250514');
    expect(settings.getModel()).toBe('claude-sonnet-4-20250514');
  });

  it('should fall back to default model if settings file is corrupt', () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue('not json');
    const settings = new SettingsManager(dataDir, 'sonnet');
    expect(settings.getModel()).toBe('sonnet');
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/unit/gateway/settings.test.ts`
Expected: FAIL — module `../../../src/gateway/settings.js` not found

- [ ] **Step 3: Write minimal SettingsManager implementation**

```typescript
// src/gateway/settings.ts
import * as fs from 'node:fs';
import * as path from 'node:path';

const VALID_EFFORTS = new Set(['low', 'medium', 'high', 'max']);

interface AppSettings {
  model: string;
  effort: string | null;
}

export class SettingsManager {
  private model: string;
  private effort: string | null;
  private filePath: string;
  private dataDir: string;

  constructor(dataDir: string, defaultModel: string) {
    this.dataDir = dataDir;
    this.filePath = path.join(dataDir, 'settings.json');
    this.model = defaultModel;
    this.effort = null;
    this.load();
  }

  getModel(): string {
    return this.model;
  }

  getEffort(): string | null {
    return this.effort;
  }

  getEffortArgs(): string[] {
    return this.effort ? ['--effort', this.effort] : [];
  }

  setModel(model: string): void {
    if (!model || typeof model !== 'string') {
      throw new Error('Model name must be a non-empty string');
    }
    this.model = model.trim();
    this.save();
  }

  setEffort(effort: string): void {
    if (!VALID_EFFORTS.has(effort)) {
      throw new Error(`Invalid effort level: ${effort}. Must be one of: ${[...VALID_EFFORTS].join(', ')}`);
    }
    this.effort = effort;
    this.save();
  }

  private load(): void {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const raw = fs.readFileSync(this.filePath, 'utf-8');
      const parsed: AppSettings = JSON.parse(raw);
      if (parsed.model && typeof parsed.model === 'string') {
        this.model = parsed.model;
      }
      if (parsed.effort && VALID_EFFORTS.has(parsed.effort)) {
        this.effort = parsed.effort;
      }
    } catch {
      // Corrupt file — use defaults
    }
  }

  private save(): void {
    if (!fs.existsSync(this.dataDir)) {
      fs.mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    }
    const data: AppSettings = { model: this.model, effort: this.effort };
    fs.writeFileSync(this.filePath, JSON.stringify(data), { encoding: 'utf-8', mode: 0o600 });
  }
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/unit/gateway/settings.test.ts`
Expected: 12 tests PASS

- [ ] **Step 5: Commit**

```bash
git add src/gateway/settings.ts tests/unit/gateway/settings.test.ts
git commit -m "feat: add SettingsManager for persistent model/effort settings"
```

---

### Task 2: Add 'thinking' to VALID_COMMANDS

**Files:**
- Modify: `src/gateway/commands.ts:3-8`
- Modify: `tests/unit/gateway/commands.test.ts:51-57`

- [ ] **Step 1: Update the valid commands test**

In `tests/unit/gateway/commands.test.ts`, update the test at line 51:

```typescript
  it('should recognize all valid commands', () => {
    const validCommands = ['start', 'pair', 'unpair', 'new', 'sessions', 'switch', 'stop', 'kill', 'compact', 'model', 'thinking', 'status', 'help'];
    for (const name of validCommands) {
      const cmd = parseCommand(`/${name}`);
      expect(cmd?.command).toBe(name);
    }
  });
```

Add a new test after line 62:

```typescript
  it('should parse /thinking with level', () => {
    const cmd = parseCommand('/thinking max');
    expect(cmd).toEqual({ command: 'thinking', args: ['max'] });
  });
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/unit/gateway/commands.test.ts`
Expected: FAIL — `/thinking` returns null because `'thinking'` not in VALID_COMMANDS

- [ ] **Step 3: Add 'thinking' to VALID_COMMANDS**

In `src/gateway/commands.ts`, change the VALID_COMMANDS set:

```typescript
const VALID_COMMANDS = new Set([
  'start', 'pair', 'unpair', 'setup',
  'new', 'sessions', 'switch',
  'stop', 'kill', 'compact',
  'model', 'thinking', 'status', 'help',
]);
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/unit/gateway/commands.test.ts`
Expected: All tests PASS

- [ ] **Step 5: Commit**

```bash
git add src/gateway/commands.ts tests/unit/gateway/commands.test.ts
git commit -m "feat: add 'thinking' to valid commands list"
```

---

## Chunk 2: SessionManager getter pattern

### Task 3: Replace defaultModel with getModel/getEffortArgs getters

**Files:**
- Modify: `src/core/session-manager.ts:7-13,31-43,67-84`
- Modify: `tests/unit/core/session-manager.test.ts:35-39`

- [ ] **Step 1: Update SessionManager tests for getter pattern**

In `tests/unit/core/session-manager.test.ts`:

First, update MockSession (line 17-23) to capture `extraArgs`:
```typescript
    constructor(opts: any) {
      super();
      this.id = opts.id;
      this.cwd = opts.cwd;
      this.model = opts.model;
      this.permissionMode = opts.permissionMode ?? 'default';
      this.extraArgs = opts.extraArgs ?? [];
    }
```
Also add `extraArgs: string[];` to the MockSession class fields (after `permissionMode`).

Then update the `beforeEach` at line 38-40. Replace line 39:
```typescript
    manager = new SessionManager({ maxSessions: 3, getModel: () => 'sonnet', getEffortArgs: () => [] });
```

Add these new tests inside the `describe('SessionManager')` block, after the existing tests (before the `describe('Chat Session')` block):

```typescript
  it('should use getModel() at session creation time', () => {
    let currentModel = 'sonnet';
    const dynamicManager = new SessionManager({
      maxSessions: 3,
      getModel: () => currentModel,
      getEffortArgs: () => [],
    });

    dynamicManager.createSession('/tmp/a');
    const first = dynamicManager.listSessions()[0];
    expect(first.model).toBe('sonnet');

    currentModel = 'opus';
    dynamicManager.createSession('/tmp/b');
    const sessions = dynamicManager.listSessions();
    expect(sessions[1].model).toBe('opus');
  });

  it('should merge config extraArgs with effort args for code sessions', () => {
    const mgr = new SessionManager({
      maxSessions: 3,
      getModel: () => 'sonnet',
      getEffortArgs: () => ['--effort', 'max'],
      extraArgs: ['--verbose'],
    });
    const session = mgr.createSession('/tmp/a') as any;
    expect(session.extraArgs).toEqual(['--verbose', '--effort', 'max']);
  });

  it('should pass only effort args to chat sessions (no config extraArgs)', () => {
    const mgr = new SessionManager({
      maxSessions: 3,
      getModel: () => 'sonnet',
      getEffortArgs: () => ['--effort', 'high'],
      extraArgs: ['--verbose'],
    });
    const chat = mgr.createChatSession() as any;
    expect(chat.extraArgs).toEqual(['--effort', 'high']);
  });
```

Also update the `maxSessions: 1` test at line 617 in `full-flow.test.ts` later (Task 5).

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/unit/core/session-manager.test.ts`
Expected: FAIL — `getModel` is not a valid property of `SessionManagerOptions`

- [ ] **Step 3: Update SessionManagerOptions and implementation**

In `src/core/session-manager.ts`, replace the interface and update `createSession`/`createChatSession`:

Replace lines 7-13:
```typescript
export interface SessionManagerOptions {
  maxSessions: number;
  getModel: () => string;
  getEffortArgs: () => string[];
  permissionMode?: string;
  extraArgs?: string[];
  chatSystemPrompt?: string;
}
```

In `createSession` (line 40), replace:
```typescript
      model: model ?? this.options.defaultModel,
      permissionMode: this.options.permissionMode,
      extraArgs: this.options.extraArgs,
```
with:
```typescript
      model: model ?? this.options.getModel(),
      permissionMode: this.options.permissionMode,
      extraArgs: [...(this.options.extraArgs ?? []), ...this.options.getEffortArgs()],
```

In `createChatSession` (line 79), replace:
```typescript
      model: this.options.defaultModel,
```
with:
```typescript
      model: this.options.getModel(),
```

And add effort args to chat session too. After line 83 (`systemPrompt: customPrompt ?? this.options.chatSystemPrompt,`), the Session constructor call should also include merged extraArgs. But chat sessions currently don't pass extraArgs. Add it:

Replace the Session constructor call in `createChatSession` (lines 76-84):
```typescript
    const session = new Session({
      id,
      cwd: os.homedir(),
      model: this.options.getModel(),
      // Always 'default' — chat bot needs Read/Write/Bash to manage memory files.
      // Intentionally ignores config permissionMode. Single-owner trust model.
      permissionMode: 'default',
      systemPrompt: customPrompt ?? this.options.chatSystemPrompt,
      extraArgs: this.options.getEffortArgs(),
    });
```

Note: Chat sessions only get effort args, not config-level extraArgs (those are for code sessions only, e.g. `--verbose`).

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/unit/core/session-manager.test.ts`
Expected: All tests PASS

- [ ] **Step 5: Verify unit tests pass (DO NOT commit yet — index.ts and gateway.ts still reference old interface)**

Run: `npx vitest run tests/unit/core/session-manager.test.ts`
Expected: PASS (this test file is self-contained with its own mock)

Note: `npx tsc --noEmit` will FAIL at this point because `index.ts` and `gateway.ts` still use `defaultModel` and 3-arg Gateway constructor. This is expected — Tasks 3, 4, and 5 are committed together as one atomic change.

---

## Chunk 3: Gateway /model and /thinking commands

### Task 4: Fix /model and add /thinking in Gateway

**Files:**
- Modify: `src/gateway/gateway.ts:1-19,155-212`
- Modify: `tests/unit/gateway/gateway.test.ts:6-41,110-115`

- [ ] **Step 1: Add mock SettingsManager and update existing Gateway tests**

In `tests/unit/gateway/gateway.test.ts`, add a mock settings manager after `mockUserProfile` (after line 34):

```typescript
const mockSettings = {
  getModel: vi.fn().mockReturnValue('sonnet'),
  getEffort: vi.fn().mockReturnValue(null),
  getEffortArgs: vi.fn().mockReturnValue([]),
  setModel: vi.fn(),
  setEffort: vi.fn(),
};
```

Update the Gateway constructor at line 41:
```typescript
    gateway = new Gateway(mockSessionManager as any, mockPairing as any, mockUserProfile as any, mockSettings as any);
```

Update the `/help` test (around line 110) to also check for `/thinking`:
```typescript
  it('should handle /help command', async () => {
    const result = await gateway.handleMessage(123, '/help');
    expect(result.type).toBe('text');
    expect(result.content).toContain('/new');
    expect(result.content).toContain('/stop');
    expect(result.content).toContain('/thinking');
  });
```

Add new tests at the end of the describe block:

```typescript
  describe('/model command', () => {
    it('should show current model when no args', async () => {
      mockSettings.getModel.mockReturnValue('sonnet');
      const result = await gateway.handleMessage(123, '/model');
      expect(result.type).toBe('text');
      expect(result.content).toContain('sonnet');
    });

    it('should change model and kill chat session', async () => {
      const chatSession = { id: 100, kill: vi.fn(), sendPrompt: vi.fn() };
      mockSessionManager.getChatSession.mockReturnValue(chatSession);
      const result = await gateway.handleMessage(123, '/model opus');
      expect(mockSettings.setModel).toHaveBeenCalledWith('opus');
      expect(chatSession.kill).toHaveBeenCalled();
      expect(result.type).toBe('text');
      expect(result.content).toContain('opus');
    });

    it('should handle model change when no chat session exists', async () => {
      mockSessionManager.getChatSession.mockReturnValue(null);
      const result = await gateway.handleMessage(123, '/model haiku');
      expect(mockSettings.setModel).toHaveBeenCalledWith('haiku');
      expect(result.type).toBe('text');
    });
  });

  describe('/thinking command', () => {
    it('should show current thinking when no args', async () => {
      mockSettings.getEffort.mockReturnValue('high');
      const result = await gateway.handleMessage(123, '/thinking');
      expect(result.type).toBe('text');
      expect(result.content).toContain('high');
    });

    it('should show "default" when effort is null', async () => {
      mockSettings.getEffort.mockReturnValue(null);
      const result = await gateway.handleMessage(123, '/thinking');
      expect(result.type).toBe('text');
      expect(result.content).toContain('default');
    });

    it('should change thinking and kill chat session', async () => {
      const chatSession = { id: 100, kill: vi.fn(), sendPrompt: vi.fn() };
      mockSessionManager.getChatSession.mockReturnValue(chatSession);
      const result = await gateway.handleMessage(123, '/thinking max');
      expect(mockSettings.setEffort).toHaveBeenCalledWith('max');
      expect(chatSession.kill).toHaveBeenCalled();
      expect(result.type).toBe('text');
      expect(result.content).toContain('max');
    });

    it('should reject invalid thinking level', async () => {
      mockSettings.setEffort.mockImplementation(() => { throw new Error('Invalid effort level'); });
      const result = await gateway.handleMessage(123, '/thinking ultra');
      expect(result.type).toBe('error');
      expect(result.content).toContain('Invalid');
    });

    it('should handle thinking change when no chat session exists', async () => {
      mockSessionManager.getChatSession.mockReturnValue(null);
      const result = await gateway.handleMessage(123, '/thinking high');
      expect(mockSettings.setEffort).toHaveBeenCalledWith('high');
      expect(result.type).toBe('text');
    });
  });
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/unit/gateway/gateway.test.ts`
Expected: FAIL — Gateway constructor expects 3 args, not 4; `/thinking` not handled

- [ ] **Step 3: Update Gateway to accept SettingsManager and handle commands**

In `src/gateway/gateway.ts`:

Add import for SettingsManager type:
```typescript
import type { SettingsManager } from './settings.js';
```

Update constructor (lines 14-19):
```typescript
export class Gateway {
  constructor(
    private sessionManager: SessionManager,
    private pairing: PairingManager,
    private userProfile: UserProfileManager,
    private settings: SettingsManager,
  ) {}
```

Replace the `case 'model'` block (lines 155-158):
```typescript
      case 'model': {
        if (!args[0]) {
          return { type: 'text', sessionId: 0, content: `Current model: ${this.settings.getModel()}` };
        }
        try {
          this.settings.setModel(args[0]);
        } catch (err: unknown) {
          return { type: 'error', sessionId: 0, content: err instanceof Error ? err.message : String(err) };
        }
        const existingChat = this.sessionManager.getChatSession();
        if (existingChat) existingChat.kill();
        return { type: 'text', sessionId: 0, content: `Model changed to ${args[0]}. Chat session will restart with new model.` };
      }
```

Add `case 'thinking'` before `case 'status'` (before line 160):
```typescript
      case 'thinking': {
        if (!args[0]) {
          const current = this.settings.getEffort();
          return { type: 'text', sessionId: 0, content: `Current thinking: ${current ?? 'default'}` };
        }
        try {
          this.settings.setEffort(args[0]);
        } catch (err: unknown) {
          return { type: 'error', sessionId: 0, content: err instanceof Error ? err.message : String(err) };
        }
        const existingChat = this.sessionManager.getChatSession();
        if (existingChat) existingChat.kill();
        return { type: 'text', sessionId: 0, content: `Thinking set to ${args[0]}. Chat session will restart with new setting.` };
      }
```

Update help text (around line 205). Replace the `/model` line and add `/thinking`:
```typescript
            '/model [name] - Show or set model (sonnet, opus, haiku, etc.)',
            '/thinking [level] - Show or set thinking (low, medium, high, max)',
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/unit/gateway/gateway.test.ts`
Expected: All tests PASS

- [ ] **Step 5: Verify unit tests pass (DO NOT commit yet — part of atomic commit with Tasks 3 and 5)**

Run: `npx vitest run tests/unit/gateway/gateway.test.ts`
Expected: PASS

---

## Chunk 4: Startup wiring + integration tests + atomic commit

### Task 5: Wire SettingsManager in index.ts, update integration tests, and commit all changes

**Files:**
- Modify: `src/index.ts:1-32`
- Modify: `tests/integration/full-flow.test.ts:97-107,741-757`

- [ ] **Step 1: Update integration test buildStack() and /model tests**

In `tests/integration/full-flow.test.ts`:

Add import for SettingsManager after line 88:
```typescript
import { SettingsManager } from '../../src/gateway/settings.js';
```

Update `buildStack()` (lines 97-107) — **important:** wire `getModel`/`getEffortArgs` through `settings` so model/effort changes propagate to new sessions:
```typescript
function buildStack() {
  const settings = new SettingsManager(DATA_DIR, 'sonnet');
  const sessionManager = new SessionManager({
    maxSessions: 3,
    getModel: () => settings.getModel(),
    getEffortArgs: () => settings.getEffortArgs(),
    permissionMode: 'default',
  });
  const pairing = new PairingManager(DATA_DIR, 300);
  const userProfile = new UserProfileManager(DATA_DIR, DATA_DIR + '/memories');
  const gateway = new Gateway(sessionManager, pairing, userProfile, settings);
  return { sessionManager, pairing, userProfile, settings, gateway };
}
```

Update the `maxSessions: 1` test (around line 617):
```typescript
    it('max sessions limit prevents creating more sessions than allowed', async () => {
      const settings = new SettingsManager(DATA_DIR, 'sonnet');
      const sessionManager = new SessionManager({ maxSessions: 1, getModel: () => settings.getModel(), getEffortArgs: () => settings.getEffortArgs() });
      const pairing = new PairingManager(DATA_DIR, 300);
      const userProfile = new UserProfileManager(DATA_DIR, DATA_DIR + '/memories');
      const gateway = new Gateway(sessionManager, pairing, userProfile, settings);
      doPairing(pairing, USER_ID);

      await gateway.handleMessage(USER_ID, '/new /tmp/alpha');

      const result = await gateway.handleMessage(USER_ID, '/new /tmp/beta');
      expect(result.type).toBe('error');
      expect(result.content).toContain('Maximum sessions');
    });
```

Replace the two existing `/model` tests (around lines 741-757) with updated ones:
```typescript
    it('/model with no args shows current model', async () => {
      const { pairing, gateway } = buildStack();
      doPairing(pairing, USER_ID);

      const result = await gateway.handleMessage(USER_ID, '/model');
      expect(result.type).toBe('text');
      expect(result.content).toContain('sonnet');
    });

    it('/model with arg changes model and confirms', async () => {
      const { pairing, gateway, settings } = buildStack();
      doPairing(pairing, USER_ID);

      const result = await gateway.handleMessage(USER_ID, '/model opus');
      expect(result.type).toBe('text');
      expect(result.content).toContain('opus');
      expect(settings.getModel()).toBe('opus');
    });
```

Add new `/thinking` integration tests in the same section:
```typescript
    it('/thinking with no args shows current thinking', async () => {
      const { pairing, gateway } = buildStack();
      doPairing(pairing, USER_ID);

      const result = await gateway.handleMessage(USER_ID, '/thinking');
      expect(result.type).toBe('text');
      expect(result.content).toContain('default');
    });

    it('/thinking max sets effort and confirms', async () => {
      const { pairing, gateway, settings } = buildStack();
      doPairing(pairing, USER_ID);

      const result = await gateway.handleMessage(USER_ID, '/thinking max');
      expect(result.type).toBe('text');
      expect(result.content).toContain('max');
      expect(settings.getEffort()).toBe('max');
    });

    it('/thinking invalid returns error', async () => {
      const { pairing, gateway } = buildStack();
      doPairing(pairing, USER_ID);

      const result = await gateway.handleMessage(USER_ID, '/thinking ultra');
      expect(result.type).toBe('error');
      expect(result.content).toContain('Invalid');
    });

    it('/model change is reflected in next session spawn args', async () => {
      const { pairing, gateway } = buildStack();
      doPairing(pairing, USER_ID);

      await gateway.handleMessage(USER_ID, '/model opus');
      await gateway.handleMessage(USER_ID, '/new /tmp/project');

      const { spawn } = await import('node:child_process');
      expect(spawn).toHaveBeenCalledWith(
        'claude',
        expect.arrayContaining(['--model', 'opus']),
        expect.any(Object),
      );
    });

    it('/thinking change is reflected in next session spawn args', async () => {
      const { pairing, gateway } = buildStack();
      doPairing(pairing, USER_ID);

      await gateway.handleMessage(USER_ID, '/thinking max');
      await gateway.handleMessage(USER_ID, '/new /tmp/project');

      const { spawn } = await import('node:child_process');
      expect(spawn).toHaveBeenCalledWith(
        'claude',
        expect.arrayContaining(['--effort', 'max']),
        expect.any(Object),
      );
    });
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/integration/full-flow.test.ts`
Expected: FAIL — `buildStack()` uses old `defaultModel` interface, Gateway expects 4 args

- [ ] **Step 3: Update index.ts startup wiring**

In `src/index.ts`, add import:
```typescript
import { SettingsManager } from './gateway/settings.js';
```

Replace lines 22-28:
```typescript
  const settings = new SettingsManager(config.security.dataDir, config.claude.defaultModel);

  const sessionManager = new SessionManager({
    maxSessions: config.claude.maxSessions,
    getModel: () => settings.getModel(),
    getEffortArgs: () => settings.getEffortArgs(),
    permissionMode: config.claude.permissionMode,
    extraArgs: config.claude.extraArgs,
    chatSystemPrompt: buildDefaultChatPrompt(memoriesDir),
  });
```

Update line 32 to pass settings to Gateway:
```typescript
  const gateway = new Gateway(sessionManager, pairing, userProfile, settings);
```

- [ ] **Step 4: Run all tests to verify they pass**

Run: `npx vitest run`
Expected: All tests PASS

- [ ] **Step 5: Run build and type check**

Run: `npx tsc --noEmit && npx vitest run`
Expected: No type errors, all tests pass

- [ ] **Step 6: Commit all changes from Tasks 3, 4, and 5 atomically**

Tasks 3-5 are committed together because Task 3 (removing `defaultModel`) breaks compilation until Task 4 (Gateway 4th param) and Task 5 (index.ts wiring) are also applied.

```bash
git add src/core/session-manager.ts tests/unit/core/session-manager.test.ts \
        src/gateway/gateway.ts tests/unit/gateway/gateway.test.ts \
        src/index.ts tests/integration/full-flow.test.ts
git commit -m "feat: add /model and /thinking commands with persistent settings

- Replace SessionManager.defaultModel with getModel/getEffortArgs getters
- Fix /model command to persist and apply model globally
- Add /thinking command for effort level (low/medium/high/max)
- Wire SettingsManager in Gateway and index.ts
- Kill chat session on setting change (respawn picks up new values)"
```

---

## Final verification

- [ ] **Run full test suite**

```bash
npx tsc --noEmit && npx vitest run
```

Expected: All tests pass, no type errors.

- [ ] **Dispatch code-reviewer agent**

Review all changed files against the spec.

- [ ] **Dispatch security-reviewer agent**

Check for: file permission on settings.json (0o600), no secrets logged, input validation.
