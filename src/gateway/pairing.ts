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
  private validating = false;
  private pairedUserId: number | null = null;

  constructor(dataDir: string, ttlSeconds: number) {
    this.dataDir = dataDir;
    this.ttl = ttlSeconds * 1000;
    this.loadPairedUser();
  }

  private loadPairedUser(): void {
    try {
      const content = fs.readFileSync(path.join(this.dataDir, 'paired.json'), 'utf-8');
      const data: PairedUser = JSON.parse(content);
      this.pairedUserId = data.telegramUserId;
    } catch {
      this.pairedUserId = null;
    }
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
    if (this.validating) return false;
    this.validating = true;
    try {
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

      this.pairedUserId = telegramUserId;
      return true;
    } finally {
      this.validating = false;
    }
  }

  isPaired(telegramUserId: number): boolean {
    return this.pairedUserId === telegramUserId;
  }

  unpair(): void {
    try {
      fs.unlinkSync(path.join(this.dataDir, 'paired.json'));
    } catch {}
    this.pairedUserId = null;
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
