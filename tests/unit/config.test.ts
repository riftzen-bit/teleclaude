// tests/unit/config.test.ts
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { loadConfig, loadDataDir, loadSecuritySettings } from '../../src/config.js';
import * as fs from 'node:fs';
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
    delete process.env.TELEGRAM_MODE;
    delete process.env.TELEGRAM_WEBHOOK_URL;
    delete process.env.TELEGRAM_WEBHOOK_PORT;
    delete process.env.TELEGRAM_WEBHOOK_SECRET;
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

  it('should accept newer Claude permission modes from config', () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({
      claude: { permissionMode: 'bypassPermissions' },
    }));
    process.env.TELEGRAM_BOT_TOKEN = 'test-token';

    const config = loadConfig();

    expect(config.claude.permissionMode).toBe('bypassPermissions');
  });

  it('should prefer TELEGRAM_BOT_TOKEN over config file token', () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({
      telegram: { botToken: 'file-token' },
    }));
    process.env.TELEGRAM_BOT_TOKEN = 'env-token';

    const config = loadConfig();

    expect(config.telegram.botToken).toBe('env-token');
  });

  it('should accept an explicit bot token override when env is missing', () => {
    vi.mocked(fs.existsSync).mockReturnValue(false);

    const config = loadConfig('override-token');

    expect(config.telegram.botToken).toBe('override-token');
  });

  it('should resolve dataDir with home directory', () => {
    vi.mocked(fs.existsSync).mockReturnValue(false);
    process.env.TELEGRAM_BOT_TOKEN = 'test-token';

    const config = loadConfig();

    expect(config.security.dataDir).toBe('/home/testuser/.teleclaude');
  });

  it('should load security settings from config file', () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({
      security: {
        pairingTTL: 900,
        dataDir: '~/.custom-teleclaude',
      },
    }));

    const settings = loadSecuritySettings();

    expect(settings.pairingTTL).toBe(900);
    expect(settings.dataDir).toBe('/home/testuser/.custom-teleclaude');
    expect(loadDataDir()).toBe('/home/testuser/.custom-teleclaude');
  });

  it('should throw descriptive error on malformed config JSON', () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue('{ not json');
    process.env.TELEGRAM_BOT_TOKEN = 'test-token';

    expect(() => loadConfig()).toThrow('Invalid JSON in config file');
  });

  it('should throw descriptive error when config root is not an object', () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue('[]');
    process.env.TELEGRAM_BOT_TOKEN = 'test-token';

    expect(() => loadConfig()).toThrow('Config file root must be a JSON object');
  });

  it('should throw malformed JSON error from security helpers', () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue('{ bad json');

    expect(() => loadSecuritySettings()).toThrow('Invalid JSON in config file');
    expect(() => loadDataDir()).toThrow('Invalid JSON in config file');
  });

  it('should keep an absolute dataDir unchanged in security config', () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({
      security: { dataDir: '/var/data/teleclaude' },
    }));

    const settings = loadSecuritySettings();

    expect(settings.dataDir).toBe('/var/data/teleclaude');
  });

  it('should keep an absolute dataDir unchanged in loadConfig', () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({
      security: { dataDir: '/absolute/data' },
    }));
    process.env.TELEGRAM_BOT_TOKEN = 'test-token';

    const config = loadConfig();

    expect(config.security.dataDir).toBe('/absolute/data');
  });

  it('should clamp maxSessions to the schema minimum (1) when provided value is below range', () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({
      claude: { maxSessions: 0 },
    }));
    process.env.TELEGRAM_BOT_TOKEN = 'test-token';

    expect(() => loadConfig()).toThrow();
  });

  it('should clamp maxSessions to schema maximum (20) when provided value exceeds range', () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({
      claude: { maxSessions: 99 },
    }));
    process.env.TELEGRAM_BOT_TOKEN = 'test-token';

    expect(() => loadConfig()).toThrow();
  });

  it('should resolve tilde dataDir with home directory in loadConfig', () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({
      security: { dataDir: '~/custom-dir' },
    }));
    process.env.TELEGRAM_BOT_TOKEN = 'test-token';

    const config = loadConfig();

    expect(config.security.dataDir).toBe('/home/testuser/custom-dir');
  });

  it('should accept pairingTTL at boundary values (min=60, max=3600)', () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({
      security: { pairingTTL: 60 },
    }));
    process.env.TELEGRAM_BOT_TOKEN = 'test-token';

    const config = loadConfig();
    expect(config.security.pairingTTL).toBe(60);
  });

  it('should reject pairingTTL below minimum (60)', () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({
      security: { pairingTTL: 59 },
    }));
    process.env.TELEGRAM_BOT_TOKEN = 'test-token';

    expect(() => loadConfig()).toThrow();
  });

  it('should use security defaults when file has no security key', () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({
      claude: { defaultModel: 'haiku' },
    }));

    const settings = loadSecuritySettings();

    expect(settings.pairingTTL).toBe(300);
    expect(settings.dataDir).toBe('/home/testuser/.teleclaude');
  });

  // Bug fix tests

  it('should throw when TELEGRAM_MODE=webhook but TELEGRAM_WEBHOOK_URL is not set', () => {
    vi.mocked(fs.existsSync).mockReturnValue(false);
    process.env.TELEGRAM_BOT_TOKEN = 'test-token';
    process.env.TELEGRAM_MODE = 'webhook';

    expect(() => loadConfig()).toThrow('TELEGRAM_WEBHOOK_URL is required when TELEGRAM_MODE=webhook');
  });

  it('should accept webhook mode when TELEGRAM_WEBHOOK_URL is provided', () => {
    vi.mocked(fs.existsSync).mockReturnValue(false);
    process.env.TELEGRAM_BOT_TOKEN = 'test-token';
    process.env.TELEGRAM_MODE = 'webhook';
    process.env.TELEGRAM_WEBHOOK_URL = 'https://example.com/webhook';

    const config = loadConfig();

    expect(config.telegram.mode).toBe('webhook');
    expect(config.telegram.webhook?.url).toBe('https://example.com/webhook');
  });

  it('should ignore invalid TELEGRAM_WEBHOOK_PORT and omit port', () => {
    vi.mocked(fs.existsSync).mockReturnValue(false);
    process.env.TELEGRAM_BOT_TOKEN = 'test-token';
    process.env.TELEGRAM_MODE = 'webhook';
    process.env.TELEGRAM_WEBHOOK_URL = 'https://example.com/webhook';
    process.env.TELEGRAM_WEBHOOK_PORT = 'abc';

    const config = loadConfig();

    expect(config.telegram.webhook?.port).toBeUndefined();
  });

  it('should parse a valid TELEGRAM_WEBHOOK_PORT as a number', () => {
    vi.mocked(fs.existsSync).mockReturnValue(false);
    process.env.TELEGRAM_BOT_TOKEN = 'test-token';
    process.env.TELEGRAM_MODE = 'webhook';
    process.env.TELEGRAM_WEBHOOK_URL = 'https://example.com/webhook';
    process.env.TELEGRAM_WEBHOOK_PORT = '8443';

    const config = loadConfig();

    expect(config.telegram.webhook?.port).toBe(8443);
  });

  it('should not share extraArgs array instance across parses', () => {
    vi.mocked(fs.existsSync).mockReturnValue(false);
    process.env.TELEGRAM_BOT_TOKEN = 'test-token';

    const config1 = loadConfig();
    const config2 = loadConfig();

    config1.claude.extraArgs.push('--foo');
    expect(config2.claude.extraArgs).toHaveLength(0);
  });
});
