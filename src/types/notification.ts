export type ResponseCallback = (requestId: string, isApproved: boolean) => void;

export interface NotificationProvider {
  sendApprovalRequest(
    itemName: string,
    context: string,
    field: string,
    requestId: string,
    timeoutMs: number,
  ): Promise<void>;
  cancelRequest(requestId: string): Promise<void>;
  onResponse(callback: ResponseCallback): void;
  start(): Promise<void>;
  stop(): void;
}
