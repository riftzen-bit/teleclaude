// src/core/stream-parser.ts
import { EventEmitter } from 'node:events';
import type { AssistantEvent, ClaudeStreamEvent, ToolUseContent } from './types.js';

export interface StreamParserOptions {
  filterHooks?: boolean;
}

export class StreamParser extends EventEmitter {
  private static readonly MAX_BUFFER = 10 * 1024 * 1024; // 10MB
  private buffer = '';
  private filterHooks: boolean;

  constructor(options: StreamParserOptions = {}) {
    super();
    this.filterHooks = options.filterHooks ?? false;
  }

  feed(chunk: string): void {
    this.buffer += chunk;
    if (this.buffer.length > StreamParser.MAX_BUFFER) {
      this.emit('error', new Error('Stream buffer overflow'));
      this.buffer = '';
      return;
    }
    const lines = this.buffer.split('\n');
    // Keep the last incomplete line in the buffer
    this.buffer = lines.pop() ?? '';

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;

      try {
        const event = JSON.parse(trimmed) as ClaudeStreamEvent;
        if (this.shouldFilter(event)) continue;
        this.emit('event', event);
      } catch (err) {
        this.emit('error', new Error(`Failed to parse stream line: ${trimmed.slice(0, 100)}`));
      }
    }
  }

  private shouldFilter(event: ClaudeStreamEvent): boolean {
    if (!this.filterHooks) return false;
    if (event.type !== 'system') return false;
    const subtype = (event as { subtype?: string }).subtype;
    return subtype === 'hook_started' || subtype === 'hook_response';
  }

  extractText(event: AssistantEvent): string {
    return event.message.content
      .filter((c): c is { type: 'text'; text: string } => c.type === 'text')
      .map((c) => c.text)
      .join('');
  }

  extractToolUse(event: AssistantEvent): ToolUseContent[] {
    return event.message.content.filter(
      (c): c is ToolUseContent => c.type === 'tool_use',
    );
  }

  reset(): void {
    this.buffer = '';
  }
}
