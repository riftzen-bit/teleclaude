// tests/unit/channels/telegram/formatter.test.ts
import { describe, it, expect } from 'vitest';
import { TelegramFormatter, PARSE_MODE } from '../../../../src/channels/telegram/formatter.js';

describe('TelegramFormatter', () => {
  const formatter = new TelegramFormatter();

  describe('PARSE_MODE', () => {
    it('should export HTML parse mode constant', () => {
      expect(PARSE_MODE).toBe('HTML');
    });
  });

  describe('formatText', () => {
    it('should render fenced code blocks as <pre><code>', () => {
      const input = 'Here is code:\n```typescript\nconst x = 1;\n```\nDone.';
      const result = formatter.formatText(input);
      expect(result).toContain('<pre><code class="language-typescript">const x = 1;</code></pre>');
    });

    it('should render fenced code blocks without language', () => {
      const input = '```\necho hello\n```';
      const result = formatter.formatText(input);
      expect(result).toContain('<pre><code>echo hello</code></pre>');
    });

    it('should render inline code as <code>', () => {
      const result = formatter.formatText('Use `npm install` command');
      expect(result).toContain('<code>npm install</code>');
    });

    it('should convert **bold** to <b>', () => {
      const result = formatter.formatText('This is **bold** text');
      expect(result).toContain('<b>bold</b>');
      expect(result).not.toContain('**bold**');
    });

    it('should convert *italic* to <i>', () => {
      const result = formatter.formatText('This is *italic* text');
      expect(result).toContain('<i>italic</i>');
      expect(result).not.toContain('*italic*');
    });

    it('should convert ~~strikethrough~~ to <s>', () => {
      const result = formatter.formatText('This is ~~struck~~ text');
      expect(result).toContain('<s>struck</s>');
    });

    it('should convert [text](url) links to <a href>', () => {
      const result = formatter.formatText('See [Google](https://google.com)');
      expect(result).toContain('<a href="https://google.com">Google</a>');
    });

    it('should convert # headings to <b>', () => {
      const result = formatter.formatText('# My Heading');
      expect(result).toContain('<b>My Heading</b>');
    });

    it('should convert > blockquotes to <blockquote>', () => {
      const result = formatter.formatText('> some quote');
      expect(result).toContain('<blockquote>some quote</blockquote>');
    });

    it('should handle mixed bold and italic', () => {
      const result = formatter.formatText('**bold** and *italic*');
      expect(result).toContain('<b>bold</b>');
      expect(result).toContain('<i>italic</i>');
    });

    it('should not convert bold inside fenced code blocks', () => {
      const result = formatter.formatText('```\n**not bold**\n```');
      expect(result).toContain('**not bold**');
      expect(result).not.toContain('<b>');
    });

    it('should not convert bold inside inline code', () => {
      const result = formatter.formatText('Use `**not bold**` here');
      expect(result).toContain('<code>**not bold**</code>');
    });

    it('should HTML-escape & < > in plain text', () => {
      const result = formatter.formatText('a & b < c > d');
      expect(result).toContain('&amp;');
      expect(result).toContain('&lt;');
      expect(result).toContain('&gt;');
    });

    it('should HTML-escape special chars inside inline code content', () => {
      const result = formatter.formatText('Try `a < b`');
      expect(result).toContain('<code>a &lt; b</code>');
    });

    it('should HTML-escape content inside fenced code blocks', () => {
      const result = formatter.formatText('```\na < b && c > d\n```');
      expect(result).toContain('&lt;');
      expect(result).toContain('&amp;');
    });

    it('should treat unclosed code block as plain text', () => {
      const input = 'Before ```unclosed code';
      const result = formatter.formatText(input);
      expect(result).not.toContain('<pre>');
    });

    it('should handle multiple consecutive code blocks', () => {
      const input = '```\nblock1\n```\ntext\n```\nblock2\n```';
      const result = formatter.formatText(input);
      expect(result).toContain('<pre><code>block1</code></pre>');
      expect(result).toContain('<pre><code>block2</code></pre>');
    });

    it('should handle text with no markdown', () => {
      const result = formatter.formatText('Hello world');
      expect(result).toBe('Hello world');
    });

    it('should strip [HOOK_ON] prefix from responses', () => {
      const result = formatter.formatText('[HOOK_ON] Hello world');
      expect(result).not.toContain('[HOOK_ON]');
      expect(result).toContain('Hello world');
    });

    it('should strip [Route] lines from responses', () => {
      const result = formatter.formatText('[Route] search for X\nActual response');
      expect(result).not.toContain('[Route]');
      expect(result).toContain('Actual response');
    });

    it('should strip [Design] lines from responses', () => {
      const result = formatter.formatText('[Design] dispatching to gemini\nActual response');
      expect(result).not.toContain('[Design]');
      expect(result).toContain('Actual response');
    });

    it('should wrap file references in <code>', () => {
      const result = formatter.formatText('Edit the README.md file');
      expect(result).toContain('<code>README.md</code>');
    });
  });

  describe('formatToolUse', () => {
    it('should format Edit tool use with HTML tags', () => {
      const result = formatter.formatToolUse({
        type: 'tool_use',
        id: 't1',
        name: 'Edit',
        input: { file_path: '/src/app.ts', old_string: 'bug', new_string: 'fix' },
      });
      expect(result).toContain('<b>Edit</b>');
      expect(result).toContain('<code>');
      expect(result).toContain('src/app.ts');
    });

    it('should format Bash tool use with HTML tags', () => {
      const result = formatter.formatToolUse({
        type: 'tool_use',
        id: 't2',
        name: 'Bash',
        input: { command: 'npm test' },
      });
      expect(result).toContain('<b>Bash</b>');
      expect(result).toContain('<code>npm test</code>');
    });

    it('should format Read tool use', () => {
      const result = formatter.formatToolUse({
        type: 'tool_use',
        id: 't3',
        name: 'Read',
        input: { file_path: '/src/index.ts' },
      });
      expect(result).toContain('<b>Read</b>');
      expect(result).toContain('index.ts');
    });

    it('should format Write tool use', () => {
      const result = formatter.formatToolUse({
        type: 'tool_use',
        id: 't4',
        name: 'Write',
        input: { file_path: '/tmp/new-file.ts' },
      });
      expect(result).toContain('<b>Write</b>');
      expect(result).toContain('new-file.ts');
    });

    it('should format Glob tool use from patterns array', () => {
      const result = formatter.formatToolUse({
        type: 'tool_use',
        id: 't5',
        name: 'Glob',
        input: { patterns: ['src/**/*.ts', 'tests/**/*.ts'] },
      });
      expect(result).toContain('<b>Glob</b>');
      expect(result).toContain('src/**/*.ts');
      expect(result).not.toContain('undefined');
    });

    it('should format Glob tool use from glob_pattern', () => {
      const result = formatter.formatToolUse({
        type: 'tool_use',
        id: 't5b',
        name: 'Glob',
        input: { glob_pattern: '**/*.ts' },
      });
      expect(result).toContain('**/*.ts');
    });

    it('should fallback to unknown pattern when pattern inputs are missing', () => {
      const result = formatter.formatToolUse({
        type: 'tool_use',
        id: 't5c',
        name: 'Glob',
        input: {},
      });
      expect(result).toContain('[unknown pattern]');
    });

    it('should format Grep tool use', () => {
      const result = formatter.formatToolUse({
        type: 'tool_use',
        id: 't6',
        name: 'Grep',
        input: { pattern: 'SessionState' },
      });
      expect(result).toContain('<b>Grep</b>');
      expect(result).toContain('SessionState');
    });

    it('should HTML-escape unknown tool names safely', () => {
      const result = formatter.formatToolUse({
        type: 'tool_use',
        id: 't7',
        name: 'Custom<Tool>',
        input: {},
      });
      expect(result).toContain('&lt;Tool&gt;');
      expect(result).not.toContain('<Tool>');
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

    it('should break before a <pre> block that starts within the chunk window', () => {
      const preamble = 'x'.repeat(4080) + '\n';
      const codeBlock = '<pre><code>const x = 1;</code></pre>';
      const msg = preamble + codeBlock;
      expect(msg.length).toBeGreaterThan(4096);
      const chunks = formatter.chunkMessage(msg);
      const joined = chunks.join('\n');
      expect(joined).toContain('<pre><code>const x = 1;</code></pre>');
      const codeChunk = chunks.find((c) => c.includes('<pre>'));
      expect(codeChunk).toBeDefined();
      expect(codeChunk!.trimStart().startsWith('<pre>')).toBe(true);
    });

    it('should keep a <pre> block that fits in a single chunk together', () => {
      const preamble = 'p\n'.repeat(100); // ~200 chars
      const code = '<pre><code>' + 'y'.repeat(200) + '</code></pre>';
      const suffix = '\n' + 'z'.repeat(4000);
      const msg = preamble + code + suffix;
      const chunks = formatter.chunkMessage(msg);
      for (const chunk of chunks) {
        expect(chunk.length).toBeLessThanOrEqual(4096);
      }
      const codeChunkIdx = chunks.findIndex((c) => c.includes('y'.repeat(200)));
      expect(codeChunkIdx).toBeGreaterThanOrEqual(0);
    });

    it('should split inside a very long <pre> block and reopen', () => {
      const bigCode = '<pre><code class="language-typescript">' + 'c'.repeat(5000) + '</code></pre>';
      const chunks = formatter.chunkMessage(bigCode);
      expect(chunks.length).toBeGreaterThan(1);
      for (const chunk of chunks) {
        expect(chunk.length).toBeLessThanOrEqual(4096);
      }
      expect(chunks[0].endsWith('</pre>')).toBe(true);
      expect(chunks[1].startsWith('<pre>')).toBe(true);
    });

    it('should reassemble all content correctly when chunked', () => {
      const longText = 'a'.repeat(3000) + '\n' + 'b'.repeat(3000);
      const chunks = formatter.chunkMessage(longText);
      const reassembled = chunks.join('\n');
      expect(reassembled).toContain('a'.repeat(3000));
      expect(reassembled).toContain('b'.repeat(3000));
    });

    it('should handle text with no code blocks spanning multiple chunks', () => {
      const msg = ('word '.repeat(1000)).trimEnd(); // ~5000 chars
      const chunks = formatter.chunkMessage(msg);
      expect(chunks.length).toBeGreaterThan(1);
      for (const chunk of chunks) {
        expect(chunk.length).toBeLessThanOrEqual(4096);
      }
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
      expect(result).toContain('✅');
      expect(result).toContain('5.0s');
      expect(result).toContain('$0.15');
    });

    it('should format error result', () => {
      const result = formatter.formatResult({
        type: 'result',
        subtype: 'error',
        is_error: true,
        duration_ms: 1200,
        result: 'failed',
        session_id: 'def',
        total_cost_usd: 0.004,
      });
      expect(result).toContain('❌');
      expect(result).toContain('1.2s');
    });
  });

  describe('formatPermissionRequest', () => {
    it('should format Bash permission request with HTML', () => {
      const result = formatter.formatPermissionRequest({
        id: 'tool-1',
        tool: {
          type: 'tool_use',
          id: 'tool-1',
          name: 'Bash',
          input: { command: 'echo hello' },
        },
      }, 7);

      expect(result).toContain('<b>Permission Request</b>');
      expect(result).toContain('echo hello');
      expect(result).toContain('Session #7');
    });

    it('should HTML-escape special chars in command details', () => {
      const result = formatter.formatPermissionRequest({
        id: 'tool-1',
        tool: {
          type: 'tool_use',
          id: 'tool-1',
          name: 'Bash',
          input: { command: 'echo <hello> & world' },
        },
      }, 7);

      expect(result).toContain('&lt;hello&gt;');
      expect(result).toContain('&amp;');
    });

    it('should format permission request with file path details', () => {
      const result = formatter.formatPermissionRequest({
        id: 'tool-2',
        tool: {
          type: 'tool_use',
          id: 'tool-2',
          name: 'Read',
          input: { file_path: '/very/long/path/to/file.txt' },
        },
      }, 3);

      expect(result).toContain('Session #3');
      expect(result).toContain('file.txt');
    });

    it('should format permission request with generic JSON input', () => {
      const result = formatter.formatPermissionRequest({
        id: 'tool-3',
        tool: {
          type: 'tool_use',
          id: 'tool-3',
          name: 'Custom',
          input: { nested: { value: 1 } },
        },
      }, 5);

      expect(result).toContain('Input:');
      expect(result).toContain('nested');
    });
  });
});
