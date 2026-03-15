// src/channels/registry.ts
import type { ChannelAdapter, ChannelRegistry } from './types.js';

export class SimpleChannelRegistry implements ChannelRegistry {
  private readonly channels = new Map<string, ChannelAdapter>();

  register(adapter: ChannelAdapter): void {
    if (this.channels.has(adapter.id)) {
      throw new Error(`Channel '${adapter.id}' is already registered`);
    }
    this.channels.set(adapter.id, adapter);
  }

  get(id: string): ChannelAdapter | undefined {
    return this.channels.get(id);
  }

  list(): ChannelAdapter[] {
    return Array.from(this.channels.values());
  }

  async startAll(): Promise<void> {
    await Promise.all(this.list().map((adapter) => adapter.start()));
  }

  async stopAll(): Promise<void> {
    await Promise.allSettled(this.list().map((adapter) => adapter.stop()));
  }
}
