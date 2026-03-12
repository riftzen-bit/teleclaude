// src/core/types.ts

// --- Session State ---
export const SessionState = {
  Idle: 'idle',
  Busy: 'busy',
  WaitingApproval: 'waiting-approval',
  Crashed: 'crashed',
} as const;

export type SessionStateType = (typeof SessionState)[keyof typeof SessionState];

export interface SessionInfo {
  id: number;
  sessionId: string; // UUID for Claude Code --session-id
  cwd: string;
  state: SessionStateType;
  model: string;
  createdAt: Date;
  label?: string; // user-friendly name like "backend"
}

// --- Claude Code Stream Events ---
export interface TextContent {
  type: 'text';
  text: string;
}

export interface ToolUseContent {
  type: 'tool_use';
  id: string;
  name: string;
  input: Record<string, unknown>;
}

export type ContentBlock = TextContent | ToolUseContent;

export interface AssistantEvent {
  type: 'assistant';
  message: {
    role: 'assistant';
    content: ContentBlock[];
    model?: string;
  };
  session_id: string;
}

export interface SystemEvent {
  type: 'system';
  subtype: string;
  session_id?: string;
  [key: string]: unknown;
}

export interface ResultEvent {
  type: 'result';
  subtype: 'success' | 'error';
  is_error: boolean;
  duration_ms: number;
  result: string;
  session_id: string;
  total_cost_usd: number;
  usage?: Record<string, unknown>;
}

export interface RateLimitEvent {
  type: 'rate_limit_event';
  rate_limit_info: {
    status: string;
    resetsAt: number;
  };
}

export type ClaudeStreamEvent =
  | AssistantEvent
  | SystemEvent
  | ResultEvent
  | RateLimitEvent;

// --- Type Guards ---
export function isAssistantEvent(event: ClaudeStreamEvent): event is AssistantEvent {
  return event.type === 'assistant';
}

export function isResultEvent(event: ClaudeStreamEvent): event is ResultEvent {
  return event.type === 'result';
}

export function isSystemEvent(event: ClaudeStreamEvent): event is SystemEvent {
  return event.type === 'system';
}

export function isRateLimitEvent(event: ClaudeStreamEvent): event is RateLimitEvent {
  return event.type === 'rate_limit_event';
}

// --- Gateway Events (internal) ---
export interface GatewayMessage {
  type: 'prompt' | 'command' | 'permission-response';
  userId: number; // Telegram user ID
  sessionId?: number;
  content: string;
  data?: Record<string, unknown>;
}

export interface GatewayResponse {
  type: 'text' | 'tool-use' | 'permission-request' | 'error' | 'complete' | 'status' | 'setup_required';
  sessionId: number;
  content: string;
  data?: Record<string, unknown>;
}
