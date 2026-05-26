import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mocks = vi.hoisted(() => ({
  sendMessage: vi.fn<
    (chatId: string, text: string, extra?: unknown) => Promise<{ message_id: number }>
  >(),
  telegramEditMessageText: vi.fn<(...args: unknown[]) => Promise<void>>(),
  deleteWebhook: vi.fn<(opts: unknown) => Promise<void>>(),
  botStop: vi.fn<() => void>(),
  botLaunch: vi.fn<(opts: unknown) => void>(),
  botCatch: vi.fn<(fn: unknown) => void>(),
  buttonCallback: vi.fn<
    (text: string, cbData: string) => { text: string; callback_data: string }
  >(),
  inlineKeyboard: vi.fn<(...args: unknown[]) => unknown>(),
  lastToken: { value: "" },
  callbackQueryHandler: {
    fn: null as ((ctx: unknown) => Promise<void>) | null,
  },
}));

vi.mock("telegraf", () => {
  class MockTelegraf {
    readonly telegram = {
      sendMessage: mocks.sendMessage,
      editMessageText: mocks.telegramEditMessageText,
      deleteWebhook: mocks.deleteWebhook,
    };

    constructor(token: string) {
      mocks.lastToken.value = token;
    }

    on(event: string, handler: (ctx: unknown) => Promise<void>): void {
      if (event === "callback_query") {
        mocks.callbackQueryHandler.fn = handler;
      }
    }

    stop(): void {
      mocks.botStop();
    }

    launch(opts: unknown): Promise<void> {
      mocks.botLaunch(opts);
      return Promise.resolve();
    }

    catch(fn: unknown): void {
      mocks.botCatch(fn);
    }
  }

  return {
    Telegraf: MockTelegraf,
    Markup: {
      inlineKeyboard: mocks.inlineKeyboard,
      button: {
        callback: mocks.buttonCallback,
      },
    },
  };
});

import { TelegramProvider } from "../../src/providers/telegram.js";
import type { ApprovalRequest } from "../../src/types/notification.js";

const BOT_TOKEN = "bot:test-token-abc123";
const CHAT_ID = "67890";
const CHAT_ID_NUM = 67890;
const MSG_ID = 42;
const REQUEST_ID = "req-12345678";
const MOCK_KEYBOARD = { reply_markup: { inline_keyboard: [] as unknown[][] } };

function makeApprovalReq(overrides: Partial<ApprovalRequest> = {}): ApprovalRequest {
  return {
    itemName: "item",
    field: "field",
    tool: "get_metadata",
    target: "vault",
    execDetail: "",
    context: "ctx",
    requestId: REQUEST_ID,
    timeoutMs: 60_000,
    ...overrides,
  };
}

