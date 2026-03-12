// tests/unit/config.test.ts
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { loadConfig, type TeleClaudeConfig } from '../../src/config.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

vi.mock('node:fs');
vi.mock('node:os');

describe('loadConfig', () => {
  beforeEach(() => {
    vi.mocked(os.homedir).mockReturnValue('/home/testuser');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.TELEGRAM_BOT_TOKEN;
  });

  it('should return defaults when no config file exists', () => {
    vi.mocked(fs.existsSync).mockReturnValue(false);
    process.env.TELEGRAM_BOT_TOKEN = 'test-token-123';

    const config = loadConfig();

    expect(config.telegram.botToken).toBe('test-token-123');
    expect(config.claude.defaultModel).toBe('sonnet');
    expect(config.claude.maxSessions).toBe(5);
    expect(config.security.pairingTTL).toBe(300);
  });

  it('should throw if TELEGRAM_BOT_TOKEN is missing', () => {
    vi.mocked(fs.existsSync).mockReturnValue(false);

    expect(() => loadConfig()).toThrow('TELEGRAM_BOT_TOKEN');
  });

  it('should merge file config with defaults', () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({
      claude: { defaultModel: 'opus', maxSessions: 3 },
    }));
    process.env.TELEGRAM_BOT_TOKEN = 'test-token';

    const config = loadConfig();

    expect(config.claude.defaultModel).toBe('opus');
    expect(config.claude.maxSessions).toBe(3);
    expect(config.security.pairingTTL).toBe(300); // default kept
  });

  it('should resolve dataDir with home directory', () => {
    vi.mocked(fs.existsSync).mockReturnValue(false);
    process.env.TELEGRAM_BOT_TOKEN = 'test-token';

    const config = loadConfig();

    expect(config.security.dataDir).toBe('/home/testuser/.teleclaude');
  });
});
