// src/channels/telegram/formatter.ts
import type { ToolUseContent, ResultEvent } from '../../core/types.js';

export const PARSE_MODE = 'HTML' as const;

const TELEGRAM_MAX_LENGTH = 4096;

// File extensions that should be wrapped in <code> to prevent auto-linking
const FILE_EXTENSION_RE = /\b([\w./~-]+\.(?:ts|tsx|js|jsx|mjs|cjs|json|md|txt|py|go|rs|rb|java|c|cpp|h|hpp|sh|bash|zsh|fish|yaml|yml|toml|env|lock|css|scss|sass|html|htm|svg|png|jpg|jpeg|gif|ico|wasm|sql|graphql|proto|tf|hcl))\b/g;

const HTML_ESCAPE_RE = /[&<>"]/g;
const HTML_ESCAPE_MAP: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };

function escapeHtml(text: string): string {
  return text.replace(HTML_ESCAPE_RE, (ch) => HTML_ESCAPE_MAP[ch]);
}

export class TelegramFormatter {
  /**
   * Converts markdown text to Telegram HTML.
   * Pipeline: strip hook artifacts → convert code blocks → convert inline markdown.
   */
  formatText(text: string): string {
    const cleaned = this.stripHookArtifacts(text);
    return this.convertMarkdownToHtml(cleaned);
  }

  private stripHookArtifacts(text: string): string {
    return text
      .replace(/^\[HOOK_ON\]\s*/gm, '')
      .replace(/^\[Route\].*$/gm, '')
      .replace(/^\[Design\].*$/gm, '')
      .trim();
  }

  /**
   * Converts markdown to Telegram HTML. Processes fenced code blocks first
   * (verbatim), then handles inline elements in all remaining text.
   */
  private convertMarkdownToHtml(text: string): string {
    const parts = this.splitOnCodeBlocks(text);
    return parts
      .map((part) => {
        if (part.isCode) {
          return this.renderFencedBlock(part.fence, part.text);
        }
        return this.convertInlineMarkdown(part.text);
      })
      .join('');
  }

  /** Render a fenced code block as Telegram <pre><code>. */
  private renderFencedBlock(fence: string, content: string): string {
    const lang = fence.replace(/^```/, '').trim();
    const escaped = escapeHtml(content);
    if (lang) {
      return `<pre><code class="language-${escapeHtml(lang)}">${escaped}</code></pre>`;
    }
    return `<pre><code>${escaped}</code></pre>`;
  }

  /**
   * Converts inline markdown in a plain-text segment to Telegram HTML.
   * Handles: inline code, bold, italic, strikethrough, links, blockquotes, headings.
   */
  private convertInlineMarkdown(text: string): string {
    // Process line-by-line for headings and blockquotes
    const lines = text.split('\n');
    const processedLines = lines.map((line) => {
      // Headings: # H1, ## H2, ### H3 → <b>
      const headingMatch = line.match(/^(#{1,6})\s+(.+)$/);
      if (headingMatch) {
        return `<b>${this.convertSpans(headingMatch[2])}</b>`;
      }

      // Blockquotes: > text → <blockquote>
      const blockquoteMatch = line.match(/^>\s?(.*)$/);
      if (blockquoteMatch) {
        return `<blockquote>${this.convertSpans(blockquoteMatch[1])}</blockquote>`;
      }

      return this.convertSpans(line);
    });

    return processedLines.join('\n');
  }

  /**
   * Converts inline spans within a single line: inline code, bold, italic,
   * strikethrough, links. Escapes all plain-text segments for HTML safety.
   * Also wraps bare file references in <code>.
   */
  private convertSpans(text: string): string {
    // Token pattern: match inline code, bold, italic, strikethrough, links, or plain runs
    // Order matters: longer patterns first to avoid partial matches.
    const TOKEN =
      /(`[^`]+`)|(\*\*([^\n]+?)\*\*)|(__([^\n]+?)__)|(\*([^\n]+?)\*)|(_([^\n]+?)_)|(~~([^\n]+?)~~)|(\[([^\]]+)\]\(([^)]+)\))/g;

    let result = '';
    let lastIndex = 0;

    for (const match of text.matchAll(TOKEN)) {
      const matchStart = match.index!;

      // Escape and wrap file refs in plain text before this match
      result += this.wrapFileRefs(escapeHtml(text.slice(lastIndex, matchStart)));

      if (match[1] !== undefined) {
        // `inline code`
        const inner = match[1].slice(1, -1);
        result += `<code>${escapeHtml(inner)}</code>`;
      } else if (match[2] !== undefined) {
        // **bold** or __bold__
        result += `<b>${this.convertSpans(match[3]!)}</b>`;
      } else if (match[4] !== undefined) {
        // __bold__ (alternate)
        result += `<b>${this.convertSpans(match[5]!)}</b>`;
      } else if (match[6] !== undefined) {
        // *italic*
        result += `<i>${this.convertSpans(match[7]!)}</i>`;
      } else if (match[8] !== undefined) {
        // _italic_
        result += `<i>${this.convertSpans(match[9]!)}</i>`;
      } else if (match[10] !== undefined) {
        // ~~strikethrough~~
        result += `<s>${this.convertSpans(match[11]!)}</s>`;
      } else if (match[12] !== undefined) {
        // [text](url) — only allow safe URL schemes
        const linkText = escapeHtml(match[13]!);
        const rawUrl = match[14]!;
        if (/^https?:\/\//i.test(rawUrl)) {
          result += `<a href="${escapeHtml(rawUrl)}">${linkText}</a>`;
        } else {
          result += `${linkText} (${escapeHtml(rawUrl)})`;
        }
      }

      lastIndex = matchStart + match[0].length;
    }

