import { request as httpsRequest } from "node:https";
import type { ApiConfig } from "../types.js";
import { sanitizeOutput } from "../sanitize.js";

interface ApiResult {
  readonly status: number;
  readonly body: string;
}

function injectCredential(template: string, credential: string): string {
  return template.replaceAll("{{credential}}", credential);
}

export async function executeApiAction(
  config: ApiConfig,
  credential: string,
): Promise<ApiResult> {
  const parsed = new URL(config.url);

  if (parsed.protocol !== "https:") {
    throw new Error("api_action requires HTTPS");
  }

  const headers: Record<string, string> = {
    "User-Agent": "mcp-credential-bridge/1.0",
    "Accept": "application/json, text/plain, */*",
  };

  if (config.authHeader) {
    headers["Authorization"] = injectCredential(config.authHeader, credential);
  }

  let bodyStr: Buffer | undefined;
  if (config.body) {
    const injectedBody = injectCredential(config.body, credential);
    bodyStr = Buffer.from(injectedBody, "utf-8");
    headers["Content-Type"] = config.contentType ?? "application/json";
    headers["Content-Length"] = String(bodyStr.length);
  }

  return new Promise<ApiResult>((resolve, reject) => {
    const req = httpsRequest(
      {
        method: config.method,
        hostname: parsed.hostname,
        port: parsed.port || 443,
        path: parsed.pathname + parsed.search,
        headers,
      },
      (res) => {
        // No redirect following — prevents credential leakage to a different host
        if (res.statusCode !== undefined && res.statusCode >= 300 && res.statusCode < 400) {
          req.destroy();
          reject(new Error(
            `Redirect (${res.statusCode}) not followed. Use the final URL directly.`,
          ));
          return;
        }

        const chunks: Buffer[] = [];
        let size = 0;
        const maxSize = 1_048_576;

        res.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > maxSize) {
            req.destroy();
            reject(new Error("Response body too large"));
            return;
          }
          chunks.push(chunk);
        });

        res.on("end", () => {
          const rawBody = Buffer.concat(chunks).toString("utf-8");
          const sanitizedBody = sanitizeOutput(rawBody, credential);
          resolve({ status: res.statusCode ?? 0, body: sanitizedBody });
        });
      },
    );

    req.setTimeout(30_000, () => {
      req.destroy();
      reject(new Error("API request timed out"));
    });

    req.on("error", reject);

    if (bodyStr) {
      req.write(bodyStr);
    }
    req.end();
  });
}
