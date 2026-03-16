// src/gateway/gateway.ts
import * as os from 'node:os';
import * as fs from 'node:fs';
import * as nodePath from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseCommand } from './commands.js';
import type { PairingManager } from './pairing.js';
import type { UserProfileManager } from './user-profile.js';
import type { SettingsManager } from './settings.js';
import {
  SessionState,
  createSessionKey,
  type GatewayResponse,
  type SessionKey,
  type UserInputContentBlock,
} from '../core/types.js';
import type { SessionManager } from '../core/session-manager.js';

const UNAUTHENTICATED_COMMANDS = new Set(['start', 'pair', 'help']);

type CommandHandler = (args: string[], userId: number) => GatewayResponse | Promise<GatewayResponse>;

// Stop keywords - plain text messages that trigger immediate stop (case-insensitive)
const STOP_KEYWORDS = new Set([
  'stop', 's', 'st',
  'dừng', 'dung', 'ngừng', 'ngung', 'thôi', 'thoi',
  'hủy', 'huy', 'cancel', 'abort', 'halt', 'quit',
  'dừng lại', 'dung lai', 'ngừng lại', 'ngung lai',
  'stop it', 'stop now', 'dừng ngay', 'dung ngay',
]);
const SETUP_USAGE = '/setup <bot_name> | <style> | <your_name> | <pronouns> | <language>';
const SETUP_EXAMPLE = '/setup Luna | warm, playful, gentle, low-key emoji | Paul | anh/em | vi';
const SETUP_REQUIRED_MESSAGE = `You need to set up your chat style first!\n\nUse: ${SETUP_USAGE}\n\nExample:\n${SETUP_EXAMPLE}`;

