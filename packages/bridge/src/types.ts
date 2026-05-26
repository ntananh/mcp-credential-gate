export interface BridgeRequest {
  readonly requestId: string;
  readonly itemId: string;
  readonly field: string;
  readonly executor: "exec" | "browser-fill" | "api";
  readonly execConfig?: ExecConfig;
  readonly browserConfig?: BrowserConfig;
  readonly apiConfig?: ApiConfig;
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

export interface ApiConfig {
  readonly method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  readonly url: string;
  readonly authHeader?: string;
  readonly body?: string;
  readonly contentType?: string;
}

export interface BridgeResponse {
  readonly requestId: string;
  readonly success: boolean;
  readonly stdout?: string;
  readonly stderr?: string;
  readonly error?: string;
}
