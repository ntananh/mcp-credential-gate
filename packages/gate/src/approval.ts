import { randomUUID } from "node:crypto";
import type { NotificationProvider } from "./types/notification.js";
import type { VaultProvider } from "./types/vault.js";
import type { ApprovalState, CredentialResult } from "./types/approval.js";
import { sanitizeContext, rejectNullBytes } from "./sanitize.js";

interface PendingRequest {
  readonly resolve: (state: ApprovalState) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

const MAX_PENDING = 3;

export class ApprovalStateMachine {
  private readonly notifier: NotificationProvider;
  private readonly vault: VaultProvider;
  private readonly timeoutMs: number;
  private readonly pending = new Map<string, PendingRequest>();

  constructor(notifier: NotificationProvider, vault: VaultProvider, timeoutMs: number) {
    this.notifier = notifier;
    this.vault = vault;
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

  async requestApproval(context: string): Promise<ApprovalState> {
    if (this.pending.size >= MAX_PENDING) {
      return "denied";
    }

    const safeContext = sanitizeContext(context);
    const requestId = randomUUID();

    try {
      await this.notifier.sendApprovalRequest("search_vault", safeContext, "(search)", requestId, this.timeoutMs);
    } catch (err) {
      console.error("[approval] Failed to send search approval notification:", err);
      return "denied";
    }

    return this.waitForApproval(requestId);
  }

  async requestExecuteApproval(itemName: string, context: string, field: string): Promise<ApprovalState> {
    if (this.pending.size >= MAX_PENDING) {
      return "denied";
    }

    try {
      rejectNullBytes(itemName, "name");
      rejectNullBytes(context, "context");
    } catch {
      return "denied";
    }

    const safeContext = sanitizeContext(context);
    const requestId = randomUUID();

    try {
      await this.notifier.sendApprovalRequest(itemName, safeContext, field, requestId, this.timeoutMs);
    } catch (err) {
      console.error("[approval] Failed to send execute approval notification:", err);
      return "denied";
    }

    return this.waitForApproval(requestId);
  }

  async requestCredential(
    name: string,
    context: string,
    field: string,
  ): Promise<CredentialResult> {
    if (this.pending.size >= MAX_PENDING) {
      return {
        state: "denied",
        error: `Too many pending requests (max ${MAX_PENDING}). Wait for existing requests to resolve.`,
      };
    }

    try {
      rejectNullBytes(name, "name");
      rejectNullBytes(context, "context");
    } catch {
      return { state: "denied", error: "Invalid input." };
    }

    const safeContext = sanitizeContext(context);
    const displayField = field === "all" ? "[ALL FIELDS] all" : field;
    const requestId = randomUUID();

    console.error(`[approval] Sending approval request ${requestId.slice(0, 8)} for "${name}" (${field})`);
    try {
      await this.notifier.sendApprovalRequest(name, safeContext, displayField, requestId, this.timeoutMs);
      console.error(`[approval] Notification sent, waiting for response...`);
    } catch (err) {
      console.error(`[approval] Failed to send notification:`, err);
      return {
        state: "denied",
        error: "Failed to send approval notification.",
      };
    }

    const state = await this.waitForApproval(requestId);

    if (state === "denied") {
      return {
        state,
        error: "Request denied.",
      };
    }
    if (state === "timeout") {
      return {
        state,
        error: "Request timed out.",
      };
    }

    try {
      const data = await this.fetchCredential(name, field);
      return {
        state: "approved",
        data,
      };
    } catch (err) {
      console.error(`[approval] Vault fetch failed for "${name}":`, err);
      return {
        state: "approved",
        error: "Vault lookup failed.",
      };
    }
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

  private async fetchCredential(
    name: string,
    field: string,
  ): Promise<string> {
    if (field === "totp") {
      return this.vault.getTotp(name);
    }

    const item = await this.vault.getItem(name);

    if (field === "all") {
      return JSON.stringify(
        {
          name: item.name,
          username: item.login?.username,
          password: item.login?.password,
          uri: item.login?.uris?.[0]?.uri,
          notes: item.notes,
          fields: item.fields,
        },
        null,
        2,
      );
    }

    const fieldMap: Record<string, string | undefined> = {
      password: item.login?.password,
      username: item.login?.username,
      notes: item.notes,
      uri: item.login?.uris?.[0]?.uri,
    };

    const value = fieldMap[field];
    if (!value) {
      throw new Error(`Field "${field}" not found on item "${name}".`);
    }
    return value;
  }
}
