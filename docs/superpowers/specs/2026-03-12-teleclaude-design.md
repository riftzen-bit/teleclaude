# TeleClaude - Design Specification

## Overview

TeleClaude is an open-source tool that allows users to control Claude Code remotely via a Telegram bot. Instead of sitting at the computer, users can send prompts, approve/deny tool permissions, manage sessions, and control Claude Code from their phone anywhere.

## Goals

- **Remote control**: Full Claude Code interaction from Telegram
- **Multi-session**: Multiple concurrent sessions with different project directories
- **Real-time**: Streaming responses, live permission approval/denial
- **Secure**: Pairing-based authentication, no unauthorized access
- **Open-source**: Community-driven, easy to self-host
- **Extensible**: Modular architecture supporting future channel adapters (Discord, Slack)

## Non-Goals (MVP)

- Web UI dashboard
- Multi-user per bot instance (single owner per deployment)
- File upload/download between Telegram and Claude Code
- Voice message transcription

## Architecture

### Approach: Modular Core + Channel Adapter (OpenClaw-inspired)

Three distinct layers within a single Node.js process:

```
┌─────────────────────────────────────────────────────┐
│                   TeleClaude                         │
│                                                      │
│  ┌──────────────┐   ┌───────────┐   ┌─────────────┐ │
│  │   Channel     │   │  Gateway   │   │   Session    │ │
│  │   Adapter     │◄─►│  (Router)  │◄─►│   Manager    │ │
│  │  (Telegram)   │   │           │   │             │ │
│  └──────────────┘   └───────────┘   └──────┬──────┘ │
│                                            │        │
│                          ┌─────────────────┼────┐   │
│                          ▼                 ▼    ▼   │
│                     ┌─────────┐  ┌────────┐  ┌───┐  │
│                     │Session 1│  │Session 2│  │...│  │
│                     │claude -p│  │claude -p│  │   │  │
│                     │ cwd: /a │  │ cwd: /b │  │   │  │
│                     └─────────┘  └────────┘  └───┘  │
└─────────────────────────────────────────────────────┘
```

### Layer Responsibilities

#### Session Manager (`src/core/`)
- Spawn Claude Code processes via `claude -p --output-format stream-json --input-format stream-json --verbose --session-id <uuid>`
- Each session uses a stable UUID so that if the process crashes, it can be resumed via `--resume <session-id>` to recover context
- Context persists while the process is alive; after crash, `--resume` restores from Claude Code's built-in session persistence
- Manage process lifecycle (start, stop, restart, kill)
- Handle SIGTERM/SIGINT gracefully: send SIGINT to all child processes, wait for graceful exit (5s timeout), then SIGKILL
- Parse streaming JSON output from Claude Code (see Wire Format section)
- Track session state: `idle` | `busy` | `waiting-approval` | `crashed`
- Handle working directory per session
- Emit typed events: `response`, `tool-use`, `permission-request`, `error`, `complete`

#### Gateway (`src/gateway/`)
- Route messages between channel adapter and sessions
- Parse and dispatch commands (`/new`, `/stop`, `/compact`, etc.)
- Manage pairing authentication
- Session lifecycle orchestration (create, destroy, switch active)
- Enforce security (verify paired user before forwarding)

#### Channel Adapter - Telegram (`src/channels/telegram/`)
- grammY bot framework for Telegram Bot API
- Format Claude Code output to Telegram MarkdownV2
- Render inline keyboards for permission approve/deny
- Handle message chunking (Telegram 4096 char limit)
- Streaming message updates (~500ms interval to avoid rate limits)
- Telegram-specific UI (status indicators, code block formatting)

### Communication Pattern: Hybrid

- **Long-running sessions**: Persistent Claude Code process with streaming I/O via `--input-format stream-json`. Multiple user messages are sent as JSON to stdin, maintaining context within the same process. Each session has a stable `--session-id` UUID for crash recovery.
- **Quick commands**: Spawn separate short-lived processes for utility operations when the main session is busy.
- **Input format**: Messages are sent to stdin as JSON: `{"type":"user","message":{"role":"user","content":"<prompt>"}}`
- **Session recovery**: If a long-running process crashes, Session Manager spawns a new process with `--resume <session-id>` to restore context from Claude Code's built-in session persistence.

### Multi-Session Output Routing

When multiple sessions are active, output is routed as follows:
- Only the **active session** sends messages to Telegram in real-time
- Background sessions **queue** their output; when user switches to them, queued messages are delivered
- Each message from a background session includes a session label prefix: `[Session #2 - backend]`
- Permission requests from **any session** are always delivered immediately (they are time-sensitive), prefixed with the session label

