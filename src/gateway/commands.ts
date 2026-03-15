// src/gateway/commands.ts

const VALID_COMMANDS = new Set([
  'start', 'pair', 'unpair', 'setup', 'persona',
  'new', 'sessions', 'switch',
  'stop', 'kill', 'compact', 'clear',
  'model', 'thinking', 'status', 'help',
  'resume', 'doctor', 'cost', 'memory',
]);

export interface ParsedCommand {
  command: string;
  args: string[];
}

export function parseCommand(text: string): ParsedCommand | null {
  const trimmed = text.trim();
  if (!trimmed || !trimmed.startsWith('/')) return null;

  const rawInput = trimmed.slice(1);
  const firstWhitespace = rawInput.search(/\s/);
  const rawCommand = firstWhitespace === -1 ? rawInput : rawInput.slice(0, firstWhitespace);
  const rawArgs = firstWhitespace === -1 ? '' : rawInput.slice(firstWhitespace).trim();
  const command = rawCommand.split('@', 1)[0]?.toLowerCase() ?? '';

  if (!VALID_COMMANDS.has(command)) return null;

  const args = rawArgs.length === 0
    ? []
    : command === 'new' || command === 'setup' || command === 'persona'
      ? [rawArgs]
      : rawArgs.split(/\s+/).filter(Boolean);

  return {
    command,
    args,
  };
}
