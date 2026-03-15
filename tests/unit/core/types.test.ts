// tests/unit/core/types.test.ts
import { describe, it, expect } from 'vitest';
import {
  SessionState,
  isAssistantEvent,
  isSystemEvent,
  isResultEvent,
  isRateLimitEvent,
  isToolResultEvent,
  createSessionKey,
  parseSessionKey,
  formatSessionKey,
  type ClaudeStreamEvent,
} from '../../../src/core/types.js';

describe('SessionState', () => {
  it('should define all valid session states', () => {
    expect(SessionState.Idle).toBe('idle');
    expect(SessionState.Busy).toBe('busy');
    expect(SessionState.TimedOut).toBe('timed-out');
    expect(SessionState.WaitingApproval).toBe('waiting-approval');
    expect(SessionState.Crashed).toBe('crashed');
  });
});

describe('isAssistantEvent', () => {
  const valid: ClaudeStreamEvent = {
    type: 'assistant',
    message: { role: 'assistant', content: [{ type: 'text', text: 'hi' }] },
    session_id: 'abc',
  };

  it('returns true for a valid assistant event', () => {
    expect(isAssistantEvent(valid)).toBe(true);
  });

  it('returns false for a result event', () => {
    const event: ClaudeStreamEvent = {
      type: 'result',
      subtype: 'success',
      is_error: false,
      duration_ms: 100,
      result: 'ok',
      session_id: 'abc',
      total_cost_usd: 0,
    };
    expect(isAssistantEvent(event)).toBe(false);
  });

  it('returns false for a system event', () => {
    const event: ClaudeStreamEvent = { type: 'system', subtype: 'init' };
    expect(isAssistantEvent(event)).toBe(false);
  });
});

describe('isSystemEvent', () => {
  const valid: ClaudeStreamEvent = { type: 'system', subtype: 'init', session_id: 'abc' };

  it('returns true for a valid system event', () => {
    expect(isSystemEvent(valid)).toBe(true);
  });

  it('returns false for an assistant event', () => {
    const event: ClaudeStreamEvent = {
      type: 'assistant',
      message: { role: 'assistant', content: [] },
      session_id: 'abc',
    };
    expect(isSystemEvent(event)).toBe(false);
  });

  it('returns false for a rate_limit_event', () => {
    const event: ClaudeStreamEvent = {
      type: 'rate_limit_event',
      rate_limit_info: { status: 'limited', resetsAt: 0 },
    };
    expect(isSystemEvent(event)).toBe(false);
  });
});

describe('isResultEvent', () => {
  const valid: ClaudeStreamEvent = {
    type: 'result',
    subtype: 'success',
    is_error: false,
    duration_ms: 500,
    result: 'done',
    session_id: 'abc',
    total_cost_usd: 0.01,
  };

  it('returns true for a valid result event', () => {
    expect(isResultEvent(valid)).toBe(true);
  });

  it('returns true for an error result event', () => {
    const event: ClaudeStreamEvent = { ...valid, subtype: 'error', is_error: true };
    expect(isResultEvent(event)).toBe(true);
  });

  it('returns false for an assistant event', () => {
    const event: ClaudeStreamEvent = {
      type: 'assistant',
      message: { role: 'assistant', content: [] },
      session_id: 'abc',
    };
    expect(isResultEvent(event)).toBe(false);
  });

  it('returns false for a system event', () => {
    const event: ClaudeStreamEvent = { type: 'system', subtype: 'init' };
    expect(isResultEvent(event)).toBe(false);
  });
});

describe('isRateLimitEvent', () => {
  const valid: ClaudeStreamEvent = {
    type: 'rate_limit_event',
    rate_limit_info: { status: 'limited', resetsAt: 1700000000 },
  };

  it('returns true for a valid rate limit event', () => {
    expect(isRateLimitEvent(valid)).toBe(true);
  });

  it('returns false for a result event', () => {
    const event: ClaudeStreamEvent = {
      type: 'result',
      subtype: 'success',
      is_error: false,
      duration_ms: 100,
      result: 'ok',
      session_id: 'abc',
      total_cost_usd: 0,
    };
    expect(isRateLimitEvent(event)).toBe(false);
  });

  it('returns false for a system event', () => {
    const event: ClaudeStreamEvent = { type: 'system', subtype: 'init' };
    expect(isRateLimitEvent(event)).toBe(false);
  });
});

