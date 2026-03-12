// tests/unit/core/stream-parser.test.ts
import { describe, it, expect, vi } from 'vitest';
import { StreamParser } from '../../../src/core/stream-parser.js';
import type { ClaudeStreamEvent } from '../../../src/core/types.js';

describe('StreamParser', () => {
  it('should parse a complete JSON line', () => {
    const parser = new StreamParser();
    const events: ClaudeStreamEvent[] = [];
    parser.on('event', (e) => events.push(e));

    parser.feed('{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"Hi"}]},"session_id":"abc"}\n');

    expect(events).toHaveLength(1);
    expect(events[0].type).toBe('assistant');
  });

  it('should handle partial lines across multiple feeds', () => {
    const parser = new StreamParser();
    const events: ClaudeStreamEvent[] = [];
    parser.on('event', (e) => events.push(e));

    parser.feed('{"type":"result","sub');
    parser.feed('type":"success","is_error":false,"duration_ms":100,"result":"ok","session_id":"x","total_cost_usd":0.01}\n');

    expect(events).toHaveLength(1);
    expect(events[0].type).toBe('result');
  });

  it('should emit multiple events from multi-line input', () => {
    const parser = new StreamParser();
    const events: ClaudeStreamEvent[] = [];
    parser.on('event', (e) => events.push(e));

    parser.feed('{"type":"system","subtype":"init","session_id":"x"}\n{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"Hi"}]},"session_id":"x"}\n');

    expect(events).toHaveLength(2);
    expect(events[0].type).toBe('system');
    expect(events[1].type).toBe('assistant');
  });

  it('should emit error for invalid JSON', () => {
    const parser = new StreamParser();
    const errors: Error[] = [];
    parser.on('error', (e) => errors.push(e));

    parser.feed('not valid json\n');

    expect(errors).toHaveLength(1);
  });

  it('should filter system hook events when filterHooks is true', () => {
    const parser = new StreamParser({ filterHooks: true });
    const events: ClaudeStreamEvent[] = [];
    parser.on('event', (e) => events.push(e));

    parser.feed('{"type":"system","subtype":"hook_started","hook_id":"h1","hook_name":"test"}\n');
    parser.feed('{"type":"system","subtype":"hook_response","hook_id":"h1"}\n');
    parser.feed('{"type":"system","subtype":"init","session_id":"x"}\n');

    expect(events).toHaveLength(1);
    expect(events[0].type).toBe('system');
  });

  it('should extract text content from assistant events', () => {
    const parser = new StreamParser();
    const event = parser.extractText({
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [
          { type: 'text', text: 'Hello ' },
          { type: 'text', text: 'World' },
        ],
      },
      session_id: 'x',
    });

    expect(event).toBe('Hello World');
  });

  it('should extract tool use info from assistant events', () => {
    const parser = new StreamParser();
    const tools = parser.extractToolUse({
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [
          { type: 'tool_use', id: 't1', name: 'Edit', input: { file_path: '/src/app.ts' } },
        ],
      },
      session_id: 'x',
    });

    expect(tools).toHaveLength(1);
    expect(tools[0].name).toBe('Edit');
  });
});
