export interface BridgeRequest {
  readonly requestId: string;
  readonly itemId: string;
  readonly field: string;
  readonly executor: "exec" | "browser-fill";
  readonly execConfig?: ExecConfig;
  readonly browserConfig?: BrowserConfig;
  readonly timestamp: number;
}

export interface ExecConfig {
  readonly command: string;
  readonly args: readonly string[];
  readonly stdinCredential?: boolean;
  readonly envCredentialKey?: string;
  readonly timeoutMs?: number;
}

export interface BrowserConfig {
  readonly url: string;
  readonly steps: readonly FillStep[];
}

export interface FillStep {
  readonly selector: string;
  readonly action: "fill" | "click" | "submit";
  readonly credentialField?: string;
}

export interface BridgeResponse {
  readonly requestId: string;
  readonly success: boolean;
  readonly stdout?: string;
  readonly stderr?: string;
  readonly error?: string;
}
