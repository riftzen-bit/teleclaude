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

    // Process complete lines without allocating a full split array
    let start = 0;
    let newlineIdx = this.buffer.indexOf('\n', start);
    if (newlineIdx === -1) return; // no complete line yet

    while (newlineIdx !== -1) {
      const line = this.buffer.slice(start, newlineIdx).trim();
      start = newlineIdx + 1;

      if (line) {
        try {
          const event = JSON.parse(line) as ClaudeStreamEvent;
          if (!this.shouldFilter(event)) {
            this.emit('event', event);
          }
        } catch {
          this.emit('error', new Error(`Failed to parse stream line: ${line.slice(0, 100)}`));
        }
      }

      newlineIdx = this.buffer.indexOf('\n', start);
    }

    // Keep the remaining incomplete line in the buffer
    this.buffer = this.buffer.slice(start);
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
