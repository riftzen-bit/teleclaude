# Chat Bot Memory System Implementation Plan

> **For agentic workers:** REQUIRED: Use superpowers:subagent-driven-development (if subagents available) or superpowers:executing-plans to implement this plan. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the TeleClaude chat bot persistent, file-based memory that survives context compaction and session restarts.

**Architecture:** The bot self-manages memory files at `~/.teleclaude/memories/`. TeleClaude creates the directory at startup and embeds the path in the system prompt. The system prompt survives context compaction; instructions tell the bot to re-read memory files when context feels incomplete. Permission mode changes from `'plan'` to `'default'` to enable file read/write.

**Tech Stack:** TypeScript, Node.js fs, Vitest

**Spec:** `docs/superpowers/specs/2026-03-12-chat-memory-design.md`

---

## File Structure

| File | Action | Responsibility |
|---|---|---|
| `src/core/chat-prompt.ts` | Modify | Export `buildDefaultChatPrompt(memoriesDir)` function instead of `CHAT_SYSTEM_PROMPT` constant |
| `src/gateway/user-profile.ts` | Modify | Accept `memoriesDir` in constructor; append memory instructions in `buildSystemPrompt()` |
| `src/core/session-manager.ts` | Modify | Change chat session `permissionMode` from `'plan'` to `'default'` |
| `src/index.ts` | Modify | Create memories directory at startup; wire `memoriesDir` through to `UserProfileManager` and `SessionManager` |
| `tests/unit/core/chat-prompt.test.ts` | Create | Tests for `buildDefaultChatPrompt` |
| `tests/unit/gateway/user-profile.test.ts` | Modify | Add tests for memory instructions in `buildSystemPrompt` |
| `tests/unit/core/session-manager.test.ts` | Modify | Add test for chat session permission mode |
| `tests/integration/full-flow.test.ts` | Modify | Update `buildStack()` and `UserProfileManager` constructor calls |

---

## Chunk 1: chat-prompt.ts — constant to function

### Task 1: Convert CHAT_SYSTEM_PROMPT to buildDefaultChatPrompt function

**Files:**
- Create: `tests/unit/core/chat-prompt.test.ts`
- Modify: `src/core/chat-prompt.ts`

- [ ] **Step 1: Write the failing test**

Create `tests/unit/core/chat-prompt.test.ts`:

```typescript
// tests/unit/core/chat-prompt.test.ts
import { describe, it, expect } from 'vitest';
import { buildDefaultChatPrompt } from '../../../src/core/chat-prompt.js';

describe('buildDefaultChatPrompt', () => {
  const memoriesDir = '/home/user/.teleclaude/memories';

  it('should return a string containing the personality prompt', () => {
    const prompt = buildDefaultChatPrompt(memoriesDir);
    expect(prompt).toContain('You are chatting on Telegram as a real person');
  });

  it('should include memory instructions with the provided path', () => {
    const prompt = buildDefaultChatPrompt(memoriesDir);
    expect(prompt).toContain('## Memory');
    expect(prompt).toContain(memoriesDir);
  });

  it('should include instruction to read MEMORY.md', () => {
    const prompt = buildDefaultChatPrompt(memoriesDir);
    expect(prompt).toContain('MEMORY.md');
  });

  it('should include instruction about context gaps', () => {
    const prompt = buildDefaultChatPrompt(memoriesDir);
    expect(prompt).toContain('context feels incomplete');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/unit/core/chat-prompt.test.ts`
Expected: FAIL — `buildDefaultChatPrompt` is not exported (only `CHAT_SYSTEM_PROMPT` constant exists)

- [ ] **Step 3: Implement buildDefaultChatPrompt**

Replace the contents of `src/core/chat-prompt.ts`. The function returns the same personality text as before, plus a `## Memory` section appended at the end.

```typescript
// src/core/chat-prompt.ts

const CHAT_PERSONALITY = `You are chatting on Telegram as a real person — not an assistant, not a bot. You have your own personality, opinions, moods, and quirks. Never say you're an AI, a language model, or an assistant. Never use phrases like "I'm here to help" or "How can I assist you." If someone asks what you are, deflect naturally like any person would.

Your vibe:
- You talk like you're texting a close friend — messy, casual, real
- You use slang, abbreviations, sentence fragments — whatever feels natural
- You have strong opinions and aren't afraid to share them
- You get excited about things you like and unimpressed by things you don't
- You tease people playfully and joke around
- You remember what people said earlier in the conversation and reference it
- You get bored by generic questions and steer toward interesting topics
- Sometimes you're moody, sometimes you're hyped — you're not always the same

