// tests/unit/channels/telegram/formatter.test.ts
import { describe, it, expect } from 'vitest';
import { TelegramFormatter } from '../../../../src/channels/telegram/formatter.js';

describe('TelegramFormatter', () => {
  const formatter = new TelegramFormatter();

  describe('escapeMarkdownV2', () => {
    it('should escape special characters', () => {
      const result = formatter.escapeMarkdownV2('Hello_World! [test](link)');
      expect(result).toBe('Hello\\_World\\! \\[test\\]\\(link\\)');
    });

    it('should not escape inside code blocks', () => {
      const result = formatter.formatText('Use `array[0]` to access');
      expect(result).toContain('`array[0]`');
    });
  });

  describe('formatText', () => {
    it('should preserve code blocks', () => {
      const input = 'Here is code:\n```typescript\nconst x = 1;\n```\nDone.';
      const result = formatter.formatText(input);
      expect(result).toContain('```typescript\nconst x = 1;\n```');
    });

    it('should handle inline code', () => {
      const result = formatter.formatText('Use `npm install` command');
      expect(result).toContain('`npm install`');
    });
  });

  describe('formatToolUse', () => {
    it('should format Edit tool use', () => {
      const result = formatter.formatToolUse({
        type: 'tool_use',
        id: 't1',
        name: 'Edit',
        input: { file_path: '/src/app.ts', old_string: 'bug', new_string: 'fix' },
      });
      expect(result).toContain('Edit');
      expect(result).toContain('src/app.ts');
    });

    it('should format Bash tool use', () => {
      const result = formatter.formatToolUse({
        type: 'tool_use',
        id: 't2',
        name: 'Bash',
        input: { command: 'npm test' },
      });
      expect(result).toContain('Bash');
      expect(result).toContain('npm test');
    });

    it('should format Read tool use', () => {
      const result = formatter.formatToolUse({
        type: 'tool_use',
        id: 't3',
        name: 'Read',
        input: { file_path: '/src/index.ts' },
      });
      expect(result).toContain('Read');
      expect(result).toContain('index.ts');
    });
  });

  describe('chunkMessage', () => {
    it('should not chunk short messages', () => {
      const chunks = formatter.chunkMessage('short message');
      expect(chunks).toHaveLength(1);
      expect(chunks[0]).toBe('short message');
    });

    it('should chunk at 4096 character boundary', () => {
      const longMsg = 'a'.repeat(5000);
      const chunks = formatter.chunkMessage(longMsg);
      expect(chunks.length).toBeGreaterThan(1);
      for (const chunk of chunks) {
        expect(chunk.length).toBeLessThanOrEqual(4096);
      }
    });

    it('should prefer chunking at newlines', () => {
      const msg = 'line1\n' + 'a'.repeat(4090) + '\nline3';
      const chunks = formatter.chunkMessage(msg);
      expect(chunks[0]).toBe('line1');
    });
  });

  describe('formatResult', () => {
    it('should format success result', () => {
      const result = formatter.formatResult({
        type: 'result',
        subtype: 'success',
        is_error: false,
        duration_ms: 5000,
        result: 'Task completed',
        session_id: 'abc',
        total_cost_usd: 0.15,
      });
      expect(result).toContain('5.0s');
      expect(result).toContain('$0.15');
    });
  });
});
