// tests/integration/full-flow.test.ts
//
// End-to-end integration tests for the TeleClaude pipeline.
// Mocks only the two external boundaries:
//   - node:child_process  (no real Claude Code process is spawned)
//   - node:fs             (no real filesystem access for pairing files)
//
// Everything else – Gateway, SessionManager, PairingManager, Session,
// StreamParser – runs as real production code.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';

// ---------------------------------------------------------------------------
// vi.hoisted – values created before vi.mock factories run
// ---------------------------------------------------------------------------

const { fsStore, mockFns, lastProc } = vi.hoisted(() => {
  const fsStore: Record<string, string> = {};

  const mockFns = {
    readFileSync: vi.fn((filePath: unknown): string => {
      const key = String(filePath);
      if (key in fsStore) return fsStore[key];
      throw Object.assign(new Error(`ENOENT: '${key}'`), { code: 'ENOENT' });
    }),
    writeFileSync: vi.fn((filePath: unknown, data: unknown) => {
      fsStore[String(filePath)] = String(data);
    }),
    existsSync: vi.fn((filePath: unknown) => String(filePath) in fsStore),
    unlinkSync: vi.fn((filePath: unknown) => { delete fsStore[String(filePath)]; }),
    mkdirSync: vi.fn(),
    readdirSync: vi.fn(() => []),
    statSync: vi.fn((filePath: unknown) => {
      const p = String(filePath);
      if (p.startsWith('/tmp')) return { isDirectory: () => true };
      throw Object.assign(new Error(`ENOENT: '${p}'`), { code: 'ENOENT' });
    }),
    realpathSync: vi.fn((filePath: unknown) => String(filePath)),
    renameSync: vi.fn(),
    chmodSync: vi.fn(),
  };

  // Shared reference so tests can reach the most-recently-spawned mock process
  const lastProc = { current: null as any };

  return { fsStore, mockFns, lastProc };
});

// ---------------------------------------------------------------------------
// child_process mock
// ---------------------------------------------------------------------------

vi.mock('node:child_process', () => {
  const { EventEmitter } = require('node:events');

  class MockChildProcess extends EventEmitter {
    stdin = Object.assign(new EventEmitter(), { write: vi.fn(), end: vi.fn() });
    stdout = new EventEmitter();
    stderr = new EventEmitter();
    pid = 99999;
    kill = vi.fn();

    pushStdout(line: string) {
      this.stdout.emit('data', Buffer.from(line + '\n'));
    }
  }

  return {
    spawn: vi.fn(() => {
      const proc = new MockChildProcess();
      lastProc.current = proc;
      return proc;
    }),
    spawnSync: vi.fn(() => ({ status: 0, stdout: '/usr/bin/claude\n', stderr: '' })),
  };
});

// ---------------------------------------------------------------------------
// fs mock
// ---------------------------------------------------------------------------

vi.mock('node:fs', () => mockFns);

// ---------------------------------------------------------------------------
// Imports – after vi.mock declarations
// ---------------------------------------------------------------------------

import { Gateway } from '../../src/gateway/gateway.js';
import { SessionManager } from '../../src/core/session-manager.js';
import { PairingManager } from '../../src/gateway/pairing.js';
import { UserProfileManager } from '../../src/gateway/user-profile.js';
import { SettingsManager } from '../../src/gateway/settings.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const DATA_DIR = '/tmp/.teleclaude-test';
const USER_ID = 123456;

function buildStack(permissionMode = 'default') {
  const settings = new SettingsManager(DATA_DIR, 'sonnet');
  const sessionManager = new SessionManager({
    maxSessions: 3,
    getModel: () => settings.getModel(),
    getEffortArgs: () => settings.getEffortArgs(),
    permissionMode,
  });
  const pairing = new PairingManager(DATA_DIR, 300);
  const userProfile = new UserProfileManager(DATA_DIR, DATA_DIR + '/memories');
  const gateway = new Gateway(sessionManager, pairing, userProfile, settings, DATA_DIR);
  return { sessionManager, pairing, userProfile, settings, gateway };
}

/** Generate a code and immediately validate it so the user becomes paired. */
function doPairing(pairing: PairingManager, userId: number): void {
  const code = pairing.generateCode();
  pairing.validateCode(code, userId);
}

function buildAssistantLine(text: string, sessionId = 'uuid-1'): string {
  return JSON.stringify({
    type: 'assistant',
    message: { role: 'assistant', content: [{ type: 'text', text }] },
    session_id: sessionId,
  });
}

function buildToolUseLine(
  name: string,
  input: Record<string, unknown>,
  id = 't1',
  sessionId = 'uuid-1',
): string {
  return JSON.stringify({
    type: 'assistant',
    message: { content: [{ type: 'tool_use', id, name, input }] },
    session_id: sessionId,
  });
}

