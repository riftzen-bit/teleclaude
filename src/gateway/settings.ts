// src/gateway/settings.ts
import * as fs from 'node:fs';
import * as path from 'node:path';

const VALID_EFFORTS = new Set(['low', 'medium', 'high', 'max']);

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
    if (!model || typeof model !== 'string') {
      throw new Error('Model name must be a non-empty string');
    }
    this.model = model.trim();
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
      if (!fs.existsSync(this.filePath)) return;
      const raw = fs.readFileSync(this.filePath, 'utf-8');
      const parsed: AppSettings = JSON.parse(raw);
      if (parsed.model && typeof parsed.model === 'string') {
        this.model = parsed.model;
      }
      if (parsed.effort && VALID_EFFORTS.has(parsed.effort)) {
        this.effort = parsed.effort;
      }
    } catch {
      // Corrupt file — use defaults
    }
  }

  private save(): void {
    if (!fs.existsSync(this.dataDir)) {
      fs.mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    }
    const data: AppSettings = { model: this.model, effort: this.effort };
    fs.writeFileSync(this.filePath, JSON.stringify(data), { encoding: 'utf-8', mode: 0o600 });
  }
}
