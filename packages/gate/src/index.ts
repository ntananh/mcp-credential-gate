#!/usr/bin/env node

import { randomUUID } from "node:crypto";
import { timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { createServer } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { loadConfig } from "./config.js";
import { ApprovalStateMachine } from "./approval.js";
import { BitwardenProvider } from "./providers/bitwarden.js";
import { BitwardenApiProvider } from "./providers/bitwarden-api.js";
import { TelegramProvider } from "./providers/telegram.js";
import type { VaultProvider, SearchResult } from "./types/vault.js";
import type { NotificationProvider } from "./types/notification.js";
import { TtlCache } from "./cache.js";
import { rejectNullBytes, sanitizeContext } from "./sanitize.js";
import { BridgeClient } from "./bridge-client.js";

const SEARCH_CACHE_TTL_MS = 30_000;
const SEARCH_CACHE_MAX_SIZE = 1_000;
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX = 10;
const MAX_SESSIONS = 100;
const raw: unknown = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf-8"));
const pkg = z.object({ name: z.string(), version: z.string() }).parse(raw);

function textResult(text: string, isError = false): { content: { type: "text"; text: string }[]; isError?: boolean } {
  return {
    content: [{ type: "text" as const, text }],
    ...(isError && { isError: true }),
  };
}

function createVaultProvider(name: string): VaultProvider {
  switch (name) {
    case "bitwarden":
      return BitwardenProvider.fromEnv();
    case "bitwarden-api":
      return BitwardenApiProvider.fromEnv();
    default:
      throw new Error(`Unknown vault provider: "${name}". Supported: bitwarden, bitwarden-api`);
  }
}

function createNotificationProvider(name: string, allowedUserIds: number[]): NotificationProvider {
  switch (name) {
    case "telegram":
      return TelegramProvider.fromEnv(allowedUserIds);
    default:
      throw new Error(`Unknown notification provider: "${name}". Supported: telegram`);
  }
}

const config = loadConfig();
const vault = createVaultProvider(config.vaultProvider);
const notifier = createNotificationProvider(config.notificationProvider, config.telegramAllowedUserIds);
const searchCache = new TtlCache<string, SearchResult[]>(SEARCH_CACHE_TTL_MS, SEARCH_CACHE_MAX_SIZE);
const rateCounts = new Map<string, { count: number; resetAt: number }>();
const sessionIps = new Map<string, string>();
const approval = new ApprovalStateMachine(
  notifier,
  vault,
  config.approvalTimeoutMs,
);
const bridgeClient = config.bridgeUrl && config.bridgeHmacSecret
  ? new BridgeClient(config.bridgeUrl, config.bridgeHmacSecret, config.bridgeTlsCa)
  : undefined;

function checkRateLimit(key: string): boolean {
  const now = Date.now();
  const entry = rateCounts.get(key);

  if (!entry || now > entry.resetAt) {
    rateCounts.set(key, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    pruneExpiredRateCounts(now);
    return true;
  }

  entry.count += 1;
  return entry.count <= RATE_LIMIT_MAX;
}

function pruneExpiredRateCounts(now: number): void {
  for (const [k, v] of rateCounts) {
    if (now > v.resetAt) {
      rateCounts.delete(k);
    }
  }
}

function registerTools(mcpServer: McpServer): void {
  mcpServer.registerTool(
    "search_vault",
    {
      title: "Search Vault",
      description: "Search the password vault for items by keyword. Returns item names, IDs, and usernames only — no secrets are returned. Always search first before calling get_credential to find the correct item ID.",
      inputSchema: {
        query: z.string().describe("Search term to find vault items"),
      },
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
      },
    },
    async ({ query }) => {
      try {
        rejectNullBytes(query, "query");
      } catch {
        return textResult("Invalid input.", true);
      }

      if (config.requireApprovalForSearch) {
        const state = await approval.requestApproval(`Search vault for: "${query}"`);
        if (state === "denied") {
          return textResult("Search request denied.", true);
        }
        if (state === "timeout") {
          return textResult("Search request timed out.", true);
        }
      }

      try {
        const cached = searchCache.get(query);
        const results = cached ?? await vault.search(query);
        if (cached === undefined) {
          searchCache.set(query, results);
        }
        if (results.length === 0) {
          return textResult(`No items found for "${query}".`);
        }

        const lines = results.map(
          (r) => `- ${r.name} (ID: ${r.id})${r.username ? ` [${r.username}]` : ""}`,
        );
        return textResult(`Found ${results.length} item(s):\n${lines.join("\n")}`);
      } catch (err) {
        console.error("[search_vault] Search failed:", err);
        return textResult("Search failed.", true);
      }
    },
  );

  if (!config.disableGetCredential) {
    mcpServer.registerTool(
      "get_credential",
      {
        title: "Get Credential (Deprecated)",
        description: "DEPRECATED: Prefer execute_with_credential for better security. Request a credential from the password vault. Sends a Telegram notification for user approval and waits for a response. Use search_vault first to find the item ID. Provide a clear context explaining why the credential is needed — the user sees this in the approval notification.",
        inputSchema: {
          name: z.string().describe("Item name or ID from search_vault results"),
          context: z.string().describe("Clear explanation of why this credential is needed (e.g., 'Deploying app to staging server'). Shown to user in approval notification."),
          field: z
            .enum(["password", "username", "totp", "notes", "uri", "all"])
            .default("password")
            .describe("Which field to return"),
        },
        annotations: {
          readOnlyHint: true,
        },
      },
      async ({ name, context, field }) => {
        if (!checkRateLimit("global")) {
          return textResult("Rate limit exceeded. Try again later.", true);
        }

        const result = await approval.requestCredential(name, context, field);

        if (result.error) {
          return textResult(result.error, true);
        }

        return textResult(result.data ?? "");
      },
    );
  }

  if (bridgeClient) {
    const fillStepSchema = z.object({
      selector: z.string().describe("CSS selector for the element"),
      action: z.enum(["fill", "click", "submit"]).describe("Action to perform"),
      credentialField: z.string().optional().describe("Which credential field to use for fill (e.g., 'password', 'username')"),
    });

    mcpServer.registerTool(
      "execute_with_credential",
      {
        title: "Execute with Credential",
        description: "Execute a command or fill a browser form using a vault credential. The credential is never returned — only the command output or execution result. Use search_vault first to find the item ID.",
        inputSchema: {
          name: z.string().describe("Item name or ID from search_vault results"),
          context: z.string().describe("Why this credential is needed. Shown to user in approval notification."),
          field: z.enum(["password", "username", "totp"]).default("password").describe("Which credential field to use"),
          executor: z.enum(["exec", "browser-fill"]).describe("Execution method"),
          command: z.string().optional().describe("Command to execute (exec only)"),
          args: z.array(z.string()).optional().describe("Command arguments (exec only)"),
          stdinCredential: z.boolean().optional().describe("Pipe credential to stdin (exec only)"),
          envCredentialKey: z.string().optional().describe("Env var name for credential (exec only)"),
          url: z.string().optional().describe("Target URL (browser-fill only)"),
          steps: z.array(fillStepSchema).optional().describe("Fill steps (browser-fill only)"),
        },
      },
      async ({ name, context, field, executor, command, args, stdinCredential, envCredentialKey, url, steps }) => {
        if (!checkRateLimit("global")) {
          return textResult("Rate limit exceeded. Try again later.", true);
        }

        try {
          rejectNullBytes(name, "name");
          rejectNullBytes(context, "context");
        } catch {
          return textResult("Invalid input.", true);
        }

        const safeContext = sanitizeContext(context);
        const execDetail = executor === "exec"
          ? `Command: ${command ?? "?"} ${(args ?? []).join(" ")}`
          : `URL: ${url ?? "?"}`;
        const approvalContext = `${safeContext}\n\nExecutor: ${executor}\n${execDetail}`;

        const approvalState = await approval.requestExecuteApproval(name, approvalContext, field);
        if (approvalState === "denied") {
          return textResult("Request denied.", true);
        }
        if (approvalState === "timeout") {
          return textResult("Request timed out.", true);
        }

        const requestId = randomUUID();
        const timestamp = Date.now();

        try {
          const response = await bridgeClient.execute({
            requestId,
            itemId: name,
            field,
            executor,
            execConfig: executor === "exec" ? {
              command: command ?? "",
              args: args ?? [],
              stdinCredential,
              envCredentialKey,
            } : undefined,
            browserConfig: executor === "browser-fill" ? {
              url: url ?? "",
              steps: (steps ?? []).map((s) => ({
                selector: s.selector,
                action: s.action,
                credentialField: s.credentialField,
              })),
            } : undefined,
            timestamp,
          });

          if (!response.success) {
            return textResult(response.error ?? "Execution failed.", true);
          }

          const parts: string[] = [];
          if (response.stdout) {
            parts.push(response.stdout);
          }
          if (response.stderr) {
            parts.push(`[stderr] ${response.stderr}`);
          }
          return textResult(parts.join("\n") || "Executed successfully.");
        } catch (err) {
          console.error("[execute_with_credential] Bridge call failed:", err);
          return textResult("Bridge execution failed.", true);
        }
      },
    );
  }
}

function createMcpServer(): McpServer {
  const mcpServer = new McpServer({
    name: pkg.name,
    version: pkg.version,
  });
  registerTools(mcpServer);
  return mcpServer;
}

async function startStdio(): Promise<void> {
  const transport = new StdioServerTransport();
  await createMcpServer().connect(transport);
}

function verifyBearer(req: IncomingMessage): boolean {
  if (!config.bearerToken) {
    return true;
  }
  const header = req.headers.authorization ?? "";
  const expected = `Bearer ${config.bearerToken}`;
  if (Buffer.byteLength(header) !== Buffer.byteLength(expected)) {
    return false;
  }
  return timingSafeEqual(Buffer.from(header), Buffer.from(expected));
}

function startHttp(): void {
  const transports = new Map<string, StreamableHTTPServerTransport>();

  const httpServer = createServer((req, res) => {
    if (!verifyBearer(req)) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Unauthorized" }));
      return;
    }

    if (req.url === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "ok" }));
      return;
    }

    if (req.url !== "/mcp") {
      res.writeHead(404);
      res.end();
      return;
    }

    if (req.method === "POST") {
      const contentType = req.headers["content-type"] ?? "";
      if (!contentType.includes("application/json")) {
        res.writeHead(415, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Content-Type must be application/json" }));
        return;
      }
    }

    const sessionId = req.headers["mcp-session-id"] as string | undefined;
    const clientIp = req.socket.remoteAddress ?? "";

    if (sessionId) {
      const boundIp = sessionIps.get(sessionId);
      if (boundIp && boundIp !== clientIp) {
        res.writeHead(403, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Session bound to different IP" }));
        return;
      }

      const existing = transports.get(sessionId);
      if (existing) {
        void existing.handleRequest(req, res);
        return;
      }

      if (req.method !== "POST") {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Session not found" }));
        return;
      }
    }

    if (req.method === "POST") {
      if (transports.size >= MAX_SESSIONS) {
        res.writeHead(503, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Too many active sessions" }));
        return;
      }

      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (id) => {
          console.error(`[http] Session created: ${id.slice(0, 8)}`);
          transports.set(id, transport);
          sessionIps.set(id, clientIp);
        },
      });

      transport.onclose = () => {
        const id = transport.sessionId;
        if (id) {
          console.error(`[http] Session closed: ${id.slice(0, 8)}`);
          transports.delete(id);
          sessionIps.delete(id);
        }
      };

      createMcpServer().connect(transport).then(
        () => transport.handleRequest(req, res),
        (err: unknown) => {
          console.error("[http] Failed to initialize session:", err);
          if (!res.headersSent) {
            res.writeHead(500, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "Failed to initialize MCP session" }));
          }
        },
      );
      return;
    }

    res.writeHead(400, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "No valid session. Send an initialize request first." }));
  });

  httpServer.listen(config.httpPort, config.httpHost, () => {
    console.error(`[http] MCP server listening on http://${config.httpHost}:${config.httpPort}/mcp`);
  });
}

async function main(): Promise<void> {
  console.error(`[credential-gate] Starting with transport=${config.transport}, vault=${config.vaultProvider}, notifier=${config.notificationProvider}`);
  await notifier.start();
  console.error("[credential-gate] Notification provider started");

  if (config.transport === "http") {
    startHttp();
  } else {
    await startStdio();
    console.error("[credential-gate] Stdio transport connected");
  }

  const shutdown = (): void => {
    approval.cleanup();
    notifier.stop();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err: unknown) => {
  console.error("Fatal:", err);
  process.exit(1);
});
