# TeleClaude

> Control Claude Code from your phone. Ship code from anywhere.

```
You (Telegram)          Your Machine (TeleClaude)
     |                         |
     |  "fix the auth bug"     |
     |------------------------>|
     |                    Claude Code
     |                    reads, edits, runs
     |                         |
     |<--- streaming response  |
     |    + approve/deny UI    |
```

TeleClaude bridges [Claude Code](https://docs.anthropic.com/en/docs/claude-code) to Telegram. Send prompts from your phone, get streaming responses, approve file edits with one tap, manage multiple project sessions — all without touching your keyboard.

---

## Features

**Core**
- Multi-session management — work on multiple projects simultaneously
- Streaming responses with edit-in-place (no message spam)
- Permission UI with Allow Once / Allow Always / Deny + approval cache
- Persistent sessions that survive restarts
- Chat mode with personality customization and persistent memory

**Commands**
| Command | Description |
|---------|-------------|
| `/new <path>` | Create a code session at a project path |
| `/sessions` | List all active sessions |
| `/switch <id>` | Switch between sessions |
| `/stop` | Interrupt current execution |
| `/kill <id>` | Terminate a session |
| `/resume [id]` | Resume sessions from previous run |
| `/label <name>` | Name your session (e.g., "backend") |
| `/model [name]` | View/set Claude model |
| `/thinking [level]` | Set effort level (low/medium/high/max) |
| `/memory` | Manage persistent chat memory |
| `/cost` | View API usage costs |
| `/history [n]` | Recent command history |
| `/compact` | Compress conversation context |
| `/status` | System status |
| `/setup` | Configure chat personality |

**Infrastructure**
- Docker support with docker-compose
- Webhook mode for cloud deployment
- Secure pairing (6-char CSPRNG code, timing-safe comparison)
- Token bootstrap (bot token never in process args)
- Path allowlist security (only `$HOME` + `/tmp`)
- HTML formatting for Telegram (not MarkdownV2)
- Network error classification with circuit breaker
- Exponential backoff retry with rate limit respect

---

## Quick Start

### Prerequisites

- Node.js 20+
- pnpm (`npm i -g pnpm`)
- [Claude Code CLI](https://docs.anthropic.com/en/docs/claude-code) installed and authenticated
- A Telegram bot token from [@BotFather](https://t.me/BotFather)

### Install

```bash
git clone https://github.com/phauxth/teleclaude.git
cd teleclaude
pnpm install
pnpm build
```

### Run

```bash
# Set your bot token
export TELEGRAM_BOT_TOKEN=your_token_here

# Start the bot
pnpm start
```

### Pair your phone

In a second terminal:

```bash
pnpm exec teleclaude pair
# Output: Pairing code: A7X9K2
```

On Telegram, message your bot: `/pair A7X9K2`

### Start coding

```
/new ~/Projects/myapp
fix the login bug in auth.ts
```

---

## Docker

```bash
cp .env.example .env
# Edit .env with your tokens

docker compose up -d
```

The container uses `init: true` for proper signal handling and skips token bootstrap automatically.

### Webhook mode (for cloud/VPS)

```bash
TELEGRAM_MODE=webhook \
TELEGRAM_WEBHOOK_URL=https://your-domain.com/webhook \
TELEGRAM_WEBHOOK_PORT=8443 \
pnpm start
```

---

## Architecture

```
src/
├── core/                    # Claude Code process management
│   ├── session.ts           # Single Claude Code process wrapper
│   ├── session-manager.ts   # Multi-session orchestration + persistence
│   ├── session-store.ts     # Atomic JSON session persistence
│   ├── stream-parser.ts     # JSON stream event parser
│   ├── chat-prompt.ts       # Chat personality system prompt builder
│   └── types.ts             # All TypeScript types + session key routing
│
├── gateway/                 # Command routing & auth
│   ├── gateway.ts           # Message router (20+ commands)
│   ├── commands.ts          # Command parser
│   ├── pairing.ts           # CSPRNG pairing with rate limiting
│   ├── settings.ts          # Persistent model/effort settings
│   └── user-profile.ts      # User profiles + memory management
│
├── channels/
│   ├── types.ts             # Channel adapter interface (extensible)
│   ├── registry.ts          # Channel registry
│   └── telegram/
│       ├── handlers.ts      # Event handlers + streaming integration
│       ├── formatter.ts     # HTML formatter (escaped, chunked)
│       ├── streaming.ts     # Draft stream (edit-in-place, adaptive throttle)
│       ├── approvals.ts     # Approval tokens + Allow Always cache
│       ├── keyboard.ts      # Inline keyboard builder
│       ├── retry.ts         # Error classification + circuit breaker
│       ├── media.ts         # Image/video handling with SSRF protection
│       ├── background-queue.ts  # Background session message queue
│       ├── webhook.ts       # HTTP webhook server (timing-safe, size-limited)
│       └── bot.ts           # Bot factory
│
├── config.ts                # Zod-validated configuration
├── logger.ts                # Pino logger with secret redaction
├── token-bootstrap.ts       # Secure token handoff via fd
└── index.ts                 # Startup + graceful shutdown
```

**3-layer design**: Channel adapters (Telegram, future Discord/Slack) → Gateway (routing, auth, commands) → Session Manager (Claude Code processes). The channel adapter interface at `src/channels/types.ts` is ready for multi-channel expansion.

---

## Configuration

Environment variables:

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `TELEGRAM_BOT_TOKEN` | Yes | — | Bot token from @BotFather |
| `ANTHROPIC_API_KEY` | Yes | — | For Claude Code CLI |
| `CLAUDE_MODEL` | No | `sonnet` | Default Claude model |
| `LOG_LEVEL` | No | `info` | Log verbosity |
| `TELEGRAM_MODE` | No | `polling` | `polling` or `webhook` |
| `TELEGRAM_WEBHOOK_URL` | If webhook | — | Public webhook URL |
| `TELEGRAM_WEBHOOK_PORT` | No | `8443` | Webhook listen port |
| `TELEGRAM_WEBHOOK_SECRET` | No | — | Webhook secret token |

Config file (optional): `~/.teleclaude/config.json`

---

## Development

```bash
pnpm install          # Install dependencies
pnpm dev              # Build + watch
pnpm test             # Run 1005 tests
pnpm test:watch       # Watch mode
pnpm test:coverage    # Coverage report (95%+)
pnpm lint             # TypeScript type check
pnpm build            # Production build
```

### Testing

1005 tests across 25 test files. 95%+ code coverage.

```bash
pnpm test:coverage
```

---

## Security

- Bot token transmitted via file descriptor, never in process arguments
- Pairing codes: CSPRNG, timing-safe comparison, rate-limited (5 attempts/min)
- Path validation: allowlist (only `$HOME` and `/tmp`)
- HTML output: all user content escaped (`&`, `<`, `>`, `"`)
- Webhook: timing-safe secret comparison, 1MB body limit, connection drain
- Secrets redacted in logs (nested wildcard patterns)
- Media downloads: path validation regex, 10MB size cap
- File permissions: `0o700` directories, `0o600` files

---

## Inspired By

Architecture inspired by [OpenClaw](https://github.com/openclaw/openclaw) — the open-source personal AI assistant platform. Key patterns adopted:

- Session key routing (`type:scope:identifier`)
- Draft streaming with edit-in-place
- Three-button permission UI with approval cache
- Persistent session store with atomic writes
- Network error classification + circuit breaker
- Channel adapter abstraction for multi-platform expansion

---

## License

MIT
