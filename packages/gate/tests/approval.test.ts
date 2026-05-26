import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { ApprovalStateMachine } from "../src/approval.js";
import type { NotificationProvider, ResponseCallback } from "../src/types/notification.js";
import type { VaultProvider } from "../src/types/vault.js";

function createMockNotifier(): NotificationProvider & { simulateResponse: (requestId: string, approved: boolean) => void } {
  let callback: ResponseCallback | undefined;

  return {
    sendApprovalRequest: vi.fn<NotificationProvider["sendApprovalRequest"]>().mockResolvedValue(undefined),
    cancelRequest: vi.fn<NotificationProvider["cancelRequest"]>().mockResolvedValue(undefined),
    onResponse(cb: ResponseCallback) {
      callback = cb;
    },
    start: vi.fn<NotificationProvider["start"]>().mockResolvedValue(undefined),
    stop: vi.fn(),
    simulateResponse(requestId: string, approved: boolean) {
      callback?.(requestId, approved);
    },
  };
}

function createMockVault(overrides: Partial<VaultProvider> = {}): VaultProvider {
  return {
    search: vi.fn<VaultProvider["search"]>().mockResolvedValue([]),
    getItem: vi.fn<VaultProvider["getItem"]>().mockResolvedValue({
      id: "item-1",
      name: "test-item",
      login: { username: "user", password: "secret123" },
    }),
    getTotp: vi.fn<VaultProvider["getTotp"]>().mockResolvedValue("123456"),
    ...overrides,
  };
}

function lastRequestId(notifier: ReturnType<typeof createMockNotifier>): string {
  const calls = vi.mocked(notifier.sendApprovalRequest).mock.calls;
  return calls[calls.length - 1][3];
}

