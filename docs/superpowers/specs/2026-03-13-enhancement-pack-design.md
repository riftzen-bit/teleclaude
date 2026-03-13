# TeleClaude Enhancement Pack - Design Specification

## Overview

Six improvements to make TeleClaude production-ready: permission request UI, crash auto-recovery, message queuing, Telegram API resilience, session labels, and prompt timeout.

## Implementation Order

Features ordered to minimize merge conflicts and manage risk:
1. **E** (Session Labels) — smallest, self-contained
2. **D** (Telegram API Resilience) — new file + wrapping, no conflicts
3. **F** (Prompt Timeout) — timer logic in session
4. **C** (Message Queue) — queue integration in handlers
5. **B** (Auto-Recovery) — recovery logic in session-manager
6. **A** (Permission Request UI) — most complex, requires spike first

Features B-F can ship independently. Feature A requires a spike step and can be deferred if the permission event format proves different than expected.

## Feature A: Permission Request UI

### Problem

When Claude Code requests permission to run a tool (e.g., `bash: rm -rf /tmp`), TeleClaude ignores the event. The user cannot approve or deny — making code sessions nearly useless in non-`acceptEdits` permission modes.

### Solution

Detect permission request events from Claude Code's stream-json output, display them in Telegram with full command details and inline Allow/Deny keyboard, and forward the user's response back to Claude Code's stdin.

### Spike: Discover Permission Event Format

**Before implementing**, run a spike to capture the actual stream-json output from Claude Code when it requests permission:

```bash
echo '{"type":"user","message":{"role":"user","content":"list files in /tmp"}}' | \
  claude -p --output-format stream-json --input-format stream-json --verbose \
  --permission-mode default 2>/dev/null | jq '.'
```

Capture the exact event shape when Claude Code pauses to ask for tool permission. Expected possibilities:
- A `system` event with a specific subtype (e.g., `permission_request`, `tool_use_permission`)
- The process simply pauses after emitting a `tool_use` content block and waits for stdin input

The spike output determines the detection mechanism below. If Claude Code simply pauses after `tool_use` without emitting a dedicated permission event, we'll need to use a heuristic: track when a `tool_use` is emitted but no `result` follows within a timeout window.

### Implementation (pending spike results)

**Detection approach (two possible outcomes):**

**Option 1 — Dedicated permission event exists:**
1. Add `PermissionRequestEvent` to `types.ts` matching the discovered format
2. Add type guard `isPermissionRequestEvent()`
3. `session.ts` — detect the event, set state to `waiting-approval`, emit `'permission-request'`

**Option 2 — No dedicated event (process pauses after tool_use):**
1. `session.ts` — after emitting `tool-use` in `default` permission mode, start a 2s timer
2. If no `result` event arrives within 2s, infer permission is being requested
3. Set state to `waiting-approval`, emit `'permission-request'` with the tool_use details

**Common flow (both options):**
1. `session-manager.ts` — add `'permission-request'` to the forwarded events list (line 50)
2. `handlers.ts` — listen for `'permission-request'`, send Telegram message with tool details + inline keyboard
3. User taps Allow/Deny → callback query → `gateway.handlePermissionResponse()` → sends JSON to stdin:
   ```json
   {"type":"permission_response","permission_response":{"id":"<toolId>","allowed":true}}
   ```
   (This format already exists in `gateway.ts` lines 34-37)

**Display format:**
```
🔐 Permission Request (Session #1)

Tool: Bash
Command: rm -rf /tmp/junk

[✅ Allow]  [❌ Deny]
```

Note: NOT every `tool_use` event requires permission. In `default` mode, many tools (Read, Glob, Grep) are auto-allowed. Only tools that Claude Code actually pauses for should trigger the UI.

**Permission request timeout:**
- Owner: `session.ts` manages a per-request timer
- On `waiting-approval` state, start 300s timer
- On timeout: auto-deny by sending `{"type":"permission_response","permission_response":{"id":"<toolId>","allowed":false}}` to stdin
- Emit `'permission-timeout'` event so handlers can notify user
- If multiple requests pending, each has its own timer tracked by toolId

