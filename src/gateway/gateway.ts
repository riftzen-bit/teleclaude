// src/gateway/gateway.ts
import * as os from 'node:os';
import * as fs from 'node:fs';
import * as nodePath from 'node:path';
import { parseCommand } from './commands.js';
import type { PairingManager } from './pairing.js';
import type { UserProfileManager } from './user-profile.js';
import type { SettingsManager } from './settings.js';
import type { GatewayResponse } from '../core/types.js';
import type { Session } from '../core/session.js';
import type { SessionManager } from '../core/session-manager.js';

const UNAUTHENTICATED_COMMANDS = new Set(['start', 'pair', 'help']);

export class Gateway {
  constructor(
    private sessionManager: SessionManager,
    private pairing: PairingManager,
    private userProfile: UserProfileManager,
    private settings: SettingsManager,
  ) {}

  isUserPaired(userId: number): boolean {
    return this.pairing.isPaired(userId);
  }

  handlePermissionResponse(sessionId: string, toolId: string, action: 'allow' | 'deny'): void {
    // Parse session ID (callback data uses string, sessions use number)
    const id = parseInt(sessionId, 10);
    if (isNaN(id)) return;
    const session = this.sessionManager.getSession(id);
    if (!session) return;
    // Send permission response to Claude Code process via stdin
    const response = JSON.stringify({
      type: 'permission_response',
      permission_response: { id: toolId, allowed: action === 'allow' },
    });
    try {
      session.sendPermissionResponse(response);
    } catch {
      // Session may have already exited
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

    // Setup gate for chat (code sessions bypass this)
    if (!this.sessionManager.getActiveSession() && !this.userProfile.isSetupComplete(userId)) {
      return { type: 'setup_required', sessionId: 0, content: 'You need to set up your bot first!\n\nUse: /setup <bot_name> | <personality> | <your_name> | <pronouns> | <language>\n\nExample:\n/setup Luna | cute, playful, uses emoji a lot | Paul | anh/em | vi' };
    }

    // Forward as prompt
    return this.handlePrompt(text, userId);
  }

  private async handleCommand(command: string, args: string[], userId: number): Promise<GatewayResponse> {
    switch (command) {
      case 'start':
        return { type: 'text', sessionId: 0, content: 'Welcome to TeleClaude!\n\nTo get started:\n1. Run `teleclaude pair` on your host machine\n2. Send /pair <code> here with the code shown\n\nUse /help for all commands.' };

      case 'pair': {
        if (!args[0]) return { type: 'error', sessionId: 0, content: 'Usage: /pair <code>' };
        try {
          const ok = this.pairing.validateCode(args[0], userId);
          if (ok) return { type: 'text', sessionId: 0, content: 'Paired successfully! Use /new <path> to start a session.' };
          return { type: 'error', sessionId: 0, content: 'Invalid or expired pairing code.' };
        } catch (err: unknown) {
          return { type: 'error', sessionId: 0, content: err instanceof Error ? err.message : String(err) };
        }
      }

      case 'unpair':
        this.pairing.unpair();
        return { type: 'text', sessionId: 0, content: 'Unpaired. Run `teleclaude pair` on host to reconnect.' };

      case 'new': {
        if (!args[0]) return { type: 'error', sessionId: 0, content: 'Usage: /new <directory_path>' };
        const raw = args[0];
        const cwd = nodePath.resolve(raw.startsWith('~') ? os.homedir() + raw.slice(1) : raw);
        try {
          const stat = fs.statSync(cwd);
          if (!stat.isDirectory()) {
            return { type: 'error', sessionId: 0, content: 'Path is not a directory.' };
          }
        } catch {
          return { type: 'error', sessionId: 0, content: 'Directory does not exist.' };
        }
        try {
          const session = this.sessionManager.createSession(cwd);
          return { type: 'text', sessionId: session.id, content: `Session #${session.id} created at \`${cwd}\`` };
        } catch (err: unknown) {
          return { type: 'error', sessionId: 0, content: err instanceof Error ? err.message : String(err) };
        }
      }

      case 'sessions': {
        const sessions = this.sessionManager.listSessions();
        if (sessions.length === 0) return { type: 'text', sessionId: 0, content: 'No active sessions. Use /new <path> to create one.' };
        const active = this.sessionManager.getActiveSession();
        const list = sessions.map((s) => {
          const marker = s.id === active?.id ? ' <- active' : '';
          const stateIcon = s.state === 'busy' ? '[busy]' : s.state === 'idle' ? '[idle]' : '[warn]';
          return `#${s.id} ${stateIcon} \`${s.cwd}\` (${s.model})${marker}`;
        }).join('\n');
        return { type: 'text', sessionId: 0, content: `Sessions:\n${list}` };
      }

      case 'switch': {
        const id = parseInt(args[0], 10);
        if (isNaN(id)) return { type: 'error', sessionId: 0, content: 'Usage: /switch <session_id>' };
        try {
          this.sessionManager.switchSession(id);
          return { type: 'text', sessionId: id, content: `Switched to session #${id}` };
        } catch (err: unknown) {
          return { type: 'error', sessionId: 0, content: err instanceof Error ? err.message : String(err) };
        }
      }

      case 'stop': {
        const active = this.sessionManager.getActiveSession();
        if (!active) return { type: 'error', sessionId: 0, content: 'No active session.' };
        active.stop();
        return { type: 'text', sessionId: active.id, content: 'Stopping current execution...' };
      }

      case 'kill': {
        const killId = parseInt(args[0], 10);
        if (isNaN(killId)) return { type: 'error', sessionId: 0, content: 'Usage: /kill <session_id>' };
        try {
          this.sessionManager.killSession(killId);
          return { type: 'text', sessionId: 0, content: `Session #${killId} killed.` };
        } catch (err: unknown) {
          return { type: 'error', sessionId: 0, content: err instanceof Error ? err.message : String(err) };
        }
      }

      case 'compact': {
        const active = this.sessionManager.getActiveSession();
        if (!active) return { type: 'error', sessionId: 0, content: 'No active session.' };
        active.sendPrompt('/compact');
        return { type: 'text', sessionId: active.id, content: 'Compacting context...' };
      }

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
        return { type: 'text', sessionId: 0, content: `Model changed to ${this.settings.getModel()}. Chat session will restart with new model.` };
      }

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

      case 'status': {
        const sessions = this.sessionManager.listSessions();
        const active = this.sessionManager.getActiveSession();
        return {
          type: 'status',
          sessionId: 0,
          content: `TeleClaude Status\nSessions: ${sessions.length}\nActive: ${active ? `#${active.id}` : 'none'}`,
        };
      }

      case 'setup': {
        const raw = args.join(' ');
        const parts = raw.split('|').map((s) => s.trim());
        if (parts.length < 5 || parts.some((p) => !p)) {
          return { type: 'error', sessionId: 0, content: 'Usage: /setup <bot_name> | <personality> | <your_name> | <pronouns> | <language>\n\nExample:\n/setup Luna | cute, playful, uses emoji | Paul | anh/em | vi' };
        }
        this.userProfile.setProfile(userId, {
          botName: parts[0],
          botPersonality: parts[1],
          userName: parts[2],
          userPronouns: parts[3],
          language: parts[4],
        });
        // Kill existing chat session so next message uses new personality
        const existingChat = this.sessionManager.getChatSession();
        if (existingChat) {
          existingChat.kill();
        }
        return { type: 'text', sessionId: 0, content: `Setup complete! ${parts[0]} is ready to chat.\n\nBot: ${parts[0]}\nPersonality: ${parts[1]}\nYour name: ${parts[2]}\nPronouns: ${parts[3]}\nLanguage: ${parts[4]}\n\nSend any message to start chatting!` };
      }

      case 'help':
        return {
          type: 'text',
          sessionId: 0,
          content: [
            'TeleClaude Commands',
            '',
            '/setup <name>|<personality>|<your_name>|<pronouns>|<lang> - Set up bot personality',
            '/new <path> - Create session at directory',
            '/sessions - List active sessions',
            '/switch <id> - Switch active session',
            '/stop - Stop current execution',
            '/kill <id> - Kill a session',
            '/compact - Compact context',
            '/model [name] - Show or set model (sonnet, opus, haiku, etc.)',
            '/thinking [level] - Show or set thinking (low, medium, high, max)',
            '/status - Show status',
            '/unpair - Disconnect from host',
            '/help - Show this help',
            '',
            'Any other text is sent as a prompt.',
          ].join('\n'),
        };

      default:
        return { type: 'error', sessionId: 0, content: `Unknown command: ${command}` };
    }
  }

