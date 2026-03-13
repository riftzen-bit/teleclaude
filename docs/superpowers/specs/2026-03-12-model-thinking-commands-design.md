# /model and /thinking Commands — Design Spec

## Goal

Let users change the Claude model and thinking effort level globally and persistently. Settings apply to all future sessions (chat and code) and survive app restarts.

## Current State

- `/model` exists but is broken — displays text without actually saving or applying anything
- No `/thinking` command exists
- `Session` receives `model` via constructor, passed as `--model` flag to `claude` CLI
- `SessionManager.createSession()` uses `this.options.defaultModel` for code sessions
- `SessionManager.createChatSession()` also uses `this.options.defaultModel` for chat sessions
- Claude Code CLI supports `--effort <low|medium|high|max>` flag for thinking budget
- Neither model nor effort can be changed mid-session — requires kill + respawn

## Design

### Settings Storage

New file: `src/gateway/settings.ts`

A `SettingsManager` class that manages global runtime settings:

```typescript
interface AppSettings {
  model: string;         // e.g. 'sonnet', 'opus', 'haiku', or full model ID
  effort: string | null; // 'low' | 'medium' | 'high' | 'max', or null (use CLI default)
}
```

- Persists to `~/.teleclaude/settings.json` (same `dataDir` used by pairing and profiles)
- Loads on construction (startup)
- Defaults: `model` from `config.claude.defaultModel`, `effort` = `null` (don't pass `--effort`, let CLI use its own default)
- When effort is `null`, `getEffortArgs()` returns `[]`
- Validates model names: allows any non-empty string (CLI itself rejects invalid models at spawn time)
- Validates effort: must be one of `low`, `medium`, `high`, `max`
- Effort stored as `string | null` — `null` means unset

### Command Behavior

**`/model [name]`** (modify existing command in gateway.ts)
- No args: show current model → `"Current model: sonnet"`
- With arg: validate → save → kill chat session (so next message respawns with new model) → confirm
- Response: `"Model changed to opus. Chat session will restart with new model."`

**`/thinking [level]`** (new command)
- No args: show current level → `"Current thinking: high"` (or `"Current thinking: default"` if unset)
- With arg: validate (low/medium/high/max) → save → kill chat session → confirm
- Response: `"Thinking set to max. Chat session will restart with new setting."`

### Wiring: How settings reach the CLI process

Settings flow at spawn time, not dynamically:

```
SettingsManager.getModel() ──→ SessionManager.createSession(cwd)
                                  → new Session({ model: settingsManager.getModel() })
                                    → spawn('claude', ['--model', model, '--effort', effort])

SettingsManager.getEffort() ─→ SessionManager.createChatSession()
                                  → new Session({ model: ..., extraArgs: ['--effort', effort] })
```

Two changes in `SessionManager`:
1. Accept a `SettingsManager` reference (or getter functions) to read current model/effort at spawn time
2. Pass `--effort` via `extraArgs` when creating sessions

The simplest approach: `SessionManager` takes two getter functions (`getModel` and `getEffortArgs`) instead of a direct `SettingsManager` dependency. This keeps the interface minimal.

### SessionManager Changes

Replace `defaultModel: string` with `getModel: () => string` and add `getEffortArgs: () => string[]`:

```typescript
interface SessionManagerOptions {
  maxSessions: number;
  getModel: () => string;          // replaces defaultModel
  getEffortArgs: () => string[];   // returns ['--effort', level] or []
  permissionMode?: string;
  extraArgs?: string[];
  chatSystemPrompt?: string;
}
```

`createSession` and `createChatSession` call `this.options.getModel()` and **concatenate** `this.options.getEffortArgs()` with `this.options.extraArgs` at spawn time (not at construction time):

```typescript
extraArgs: [...(this.options.extraArgs ?? []), ...this.options.getEffortArgs()],
```

Both code sessions and chat sessions receive the effort setting. The existing `model?: string` parameter on `createSession(cwd, model?)` is kept — when provided, it takes priority over `getModel()` (same fallback logic as current `defaultModel`).

### Chat Session Restart on Setting Change

When `/model` or `/thinking` changes a setting, gateway kills the current chat session:

```typescript
const existingChat = this.sessionManager.getChatSession();
if (existingChat) existingChat.kill();
```

The next message triggers `createChatSession()` which reads the new settings via getters. Same pattern already used by `/setup`.

Code sessions are NOT killed — they keep their original model/effort. Only new sessions pick up changes.

### Gateway Changes

- `/model`: remove current broken implementation, replace with SettingsManager integration
- `/thinking`: add new command case
- Add `SettingsManager` as 4th constructor parameter
- Add `'thinking'` to help text
- Update `UNAUTHENTICATED_COMMANDS` — no change needed (both commands require auth)

### Startup Wiring (index.ts)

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
const gateway = new Gateway(sessionManager, pairing, userProfile, settings);
```

## Files to Change

| File | Change |
|---|---|
| `src/gateway/settings.ts` | NEW: SettingsManager class |
| `src/gateway/gateway.ts` | Fix `/model`, add `/thinking`, accept SettingsManager |
| `src/gateway/commands.ts` | Add `'thinking'` to `VALID_COMMANDS` set |
| `src/core/session-manager.ts` | Replace `defaultModel` with `getModel()`/`getEffortArgs()` getters |
| `src/index.ts` | Create SettingsManager, wire getters |

Note: `src/core/session.ts` requires no changes — it already accepts `model` and `extraArgs` via constructor options.

## Testing

- Unit test: SettingsManager persists and loads model/effort
- Unit test: SettingsManager validates model names and effort levels
- Unit test: SettingsManager defaults when no file exists
- Unit test: `/model` with no args shows current model
- Unit test: `/model opus` saves and kills chat session
- Unit test: `/thinking max` saves and kills chat session
- Unit test: `/thinking invalid` returns error
- Unit test: SettingsManager with null effort returns empty args array
- Unit test: SessionManager uses getModel() at session creation time (not cached)
- Unit test: SessionManager merges config extraArgs with effort args
- Update existing Gateway tests to pass 4th `SettingsManager` constructor arg
- Update existing commands tests to include `'thinking'` in valid commands list
- Integration test: model change is reflected in next session spawn args

## Out of Scope

- Per-session model override (all sessions share global settings)
- Changing model/effort on an already-running session
- Cost estimation or warnings when switching to expensive models