function buildBaseText(req: ApprovalRequest): string {
  const safeContext = req.context.replace(/\n/g, " ").slice(0, 200);
  const isExecute = req.tool === "remote_exec" || req.tool === "api_action" || req.tool === "browser_action";

  const lines = ["🔐 Credential Request", ""];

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

interface FakeCtxOptions {
  readonly data?: string;
  readonly omitData?: boolean;
  readonly chatId?: number;
  readonly fromId?: number;
  readonly messageText?: string;
}

function makeCtx(opts: FakeCtxOptions = {}): {
  callbackQuery: Record<string, unknown>;
  answerCbQuery: ReturnType<typeof vi.fn>;
  editMessageReplyMarkup: ReturnType<typeof vi.fn>;
  editMessageText: ReturnType<typeof vi.fn>;
} {
  const {
    data = `approve:${REQUEST_ID}`,
    omitData = false,
    chatId = CHAT_ID_NUM,
    fromId = 111,
    messageText = buildBaseText(makeApprovalReq()),
  } = opts;

  const message: Record<string, unknown> = { chat: { id: chatId }, text: messageText };

  const callbackQuery: Record<string, unknown> = {
    from: { id: fromId },
    message,
  };
  if (!omitData) {
    callbackQuery.data = data;
  }

  return {
    callbackQuery,
    answerCbQuery: vi.fn().mockResolvedValue(undefined),
    editMessageReplyMarkup: vi.fn().mockResolvedValue(undefined),
    editMessageText: vi.fn().mockResolvedValue(undefined),
  };
}

async function fireCbQuery(ctx: ReturnType<typeof makeCtx>): Promise<void> {
  if (!mocks.callbackQueryHandler.fn) {
    throw new Error("No callback_query handler registered");
  }
  await mocks.callbackQueryHandler.fn(ctx);
}

describe("TelegramProvider", () => {
  let provider: TelegramProvider;

  beforeEach(() => {
    vi.resetAllMocks();
    mocks.lastToken.value = "";
    mocks.callbackQueryHandler.fn = null;

    mocks.sendMessage.mockResolvedValue({ message_id: MSG_ID });
    mocks.telegramEditMessageText.mockResolvedValue(undefined);
    mocks.deleteWebhook.mockResolvedValue(undefined);
    mocks.inlineKeyboard.mockReturnValue(MOCK_KEYBOARD);
    mocks.buttonCallback.mockImplementation((text, cbData) => ({
      text,
      callback_data: cbData,
    }));

    vi.stubEnv("TELEGRAM_BOT_TOKEN", BOT_TOKEN);
    vi.stubEnv("TELEGRAM_CHAT_ID", CHAT_ID);
    provider = TelegramProvider.fromEnv();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  describe("fromEnv", () => {
    it("uses TELEGRAM_BOT_TOKEN as bot token", () => {
      expect(mocks.lastToken.value).toBe(BOT_TOKEN);
    });

    it("registers callback_query handler during construction", () => {
      expect(mocks.callbackQueryHandler.fn).toBeTypeOf("function");
    });

    it("accepts explicit allowedUserIds list", () => {
      expect(() => TelegramProvider.fromEnv([999, 1234])).not.toThrow();
    });

    it("throws when TELEGRAM_BOT_TOKEN is empty", () => {
      vi.stubEnv("TELEGRAM_BOT_TOKEN", "");
      expect(() => TelegramProvider.fromEnv()).toThrow();
    });

    it("throws when TELEGRAM_CHAT_ID is empty", () => {
      vi.stubEnv("TELEGRAM_CHAT_ID", "");
      expect(() => TelegramProvider.fromEnv()).toThrow();
    });
  });

  describe("sendApprovalRequest", () => {
    it("sends message to configured chat ID", async () => {
      await provider.sendApprovalRequest(makeApprovalReq());

      expect(mocks.sendMessage).toHaveBeenCalledWith(
        CHAT_ID,
        expect.any(String),
        expect.anything(),
      );
    });

    it("includes item name, field, and context in message text", async () => {
      await provider.sendApprovalRequest(makeApprovalReq({
        itemName: "vault-item",
        field: "password",
        context: "deploy-prod",
      }));

      const text = mocks.sendMessage.mock.calls[0][1];
      expect(text).toContain("Item: vault-item");
      expect(text).toContain("Field: password");
      expect(text).toContain("> deploy-prod");
    });

    it("truncates request ID to 8 characters", async () => {
      await provider.sendApprovalRequest(makeApprovalReq());

      const text = mocks.sendMessage.mock.calls[0][1];
      expect(text).toContain(`Ref: ${REQUEST_ID.slice(0, 8)}`);
    });

    it("includes countdown text on initial send", async () => {
      await provider.sendApprovalRequest(makeApprovalReq({ timeoutMs: 60_000 }));

      const text = mocks.sendMessage.mock.calls[0][1];
      expect(text).toContain("60s remaining");
    });

    it("creates approve and deny buttons", async () => {
      await provider.sendApprovalRequest(makeApprovalReq());

      expect(mocks.buttonCallback).toHaveBeenCalledWith("✅ Approve", `approve:${REQUEST_ID}`);
      expect(mocks.buttonCallback).toHaveBeenCalledWith("❌ Deny", `deny:${REQUEST_ID}`);
    });

    it("passes keyboard to sendMessage", async () => {
      await provider.sendApprovalRequest(makeApprovalReq());

      expect(mocks.sendMessage.mock.calls[0][2]).toBe(MOCK_KEYBOARD);
    });

    it("includes tool name in message for execute tools", async () => {
      await provider.sendApprovalRequest(makeApprovalReq({
        tool: "remote_exec",
        target: "staging.example.com",
        execDetail: "ssh admin@staging.example.com ./deploy.sh",
      }));

      const text = mocks.sendMessage.mock.calls[0][1];
      expect(text).toContain("Tool: remote_exec");
      expect(text).toContain("Target: staging.example.com");
    });

    it("replaces newlines in context with spaces", async () => {
      await provider.sendApprovalRequest(makeApprovalReq({
        context: "line one\nline two",
      }));

      const text = mocks.sendMessage.mock.calls[0][1];
      expect(text).toContain("> line one line two");
    });

    it("omits Item and Field lines when not provided (search_vault)", async () => {
      await provider.sendApprovalRequest({
        tool: "search_vault",
        context: 'Search vault for: "staging"',
        requestId: REQUEST_ID,
        timeoutMs: 60_000,
      });

      const text = mocks.sendMessage.mock.calls[0][1];
      expect(text).not.toContain("Item:");
      expect(text).not.toContain("Field:");
      expect(text).toContain("Tool: search_vault");
      expect(text).toContain('> Search vault for: "staging"');
    });
  });

  describe("cancelRequest", () => {
    it("edits message to show Expired", async () => {
      await provider.sendApprovalRequest(makeApprovalReq());
      mocks.telegramEditMessageText.mockClear();

      await provider.cancelRequest(REQUEST_ID);

      expect(mocks.telegramEditMessageText).toHaveBeenCalledWith(
        CHAT_ID,
        MSG_ID,
        undefined,
        expect.stringContaining("Expired"),
      );
    });

    it("does nothing for unknown request ID", async () => {
      await provider.cancelRequest("nonexistent-id");
      expect(mocks.telegramEditMessageText).not.toHaveBeenCalled();
    });

    it("does not throw when Telegram API fails", async () => {
      await provider.sendApprovalRequest(makeApprovalReq());
      mocks.telegramEditMessageText.mockRejectedValueOnce(new Error("api error"));

      await expect(provider.cancelRequest(REQUEST_ID)).resolves.toBeUndefined();
    });
  });

  describe("callback_query handler", () => {
    beforeEach(() => {
      provider.onResponse(vi.fn());
    });

    describe("approve", () => {
      it("removes inline keyboard", async () => {
        await provider.sendApprovalRequest(makeApprovalReq());
        const ctx = makeCtx({ data: `approve:${REQUEST_ID}` });
        await fireCbQuery(ctx);

        expect(ctx.editMessageReplyMarkup).toHaveBeenCalledWith(undefined);
      });

      it("appends Approved label", async () => {
        await provider.sendApprovalRequest(makeApprovalReq());
        const ctx = makeCtx({ data: `approve:${REQUEST_ID}` });
        await fireCbQuery(ctx);

        expect(ctx.editMessageText).toHaveBeenCalledWith(expect.stringContaining("✅ Approved"));
      });

      it("answers callback with Approved", async () => {
        await provider.sendApprovalRequest(makeApprovalReq());
        const ctx = makeCtx({ data: `approve:${REQUEST_ID}` });
        await fireCbQuery(ctx);

        expect(ctx.answerCbQuery).toHaveBeenCalledWith("Approved");
      });

      it("fires responseCallback with isApproved=true", async () => {
        const callback = vi.fn();
        provider.onResponse(callback);
        await provider.sendApprovalRequest(makeApprovalReq());
        const ctx = makeCtx({ data: `approve:${REQUEST_ID}` });
        await fireCbQuery(ctx);

        expect(callback).toHaveBeenCalledWith(REQUEST_ID, true);
      });
    });

    describe("deny", () => {
      it("appends Denied label", async () => {
        await provider.sendApprovalRequest(makeApprovalReq());
        const ctx = makeCtx({ data: `deny:${REQUEST_ID}` });
        await fireCbQuery(ctx);

        expect(ctx.editMessageText).toHaveBeenCalledWith(expect.stringContaining("❌ Denied"));
      });

      it("answers callback with Denied", async () => {
        await provider.sendApprovalRequest(makeApprovalReq());
        const ctx = makeCtx({ data: `deny:${REQUEST_ID}` });
        await fireCbQuery(ctx);

        expect(ctx.answerCbQuery).toHaveBeenCalledWith("Denied");
      });

      it("fires responseCallback with isApproved=false", async () => {
        const callback = vi.fn();
        provider.onResponse(callback);
        await provider.sendApprovalRequest(makeApprovalReq());
        const ctx = makeCtx({ data: `deny:${REQUEST_ID}` });
        await fireCbQuery(ctx);

        expect(callback).toHaveBeenCalledWith(REQUEST_ID, false);
      });
    });

    describe("authorization", () => {
      it("rejects unauthorized user ID", async () => {
        const authProvider = TelegramProvider.fromEnv([999]);
        authProvider.onResponse(vi.fn());
        await authProvider.sendApprovalRequest(makeApprovalReq());
        const ctx = makeCtx({ fromId: 888 });
        await fireCbQuery(ctx);

        expect(ctx.answerCbQuery).toHaveBeenCalledWith("Not authorized.");
        expect(ctx.editMessageText).not.toHaveBeenCalled();
      });

      it("allows all users when allowedUserIds is empty", async () => {
        const callback = vi.fn();
        provider.onResponse(callback);
        await provider.sendApprovalRequest(makeApprovalReq());
        const ctx = makeCtx({ fromId: 99999, data: `approve:${REQUEST_ID}` });
        await fireCbQuery(ctx);

        expect(callback).toHaveBeenCalledWith(REQUEST_ID, true);
      });

      it("allows authorized user ID", async () => {
        const authProvider = TelegramProvider.fromEnv([999]);
        const callback = vi.fn();
        authProvider.onResponse(callback);
        await authProvider.sendApprovalRequest(makeApprovalReq());
        const ctx = makeCtx({ fromId: 999, data: `approve:${REQUEST_ID}` });
        await fireCbQuery(ctx);

        expect(callback).toHaveBeenCalledWith(REQUEST_ID, true);
      });
    });

    describe("invalid queries", () => {
      it("ignores callback with no data", async () => {
        await provider.sendApprovalRequest(makeApprovalReq());
        const ctx = makeCtx({ omitData: true });
        await fireCbQuery(ctx);

        expect(ctx.editMessageText).not.toHaveBeenCalled();
        expect(ctx.answerCbQuery).not.toHaveBeenCalled();
      });

      it("ignores callback from different chat", async () => {
        await provider.sendApprovalRequest(makeApprovalReq());
        const ctx = makeCtx({ chatId: 99999 });
        await fireCbQuery(ctx);

        expect(ctx.editMessageText).not.toHaveBeenCalled();
      });

      it("answers No handler when data has no request ID", async () => {
        await provider.sendApprovalRequest(makeApprovalReq());
        const ctx = makeCtx({ data: "approve" });
        await fireCbQuery(ctx);

        expect(ctx.answerCbQuery).toHaveBeenCalledWith("No handler registered.");
      });

      it("answers No handler when no responseCallback registered", async () => {
        TelegramProvider.fromEnv();
        const ctx = makeCtx({ data: `approve:${REQUEST_ID}` });
        await fireCbQuery(ctx);

        expect(ctx.answerCbQuery).toHaveBeenCalledWith("No handler registered.");
      });

      it("strips countdown suffix before appending result label", async () => {
        const req = makeApprovalReq();
        const base = buildBaseText(req);
        const msgWithCountdown = `${base}\n\n⏳ 50s remaining\n${"▓".repeat(17)}${"░".repeat(3)}`;
        await provider.sendApprovalRequest(req);
        const ctx = makeCtx({
          data: `approve:${REQUEST_ID}`,
          messageText: msgWithCountdown,
        });
        await fireCbQuery(ctx);

        expect(ctx.editMessageText).toHaveBeenCalledWith(`${base}\n\n✅ Approved`);
      });
    });
  });

  describe("start", () => {
    it("clears stale webhook", async () => {
      await provider.start();
      expect(mocks.deleteWebhook).toHaveBeenCalledWith({ drop_pending_updates: true });
    });

    it("starts long-polling", async () => {
      await provider.start();
      expect(mocks.botLaunch).toHaveBeenCalledWith({ dropPendingUpdates: true });
    });

    it("registers error handler", async () => {
      await provider.start();
      expect(mocks.botCatch).toHaveBeenCalledOnce();
    });
  });

  describe("stop", () => {
    it("stops the bot", () => {
      provider.stop();
      expect(mocks.botStop).toHaveBeenCalledOnce();
    });

    it("clears active countdown intervals", async () => {
      vi.useFakeTimers();
      await provider.sendApprovalRequest(makeApprovalReq());
      provider.stop();
      mocks.telegramEditMessageText.mockClear();

      await vi.advanceTimersByTimeAsync(10_000);
      expect(mocks.telegramEditMessageText).not.toHaveBeenCalled();
    });
  });

  describe("countdown timer", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    it("updates countdown after 10-second tick", async () => {
      await provider.sendApprovalRequest(makeApprovalReq({ timeoutMs: 60_000 }));
      mocks.telegramEditMessageText.mockClear();

      await vi.advanceTimersByTimeAsync(10_000);

      expect(mocks.telegramEditMessageText).toHaveBeenCalledWith(
        CHAT_ID,
        MSG_ID,
        undefined,
        expect.stringContaining("50s remaining"),
        MOCK_KEYBOARD,
      );
    });

    it("fires once per 10-second interval", async () => {
      await provider.sendApprovalRequest(makeApprovalReq({ timeoutMs: 60_000 }));
      mocks.telegramEditMessageText.mockClear();

      await vi.advanceTimersByTimeAsync(20_000);
      expect(mocks.telegramEditMessageText).toHaveBeenCalledTimes(2);
    });

    it("stops updating when remaining time reaches zero", async () => {
      await provider.sendApprovalRequest(makeApprovalReq({ timeoutMs: 10_000 }));
      mocks.telegramEditMessageText.mockClear();

      await vi.advanceTimersByTimeAsync(20_000);
      expect(mocks.telegramEditMessageText).not.toHaveBeenCalled();
    });

    it("clears interval on callback query", async () => {
      provider.onResponse(vi.fn());
      await provider.sendApprovalRequest(makeApprovalReq({ timeoutMs: 60_000 }));
      const ctx = makeCtx({ data: `approve:${REQUEST_ID}` });
      await fireCbQuery(ctx);
      mocks.telegramEditMessageText.mockClear();

      await vi.advanceTimersByTimeAsync(10_000);
      expect(mocks.telegramEditMessageText).not.toHaveBeenCalled();
    });

    it("swallows 'message is not modified' errors", async () => {
      await provider.sendApprovalRequest(makeApprovalReq({ timeoutMs: 60_000 }));
      mocks.telegramEditMessageText.mockRejectedValue(new Error("message is not modified"));

      await vi.advanceTimersByTimeAsync(10_000);
    });
  });
});
