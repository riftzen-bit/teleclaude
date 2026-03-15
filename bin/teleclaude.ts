#!/usr/bin/env node
// bin/teleclaude.ts
import { PairingManager } from '../src/gateway/pairing.js';
import { loadSecuritySettings } from '../src/config.js';

const args = process.argv.slice(2);
const command = args[0];

if (!command || command === 'help') {
  console.log(`
TeleClaude CLI

Commands:
  start    Start the TeleClaude bot
  pair     Generate a pairing code for Telegram
  unpair   Remove current pairing
  help     Show this help

Usage:
  teleclaude start     # Start the bot
  teleclaude pair      # Generate pairing code
`);
  process.exit(0);
}

if (command === 'start') {
  // Direct import — src/index.ts self-invokes at module level, no default export
  await import('../src/index.js');
} else if (command === 'pair') {
  const { dataDir, pairingTTL } = loadSecuritySettings();
  const pairing = new PairingManager(dataDir, pairingTTL);
  const code = pairing.generateCode();
  const minutes = Math.floor(pairingTTL / 60);
  console.log(`\nPairing code: ${code}`);
  console.log(`Expires in ${minutes} minute${minutes !== 1 ? 's' : ''}.`);
  console.log(`\nSend /pair ${code} to your Telegram bot.\n`);
} else if (command === 'unpair') {
  const { dataDir, pairingTTL } = loadSecuritySettings();
  const pairing = new PairingManager(dataDir, pairingTTL);
  pairing.unpair();
  console.log('Unpaired successfully.');
} else {
  console.error(`Unknown command: ${command}. Run 'teleclaude help' for usage.`);
  process.exit(1);
}
