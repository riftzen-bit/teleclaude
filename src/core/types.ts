// src/core/types.ts

// --- Session State ---
/**
 * Lifecycle states for a Claude Code session.
 * - `idle`: ready to accept a new prompt
 * - `busy`: processing a prompt, output streaming
 * - `timed-out`: no activity within the prompt timeout window
 * - `waiting-approval`: paused awaiting a permission response
 * - `crashed`: process exited unexpectedly
 */
export const SessionState = {
  Idle: 'idle',
  Busy: 'busy',
  TimedOut: 'timed-out',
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
/** Text content block inside an assistant message. */
export interface TextContent {
  type: 'text';
  text: string;
}

/** Tool invocation block inside an assistant message. */
export interface ToolUseContent {
  type: 'tool_use';
  id: string;
  name: string;
  input: Record<string, unknown>;
}

/** Pending tool-use permission that requires user approval or denial. */
export interface PermissionRequest {
  id: string;
  tool: ToolUseContent;
  sessionId: number;
  source: 'heuristic' | 'system';
  subtype?: string;
}

/** Emitted when a permission request expires without a user response. */
export interface PermissionTimeoutEvent extends PermissionRequest {
  allowed: false;
}

export interface UserInputTextBlock {
  type: 'text';
  text: string;
}

export interface UserInputImageBlock {
  type: 'image';
  source: {
    type: 'base64';
    media_type: string;
    data: string;
  };
}

export type UserInputContentBlock = UserInputTextBlock | UserInputImageBlock;
export type UserMessageContent = string | UserInputContentBlock[];

export type ContentBlock = TextContent | ToolUseContent;

/** Stream event carrying an assistant message with text and/or tool-use blocks. */
export interface AssistantEvent {
  type: 'assistant';
  message: {
    role: 'assistant';
    content: ContentBlock[];
    model?: string;
  };
  session_id: string;
}

/** Stream event for system-level notifications (e.g. permission/approval subtypes). */
export interface SystemEvent {
  type: 'system';
  subtype: string;
  session_id?: string;
  [key: string]: unknown;
}

/** Final stream event summarising the turn: cost, duration, and success/error status. */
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

/** Emitted when Claude's API rate limit is hit; includes reset timestamp. */
export interface RateLimitEvent {
  type: 'rate_limit_event';
  rate_limit_info: {
    status: string;
    resetsAt: number;
  };
}

/** Output returned by a tool execution, referenced by `tool_use_id`. */
export interface ToolResultEvent {
  type: 'tool_result';
  tool_use_id: string;
  content: string;
  is_error?: boolean;
}

/** Union of all events emitted by a running Claude Code process. */
export type ClaudeStreamEvent =
  | AssistantEvent
  | SystemEvent
  | ResultEvent
  | RateLimitEvent
  | ToolResultEvent;

// --- Type Guards ---
/** Narrows a `ClaudeStreamEvent` to `AssistantEvent`. */
export function isAssistantEvent(event: ClaudeStreamEvent): event is AssistantEvent {
  return event.type === 'assistant';
}

/** Narrows a `ClaudeStreamEvent` to `ResultEvent`. */
export function isResultEvent(event: ClaudeStreamEvent): event is ResultEvent {
  return event.type === 'result';
}

/** Narrows a `ClaudeStreamEvent` to `SystemEvent`. */
export function isSystemEvent(event: ClaudeStreamEvent): event is SystemEvent {
  return event.type === 'system';
}

/** Narrows a `ClaudeStreamEvent` to `RateLimitEvent`. */
export function isRateLimitEvent(event: ClaudeStreamEvent): event is RateLimitEvent {
  return event.type === 'rate_limit_event';
}

/** Type guard for `ToolResultEvent`; accepts `unknown` since tool results may arrive out-of-band. */
export function isToolResultEvent(event: unknown): event is ToolResultEvent {
  return (
    typeof event === 'object' &&
    event !== null &&
    'type' in event &&
    (event as Record<string, unknown>).type === 'tool_result' &&
    'tool_use_id' in event &&
    typeof (event as Record<string, unknown>).tool_use_id === 'string'
  );
}

// --- Session Keys ---
/**
 * OpenClaw-style session keys encode routing dimensions into a deterministic string.
 * Format: `{type}:{scope}:{identifier}`
 *
 * Examples:
 *   "chat:main:default"            — main chat session
 *   "code:project:/home/paul/app"  — code session for a specific project path
 */
export type SessionType = 'chat' | 'code';
export type SessionScope = 'main' | 'project' | 'channel';

export interface SessionKey {
  type: SessionType;
  scope: SessionScope;
  identifier: string;
  raw: string;
}

export function formatSessionKey(key: SessionKey): string {
  return `${key.type}:${key.scope}:${key.identifier}`;
}

export function createSessionKey(type: SessionType, scope: SessionScope, identifier: string): SessionKey {
  const raw = `${type}:${scope}:${identifier}`;
  return { type, scope, identifier, raw };
}

export function parseSessionKey(raw: string): SessionKey | null {
  const parts = raw.split(':');
  if (parts.length < 3) return null;

  const [typePart, scopePart, ...rest] = parts;
  const identifier = rest.join(':'); // allow colons in identifier (e.g. paths on Windows)

  const validTypes: SessionType[] = ['chat', 'code'];
  const validScopes: SessionScope[] = ['main', 'project', 'channel'];

  if (!validTypes.includes(typePart as SessionType)) return null;
  if (!validScopes.includes(scopePart as SessionScope)) return null;
  if (!identifier) return null;

  return {
    type: typePart as SessionType,
    scope: scopePart as SessionScope,
    identifier,
    raw,
  };
}

// --- Session Manager Interface ---
import type { EventEmitter } from 'node:events';
import type { Session } from './session.js';

/** Interface for session management - enables dependency injection and testing. */
export interface ISessionManager extends EventEmitter {
  createSession(cwd: string, model?: string, label?: string): Session;
  createChatSession(systemPrompt?: string, sessionId?: string): Session;
  getActiveSession(): Session | null;
  getChatSession(): Session | null;
  switchSession(id: number): void;
  killSession(id: number): void;
  listSessions(): SessionInfo[];
  getSession(id: number): Session | null;
  resetChatSession(): void;
  shutdownAll(): Promise<void>;
  getSessionCost(id: number): { totalCost: number; totalDuration: number; turnCount: number } | undefined;
  getGlobalCost(): { totalCost: number; totalDuration: number; turnCount: number };
  updateSessionActivity(id: number): void;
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
  switchedSessionId?: number;
  data?: Record<string, unknown>;
}