    // Escape and wrap file refs in any remaining plain text
    result += this.wrapFileRefs(escapeHtml(text.slice(lastIndex)));
    return result;
  }

  /** Wraps file references (e.g. README.md, src/index.ts) in <code> tags. */
  private wrapFileRefs(escapedText: string): string {
    // The text is already HTML-escaped, so we match on the escaped form.
    // Unescape temporarily to apply the pattern, then re-escape inside <code>.
    return escapedText.replace(FILE_EXTENSION_RE, '<code>$1</code>');
  }

  formatToolUse(tool: ToolUseContent): string {
    const input = tool.input;
    const filePath = typeof input.file_path === 'string' ? this.shortPath(input.file_path) : '[unknown path]';
    const command = typeof input.command === 'string' ? this.truncate(input.command, 60) : '[unknown command]';
    const pattern = this.getPatternInput(input);
    switch (tool.name) {
      case 'Edit':
        return `🔧 <b>Edit</b> <code>${escapeHtml(filePath)}</code>`;
      case 'Write':
        return `📝 <b>Write</b> <code>${escapeHtml(filePath)}</code>`;
      case 'Read':
        return `📖 <b>Read</b> <code>${escapeHtml(filePath)}</code>`;
      case 'Bash':
        return `💻 <b>Bash</b> <code>${escapeHtml(command)}</code>`;
      case 'Glob':
        return `🔍 <b>Glob</b> <code>${escapeHtml(pattern)}</code>`;
      case 'Grep':
        return `🔍 <b>Grep</b> <code>${escapeHtml(pattern)}</code>`;
      default:
        return `🔧 <b>${escapeHtml(tool.name)}</b>`;
    }
  }

  formatPermissionRequest(
    request: { id: string; tool: ToolUseContent },
    sessionId: number,
  ): string {
    const tool = request.tool;
    const input = tool.input;

    let detail = '';
    if (tool.name === 'Bash') {
      detail = `Command: <code>${escapeHtml(this.truncate(String(input.command ?? ''), 120))}</code>`;
    } else if (typeof input.file_path === 'string') {
      detail = `File: <code>${escapeHtml(this.shortPath(input.file_path))}</code>`;
    } else {
      detail = `Input: <code>${escapeHtml(this.truncate(JSON.stringify(input), 120))}</code>`;
    }

    return [
      `🔐 <b>Permission Request</b> (Session #${sessionId})`,
      '',
      `Tool: <b>${escapeHtml(tool.name)}</b>`,
      detail,
    ].join('\n');
  }

  formatResult(event: ResultEvent): string {
    const duration = (event.duration_ms / 1000).toFixed(1);
    const cost = event.total_cost_usd.toFixed(2);
    const status = event.is_error ? '❌' : '✅';
    return `${status} Done (${duration}s, $${cost})`;
  }

  /**
   * Splits a formatted HTML string into Telegram-sized chunks (max 4096 chars).
   * Avoids splitting inside HTML tags and attempts to break on newlines.
   */
  chunkMessage(text: string): string[] {
    if (text.length <= TELEGRAM_MAX_LENGTH) {
      return [text];
    }

    const chunks: string[] = [];
    let remaining = text;

    while (remaining.length > 0) {
      if (remaining.length <= TELEGRAM_MAX_LENGTH) {
        chunks.push(remaining);
        break;
      }

      // Locate <pre> block within current window
      const preOpen = remaining.indexOf('<pre>');
      const withinLimit = preOpen !== -1 && preOpen < TELEGRAM_MAX_LENGTH;

      if (withinLimit) {
        const closeIndex = remaining.indexOf('</pre>', preOpen + 5);
        const blockEnd = closeIndex === -1 ? remaining.length : closeIndex + 6;

        if (preOpen > 0) {
          // Break before the code block
          const breakAt = this.bestBreakPoint(remaining, preOpen);
          chunks.push(remaining.slice(0, breakAt));
          remaining = remaining.slice(breakAt).replace(/^\n/, '');
          continue;
        }

        // Pre block starts at 0
        if (blockEnd <= TELEGRAM_MAX_LENGTH) {
          // Whole block fits — include more after it
          const afterBlock = remaining.slice(blockEnd);
          const available = TELEGRAM_MAX_LENGTH - blockEnd;
          let extra = 0;
          if (afterBlock.length > 0 && available > 0) {
            const nextPre = afterBlock.indexOf('<pre>');
            const extraLimit = nextPre !== -1 && nextPre < available ? nextPre : available;
            const nl = afterBlock.lastIndexOf('\n', extraLimit - 1);
            extra = nl > 0 ? nl : Math.min(afterBlock.length, extraLimit);
          }
          chunks.push(remaining.slice(0, blockEnd + extra));
          remaining = remaining.slice(blockEnd + extra).replace(/^\n/, '');
        } else {
          // Block too large — split inside it, preserve open tag
          const openTag = this.extractPreOpenTag(remaining);
          // Reserve room for closing </code></pre> (13 chars)
          const splitAt = TELEGRAM_MAX_LENGTH - 13;
          chunks.push(remaining.slice(0, splitAt) + '</code></pre>');
          remaining = openTag + '\n' + remaining.slice(splitAt);
        }
        continue;
      }

      // No <pre> block in window — break at last newline
      let breakAt = remaining.lastIndexOf('\n', TELEGRAM_MAX_LENGTH - 1);
      if (breakAt <= 0) {
        // Avoid splitting inside an HTML tag
        breakAt = this.findSafeBreak(remaining, TELEGRAM_MAX_LENGTH);
      }
      chunks.push(remaining.slice(0, breakAt));
      remaining = remaining.slice(breakAt).replace(/^\n/, '');
    }

    return chunks;
  }

  /** Splits text on code blocks for formatText processing. */
  private splitOnCodeBlocks(text: string): Array<{ isCode: true; fence: string; text: string } | { isCode: false; text: string }> {
    const parts: Array<{ isCode: true; fence: string; text: string } | { isCode: false; text: string }> = [];
    let pos = 0;

    while (pos < text.length) {
      const fenceStart = text.indexOf('```', pos);
      if (fenceStart === -1) {
        parts.push({ isCode: false, text: text.slice(pos) });
        break;
      }

      if (fenceStart > pos) {
        parts.push({ isCode: false, text: text.slice(pos, fenceStart) });
      }

      // Extract language specifier after ```
      let fenceEnd = fenceStart + 3;
      while (fenceEnd < text.length && /\w/.test(text[fenceEnd])) fenceEnd++;
      const fenceLine = text.slice(fenceStart, fenceEnd);

      const afterFence = text.indexOf('\n', fenceStart);
      const contentStart = afterFence === -1 ? fenceEnd : afterFence + 1;

      const closingFence = text.indexOf('\n```', contentStart);
      if (closingFence === -1) {
        // Unclosed — treat rest as plain text
        parts.push({ isCode: false, text: text.slice(fenceStart) });
        break;
      }

      const closeIndex = closingFence + 1;
      // Trim trailing newline before closing fence
      const rawContent = text.slice(contentStart, closeIndex);
      const content = rawContent.endsWith('\n') ? rawContent.slice(0, -1) : rawContent;
      parts.push({ isCode: true, fence: fenceLine, text: content });
      pos = closeIndex + 3;
    }

    return parts;
  }

  /** Best position to break `text` at or before `limit` (prefers newline). */
  private bestBreakPoint(text: string, limit: number): number {
    if (limit >= text.length) return text.length;
    const nl = text.lastIndexOf('\n', limit - 1);
    return nl > 0 ? nl : limit;
  }

  /** Finds a safe character position to break that is not inside an HTML tag. */
  private findSafeBreak(text: string, limit: number): number {
    const pos = Math.min(limit, text.length);
    // Check if we're inside a tag by scanning backwards for < or >
    const lastOpen = text.lastIndexOf('<', pos - 1);
    const lastClose = text.lastIndexOf('>', pos - 1);
    if (lastOpen <= lastClose) return pos; // not inside a tag
    // Inside a tag — break before the opening <
    return lastOpen > 0 ? lastOpen : limit;
  }

  /** Extracts the opening <pre><code ...> tag from a block starting with <pre>. */
  private extractPreOpenTag(text: string): string {
    const codeOpen = text.indexOf('<code');
    if (codeOpen === -1) return '<pre><code>';
    const codeClose = text.indexOf('>', codeOpen);
    if (codeClose === -1) return '<pre><code>';
    return '<pre>' + text.slice(codeOpen, codeClose + 1);
  }

  private shortPath(filePath: string): string {
    const parts = filePath.split('/').filter(Boolean);
    return parts.slice(-2).join('/');
  }

  private truncate(text: string, maxLen: number): string {
    if (text.length <= maxLen) return text;
    return text.slice(0, maxLen - 3) + '...';
  }

  private getPatternInput(input: Record<string, unknown>): string {
    if (typeof input.pattern === 'string' && input.pattern.trim()) {
      return input.pattern;
    }
    if (typeof input.glob_pattern === 'string' && input.glob_pattern.trim()) {
      return input.glob_pattern;
    }
    if (Array.isArray(input.patterns)) {
      const values = input.patterns.filter(
        (value): value is string => typeof value === 'string' && value.trim().length > 0,
      );
      if (values.length > 0) return values.join(', ');
    }
    return '[unknown pattern]';
  }
}