describe('isToolResultEvent', () => {
  it('returns true for a valid tool_result object', () => {
    expect(isToolResultEvent({ type: 'tool_result', tool_use_id: 'tu-1', content: 'output' })).toBe(true);
  });

  it('returns false when tool_use_id is missing', () => {
    expect(isToolResultEvent({ type: 'tool_result', content: 'output' })).toBe(false);
  });

  it('returns false when tool_use_id is not a string', () => {
    expect(isToolResultEvent({ type: 'tool_result', tool_use_id: 42, content: 'output' })).toBe(false);
  });

  it('returns false when type field is wrong', () => {
    expect(isToolResultEvent({ type: 'assistant', tool_use_id: 'tu-1', content: 'output' })).toBe(false);
  });

  it('returns false for null', () => {
    expect(isToolResultEvent(null)).toBe(false);
  });

  it('returns false for undefined', () => {
    expect(isToolResultEvent(undefined)).toBe(false);
  });

  it('returns false for a plain string', () => {
    expect(isToolResultEvent('tool_result')).toBe(false);
  });
});

describe('createSessionKey', () => {
  it('builds a chat:main:default key', () => {
    const key = createSessionKey('chat', 'main', 'default');
    expect(key.type).toBe('chat');
    expect(key.scope).toBe('main');
    expect(key.identifier).toBe('default');
    expect(key.raw).toBe('chat:main:default');
  });

  it('builds a code:project key with a file path', () => {
    const key = createSessionKey('code', 'project', '/home/paul/myapp');
    expect(key.type).toBe('code');
    expect(key.scope).toBe('project');
    expect(key.identifier).toBe('/home/paul/myapp');
    expect(key.raw).toBe('code:project:/home/paul/myapp');
  });
});

describe('formatSessionKey', () => {
  it('returns the same string as raw for a freshly created key', () => {
    const key = createSessionKey('chat', 'main', 'default');
    expect(formatSessionKey(key)).toBe(key.raw);
  });

  it('works for a channel-scoped key', () => {
    const key = createSessionKey('chat', 'channel', '123456');
    expect(formatSessionKey(key)).toBe('chat:channel:123456');
  });
});

describe('parseSessionKey', () => {
  it('parses a valid chat:main:default key', () => {
    const key = parseSessionKey('chat:main:default');
    expect(key).not.toBeNull();
    expect(key?.type).toBe('chat');
    expect(key?.scope).toBe('main');
    expect(key?.identifier).toBe('default');
    expect(key?.raw).toBe('chat:main:default');
  });

  it('parses a code:project key with a path containing colons (Windows-style)', () => {
    const key = parseSessionKey('code:project:C:/Users/paul/myapp');
    expect(key).not.toBeNull();
    expect(key?.type).toBe('code');
    expect(key?.identifier).toBe('C:/Users/paul/myapp');
  });

  it('parses a code:project key with a unix path', () => {
    const key = parseSessionKey('code:project:/home/paul/myapp');
    expect(key?.identifier).toBe('/home/paul/myapp');
  });

  it('returns null for an unknown type', () => {
    expect(parseSessionKey('agent:main:default')).toBeNull();
  });

  it('returns null for an unknown scope', () => {
    expect(parseSessionKey('chat:room:default')).toBeNull();
  });

  it('returns null for a string with too few segments', () => {
    expect(parseSessionKey('chat:main')).toBeNull();
  });

  it('returns null for an empty string', () => {
    expect(parseSessionKey('')).toBeNull();
  });

  it('returns null when identifier is empty', () => {
    expect(parseSessionKey('chat:main:')).toBeNull();
  });

  it('round-trips through createSessionKey', () => {
    const original = createSessionKey('code', 'project', '/tmp/test');
    const parsed = parseSessionKey(original.raw);
    expect(parsed).toEqual(original);
  });
});
