// tests/unit/channels/telegram/keyboard.test.ts
import { describe, it, expect } from 'vitest';
import { buildPermissionKeyboard, parseCallbackData } from '../../../../src/channels/telegram/keyboard.js';

describe('buildPermissionKeyboard', () => {
  it('should create allow once / allow always / deny buttons', () => {
    const kb = buildPermissionKeyboard('session-1', 'tool-abc');
    expect(kb.inline_keyboard).toHaveLength(1);
    expect(kb.inline_keyboard[0]).toHaveLength(3);
    expect(kb.inline_keyboard[0][0].text).toContain('Allow Once');
    expect(kb.inline_keyboard[0][1].text).toContain('Allow Always');
    expect(kb.inline_keyboard[0][2].text).toContain('Deny');
  });

  it('should encode session and tool IDs in callback data', () => {
    const kb = buildPermissionKeyboard('s1', 't1');
    const allowData = kb.inline_keyboard[0][0].callback_data;
    expect(allowData).toContain('s1');
    expect(allowData).toContain('t1');
    expect(allowData).toContain('allow');
  });

  it('should roundtrip through parse', () => {
    const kb = buildPermissionKeyboard('s1', 'tool-xyz');
    const parsed = parseCallbackData(kb.inline_keyboard[0][0].callback_data);
    expect(parsed).toEqual({ sessionId: 's1', toolId: 'tool-xyz', action: 'allow' });
  });
});

describe('parseCallbackData', () => {
  it('should parse allow callback', () => {
    const result = parseCallbackData('perm|s1|t1|allow');
    expect(result).toEqual({ sessionId: 's1', toolId: 't1', action: 'allow' });
  });

  it('should parse deny callback', () => {
    const result = parseCallbackData('perm|s1|t1|deny');
    expect(result).toEqual({ sessionId: 's1', toolId: 't1', action: 'deny' });
  });

  it('should parse allow-always callback', () => {
    const result = parseCallbackData('perm|s1|t1|allow-always');
    expect(result).toEqual({ sessionId: 's1', toolId: 't1', action: 'allow-always' });
  });

  it('should parse allow-always callback', () => {
    const result = parseCallbackData('perm|s1|t1|allow-always');
    expect(result).toEqual({ sessionId: 's1', toolId: 't1', action: 'allow-always' });
  });

  it('should handle toolId containing pipe separator', () => {
    // toolId with colons (UUID-style) should parse correctly
    const result = parseCallbackData('perm|s1|tool:with:colons|allow');
    expect(result).toEqual({ sessionId: 's1', toolId: 'tool:with:colons', action: 'allow' });
  });

  it('should return null for invalid data', () => {
    expect(parseCallbackData('invalid')).toBeNull();
  });

  it('should return null for empty segments', () => {
    expect(parseCallbackData('perm||t1|allow')).toBeNull();
    expect(parseCallbackData('perm|s1||allow')).toBeNull();
  });

  it('should return null for invalid action', () => {
    expect(parseCallbackData('perm|s1|t1|maybe')).toBeNull();
  });
});
