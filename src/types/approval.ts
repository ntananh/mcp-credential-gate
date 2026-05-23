export type ApprovalState = "pending" | "approved" | "denied" | "timeout";

export interface CredentialResult {
  readonly state: ApprovalState;
  readonly data?: string;
  readonly error?: string;
}
