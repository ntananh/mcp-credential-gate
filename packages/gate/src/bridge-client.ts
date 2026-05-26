import { createHmac } from "node:crypto";
import { request as httpsRequest } from "node:https";
import { request as httpRequest } from "node:http";
import { readFileSync } from "node:fs";
import { z } from "zod";

interface BridgeRequest {
  readonly requestId: string;
  readonly itemId: string;
  readonly field: string;
  readonly executor: "exec" | "browser-fill" | "api";
  readonly execConfig?: {
    readonly command: string;
    readonly args: readonly string[];
    readonly stdinCredential?: boolean;
    readonly envCredentialKey?: string;
    readonly timeoutMs?: number;
  };
  readonly browserConfig?: {
    readonly url: string;
    readonly steps: readonly { selector: string; action: string; credentialField?: string }[];
  };
  readonly apiConfig?: {
    readonly method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    readonly url: string;
    readonly authHeader?: string;
    readonly body?: string;
    readonly contentType?: string;
  };
  readonly timestamp: number;
}

const bridgeResponseSchema = z.object({
  requestId: z.string(),
  success: z.boolean(),
  stdout: z.string().optional(),
  stderr: z.string().optional(),
  error: z.string().optional(),
});

type BridgeResponse = z.infer<typeof bridgeResponseSchema>;

function signRequest(body: string, secret: string, timestamp: number, requestId: string): string {
  const payload = `${timestamp}.${requestId}.${body}`;
  return createHmac("sha256", secret).update(payload).digest("hex");
}

export type { BridgeRequest, BridgeResponse };

export class BridgeClient {
  private readonly url: string;
  private readonly hmacSecret: string;
  private readonly ca?: Buffer;

  constructor(url: string, hmacSecret: string, tlsCaPath?: string) {
    this.url = url;
    this.hmacSecret = hmacSecret;

    if (tlsCaPath) {
      this.ca = readFileSync(tlsCaPath);
    }
  }

  async execute(request: BridgeRequest): Promise<BridgeResponse> {
    const body = JSON.stringify(request);
    const timestamp = Date.now();
    const signature = signRequest(body, this.hmacSecret, timestamp, request.requestId);

    const parsed = new URL("/execute", this.url);
    const isHttps = parsed.protocol === "https:";
    const requestFn = isHttps ? httpsRequest : httpRequest;

    const options = {
      method: "POST",
      hostname: parsed.hostname,
      port: parsed.port || (isHttps ? 443 : 80),
      path: parsed.pathname,
      headers: {
        "Content-Type": "application/json",
        "Content-Length": String(Buffer.byteLength(body)),
        "X-Bridge-Signature": signature,
        "X-Bridge-Timestamp": String(timestamp),
        "X-Bridge-Request-Id": request.requestId,
      },
      ...(isHttps && this.ca ? { ca: this.ca } : {}),
      timeout: 60_000,
    };

    return new Promise<BridgeResponse>((resolve, reject) => {
      const req = requestFn(options, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf-8");

          if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) {
            reject(new Error(`Bridge returned ${res.statusCode}: ${text}`));
            return;
          }

          let json: unknown;
          try {
            json = JSON.parse(text);
          } catch {
            reject(new Error("Bridge returned invalid JSON"));
            return;
          }

          const result = bridgeResponseSchema.safeParse(json);
          if (!result.success) {
            reject(new Error(`Invalid bridge response: ${result.error.message}`));
            return;
          }

          resolve(result.data);
        });
      });

      req.on("error", reject);
      req.on("timeout", () => {
        req.destroy();
        reject(new Error("Bridge request timed out"));
      });
      req.write(body);
      req.end();
    });
  }
}
