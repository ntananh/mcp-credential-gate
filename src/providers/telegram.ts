import { Telegraf, Markup } from "telegraf";
import { telegramSchema } from "../schemas/telegram.js";
import type { TelegramConfig } from "../schemas/telegram.js";
import type { NotificationProvider, ResponseCallback } from "../types/notification.js";

export class TelegramProvider implements NotificationProvider {
  private readonly bot: Telegraf;
  private readonly chatId: string;
  private responseCallback?: ResponseCallback;

  private constructor(config: TelegramConfig) {
    this.bot = new Telegraf(config.botToken);
    this.chatId = config.chatId;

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

        const [action, requestId] = data.split(":");
        if (!requestId || !this.responseCallback) {
          await ctx.answerCbQuery("No handler registered.");
          return;
        }

        const isApproved = action === "approve";
        const label = isApproved ? "Approved" : "Denied";

        await ctx.editMessageReplyMarkup(undefined);
        const message = ctx.callbackQuery.message;
        const originalText = "text" in message ? message.text : "";
        await ctx.editMessageText(`${originalText}\n\n${label}`);
        await ctx.answerCbQuery(label);

        this.responseCallback(requestId, isApproved);
      } catch (err) {
        console.error("[telegram] Callback query error:", err);
      }
    });
  }

  static fromEnv(): TelegramProvider {
    return new TelegramProvider(telegramSchema.parse({
      botToken: process.env.TELEGRAM_BOT_TOKEN ?? "",
      chatId: process.env.TELEGRAM_CHAT_ID ?? "",
    }));
  }

  onResponse(callback: ResponseCallback): void {
    this.responseCallback = callback;
  }

  async sendApprovalRequest(
    itemName: string,
    context: string,
    field: string,
    requestId: string,
  ): Promise<void> {
    const message = [
      "Credential Request",
      "",
      `Item: ${itemName}`,
      `Field: ${field}`,
      `Context: ${context}`,
      "",
      `Request: ${requestId.slice(0, 8)}`,
    ].join("\n");

    const keyboard = Markup.inlineKeyboard([
      Markup.button.callback("Approve", `approve:${requestId}`),
      Markup.button.callback("Deny", `deny:${requestId}`),
    ]);

    await this.bot.telegram.sendMessage(this.chatId, message, keyboard);
  }

  async start(): Promise<void> {
    this.bot.catch((err: unknown) => {
      console.error("[telegram] Bot error:", err);
    });
    console.error("[telegram] Clearing stale webhook...");
    await this.bot.telegram.deleteWebhook({ drop_pending_updates: true });
    console.error("[telegram] Starting polling...");
    // launch() starts long-polling in the background; don't await it
    void this.bot.launch({ dropPendingUpdates: true });
    console.error("[telegram] Bot started");
  }

  stop(): void {
    this.bot.stop();
  }
}
