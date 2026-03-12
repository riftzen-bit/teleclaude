#!/usr/bin/env node
// bin/teleclaude.ts
import { PairingManager } from '../src/gateway/pairing.js';
import { loadConfig, loadDataDir } from '../src/config.js';

const args = process.argv.slice(2);
const command = args[0];

if (!command || command === 'help') {
  console.log(`
TeleClaude CLI

Commands:
  start    Start the TeleClaude bot
  pair     Generate a pairing code for Telegram
  unpair   Remove current pairing
  status   Show bot status
  help     Show this help

Usage:
  teleclaude start     # Start the bot
  teleclaude pair      # Generate pairing code
`);
  process.exit(0);
}

if (command === 'start') {
  // Import and run main
  import('../src/index.js');
} else if (command === 'pair') {
  const dataDir = loadDataDir();
  const pairing = new PairingManager(dataDir, 300);
  const code = pairing.generateCode();
  console.log(`\nPairing code: ${code}`);
  console.log(`Expires in 5 minutes.`);
  console.log(`\nSend /pair ${code} to your Telegram bot.\n`);
} else if (command === 'unpair') {
  const dataDir = loadDataDir();
  const pairing = new PairingManager(dataDir, 300);
  pairing.unpair();
  console.log('Unpaired successfully.');
} else {
  console.error(`Unknown command: ${command}. Run 'teleclaude help' for usage.`);
  process.exit(1);
}
