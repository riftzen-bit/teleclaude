#!/usr/bin/env node
// bin/teleclaude.ts
import { PairingManager } from '../src/gateway/pairing.js';
import { loadConfig } from '../src/config.js';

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
  const config = loadConfig();
  const pairing = new PairingManager(config.security.dataDir, config.security.pairingTTL);
  const code = pairing.generateCode();
  const ttlMinutes = Math.floor(config.security.pairingTTL / 60);
  console.log(`\nPairing code: ${code}`);
  console.log(`Expires in ${ttlMinutes} minutes.`);
  console.log(`\nSend /pair ${code} to your Telegram bot.\n`);
} else if (command === 'unpair') {
  const config = loadConfig();
  const pairing = new PairingManager(config.security.dataDir, config.security.pairingTTL);
  pairing.unpair();
  console.log('Unpaired successfully.');
} else {
  console.error(`Unknown command: ${command}. Run 'teleclaude help' for usage.`);
  process.exit(1);
}
