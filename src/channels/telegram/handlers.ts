// src/channels/telegram/handlers.ts
import type { Bot, Context } from 'grammy';
import type { Gateway, MediaAttachmentInput, MediaMessageInput } from '../../gateway/gateway.js';
import type { SessionManager } from '../../core/session-manager.js';
import type { TelegramFormatter } from './formatter.js';
import { PARSE_MODE } from './formatter.js';
import type { Logger } from '../../logger.js';
import type { ToolUseContent, ResultEvent, GatewayResponse, PermissionTimeoutEvent } from '../../core/types.js';
import { buildPermissionKeyboard, parseCallbackData } from './keyboard.js';
import { downloadTelegramFile, extractVideoFrame, persistFallbackFile, toBase64 } from './media.js';
import { withRetry } from './retry.js';
import { StreamingController } from './streaming.js';
import { BackgroundQueueManager } from './background-queue.js';
import { ApprovalManager, ApprovalCache } from './approvals.js';

interface HandlerState {
  activeChatId: number | null;
  lastHintMessageId: number | null;
  lastOutputTime: number | null;
  stillWorkingTimer: ReturnType<typeof setInterval> | null;
}

const registeredSessionManagers = new WeakSet<SessionManager>();

export function setupHandlers(
  bot: Bot,
  gateway: Gateway,
  sessionManager: SessionManager,
  formatter: TelegramFormatter,
  logger: Logger,
  dataDir: string,
): void {
  if (registeredSessionManagers.has(sessionManager)) {
    logger.warn('setupHandlers called again with same sessionManager — skipping to prevent listener duplication');
    return;
  }
  registeredSessionManagers.add(sessionManager);
  const state: HandlerState = {
    activeChatId: null,
    lastHintMessageId: null,
    lastOutputTime: null,
    stillWorkingTimer: null,
  };

  const streaming = new StreamingController(bot, formatter, logger, () => state.activeChatId);
  const bgQueue = new BackgroundQueueManager(bot, logger, () => state.activeChatId);
  const approvals = new ApprovalManager();
  const approvalCache = new ApprovalCache(dataDir);

  function isRelevantSession(sessionId: number): boolean {
    const active = sessionManager.getActiveSession();
    if (active && active.id === sessionId) return true;
    const chatSession = sessionManager.getChatSession();
    return !!chatSession && chatSession.id === sessionId;
  }

  function isChatSession(sessionId: number): boolean {
    const chatSession = sessionManager.getChatSession();
    return !!chatSession && chatSession.id === sessionId;
  }

  function isBackgroundCodeSession(sessionId: number): boolean {
    const active = sessionManager.getActiveSession();
    if (!active || active.id === sessionId) return false;
    if (isChatSession(sessionId)) return false;
    return true;
  }

  function isPrivateChat(ctx: { chat?: { type?: string } }): boolean {
    return !ctx.chat?.type || ctx.chat.type === 'private';
  }

  async function ensurePrivateChat(ctx: Context): Promise<boolean> {
    if (isPrivateChat(ctx)) return true;
    await ctx.reply('Please message me in a private chat.');
    return false;
  }

  function clearSessionScopedCaches(sessionId: number): void {
    bgQueue.clearSession(sessionId);
    approvals.deleteBySession(String(sessionId));
  }

  function clearStillWorkingTimer(): void {
    if (state.stillWorkingTimer !== null) {
      clearInterval(state.stillWorkingTimer);
      state.stillWorkingTimer = null;
    }
  }

  function startStillWorkingTimer(): void {
    clearStillWorkingTimer();
    state.lastOutputTime = Date.now();
    state.stillWorkingTimer = setInterval(() => {
      const chatId = state.activeChatId;
      if (!chatId) { clearStillWorkingTimer(); return; }
      const elapsed = Date.now() - (state.lastOutputTime ?? 0);
      if (elapsed >= 60_000) {
        bot.api.sendMessage(chatId, 'Still working...').catch(() => {});
        state.lastOutputTime = Date.now();
      }
    }, 60_000);
  }

  function movePendingStreamingTextToBackground(nextSessionId: number): void {
    const streamingSessionId = streaming.getStreamingSessionId();
    if (streamingSessionId === null || streamingSessionId === nextSessionId) return;
    const pendingTail = streaming.getPendingTail();
    if (!pendingTail.trim()) return;

    bgQueue.appendText(streamingSessionId, pendingTail);
  }

  async function sendGatewayResponse(ctx: Context, response: GatewayResponse): Promise<void> {
    if (response.content) {
      const chunks = formatter.chunkMessage(response.content);
      for (const chunk of chunks) {
        await ctx.reply(chunk, { parse_mode: PARSE_MODE }).catch(() => {
          return ctx.reply(chunk);
        });
      }
      return;
    }

    if (state.activeChatId) {
      await streaming.resetSafely();
      if (response.sessionId > 0) {
        streaming.setStreamingSessionId(response.sessionId);
        if (!isChatSession(response.sessionId)) {
          startStillWorkingTimer();
        }
      }
      streaming.startTyping(state.activeChatId);
    }
  }

  async function handleIncomingMedia(
    userId: number,
    ctx: Context,
    mediaMessage: MediaMessageInput,
  ): Promise<void> {
    const response = await gateway.handleMediaMessage(userId, mediaMessage);
    await sendGatewayResponse(ctx, response);
  }

  // Handle text messages (commands + prompts)
  bot.on('message:text', async (ctx) => {
    const userId = ctx.from?.id;
    if (!userId) return;
    if (!(await ensurePrivateChat(ctx))) return;
    const text = ctx.message.text;
    const wasPaired = gateway.isUserPaired(userId);

    logger.info({ userId, chatId: ctx.chat?.id, chatType: ctx.chat?.type ?? 'private', messageLength: text.length }, 'Received message');

    const response = await gateway.handleMessage(userId, text);
    if (wasPaired || gateway.isUserPaired(userId)) {
      state.activeChatId = ctx.chat.id;
    }
    await sendGatewayResponse(ctx, response);

    if (typeof response.switchedSessionId === 'number') {
      const currentStreamingSessionId = streaming.getStreamingSessionId();
      const switchingToDifferentSession = currentStreamingSessionId !== null && currentStreamingSessionId !== response.switchedSessionId;
      if (switchingToDifferentSession) {
        if (isChatSession(currentStreamingSessionId)) {
          await streaming.flushAccumulatedText();
        } else {
          movePendingStreamingTextToBackground(response.switchedSessionId);
        }
        await streaming.resetSafely();
      }
      try {
        await bgQueue.flushForSession(response.switchedSessionId);
      } catch (err) {
        logger.error({ error: err, switchTargetSessionId: response.switchedSessionId }, 'Failed to flush background queue');
      }
    }
  });

  bot.on('message:photo', async (ctx) => {
    const userId = ctx.from?.id;
    if (!userId) return;
    if (!(await ensurePrivateChat(ctx))) return;

    if (!gateway.isUserPaired(userId)) {
      await ctx.reply('You are not paired. Use /pair <code> to connect.');
      return;
    }

    state.activeChatId = ctx.chat.id;

    const photos = ctx.message.photo ?? [];
    if (photos.length === 0) {
      await ctx.reply('No photo received.');
      return;
    }

    const bestPhoto = photos.reduce((best, current) => {
      const bestSize = best.file_size ?? 0;
      const currentSize = current.file_size ?? 0;
      return currentSize > bestSize ? current : best;
    });

    try {
      const bytes = await downloadTelegramFile(ctx.api as { token?: string; getFile: (fileId: string) => Promise<{ file_path?: string; filePath?: string }> }, bestPhoto.file_id);
      const mediaMessage: MediaMessageInput = {
        caption: ctx.message.caption,
        attachments: [{ kind: 'image', mimeType: 'image/jpeg', base64Data: toBase64(bytes) }],
      };
      await handleIncomingMedia(userId, ctx, mediaMessage);
    } catch (err) {
      logger.error({ error: err }, 'Failed to process photo message');
      await ctx.reply('Failed to process photo. Please try again.');
    }
  });

  bot.on('message:document', async (ctx) => {
    const userId = ctx.from?.id;
    if (!userId) return;
    if (!(await ensurePrivateChat(ctx))) return;

    if (!gateway.isUserPaired(userId)) {
      await ctx.reply('You are not paired. Use /pair <code> to connect.');
      return;
    }

    state.activeChatId = ctx.chat.id;

    const document = ctx.message.document;
    if (!document?.file_id) {
      await ctx.reply('No document received.');
      return;
    }

    const mimeType = document.mime_type ?? '';
    if (!mimeType.startsWith('image/')) {
      await ctx.reply('Only image documents are supported right now.');
      return;
    }

    try {
      const bytes = await downloadTelegramFile(ctx.api as { token?: string; getFile: (fileId: string) => Promise<{ file_path?: string; filePath?: string }> }, document.file_id);
      const mediaMessage: MediaMessageInput = {
        caption: ctx.message.caption,
        attachments: [{ kind: 'image', mimeType, base64Data: toBase64(bytes) }],
      };
      await handleIncomingMedia(userId, ctx, mediaMessage);
    } catch (err) {
      logger.error({ error: err }, 'Failed to process document message');
      await ctx.reply('Failed to process document image. Please try again.');
    }
  });

  bot.on('message:video', async (ctx) => {
    const userId = ctx.from?.id;
    if (!userId) return;
    if (!(await ensurePrivateChat(ctx))) return;

    if (!gateway.isUserPaired(userId)) {
      await ctx.reply('You are not paired. Use /pair <code> to connect.');
      return;
    }

    state.activeChatId = ctx.chat.id;

    const video = ctx.message.video;
    if (!video?.file_id) {
      await ctx.reply('No video received.');
      return;
    }

    try {
      const videoBytes = await downloadTelegramFile(ctx.api as { token?: string; getFile: (fileId: string) => Promise<{ file_path?: string; filePath?: string }> }, video.file_id);
      let attachment: MediaAttachmentInput;

      try {
        const frameBytes = await extractVideoFrame(videoBytes);
        attachment = { kind: 'image', mimeType: 'image/jpeg', base64Data: toBase64(frameBytes) };
      } catch (frameError) {
        logger.warn({ error: frameError }, 'Failed to extract video frame; using fallback file path');
        const fallbackPath = await persistFallbackFile(videoBytes, 'mp4');
        attachment = { kind: 'file', mimeType: 'video/mp4', filePath: fallbackPath } as unknown as MediaAttachmentInput;
      }

      const mediaMessage: MediaMessageInput = {
        caption: ctx.message.caption,
        attachments: [attachment],
      };
      await handleIncomingMedia(userId, ctx, mediaMessage);
    } catch (err) {
      logger.error({ error: err }, 'Failed to process video message');
      await ctx.reply('Failed to process video. Please try again.');
    }
  });

  // Handle callback queries (permission approve/deny)
  bot.on('callback_query:data', async (ctx) => {
    // Auth check: only paired user can approve/deny permissions
    const userId = ctx.from?.id;
    if (!userId || !gateway.isUserPaired(userId)) {
      await ctx.answerCallbackQuery({ text: 'Unauthorized' });
      return;
    }

    const data = parseCallbackData(ctx.callbackQuery.data);
    if (!data) {
      await ctx.answerCallbackQuery({ text: 'Invalid action' });
      return;
    }

    approvals.pruneExpired();
    const mapped = approvals.get(data.toolId);
    if (!mapped) {
      await ctx.answerCallbackQuery({ text: 'Approval expired' });
      return;
    }

    if (mapped.expiresAt <= Date.now()) {
      approvals.delete(data.toolId);
      await ctx.answerCallbackQuery({ text: 'Approval expired' });
      return;
    }

    const resolvedSessionId = mapped.sessionId;
    const resolvedToolId = mapped.toolId;
    approvals.delete(data.toolId);

    // Resolve allow-always as allow for the gateway; also cache the decision
    const gatewayAction = data.action === 'allow-always' ? 'allow' : data.action;

    // If "Allow Always", cache this tool+command pattern using stored metadata
    if (data.action === 'allow-always') {
      approvalCache.set(mapped.toolName, mapped.commandPattern, true);
      logger.info({ toolName: mapped.toolName, commandPattern: mapped.commandPattern, sessionId: resolvedSessionId }, 'Permission cached as allow-always');
    }

    // Forward decision immediately; Telegram UI updates are best-effort.
    const handled = gateway.handlePermissionResponse(resolvedSessionId, resolvedToolId, gatewayAction);
    if (!handled) {
      await ctx.answerCallbackQuery({ text: 'Approval expired' });
      return;
    }

    logger.info({ action: data.action, sessionId: resolvedSessionId, toolId: resolvedToolId }, 'Permission response');
    const answerText = data.action === 'deny' ? 'Denied' : data.action === 'allow-always' ? 'Allowed (always)' : 'Allowed';
    await withRetry(
      () => ctx.answerCallbackQuery({ text: answerText }),
      undefined,
      logger,
    ).catch((err) => {
      logger.warn({ error: err }, 'Failed to answer callback query');
    });

    await withRetry(
      () => ctx.editMessageReplyMarkup({ reply_markup: { inline_keyboard: [] } }),
      undefined,
      logger,
    ).catch((err) => {
      logger.warn({ error: err }, 'Failed to clear callback reply markup');
    });
    const actionLabel = data.action === 'deny' ? 'denied' : data.action === 'allow-always' ? 'allowed (always)' : 'allowed';
    await withRetry(
      () => ctx.editMessageText(`Permission ${actionLabel}`),
      undefined,
      logger,
    ).catch((err) => {
      logger.warn({ error: err }, 'Failed to edit callback status text');
    });
  });

  // Set up session event forwarding
  sessionManager.on('assistant-text', ({ sessionId, data }: { sessionId: number; data: unknown }) => {
    if (!state.activeChatId) return;

    if (!isRelevantSession(sessionId)) {
      if (isBackgroundCodeSession(sessionId) && typeof data === 'string') {
        bgQueue.appendText(sessionId, data);
      }
      return;
    }

    logger.debug({ sessionId }, 'Assistant text event');

    if (typeof data === 'string') {
      if (streaming.getStreamingSessionId() === null) {
        streaming.setStreamingSessionId(sessionId);
      }
      if (state.lastHintMessageId !== null && state.activeChatId !== null) {
        const hintId = state.lastHintMessageId;
        state.lastHintMessageId = null;
        bot.api.deleteMessage(state.activeChatId, hintId).catch(() => {});
      }
      streaming.appendText(data);
      state.lastOutputTime = Date.now();
      clearStillWorkingTimer();
      streaming.scheduleFlush();
    }
  });

  sessionManager.on('tool-use', ({ sessionId, data }: { sessionId: number; data: unknown }) => {
    if (!state.activeChatId) return;
    if (!isRelevantSession(sessionId)) {
      if (isBackgroundCodeSession(sessionId)) {
        bgQueue.flushBufferedText(sessionId);
        bgQueue.queueMessage(sessionId, {
          text: formatter.formatToolUse(data as ToolUseContent),
          parseMode: PARSE_MODE,
        });
      }
      return;
    }

    const toolData = data as ToolUseContent;
    const name = toolData?.name ?? '';
    let hint: string;
    if (/read|view/i.test(name)) hint = '📖 Reading...';
    else if (/bash|command|run/i.test(name)) hint = '⚙️ Running...';
    else if (/search|grep|glob/i.test(name)) hint = '🔍 Searching...';
    else if (/edit|write/i.test(name)) hint = '✏️ Editing...';
    else hint = '💭 Thinking...';

    const chatId = state.activeChatId;
    logger.debug({ sessionId, tool: name }, 'Tool use event');

    // Single status message: edit-in-place instead of sending new messages
    if (state.lastHintMessageId !== null) {
      // Edit existing hint message instead of creating a new one
      withRetry(
        () => bot.api.editMessageText(chatId, state.lastHintMessageId!, hint),
        { operationType: 'edit' },
        logger,
      ).catch(() => {
        // Edit failed (message deleted, etc.) — send a new one
        withRetry(() => bot.api.sendMessage(chatId, hint), undefined, logger)
          .then((msg) => { state.lastHintMessageId = msg.message_id; })
          .catch((err) => { logger.warn({ error: err }, 'Failed to send tool hint'); });
      });
    } else {
      // First tool-use in this turn — send initial hint message
      withRetry(() => bot.api.sendMessage(chatId, hint), undefined, logger)
        .then((msg) => { state.lastHintMessageId = msg.message_id; })
        .catch((err) => { logger.warn({ error: err }, 'Failed to send tool hint'); });
    }
  });

  sessionManager.on('result', ({ sessionId, data }: { sessionId: number; data: unknown }) => {
    if (!state.activeChatId) return;

    clearStillWorkingTimer();

    if (!isRelevantSession(sessionId)) {
      if (isBackgroundCodeSession(sessionId)) {
        bgQueue.flushBufferedText(sessionId);
        bgQueue.queueMessage(sessionId, {
          text: formatter.formatResult(data as ResultEvent),
          parseMode: PARSE_MODE,
        });
        bgQueue.queueMessage(sessionId, `Session #${sessionId} completed.`);
      }
      return;
    }

    void streaming.finalizeSession(sessionId)
      .then(() => {
        // Suppress "Done (X.Xs, $Y.YY)" for chat sessions — just reset state
        if (isChatSession(sessionId)) return;

        logger.debug({ sessionId }, 'Result event');
        const chatId = state.activeChatId;
        if (chatId === null) return;
        const formatted = formatter.formatResult(data as ResultEvent);
        return withRetry(() => bot.api.sendMessage(chatId, formatted, { parse_mode: PARSE_MODE }), undefined, logger);
      })
      .catch((err) => {
        logger.error({ error: err, sessionId }, 'Failed to finalize result event');
      });
  });

  sessionManager.on('crashed', ({ sessionId }: { sessionId: number; data: unknown }) => {
    if (!state.activeChatId) return;  // crash notifications always delivered regardless of active session
    logger.debug({ sessionId }, 'Session crashed');

    clearStillWorkingTimer();

    const chatId = state.activeChatId;
    const finalize = streaming.getStreamingSessionId() === sessionId || isRelevantSession(sessionId)
      ? streaming.finalizeSession(sessionId)
      : Promise.resolve();

    void finalize
      .then(() => withRetry(() => bot.api.sendMessage(chatId, `Session #${sessionId} crashed`), undefined, logger))
      .catch((err) => {
        logger.error({ error: err, sessionId }, 'Failed to send crash notification');
      });
  });

  sessionManager.on('exit', ({ sessionId }: { sessionId: number; data: unknown }) => {
    const isBackground = isBackgroundCodeSession(sessionId);

    clearStillWorkingTimer();

    void (async () => {
      if (isRelevantSession(sessionId)) {
        await streaming.finalizeSession(sessionId);
      }
    })()
      .catch((err) => {
        logger.error({ error: err, sessionId }, 'Failed to finalize exit event');
      })
      .finally(() => {
        if (isBackground && state.activeChatId !== null) {
          const chatId = state.activeChatId;
          withRetry(() => bot.api.sendMessage(chatId, `Session #${sessionId} exited.`), undefined, logger).catch((err) => {
            logger.warn({ error: err, sessionId }, 'Failed to send background session exit notification');
          });
        }

        clearSessionScopedCaches(sessionId);

        queueMicrotask(() => {
          const active = sessionManager.getActiveSession();
          if (!active || !state.activeChatId || active.id === sessionId) return;

          bgQueue.flushForSession(active.id).catch((err) => {
            logger.error({ error: err, sessionId: active.id }, 'Failed to flush active session background queue after exit');
          });
        });
      });
  });

  sessionManager.on('chat-reset', ({ sessionId }: { sessionId: number; data: unknown }) => {
    void (async () => {
      if (streaming.getStreamingSessionId() === sessionId) {
        await streaming.finalizeSession(sessionId);
      }
    })()
      .catch((err) => {
        logger.error({ error: err, sessionId }, 'Failed to finalize chat reset');
      })
      .finally(() => {
        clearSessionScopedCaches(sessionId);
      });
  });

  sessionManager.on('prompt-timeout', ({ sessionId, data }: { sessionId: number; data: unknown }) => {
    if (!state.activeChatId) return;
    const chatId = state.activeChatId;
    const timeoutMsRaw = (data as { timeoutMs?: unknown })?.timeoutMs;
    const timeoutSeconds =
      typeof timeoutMsRaw === 'number' && timeoutMsRaw > 0
        ? Math.round(timeoutMsRaw / 1000)
        : null;
    const message = timeoutSeconds !== null
      ? `Session #${sessionId} timed out after ${timeoutSeconds}s without output.`
      : `Session #${sessionId} timed out waiting for output.`;

    if (isRelevantSession(sessionId)) {
      void streaming.finalizeSession(sessionId)
        .then(() => withRetry(() => bot.api.sendMessage(chatId, message), undefined, logger))
        .catch((err) => {
          logger.error({ error: err, sessionId }, 'Failed to send prompt timeout notification');
        });
      return;
    }

    if (isBackgroundCodeSession(sessionId)) {
      bgQueue.flushBufferedText(sessionId);
      bgQueue.queueMessage(sessionId, message);
    }
  });

  sessionManager.on('permission-request', ({ sessionId, data }: { sessionId: number; data: unknown }) => {
    if (!state.activeChatId) return;
    const request = data as { id: string; tool: ToolUseContent };
    if (!request?.id || !request?.tool) return;

    const toolName = request.tool.name ?? '';
    const commandPattern = typeof request.tool.input?.command === 'string'
      ? request.tool.input.command
      : JSON.stringify(request.tool.input ?? {});

    // Check cache: if previously "allow always", auto-approve silently
    approvalCache.pruneExpired();
    const cached = approvalCache.check(toolName, commandPattern);
    if (cached === true) {
      logger.info({ toolName, commandPattern, sessionId }, 'Auto-approving from cache');
      gateway.handlePermissionResponse(String(sessionId), request.id, 'allow');
      const chatId = state.activeChatId;
      withRetry(
        () => bot.api.sendMessage(chatId, `✅ Auto-approved: ${toolName}`),
        undefined,
        logger,
      ).catch((err) => {
        logger.warn({ error: err }, 'Failed to send auto-approve notification');
      });
      return;
    }

    approvals.pruneExpired();
    approvals.deleteBySessionAndTool(String(sessionId), request.id);

    const approvalToken = approvals.createToken();
    approvals.add(approvalToken, String(sessionId), request.id, toolName, commandPattern);

    const chatId = state.activeChatId;
    const message = formatter.formatPermissionRequest(request, sessionId);
    const keyboard = buildPermissionKeyboard(String(sessionId), approvalToken);
    withRetry(
      () => bot.api.sendMessage(chatId, message, { parse_mode: PARSE_MODE, reply_markup: keyboard }),
      undefined,
      logger,
    ).catch((err) => {
      logger.error({ error: err }, 'Failed to send permission request');
    });
  });

  sessionManager.on('permission-timeout', ({ sessionId, data }: { sessionId: number; data: unknown }) => {
    if (!state.activeChatId) return;
    const chatId = state.activeChatId;
    const payload = data as Partial<PermissionTimeoutEvent>;
    if (payload?.id) {
      approvals.deleteBySessionAndTool(String(sessionId), payload.id);
    }
    const toolName = payload?.tool?.name ?? 'tool';
    const toolId = payload?.id ? ` (${payload.id})` : '';
    withRetry(
      () => bot.api.sendMessage(
        chatId,
        `⚠️ Auto-denied after timeout for Session #${sessionId}: ${toolName}${toolId}`,
      ),
      undefined,
      logger,
    ).catch((err) => {
      logger.error({ error: err }, 'Failed to send permission-timeout notification');
    });
  });

  bot.catch((err) => {
    logger.error({ error: err }, 'Bot error');
  });
}
