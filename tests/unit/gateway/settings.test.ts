// tests/unit/gateway/settings.test.ts
import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as fs from 'node:fs';
import { SettingsManager } from '../../../src/gateway/settings.js';

vi.mock('node:fs');

describe('SettingsManager', () => {
  const dataDir = '/tmp/test-teleclaude';

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(fs.existsSync).mockReturnValue(false);
    vi.mocked(fs.mkdirSync).mockReturnValue(undefined);
    vi.mocked(fs.writeFileSync).mockReturnValue(undefined);
  });

  it('should return default model when no settings file exists', () => {
    const settings = new SettingsManager(dataDir, 'sonnet');
    expect(settings.getModel()).toBe('sonnet');
  });

  it('should return null effort by default (no --effort flag)', () => {
    const settings = new SettingsManager(dataDir, 'sonnet');
    expect(settings.getEffort()).toBeNull();
  });

  it('should return empty array from getEffortArgs when effort is null', () => {
    const settings = new SettingsManager(dataDir, 'sonnet');
    expect(settings.getEffortArgs()).toEqual([]);
  });

  it('should load model from settings file', () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({ model: 'opus', effort: null }));
    const settings = new SettingsManager(dataDir, 'sonnet');
    expect(settings.getModel()).toBe('opus');
  });

  it('should load effort from settings file', () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({ model: 'sonnet', effort: 'max' }));
    const settings = new SettingsManager(dataDir, 'sonnet');
    expect(settings.getEffort()).toBe('max');
    expect(settings.getEffortArgs()).toEqual(['--effort', 'max']);
  });

  it('should persist model to settings file', () => {
    const settings = new SettingsManager(dataDir, 'sonnet');
    settings.setModel('opus');
    expect(settings.getModel()).toBe('opus');
    expect(fs.writeFileSync).toHaveBeenCalledWith(
      expect.stringContaining('settings.json'),
      expect.stringContaining('"model":"opus"'),
      { encoding: 'utf-8', mode: 0o600 },
    );
  });

  it('should persist effort to settings file', () => {
    const settings = new SettingsManager(dataDir, 'sonnet');
    settings.setEffort('high');
    expect(settings.getEffort()).toBe('high');
    expect(fs.writeFileSync).toHaveBeenCalledWith(
      expect.stringContaining('settings.json'),
      expect.stringContaining('"effort":"high"'),
      { encoding: 'utf-8', mode: 0o600 },
    );
  });

  it('should reject empty model name', () => {
    const settings = new SettingsManager(dataDir, 'sonnet');
    expect(() => settings.setModel('')).toThrow();
  });

  it('should reject whitespace-only model name', () => {
    const settings = new SettingsManager(dataDir, 'sonnet');
    expect(() => settings.setModel('   ')).toThrow();
  });

  it('should reject invalid effort level', () => {
    const settings = new SettingsManager(dataDir, 'sonnet');
    expect(() => settings.setEffort('ultra')).toThrow();
  });

  it('should accept all valid effort levels', () => {
    const settings = new SettingsManager(dataDir, 'sonnet');
    for (const level of ['low', 'medium', 'high', 'max']) {
      settings.setEffort(level);
      expect(settings.getEffort()).toBe(level);
    }
  });

  it('should accept any non-empty string as model', () => {
    const settings = new SettingsManager(dataDir, 'sonnet');
    settings.setModel('claude-sonnet-4-20250514');
    expect(settings.getModel()).toBe('claude-sonnet-4-20250514');
  });

  it('should fall back to default model if settings file is corrupt', () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue('not json');
    const settings = new SettingsManager(dataDir, 'sonnet');
    expect(settings.getModel()).toBe('sonnet');
  });

  it('should ignore invalid effort in settings file and still load model', () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({ model: 'opus', effort: 'extreme' }));
    const settings = new SettingsManager(dataDir, 'sonnet');
    expect(settings.getModel()).toBe('opus');
    expect(settings.getEffort()).toBeNull();
  });

  it('should rethrow non-SyntaxError exceptions from load', () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockImplementation(() => { throw new Error('EACCES'); });
    expect(() => new SettingsManager(dataDir, 'sonnet')).toThrow('EACCES');
  });
});
