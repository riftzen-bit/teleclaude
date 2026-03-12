# TeleClaude

Control Claude Code from your phone via Telegram. Work on your projects remotely from anywhere.

**Status:** Open source | MIT License

---

## What is TeleClaude?

TeleClaude is a bridge that connects Claude Code (the AI assistant that lives in your terminal) to Telegram, so you can use it from your phone.

Instead of sitting at your computer to use Claude Code, you can:
- Send code changes to Claude Code from your phone
- Approve or deny permissions when Claude wants to edit files
- Manage multiple projects at the same time
- Get instant responses without needing to SSH into your computer

### How It Works (Simple Flow)

```
Your Phone                Desktop Computer
(Telegram)                (Running TeleClaude)
    |                           |
    |  Send: "fix the bug"      |
    |-------------------------->|
    |                           |
    |                      Claude Code
    |                      (Processes request)
    |                           |
    |<-- "Here's the fix:"      |
    |      (Claude's response)   |
    |---------------------------|
```

---

## Prerequisites (What You Need)

Before you start, make sure you have these on your computer:

1. **Node.js version 20 or newer**
   - Download from: https://nodejs.org (choose the LTS version)
   - Verify it's installed: Open a terminal and type `node --version`

2. **pnpm** (a package manager for Node.js)
   - Install with: `npm install -g pnpm`
   - Verify: Type `pnpm --version` in your terminal

3. **Claude Code CLI** (the Claude AI assistant for your terminal)
   - Install with: `npm install -g @anthropic-ai/claude`
   - Test it works: Type `claude --version`
   - Make sure you've logged in: Type `claude login`

4. **A Telegram account** on your phone
   - Download the Telegram app and create an account
   - You'll use this to chat with your bot

---

## Quick Start (Step by Step)

### Step 1: Create a Telegram Bot

You need to create a bot on Telegram first. This sounds technical but it's just a few clicks:

1. Open Telegram and search for **@BotFather** (the official Telegram bot that creates bots)
2. Tap the chat and press `/start`
3. Type `/newbot`
4. BotFather asks for a name. Type something like: `MyClaude` or `ClaudeHelper`
5. BotFather asks for a username. Type something like: `my_claude_bot` (must end with `_bot`)
6. BotFather will give you a long token that looks like: `123456789:ABCDEfghIjKlmnOPqrsTuvwxyz123456`
7. **Copy this token and save it somewhere safe** — you'll need it in a moment

### Step 2: Download and Install TeleClaude

Open your terminal on your computer and run these commands one by one:

```bash
# Clone (download) TeleClaude
git clone https://github.com/anthropics/teleclaude.git

# Go into the folder
cd teleclaude

# Install dependencies
pnpm install

# Build it
pnpm build
```

### Step 3: Set Your Bot Token

Your bot token needs to be in the environment. In your terminal, run:

```bash
export TELEGRAM_BOT_TOKEN=YOUR_TOKEN_HERE
```

Replace `YOUR_TOKEN_HERE` with the token from Step 1 (the long string from BotFather).

**Example:**
```bash
export TELEGRAM_BOT_TOKEN=123456789:ABCDEfghIjKlmnOPqrsTuvwxyz123456
```

### Step 4: Start the Bot

In your terminal, run:

```bash
pnpm start
```

You should see something like:
```
TeleClaude bot is running
Bot started successfully
Waiting for messages...
```

The terminal will stay open and running. Do NOT close it.

### Step 5: Generate a Pairing Code

Open a **second terminal window** (keep the first one running) and run:

```bash
cd teleclaude
pnpm exec teleclaude pair
```

You'll see output like:
```
Pairing code: A7X9K2
Expires in 5 minutes.

Send /pair A7X9K2 to your Telegram bot.
```

**Copy the code (A7X9K2 in this example).**

### Step 6: Pair Your Phone with Your Computer

On your phone, open Telegram and find the bot you just created. Then:

1. Type in the chat: `/pair A7X9K2` (use the actual code from Step 5)
2. Send it
3. You should see a message saying "Paired successfully!"

### Step 7: Create Your First Session

A "session" is a project folder where Claude Code will work. In your Telegram chat, send:

```
/new ~/Projects/myapp
```

Replace `~/Projects/myapp` with the actual path to your project on your computer.

For example:
```
/new ~/code/website
/new /Users/paul/Documents/myproject
```

You'll see a message confirming the session is created.

### Step 8: Start Using It!

Now just send any message to the bot and Claude Code will handle it:

```
"fix the login bug in the auth.ts file"
"add error handling to the API endpoint"
"what's in the config file?"
```

Claude Code will respond with its output, code changes, and ask for approval when needed.

---

## Commands

Once your bot is running and you're paired, you can use these commands in Telegram:

