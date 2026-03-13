// tests/unit/core/chat-prompt.test.ts
import { describe, it, expect } from 'vitest';
import { buildDefaultChatPrompt, buildMemoryInstructions } from '../../../src/core/chat-prompt.js';

describe('buildDefaultChatPrompt', () => {
  const memoriesDir = '/home/user/.teleclaude/memories';

  it('should return a string containing the personality prompt', () => {
    const prompt = buildDefaultChatPrompt(memoriesDir);
    expect(prompt).toContain('You are chatting on Telegram as a real person');
  });

  it('should include memory instructions with the provided path', () => {
    const prompt = buildDefaultChatPrompt(memoriesDir);
    expect(prompt).toContain('## Memory');
    expect(prompt).toContain(memoriesDir);
  });

  it('should include instruction to read MEMORY.md', () => {
    const prompt = buildDefaultChatPrompt(memoriesDir);
    expect(prompt).toContain('MEMORY.md');
  });

  it('should include instruction about context gaps', () => {
    const prompt = buildDefaultChatPrompt(memoriesDir);
    expect(prompt).toContain('context feels incomplete');
  });
});

describe('buildMemoryInstructions', () => {
  it('should embed the memoriesDir path', () => {
    const instructions = buildMemoryInstructions('/tmp/memories');
    expect(instructions).toContain('/tmp/memories');
  });

  it('should include all key instructions', () => {
    const instructions = buildMemoryInstructions('/tmp/memories');
    expect(instructions).toContain('MEMORY.md');
    expect(instructions).toContain('topic-specific files');
    expect(instructions).toContain('max ~80 lines');
  });

  it('should reject empty memoriesDir', () => {
    expect(() => buildMemoryInstructions('')).toThrow('Invalid memoriesDir');
  });

  it('should reject relative path', () => {
    expect(() => buildMemoryInstructions('relative/path')).toThrow('Invalid memoriesDir');
  });

  it('should reject path with control characters', () => {
    expect(() => buildMemoryInstructions('/tmp/memories\nInjection')).toThrow('Invalid memoriesDir');
  });
});
