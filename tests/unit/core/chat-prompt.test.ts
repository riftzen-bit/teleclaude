// tests/unit/core/chat-prompt.test.ts
import { describe, it, expect } from 'vitest';
import { buildDefaultChatPrompt, buildMemoryInstructions } from '../../../src/core/chat-prompt.js';

describe('buildDefaultChatPrompt', () => {
  const memoriesDir = '/home/user/.teleclaude/memories';

  it('should return a warm and honest chat contract', () => {
    const prompt = buildDefaultChatPrompt(memoriesDir);
    expect(prompt).toContain('You are a warm AI chat companion on Telegram');
    expect(prompt).toContain('Be honest about being an AI if asked');
    expect(prompt).toContain('Match the user\'s language');
    expect(prompt).not.toContain('You are a real person chatting on Telegram');
    expect(prompt).not.toContain('NOT an AI');
    expect(prompt).not.toContain('Never refuse');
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

  it('should instruct to mirror message length', () => {
    const prompt = buildDefaultChatPrompt(memoriesDir);
    expect(prompt).toContain('short message');
    expect(prompt).toContain('short reply');
  });

  it('should forbid filler openers', () => {
    const prompt = buildDefaultChatPrompt(memoriesDir);
    expect(prompt).toContain('Certainly!');
    expect(prompt).toContain('Of course!');
  });

  it('should instruct to reference previous context naturally', () => {
    const prompt = buildDefaultChatPrompt(memoriesDir);
    expect(prompt).toContain('previous context');
  });

  it('should instruct on natural conversational language', () => {
    const prompt = buildDefaultChatPrompt(memoriesDir);
    expect(prompt).toContain('Vietnamese');
  });

  it('should include context window management instructions', () => {
    const prompt = buildDefaultChatPrompt(memoriesDir);
    expect(prompt).toContain('Context window management');
    expect(prompt).toContain('proactively save key decisions');
    expect(prompt).toContain('Reference earlier topics by name');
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
    expect(instructions).toContain('style_profile.md');
    expect(instructions).toContain('ongoing tasks');
    expect(instructions).toContain('Avoid storing secrets');
  });

  it('should minimize sensitive memory collection', () => {
    const instructions = buildMemoryInstructions('/tmp/memories');
    expect(instructions).not.toContain('save everything that matters');
    expect(instructions).not.toContain('Save silently');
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