### Data Flow Examples

**User sends prompt:**
1. User sends "fix the login bug" on Telegram
2. Channel Adapter receives message → forwards to Gateway
3. Gateway verifies user is paired → finds active session → forwards to Session Manager
4. Session Manager writes JSON to Claude Code process stdin
5. Claude Code streams response → Session Manager emits events
6. Gateway forwards events → Channel Adapter
7. Channel Adapter formats and sends to Telegram (streaming edits)

**Permission request:**
1. Claude Code wants to run `rm -rf node_modules` → outputs permission request JSON
2. Session Manager parses → emits `permission-request` event
3. Gateway → Channel Adapter displays inline keyboard: [Allow] [Deny]
4. User taps Allow → reverse flow → Session Manager writes approval to stdin

## Commands

| Command | Description | Example |
|---------|-------------|---------|
| `/start` | Welcome message + pairing instructions | `/start` |
| `/pair <code>` | Connect to host machine | `/pair A7X9K2` |
| `/unpair` | Disconnect from host | `/unpair` |
| `/new <path>` | Create new session at directory | `/new ~/Projects/myapp` |
| `/sessions` | List active sessions | `/sessions` |
| `/switch <id>` | Switch active session | `/switch 2` |
| `/stop` | Stop current execution (SIGINT) | `/stop` |
| `/kill <id>` | Kill a session | `/kill 2` |
| `/compact` | Compact context of current session | `/compact` |
| `/model <name>` | Change model | `/model sonnet` |
| `/status` | Session status + system info | `/status` |
| `/help` | List commands | `/help` |

Any non-command text is forwarded as a prompt to the active session.

## Pairing System

```
Terminal (host machine)          Telegram (phone)
     │                                │
     │  teleclaude pair               │
     │  → "Pairing code: A7X9K2"     │
     │  → "Expires in 5 minutes"     │
     │                                │
     │                          /pair A7X9K2
     │                                │
     │  "Connected to                 │
     │   Telegram user: Paul"   "Paired!"
     │                                │
```

- Pairing code: 6 alphanumeric characters (cryptographically random via `crypto.randomBytes`), expires after 5 minutes (configurable via `security.pairingTTL`)
- The bot process and `teleclaude pair` CLI run on the **same host** and share filesystem state via `~/.teleclaude/`
- Pairing flow: CLI writes `{code, expiresAt}` to `~/.teleclaude/pending-pairing.json` → bot reads and validates when `/pair` arrives → on match, writes mapping to `~/.teleclaude/paired.json` and deletes pending file
- Mapping `telegram_user_id ↔ host` stored in `~/.teleclaude/paired.json`
- One Telegram user paired to one host at a time
- `/unpair` to disconnect, must re-pair from terminal
- Rate limiting: max 5 pairing attempts per minute per Telegram user, max 20 per hour

## Streaming & Message Formatting

### Claude Code stream-json Wire Format

Each line of stdout is a JSON object with a `type` field. Key event types:

**System events** (filter/ignore most):
```json
{"type":"system","subtype":"init","session_id":"...","tools":[...],"model":"claude-opus-4-6"}
{"type":"system","subtype":"hook_started","hook_id":"...","hook_name":"..."}
{"type":"system","subtype":"hook_response","hook_id":"...","output":"..."}
```

**Assistant message** (the actual response - may arrive in multiple chunks):
```json
{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"Hello!"}],"model":"claude-opus-4-6"},"session_id":"..."}
```

**Tool use** (Claude is using a tool - appears in content array):
```json
{"type":"assistant","message":{"content":[{"type":"tool_use","id":"...","name":"Edit","input":{...}}]}}
```

**Result** (conversation turn complete):
```json
{"type":"result","subtype":"success","is_error":false,"duration_ms":4123,"result":"...","session_id":"...","total_cost_usd":0.17,"usage":{...}}
```

**Rate limit event**:
```json
{"type":"rate_limit_event","rate_limit_info":{"status":"allowed","resetsAt":1773367200}}
```

**Input format** (send to stdin):
```json
{"type":"user","message":{"role":"user","content":"fix the login bug"}}
```

The `--include-partial-messages` flag can be added to get incremental text chunks for smoother streaming to Telegram.

### Telegram formatting:
- Text response → MarkdownV2 with proper escaping
- Code blocks → fenced code blocks with language syntax
- Diffs → formatted with `+`/`-` highlighting
- Tool usage → collapsed summary: "Edit `src/app.ts` lines 15-20"
- Long output → chunked into multiple messages (≤4096 chars each)
- Streaming → edit message every ~500ms (Telegram rate limit safe)

