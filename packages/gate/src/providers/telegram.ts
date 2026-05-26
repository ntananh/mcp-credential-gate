import { Telegraf, Markup } from "telegraf";
import { telegramSchema } from "../schemas/telegram.js";
import type { TelegramConfig } from "../schemas/telegram.js";
import type { NotificationProvider, ApprovalRequest, ResponseCallback } from "../types/notification.js";

const COUNTDOWN_INTERVAL_MS = 10_000;
const PROGRESS_BAR_LENGTH = 20;

interface ActiveRequest {
  readonly messageId: number;
  readonly expiresAt: number;
  readonly baseText: string;
  readonly keyboard: ReturnType<typeof Markup.inlineKeyboard>;
  readonly interval: ReturnType<typeof setInterval>;
}

function buildProgressBar(remainingMs: number, totalMs: number): string {
  const fraction = Math.max(0, remainingMs / totalMs);
  const filled = Math.round(fraction * PROGRESS_BAR_LENGTH);
  const empty = PROGRESS_BAR_LENGTH - filled;
  return "▓".repeat(filled) + "░".repeat(empty);
}

function formatCountdown(remainingMs: number, totalMs: number): string {
  const remainingSec = Math.max(0, Math.ceil(remainingMs / 1000));
  const bar = buildProgressBar(remainingMs, totalMs);
  return `⏳ ${remainingSec}s remaining\n${bar}`;
}

function buildApprovalText(req: ApprovalRequest): string {
  const safeContext = req.context.replace(/\n/g, " ").slice(0, 200);
  const isExecute = req.tool === "remote_exec" || req.tool === "api_action" || req.tool === "browser_action";

  const lines: string[] = ["🔐 Credential Request", ""];

  if (req.itemName) {
    lines.push(`Item: ${req.itemName}`);
  }
  if (req.field) {
    lines.push(`Field: ${req.field}`);
  }
  lines.push(`Tool: ${req.tool}`);

  if (isExecute) {
    if (req.target) {
      lines.push(`Target: ${req.target}`);
    }
    if (req.execDetail) {
      lines.push(`Detail: ${req.execDetail}`);
    }
  }

  lines.push(
    "",
    "Context (agent-supplied):",
    `> ${safeContext}`,
    "",
    `Ref: ${req.requestId.slice(0, 8)}`,
  );

  return lines.join("\n");
}

export class TelegramProvider implements NotificationProvider {
  private readonly bot: Telegraf;
  private readonly chatId: string;
  private readonly allowedUserIds: ReadonlySet<number>;
  private readonly activeRequests = new Map<string, ActiveRequest>();
  private responseCallback?: ResponseCallback;

  private constructor(config: TelegramConfig) {
    this.bot = new Telegraf(config.botToken);
    this.chatId = config.chatId;
    this.allowedUserIds = new Set(config.allowedUserIds);

    this.bot.on("callback_query", async (ctx) => {
      try {
        const data =
          "data" in ctx.callbackQuery ? ctx.callbackQuery.data : undefined;
        if (!data) {
          return;
        }

        if (ctx.callbackQuery.message?.chat.id.toString() !== this.chatId) {
          return;
        }

        if (this.allowedUserIds.size > 0 && !this.allowedUserIds.has(ctx.callbackQuery.from.id)) {
          await ctx.answerCbQuery("Not authorized.");
          return;
        }

        const [action, requestId] = data.split(":");
        if (!requestId || !this.responseCallback) {
          await ctx.answerCbQuery("No handler registered.");
          return;
        }

        this.clearCountdown(requestId);

        const isApproved = action === "approve";
        const label = isApproved ? "✅ Approved" : "❌ Denied";

        await ctx.editMessageReplyMarkup(undefined);
        const message = ctx.callbackQuery.message;
        const originalText = "text" in message ? message.text : "";
        const baseText = this.stripCountdown(originalText);
        await ctx.editMessageText(`${baseText}\n\n${label}`);
        await ctx.answerCbQuery(isApproved ? "Approved" : "Denied");

        this.responseCallback(requestId, isApproved);
      } catch (err) {
        console.error("[telegram] Callback query error:", err);
      }
    });
  }

  static fromEnv(allowedUserIds: number[] = []): TelegramProvider {
    return new TelegramProvider(telegramSchema.parse({
      botToken: process.env.TELEGRAM_BOT_TOKEN ?? "",
      chatId: process.env.TELEGRAM_CHAT_ID ?? "",
      allowedUserIds,
    }));
  }

  onResponse(callback: ResponseCallback): void {
    this.responseCallback = callback;
  }

  async sendApprovalRequest(request: ApprovalRequest): Promise<void> {
    const baseText = buildApprovalText(request);
    const countdown = formatCountdown(request.timeoutMs, request.timeoutMs);
    const fullText = `${baseText}\n\n${countdown}`;

    const keyboard = Markup.inlineKeyboard([
      Markup.button.callback("✅ Approve", `approve:${request.requestId}`),
      Markup.button.callback("❌ Deny", `deny:${request.requestId}`),
    ]);

    const sent = await this.bot.telegram.sendMessage(this.chatId, fullText, keyboard);
    const expiresAt = Date.now() + request.timeoutMs;

    const interval = setInterval(() => {
      void this.updateCountdown(request.requestId, request.timeoutMs);
    }, COUNTDOWN_INTERVAL_MS);

    this.activeRequests.set(request.requestId, {
      messageId: sent.message_id,
      expiresAt,
      baseText,
      keyboard,
      interval,
    });
  }

  async cancelRequest(requestId: string): Promise<void> {
    const request = this.activeRequests.get(requestId);
    if (!request) {
      return;
    }

    this.clearCountdown(requestId);

    try {
      await this.bot.telegram.editMessageText(
        this.chatId,
        request.messageId,
        undefined,
        `${request.baseText}\n\n⏰ Expired`,
      );
    } catch (err) {
      console.error("[telegram] Failed to update expired message:", err);
    }
  }

  async start(): Promise<void> {
    this.bot.catch((err: unknown) => {
      console.error("[telegram] Bot error:", err);
    });
    console.error("[telegram] Clearing stale webhook...");
    await this.bot.telegram.deleteWebhook({ drop_pending_updates: true });
    console.error("[telegram] Starting polling...");
    void this.bot.launch({ dropPendingUpdates: true });
    console.error("[telegram] Bot started");
  }

  stop(): void {
    for (const [requestId] of this.activeRequests) {
      this.clearCountdown(requestId);
    }
    this.bot.stop();
  }

  private clearCountdown(requestId: string): void {
    const request = this.activeRequests.get(requestId);
    if (request) {
      clearInterval(request.interval);
      this.activeRequests.delete(requestId);
    }
  }

  private stripCountdown(text: string): string {
    return text.replace(/\n\n⏳ \d+s remaining\n[▓░]+$/, "");
  }

  private async updateCountdown(requestId: string, totalMs: number): Promise<void> {
    const request = this.activeRequests.get(requestId);
    if (!request) {
      return;
    }

    const remainingMs = request.expiresAt - Date.now();
    if (remainingMs <= 0) {
      this.clearCountdown(requestId);
      return;
    }

    const countdown = formatCountdown(remainingMs, totalMs);
    const fullText = `${request.baseText}\n\n${countdown}`;

    try {
      await this.bot.telegram.editMessageText(
        this.chatId,
        request.messageId,
        undefined,
        fullText,
        request.keyboard,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (!message.includes("message is not modified")) {
        console.error("[telegram] Failed to update countdown:", err);
      }
    }
  }
}
