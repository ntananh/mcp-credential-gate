import { randomUUID } from "node:crypto";
import type { NotificationProvider, ApprovalRequest } from "./types/notification.js";
import type { ApprovalState } from "./types/approval.js";
import { rejectNullBytes } from "./sanitize.js";

export interface ExecuteApprovalParams {
  readonly itemName: string;
  readonly field: string;
  readonly tool: string;
  readonly target: string;
  readonly execDetail: string;
  readonly context: string;
}

interface PendingRequest {
  readonly resolve: (state: ApprovalState) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

const MAX_PENDING = 3;

export class ApprovalStateMachine {
  private readonly notifier: NotificationProvider;
  private readonly timeoutMs: number;
  private readonly pending = new Map<string, PendingRequest>();

  constructor(notifier: NotificationProvider, timeoutMs: number) {
    this.notifier = notifier;
    this.timeoutMs = timeoutMs;

    this.notifier.onResponse((requestId, isApproved) => {
      const request = this.pending.get(requestId);
      if (!request) {
        return;
      }
      this.pending.delete(requestId);
      clearTimeout(request.timer);
      request.resolve(isApproved ? "approved" : "denied");
    });
  }

  async requestSimpleApproval(context: string): Promise<ApprovalState> {
    if (this.pending.size >= MAX_PENDING) {
      return "denied";
    }

    const requestId = randomUUID();
    const req: ApprovalRequest = {
      tool: "search_vault",
      context,
      requestId,
      timeoutMs: this.timeoutMs,
    };

    try {
      await this.notifier.sendApprovalRequest(req);
    } catch (err) {
      console.error("[approval] Failed to send search approval notification:", err);
      return "denied";
    }

    return this.waitForApproval(requestId);
  }

  async requestMetadataApproval(itemName: string, field: string, context: string): Promise<ApprovalState> {
    if (this.pending.size >= MAX_PENDING) {
      return "denied";
    }

    try {
      rejectNullBytes(itemName, "itemName");
      rejectNullBytes(context, "context");
    } catch {
      return "denied";
    }

    const requestId = randomUUID();
    const req: ApprovalRequest = {
      itemName,
      field,
      tool: "get_metadata",
      context,
      requestId,
      timeoutMs: this.timeoutMs,
    };

    try {
      await this.notifier.sendApprovalRequest(req);
    } catch (err) {
      console.error("[approval] Failed to send metadata approval notification:", err);
      return "denied";
    }

    return this.waitForApproval(requestId);
  }

  async requestExecuteApproval(params: ExecuteApprovalParams): Promise<ApprovalState> {
    if (this.pending.size >= MAX_PENDING) {
      return "denied";
    }

    try {
      rejectNullBytes(params.itemName, "itemName");
      rejectNullBytes(params.context, "context");
    } catch {
      return "denied";
    }

    const requestId = randomUUID();
    const req: ApprovalRequest = {
      itemName: params.itemName,
      field: params.field,
      tool: params.tool,
      target: params.target,
      execDetail: params.execDetail,
      context: params.context,
      requestId,
      timeoutMs: this.timeoutMs,
    };

    try {
      await this.notifier.sendApprovalRequest(req);
    } catch (err) {
      console.error("[approval] Failed to send execute approval notification:", err);
      return "denied";
    }

    return this.waitForApproval(requestId);
  }

  cleanup(): void {
    for (const [requestId, request] of this.pending) {
      clearTimeout(request.timer);
      void this.notifier.cancelRequest(requestId);
      request.resolve("timeout");
    }
    this.pending.clear();
  }

  private waitForApproval(requestId: string): Promise<ApprovalState> {
    return new Promise<ApprovalState>((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        void this.notifier.cancelRequest(requestId);
        resolve("timeout");
      }, this.timeoutMs);

      this.pending.set(requestId, { resolve, timer });
    });
  }
}
