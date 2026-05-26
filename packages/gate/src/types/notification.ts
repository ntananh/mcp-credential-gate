export type ResponseCallback = (requestId: string, isApproved: boolean) => void;

export interface ApprovalRequest {
  readonly itemName?: string;
  readonly field?: string;
  readonly tool: string;
  readonly target?: string;
  readonly execDetail?: string;
  readonly context: string;
  readonly requestId: string;
  readonly timeoutMs: number;
}

export interface NotificationProvider {
  sendApprovalRequest(request: ApprovalRequest): Promise<void>;
  cancelRequest(requestId: string): Promise<void>;
  onResponse(callback: ResponseCallback): void;
  start(): Promise<void>;
  stop(): void;
}