**Telegram callback_data limit:**
Telegram limits `callback_data` to 64 bytes. Current format: `perm|sessionId|toolId|action`. If toolId is a UUID (36 chars), total could exceed 64 bytes. Mitigation: truncate or hash the toolId and maintain a lookup map in handlers.

**State management:**
- Session state transitions: `busy` → `waiting-approval` (on permission request) → `busy` (after response)
- Multiple permission requests: track pending requests by toolId

**Files modified:**
- `src/core/types.ts` — add PermissionRequestEvent type (after spike)
- `src/core/session.ts` — emit `permission-request` event, manage state
- `src/core/session-manager.ts` — add `permission-request` to forwarded events
- `src/channels/telegram/handlers.ts` — listen for permission-request, render keyboard
- `src/channels/telegram/formatter.ts` — add `formatPermissionRequest()` method

## Feature B: Auto-Recovery After Crash

### Problem

When a Claude Code process crashes (non-zero exit), the session is marked as `crashed` and becomes unusable. User must manually `/kill` and `/new`, losing all context.

### Solution

Auto-respawn crashed **code sessions** using `--resume` flag combined with the original `--session-id <uuid>`. Rate-limit recovery attempts.

Note: **Chat sessions** already have crash handling — they're lazily recreated on next message with crash rate-limiting (`CHAT_CRASH_LIMIT = 3` per 60s in `session-manager.ts`). This feature only adds auto-recovery for code sessions, which lose context on crash.

### Implementation

1. `session.ts` — add `resume: boolean` option to `SessionOptions`:
   - When `resume` is true, add `--resume` flag to spawn args
   - This is **separate** from `--session-id <uuid>` (which is already passed on line 64)
   - Recovery spawn needs both: `--session-id <original-uuid> --resume` to load the existing session

2. `session-manager.ts` — on code session `'crashed'` event:
   - Check recovery attempt count (max 3 per 60s per session, same pattern as chat sessions)
   - If under limit: create new Session with same config + original `sessionUUID` + `resume: true`
   - Replace old session in the sessions map with new one, preserve the same numeric id
   - Re-wire event forwarding for the new session
   - Emit `'recovery-started'` and `'recovery-complete'` or `'recovery-failed'` events
   - If over limit: emit `'recovery-failed'`, leave session in crashed state

3. `handlers.ts` — listen for recovery events, notify user:
   - `'recovery-started'`: "Session #2 crashed, auto-recovering..."
   - `'recovery-complete'`: "Session #2 recovered!"
   - `'recovery-failed'`: "Session #2 failed to recover after 3 attempts. Use /kill and /new."

**Recovery tracking per session:**
```typescript
interface RecoveryState {
  sessionId: number;
  attempts: number[];  // timestamps of recovery attempts
}
// Stored in Map<number, RecoveryState> on SessionManager
// Check: filter attempts within last 60s, if >= 3 then give up
```

**Files modified:**
- `src/core/session.ts` — add `resume` option, add `--resume` flag to spawn args
- `src/core/session-manager.ts` — add recovery logic with rate limiting
- `src/channels/telegram/handlers.ts` — listen for recovery events

## Feature C: Message Queue for Background Sessions

### Problem

When multiple sessions are active, only the active session's output is sent to Telegram. Background session output is silently dropped.

### Solution

Queue output from non-active sessions. When user switches to a session, deliver queued messages.

### Implementation

1. **New file: `src/core/message-queue.ts`**
   ```typescript
   interface QueuedMessage {
     type: 'assistant-text' | 'tool-use' | 'result';  // matches SessionManager event names
     content: string;
     timestamp: Date;
   }

   class MessageQueue {
     private queues = new Map<number, QueuedMessage[]>();
     private maxPerSession = 50;

     enqueue(sessionId: number, message: QueuedMessage): void;  // drops oldest if over max
     drain(sessionId: number): QueuedMessage[];  // returns and clears
     count(sessionId: number): number;
     clear(sessionId: number): void;
   }
   ```

