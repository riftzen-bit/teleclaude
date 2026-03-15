// src/channels/types.ts
// Channel adapter abstraction — every channel (Telegram, Discord, etc.) implements ChannelAdapter.

export interface ChannelCapabilities {
  maxMessageLength: number;       // 4096 for Telegram, 2000 for Discord
  supportsMarkdown: boolean;
  supportsHTML: boolean;
  supportsInlineKeyboards: boolean;
  supportsEditing: boolean;       // Can edit sent messages (for streaming)
  supportsMedia: boolean;         // Can send/receive images
  supportsThreading: boolean;     // Supports message threads
}

export interface MediaAttachment {
  type: 'image' | 'document' | 'video' | 'audio';
  mimeType: string;
  data: Buffer | string;          // Buffer for binary, string for base64
  filename?: string;
}

export interface InlineKeyboard {
  rows: Array<
    Array<{
      text: string;
      callbackData: string;
    }>
  >;
}

// Channel-agnostic inbound message envelope.
export interface InboundMessage {
  channelId: string;              // Which channel this came from ('telegram', 'discord', …)
  senderId: string;               // User ID on that channel
  text?: string;
  media?: MediaAttachment[];
  replyToMessageId?: string;
  threadId?: string;
}

// Channel-agnostic outbound message envelope.
export interface OutboundMessage {
  text: string;
  parseMode?: 'HTML' | 'Markdown' | 'plain';
  keyboard?: InlineKeyboard;
  replyToMessageId?: string;
  media?: MediaAttachment[];
}

// Core adapter interface — one implementation per channel.
export interface ChannelAdapter {
  readonly id: string;            // 'telegram', 'discord', etc.
  readonly name: string;          // 'Telegram', 'Discord', etc.
  readonly capabilities: ChannelCapabilities;

  start(): Promise<void>;
  stop(): Promise<void>;
}

// Registry that manages all active channel adapters.
export interface ChannelRegistry {
  register(adapter: ChannelAdapter): void;
  get(id: string): ChannelAdapter | undefined;
  list(): ChannelAdapter[];
  startAll(): Promise<void>;
  stopAll(): Promise<void>;
}
