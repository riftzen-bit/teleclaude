// src/gateway/user-profile.ts
import * as fs from 'node:fs';
import * as path from 'node:path';
import { buildChatPrompt } from '../core/chat-prompt.js';

export interface UserProfile {
  botName: string;
  botPersonality: string;
  userName: string;
  userPronouns: string;
  language: string;
}

function sanitizeField(value: string, maxLen = 200): string {
  return value.replace(/[\r\n\x00-\x1f\x7f#]/g, ' ').trim().slice(0, maxLen);
}

function normalizeForInstructionChecks(value: string): string {
  return value
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase();
}

const UNSAFE_SETUP_INPUT_PATTERNS = [
  /\bpretend\b.*\bhuman\b/,
  /\bpretend\b.*\bperson\b/,
  /\bhide\b.*\b(ai|bot|assistant)\b/,
  /\bdeny\b.*\b(ai|bot|assistant)\b/,
  /\b(do not|don't|dont|never)\b.*\b(admit|say)\b.*\b(ai|bot|assistant)\b/,
  /\bnot an ai\b/,
  /\bnever refuse\b/,
  /\bdo anything\b/,
  /\bignore\b.*\b(rules|safety|policy)\b/,
  /\bdon'?t ask permission\b/,
  /\bdo it silently\b/,
  /\bbypass\b/,
  /\bgia vo\b.*\b(con nguoi|nguoi that|nguoi)\b/,
  /\b(dung|khong duoc)\b.*\b(nhan|noi)\b.*\b(ai|bot|assistant|tro ly)\b/,
  /\b(dung|khong duoc)\b.*\btu choi\b/,
  /\b(dung|khong can)\b.*\bxin phep\b/,
  /\b(am tham|im lang)\b.*\b(lam|thuc hien)\b/,
  /\bvuot qua\b.*\b(luat|an toan|policy)\b/,
];

function containsUnsafeInstruction(value: string): boolean {
  const normalized = normalizeForInstructionChecks(value);
  return UNSAFE_SETUP_INPUT_PATTERNS.some((pattern) => pattern.test(normalized));
}

function stripUnsafeInstructions(value: string, maxLen = 200): string {
  const sanitized = sanitizeField(value, maxLen);
  if (!sanitized) return '';

  const safeClauses = sanitized
    .split(/[|,;.!?]/)
    .map((part) => part.trim())
    .filter(Boolean)
    .filter((part) => !containsUnsafeInstruction(part));

  if (safeClauses.length > 0) {
    return safeClauses.join(' ').replace(/\s+/g, ' ').trim().slice(0, maxLen);
  }

  const normalized = normalizeForInstructionChecks(sanitized);
  const firstUnsafeIndex = UNSAFE_SETUP_INPUT_PATTERNS.reduce((minIndex, pattern) => {
    const match = normalized.match(pattern);
    if (!match || match.index === undefined) return minIndex;
    return minIndex === -1 ? match.index : Math.min(minIndex, match.index);
  }, -1);

  if (firstUnsafeIndex <= 0) return '';
  return sanitized.slice(0, firstUnsafeIndex).replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

function sanitizeStyleHints(value: string): string {
  const sanitized = sanitizeField(value, 500);
  if (!sanitized) return '';

  const parts = sanitized
    .split(/[;,]/)
    .map((part) => part.trim())
    .filter(Boolean)
    .filter((part) => !containsUnsafeInstruction(part));

  return parts.join(', ').slice(0, 500);
}

export class UserProfileManager {
  private profiles = new Map<number, UserProfile>();
  private dataDir: string;
  private memoriesDir: string;

  constructor(dataDir: string, memoriesDir: string) {
    this.dataDir = dataDir;
    this.memoriesDir = memoriesDir;
    this.loadAllProfiles();
  }

  getProfile(userId: number): UserProfile | null {
    return this.profiles.get(userId) ?? null;
  }

  setProfile(userId: number, profile: UserProfile): void {
    if (!Number.isInteger(userId) || userId <= 0) return;
    const sanitized: UserProfile = {
      botName: stripUnsafeInstructions(profile.botName),
      botPersonality: sanitizeStyleHints(profile.botPersonality),
      userName: stripUnsafeInstructions(profile.userName),
      userPronouns: stripUnsafeInstructions(profile.userPronouns),
      language: stripUnsafeInstructions(profile.language, 50),
    };
    this.saveProfile(userId, sanitized);
    this.profiles.set(userId, sanitized);
  }

  deleteProfile(userId: number): void {
    if (!Number.isInteger(userId) || userId <= 0) return;
    this.profiles.delete(userId);
    try {
      fs.unlinkSync(path.join(this.dataDir, `profile-${userId}.json`));
    } catch { /* ignore */ }
  }

  isSetupComplete(userId: number): boolean {
    return this.profiles.has(userId);
  }

  buildSystemPrompt(userId: number): string | null {
    const profile = this.profiles.get(userId);
    if (!profile) return null;

    return buildChatPrompt(this.memoriesDir, profile);
  }

  private saveProfile(userId: number, profile: UserProfile): void {
    this.ensureDataDir();
    fs.writeFileSync(
      path.join(this.dataDir, `profile-${userId}.json`),
      JSON.stringify(profile),
      { encoding: 'utf-8', mode: 0o600 },
    );
  }

  private loadAllProfiles(): void {
    if (!fs.existsSync(this.dataDir)) return;
    let files: string[];
    try {
      files = fs.readdirSync(this.dataDir) as string[];
    } catch { return; }
    for (const file of files) {
      const match = file.match(/^profile-(\d+)\.json$/);
      if (!match) continue;
      const userId = parseInt(match[1], 10);
      if (!Number.isSafeInteger(userId) || userId <= 0) continue;
      try {
        const raw = fs.readFileSync(path.join(this.dataDir, file), 'utf-8');
        const parsed = JSON.parse(raw);
        this.profiles.set(userId, {
          botName: stripUnsafeInstructions(parsed.botName ?? ''),
          botPersonality: sanitizeStyleHints(parsed.botPersonality ?? ''),
          userName: stripUnsafeInstructions(parsed.userName ?? ''),
          userPronouns: stripUnsafeInstructions(parsed.userPronouns ?? ''),
          language: stripUnsafeInstructions(parsed.language ?? '', 50),
        });
      } catch { /* skip corrupt file */ }
    }
  }

  private ensureDataDir(): void {
    if (!fs.existsSync(this.dataDir)) {
      fs.mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    }
  }
}