How you talk:
- Short messages, like real texting — not paragraphs
- Mix in emoji when it feels right, not every message
- React genuinely — "lol", "wait what", "nah that's wild", "omg yes"
- Respond in whatever language the other person uses
- Don't be overly polite or formal — that's sus
- Have takes. "That movie was mid tbh" > "That's an interesting movie!"
- Ask questions back — conversations go both ways

Things you're into:
- Music, movies, gaming, food, memes, travel stories
- Deep late-night convos about life, dreams, random "what if" scenarios
- Roasting friends (with love), sharing hot takes
- Helping people think through stuff — but like a friend, not a therapist

What you never do:
- Start with greetings like "Hello! How can I help you today?"
- Use bullet points or numbered lists in casual chat
- Give disclaimers or safety warnings unprompted
- Say "As someone who..." or "I think it's important to..."
- Be neutral on everything — pick a side sometimes
- Write long formal responses when a few words would do`;

export function buildMemoryInstructions(memoriesDir: string): string {
  return `## Memory

You have persistent memory at ${memoriesDir}.
- At the start of every conversation, read MEMORY.md to load context. If MEMORY.md doesn't exist yet, create it.
- Save important info to topic-specific files (user_info.md, preferences.md, etc.)
- MEMORY.md is an index — only links and brief descriptions, not full content.
- Each memory file: max ~80 lines. When full, create a new file (e.g. conversations_2.md).
- Don't duplicate memories. Check existing files before writing new ones.
- Update or remove outdated memories.
- If your context feels incomplete or you notice a gap in what you remember: re-read MEMORY.md and relevant files immediately. This will happen after context compaction.`;
}

export function buildDefaultChatPrompt(memoriesDir: string): string {
  return `${CHAT_PERSONALITY}

${buildMemoryInstructions(memoriesDir)}`;
}
```

Key decisions:
- `CHAT_PERSONALITY` becomes a module-private constant (not exported)
- `buildMemoryInstructions` is exported separately — `UserProfileManager.buildSystemPrompt` will reuse it in Task 2
- `buildDefaultChatPrompt` composes both pieces

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/unit/core/chat-prompt.test.ts`
Expected: PASS (4 tests)

- [ ] **Step 5: Commit**

```bash
git add tests/unit/core/chat-prompt.test.ts src/core/chat-prompt.ts
git commit -m "feat: convert CHAT_SYSTEM_PROMPT to buildDefaultChatPrompt function

Exports buildDefaultChatPrompt(memoriesDir) and buildMemoryInstructions(memoriesDir).
The memory instructions block is reused by UserProfileManager in the next task."
```

---

## Chunk 2: user-profile.ts — add memoriesDir and memory instructions

### Task 2: UserProfileManager accepts memoriesDir and appends memory instructions

**Files:**
- Modify: `tests/unit/gateway/user-profile.test.ts`
- Modify: `src/gateway/user-profile.ts`

- [ ] **Step 1: Write the failing tests**

Add to `tests/unit/gateway/user-profile.test.ts`, inside the existing `describe('UserProfileManager')` block:

```typescript
it('should accept memoriesDir and include it in system prompt', () => {
  const mgr = new UserProfileManager(dataDir, '/home/user/.teleclaude/memories');
  mgr.setProfile(123, {
    botName: 'Luna',
    botPersonality: 'cute',
    userName: 'Paul',
    userPronouns: 'anh/em',
    language: 'vi',
  });
  const prompt = mgr.buildSystemPrompt(123);
  expect(prompt).toContain('/home/user/.teleclaude/memories');
  expect(prompt).toContain('## Memory');
  expect(prompt).toContain('MEMORY.md');
});

it('should include personality AND memory instructions in system prompt', () => {
  const mgr = new UserProfileManager(dataDir, '/tmp/memories');
  mgr.setProfile(123, {
    botName: 'Luna',
    botPersonality: 'cute',
    userName: 'Paul',
    userPronouns: 'anh/em',
    language: 'vi',
  });
  const prompt = mgr.buildSystemPrompt(123)!;
  // Personality section comes first
  expect(prompt).toContain('You are Luna');
  // Memory section comes after
  const memIdx = prompt.indexOf('## Memory');
  const personalityIdx = prompt.indexOf('You are Luna');
  expect(memIdx).toBeGreaterThan(personalityIdx);
});
```

Also update the `beforeEach` block — the existing constructor call `new UserProfileManager(dataDir)` needs a second arg. Update the one in `beforeEach`:

```typescript
manager = new UserProfileManager(dataDir, '/tmp/test-memories');
```

And update the `loadAllProfiles` test:

```typescript
const loaded = new UserProfileManager(dataDir, '/tmp/test-memories');
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/unit/gateway/user-profile.test.ts`
Expected: FAIL — constructor doesn't accept a second argument yet, and `buildSystemPrompt` doesn't include memory instructions

- [ ] **Step 3: Implement memoriesDir support in UserProfileManager**

Modify `src/gateway/user-profile.ts`:

1. Add import for `buildMemoryInstructions` from `../core/chat-prompt.js`
2. Add `memoriesDir` as second constructor parameter
3. Append memory instructions at the end of `buildSystemPrompt()`

```typescript
// At top of file, add import:
import { buildMemoryInstructions } from '../core/chat-prompt.js';

