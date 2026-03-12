// src/gateway/pairing.ts
import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomBytes } from 'node:crypto';

interface PendingPairing {
  code: string;
  expiresAt: number;
}

interface PairedUser {
  telegramUserId: number;
  pairedAt: number;
}

export class PairingManager {
  private dataDir: string;
  private ttl: number;
  private attempts = new Map<number, { count: number; resetAt: number }>();
  private currentCode: string | null = null;

  constructor(dataDir: string, ttlSeconds: number) {
    this.dataDir = dataDir;
    this.ttl = ttlSeconds * 1000;
  }

  generateCode(): string {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no I/1/O/0 for clarity
    const bytes = randomBytes(6);
    this.currentCode = Array.from(bytes)
      .map((b) => chars[b % chars.length])
      .join('');

    const pending: PendingPairing = {
      code: this.currentCode,
      expiresAt: Date.now() + this.ttl,
    };

    this.ensureDataDir();
    fs.writeFileSync(
      path.join(this.dataDir, 'pending-pairing.json'),
      JSON.stringify(pending),
      'utf-8',
    );

    return this.currentCode;
  }

  validateCode(code: string, telegramUserId: number): boolean {
    this.checkRateLimit(telegramUserId);

    const pendingPath = path.join(this.dataDir, 'pending-pairing.json');
    if (!fs.existsSync(pendingPath)) return false;

    const raw = fs.readFileSync(pendingPath, 'utf-8');
    const pending: PendingPairing = JSON.parse(raw);

    if (Date.now() > pending.expiresAt) return false;
    if (code.toUpperCase() !== pending.code) return false;

    // Success - save pairing
    const paired: PairedUser = {
      telegramUserId,
      pairedAt: Date.now(),
    };

    fs.writeFileSync(
      path.join(this.dataDir, 'paired.json'),
      JSON.stringify(paired),
      'utf-8',
    );

    // Clean up pending
    try { fs.unlinkSync(pendingPath); } catch {}

    return true;
  }

  isPaired(telegramUserId: number): boolean {
    const pairedPath = path.join(this.dataDir, 'paired.json');
    if (!fs.existsSync(pairedPath)) return false;

    try {
      const raw = fs.readFileSync(pairedPath, 'utf-8');
      const paired: PairedUser = JSON.parse(raw);
      return paired.telegramUserId === telegramUserId;
    } catch {
      return false;
    }
  }

  unpair(): void {
    try {
      fs.unlinkSync(path.join(this.dataDir, 'paired.json'));
    } catch {}
  }

  private checkRateLimit(userId: number): void {
    const now = Date.now();
    const entry = this.attempts.get(userId);

    if (!entry || now > entry.resetAt) {
      this.attempts.set(userId, { count: 1, resetAt: now + 60000 });
      return;
    }

    entry.count++;
    if (entry.count > 5) {
      throw new Error('Rate limit exceeded. Try again in 1 minute.');
    }
  }

  private ensureDataDir(): void {
    if (!fs.existsSync(this.dataDir)) {
      fs.mkdirSync(this.dataDir, { recursive: true });
    }
  }
}
