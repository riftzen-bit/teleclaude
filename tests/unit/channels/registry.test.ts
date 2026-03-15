// tests/unit/channels/registry.test.ts
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SimpleChannelRegistry } from '../../../src/channels/registry.js';
import type { ChannelAdapter, ChannelCapabilities } from '../../../src/channels/types.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const BASE_CAPABILITIES: ChannelCapabilities = {
  maxMessageLength: 4096,
  supportsMarkdown: false,
  supportsHTML: true,
  supportsInlineKeyboards: true,
  supportsEditing: true,
  supportsMedia: true,
  supportsThreading: false,
};

function makeAdapter(id: string, name: string): ChannelAdapter {
  return {
    id,
    name,
    capabilities: { ...BASE_CAPABILITIES },
    start: vi.fn().mockResolvedValue(undefined),
    stop: vi.fn().mockResolvedValue(undefined),
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('SimpleChannelRegistry', () => {
  let registry: SimpleChannelRegistry;

  beforeEach(() => {
    registry = new SimpleChannelRegistry();
  });

  describe('register', () => {
    it('registers a channel adapter', () => {
      const adapter = makeAdapter('telegram', 'Telegram');
      registry.register(adapter);
      expect(registry.get('telegram')).toBe(adapter);
    });

    it('throws when registering the same id twice', () => {
      registry.register(makeAdapter('telegram', 'Telegram'));
      expect(() => registry.register(makeAdapter('telegram', 'Telegram 2'))).toThrow(
        "Channel 'telegram' is already registered",
      );
    });
  });

  describe('get', () => {
    it('returns undefined for unknown id', () => {
      expect(registry.get('discord')).toBeUndefined();
    });

    it('returns the correct adapter by id', () => {
      const telegram = makeAdapter('telegram', 'Telegram');
      const discord = makeAdapter('discord', 'Discord');
      registry.register(telegram);
      registry.register(discord);
      expect(registry.get('discord')).toBe(discord);
    });
  });

  describe('list', () => {
    it('returns empty array when no channels registered', () => {
      expect(registry.list()).toEqual([]);
    });

    it('returns all registered adapters', () => {
      const telegram = makeAdapter('telegram', 'Telegram');
      const discord = makeAdapter('discord', 'Discord');
      registry.register(telegram);
      registry.register(discord);
      expect(registry.list()).toHaveLength(2);
      expect(registry.list()).toContain(telegram);
      expect(registry.list()).toContain(discord);
    });
  });

  describe('startAll', () => {
    it('calls start on every registered adapter', async () => {
      const telegram = makeAdapter('telegram', 'Telegram');
      const discord = makeAdapter('discord', 'Discord');
      registry.register(telegram);
      registry.register(discord);
      await registry.startAll();
      expect(telegram.start).toHaveBeenCalledOnce();
      expect(discord.start).toHaveBeenCalledOnce();
    });

    it('resolves when no adapters are registered', async () => {
      await expect(registry.startAll()).resolves.toBeUndefined();
    });

    it('rejects if any adapter start rejects', async () => {
      const failing = makeAdapter('bad', 'Bad');
      vi.mocked(failing.start).mockRejectedValue(new Error('start failed'));
      registry.register(failing);
      await expect(registry.startAll()).rejects.toThrow('start failed');
    });
  });

  describe('stopAll', () => {
    it('calls stop on every registered adapter', async () => {
      const telegram = makeAdapter('telegram', 'Telegram');
      const discord = makeAdapter('discord', 'Discord');
      registry.register(telegram);
      registry.register(discord);
      await registry.stopAll();
      expect(telegram.stop).toHaveBeenCalledOnce();
      expect(discord.stop).toHaveBeenCalledOnce();
    });

    it('resolves when no adapters are registered', async () => {
      await expect(registry.stopAll()).resolves.toBeUndefined();
    });

    it('resolves even if an adapter stop rejects (allSettled)', async () => {
      const good = makeAdapter('good', 'Good');
      const failing = makeAdapter('bad', 'Bad');
      vi.mocked(failing.stop).mockRejectedValue(new Error('stop failed'));
      registry.register(good);
      registry.register(failing);
      await expect(registry.stopAll()).resolves.toBeUndefined();
      expect(good.stop).toHaveBeenCalledOnce();
      expect(failing.stop).toHaveBeenCalledOnce();
    });
  });
});