2. `handlers.ts` — modify event listeners:
   - If session is NOT active and NOT chat → enqueue instead of send
   - **Exception**: permission requests and crash notifications are always delivered immediately (time-sensitive) — check event type before deciding to enqueue
   - On gateway `/switch` command response → drain queue, format and send using `withRetry()` from Feature D

3. Queue delivery format:
   ```
   📬 3 queued messages from Session #2:
   ─────────────────────────
   [message 1]
   [message 2]
   [message 3]
   ```

4. Drop oldest messages when queue exceeds 50 per session to prevent memory issues.

5. Queue delivery failures: use `withRetry()` wrapper from Feature D. If still fails after retries, log error and discard (messages are best-effort).

**Files:**
- `src/core/message-queue.ts` — new file
- `src/channels/telegram/handlers.ts` — integrate queue

## Feature D: Telegram API Resilience

### Problem

Telegram API calls (sendMessage, editMessageText) can fail due to rate limits (429) or transient errors. Currently, failures are logged and dropped.

### Solution

Wrap Telegram API calls with retry logic using exponential backoff.

### Implementation

1. **New file: `src/channels/telegram/retry.ts`**
   ```typescript
   interface RetryOptions {
     maxRetries: number;     // default: 3
     baseDelayMs: number;    // default: 1000
     maxDelayMs: number;     // default: 10000
   }

   async function withRetry<T>(
     fn: () => Promise<T>,
     options?: RetryOptions,
     logger?: Logger,
   ): Promise<T>;
   ```

2. Retry logic:
   - On 429 (Too Many Requests): respect `Retry-After` header if present, otherwise exponential backoff
   - On 5xx: exponential backoff with jitter
   - On 4xx (except 429): do NOT retry (client error)
   - Max 3 retries, delays: 1s → 2s → 4s (with ±25% jitter)
   - Log warnings on each retry

3. `handlers.ts` — wrap "must-succeed" API calls with `withRetry()`:
   - `sendMessage` — must succeed (user sees the response)
   - `editMessageText` — must succeed (streaming updates)
   - `answerCallbackQuery` — must succeed (permission response feedback)

   **Best-effort calls (do NOT wrap):**
   - `sendChatAction` (typing indicator) — fire-and-forget, already uses `.catch(() => {})`, failure is harmless

**Files:**
- `src/channels/telegram/retry.ts` — new file
- `src/channels/telegram/handlers.ts` — wrap must-succeed API calls

## Feature E: Session Labels

### Problem

`/sessions` shows full paths like `/home/paul/Projects/teleclaude` which is hard to scan.

### Solution

Auto-extract short labels from paths and display them in session listings.

### Implementation

The `label?: string` field already exists in `SessionInfo` (types.ts line 20) but is never populated. This feature populates it.

1. `session.ts` — add `label?: string` to `SessionOptions`, include in `getInfo()` return
2. `session-manager.ts` — when creating session, auto-extract `path.basename(cwd)` as label
3. Gateway `/new` command — optionally accept custom label as second arg:
   - `/new ~/Projects/backend` → label auto-extracted as "backend"
   - `/new ~/Projects/backend api-server` → label is "api-server"
   - Parsing: `args[0]` is path, `args[1]` (optional) is label. This works with existing `parseCommand()` which splits on whitespace.
4. Gateway `/sessions` — display: `#1 [teleclaude] idle (sonnet) <- active`

**Label extraction logic:**
```typescript
function extractLabel(cwd: string): string {
  return path.basename(cwd) || cwd;
}
```

**Files modified:**
- `src/core/session.ts` — add label to constructor and getInfo()
- `src/core/session-manager.ts` — accept and pass label on create
- `src/gateway/gateway.ts` — parse optional label arg, update /sessions display

