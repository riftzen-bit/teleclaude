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
    vi.mocked(fs.chmodSync).mockReturnValue(undefined);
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
      { encoding: 'utf-8', mode: 0o600 },
    );
  });

  it('should create the data directory with secure permissions', () => {
    pairing.generateCode();

    expect(fs.mkdirSync).toHaveBeenCalledWith(dataDir, { recursive: true, mode: 0o700 });
  });

  it('should harden permissions for existing directory and pairing files', () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);

    pairing.generateCode();

    expect(fs.chmodSync).toHaveBeenCalledWith(dataDir, 0o700);
    expect(fs.chmodSync).toHaveBeenCalledWith(
      expect.stringContaining('pending-pairing.json'),
      0o600,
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
      { encoding: 'utf-8', mode: 0o600 },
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

  it('should revoke pending pairing code on unpair', () => {
    pairing.generateCode();

    pairing.unpair();

    expect(fs.unlinkSync).toHaveBeenCalledWith(
      expect.stringContaining('pending-pairing.json'),
    );
    expect((pairing as any).currentCode).toBeNull();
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

  it('should accept code compared via constant-time comparison', () => {
    // Verifies the timing-safe path: correct code succeeds, wrong code fails
    const code = pairing.generateCode();
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({
      code,
      expiresAt: Date.now() + 300000,
    }));

    expect(pairing.validateCode(code, 123456)).toBe(true);
  });

  it('should reject code that differs only in length (timing-safe length check)', () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({
      code: 'ABC123',
      expiresAt: Date.now() + 300000,
    }));

    // Shorter code — length mismatch short-circuits before timingSafeEqual
    const result = pairing.validateCode('AB', 123456);
    expect(result).toBe(false);
  });

  it('should prune expired rate-limit entries', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-03-14T00:00:00Z'));
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({
      code: 'ABC123',
      expiresAt: Date.now() + 300000,
    }));

    pairing.validateCode('WRONG1', 1);
    pairing.validateCode('WRONG1', 2);
    expect((pairing as any).attempts.size).toBe(2);

    vi.advanceTimersByTime(60001);
    pairing.validateCode('WRONG1', 3);

    expect((pairing as any).attempts.size).toBe(1);
    vi.useRealTimers();
  });
});
