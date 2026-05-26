#!/usr/bin/env node

import { createServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { readFileSync } from "node:fs";
import { loadBridgeConfig } from "./config.js";
import { verifyRequest } from "./hmac.js";
import { NonceStore } from "./nonce-store.js";
import { bridgeRequestSchema } from "./schemas.js";
import { executeCommand } from "./executors/exec.js";
import { executeBrowserFill } from "./executors/browser-fill.js";
import { executeApiAction } from "./executors/api.js";
import { fetchCredential } from "./vault.js";
import type { BridgeResponse } from "./types.js";
import type { IncomingMessage, ServerResponse } from "node:http";

const HMAC_MAX_AGE_MS = 300_000;
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX = 20;

const config = loadBridgeConfig();
const nonceStore = new NonceStore(HMAC_MAX_AGE_MS);
const rateCounts = new Map<string, { count: number; resetAt: number }>();

function checkIpAllowlist(req: IncomingMessage): boolean {
  const ip = req.socket.remoteAddress ?? "";
  return config.allowedIps.includes(ip);
}

function checkRateLimit(ip: string): boolean {
  const now = Date.now();
  const entry = rateCounts.get(ip);

  if (!entry || now > entry.resetAt) {
    rateCounts.set(ip, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return true;
  }

  entry.count += 1;
  return entry.count <= RATE_LIMIT_MAX;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  const maxSize = 1_048_576;

  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > maxSize) {
      throw new Error("Request body too large");
    }
    chunks.push(chunk as Buffer);
  }

  return Buffer.concat(chunks).toString("utf-8");
}

async function resolveCredential(itemId: string, field: string): Promise<string> {
  if (!config.bwSession) {
    throw new Error("BW_SESSION is required for vault access");
  }
  return fetchCredential(itemId, field, config.bwSession);
}

async function handleExecute(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const ip = req.socket.remoteAddress ?? "";

  if (!checkIpAllowlist(req)) {
    sendJson(res, 403, { error: "IP not allowed" });
    return;
  }

  if (!checkRateLimit(ip)) {
    sendJson(res, 429, { error: "Rate limit exceeded" });
    return;
  }

  const signature = req.headers["x-bridge-signature"] as string | undefined;
  const timestampHeader = req.headers["x-bridge-timestamp"] as string | undefined;
  const requestIdHeader = req.headers["x-bridge-request-id"] as string | undefined;

  if (!signature || !timestampHeader || !requestIdHeader) {
    sendJson(res, 400, { error: "Missing authentication headers" });
    return;
  }

  const timestamp = parseInt(timestampHeader, 10);
  if (Number.isNaN(timestamp)) {
    sendJson(res, 400, { error: "Invalid timestamp" });
    return;
  }

  let body: string;
  try {
    body = await readBody(req);
  } catch {
    sendJson(res, 413, { error: "Request body too large" });
    return;
  }

  if (!verifyRequest(body, signature, config.hmacSecret, timestamp, requestIdHeader, HMAC_MAX_AGE_MS)) {
    sendJson(res, 403, { error: "Invalid signature" });
    return;
  }

  if (nonceStore.checkAndMark(requestIdHeader)) {
    sendJson(res, 409, { error: "Request already processed (replay)" });
    return;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    sendJson(res, 400, { error: "Invalid JSON" });
    return;
  }

  const parseResult = bridgeRequestSchema.safeParse(parsed);
  if (!parseResult.success) {
    sendJson(res, 400, { error: "Invalid request", details: parseResult.error.message });
    return;
  }

  const request = parseResult.data;
  let credential: string;

  try {
    credential = await resolveCredential(request.itemId, request.field);
  } catch (err) {
    console.error("[bridge] Vault fetch failed:", err);
    const response: BridgeResponse = {
      requestId: request.requestId,
      success: false,
      error: "Failed to fetch credential from vault",
    };
    sendJson(res, 500, response);
    return;
  }

  try {
    if (request.executor === "exec" && request.execConfig) {
      const result = await executeCommand(
        request.execConfig,
        credential,
        config.commandAllowlist,
        config.maxStdoutBytes,
      );
      const response: BridgeResponse = {
        requestId: request.requestId,
        success: true,
        stdout: result.stdout,
        stderr: result.stderr,
      };
      sendJson(res, 200, response);
    } else if (request.executor === "browser-fill" && request.browserConfig) {
      const result = await executeBrowserFill(
        request.browserConfig,
        credential,
        config.browserAllowedDomains,
        config.browserCdpPort,
      );
      const response: BridgeResponse = {
        requestId: request.requestId,
        success: result.success,
        stdout: result.message,
      };
      sendJson(res, 200, response);
    } else if (request.executor === "api" && request.apiConfig) {
      const result = await executeApiAction(request.apiConfig, credential);
      const isSuccess = result.status >= 200 && result.status < 300;
      const response: BridgeResponse = {
        requestId: request.requestId,
        success: isSuccess,
        stdout: result.body,
        error: isSuccess ? undefined : `HTTP ${result.status}`,
      };
      sendJson(res, 200, response);
    } else {
      sendJson(res, 400, { error: "Missing executor config" });
    }
  } catch (err) {
    console.error("[bridge] Execution failed:", err);
    const message = err instanceof Error ? err.message : "Execution failed";
    const response: BridgeResponse = {
      requestId: request.requestId,
      success: false,
      error: message,
    };
    sendJson(res, 500, response);
  }
}

function startServer(): void {
  const handler = (req: IncomingMessage, res: ServerResponse): void => {
    if (req.url === "/execute" && req.method === "POST") {
      void handleExecute(req, res);
      return;
    }

    sendJson(res, 404, { error: "Not found" });
  };

  const { tlsCert, tlsKey } = config;
  const hasTls = tlsCert !== undefined && tlsKey !== undefined;
  const server = hasTls
    ? createHttpsServer({
        cert: readFileSync(tlsCert),
        key: readFileSync(tlsKey),
      }, handler)
    : createServer(handler);

  const protocol = hasTls ? "https" : "http";

  server.listen(config.port, () => {
    console.error(`[bridge] Listening on ${protocol}://0.0.0.0:${config.port}/execute`);
    if (!hasTls) {
      console.error("[bridge] WARNING: Running without TLS. Configure BRIDGE_TLS_CERT and BRIDGE_TLS_KEY for production.");
    }
  });

  const shutdown = (): void => {
    server.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

startServer();