## Feature F: Prompt Timeout

### Problem

If Claude Code hangs indefinitely (e.g., waiting for input, stuck in a loop), the user has no notification. They must manually check and `/stop`.

### Solution

Configurable timeout that notifies the user when Claude Code hasn't responded within the limit. Does NOT auto-kill — just notifies.

### Implementation

1. `session.ts` — add timeout logic:
   - Start timer on `sendPrompt()`
   - Clear timer on any response event (`assistant-text`, `result`, `tool-use`, `permission-request`)
   - On timeout: emit `'prompt-timeout'` event
   - Default: 300 seconds (5 minutes)
   - **Cleanup**: clear timer on session `kill()`, `stop()`, and `exit` event to prevent orphaned timers firing for dead sessions

2. `config.ts` — add `claude.promptTimeout` config option (seconds, default 300, min 30, max 3600)

3. `session-manager.ts` — forward `'prompt-timeout'` event

4. `handlers.ts` — listen for `prompt-timeout`:
   ```
   ⏰ Session #1 hasn't responded for 5 minutes.
   Use /stop to cancel or keep waiting.
   ```

5. Timer is per-session, resets on each prompt and each response event.

**Files modified:**
- `src/core/session.ts` — timeout timer logic with cleanup
- `src/config.ts` — add promptTimeout config
- `src/core/session-manager.ts` — forward prompt-timeout event
- `src/channels/telegram/handlers.ts` — display timeout notification

## New Files Summary

| File | Purpose |
|------|---------|
| `src/core/message-queue.ts` | Per-session FIFO message queue |
| `src/channels/telegram/retry.ts` | Exponential backoff retry wrapper |

## Modified Files Summary

| File | Changes |
|------|---------|
| `src/core/types.ts` | Add PermissionRequestEvent type (after spike) |
| `src/core/session.ts` | Permission request emit, resume flag, label, timeout with cleanup |
| `src/core/session-manager.ts` | Forward new events, auto-recovery, pass labels |
| `src/gateway/gateway.ts` | Parse label arg, update /sessions display |
| `src/channels/telegram/handlers.ts` | Permission request UI, queue integration, retry wrapping, timeout |
| `src/channels/telegram/formatter.ts` | formatPermissionRequest() |
| `src/config.ts` | Add promptTimeout config |

## Testing Strategy

Each feature gets its own test file or test additions:
- `tests/unit/core/message-queue.test.ts` — queue CRUD, overflow, drain
- `tests/unit/channels/telegram/retry.test.ts` — retry logic, backoff, jitter, error classification
- Updated `tests/unit/core/session.test.ts` — resume flag, label, timeout + cleanup on kill/exit
- Updated `tests/unit/core/session-manager.test.ts` — auto-recovery with rate limiting, label extraction
- Updated `tests/unit/channels/telegram/handlers.test.ts` — permission UI, queue delivery, retry wrapping, timeout notification
- Updated `tests/unit/gateway/gateway.test.ts` — label parsing in /new, /sessions display format

Coverage target: maintain 80%+ overall.

## Dependencies

No new dependencies. All features use Node.js built-ins and existing libraries (grammY, pino).

## Risks & Mitigations

1. **Permission request format (Feature A)**: Claude Code's exact stream-json event for permission requests is undocumented. **Mitigation**: spike step before implementation. Features B-F ship independently regardless.
2. **Resume flag behavior (Feature B)**: `--resume` may behave differently across Claude Code versions. **Mitigation**: if resume spawn fails (non-zero exit within 5s), count as failed recovery attempt.
3. **Queue memory (Feature C)**: 50 messages × N sessions is bounded. N is capped by maxSessions (default 5). Max memory: ~250 messages.
4. **Telegram callback_data 64-byte limit (Feature A)**: Long toolIds could exceed limit. **Mitigation**: truncate/hash toolId with lookup map.