describe("ApprovalStateMachine", () => {
  let notifier: ReturnType<typeof createMockNotifier>;
  let vault: VaultProvider;
  let machine: ApprovalStateMachine;

  beforeEach(() => {
    vi.useFakeTimers();
    notifier = createMockNotifier();
    vault = createMockVault();
    machine = new ApprovalStateMachine(notifier, vault, 5000);
  });

  afterEach(() => {
    machine.cleanup();
    vi.useRealTimers();
  });

  describe("requestApproval", () => {
    it("resolves to approved when user approves", async () => {
      const promise = machine.requestApproval("test context");
      await vi.advanceTimersByTimeAsync(0);

      notifier.simulateResponse(lastRequestId(notifier), true);
      expect(await promise).toBe("approved");
    });

    it("resolves to denied when user denies", async () => {
      const promise = machine.requestApproval("test context");
      await vi.advanceTimersByTimeAsync(0);

      notifier.simulateResponse(lastRequestId(notifier), false);
      expect(await promise).toBe("denied");
    });

    it("resolves to timeout when no response", async () => {
      const promise = machine.requestApproval("test context");
      await vi.advanceTimersByTimeAsync(5001);

      expect(await promise).toBe("timeout");
    });

    it("calls cancelRequest on timeout", async () => {
      const promise = machine.requestApproval("test context");
      await vi.advanceTimersByTimeAsync(0);

      const requestId = lastRequestId(notifier);
      await vi.advanceTimersByTimeAsync(5001);

      await promise;
      expect(notifier.cancelRequest).toHaveBeenCalledWith(requestId);
    });

    it("denies when notification fails to send", async () => {
      vi.mocked(notifier.sendApprovalRequest).mockRejectedValueOnce(new Error("network error"));

      const result = await machine.requestApproval("test context");
      expect(result).toBe("denied");
    });

    it("denies when too many pending requests", async () => {
      void machine.requestApproval("req 1");
      await vi.advanceTimersByTimeAsync(0);
      void machine.requestApproval("req 2");
      await vi.advanceTimersByTimeAsync(0);
      void machine.requestApproval("req 3");
      await vi.advanceTimersByTimeAsync(0);

      const result = await machine.requestApproval("req 4 (over limit)");
      expect(result).toBe("denied");
    });
  });

  describe("requestCredential", () => {
    it("returns password on approval", async () => {
      const promise = machine.requestCredential("item-1", "deploy", "password");
      await vi.advanceTimersByTimeAsync(0);

      notifier.simulateResponse(lastRequestId(notifier), true);
      const result = await promise;
      expect(result.state).toBe("approved");
      expect(result.data).toBe("secret123");
    });

    it("returns username field", async () => {
      const promise = machine.requestCredential("item-1", "deploy", "username");
      await vi.advanceTimersByTimeAsync(0);

      notifier.simulateResponse(lastRequestId(notifier), true);
      const result = await promise;
      expect(result.state).toBe("approved");
      expect(result.data).toBe("user");
    });

    it("returns totp from vault", async () => {
      const promise = machine.requestCredential("item-1", "deploy", "totp");
      await vi.advanceTimersByTimeAsync(0);

      notifier.simulateResponse(lastRequestId(notifier), true);
      const result = await promise;
      expect(result.state).toBe("approved");
      expect(result.data).toBe("123456");
    });

    it("returns all fields as JSON", async () => {
      const promise = machine.requestCredential("item-1", "deploy", "all");
      await vi.advanceTimersByTimeAsync(0);

      notifier.simulateResponse(lastRequestId(notifier), true);
      const result = await promise;
      expect(result.state).toBe("approved");
      expect(result.data).toBeDefined();
      const parsed = JSON.parse(result.data ?? "{}") as Record<string, unknown>;
      expect(parsed).toHaveProperty("username", "user");
      expect(parsed).toHaveProperty("password", "secret123");
    });

    it("returns denied with error message", async () => {
      const promise = machine.requestCredential("item-1", "deploy", "password");
      await vi.advanceTimersByTimeAsync(0);

      notifier.simulateResponse(lastRequestId(notifier), false);
      const result = await promise;
      expect(result.state).toBe("denied");
      expect(result.error).toBe("Request denied.");
    });

    it("returns timeout with error message", async () => {
      const promise = machine.requestCredential("item-1", "deploy", "password");
      await vi.advanceTimersByTimeAsync(5001);

      const result = await promise;
      expect(result.state).toBe("timeout");
      expect(result.error).toBe("Request timed out.");
    });

    it("returns error when vault fetch fails after approval", async () => {
      vault = createMockVault({
        getItem: vi.fn<VaultProvider["getItem"]>().mockRejectedValue(new Error("vault locked")),
      });
      machine = new ApprovalStateMachine(notifier, vault, 5000);

      const promise = machine.requestCredential("item-1", "deploy", "password");
      await vi.advanceTimersByTimeAsync(0);

      notifier.simulateResponse(lastRequestId(notifier), true);
      const result = await promise;
      expect(result.state).toBe("approved");
      expect(result.error).toBe("Vault lookup failed.");
    });

    it("returns error when field not found on item", async () => {
      vault = createMockVault({
        getItem: vi.fn<VaultProvider["getItem"]>().mockResolvedValue({ id: "item-1", name: "test-item" }),
      });
      machine = new ApprovalStateMachine(notifier, vault, 5000);

      const promise = machine.requestCredential("item-1", "deploy", "uri");
      await vi.advanceTimersByTimeAsync(0);

      notifier.simulateResponse(lastRequestId(notifier), true);
      const result = await promise;
      expect(result.state).toBe("approved");
      expect(result.error).toBe("Vault lookup failed.");
    });

    it("returns error when too many pending requests", async () => {
      void machine.requestCredential("item-1", "ctx", "password");
      await vi.advanceTimersByTimeAsync(0);
      void machine.requestCredential("item-2", "ctx", "password");
      await vi.advanceTimersByTimeAsync(0);
      void machine.requestCredential("item-3", "ctx", "password");
      await vi.advanceTimersByTimeAsync(0);

      const result = await machine.requestCredential("item-4", "ctx", "password");
      expect(result.state).toBe("denied");
      expect(result.error).toContain("Too many pending");
    });

    it("returns error when notification fails", async () => {
      vi.mocked(notifier.sendApprovalRequest).mockRejectedValueOnce(new Error("bot offline"));

      const result = await machine.requestCredential("item-1", "deploy", "password");
      expect(result.state).toBe("denied");
      expect(result.error).toBe("Failed to send approval notification.");
    });

    it("rejects null bytes in name", async () => {
      const result = await machine.requestCredential("item\x00inject", "deploy", "password");
      expect(result.state).toBe("denied");
      expect(result.error).toBe("Invalid input.");
    });

    it("rejects null bytes in context", async () => {
      const result = await machine.requestCredential("item-1", "deploy\x00inject", "password");
      expect(result.state).toBe("denied");
      expect(result.error).toBe("Invalid input.");
    });

    it("sends [ALL FIELDS] prefix for field:all", async () => {
      const promise = machine.requestCredential("item-1", "deploy", "all");
      await vi.advanceTimersByTimeAsync(0);

      notifier.simulateResponse(lastRequestId(notifier), true);
      await promise;

      const calls = vi.mocked(notifier.sendApprovalRequest).mock.calls;
      const lastCall = calls[calls.length - 1];
      expect(lastCall[2]).toBe("[ALL FIELDS] all");
    });
  });

  describe("cleanup", () => {
    it("resolves all pending requests as timeout", async () => {
      const p1 = machine.requestApproval("ctx 1");
      await vi.advanceTimersByTimeAsync(0);
      const p2 = machine.requestApproval("ctx 2");
      await vi.advanceTimersByTimeAsync(0);

      machine.cleanup();

      expect(await p1).toBe("timeout");
      expect(await p2).toBe("timeout");
    });

    it("calls cancelRequest for all pending requests", async () => {
      void machine.requestApproval("ctx 1");
      await vi.advanceTimersByTimeAsync(0);
      void machine.requestApproval("ctx 2");
      await vi.advanceTimersByTimeAsync(0);

      machine.cleanup();

      expect(notifier.cancelRequest).toHaveBeenCalledTimes(2);
    });
  });

  describe("duplicate response", () => {
    it("ignores responses for unknown request IDs", () => {
      notifier.simulateResponse("nonexistent-id", true);
    });
  });
});