  private handlePrompt(text: string, userId?: number): GatewayResponse {
    // Route to active code session if available
    const codeSession = this.sessionManager.getActiveSession();
    if (codeSession) {
      try {
        codeSession.sendPrompt(text);
      } catch (err: unknown) {
        return { type: 'error', sessionId: codeSession.id, content: err instanceof Error ? err.message : String(err) };
      }
      return { type: 'text', sessionId: codeSession.id, content: '' };
    }

    // Fallback to chat session — require setup if no profile exists
    const customPrompt = userId ? this.userProfile.buildSystemPrompt(userId) : null;
    if (!customPrompt && userId && !this.userProfile.isSetupComplete(userId)) {
      return { type: 'setup_required', sessionId: 0, content: 'You need to set up your bot first!\n\nUse: /setup <bot_name> | <personality> | <your_name> | <pronouns> | <language>\n\nExample:\n/setup Luna | cute, playful, uses emoji a lot | Paul | anh/em | vi' };
    }
    const chatSession = this.sessionManager.getChatSession() ?? this.sessionManager.createChatSession(customPrompt ?? undefined);
    try {
      chatSession.sendPrompt(text);
    } catch (err: unknown) {
      return { type: 'error', sessionId: chatSession.id, content: err instanceof Error ? err.message : String(err) };
    }
    return { type: 'text', sessionId: chatSession.id, content: '' };
  }
}
