// tests/unit/core/session.test.ts
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Session } from '../../../src/core/session.js';
import { SessionState } from '../../../src/core/types.js';
import { EventEmitter } from 'node:events';
import * as child_process from 'node:child_process';

vi.mock('node:child_process');

function createMockProcess() {
  const proc = new EventEmitter() as any;
  proc.stdin = { write: vi.fn(), end: vi.fn() };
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
        '--verbose',
        '--model', 'sonnet',
      ]),
      expect.objectContaining({
        cwd: '/home/user/project',
        env: expect.objectContaining({ CLAUDECODE: '' }),
      }),
    );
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

  it('should handle process crash and emit crashed event', () => {
    const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet' });
    const crashes: number[] = [];
    session.on('crashed', (code) => crashes.push(code));
    session.start();

    mockProc.emit('exit', 1, null);

    expect(session.state).toBe(SessionState.Crashed);
    expect(crashes).toEqual([1]);
  });

  it('should throw when sendPrompt is called while busy', () => {
    const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet' });
    session.start();
    session.sendPrompt('first prompt');

    expect(() => session.sendPrompt('second prompt')).toThrow(
      'Session is busy. Use /stop to cancel or wait for completion.'
    );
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

  it('should pass --system-prompt flag when systemPrompt is provided', () => {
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
        '--system-prompt', 'You are a friendly assistant.',
      ]),
      expect.any(Object),
    );
  });

  it('should not pass --system-prompt flag when systemPrompt is not provided', () => {
    const session = new Session({ id: 1, cwd: '/tmp', model: 'sonnet' });
    session.start();

    const args = vi.mocked(child_process.spawn).mock.calls[0][1] as string[];
    expect(args).not.toContain('--system-prompt');
  });
});
