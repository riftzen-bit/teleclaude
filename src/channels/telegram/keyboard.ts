// src/channels/telegram/keyboard.ts

// Inline type until grammy/types InlineKeyboardMarkup is available
interface InlineKeyboardMarkup {
  inline_keyboard: Array<Array<{ text: string; callback_data: string }>>;
}

// Use | as separator since toolId may contain colons (e.g. UUID format)
const SEP = '|';

export function buildPermissionKeyboard(sessionId: string, toolId: string): InlineKeyboardMarkup {
  return {
    inline_keyboard: [
      [
        { text: '✅ Allow Once', callback_data: `perm${SEP}${sessionId}${SEP}${toolId}${SEP}allow` },
        { text: '⭐ Allow Always', callback_data: `perm${SEP}${sessionId}${SEP}${toolId}${SEP}allow-always` },
        { text: '❌ Deny', callback_data: `perm${SEP}${sessionId}${SEP}${toolId}${SEP}deny` },
      ],
    ],
  };
}

export interface CallbackData {
  sessionId: string;
  toolId: string;
  action: 'allow' | 'allow-always' | 'deny';
}

export function parseCallbackData(data: string): CallbackData | null {
  // Split with limit: prefix|sessionId|toolId|action
  // toolId may contain the separator, so split from both ends
  const firstSep = data.indexOf(SEP);
  if (firstSep === -1) return null;
  const prefix = data.slice(0, firstSep);
  if (prefix !== 'perm') return null;

  const lastSep = data.lastIndexOf(SEP);
  if (lastSep === firstSep) return null;
  const action = data.slice(lastSep + 1);
  if (action !== 'allow' && action !== 'allow-always' && action !== 'deny') return null;

  const middle = data.slice(firstSep + 1, lastSep);
  const midSep = middle.indexOf(SEP);
  if (midSep === -1) return null;

  const sessionId = middle.slice(0, midSep);
  const toolId = middle.slice(midSep + 1);
  if (!sessionId || !toolId) return null;

  return { sessionId, toolId, action };
}