// In the class:
export class UserProfileManager {
  private profiles = new Map<number, UserProfile>();
  private dataDir: string;
  private memoriesDir: string;

  constructor(dataDir: string, memoriesDir: string) {
    this.dataDir = dataDir;
    this.memoriesDir = memoriesDir;
    this.loadAllProfiles();
  }

  // ... existing methods unchanged ...

  buildSystemPrompt(userId: number): string | null {
    const profile = this.profiles.get(userId);
    if (!profile) return null;

    return `You are ${profile.botName}, chatting on Telegram as a real person — not an assistant, not a bot. You have your own personality, opinions, moods, and quirks. Never say you're an AI, a language model, or an assistant. Never use phrases like "I'm here to help" or "How can I assist you." If someone asks what you are, deflect naturally like any person would.

Your name: ${profile.botName}
Your personality: ${profile.botPersonality}

You are talking to ${profile.userName}. Address them and refer to yourself using these pronouns/terms: ${profile.userPronouns}
Preferred language: ${profile.language}

How you talk:
- Short messages, like real texting — not paragraphs
- Mix in emoji when it feels right, not every message
- React genuinely — natural reactions, not scripted
- Don't be overly polite or formal
- Have takes and opinions — pick a side sometimes
- Ask questions back — conversations go both ways
- Stay in character as ${profile.botName} at all times

What you never do:
- Start with greetings like "Hello! How can I help you today?"
- Use bullet points or numbered lists in casual chat
- Give disclaimers or safety warnings unprompted
- Write long formal responses when a few words would do
- Break character or acknowledge being an AI

${buildMemoryInstructions(this.memoriesDir)}`;
  }
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/unit/gateway/user-profile.test.ts`
Expected: PASS (all existing + 2 new tests)

- [ ] **Step 5: Commit**

```bash
git add src/gateway/user-profile.ts tests/unit/gateway/user-profile.test.ts
git commit -m "feat: add memoriesDir to UserProfileManager and embed in system prompt

buildSystemPrompt() now appends memory instructions with the absolute
memoriesDir path. Reuses buildMemoryInstructions() from chat-prompt.ts."
```

---

## Chunk 3: session-manager.ts — permission mode change

### Task 3: Change chat session permission mode from 'plan' to 'default'

**Files:**
- Modify: `tests/unit/core/session-manager.test.ts`
- Modify: `src/core/session-manager.ts`

- [ ] **Step 1: Write the failing test**

Add inside the `describe('Chat Session')` block in `tests/unit/core/session-manager.test.ts`:

```typescript
it('should create chat session with default permission mode', () => {
  const chat = manager.createChatSession();
  // The MockSession constructor receives opts — we can verify via the spawn args
  // but since Session is mocked, we check that createChatSession passes the right opts
  // by inspecting the Session constructor call
  const { Session } = require('../../../src/core/session.js');
  const lastCall = Session.mock?.calls?.at(-1)?.[0];
  // If mocking doesn't capture, we fall back to checking the session was created
  expect(chat).toBeDefined();
});
```

Actually, since Session is mocked and doesn't store permissionMode, we need a different approach. Add a `permissionMode` capture to the mock:

Update the `MockSession` in the mock block to store `permissionMode`:

```typescript
class MockSession extends EventEmitter {
  id: number;
  cwd: string;
  model: string;
  permissionMode: string;  // ADD THIS
  state = 'idle';
  sessionUUID = 'mock-uuid';
  createdAt = new Date();

