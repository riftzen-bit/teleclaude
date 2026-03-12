// tests/unit/channels/telegram/keyboard.test.ts
import { describe, it, expect } from 'vitest';
import { buildPermissionKeyboard, parseCallbackData } from '../../../../src/channels/telegram/keyboard.js';

describe('buildPermissionKeyboard', () => {
  it('should create allow/deny buttons', () => {
    const kb = buildPermissionKeyboard('session-1', 'tool-abc');
    expect(kb.inline_keyboard).toHaveLength(1);
    expect(kb.inline_keyboard[0]).toHaveLength(2);
    expect(kb.inline_keyboard[0][0].text).toContain('Allow');
    expect(kb.inline_keyboard[0][1].text).toContain('Deny');
  });

  it('should encode session and tool IDs in callback data', () => {
    const kb = buildPermissionKeyboard('s1', 't1');
    const allowData = kb.inline_keyboard[0][0].callback_data;
    expect(allowData).toContain('s1');
    expect(allowData).toContain('t1');
    expect(allowData).toContain('allow');
  });
});

describe('parseCallbackData', () => {
  it('should parse allow callback', () => {
    const result = parseCallbackData('perm:s1:t1:allow');
    expect(result).toEqual({ sessionId: 's1', toolId: 't1', action: 'allow' });
  });

  it('should parse deny callback', () => {
    const result = parseCallbackData('perm:s1:t1:deny');
    expect(result).toEqual({ sessionId: 's1', toolId: 't1', action: 'deny' });
  });

  it('should return null for invalid data', () => {
    expect(parseCallbackData('invalid')).toBeNull();
  });
});
