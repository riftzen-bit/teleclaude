// src/channels/telegram/formatter.ts

// Inline types until src/core/types.ts exists
interface ToolUseContent {
  type: 'tool_use';
  id: string;
  name: string;
  input: Record<string, unknown>;
}

interface ResultEvent {
  type: 'result';
  subtype: 'success' | 'error';
  is_error: boolean;
  duration_ms: number;
  result: string;
  session_id: string;
  total_cost_usd: number;
}

const TELEGRAM_MAX_LENGTH = 4096;

// MarkdownV2 special chars that need escaping (outside code blocks)
const SPECIAL_CHARS = /([_*\[\]()~`>#+\-=|{}.!\\])/g;

export class TelegramFormatter {
  escapeMarkdownV2(text: string): string {
    return text.replace(SPECIAL_CHARS, '\\$1');
  }

  formatText(text: string): string {
    // Split by code blocks, escape only non-code parts
    const parts = text.split(/(```[\s\S]*?```|`[^`]+`)/g);
    return parts
      .map((part) => {
        if (part.startsWith('```') || part.startsWith('`')) {
          return part; // preserve code blocks
        }
        return this.escapeMarkdownV2(part);
      })
      .join('');
  }

  formatToolUse(tool: ToolUseContent): string {
    const input = tool.input;
    switch (tool.name) {
      case 'Edit':
        return `🔧 *Edit* \`${this.shortPath(input.file_path as string)}\``;
      case 'Write':
        return `📝 *Write* \`${this.shortPath(input.file_path as string)}\``;
      case 'Read':
        return `📖 *Read* \`${this.shortPath(input.file_path as string)}\``;
      case 'Bash':
        return `💻 *Bash* \`${this.truncate(input.command as string, 60)}\``;
      case 'Glob':
        return `🔍 *Glob* \`${input.pattern}\``;
      case 'Grep':
        return `🔍 *Grep* \`${input.pattern}\``;
      default:
        return `🔧 *${this.escapeMarkdownV2(tool.name)}*`;
    }
  }

  formatResult(event: ResultEvent): string {
    const duration = (event.duration_ms / 1000).toFixed(1);
    const cost = event.total_cost_usd.toFixed(2);
    const status = event.is_error ? '❌' : '✅';
    return `${status} Done \\(${duration}s, \\$${cost}\\)`;
  }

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

      // Try to break at newline within limit
      let breakAt = remaining.lastIndexOf('\n', TELEGRAM_MAX_LENGTH - 1);
      if (breakAt <= 0) {
        // No good newline break, break at limit
        breakAt = TELEGRAM_MAX_LENGTH;
      }

      chunks.push(remaining.slice(0, breakAt));
      remaining = remaining.slice(breakAt).replace(/^\n/, '');
    }

    return chunks;
  }

  private shortPath(filePath: string): string {
    // Show last 2 path components
    const parts = filePath.split('/').filter(Boolean);
    return parts.slice(-2).join('/');
  }

  private truncate(text: string, maxLen: number): string {
    if (text.length <= maxLen) return text;
    return text.slice(0, maxLen - 3) + '...';
  }
}
