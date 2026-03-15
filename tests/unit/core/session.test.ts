// tests/unit/core/session.test.ts
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Session } from '../../../src/core/session.js';
import { SessionState, isToolResultEvent } from '../../../src/core/types.js';
import { EventEmitter } from 'node:events';
import * as child_process from 'node:child_process';

vi.mock('node:child_process');

function createMockProcess() {
  const proc = new EventEmitter() as any;
  const stdin = new EventEmitter() as any;
  stdin.write = vi.fn();
  stdin.end = vi.fn();
  proc.stdin = stdin;
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  proc.pid = 12345;
  proc.kill = vi.fn();
  return proc;
}

describe('Session', () => {
  let mockProc: any;

  beforeEach(() => {
    mockProc = createMockProcess();
    vi.mocked(child_process.spawn).mockReturnValue(mockProc);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('should spawn claude process with correct args', () => {
    const session = new Session({
      id: 1,
      cwd: '/home/user/project',
      model: 'sonnet',
    });
    session.start();

    expect(child_process.spawn).toHaveBeenCalledWith(
      'claude',
      expect.arrayContaining([
        '-p',
        '--output-format', 'stream-json',
        '--input-format', 'stream-json',
        '--include-partial-messages',
        '--verbose',
        '--model', 'sonnet',
      ]),
      expect.objectContaining({
        cwd: '/home/user/project',
        env: expect.objectContaining({ CLAUDECODE: '' }),
      }),
    );
  });

  it('should not pass TELEGRAM_BOT_TOKEN to child sessions', () => {
    process.env.TELEGRAM_BOT_TOKEN = 'secret-token';
    const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet' });

    session.start();

    const options = vi.mocked(child_process.spawn).mock.calls[0]?.[2] as { env: Record<string, string | undefined> };
    expect(options.env.CLAUDECODE).toBe('');
    expect(options.env.TELEGRAM_BOT_TOKEN).toBeUndefined();
    delete process.env.TELEGRAM_BOT_TOKEN;
  });

  it('should forward TMUX env var to child process when parent is in tmux', () => {
    const originalTmux = process.env.TMUX;
    process.env.TMUX = '/tmp/tmux-1000/default,12345,0';
    const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet' });

    session.start();

    const spawnCalls = vi.mocked(child_process.spawn).mock.calls;
    const lastCall = spawnCalls[spawnCalls.length - 1];
    const options = lastCall?.[2] as { env: Record<string, string | undefined> };
    expect(options.env.TMUX).toBe('/tmp/tmux-1000/default,12345,0');
    if (originalTmux === undefined) {
      delete process.env.TMUX;
    } else {
      process.env.TMUX = originalTmux;
    }
  });

  it('should not set TMUX env var when parent is not in tmux', () => {
    const originalTmux = process.env.TMUX;
    delete process.env.TMUX;
    const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet' });

    session.start();

    const spawnCalls = vi.mocked(child_process.spawn).mock.calls;
    const lastCall = spawnCalls[spawnCalls.length - 1];
    const options = lastCall?.[2] as { env: Record<string, string | undefined> };
    expect(options.env.TMUX).toBeUndefined();
    if (originalTmux !== undefined) {
      process.env.TMUX = originalTmux;
    }
  });

  it('should start in idle state', () => {
    const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet' });
    expect(session.state).toBe(SessionState.Idle);
  });

  it('should send prompt to stdin as JSON', () => {
    const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet' });
    session.start();
    session.sendPrompt('fix the bug');

    expect(mockProc.stdin.write).toHaveBeenCalledWith(
      JSON.stringify({ type: 'user', message: { role: 'user', content: 'fix the bug' } }) + '\n',
    );
  });

  it('should transition to busy when prompt is sent', () => {
    const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet' });
    session.start();
    session.sendPrompt('hello');

    expect(session.state).toBe(SessionState.Busy);
  });

  it('should throw when sending prompt before session start', () => {
    const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet' });

    expect(() => session.sendPrompt('hello')).toThrow('Session not started');
  });

  it('should throw when sending permission response before session start', () => {
    const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet' });

    expect(() => session.sendPermissionResponse('{"type":"permission_response"}')).toThrow('Session not started');
  });

  it('should send multimodal message blocks to stdin', () => {
    const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet' });
    session.start();
    session.sendUserMessage([
      { type: 'text', text: 'analyze this image' },
      {
        type: 'image',
        source: {
          type: 'base64',
          media_type: 'image/jpeg',
          data: 'AQID',
        },
      },
    ]);

    expect(mockProc.stdin.write).toHaveBeenCalledWith(
      JSON.stringify({
        type: 'user',
        message: {
          role: 'user',
          content: [
            { type: 'text', text: 'analyze this image' },
            {
              type: 'image',
              source: {
                type: 'base64',
                media_type: 'image/jpeg',
                data: 'AQID',
              },
            },
          ],
        },
      }) + '\n',
    );
    expect(session.state).toBe(SessionState.Busy);
  });

  it('should transition to idle when result event is received', () => {
    const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet' });
    session.start();
    session.sendPrompt('hello');

    // Simulate result event from Claude Code
    mockProc.stdout.emit('data', Buffer.from(
      '{"type":"result","subtype":"success","is_error":false,"duration_ms":100,"result":"done","session_id":"x","total_cost_usd":0.01}\n'
    ));

    expect(session.state).toBe(SessionState.Idle);
  });

  it('should emit assistant-text events', () => {
    const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet' });
    const texts: string[] = [];
    session.on('assistant-text', (text) => texts.push(text));
    session.start();

    mockProc.stdout.emit('data', Buffer.from(
      '{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"Hello!"}]},"session_id":"x"}\n'
    ));

    expect(texts).toEqual(['Hello!']);
  });

  it('should emit tool-use events', () => {
    const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet' });
    const tools: any[] = [];
    session.on('tool-use', (tool) => tools.push(tool));
    session.start();

    mockProc.stdout.emit('data', Buffer.from(
      '{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"t1","name":"Edit","input":{"file":"/a.ts"}}]},"session_id":"x"}\n'
    ));

    expect(tools).toHaveLength(1);
    expect(tools[0].name).toBe('Edit');
  });

  it('should emit stderr events from the spawned process', () => {
    const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet' });
    const stderrChunks: string[] = [];
    session.on('stderr', (chunk) => stderrChunks.push(chunk));
    session.start();

    mockProc.stderr.emit('data', Buffer.from('something happened'));

    expect(stderrChunks).toEqual(['something happened']);
  });

  it('should handle process crash and emit crashed event', () => {
    const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet' });
    const crashes: number[] = [];
    session.on('crashed', (code) => crashes.push(code));
    session.start();

    mockProc.emit('exit', 1, null);

    expect(session.state).toBe(SessionState.Crashed);
    expect(crashes).toEqual([1]);
  });

  it('should treat signal-terminated process exits as crashes', () => {
    const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet' });
    const crashes: number[] = [];
    session.on('crashed', (code) => crashes.push(code));
    session.start();

    mockProc.emit('exit', null, 'SIGKILL');

    expect(session.state).toBe(SessionState.Crashed);
    expect(crashes).toEqual([-1]);
  });

  it('should not treat local SIGINT stops as crashes', () => {
    const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet' });
    const crashes: number[] = [];
    session.on('crashed', (code) => crashes.push(code));
    session.start();

    session.stop();
    mockProc.emit('exit', null, 'SIGINT');

    expect(session.state).toBe(SessionState.Idle);
    expect(crashes).toHaveLength(0);
  });

  it('should not treat expected stop exit codes as crashes', () => {
    const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet' });
    const crashes: number[] = [];
    session.on('crashed', (code) => crashes.push(code));
    session.start();

    session.stop();
    mockProc.emit('exit', 130, null);

    expect(session.state).toBe(SessionState.Idle);
    expect(crashes).toHaveLength(0);
  });

  it('should throw when sendPrompt is called while busy', () => {
    const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet' });
    session.start();
    session.sendPrompt('first prompt');

    expect(() => session.sendPrompt('second prompt')).toThrow(
      'Session is busy. Use /stop to cancel or wait for completion.'
    );
  });

  it('should emit prompt-timeout after inactivity', () => {
    vi.useFakeTimers();
    const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet', promptTimeoutMs: 1000 });
    const timeouts: any[] = [];
    session.on('prompt-timeout', (payload) => timeouts.push(payload));

    session.start();
    session.sendPrompt('long-running task');
    vi.advanceTimersByTime(1100);

    expect(timeouts).toHaveLength(1);
    expect(session.state).toBe(SessionState.TimedOut);
    vi.useRealTimers();
  });

  it('should clear prompt-timeout timer when result arrives', () => {
    vi.useFakeTimers();
    const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet', promptTimeoutMs: 1000 });
    const timeouts: any[] = [];
    session.on('prompt-timeout', (payload) => timeouts.push(payload));

    session.start();
    session.sendPrompt('short task');
    vi.advanceTimersByTime(500);
    mockProc.stdout.emit('data', Buffer.from(
      '{"type":"result","subtype":"success","is_error":false,"duration_ms":100,"result":"done","session_id":"x","total_cost_usd":0.01}\n'
    ));
    vi.advanceTimersByTime(1500);

    expect(timeouts).toHaveLength(0);
    vi.useRealTimers();
  });

  it('should refresh prompt timeout when rate_limit_event is received', () => {
    vi.useFakeTimers();
    const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet', promptTimeoutMs: 1000 });
    const timeouts: any[] = [];
    session.on('prompt-timeout', (payload) => timeouts.push(payload));

    session.start();
    session.sendPrompt('wait for rate limit reset');
    vi.advanceTimersByTime(900);

    mockProc.stdout.emit('data', Buffer.from(
      '{"type":"rate_limit_event","rate_limit_info":{"status":"limited","resetsAt":123}}\n'
    ));

    vi.advanceTimersByTime(900);
    expect(timeouts).toHaveLength(0);

    vi.advanceTimersByTime(200);
    expect(timeouts).toHaveLength(1);
    vi.useRealTimers();
  });

  it('should become idle after manual stop without timing out', () => {
    vi.useFakeTimers();
    const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet', promptTimeoutMs: 1000 });
    const timeouts: any[] = [];
    session.on('prompt-timeout', (payload) => timeouts.push(payload));

    session.start();
    session.sendPrompt('long-running task');
    session.stop();
    vi.advanceTimersByTime(1100);
    mockProc.emit('exit', 0, null);

    expect(timeouts).toHaveLength(0);
    expect(session.state).toBe(SessionState.Idle);
    vi.useRealTimers();
  });

  it('should emit exit event on clean exit (code 0)', () => {
    const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet' });
    const exitCodes: (number | null)[] = [];
    session.on('exit', (code) => exitCodes.push(code));
    session.start();

    mockProc.emit('exit', 0, null);

    expect(exitCodes).toEqual([0]);
    expect(session.state).toBe(SessionState.Idle);
  });

  it('should emit exit event on crash (non-zero code)', () => {
    const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet' });
    const exitCodes: (number | null)[] = [];
    session.on('exit', (code) => exitCodes.push(code));
    session.start();

    mockProc.emit('exit', 1, null);

    expect(exitCodes).toEqual([1]);
    expect(session.state).toBe(SessionState.Crashed);
  });

  it('should not emit crashed when killed via kill()', () => {
    const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet' });
    const crashes: number[] = [];
    session.on('crashed', (code) => crashes.push(code));
    session.start();
    session.kill();

    // Simulate the SIGKILL causing exit with non-zero code
    mockProc.emit('exit', 1, null);

    expect(crashes).toHaveLength(0);
  });

  it('should still emit exit event after kill()', () => {
    const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet' });
    const exitCodes: (number | null)[] = [];
    session.on('exit', (code) => exitCodes.push(code));
    session.start();
    session.kill();

    mockProc.emit('exit', 1, null);

    expect(exitCodes).toEqual([1]);
  });

  it('should stop process with SIGINT', () => {
    const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet' });
    session.start();
    session.stop();

    expect(mockProc.kill).toHaveBeenCalledWith('SIGINT');
  });

  it('should provide session info', () => {
    const session = new Session({ id: 1, cwd: '/home/user/project', model: 'opus' });
    const info = session.getInfo();

    expect(info.id).toBe(1);
    expect(info.cwd).toBe('/home/user/project');
    expect(info.model).toBe('opus');
    expect(info.state).toBe(SessionState.Idle);
  });

  it('should pass --append-system-prompt flag when systemPrompt is provided', () => {
    const session = new Session({
      id: 1,
      cwd: '/tmp',
      model: 'sonnet',
      systemPrompt: 'You are a friendly assistant.',
    });
    session.start();

    expect(child_process.spawn).toHaveBeenCalledWith(
      'claude',
      expect.arrayContaining([
        '--append-system-prompt', 'You are a friendly assistant.',
      ]),
      expect.any(Object),
    );
  });

  it('should not pass --append-system-prompt flag when systemPrompt is not provided', () => {
    const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet' });
    session.start();

    const args = vi.mocked(child_process.spawn).mock.calls[0][1] as string[];
    expect(args).not.toContain('--append-system-prompt');
    expect(args).not.toContain('--system-prompt');
  });

  it('should include label in session info when provided', () => {
    const session = new Session({ id: 1, cwd: '/home/user/project', model: 'sonnet', label: 'backend' });
    const info = session.getInfo();
    expect(info.label).toBe('backend');
  });

  it('should return undefined label when not provided', () => {
    const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet' });
    const info = session.getInfo();
    expect(info.label).toBeUndefined();
  });

  describe('spawn error handling', () => {
    it('should transition to Crashed state when spawn emits error', () => {
      const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet' });
      const crashes: number[] = [];
      session.on('crashed', (code) => crashes.push(code));
      session.start();

      mockProc.emit('error', new Error('spawn ENOENT'));

      expect(session.state).toBe(SessionState.Crashed);
      expect(crashes).toEqual([-1]);
    });

    it('should emit crashed with -1 when spawn error occurs (e.g. claude not in PATH)', () => {
      const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet' });
      const crashedCodes: number[] = [];
      session.on('crashed', (code) => crashedCodes.push(code));
      session.start();

      mockProc.emit('error', new Error('spawn ENOENT'));

      expect(crashedCodes).toHaveLength(1);
      expect(crashedCodes[0]).toBe(-1);
    });

    it('should not throw when writing to stdin of a dead process (EPIPE suppressed)', () => {
      const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet' });
      session.start();

      // Simulate EPIPE: stdin emits 'error' with an EPIPE error
      expect(() => {
        mockProc.stdin.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
      }).not.toThrow();
    });
  });

  describe('isToolResultEvent', () => {
    it('should return true for a valid tool_result event', () => {
      expect(isToolResultEvent({
        type: 'tool_result',
        tool_use_id: 'toolu_abc123',
        content: 'file written successfully',
      })).toBe(true);
    });

    it('should return true when is_error is present', () => {
      expect(isToolResultEvent({
        type: 'tool_result',
        tool_use_id: 'toolu_abc123',
        content: 'command failed',
        is_error: true,
      })).toBe(true);
    });

    it('should return false when type is wrong', () => {
      expect(isToolResultEvent({
        type: 'assistant',
        tool_use_id: 'toolu_abc123',
        content: 'hello',
      })).toBe(false);
    });

    it('should return false when tool_use_id is missing', () => {
      expect(isToolResultEvent({
        type: 'tool_result',
        content: 'result text',
      })).toBe(false);
    });

    it('should return false when tool_use_id is not a string', () => {
      expect(isToolResultEvent({
        type: 'tool_result',
        tool_use_id: 42,
        content: 'result text',
      })).toBe(false);
    });

    it('should return false for null', () => {
      expect(isToolResultEvent(null)).toBe(false);
    });

    it('should return false for non-object', () => {
      expect(isToolResultEvent('tool_result')).toBe(false);
    });
  });

  describe('permission flow', () => {
    it('should not emit heuristic permission-request in acceptEdits mode', () => {
      vi.useFakeTimers();
      const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet', permissionMode: 'acceptEdits' });
      const requests: any[] = [];
      session.on('permission-request', (payload) => requests.push(payload));

      session.start();
      session.sendPrompt('run command');

      mockProc.stdout.emit('data', Buffer.from(
        '{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"tool-a","name":"Bash","input":{"command":"pwd"}}]},"session_id":"x"}\n'
      ));
      vi.advanceTimersByTime(2200);

      expect(requests).toHaveLength(0);
      vi.useRealTimers();
    });

    it('should emit permission-request when tool_use stalls in default mode', () => {
      vi.useFakeTimers();
      const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet', permissionMode: 'default' });
      const requests: any[] = [];
      session.on('permission-request', (payload) => requests.push(payload));

      session.start();
      session.sendPrompt('run dangerous command');

      mockProc.stdout.emit('data', Buffer.from(
        '{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"tool-1","name":"Bash","input":{"command":"rm -rf /tmp/x"}}]},"session_id":"x"}\n'
      ));

      vi.advanceTimersByTime(2100);

      expect(requests).toHaveLength(1);
      expect(requests[0].id).toBe('tool-1');
      expect(session.state).toBe(SessionState.WaitingApproval);
      vi.useRealTimers();
    });

    it('should not infer permission-request for slow read-only tools', () => {
      vi.useFakeTimers();
      const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet', permissionMode: 'default' });
      const requests: any[] = [];
      session.on('permission-request', (payload) => requests.push(payload));

      session.start();
      session.sendPrompt('search files');

      mockProc.stdout.emit('data', Buffer.from(
        '{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"tool-readonly","name":"Read","input":{"file_path":"/tmp/a"}}]},"session_id":"x"}\n'
      ));

      vi.advanceTimersByTime(2100);

      expect(requests).toHaveLength(0);
      expect(session.state).toBe(SessionState.Busy);
      vi.useRealTimers();
    });

    it('should infer permission from the first approval-eligible tool in a multi-tool response', () => {
      vi.useFakeTimers();
      const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet', permissionMode: 'default' });
      const requests: any[] = [];
      session.on('permission-request', (payload) => requests.push(payload));

      session.start();
      session.sendPrompt('run chained tools');

      mockProc.stdout.emit('data', Buffer.from(
        '{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"tool-first","name":"Bash","input":{"command":"pwd"}},{"type":"tool_use","id":"tool-second","name":"Edit","input":{"file_path":"/tmp/a","old_string":"a","new_string":"b"}}]},"session_id":"x"}\n'
      ));

      vi.advanceTimersByTime(2100);

      expect(requests).toHaveLength(1);
      expect(requests[0].id).toBe('tool-first');
      vi.useRealTimers();
    });

    it('should emit system-driven permission-request from system events', () => {
      const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet', permissionMode: 'default' });
      const requests: any[] = [];
      session.on('permission-request', (payload) => requests.push(payload));

      session.start();
      session.sendPrompt('run command');

      mockProc.stdout.emit('data', Buffer.from(
        '{"type":"system","subtype":"permission_required","tool_id":"tool-system","tool_name":"Bash","tool_input":{"command":"ls"}}\n'
      ));

      expect(requests).toHaveLength(1);
      expect(requests[0]).toMatchObject({
        id: 'tool-system',
        source: 'system',
        subtype: 'permission_required',
      });
      expect(session.state).toBe(SessionState.WaitingApproval);
    });

    it('should not emit duplicate permission-request for the same tool after heuristic detection', () => {
      vi.useFakeTimers();
      const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet', permissionMode: 'default' });
      const requests: any[] = [];
      session.on('permission-request', (payload) => requests.push(payload));

      session.start();
      session.sendPrompt('run command');

      mockProc.stdout.emit('data', Buffer.from(
        '{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"tool-dedupe","name":"Bash","input":{"command":"ls"}}]},"session_id":"x"}\n'
      ));
      vi.advanceTimersByTime(2100);

      mockProc.stdout.emit('data', Buffer.from(
        '{"type":"system","subtype":"permission_required","tool_id":"tool-dedupe","tool_name":"Bash","tool_input":{"command":"ls"}}\n'
      ));

      expect(requests).toHaveLength(1);
      vi.useRealTimers();
    });

    it('should ignore non-permission system events', () => {
      const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet', permissionMode: 'default' });
      const requests: any[] = [];
      session.on('permission-request', (payload) => requests.push(payload));

      session.start();
      session.sendPrompt('run command');

      mockProc.stdout.emit('data', Buffer.from(
        '{"type":"system","subtype":"heartbeat"}\n'
      ));

      expect(requests).toHaveLength(0);
      expect(session.state).toBe(SessionState.Busy);
    });

    it('should not emit permission-request if result arrives quickly', () => {
      vi.useFakeTimers();
      const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet', permissionMode: 'default' });
      const requests: any[] = [];
      session.on('permission-request', (payload) => requests.push(payload));

      session.start();
      session.sendPrompt('read file');

      mockProc.stdout.emit('data', Buffer.from(
        '{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"tool-2","name":"Read","input":{"file_path":"/tmp/a"}}]},"session_id":"x"}\n'
      ));
      vi.advanceTimersByTime(500);
      mockProc.stdout.emit('data', Buffer.from(
        '{"type":"result","subtype":"success","is_error":false,"duration_ms":100,"result":"done","session_id":"x","total_cost_usd":0.01}\n'
      ));

      vi.advanceTimersByTime(3000);

      expect(requests).toHaveLength(0);
      vi.useRealTimers();
    });

    it('should auto-deny permission request after timeout', () => {
      vi.useFakeTimers();
      const session = new Session({
        id: 1,
        cwd: '/tmp',
        model: 'sonnet',
        permissionMode: 'default',
        approvalTimeoutMs: 1000,
      });
      const timedOutPermissions: any[] = [];
      session.on('permission-timeout', (payload) => timedOutPermissions.push(payload));

      session.start();
      session.sendPrompt('run command');

      mockProc.stdout.emit('data', Buffer.from(
        '{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"tool-3","name":"Bash","input":{"command":"ls"}}]},"session_id":"x"}\n'
      ));
      vi.advanceTimersByTime(2100);
      vi.advanceTimersByTime(1100);

      expect(timedOutPermissions).toHaveLength(1);
      expect(timedOutPermissions[0]).toMatchObject({
        id: 'tool-3',
        allowed: false,
      });
      expect(mockProc.stdin.write).toHaveBeenCalledWith(
        JSON.stringify({
          type: 'permission_response',
          permission_response: { id: 'tool-3', allowed: false },
        }) + '\n',
      );
      expect(session.state).toBe(SessionState.Busy);
      vi.useRealTimers();
    });

    it('should move back to busy after sending manual permission response', () => {
      vi.useFakeTimers();
      const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet', permissionMode: 'default' });
      session.start();
      session.sendPrompt('run command');

      mockProc.stdout.emit('data', Buffer.from(
        '{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"tool-4","name":"Bash","input":{"command":"ls"}}]},"session_id":"x"}\n'
      ));
      vi.advanceTimersByTime(2100);

      session.sendPermissionResponse('{"type":"permission_response","permission_response":{"id":"tool-4","allowed":true}}');
      expect(session.state).toBe(SessionState.Busy);
      vi.useRealTimers();
    });

    it('should not switch to busy when no approval is pending', () => {
      const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet', permissionMode: 'default' });
      session.start();

      session.sendPermissionResponse('{"type":"permission_response","permission_response":{"id":"tool-x","allowed":true}}');

      expect(session.state).toBe(SessionState.Idle);
      expect(mockProc.stdin.write).not.toHaveBeenCalled();
    });

    it('should ignore mismatched permission response id while waiting approval', () => {
      vi.useFakeTimers();
      const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet', permissionMode: 'default' });
      const parseErrors: Error[] = [];
      session.on('parse-error', (err) => parseErrors.push(err));
      session.start();
      session.sendPrompt('run command');

      mockProc.stdout.emit('data', Buffer.from(
        '{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"tool-expected","name":"Bash","input":{"command":"ls"}}]},"session_id":"x"}\n'
      ));
      vi.advanceTimersByTime(2100);

      session.sendPermissionResponse('{"type":"permission_response","permission_response":{"id":"tool-other","allowed":true}}');

      expect(session.state).toBe(SessionState.WaitingApproval);
      expect(mockProc.stdin.write).toHaveBeenCalledTimes(1);
      expect(parseErrors).toHaveLength(1);
      vi.useRealTimers();
    });

    it('should process permission response without id mismatch check when payload is invalid JSON', () => {
      vi.useFakeTimers();
      const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet', permissionMode: 'default' });
      session.start();
      session.sendPrompt('run command');

      mockProc.stdout.emit('data', Buffer.from(
        '{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"tool-json","name":"Bash","input":{"command":"ls"}}]},"session_id":"x"}\n'
      ));
      vi.advanceTimersByTime(2100);

      session.sendPermissionResponse('{not-json');

      expect(mockProc.stdin.write).toHaveBeenCalledWith('{not-json\n');
      expect(session.state).toBe(SessionState.Busy);
      vi.useRealTimers();
    });

    it('should guard against concurrent sendPermissionResponse calls (double-tap protection)', () => {
      vi.useFakeTimers();
      const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet', permissionMode: 'default' });
      session.start();
      session.sendPrompt('run command');

      mockProc.stdout.emit('data', Buffer.from(
        '{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"tool-race","name":"Bash","input":{"command":"ls"}}]},"session_id":"x"}\n'
      ));
      vi.advanceTimersByTime(2100);

      expect(session.state).toBe(SessionState.WaitingApproval);

      // Simulate concurrent calls by hooking into stdin.write to call sendPermissionResponse again
      let secondCallResult: boolean | undefined;
      const originalWrite = mockProc.stdin.write.bind(mockProc.stdin);
      mockProc.stdin.write = vi.fn((data: string) => {
        originalWrite(data);
        // Attempt a second send during the first send's execution — should be blocked
        secondCallResult = session.sendPermissionResponse(
          '{"type":"permission_response","permission_response":{"id":"tool-race","allowed":false}}'
        );
      });

      const firstResult = session.sendPermissionResponse(
        '{"type":"permission_response","permission_response":{"id":"tool-race","allowed":true}}'
      );

      expect(firstResult).toBe(true);
      expect(secondCallResult).toBe(false);
      // Only one write should have carried the actual response
      expect(mockProc.stdin.write).toHaveBeenCalledTimes(1);
      vi.useRealTimers();
    });
  });
});
