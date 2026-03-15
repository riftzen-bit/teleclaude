// tests/unit/gateway/commands.test.ts
import { describe, it, expect } from 'vitest';
import { parseCommand, type ParsedCommand } from '../../../src/gateway/commands.js';

describe('parseCommand', () => {
  it('should parse /new with path', () => {
    const cmd = parseCommand('/new ~/Projects/myapp');
    expect(cmd).toEqual({ command: 'new', args: ['~/Projects/myapp'] });
  });

  it('should parse /switch with id', () => {
    const cmd = parseCommand('/switch 2');
    expect(cmd).toEqual({ command: 'switch', args: ['2'] });
  });

  it('should parse /stop with no args', () => {
    const cmd = parseCommand('/stop');
    expect(cmd).toEqual({ command: 'stop', args: [] });
  });

  it('should parse /model with name', () => {
    const cmd = parseCommand('/model opus');
    expect(cmd).toEqual({ command: 'model', args: ['opus'] });
  });

  it('should parse /pair with code', () => {
    const cmd = parseCommand('/pair A7X9K2');
    expect(cmd).toEqual({ command: 'pair', args: ['A7X9K2'] });
  });

  it('should parse commands with bot username suffix', () => {
    const cmd = parseCommand('/new@teleclaude_bot /tmp/project');
    expect(cmd).toEqual({ command: 'new', args: ['/tmp/project'] });
  });

  it('should parse /kill with id', () => {
    const cmd = parseCommand('/kill 3');
    expect(cmd).toEqual({ command: 'kill', args: ['3'] });
  });

  it('should return null for non-command text', () => {
    const cmd = parseCommand('fix the login bug');
    expect(cmd).toBeNull();
  });

  it('should return null for empty string', () => {
    const cmd = parseCommand('');
    expect(cmd).toBeNull();
  });

  it('should handle commands with extra whitespace', () => {
    const cmd = parseCommand('/new   ~/Projects/myapp  ');
    expect(cmd).toEqual({ command: 'new', args: ['~/Projects/myapp'] });
  });

  it('should preserve repeated spaces in /new paths', () => {
    const cmd = parseCommand('/new /tmp/my  project');
    expect(cmd).toEqual({ command: 'new', args: ['/tmp/my  project'] });
  });

  it('should recognize all valid commands', () => {
    const validCommands = ['start', 'pair', 'unpair', 'setup', 'new', 'sessions', 'switch', 'stop', 'kill', 'compact', 'model', 'thinking', 'status', 'help'];
    for (const name of validCommands) {
      const cmd = parseCommand(`/${name}`);
      expect(cmd?.command).toBe(name);
    }
  });

  it('should parse /thinking with level', () => {
    const cmd = parseCommand('/thinking max');
    expect(cmd).toEqual({ command: 'thinking', args: ['max'] });
  });

  it('should return null for unknown commands', () => {
    const cmd = parseCommand('/unknown');
    expect(cmd).toBeNull();
  });
});