function isPathAllowed(resolvedPath: string): boolean {
  const homeDir = os.homedir();
  // Allow $HOME and all subdirectories
  if (resolvedPath === homeDir || resolvedPath.startsWith(homeDir + '/')) return true;
  // Allow /tmp for temporary work
  if (resolvedPath === '/tmp' || resolvedPath.startsWith('/tmp/')) return true;
  // Everything else is blocked
  return false;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isValidUUID(value: string): boolean {
  return UUID_PATTERN.test(value);
}

function parseStrictSessionId(value: string | undefined): number | null {
  if (!value || !/^\d+$/.test(value.trim())) return null;
  const id = Number.parseInt(value, 10);
  return Number.isSafeInteger(id) ? id : null;
}

export interface MediaAttachmentInput {
  kind: 'image' | 'file';
  mimeType: string;
  base64Data?: string;
  filePath?: string;
}

export interface MediaMessageInput {
  caption?: string;
  attachments: MediaAttachmentInput[];
}

// Well-known session keys
const CHAT_SESSION_KEY: SessionKey = {
  type: 'chat',
  scope: 'main',
  identifier: 'default',
  raw: 'chat:main:default',
};

export class Gateway {
  private readonly commandHandlers = new Map<string, CommandHandler>();
  // Maps numeric session id → session key for code sessions
  private readonly sessionKeys = new Map<number, SessionKey>();

  constructor(
    private sessionManager: SessionManager,
    private pairing: PairingManager,
    private userProfile: UserProfileManager,
    private settings: SettingsManager,
    private dataDir?: string,
  ) {
    this.registerCommands();
    this.sessionManager.on('exit', ({ sessionId }: { sessionId: number }) => {
      this.sessionKeys.delete(sessionId);
    });
  }

  private registerCommands(): void {
    this.commandHandlers.set('start', (_args, userId) => this.handleStart(userId));
    this.commandHandlers.set('pair', (args, userId) => this.handlePair(args, userId));
    this.commandHandlers.set('unpair', () => this.handleUnpair());
    this.commandHandlers.set('new', (args) => this.handleNew(args));
    this.commandHandlers.set('sessions', () => this.handleSessions());
    this.commandHandlers.set('switch', (args) => this.handleSwitch(args));
    this.commandHandlers.set('stop', () => this.handleStop());
    this.commandHandlers.set('kill', (args) => this.handleKill(args));
    this.commandHandlers.set('compact', () => this.handleCompact());
    this.commandHandlers.set('clear', () => this.handleClear());
    this.commandHandlers.set('model', (args) => this.handleModel(args));
    this.commandHandlers.set('thinking', (args) => this.handleThinking(args));
    this.commandHandlers.set('cost', () => this.handleCost());
    this.commandHandlers.set('memory', (args) => this.handleMemory(args));
    this.commandHandlers.set('status', () => this.handleStatus());
    this.commandHandlers.set('setup', (args, userId) => this.handleSetup(args, userId));
    this.commandHandlers.set('persona', (args, userId) => this.handlePersona(args, userId));
    this.commandHandlers.set('resume', (args) => this.handleResume(args));
    this.commandHandlers.set('doctor', (_args, userId) => this.handleDoctor(userId));
    this.commandHandlers.set('help', () => this.handleHelp());
  }

  private getDataDir(): string {
    return this.dataDir ?? nodePath.join(os.homedir(), '.teleclaude');
  }

  isUserPaired(userId: number): boolean {
    return this.pairing.isPaired(userId);
  }

  /** Returns the session key for a code session, or null for unknown/UUID-only sessions. */
  getSessionKey(sessionId: number): SessionKey | null {
    return this.sessionKeys.get(sessionId) ?? null;
  }

  /** Returns the well-known key for the chat session. */
  getChatSessionKey(): SessionKey {
    return CHAT_SESSION_KEY;
  }

  handlePermissionResponse(sessionId: string, toolId: string, action: 'allow' | 'deny'): boolean {
    // Parse session ID (callback data uses string, sessions use number)
    const id = parseStrictSessionId(sessionId);
    if (id === null) return false;
    const chatSession = this.sessionManager.getChatSession();
    const session = this.sessionManager.getSession(id)
      ?? (chatSession && chatSession.id === id ? chatSession : null);
    if (!session) return false;
    // Send permission response to Claude Code process via stdin
    const response = JSON.stringify({
      type: 'permission_response',
      permission_response: { id: toolId, allowed: action === 'allow' },
    });
    try {
      return session.sendPermissionResponse(response);
    } catch {
      // Session may have already exited
      return false;
    }
  }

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

    // Stop keyword detection - only when a session is busy
    if (STOP_KEYWORDS.has(text.trim().toLowerCase())) {
      const active = this.sessionManager.getActiveSession();
      const chatSession = this.sessionManager.getChatSession();
      if ((active && active.state === SessionState.Busy) || (chatSession && chatSession.state === SessionState.Busy)) {
        return this.handleCommand('stop', [], userId);
      }
      // No busy session — fall through to normal prompt handling
    }

    // Setup gate for chat (code sessions bypass this)
    if (!this.sessionManager.getActiveSession() && !this.userProfile.isSetupComplete(userId)) {
      return { type: 'setup_required', sessionId: 0, content: SETUP_REQUIRED_MESSAGE };
    }

    // Forward as prompt
    return this.handlePrompt(text, userId);
  }

  async handleMediaMessage(userId: number, message: MediaMessageInput): Promise<GatewayResponse> {
    if (!this.pairing.isPaired(userId)) {
      return { type: 'error', sessionId: 0, content: 'You are not paired. Use /pair <code> to connect, or /start for instructions.' };
    }

    if (!this.sessionManager.getActiveSession() && !this.userProfile.isSetupComplete(userId)) {
      return { type: 'setup_required', sessionId: 0, content: SETUP_REQUIRED_MESSAGE };
    }

    return this.handlePrompt(message.caption ?? '', userId, message.attachments);
  }

  private handleCommand(command: string, args: string[], userId: number): GatewayResponse | Promise<GatewayResponse> {
    const handler = this.commandHandlers.get(command);
    if (!handler) {
      return { type: 'error', sessionId: 0, content: `Unknown command: ${command}` };
    }
    return handler(args, userId);
  }

  private handleStart(userId: number): GatewayResponse {
    if (this.pairing.isPaired(userId)) {
      return {
        type: 'text',
        sessionId: 0,
        content: 'Welcome back! You\'re paired and ready.\n\nQuick start:\n• /new <path> — Start coding in a project\n• /setup — Set up your chat personality\n• Send any message to chat with me\n\nType /help for all commands.',
      };
    }
    return { type: 'text', sessionId: 0, content: 'Welcome to TeleClaude!\n\nTo get started:\n1. Run `teleclaude pair` on your host machine\n2. Send /pair <code> here with the code shown\n\nUse /help for all commands.' };
  }

  private handlePair(args: string[], userId: number): GatewayResponse {
    if (!args[0]) return { type: 'error', sessionId: 0, content: 'Usage: /pair <code>' };
    try {
      const ok = this.pairing.validateCode(args[0], userId);
      if (ok) return { type: 'text', sessionId: 0, content: 'Paired successfully! Use /new <path> to start a session.' };
      return { type: 'error', sessionId: 0, content: 'Invalid or expired pairing code.' };
    } catch (err: unknown) {
      return { type: 'error', sessionId: 0, content: err instanceof Error ? err.message : String(err) };
    }
  }

  private handleUnpair(): Promise<GatewayResponse> {
    return this.sessionManager.shutdownAll()
      .then(() => {
        this.pairing.unpair();
        return { type: 'text', sessionId: 0, content: 'Unpaired. Run `teleclaude pair` on host to reconnect.' } as GatewayResponse;
      })
      .catch((err: unknown) => ({
        type: 'error' as const,
        sessionId: 0,
        content: err instanceof Error ? err.message : String(err),
      }));
  }

  private handleNew(args: string[]): GatewayResponse {
    const raw = args.join(' ').trim();
    if (!raw) return { type: 'error', sessionId: 0, content: 'Usage: /new <directory_path>' };
    const cwd = nodePath.resolve(raw.startsWith('~') ? os.homedir() + raw.slice(1) : raw);
    if (!isPathAllowed(cwd)) {
      return { type: 'error', sessionId: 0, content: 'Access to that path is not allowed.' };
    }
    try {
      const stat = fs.statSync(cwd);
      if (!stat.isDirectory()) {
        return { type: 'error', sessionId: 0, content: 'Path is not a directory.' };
      }
    } catch {
      return { type: 'error', sessionId: 0, content: 'Directory does not exist.' };
    }
    const realPath = fs.realpathSync(cwd);
    if (!isPathAllowed(realPath)) {
      return { type: 'error', sessionId: 0, content: 'Path not allowed (symlink to restricted location).' };
    }
    try {
      const session = this.sessionManager.createSession(realPath);
      const key = createSessionKey('code', 'project', realPath);
      this.sessionKeys.set(session.id, key);
      return { type: 'text', sessionId: session.id, content: `Session #${session.id} created at \`${cwd}\`` };
    } catch (err: unknown) {
      return { type: 'error', sessionId: 0, content: err instanceof Error ? err.message : String(err) };
    }
  }

  private handleSessions(): GatewayResponse {
    const sessions = this.sessionManager.listSessions();
    if (sessions.length === 0) return { type: 'text', sessionId: 0, content: 'No active sessions. Use /new <path> to create one.' };
    const active = this.sessionManager.getActiveSession();
    const list = sessions.map((s) => {
      const marker = s.id === active?.id ? ' <- active' : '';
      const stateIcon = s.state === 'busy' ? '[busy]' : s.state === 'idle' ? '[idle]' : '[warn]';
      const key = this.sessionKeys.get(s.id);
      const keyLabel = key ? ` [${key.raw}]` : '';
      return `#${s.id} ${stateIcon} \`${s.cwd}\` (${s.model})${keyLabel}${marker}`;
    }).join('\n');
    return { type: 'text', sessionId: 0, content: `Sessions:\n${list}` };
  }

  private handleSwitch(args: string[]): GatewayResponse {
    const id = parseStrictSessionId(args[0]);
    if (id === null) return { type: 'error', sessionId: 0, content: 'Usage: /switch <session_id>' };
    try {
      this.sessionManager.switchSession(id);
      return { type: 'text', sessionId: id, content: `Switched to session #${id}`, switchedSessionId: id };
    } catch (err: unknown) {
      return { type: 'error', sessionId: 0, content: err instanceof Error ? err.message : String(err) };
    }
  }

  private handleStop(): GatewayResponse {
    const active = this.sessionManager.getActiveSession();
    if (active && active.state === SessionState.Busy) {
      active.stop();
      return { type: 'text', sessionId: active.id, content: 'Stopping current execution...' };
    }
    const chatSession = this.sessionManager.getChatSession();
    if (chatSession && chatSession.state === SessionState.Busy) {
      chatSession.stop();
      return { type: 'text', sessionId: 0, content: 'Chat session stopped.' };
    }
    return { type: 'error', sessionId: 0, content: 'No active session.' };
  }

  private handleKill(args: string[]): GatewayResponse {
    const killId = parseStrictSessionId(args[0]);
    if (killId === null) return { type: 'error', sessionId: 0, content: 'Usage: /kill <session_id>' };
    try {
      this.sessionManager.killSession(killId);
      this.sessionKeys.delete(killId);
      return { type: 'text', sessionId: 0, content: `Session #${killId} killed.` };
    } catch (err: unknown) {
      return { type: 'error', sessionId: 0, content: err instanceof Error ? err.message : String(err) };
    }
  }

  private handleCompact(): GatewayResponse {
    const active = this.sessionManager.getActiveSession();
    if (!active) return { type: 'error', sessionId: 0, content: 'No active session.' };
    if (active.state === 'busy') {
      return { type: 'error', sessionId: active.id, content: 'Session is busy. Wait for it to finish or use /stop first.' };
    }
    active.sendPrompt('/compact');
    return { type: 'text', sessionId: active.id, content: 'Compacting context...' };
  }

  private handleClear(): GatewayResponse {
    const active = this.sessionManager.getActiveSession();
    if (!active) {
      const chatSession = this.sessionManager.getChatSession();
      if (chatSession) {
        this.sessionManager.resetChatSession();
        return { type: 'text', sessionId: 0, content: 'Chat session cleared.' };
      }
      return { type: 'error', sessionId: 0, content: 'No active session.' };
    }
    if (active.state === SessionState.Busy) {
      return { type: 'error', sessionId: active.id, content: 'Session is busy. Use /stop first.' };
    }
    try {
      active.sendPrompt('/clear');
      return { type: 'text', sessionId: active.id, content: 'Context cleared.' };
    } catch (err: unknown) {
      return { type: 'error', sessionId: 0, content: err instanceof Error ? err.message : String(err) };
    }
  }

  private handleModel(args: string[]): GatewayResponse {
    if (!args[0]) {
      return { type: 'text', sessionId: 0, content: `Current model: ${this.settings.getModel()}` };
    }
    try {
      this.settings.setModel(args[0]);
    } catch (err: unknown) {
      return { type: 'error', sessionId: 0, content: err instanceof Error ? err.message : String(err) };
    }
    this.sessionManager.resetChatSession();
    return { type: 'text', sessionId: 0, content: `Model changed to ${this.settings.getModel()}. Chat session will restart with new model.` };
  }

  private handleThinking(args: string[]): GatewayResponse {
    if (!args[0]) {
      const current = this.settings.getEffort();
      return { type: 'text', sessionId: 0, content: `Current thinking: ${current ?? 'default'}` };
    }
    try {
      this.settings.setEffort(args[0]);
    } catch (err: unknown) {
      return { type: 'error', sessionId: 0, content: err instanceof Error ? err.message : String(err) };
    }
    this.sessionManager.resetChatSession();
    return { type: 'text', sessionId: 0, content: `Thinking set to ${args[0]}. Chat session will restart with new setting.` };
  }

  private handleCost(): GatewayResponse {
    const global = this.sessionManager.getGlobalCost();
    const active = this.sessionManager.getActiveSession();
    let content = `Global: $${global.totalCost.toFixed(4)} | ${global.turnCount} turns | ${(global.totalDuration / 1000).toFixed(1)}s`;
    if (active) {
      const sc = this.sessionManager.getSessionCost(active.id);
      if (sc) {
        content += `\nSession #${active.id}: $${sc.totalCost.toFixed(4)} | ${sc.turnCount} turns`;
      }
    }
    return { type: 'text', sessionId: 0, content };
  }

  private handleMemory(args: string[]): GatewayResponse {
    const memoriesDir = nodePath.resolve(this.getDataDir(), 'memories');
    if (args[0] === 'clear') {
      try {
        const entries = fs.readdirSync(memoriesDir);
        let cleared = 0;
        for (const f of entries) {
          const fullPath = nodePath.join(memoriesDir, f);
          try {
            if (fs.statSync(fullPath).isFile()) {
              fs.unlinkSync(fullPath);
              cleared++;
            }
          } catch { /* skip entries that can't be stat'd or deleted */ }
        }
        return { type: 'text', sessionId: 0, content: `Cleared ${cleared} memory file(s).` };
      } catch {
        return { type: 'text', sessionId: 0, content: 'No memories directory found.' };
      }
    }
    try {
      const files = fs.readdirSync(memoriesDir);
      if (files.length === 0) {
        return { type: 'text', sessionId: 0, content: 'No memories saved yet.' };
      }
      const list = files.map((f) => {
        try {
          const stat = fs.statSync(nodePath.join(memoriesDir, f));
          const sizeKb = (stat.size / 1024).toFixed(1);
          return `• ${f} (${sizeKb}KB)`;
        } catch {
          return `• ${f}`;
        }
      }).join('\n');
      return { type: 'text', sessionId: 0, content: `Memories (${files.length} files):\n${list}` };
    } catch {
      return { type: 'text', sessionId: 0, content: 'No memories directory found.' };
    }
  }

  private handleStatus(): GatewayResponse {
    const sessions = this.sessionManager.listSessions();
    const active = this.sessionManager.getActiveSession();
    const chatSession = this.sessionManager.getChatSession();
    const global = this.sessionManager.getGlobalCost();
    const lines = [
      'TeleClaude Status',
      `Sessions: ${sessions.length}`,
      `Active: ${active ? `#${active.id}` : 'none'}`,
      `Chat: ${chatSession ? `#${chatSession.id} [${chatSession.state}]` : 'none'}`,
      `Cost: $${global.totalCost.toFixed(4)} | ${global.turnCount} turns`,
    ];
    return { type: 'status', sessionId: 0, content: lines.join('\n') };
  }

  private handleSetup(args: string[], userId: number): GatewayResponse {
    const raw = args.join(' ');
    const parts = raw.split('|').map((s) => s.trim());
    if (parts.length < 5 || parts.some((p) => !p)) {
      return { type: 'error', sessionId: 0, content: `Usage: ${SETUP_USAGE}\n\nExample:\n${SETUP_EXAMPLE}` };
    }
    try {
      this.userProfile.setProfile(userId, {
        botName: parts[0],
        botPersonality: parts[1],
        userName: parts[2],
        userPronouns: parts[3],
        language: parts[4],
      });
    } catch (err: unknown) {
      return { type: 'error', sessionId: 0, content: err instanceof Error ? err.message : String(err) };
    }
    const savedProfile = this.userProfile.getProfile(userId) ?? {
      botName: parts[0],
      botPersonality: parts[1],
      userName: parts[2],
      userPronouns: parts[3],
      language: parts[4],
    };
    const displayName = savedProfile.botName || 'TeleClaude';
    const styleSummary = savedProfile.botPersonality || 'natural, warm, adaptive';
    const pairedName = savedProfile.userName || 'the paired user';
    const pronouns = savedProfile.userPronouns || "match the user's lead naturally";
    const language = savedProfile.language || 'match the user';
    this.sessionManager.resetChatSession();
    return { type: 'text', sessionId: 0, content: `Setup complete! ${displayName} is ready to chat.\n\nName: ${displayName}\nChat style: ${styleSummary}\nYour name: ${pairedName}\nPronouns: ${pronouns}\nLanguage: ${language}\n\nSend any message to start chatting!` };
  }

  private handlePersona(args: string[], userId: number): GatewayResponse {
    const style = args.join(' ').trim();
    if (!style) {
      return { type: 'error', sessionId: 0, content: 'Usage: /persona <style>\nExample: /persona funny, warm, emoji lover' };
    }
    const current = this.userProfile.getProfile(userId);
    if (!current) {
      return { type: 'error', sessionId: 0, content: 'Run /setup first to create your profile.' };
    }
    this.userProfile.setProfile(userId, { ...current, botPersonality: style });
    this.sessionManager.resetChatSession();
    return { type: 'text', sessionId: 0, content: `Personality updated to: ${style}\nChat session reset with new style.` };
  }

  private handleResume(args: string[]): GatewayResponse {
    const uuid = args[0];
    if (!uuid) return { type: 'error', sessionId: 0, content: 'Usage: /resume <session-uuid>' };
    if (!isValidUUID(uuid)) {
      return { type: 'error', sessionId: 0, content: 'Invalid UUID format. Expected: /resume xxxxxxxx-xxxx-4xxx-xxxx-xxxxxxxxxxxx' };
    }
    try {
      // Reset first — createChatSession replaces the chat session internally
      this.sessionManager.resetChatSession();
    } catch { /* ignore — may not have an active chat session */ }
    try {
      const session = this.sessionManager.createChatSession(undefined, uuid);
      return { type: 'text', sessionId: session.id, content: `Resuming session ${uuid}...` };
    } catch (err: unknown) {
      return { type: 'error', sessionId: 0, content: err instanceof Error ? err.message : String(err) };
    }
  }

  private handleDoctor(userId: number): GatewayResponse {
    const lines: string[] = ['TeleClaude Diagnostics', ''];

    const paired = this.pairing.isPaired(userId);
    lines.push(`Pairing: ${paired ? 'paired' : 'not paired'}`);

    const sessions = this.sessionManager.listSessions();
    const active = this.sessionManager.getActiveSession();
    const chatSession = this.sessionManager.getChatSession();
    lines.push(`Code sessions: ${sessions.length}${active ? ` (active: #${active.id})` : ''}`);
    lines.push(`Chat session: ${chatSession ? `#${chatSession.id} [${chatSession.state}]` : 'none'}`);

    const claudeCheck = spawnSync('which', ['claude'], { encoding: 'utf-8' });
    const claudePath = claudeCheck.stdout?.trim();
    lines.push(`Claude binary: ${claudePath || 'not found in PATH'}`);

    const botTokenSet = !!process.env.TELEGRAM_BOT_TOKEN;
    lines.push(`TELEGRAM_BOT_TOKEN: ${botTokenSet ? 'set' : 'missing'}`);

    const dataDir = this.getDataDir();
    let dataDirStatus: string;
    try {
      const stat = fs.statSync(dataDir);
      dataDirStatus = stat.isDirectory() ? `ok (${dataDir})` : `not a directory (${dataDir})`;
    } catch {
      dataDirStatus = `missing (${dataDir})`;
    }
    lines.push(`Data directory: ${dataDirStatus}`);

    const memoryDir = nodePath.join(dataDir, 'memories');
    let memoryDirStatus: string;
    try {
      const stat = fs.statSync(memoryDir);
      memoryDirStatus = stat.isDirectory() ? `ok (${memoryDir})` : `not a directory`;
    } catch {
      memoryDirStatus = 'missing';
    }
    lines.push(`Memory directory: ${memoryDirStatus}`);

    lines.push('');
    lines.push(`Node.js: ${process.version}`);
    lines.push(`Platform: ${process.platform}`);

    return { type: 'text', sessionId: 0, content: lines.join('\n') };
  }

  private handleHelp(): GatewayResponse {
    return {
      type: 'text',
      sessionId: 0,
      content: [
        'TeleClaude Commands',
        '',
        '/setup <name>|<style>|<your_name>|<pronouns>|<lang> - Set up chat style',
        '/persona <style> - Quick personality change (e.g. funny, sarcastic, emoji-heavy)',
        '/new <path> - Create session at directory',
        '/sessions - List active sessions',
        '/switch <id> - Switch active session',
        '/stop - Stop current execution',
        '/clear - Clear conversation context',
        '/kill <id> - Kill a session',
        '/compact - Compact context',
        '/resume <uuid> - Resume a previous session by UUID',
        '/model [name] - Show or set model (sonnet, opus, haiku, etc.)',
        '/thinking [level] - Show or set thinking (low, medium, high, max)',
        '/cost - Show cost tracking',
        '/memory [clear] - List or clear saved memories',
        '/status - Show status',
        '/doctor - Show diagnostic report',
        '/unpair - Disconnect from host',
        '/help - Show this help',
        '',
        'Any other text is sent as a prompt.',
      ].join('\n'),
    };
  }

  private handlePrompt(text: string, userId?: number, attachments?: MediaAttachmentInput[]): GatewayResponse {
    // Route to active code session if available (key: code:project:<path>)
    const codeSession = this.sessionManager.getActiveSession();
    if (codeSession) {
      try {
        if (attachments?.length) {
          codeSession.sendUserMessage(this.buildMediaBlocks(text, attachments));
        } else {
          codeSession.sendPrompt(text);
        }
      } catch (err: unknown) {
        return { type: 'error', sessionId: codeSession.id, content: err instanceof Error ? err.message : String(err) };
      }
      return { type: 'text', sessionId: codeSession.id, content: '' };
    }

    // Fallback to chat session (key: chat:main:default) — require setup if no profile exists
    const customPrompt = userId ? this.userProfile.buildSystemPrompt(userId) : null;
    if (!customPrompt && userId && !this.userProfile.isSetupComplete(userId)) {
      return { type: 'setup_required', sessionId: 0, content: SETUP_REQUIRED_MESSAGE };
    }

    let chatSession = this.sessionManager.getChatSession();
    if (chatSession?.state === SessionState.TimedOut) {
      this.sessionManager.resetChatSession();
      chatSession = null;
    }

    try {
      chatSession ??= this.sessionManager.createChatSession(customPrompt ?? undefined);
    } catch (err: unknown) {
      return { type: 'error', sessionId: 0, content: err instanceof Error ? err.message : String(err) };
    }

    try {
      if (attachments?.length) {
        chatSession.sendUserMessage(this.buildMediaBlocks(text, attachments));
      } else {
        chatSession.sendPrompt(text);
      }
    } catch (err: unknown) {
      return { type: 'error', sessionId: chatSession.id, content: err instanceof Error ? err.message : String(err) };
    }
    return { type: 'text', sessionId: chatSession.id, content: '' };
  }

  private buildMediaBlocks(text: string, attachments: MediaAttachmentInput[]): UserInputContentBlock[] {
    const blocks: UserInputContentBlock[] = [];
    const promptText = text.trim() || 'Please analyze the attached file(s).';
    blocks.push({ type: 'text', text: promptText });

    const fallbackPaths: string[] = [];
    for (const attachment of attachments) {
      if (attachment.base64Data) {
        blocks.push({
          type: 'image',
          source: {
            type: 'base64',
            media_type: attachment.mimeType,
            data: attachment.base64Data,
          },
        });
      } else if (attachment.filePath) {
        fallbackPaths.push(attachment.filePath);
      }
    }

    if (fallbackPaths.length > 0) {
      blocks.push({
        type: 'text',
        text: `Use local file path(s) for analysis:\n${fallbackPaths.join('\n')}`,
      });
    }

    return blocks;
  }
}