| Command | What It Does | Example |
|---------|-------------|---------|
| `/new <path>` | Create a new session (project) | `/new ~/Projects/myapp` |
| `/sessions` | See all your open sessions | `/sessions` |
| `/switch <number>` | Switch to a different session | `/switch 2` |
| `/stop` | Stop Claude Code from working | `/stop` |
| `/kill <number>` | Close a specific session | `/kill 1` |
| `/status` | Show what's currently running | `/status` |
| `/model <name>` | Change which Claude model to use | `/model sonnet` |
| `/compact` | Compress conversation history | `/compact` |
| `/help` | See all commands | `/help` |

**Regular text** (not starting with `/`) gets sent to Claude Code:

```
"implement the user login feature"
"explain what this function does"
"run the tests"
```

---

## Configuration (Advanced)

TeleClaude stores settings in: `~/.teleclaude/config.json`

You can create or edit this file to customize how it works. Here's a template:

```json
{
  "claude": {
    "defaultModel": "sonnet",
    "permissionMode": "default",
    "maxSessions": 5
  },
  "security": {
    "pairingTTL": 300,
    "dataDir": "~/.teleclaude"
  }
}
```

### What Each Setting Does

**Claude settings:**
- `defaultModel`: Which Claude AI to use (`sonnet` is recommended, or `opus`)
- `permissionMode`: How Claude asks for permission to edit files (`default` is fine)
- `maxSessions`: How many projects you can work on at the same time (5 is good)

**Security settings:**
- `pairingTTL`: How long a pairing code lasts (in seconds). 300 = 5 minutes
- `dataDir`: Where TeleClaude stores files (usually you don't need to change this)

---

## How It Works (Technical Overview)

If you're curious about what's happening behind the scenes:

1. **Your Computer** runs TeleClaude bot, which listens for Telegram messages
2. **You send a message** on Telegram from your phone
3. **TeleClaude forwards it** to Claude Code (the AI that runs in your terminal)
4. **Claude Code processes** it and sends back the response
5. **TeleClaude formats it nicely** and sends it back to Telegram
6. **You see the response** on your phone

Each project is a separate "session" — you can work on multiple projects without them interfering with each other.

---

## Troubleshooting

### "I don't see the bot in Telegram"

- Make sure you typed the username correctly (it should start with `@`)
- Make sure you're using the **username** you created, not the display name

### "Pairing code not working"

- Make sure you copied it correctly (it's case-sensitive)
- Make sure it hasn't expired (codes only last 5 minutes)
- Generate a new one by running `pnpm exec teleclaude pair` again

### "Bot is not responding"

- Make sure the bot is still running in your first terminal window
- If it crashed, restart it with `pnpm start`
- Check that your `TELEGRAM_BOT_TOKEN` is set correctly

### "Command not found: pnpm"

- Make sure you installed pnpm: `npm install -g pnpm`
- Try closing and reopening your terminal

### "Port already in use"

- Another app is using the same port
- Kill any old TeleClaude instances or restart your computer

### "Claude Code not installed"

- Install it: `npm install -g @anthropic-ai/claude`
- Make sure you've run `claude login` to authenticate

---

## Development (For Programmers)

If you want to modify TeleClaude or contribute to it:

```bash
# Install dependencies
pnpm install

# Watch mode (auto-recompile when you edit code)
pnpm dev

# Run tests
pnpm test

# Watch tests (re-run when code changes)
pnpm test:watch

# Check for type errors
pnpm lint

# Build for production
pnpm build
```

### Project Structure

```
teleclaude/
├── src/
│   ├── index.ts              # Main entry point
│   ├── config.ts             # Configuration loader
│   ├── core/                 # Core logic (sessions, Claude Code interface)
│   ├── gateway/              # Command routing and pairing
│   └── channels/telegram/    # Telegram bot integration
├── bin/
│   └── teleclaude.ts         # CLI commands (pair, start, etc.)
├── tests/                    # Tests
├── package.json              # Dependencies
└── README.md                 # This file
```

---

## Common Issues and Fixes

| Issue | Fix |
|-------|-----|
| Bot offline after computer sleep | Restart it: `pnpm start` |
| Messages not sending | Check your internet connection on both devices |
| Claude Code taking too long | It's working, just be patient. Or use `/stop` to cancel. |
| Want to disconnect? | Send `/unpair` on Telegram, then create a new pairing code |
| Multiple users on same bot? | TeleClaude currently supports one user per bot instance |

---

## License

MIT License — You can use, modify, and distribute this freely.

---

## Need Help?

- Check the [GitHub issues](https://github.com/anthropics/teleclaude)
- Read the [full design spec](docs/superpowers/specs/2026-03-12-teleclaude-design.md)
- Ask in Anthropic's community forums

---

**Happy coding from anywhere!**