function buildResultLine(sessionId = 'uuid-1'): string {
  return JSON.stringify({
    type: 'result',
    subtype: 'success',
    is_error: false,
    duration_ms: 1000,
    result: 'done',
    session_id: sessionId,
    total_cost_usd: 0.05,
  });
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('Integration: full end-to-end flows', () => {
  beforeEach(() => {
    // Wipe the in-memory fs store and reset mocks before each test
    for (const key of Object.keys(fsStore)) {
      delete fsStore[key];
    }
    lastProc.current = null;
    vi.clearAllMocks();

    // Re-wire the statSync default behaviour after clearAllMocks resets it
    mockFns.statSync.mockImplementation((filePath: unknown) => {
      const p = String(filePath);
      if (p.startsWith('/tmp')) return { isDirectory: () => true };
      throw Object.assign(new Error(`ENOENT: '${p}'`), { code: 'ENOENT' });
    });

    mockFns.existsSync.mockImplementation((filePath: unknown) => String(filePath) in fsStore);

    mockFns.readFileSync.mockImplementation((filePath: unknown): string => {
      const key = String(filePath);
      if (key in fsStore) return fsStore[key];
      throw Object.assign(new Error(`ENOENT: '${key}'`), { code: 'ENOENT' });
    });

    mockFns.writeFileSync.mockImplementation((filePath: unknown, data: unknown) => {
      fsStore[String(filePath)] = String(data);
    });

    mockFns.readdirSync.mockImplementation(() => []);

    mockFns.realpathSync.mockImplementation((filePath: unknown) => String(filePath));

    mockFns.unlinkSync.mockImplementation((filePath: unknown) => {
      delete fsStore[String(filePath)];
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // -------------------------------------------------------------------------
  // 1. Pairing flow
  // -------------------------------------------------------------------------
  describe('Pairing flow', () => {
    it('generates a 6-char code and marks user as paired after validation', () => {
      const { pairing } = buildStack();

      const code = pairing.generateCode();
      expect(code).toMatch(/^[A-Z0-9]{6}$/);
      expect(pairing.isPaired(USER_ID)).toBe(false);

      const ok = pairing.validateCode(code, USER_ID);
      expect(ok).toBe(true);
      expect(pairing.isPaired(USER_ID)).toBe(true);
    });

    it('rejects an incorrect pairing code', () => {
      const { pairing } = buildStack();
      pairing.generateCode();

      const ok = pairing.validateCode('ZZZZZZ', USER_ID);
      expect(ok).toBe(false);
      expect(pairing.isPaired(USER_ID)).toBe(false);
    });

    it('gateway /pair command returns success message on valid code', async () => {
      const { pairing, gateway } = buildStack();
      const code = pairing.generateCode();

      const result = await gateway.handleMessage(USER_ID, `/pair ${code}`);
      expect(result.type).toBe('text');
      expect(result.content).toContain('Paired successfully');
      expect(pairing.isPaired(USER_ID)).toBe(true);
    });

    it('gateway /pair command returns error on invalid code', async () => {
      const { pairing, gateway } = buildStack();
      pairing.generateCode();

      const result = await gateway.handleMessage(USER_ID, '/pair BADCODE');
      expect(result.type).toBe('error');
      expect(result.content).toContain('Invalid');
    });
  });

  // -------------------------------------------------------------------------
  // 2. Session creation flow
  // -------------------------------------------------------------------------
  describe('Session creation flow', () => {
    it('/new creates a session and spawns a Claude Code process', async () => {
      const { pairing, gateway } = buildStack();
      doPairing(pairing, USER_ID);

      const result = await gateway.handleMessage(USER_ID, '/new /tmp/project');
      expect(result.type).toBe('text');
      expect(result.content).toContain('Session #1');
      expect(result.content).toContain('/tmp/project');

      const { spawn } = await import('node:child_process');
      expect(spawn).toHaveBeenCalledWith(
        'claude',
        expect.arrayContaining([
          '-p',
          '--output-format', 'stream-json',
          '--input-format', 'stream-json',
          '--verbose',
          '--model', 'sonnet',
          '--permission-mode', 'default',
        ]),
        expect.objectContaining({
          cwd: '/tmp/project',
          env: expect.objectContaining({ CLAUDECODE: '' }),
        }),
      );
    });

    it('/new sets the new session as the active session', async () => {
      const { pairing, gateway, sessionManager } = buildStack();
      doPairing(pairing, USER_ID);

      await gateway.handleMessage(USER_ID, '/new /tmp/alpha');
      expect(sessionManager.getActiveSession()?.id).toBe(1);
    });

    it('/new with non-existent directory outside allowed paths returns an error', async () => {
      const { pairing, gateway } = buildStack();
      doPairing(pairing, USER_ID);

      const result = await gateway.handleMessage(USER_ID, '/new /nonexistent/path');
      expect(result.type).toBe('error');
      expect(result.content).toContain('not allowed');
    });

    it('/new with a path that is not a directory returns an error', async () => {
      const { pairing, gateway } = buildStack();
      doPairing(pairing, USER_ID);

      mockFns.statSync.mockReturnValueOnce({ isDirectory: () => false });

      const result = await gateway.handleMessage(USER_ID, '/new /tmp/somefile');
      expect(result.type).toBe('error');
      expect(result.content).toContain('not a directory');
    });
  });

  // -------------------------------------------------------------------------
  // 3. Prompt flow
  // -------------------------------------------------------------------------
  describe('Prompt flow', () => {
    it('user sends text → gateway routes to active session → JSON written to stdin', async () => {
      const { pairing, gateway } = buildStack();
      doPairing(pairing, USER_ID);
      await gateway.handleMessage(USER_ID, '/new /tmp/project');

      const proc = lastProc.current;

      const result = await gateway.handleMessage(USER_ID, 'fix the bug');
      // Empty content = prompt was forwarded (no immediate reply)
      expect(result.type).toBe('text');
      expect(result.content).toBe('');

      expect(proc.stdin.write).toHaveBeenCalledWith(
        JSON.stringify({ type: 'user', message: { role: 'user', content: 'fix the bug' } }) + '\n',
      );
    });

    it('assistant-text stdout lines are emitted as events on sessionManager', async () => {
      const { pairing, gateway, sessionManager } = buildStack();
      doPairing(pairing, USER_ID);
      await gateway.handleMessage(USER_ID, '/new /tmp/project');

      const receivedTexts: Array<{ sessionId: number; data: unknown }> = [];
      sessionManager.on('assistant-text', (payload) => receivedTexts.push(payload));

      await gateway.handleMessage(USER_ID, 'say hello');
      lastProc.current.pushStdout(buildAssistantLine('Hello there!'));

      expect(receivedTexts).toHaveLength(1);
      expect(receivedTexts[0].sessionId).toBe(1);
      expect(receivedTexts[0].data).toBe('Hello there!');
    });

    it('result event transitions session back to idle and is forwarded by sessionManager', async () => {
      const { pairing, gateway, sessionManager } = buildStack();
      doPairing(pairing, USER_ID);
      await gateway.handleMessage(USER_ID, '/new /tmp/project');

      const results: Array<{ sessionId: number; data: unknown }> = [];
      sessionManager.on('result', (payload) => results.push(payload));

      await gateway.handleMessage(USER_ID, 'do work');
      lastProc.current.pushStdout(buildResultLine());

      expect(results).toHaveLength(1);
      expect(results[0].sessionId).toBe(1);
      expect((results[0].data as any).type).toBe('result');
      expect((results[0].data as any).is_error).toBe(false);

      expect(sessionManager.getActiveSession()!.state).toBe('idle');
    });

    it('multi-line stdout in one data chunk is correctly parsed', async () => {
      const { pairing, gateway, sessionManager } = buildStack();
      doPairing(pairing, USER_ID);
      await gateway.handleMessage(USER_ID, '/new /tmp/project');

      const texts: string[] = [];
      sessionManager.on('assistant-text', ({ data }) => texts.push(data as string));

      await gateway.handleMessage(USER_ID, 'describe');

      const combined =
        buildAssistantLine('First part.') + '\n' + buildAssistantLine('Second part.');
      lastProc.current.stdout.emit('data', Buffer.from(combined + '\n'));

      expect(texts).toEqual(['First part.', 'Second part.']);
    });
  });

  // -------------------------------------------------------------------------
  // 4. Permission flow
  // -------------------------------------------------------------------------
  describe('Permission flow', () => {
    it('tool-use event emitted when Claude Code outputs a tool_use content block', async () => {
      const { pairing, gateway, sessionManager } = buildStack();
      doPairing(pairing, USER_ID);
      await gateway.handleMessage(USER_ID, '/new /tmp/project');

      const toolUses: Array<{ sessionId: number; data: unknown }> = [];
      sessionManager.on('tool-use', (payload) => toolUses.push(payload));

      await gateway.handleMessage(USER_ID, 'edit app.ts');
      lastProc.current.pushStdout(
        buildToolUseLine('Edit', { file_path: '/tmp/project/app.ts' }),
      );

      expect(toolUses).toHaveLength(1);
      expect(toolUses[0].sessionId).toBe(1);
      expect((toolUses[0].data as any).name).toBe('Edit');
      expect((toolUses[0].data as any).input.file_path).toBe('/tmp/project/app.ts');
    });

    it('allow decision writes permission JSON with allowed:true to session stdin', async () => {
      const { pairing, gateway, sessionManager } = buildStack();
      doPairing(pairing, USER_ID);
      await gateway.handleMessage(USER_ID, '/new /tmp/project');

      const proc = lastProc.current;
      const session = sessionManager.getActiveSession()!;

      await gateway.handleMessage(USER_ID, 'run command');
      proc.pushStdout(JSON.stringify({
        type: 'system',
        subtype: 'permission_required',
        tool_id: 'tool-xyz',
        tool_name: 'Bash',
        tool_input: { command: 'ls' },
      }));
      proc.stdin.write.mockClear();

      gateway.handlePermissionResponse(String(session.id), 'tool-xyz', 'allow');

      expect(proc.stdin.write).toHaveBeenCalledWith(
        JSON.stringify({
          type: 'permission_response',
          permission_response: { id: 'tool-xyz', allowed: true },
        }) + '\n',
      );
    });

    it('deny decision writes permission JSON with allowed:false to session stdin', async () => {
      const { pairing, gateway, sessionManager } = buildStack();
      doPairing(pairing, USER_ID);
      await gateway.handleMessage(USER_ID, '/new /tmp/project');

      const proc = lastProc.current;
      const session = sessionManager.getActiveSession()!;

      await gateway.handleMessage(USER_ID, 'run command');
      proc.pushStdout(JSON.stringify({
        type: 'system',
        subtype: 'permission_required',
        tool_id: 'tool-abc',
        tool_name: 'Bash',
        tool_input: { command: 'ls' },
      }));
      proc.stdin.write.mockClear();

      gateway.handlePermissionResponse(String(session.id), 'tool-abc', 'deny');

      expect(proc.stdin.write).toHaveBeenCalledWith(
        JSON.stringify({
          type: 'permission_response',
          permission_response: { id: 'tool-abc', allowed: false },
        }) + '\n',
      );
    });

    it('handlePermissionResponse for non-existent session id is a no-op', () => {
      const { pairing, gateway } = buildStack();
      doPairing(pairing, USER_ID);

      expect(() =>
        gateway.handlePermissionResponse('999', 'tool-x', 'allow'),
      ).not.toThrow();
    });

    it('handlePermissionResponse for invalid (NaN) session id is a no-op', () => {
      const { gateway } = buildStack();

      expect(() =>
        gateway.handlePermissionResponse('not-a-number', 'tool-x', 'allow'),
      ).not.toThrow();
    });
  });

  // -------------------------------------------------------------------------
  // 5. Multi-session flow
  // -------------------------------------------------------------------------
  describe('Multi-session flow', () => {
    it('creates two sessions and only the first is auto-set as active', async () => {
      const { pairing, gateway, sessionManager } = buildStack();
      doPairing(pairing, USER_ID);

      await gateway.handleMessage(USER_ID, '/new /tmp/alpha');
      await gateway.handleMessage(USER_ID, '/new /tmp/beta');

      expect(sessionManager.listSessions()).toHaveLength(2);
      expect(sessionManager.getActiveSession()?.id).toBe(1);
    });

    it('/switch changes active session and prompts go to the new active session', async () => {
      const { pairing, gateway } = buildStack();
      doPairing(pairing, USER_ID);

      await gateway.handleMessage(USER_ID, '/new /tmp/alpha');
      const procAlpha = lastProc.current;

      await gateway.handleMessage(USER_ID, '/new /tmp/beta');
      const procBeta = lastProc.current;

      await gateway.handleMessage(USER_ID, '/switch 2');
      await gateway.handleMessage(USER_ID, 'work on beta');

      expect(procBeta.stdin.write).toHaveBeenCalledWith(
        expect.stringContaining('work on beta'),
      );
      // Alpha's stdin was never touched
      expect(procAlpha.stdin.write).not.toHaveBeenCalled();
    });

    it('sessionManager forwards events from both sessions (filtering is the handler layer)', async () => {
      const { pairing, gateway, sessionManager } = buildStack();
      doPairing(pairing, USER_ID);

      await gateway.handleMessage(USER_ID, '/new /tmp/alpha');
      const procAlpha = lastProc.current;
      await gateway.handleMessage(USER_ID, '/new /tmp/beta');
      const procBeta = lastProc.current;

      const allEvents: Array<{ sessionId: number }> = [];
      sessionManager.on('assistant-text', (p) => allEvents.push(p));

      // Send prompt to session 1 and get a response
      await gateway.handleMessage(USER_ID, 'do something'); // goes to session 1 (active)
      procAlpha.pushStdout(buildAssistantLine('Alpha response'));

      // Switch to session 2, send prompt and get a response
      await gateway.handleMessage(USER_ID, '/switch 2');
      await gateway.handleMessage(USER_ID, 'beta task');
      procBeta.pushStdout(buildAssistantLine('Beta response'));

      expect(allEvents).toHaveLength(2);
      expect(allEvents[0].sessionId).toBe(1);
      expect(allEvents[1].sessionId).toBe(2);
    });

    it('/sessions lists both sessions with an active marker', async () => {
      const { pairing, gateway } = buildStack();
      doPairing(pairing, USER_ID);

      await gateway.handleMessage(USER_ID, '/new /tmp/alpha');
      await gateway.handleMessage(USER_ID, '/new /tmp/beta');

      const result = await gateway.handleMessage(USER_ID, '/sessions');
      expect(result.type).toBe('text');
      expect(result.content).toContain('#1');
      expect(result.content).toContain('#2');
      expect(result.content).toContain('<- active');
    });

    it('/kill removes a session from the list', async () => {
      const { pairing, gateway, sessionManager } = buildStack();
      doPairing(pairing, USER_ID);

      await gateway.handleMessage(USER_ID, '/new /tmp/alpha');
      await gateway.handleMessage(USER_ID, '/new /tmp/beta');

      await gateway.handleMessage(USER_ID, '/kill 2');
      expect(sessionManager.listSessions()).toHaveLength(1);
      expect(sessionManager.getSession(2)).toBeNull();
    });

    it('killing the active session auto-switches to the remaining session', async () => {
      const { pairing, gateway, sessionManager } = buildStack();
      doPairing(pairing, USER_ID);

      await gateway.handleMessage(USER_ID, '/new /tmp/alpha'); // id=1, becomes active
      await gateway.handleMessage(USER_ID, '/new /tmp/beta');  // id=2

      await gateway.handleMessage(USER_ID, '/kill 1');
      expect(sessionManager.getActiveSession()?.id).toBe(2);
    });
  });

  // -------------------------------------------------------------------------
  // 6. Error flows
  // -------------------------------------------------------------------------
  describe('Error flows', () => {
    it('unpaired user is rejected for prompt messages', async () => {
      const { gateway } = buildStack();

      const result = await gateway.handleMessage(USER_ID, 'hello there');
      expect(result.type).toBe('error');
      expect(result.content).toContain('pair');
    });

    it('unpaired user is rejected for /new command', async () => {
      const { gateway } = buildStack();

      const result = await gateway.handleMessage(USER_ID, '/new /tmp');
      expect(result.type).toBe('error');
      expect(result.content).toContain('pair');
    });

    it('unpaired user can still use /start and /help', async () => {
      const { gateway } = buildStack();

      const start = await gateway.handleMessage(USER_ID, '/start');
      expect(start.type).toBe('text');

      const help = await gateway.handleMessage(USER_ID, '/help');
      expect(help.type).toBe('text');
      expect(help.content).toContain('/new');
    });

    it('prompt routes to chat session when no active code session exists', async () => {
      const { pairing, gateway, userProfile } = buildStack();
      doPairing(pairing, USER_ID);
      userProfile.setProfile(USER_ID, { botName: 'Luna', botPersonality: 'cute', userName: 'Paul', userPronouns: 'anh/em', language: 'vi' });

      const result = await gateway.handleMessage(USER_ID, 'xin chào bạn');
      expect(result.type).toBe('text');
      expect(result.sessionId).toBeGreaterThan(0);
    });

    it('chat session spawns with default permission mode', async () => {
      const { pairing, gateway, userProfile } = buildStack();
      doPairing(pairing, USER_ID);
      userProfile.setProfile(USER_ID, { botName: 'Luna', botPersonality: 'cute', userName: 'Paul', userPronouns: 'anh/em', language: 'vi' });

      await gateway.handleMessage(USER_ID, 'hey there');

      const { spawn } = await import('node:child_process');
      expect(spawn).toHaveBeenCalledWith(
        'claude',
        expect.arrayContaining(['--permission-mode', 'default']),
        expect.any(Object),
      );
    });

    it('chat session respects configured bypass permission mode', async () => {
      const { pairing, gateway, userProfile } = buildStack('bypassPermissions');
      doPairing(pairing, USER_ID);
      userProfile.setProfile(USER_ID, { botName: 'Luna', botPersonality: 'cute', userName: 'Paul', userPronouns: 'anh/em', language: 'vi' });

      await gateway.handleMessage(USER_ID, 'hey there');

      const { spawn } = await import('node:child_process');
      expect(spawn).toHaveBeenCalledWith(
        'claude',
        expect.arrayContaining(['--permission-mode', 'bypassPermissions']),
        expect.any(Object),
      );
    });

    it('restarts a timed-out chat session on the next prompt', async () => {
      vi.useFakeTimers();

      try {
        const { pairing, gateway, userProfile, sessionManager } = buildStack('bypassPermissions');
        doPairing(pairing, USER_ID);
        userProfile.setProfile(USER_ID, { botName: 'Luna', botPersonality: 'cute', userName: 'Paul', userPronouns: 'anh/em', language: 'vi' });

        const firstResponse = await gateway.handleMessage(USER_ID, 'hãy làm việc này');
        const firstChatSession = sessionManager.getChatSession();
        const firstProcess = lastProc.current;

        expect(firstResponse.type).toBe('text');
        expect(firstChatSession).toBeTruthy();

        vi.advanceTimersByTime(300_001); // 5 minutes (prompt timeout)
        expect(firstChatSession?.state).toBe('timed-out');

        const retryResponse = await gateway.handleMessage(USER_ID, 'thử lại lần nữa');
        const replacementChatSession = sessionManager.getChatSession();

        expect(retryResponse.type).toBe('text');
        expect(retryResponse.sessionId).not.toBe(firstResponse.sessionId);
        expect(replacementChatSession).not.toBe(firstChatSession);
        expect(firstProcess.kill).toHaveBeenCalledWith('SIGKILL');
      } finally {
        vi.useRealTimers();
      }
    });

    it('second prompt to a busy session returns an error', async () => {
      const { pairing, gateway } = buildStack();
      doPairing(pairing, USER_ID);
      await gateway.handleMessage(USER_ID, '/new /tmp/project');

      // First prompt sets the session to busy
      await gateway.handleMessage(USER_ID, 'first task');

      // Second prompt while session is still busy
      const result = await gateway.handleMessage(USER_ID, 'second task');
      expect(result.type).toBe('error');
      expect(result.content).toContain('busy');
    });

    it('max sessions limit prevents creating more sessions than allowed', async () => {
      const settings = new SettingsManager(DATA_DIR, 'sonnet');
      const sessionManager = new SessionManager({
        maxSessions: 1,
        getModel: () => settings.getModel(),
        getEffortArgs: () => settings.getEffortArgs(),
      });
      const pairing = new PairingManager(DATA_DIR, 300);
      const userProfile = new UserProfileManager(DATA_DIR, DATA_DIR + '/memories');
      const gateway = new Gateway(sessionManager, pairing, userProfile, settings);
      doPairing(pairing, USER_ID);

      await gateway.handleMessage(USER_ID, '/new /tmp/alpha');

      const result = await gateway.handleMessage(USER_ID, '/new /tmp/beta');
      expect(result.type).toBe('error');
      expect(result.content).toContain('Maximum sessions');
    });

    it('/switch to non-existent session returns error', async () => {
      const { pairing, gateway } = buildStack();
      doPairing(pairing, USER_ID);
      await gateway.handleMessage(USER_ID, '/new /tmp/project');

      const result = await gateway.handleMessage(USER_ID, '/switch 99');
      expect(result.type).toBe('error');
      expect(result.content).toContain('not found');
    });

    it('/kill on non-existent session returns error', async () => {
      const { pairing, gateway } = buildStack();
      doPairing(pairing, USER_ID);

      const result = await gateway.handleMessage(USER_ID, '/kill 99');
      expect(result.type).toBe('error');
      expect(result.content).toContain('not found');
    });

    it('/stop when no active session returns error', async () => {
      const { pairing, gateway } = buildStack();
      doPairing(pairing, USER_ID);

      const result = await gateway.handleMessage(USER_ID, '/stop');
      expect(result.type).toBe('error');
      expect(result.content).toContain('No active session');
    });

    it('session crash emitted with session id on non-zero exit', async () => {
      const { pairing, gateway, sessionManager } = buildStack();
      doPairing(pairing, USER_ID);
      await gateway.handleMessage(USER_ID, '/new /tmp/project');

      const crashes: Array<{ sessionId: number; data: unknown }> = [];
      sessionManager.on('crashed', (payload) => crashes.push(payload));

      lastProc.current.emit('exit', 1, null);

      expect(crashes).toHaveLength(1);
      expect(crashes[0].sessionId).toBe(1);
      expect(crashes[0].data).toBe(1);
    });

    it('rate limit on pairing attempts throws after 5 failed tries for the same user', () => {
      const { pairing } = buildStack();
      pairing.generateCode();

      for (let i = 0; i < 5; i++) {
        pairing.validateCode('ZZZZZZ', USER_ID);
      }

      expect(() => pairing.validateCode('ZZZZZZ', USER_ID)).toThrow('Rate limit');
    });
  });

  // -------------------------------------------------------------------------
  // 7. Unpair flow
  // -------------------------------------------------------------------------
  describe('Unpair flow', () => {
    it('/unpair removes the pairing so the user is no longer recognised', async () => {
      const { pairing, gateway } = buildStack();
      doPairing(pairing, USER_ID);

      expect(pairing.isPaired(USER_ID)).toBe(true);

      const result = await gateway.handleMessage(USER_ID, '/unpair');
      expect(result.type).toBe('text');
      expect(result.content).toContain('Unpaired');
      expect(pairing.isPaired(USER_ID)).toBe(false);
    });

    it('after /unpair the user is blocked from sending prompts', async () => {
      const { pairing, gateway } = buildStack();
      doPairing(pairing, USER_ID);
      await gateway.handleMessage(USER_ID, '/unpair');

      const result = await gateway.handleMessage(USER_ID, 'hello again');
      expect(result.type).toBe('error');
      expect(result.content).toContain('pair');
    });
  });

  // -------------------------------------------------------------------------
  // 8. Additional gateway commands (coverage)
  // -------------------------------------------------------------------------
  describe('Additional gateway commands', () => {
    it('/compact sends /compact to the active session', async () => {
      const { pairing, gateway, sessionManager } = buildStack();
      doPairing(pairing, USER_ID);
      await gateway.handleMessage(USER_ID, '/new /tmp/project');

      const proc = lastProc.current;
      // Session must be idle to accept the prompt
      const result = await gateway.handleMessage(USER_ID, '/compact');

      expect(result.type).toBe('text');
      expect(result.content).toContain('Compacting');
      expect(proc.stdin.write).toHaveBeenCalledWith(
        expect.stringContaining('/compact'),
      );
    });

    it('/compact with no active session returns error', async () => {
      const { pairing, gateway } = buildStack();
      doPairing(pairing, USER_ID);

      const result = await gateway.handleMessage(USER_ID, '/compact');
      expect(result.type).toBe('error');
      expect(result.content).toContain('No active session');
    });

    it('/model with no arg shows current model', async () => {
      const { pairing, gateway } = buildStack();
      doPairing(pairing, USER_ID);

      const result = await gateway.handleMessage(USER_ID, '/model');
      expect(result.type).toBe('text');
      expect(result.content).toContain('sonnet');
    });

    it('/model with arg sets the model and returns confirmation', async () => {
      const { pairing, gateway } = buildStack();
      doPairing(pairing, USER_ID);

      const result = await gateway.handleMessage(USER_ID, '/model claude-opus-4');
      expect(result.type).toBe('text');
      expect(result.content).toContain('claude-opus-4');
    });

    it('/thinking with no arg shows default', async () => {
      const { pairing, gateway } = buildStack();
      doPairing(pairing, USER_ID);

      const result = await gateway.handleMessage(USER_ID, '/thinking');
      expect(result.type).toBe('text');
      expect(result.content).toContain('default');
    });

    it('/thinking max sets the effort level', async () => {
      const { pairing, gateway } = buildStack();
      doPairing(pairing, USER_ID);

      const result = await gateway.handleMessage(USER_ID, '/thinking max');
      expect(result.type).toBe('text');
      expect(result.content).toContain('max');
    });

    it('/thinking invalid returns error', async () => {
      const { pairing, gateway } = buildStack();
      doPairing(pairing, USER_ID);

      const result = await gateway.handleMessage(USER_ID, '/thinking invalid');
      expect(result.type).toBe('error');
      expect(result.content).toContain('Invalid');
    });

    it('/model change reflected in spawn args for next session', async () => {
      const { pairing, gateway } = buildStack();
      doPairing(pairing, USER_ID);

      await gateway.handleMessage(USER_ID, '/model claude-opus-4');
      await gateway.handleMessage(USER_ID, '/new /tmp/project');

      const { spawn } = await import('node:child_process');
      expect(spawn).toHaveBeenCalledWith(
        'claude',
        expect.arrayContaining(['--model', 'claude-opus-4']),
        expect.any(Object),
      );
    });

    it('/thinking change reflected in spawn args for next session', async () => {
      const { pairing, gateway } = buildStack();
      doPairing(pairing, USER_ID);

      await gateway.handleMessage(USER_ID, '/thinking high');
      await gateway.handleMessage(USER_ID, '/new /tmp/project');

      const { spawn } = await import('node:child_process');
      expect(spawn).toHaveBeenCalledWith(
        'claude',
        expect.arrayContaining(['--effort', 'high']),
        expect.any(Object),
      );
    });

    it('/status returns session count and active session info', async () => {
      const { pairing, gateway } = buildStack();
      doPairing(pairing, USER_ID);
      await gateway.handleMessage(USER_ID, '/new /tmp/project');

      const result = await gateway.handleMessage(USER_ID, '/status');
      expect(result.type).toBe('status');
      expect(result.content).toContain('Sessions: 1');
      expect(result.content).toContain('#1');
    });

    it('/status with no sessions shows "none" for active', async () => {
      const { pairing, gateway } = buildStack();
      doPairing(pairing, USER_ID);

      const result = await gateway.handleMessage(USER_ID, '/status');
      expect(result.type).toBe('status');
      expect(result.content).toContain('none');
    });

    it('isUserPaired returns true for a paired user', () => {
      const { pairing, gateway } = buildStack();
      doPairing(pairing, USER_ID);

      expect(gateway.isUserPaired(USER_ID)).toBe(true);
    });

    it('isUserPaired returns false for an unknown user', () => {
      const { gateway } = buildStack();

      expect(gateway.isUserPaired(999999)).toBe(false);
    });

    it('/new with missing argument returns usage error', async () => {
      const { pairing, gateway } = buildStack();
      doPairing(pairing, USER_ID);

      const result = await gateway.handleMessage(USER_ID, '/new');
      expect(result.type).toBe('error');
      expect(result.content).toContain('Usage');
    });

    it('/switch with non-numeric argument returns usage error', async () => {
      const { pairing, gateway } = buildStack();
      doPairing(pairing, USER_ID);

      const result = await gateway.handleMessage(USER_ID, '/switch abc');
      expect(result.type).toBe('error');
      expect(result.content).toContain('Usage');
    });

    it('/kill with non-numeric argument returns usage error', async () => {
      const { pairing, gateway } = buildStack();
      doPairing(pairing, USER_ID);

      const result = await gateway.handleMessage(USER_ID, '/kill abc');
      expect(result.type).toBe('error');
      expect(result.content).toContain('Usage');
    });

    it('/sessions with no sessions returns create-session hint', async () => {
      const { pairing, gateway } = buildStack();
      doPairing(pairing, USER_ID);

      const result = await gateway.handleMessage(USER_ID, '/sessions');
      expect(result.type).toBe('text');
      expect(result.content).toContain('/new');
    });

    it('/pair without a code argument returns usage error', async () => {
      const { pairing, gateway } = buildStack();
      pairing.generateCode();

      const result = await gateway.handleMessage(USER_ID, '/pair');
      expect(result.type).toBe('error');
      expect(result.content).toContain('Usage');
    });
  });

  // -------------------------------------------------------------------------
  // 9. Stop keyword context-awareness
  // -------------------------------------------------------------------------
  describe('Stop keyword context-awareness', () => {
    it('"stop" when no session is busy falls through to prompt handling', async () => {
      const { pairing, gateway, userProfile } = buildStack();
      doPairing(pairing, USER_ID);
      userProfile.setProfile(USER_ID, { botName: 'Luna', botPersonality: 'cute', userName: 'Paul', userPronouns: 'anh/em', language: 'vi' });

      // No session is busy – "stop" should be forwarded as a prompt (empty content reply)
      const result = await gateway.handleMessage(USER_ID, 'stop');
      expect(result.type).toBe('text');
      expect(result.content).toBe('');
    });

    it('"stop" when active session is busy triggers stop', async () => {
      const { pairing, gateway } = buildStack();
      doPairing(pairing, USER_ID);
      await gateway.handleMessage(USER_ID, '/new /tmp/project');

      // Put the session into busy state by sending a prompt
      await gateway.handleMessage(USER_ID, 'do some work');

      const result = await gateway.handleMessage(USER_ID, 'stop');
      expect(result.type).toBe('text');
      expect(result.content).toContain('Stopping');
    });

    it('"dừng" when active session is busy triggers stop', async () => {
      const { pairing, gateway } = buildStack();
      doPairing(pairing, USER_ID);
      await gateway.handleMessage(USER_ID, '/new /tmp/project');

      await gateway.handleMessage(USER_ID, 'do some work');

      const result = await gateway.handleMessage(USER_ID, 'dừng');
      expect(result.type).toBe('text');
      expect(result.content).toContain('Stopping');
    });

    it('"s" to idle chat session is treated as a prompt, not a stop', async () => {
      const { pairing, gateway, userProfile } = buildStack();
      doPairing(pairing, USER_ID);
      userProfile.setProfile(USER_ID, { botName: 'Luna', botPersonality: 'cute', userName: 'Paul', userPronouns: 'anh/em', language: 'vi' });

      // Chat session exists but is idle (no prompt yet)
      const result = await gateway.handleMessage(USER_ID, 's');
      // Falls through to prompt — empty text reply means it was forwarded
      expect(result.type).toBe('text');
      expect(result.content).toBe('');
    });

    it('"s" to busy chat session triggers stop', async () => {
      const { pairing, gateway, sessionManager, userProfile } = buildStack();
      doPairing(pairing, USER_ID);
      userProfile.setProfile(USER_ID, { botName: 'Luna', botPersonality: 'cute', userName: 'Paul', userPronouns: 'anh/em', language: 'vi' });

      // Create and busy the chat session
      await gateway.handleMessage(USER_ID, 'hello chat');
      const chatSession = sessionManager.getChatSession()!;
      expect(chatSession).not.toBeNull();
      // The chat session is already busy (we sent a prompt)

      const result = await gateway.handleMessage(USER_ID, 's');
      expect(result.type).toBe('text');
      // handleStop resets the chat session when it is busy
      expect(result.content).toContain('Chat session stopped.');
    });
  });

  // -------------------------------------------------------------------------
  // 10. Cost tracking
  // -------------------------------------------------------------------------
  describe('Cost tracking', () => {
    it('/cost shows $0.0000 before any results arrive', async () => {
      const { pairing, gateway } = buildStack();
      doPairing(pairing, USER_ID);

      const result = await gateway.handleMessage(USER_ID, '/cost');
      expect(result.type).toBe('text');
      expect(result.content).toContain('$0.0000');
    });

    it('/cost reflects accumulated cost after a result event', async () => {
      const { pairing, gateway } = buildStack();
      doPairing(pairing, USER_ID);
      await gateway.handleMessage(USER_ID, '/new /tmp/project');

      await gateway.handleMessage(USER_ID, 'do work');
      lastProc.current.pushStdout(buildResultLine());

      const result = await gateway.handleMessage(USER_ID, '/cost');
      expect(result.type).toBe('text');
      // buildResultLine uses total_cost_usd: 0.05
      expect(result.content).toContain('$0.0500');
      expect(result.content).toContain('1 turns');
    });

    it('/cost accumulates across multiple turns', async () => {
      const { pairing, gateway } = buildStack();
      doPairing(pairing, USER_ID);
      await gateway.handleMessage(USER_ID, '/new /tmp/project');

      // First turn
      await gateway.handleMessage(USER_ID, 'first task');
      lastProc.current.pushStdout(buildResultLine());

      // Second turn (session is now idle again after result)
      await gateway.handleMessage(USER_ID, 'second task');
      lastProc.current.pushStdout(buildResultLine());

      const result = await gateway.handleMessage(USER_ID, '/cost');
      expect(result.type).toBe('text');
      // Two turns × $0.05 = $0.10
      expect(result.content).toContain('$0.1000');
      expect(result.content).toContain('2 turns');
    });

    it('/cost includes per-session breakdown when a code session is active', async () => {
      const { pairing, gateway } = buildStack();
      doPairing(pairing, USER_ID);
      await gateway.handleMessage(USER_ID, '/new /tmp/project');

      await gateway.handleMessage(USER_ID, 'do work');
      lastProc.current.pushStdout(buildResultLine());

      const result = await gateway.handleMessage(USER_ID, '/cost');
      expect(result.type).toBe('text');
      expect(result.content).toContain('Session #1');
    });
  });

  // -------------------------------------------------------------------------
  // 11. Doctor command
  // -------------------------------------------------------------------------
  describe('Doctor command', () => {
    it('/doctor returns a diagnostic report', async () => {
      const { pairing, gateway } = buildStack();
      doPairing(pairing, USER_ID);

      const result = await gateway.handleMessage(USER_ID, '/doctor');
      expect(result.type).toBe('text');
      expect(result.content).toContain('TeleClaude Diagnostics');
    });

    it('/doctor includes Node.js version and platform', async () => {
      const { pairing, gateway } = buildStack();
      doPairing(pairing, USER_ID);

      const result = await gateway.handleMessage(USER_ID, '/doctor');
      expect(result.type).toBe('text');
      expect(result.content).toContain('Node.js');
      expect(result.content).toContain('Platform');
    });

    it('/doctor reports pairing status as paired', async () => {
      const { pairing, gateway } = buildStack();
      doPairing(pairing, USER_ID);

      const result = await gateway.handleMessage(USER_ID, '/doctor');
      expect(result.content).toContain('paired');
    });

    it('/doctor reports claude binary path from spawnSync', async () => {
      const { pairing, gateway } = buildStack();
      doPairing(pairing, USER_ID);

      const result = await gateway.handleMessage(USER_ID, '/doctor');
      // spawnSync mock returns stdout '/usr/bin/claude\n'
      expect(result.content).toContain('Claude binary');
      expect(result.content).toContain('/usr/bin/claude');
    });
  });

  // -------------------------------------------------------------------------
  // 12. Clear command
  // -------------------------------------------------------------------------
  describe('Clear command', () => {
    it('/clear with active idle session sends /clear prompt to session', async () => {
      const { pairing, gateway } = buildStack();
      doPairing(pairing, USER_ID);
      await gateway.handleMessage(USER_ID, '/new /tmp/project');

      const proc = lastProc.current;
      const result = await gateway.handleMessage(USER_ID, '/clear');

      expect(result.type).toBe('text');
      expect(result.content).toContain('Context cleared');
      expect(proc.stdin.write).toHaveBeenCalledWith(
        expect.stringContaining('/clear'),
      );
    });

    it('/clear with no session and no chat session returns error', async () => {
      const { pairing, gateway } = buildStack();
      doPairing(pairing, USER_ID);

      const result = await gateway.handleMessage(USER_ID, '/clear');
      expect(result.type).toBe('error');
      expect(result.content).toContain('No active session');
    });

    it('/clear with no code session but existing chat session resets chat', async () => {
      const { pairing, gateway, sessionManager, userProfile } = buildStack();
      doPairing(pairing, USER_ID);
      userProfile.setProfile(USER_ID, { botName: 'Luna', botPersonality: 'cute', userName: 'Paul', userPronouns: 'anh/em', language: 'vi' });

      // Create a chat session
      await gateway.handleMessage(USER_ID, 'hello');
      expect(sessionManager.getChatSession()).not.toBeNull();

      const result = await gateway.handleMessage(USER_ID, '/clear');
      expect(result.type).toBe('text');
      expect(result.content).toContain('Chat session cleared');
      expect(sessionManager.getChatSession()).toBeNull();
    });

    it('/clear with busy session returns error', async () => {
      const { pairing, gateway } = buildStack();
      doPairing(pairing, USER_ID);
      await gateway.handleMessage(USER_ID, '/new /tmp/project');

      // Put session into busy state
      await gateway.handleMessage(USER_ID, 'do work');

      const result = await gateway.handleMessage(USER_ID, '/clear');
      expect(result.type).toBe('error');
      expect(result.content).toContain('busy');
    });
  });
});