## Error Handling

| Scenario | Handling |
|----------|----------|
| Claude Code process crash | Auto-restart, notify user |
| Telegram API unavailable | Queue messages, retry with exponential backoff |
| Prompt sent while session busy | Notify user, suggest `/new` for parallel session |
| Network disconnection | Bot auto-reconnect (grammY built-in), sessions persist |
| Pairing code expired | Notify, request new code |
| Message too long | Auto-chunk, send sequentially |

## Project Structure

```
teleclaude/
├── src/
│   ├── index.ts                  # Entry point
│   ├── config.ts                 # Config loader (env + file)
│   ├── core/
│   │   ├── session-manager.ts    # Spawn/manage Claude Code processes
│   │   ├── session.ts            # Single session (process wrapper)
│   │   ├── stream-parser.ts      # Parse Claude Code JSON stream
│   │   └── types.ts              # Shared types
│   ├── gateway/
│   │   ├── gateway.ts            # Route messages, command parsing
│   │   ├── commands.ts           # Command definitions & handlers
│   │   ├── pairing.ts            # Pairing logic
│   │   └── auth.ts               # Auth middleware
│   └── channels/
│       └── telegram/
│           ├── bot.ts            # grammY bot setup
│           ├── handlers.ts       # Message/callback handlers
│           ├── formatter.ts      # Output → Telegram MarkdownV2
│           └── keyboard.ts       # Inline keyboard builders
├── bin/
│   └── teleclaude.ts            # CLI entry (pair, start, etc.)
├── tests/
│   ├── unit/
│   ├── integration/
│   └── fixtures/
├── package.json
├── tsconfig.json
├── vitest.config.ts
└── README.md
```

## CLI Subcommands

The `teleclaude` CLI provides host-side management:

| Command | Description |
|---------|-------------|
| `teleclaude start` | Start the bot daemon |
| `teleclaude pair` | Generate a pairing code for Telegram connection |
| `teleclaude status` | Show bot status, active sessions, paired user |
| `teleclaude unpair` | Remove pairing |
| `teleclaude stop` | Stop the bot daemon gracefully |

## Logging

- Structured JSON logging via `pino`
- Log levels: `debug`, `info`, `warn`, `error`
- Default level: `info` (configurable via `LOG_LEVEL` env var)
- Log destination: `~/.teleclaude/teleclaude.log` + stdout
- Sensitive data (bot token, pairing codes) NEVER logged
- Each log entry includes `session_id` for correlation

## Configuration

File: `~/.teleclaude/config.json`

```json
{
  "telegram": {
    "botToken": "env:TELEGRAM_BOT_TOKEN"
  },
  "claude": {
    "defaultModel": "sonnet",
    "permissionMode": "default",
    "maxSessions": 5,
    "extraArgs": []
  },
  "security": {
    "pairingTTL": 300,
    "dataDir": "~/.teleclaude"
  }
}
```

- Bot token loaded from environment variable (never hardcoded)
- `maxSessions` limits concurrent sessions
- `permissionMode` is passed directly to Claude Code's `--permission-mode` flag
- `extraArgs` allows passing additional CLI flags to Claude Code processes
- All persistent data stored in `~/.teleclaude/`

## Technology Stack

- **Runtime**: Node.js ≥20
- **Language**: TypeScript
- **Telegram Bot**: grammY
- **Build**: tsup
- **Test**: Vitest
- **Validation**: Zod (config schema)
- **Package Manager**: pnpm

## Testing Strategy

| Layer | Test Type | Approach |
|-------|-----------|----------|
| Stream Parser | Unit | Parse JSON stream fixtures |
| Session Manager | Unit | Mock child_process |
| Gateway/Commands | Unit | Command parsing, routing |
| Formatter | Unit | Markdown conversion |
| Pairing | Integration | Full pairing flow |
| End-to-end | E2E | Telegram bot + mock Claude Code process |

Coverage target: 80%+ overall, 100% for core logic (stream parser, session manager).

## Security Considerations

- Bot token stored in environment variable, never in config files
- Pairing codes are cryptographically random, time-limited
- Only paired users can send commands
- Claude Code runs with the host user's permissions (no escalation)
- No secrets logged or included in error messages
- Rate limiting on pairing attempts to prevent brute force

## Future Considerations (Post-MVP)

- Discord/Slack channel adapters
- File upload/download support
- Voice message transcription
- Web dashboard for session monitoring
- Multi-user support with role-based access
- Notification preferences (quiet hours, filter by severity)
