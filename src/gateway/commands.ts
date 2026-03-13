// src/gateway/commands.ts

const VALID_COMMANDS = new Set([
  'start', 'pair', 'unpair', 'setup',
  'new', 'sessions', 'switch',
  'stop', 'kill', 'compact',
  'model', 'thinking', 'status', 'help',
]);

export interface ParsedCommand {
  command: string;
  args: string[];
}

export function parseCommand(text: string): ParsedCommand | null {
  const trimmed = text.trim();
  if (!trimmed || !trimmed.startsWith('/')) return null;

  const parts = trimmed.split(/\s+/).filter(Boolean);
  const command = parts[0].slice(1).toLowerCase(); // remove /

  if (!VALID_COMMANDS.has(command)) return null;

  return {
    command,
    args: parts.slice(1),
  };
}
