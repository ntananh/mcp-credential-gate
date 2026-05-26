import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { ApprovalStateMachine } from "../../src/approval.js";
import type { NotificationProvider, ResponseCallback } from "../../src/types/notification.js";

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

function lastRequestId(notifier: ReturnType<typeof createMockNotifier>): string {
  const calls = vi.mocked(notifier.sendApprovalRequest).mock.calls;
  return calls[calls.length - 1][0].requestId;
}

describe("ApprovalStateMachine", () => {
  let notifier: ReturnType<typeof createMockNotifier>;
  let machine: ApprovalStateMachine;

  beforeEach(() => {
    vi.useFakeTimers();
    notifier = createMockNotifier();
    machine = new ApprovalStateMachine(notifier, 5000);
  });

  afterEach(() => {
    machine.cleanup();
    vi.useRealTimers();
  });

  describe("requestSimpleApproval", () => {
    it("resolves to approved when user approves", async () => {
      const promise = machine.requestSimpleApproval("test context");
      await vi.advanceTimersByTimeAsync(0);

      notifier.simulateResponse(lastRequestId(notifier), true);
      expect(await promise).toBe("approved");
    });

    it("resolves to denied when user denies", async () => {
      const promise = machine.requestSimpleApproval("test context");
      await vi.advanceTimersByTimeAsync(0);

      notifier.simulateResponse(lastRequestId(notifier), false);
      expect(await promise).toBe("denied");
    });

    it("resolves to timeout when no response", async () => {
      const promise = machine.requestSimpleApproval("test context");
      await vi.advanceTimersByTimeAsync(5001);

      expect(await promise).toBe("timeout");
    });

    it("calls cancelRequest on timeout", async () => {
      const promise = machine.requestSimpleApproval("test context");
      await vi.advanceTimersByTimeAsync(0);

      const requestId = lastRequestId(notifier);
      await vi.advanceTimersByTimeAsync(5001);

      await promise;
      expect(notifier.cancelRequest).toHaveBeenCalledWith(requestId);
    });

    it("denies when notification fails to send", async () => {
      vi.mocked(notifier.sendApprovalRequest).mockRejectedValueOnce(new Error("network error"));

      const result = await machine.requestSimpleApproval("test context");
      expect(result).toBe("denied");
    });

    it("denies when too many pending requests", async () => {
      void machine.requestSimpleApproval("req 1");
      await vi.advanceTimersByTimeAsync(0);
      void machine.requestSimpleApproval("req 2");
      await vi.advanceTimersByTimeAsync(0);
      void machine.requestSimpleApproval("req 3");
      await vi.advanceTimersByTimeAsync(0);

      const result = await machine.requestSimpleApproval("req 4 (over limit)");
      expect(result).toBe("denied");
    });
  });

  describe("requestExecuteApproval", () => {
    const baseParams = {
      itemName: "staging-server",
      field: "password",
      tool: "remote_exec" as const,
      target: "staging.example.com",
      execDetail: "ssh admin@staging.example.com ./deploy.sh",
      context: "Deploy app to staging",
    };

    it("resolves to approved when user approves", async () => {
      const promise = machine.requestExecuteApproval(baseParams);
      await vi.advanceTimersByTimeAsync(0);

      notifier.simulateResponse(lastRequestId(notifier), true);
      expect(await promise).toBe("approved");
    });

    it("resolves to denied when user denies", async () => {
      const promise = machine.requestExecuteApproval(baseParams);
      await vi.advanceTimersByTimeAsync(0);

      notifier.simulateResponse(lastRequestId(notifier), false);
      expect(await promise).toBe("denied");
    });

    it("resolves to timeout when no response", async () => {
      const promise = machine.requestExecuteApproval(baseParams);
      await vi.advanceTimersByTimeAsync(5001);

      expect(await promise).toBe("timeout");
    });

    it("includes structured data in approval request", async () => {
      const promise = machine.requestExecuteApproval(baseParams);
      await vi.advanceTimersByTimeAsync(0);
      notifier.simulateResponse(lastRequestId(notifier), true);
      await promise;

      const calls = vi.mocked(notifier.sendApprovalRequest).mock.calls;
      const req = calls[0][0];
      expect(req.itemName).toBe("staging-server");
      expect(req.tool).toBe("remote_exec");
      expect(req.target).toBe("staging.example.com");
      expect(req.execDetail).toBe("ssh admin@staging.example.com ./deploy.sh");
    });

    it("rejects null bytes in itemName", async () => {
      const result = await machine.requestExecuteApproval({
        ...baseParams,
        itemName: "item\x00inject",
      });
      expect(result).toBe("denied");
    });

    it("rejects null bytes in context", async () => {
      const result = await machine.requestExecuteApproval({
        ...baseParams,
        context: "ctx\x00inject",
      });
      expect(result).toBe("denied");
    });

    it("denies when too many pending requests", async () => {
      void machine.requestExecuteApproval({ ...baseParams, itemName: "item-1" });
      await vi.advanceTimersByTimeAsync(0);
      void machine.requestExecuteApproval({ ...baseParams, itemName: "item-2" });
      await vi.advanceTimersByTimeAsync(0);
      void machine.requestExecuteApproval({ ...baseParams, itemName: "item-3" });
      await vi.advanceTimersByTimeAsync(0);

      const result = await machine.requestExecuteApproval({ ...baseParams, itemName: "item-4" });
      expect(result).toBe("denied");
    });

    it("denies when notification fails to send", async () => {
      vi.mocked(notifier.sendApprovalRequest).mockRejectedValueOnce(new Error("bot offline"));

      const result = await machine.requestExecuteApproval(baseParams);
      expect(result).toBe("denied");
    });
  });

  describe("requestMetadataApproval", () => {
    it("resolves to approved when user approves", async () => {
      const promise = machine.requestMetadataApproval("item-1", "uri", "Need connection string");
      await vi.advanceTimersByTimeAsync(0);

      notifier.simulateResponse(lastRequestId(notifier), true);
      expect(await promise).toBe("approved");
    });

    it("sends tool=get_metadata in approval request", async () => {
      const promise = machine.requestMetadataApproval("item-1", "uri", "context");
      await vi.advanceTimersByTimeAsync(0);
      notifier.simulateResponse(lastRequestId(notifier), true);
      await promise;

      const req = vi.mocked(notifier.sendApprovalRequest).mock.calls[0][0];
      expect(req.tool).toBe("get_metadata");
      expect(req.field).toBe("uri");
    });
  });

  describe("cleanup", () => {
    it("resolves all pending requests as timeout", async () => {
      const p1 = machine.requestSimpleApproval("ctx 1");
      await vi.advanceTimersByTimeAsync(0);
      const p2 = machine.requestSimpleApproval("ctx 2");
      await vi.advanceTimersByTimeAsync(0);

      machine.cleanup();

      expect(await p1).toBe("timeout");
      expect(await p2).toBe("timeout");
    });

    it("calls cancelRequest for all pending requests", async () => {
      void machine.requestSimpleApproval("ctx 1");
      await vi.advanceTimersByTimeAsync(0);
      void machine.requestSimpleApproval("ctx 2");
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
