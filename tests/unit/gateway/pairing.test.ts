// tests/unit/gateway/pairing.test.ts
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { PairingManager } from '../../../src/gateway/pairing.js';
import * as fs from 'node:fs';

vi.mock('node:fs');

describe('PairingManager', () => {
  let pairing: PairingManager;
  const dataDir = '/tmp/.teleclaude-test';

  beforeEach(() => {
    pairing = new PairingManager(dataDir, 300);
    vi.mocked(fs.existsSync).mockReturnValue(false);
    vi.mocked(fs.mkdirSync).mockReturnValue(undefined);
    vi.mocked(fs.writeFileSync).mockReturnValue(undefined);
    vi.mocked(fs.unlinkSync).mockReturnValue(undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('should generate a 6-character alphanumeric pairing code', () => {
    const code = pairing.generateCode();
    expect(code).toMatch(/^[A-Z0-9]{6}$/);
  });

  it('should write pending pairing to filesystem', () => {
    pairing.generateCode();
    expect(fs.writeFileSync).toHaveBeenCalledWith(
      expect.stringContaining('pending-pairing.json'),
      expect.any(String),
      'utf-8',
    );
  });

  it('should validate correct pairing code', () => {
    const code = pairing.generateCode();
    // Mock reading the pending file
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({
      code,
      expiresAt: Date.now() + 300000,
    }));

    const result = pairing.validateCode(code, 123456);
    expect(result).toBe(true);
  });

  it('should reject expired pairing code', () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({
      code: 'ABC123',
      expiresAt: Date.now() - 1000, // expired
    }));

    const result = pairing.validateCode('ABC123', 123456);
    expect(result).toBe(false);
  });

  it('should reject wrong pairing code', () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({
      code: 'ABC123',
      expiresAt: Date.now() + 300000,
    }));

    const result = pairing.validateCode('WRONG1', 123456);
    expect(result).toBe(false);
  });

  it('should save paired user after successful validation', () => {
    const code = pairing.generateCode();
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({
      code,
      expiresAt: Date.now() + 300000,
    }));

    pairing.validateCode(code, 789);

    expect(fs.writeFileSync).toHaveBeenCalledWith(
      expect.stringContaining('paired.json'),
      expect.stringContaining('"telegramUserId":789'),
      'utf-8',
    );
  });

  it('should check if user is paired', () => {
    const code = pairing.generateCode();
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({
      code,
      expiresAt: Date.now() + 300000,
    }));

    pairing.validateCode(code, 789);

    expect(pairing.isPaired(789)).toBe(true);
    expect(pairing.isPaired(999)).toBe(false);
  });

  it('should unpair user', () => {
    pairing.unpair();
    expect(fs.unlinkSync).toHaveBeenCalledWith(
      expect.stringContaining('paired.json'),
    );
  });

  it('should rate limit pairing attempts', () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({
      code: 'ABC123',
      expiresAt: Date.now() + 300000,
    }));

    // 5 attempts should be fine
    for (let i = 0; i < 5; i++) {
      pairing.validateCode('WRONG1', 123);
    }

    // 6th should be rate limited
    expect(() => pairing.validateCode('WRONG1', 123)).toThrow('Rate limit');
  });
});
