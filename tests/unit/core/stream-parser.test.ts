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

  it('should emit error and clear buffer on buffer overflow', () => {
    const parser = new StreamParser();
    const errors: Error[] = [];
    const events: ClaudeStreamEvent[] = [];
    parser.on('error', (e) => errors.push(e));
    parser.on('event', (e) => events.push(e));

    // Feed more than 10MB without a newline to trigger overflow
    const chunk = 'x'.repeat(1024 * 1024); // 1MB
    for (let i = 0; i < 11; i++) {
      parser.feed(chunk);
    }

    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('buffer overflow');

    // After overflow, buffer should be cleared and parser should still work
    parser.feed('{"type":"system","subtype":"init","session_id":"x"}\n');
    expect(events).toHaveLength(1);
    expect(events[0].type).toBe('system');
  });

  it('should reset buffer state via reset()', () => {
    const parser = new StreamParser();
    const events: ClaudeStreamEvent[] = [];
    parser.on('event', (e) => events.push(e));

    // Feed a partial line
    parser.feed('{"type":"result","sub');

    // Reset clears the buffer
    parser.reset();

    // Feed a complete different event — the old partial should be gone
    parser.feed('{"type":"system","subtype":"init","session_id":"y"}\n');
    expect(events).toHaveLength(1);
    expect(events[0].type).toBe('system');
  });

  it('should truncate malformed JSON in error messages to 100 chars', () => {
    const parser = new StreamParser();
    const errors: Error[] = [];
    parser.on('error', (e) => errors.push(e));

    const longBadLine = 'x'.repeat(200);
    parser.feed(longBadLine + '\n');

    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('Failed to parse stream line');
    // Error message should contain at most 100 chars of the bad line
    const reportedSlice = errors[0].message.split(': ')[1];
    expect(reportedSlice.length).toBeLessThanOrEqual(100);
  });

  it('should skip empty lines between JSON events', () => {
    const parser = new StreamParser();
    const events: ClaudeStreamEvent[] = [];
    const errors: Error[] = [];
    parser.on('event', (e) => events.push(e));
    parser.on('error', (e) => errors.push(e));

    parser.feed('\n\n{"type":"system","subtype":"init","session_id":"x"}\n\n\n');

    expect(events).toHaveLength(1);
    expect(errors).toHaveLength(0);
  });

  it('should not filter hook events when filterHooks is false (default)', () => {
    const parser = new StreamParser();
    const events: ClaudeStreamEvent[] = [];
    parser.on('event', (e) => events.push(e));

    parser.feed('{"type":"system","subtype":"hook_started","hook_id":"h1","hook_name":"test"}\n');

    expect(events).toHaveLength(1);
  });

  it('should not filter non-hook system events even with filterHooks enabled', () => {
    const parser = new StreamParser({ filterHooks: true });
    const events: ClaudeStreamEvent[] = [];
    parser.on('event', (e) => events.push(e));

    parser.feed('{"type":"system","subtype":"permission_required","tool_id":"t1"}\n');

    expect(events).toHaveLength(1);
    expect((events[0] as any).subtype).toBe('permission_required');
  });

  it('should return empty string from extractText when no text blocks', () => {
    const parser = new StreamParser();
    const result = parser.extractText({
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [
          { type: 'tool_use', id: 't1', name: 'Read', input: {} },
        ],
      },
      session_id: 'x',
    });

    expect(result).toBe('');
  });

  it('should return empty array from extractToolUse when no tool blocks', () => {
    const parser = new StreamParser();
    const result = parser.extractToolUse({
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [
          { type: 'text', text: 'Hello' },
        ],
      },
      session_id: 'x',
    });

    expect(result).toEqual([]);
  });

  it('should emit error for binary/non-printable data on a line', () => {
    const parser = new StreamParser();
    const errors: Error[] = [];
    const events: ClaudeStreamEvent[] = [];
    parser.on('error', (e) => errors.push(e));
    parser.on('event', (e) => events.push(e));

    // Simulate binary garbage: null bytes and control characters that are not valid JSON
    const binaryLine = '\x00\x01\x02\x03\xFF\xFE\n';
    parser.feed(binaryLine);

    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('Failed to parse stream line');
    expect(events).toHaveLength(0);
  });

  it('should parse a very large valid JSON object under the buffer limit', () => {
    const parser = new StreamParser();
    const events: ClaudeStreamEvent[] = [];
    const errors: Error[] = [];
    parser.on('event', (e) => events.push(e));
    parser.on('error', (e) => errors.push(e));

    // Build a result event with a large payload (~500KB) — well under the 10MB limit
    const largeText = 'a'.repeat(500 * 1024);
    const largeEvent: ClaudeStreamEvent = {
      type: 'result',
      subtype: 'success',
      is_error: false,
      duration_ms: 5000,
      result: largeText,
      session_id: 'large-session',
      total_cost_usd: 0.5,
    };
    parser.feed(JSON.stringify(largeEvent) + '\n');

    expect(errors).toHaveLength(0);
    expect(events).toHaveLength(1);
    expect(events[0].type).toBe('result');
    expect((events[0] as typeof largeEvent).result).toBe(largeText);
  });

  it('should continue parsing correctly after reset mid-stream', () => {
    const parser = new StreamParser();
    const events: ClaudeStreamEvent[] = [];
    parser.on('event', (e) => events.push(e));

    // Partial first event — never completed
    parser.feed('{"type":"result","sub');
    parser.reset();

    // Two complete events fed after reset
    parser.feed('{"type":"system","subtype":"init","session_id":"a"}\n');
    parser.feed('{"type":"system","subtype":"init","session_id":"b"}\n');

    expect(events).toHaveLength(2);
    expect((events[0] as any).session_id).toBe('a');
    expect((events[1] as any).session_id).toBe('b');
  });

  it('should not emit an event for a line containing only whitespace', () => {
    const parser = new StreamParser();
    const events: ClaudeStreamEvent[] = [];
    const errors: Error[] = [];
    parser.on('event', (e) => events.push(e));
    parser.on('error', (e) => errors.push(e));

    parser.feed('   \t   \n');

    expect(events).toHaveLength(0);
    expect(errors).toHaveLength(0);
  });
});