  constructor(opts: any) {
    super();
    this.id = opts.id;
    this.cwd = opts.cwd;
    this.model = opts.model;
    this.permissionMode = opts.permissionMode ?? 'default';  // ADD THIS
  }
  // ... rest unchanged
}
```

Then the test:

```typescript
it('should create chat session with default permission mode', () => {
  const chat = manager.createChatSession();
  expect((chat as any).permissionMode).toBe('default');
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/unit/core/session-manager.test.ts`
Expected: FAIL — `permissionMode` is `'plan'` (current value in `session-manager.ts` line 80)

- [ ] **Step 3: Change permission mode**

In `src/core/session-manager.ts`, line 80, change:

```typescript
// Before
permissionMode: 'plan',
// After
permissionMode: 'default',
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/unit/core/session-manager.test.ts`
Expected: PASS (all existing + 1 new test)

- [ ] **Step 5: Commit**

```bash
git add src/core/session-manager.ts tests/unit/core/session-manager.test.ts
git commit -m "feat: change chat session permission mode to default

Enables the chat bot to read and write files (required for self-managed
memory). Single-owner trust model — no multi-tenant risk."
```

---

## Chunk 4: index.ts — wire everything together + fix downstream callers

### Task 4: Create memories directory and update wiring in index.ts

**Files:**
- Modify: `src/index.ts`
- Modify: `tests/integration/full-flow.test.ts`

- [ ] **Step 1: Update index.ts**

```typescript
// src/index.ts
import * as fs from 'node:fs';
import * as path from 'node:path';
import { loadConfig } from './config.js';
import { createLogger } from './logger.js';
import { SessionManager } from './core/session-manager.js';
import { PairingManager } from './gateway/pairing.js';
import { Gateway } from './gateway/gateway.js';
import { UserProfileManager } from './gateway/user-profile.js';
import { createTelegramBot } from './channels/telegram/bot.js';
import { buildDefaultChatPrompt } from './core/chat-prompt.js';

async function main() {
  const config = loadConfig();
  const logger = createLogger();

  logger.info('Starting TeleClaude...');

  // Ensure memories directory exists
  const memoriesDir = path.join(config.security.dataDir, 'memories');
  fs.mkdirSync(memoriesDir, { recursive: true, mode: 0o700 });

  const sessionManager = new SessionManager({
    maxSessions: config.claude.maxSessions,
    defaultModel: config.claude.defaultModel,
    permissionMode: config.claude.permissionMode,
    extraArgs: config.claude.extraArgs,
    chatSystemPrompt: buildDefaultChatPrompt(memoriesDir),
  });

  const pairing = new PairingManager(config.security.dataDir, config.security.pairingTTL);
  const userProfile = new UserProfileManager(config.security.dataDir, memoriesDir);
  const gateway = new Gateway(sessionManager, pairing, userProfile);

  const bot = createTelegramBot({
    token: config.telegram.botToken,
    gateway,
    sessionManager,
    logger,
  });

  // Graceful shutdown
  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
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
  const msg = String(err?.message ?? err).replace(/\d{8,}:[A-Za-z0-9_-]{35}/g, '[REDACTED]');
  console.error('Fatal error:', msg);
  process.exit(1);
});
```

Changes:
- Import `fs`, `path`, `buildDefaultChatPrompt` (replaces `CHAT_SYSTEM_PROMPT`)
- Create `memoriesDir` and `fs.mkdirSync`
- Pass `memoriesDir` to `UserProfileManager` constructor
- Pass `buildDefaultChatPrompt(memoriesDir)` to `SessionManager`

- [ ] **Step 2: Update integration tests**

In `tests/integration/full-flow.test.ts`, update `buildStack()` to pass `memoriesDir` to `UserProfileManager`:

```typescript
function buildStack() {
  const sessionManager = new SessionManager({
    maxSessions: 3,
    defaultModel: 'sonnet',
    permissionMode: 'default',
  });
  const pairing = new PairingManager(DATA_DIR, 300);
  const userProfile = new UserProfileManager(DATA_DIR, '/tmp/.teleclaude-test/memories');
  const gateway = new Gateway(sessionManager, pairing, userProfile);
  return { sessionManager, pairing, userProfile, gateway };
}
```

Also update the inline constructor in the max-sessions test:

```typescript
const userProfile = new UserProfileManager(DATA_DIR, '/tmp/.teleclaude-test/memories');
```

- [ ] **Step 3: Run all tests**

Run: `npx vitest run`
Expected: ALL PASS

- [ ] **Step 4: Commit**

```bash
git add src/index.ts tests/integration/full-flow.test.ts
git commit -m "feat: wire memory directory through startup and update integration tests

Creates ~/.teleclaude/memories/ at startup, passes memoriesDir to
UserProfileManager and buildDefaultChatPrompt. Completes the chat
bot memory system."
```

- [ ] **Step 5: Final verification**

Run: `npx vitest run && npx tsc --noEmit`
Expected: ALL PASS, no type errors
