// tests/unit/core/types.test.ts
import { describe, it, expect } from 'vitest';
import {
  SessionState,
  type SessionInfo,
  type ClaudeStreamEvent,
  type AssistantEvent,
  type ResultEvent,
  type SystemEvent,
} from '../../../src/core/types.js';

describe('SessionState', () => {
  it('should define all valid session states', () => {
    expect(SessionState.Idle).toBe('idle');
    expect(SessionState.Busy).toBe('busy');
    expect(SessionState.WaitingApproval).toBe('waiting-approval');
    expect(SessionState.Crashed).toBe('crashed');
  });
});

describe('SessionInfo', () => {
  it('should accept valid session info', () => {
    const info: SessionInfo = {
      id: 1,
      sessionId: 'abc-123',
      cwd: '/home/user/project',
      state: SessionState.Idle,
      model: 'sonnet',
      createdAt: new Date(),
    };
    expect(info.id).toBe(1);
    expect(info.state).toBe('idle');
  });
});

describe('ClaudeStreamEvent type guards', () => {
  it('should identify assistant events', () => {
    const event: AssistantEvent = {
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'Hello' }],
      },
      session_id: 'abc',
    };
    expect(event.type).toBe('assistant');
  });

  it('should identify result events', () => {
    const event: ResultEvent = {
      type: 'result',
      subtype: 'success',
      is_error: false,
      duration_ms: 1000,
      result: 'done',
      session_id: 'abc',
      total_cost_usd: 0.01,
    };
    expect(event.type).toBe('result');
    expect(event.is_error).toBe(false);
  });
});
