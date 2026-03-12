// src/channels/telegram/keyboard.ts

// Inline type until grammy/types InlineKeyboardMarkup is available
interface InlineKeyboardMarkup {
  inline_keyboard: Array<Array<{ text: string; callback_data: string }>>;
}

export function buildPermissionKeyboard(sessionId: string, toolId: string): InlineKeyboardMarkup {
  return {
    inline_keyboard: [
      [
        { text: '✅ Allow', callback_data: `perm:${sessionId}:${toolId}:allow` },
        { text: '❌ Deny', callback_data: `perm:${sessionId}:${toolId}:deny` },
      ],
    ],
  };
}

export interface CallbackData {
  sessionId: string;
  toolId: string;
  action: 'allow' | 'deny';
}

export function parseCallbackData(data: string): CallbackData | null {
  const parts = data.split(':');
  if (parts.length !== 4 || parts[0] !== 'perm') return null;
  const action = parts[3];
  if (action !== 'allow' && action !== 'deny') return null;
  return { sessionId: parts[1], toolId: parts[2], action };
}
