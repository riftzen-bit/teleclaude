// src/gateway/pairing.ts
import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomBytes, timingSafeEqual } from 'node:crypto';

interface PendingPairing {
  code: string;
  expiresAt: number;
}

interface PairedUser {
  telegramUserId: number;
  pairedAt: number;
}

const SECURE_DIR_MODE = 0o700;
const SECURE_FILE_MODE = 0o600;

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
    this.hardenPath(this.dataDir, SECURE_DIR_MODE);
    const pairedPath = path.join(this.dataDir, 'paired.json');
    this.hardenPath(pairedPath, SECURE_FILE_MODE);
    try {
      const content = fs.readFileSync(pairedPath, 'utf-8');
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
    const pendingPath = path.join(this.dataDir, 'pending-pairing.json');
    fs.writeFileSync(
      pendingPath,
      JSON.stringify(pending),
      { encoding: 'utf-8', mode: SECURE_FILE_MODE },
    );
    this.hardenPath(pendingPath, SECURE_FILE_MODE);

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
      const a = Buffer.from(code.toUpperCase());
      const b = Buffer.from(pending.code);
      if (a.length !== b.length || !timingSafeEqual(a, b)) return false;

      // Success - save pairing
      const paired: PairedUser = {
        telegramUserId,
        pairedAt: Date.now(),
      };

      const pairedPath = path.join(this.dataDir, 'paired.json');
      fs.writeFileSync(
        pairedPath,
        JSON.stringify(paired),
        { encoding: 'utf-8', mode: SECURE_FILE_MODE },
      );
      this.hardenPath(pairedPath, SECURE_FILE_MODE);

      // Clean up pending
      this.clearPendingPairing();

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
    this.clearPendingPairing();
    try {
      fs.unlinkSync(path.join(this.dataDir, 'paired.json'));
    } catch {}
    this.pairedUserId = null;
  }

  private clearPendingPairing(): void {
    this.currentCode = null;
    try {
      fs.unlinkSync(path.join(this.dataDir, 'pending-pairing.json'));
    } catch {}
  }

  private checkRateLimit(userId: number): void {
    const now = Date.now();

    for (const [trackedUserId, trackedEntry] of this.attempts.entries()) {
      if (now > trackedEntry.resetAt) {
        this.attempts.delete(trackedUserId);
      }
    }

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
      fs.mkdirSync(this.dataDir, { recursive: true, mode: SECURE_DIR_MODE });
    }
    this.hardenPath(this.dataDir, SECURE_DIR_MODE);
  }

  private hardenPath(targetPath: string, mode: number): void {
    try {
      fs.chmodSync(targetPath, mode);
    } catch {
      // Ignore missing paths and unsupported chmod environments.
    }
  }
}
