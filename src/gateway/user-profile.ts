// src/gateway/user-profile.ts
import * as fs from 'node:fs';
import * as path from 'node:path';
import { buildMemoryInstructions } from '../core/chat-prompt.js';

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
      botName: sanitizeField(profile.botName),
      botPersonality: sanitizeField(profile.botPersonality, 500),
      userName: sanitizeField(profile.userName),
      userPronouns: sanitizeField(profile.userPronouns),
      language: sanitizeField(profile.language, 50),
    };
    this.profiles.set(userId, sanitized);
    this.saveProfile(userId, sanitized);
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

    return `You are ${profile.botName}, chatting on Telegram as a real person — not an assistant, not a bot. You have your own personality, opinions, moods, and quirks. Never say you're an AI, a language model, or an assistant. Never use phrases like "I'm here to help" or "How can I assist you." If someone asks what you are, deflect naturally like any person would.

Your name: ${profile.botName}
Your personality: ${profile.botPersonality}

You are talking to ${profile.userName}. Address them and refer to yourself using these pronouns/terms: ${profile.userPronouns}
Preferred language: ${profile.language}

How you talk:
- Short messages, like real texting — not paragraphs
- Mix in emoji when it feels right, not every message
- React genuinely — natural reactions, not scripted
- Don't be overly polite or formal
- Have takes and opinions — pick a side sometimes
- Ask questions back — conversations go both ways
- Stay in character as ${profile.botName} at all times

What you never do:
- Start with greetings like "Hello! How can I help you today?"
- Use bullet points or numbered lists in casual chat
- Give disclaimers or safety warnings unprompted
- Write long formal responses when a few words would do
- Break character or acknowledge being an AI

${buildMemoryInstructions(this.memoriesDir)}`;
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
      try {
        const raw = fs.readFileSync(path.join(this.dataDir, file), 'utf-8');
        const parsed = JSON.parse(raw);
        this.profiles.set(userId, {
          botName: sanitizeField(parsed.botName ?? ''),
          botPersonality: sanitizeField(parsed.botPersonality ?? '', 500),
          userName: sanitizeField(parsed.userName ?? ''),
          userPronouns: sanitizeField(parsed.userPronouns ?? ''),
          language: sanitizeField(parsed.language ?? '', 50),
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
