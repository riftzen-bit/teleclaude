// src/gateway/settings.ts
import * as fs from 'node:fs';
import * as path from 'node:path';

const VALID_EFFORTS = new Set(['low', 'medium', 'high', 'max']);
const MODEL_PATTERN = /^[a-z0-9][\w.:-]{0,63}$/i;

interface AppSettings {
  model: string;
  effort: string | null;
}

export class SettingsManager {
  private model: string;
  private effort: string | null;
  private filePath: string;
  private dataDir: string;

  constructor(dataDir: string, defaultModel: string) {
    this.dataDir = dataDir;
    this.filePath = path.join(dataDir, 'settings.json');
    this.model = defaultModel;
    this.effort = null;
    this.load();
  }

  getModel(): string {
    return this.model;
  }

  getEffort(): string | null {
    return this.effort;
  }

  getEffortArgs(): string[] {
    return this.effort ? ['--effort', this.effort] : [];
  }

  setModel(model: string): void {
    const trimmed = typeof model === 'string' ? model.trim() : '';
    if (!trimmed) throw new Error('Model name cannot be empty');
    if (!MODEL_PATTERN.test(trimmed)) throw new Error('Invalid model name format');
    this.model = trimmed;
    this.save();
  }

  setEffort(effort: string): void {
    if (!VALID_EFFORTS.has(effort)) {
      throw new Error(`Invalid effort level: ${effort}. Must be one of: ${[...VALID_EFFORTS].join(', ')}`);
    }
    this.effort = effort;
    this.save();
  }

  private load(): void {
    try {
      const raw = fs.readFileSync(this.filePath, 'utf-8');
      const parsed: AppSettings = JSON.parse(raw);
      if (parsed.model && typeof parsed.model === 'string') {
        this.model = parsed.model;
      }
      if (parsed.effort && VALID_EFFORTS.has(parsed.effort)) {
        this.effort = parsed.effort;
      }
    } catch (err) {
      if (err instanceof SyntaxError || (err as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw err;
    }
  }

  private save(): void {
    fs.mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    const data: AppSettings = { model: this.model, effort: this.effort };
    const tmpPath = this.filePath + '.tmp';
    fs.writeFileSync(tmpPath, JSON.stringify(data), { mode: 0o600 });
    try {
      fs.renameSync(tmpPath, this.filePath);
    } catch (err) {
      try { fs.unlinkSync(tmpPath); } catch { /* best-effort cleanup */ }
      throw err;
    }
  }
}
