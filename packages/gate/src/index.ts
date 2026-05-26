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
import { deriveRemoteExecTarget, scrubUri } from "./utils.js";

const SEARCH_CACHE_TTL_MS = 30_000;
const SEARCH_CACHE_MAX_SIZE = 1_000;
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_PER_TOOL: Record<string, number> = {
  search_vault: 10,
  get_metadata: 10,
  remote_exec: 5,
  api_action: 10,
  browser_action: 3,
};
const RATE_LIMIT_GLOBAL_MAX = 20;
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
const approval = new ApprovalStateMachine(notifier, config.approvalTimeoutMs);
const bridgeClient = config.bridgeUrl && config.bridgeHmacSecret
  ? new BridgeClient(config.bridgeUrl, config.bridgeHmacSecret, config.bridgeTlsCa)
  : undefined;

function checkRateLimit(tool: string): boolean {
  const now = Date.now();

  // Read both counts before mutating either — prevents partial-increment on global failure.
  const toolMax = RATE_LIMIT_MAX_PER_TOOL[tool] ?? 10;
  const toolKey = `tool:${tool}`;
  const toolEntry = rateCounts.get(toolKey);
  const toolCount = toolEntry && now <= toolEntry.resetAt ? toolEntry.count : 0;
  const toolResetAt = toolEntry && now <= toolEntry.resetAt
    ? toolEntry.resetAt
    : now + RATE_LIMIT_WINDOW_MS;

  const globalEntry = rateCounts.get("global");
  const globalCount = globalEntry && now <= globalEntry.resetAt ? globalEntry.count : 0;
  const globalResetAt = globalEntry && now <= globalEntry.resetAt
    ? globalEntry.resetAt
    : now + RATE_LIMIT_WINDOW_MS;

  if (toolCount >= toolMax || globalCount >= RATE_LIMIT_GLOBAL_MAX) {
    return false;
  }

  // Both limits pass — commit increments atomically.
  rateCounts.set(toolKey, { count: toolCount + 1, resetAt: toolResetAt });
  rateCounts.set("global", { count: globalCount + 1, resetAt: globalResetAt });

  if (toolCount === 0) {
    pruneExpiredRateCounts(now);
  }

  return true;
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
      description: "Search the password vault by keyword. Returns item names and IDs only — no secrets. Call this first to find the item ID before using other tools.",
      inputSchema: {
        query: z.string().describe("Search term to find vault items"),
      },
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
      },
    },
    async ({ query }) => {
      if (!checkRateLimit("search_vault")) {
        return textResult("Rate limit exceeded. Try again later.", true);
      }

      try {
        rejectNullBytes(query, "query");
      } catch {
        return textResult("Invalid input.", true);
      }

      if (config.requireApprovalForSearch) {
        const state = await approval.requestSimpleApproval(`Search vault for: "${sanitizeContext(query)}"`);
        if (state !== "approved") {
          return textResult("Search request denied.", true);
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
        const lines = results.map((r) => `- ${r.name} (ID: ${r.id})`);
        return textResult(`Found ${results.length} item(s):\n${lines.join("\n")}`);
      } catch (err) {
        console.error("[search_vault] Search failed:", err);
        return textResult("Search failed.", true);
      }
    },
  );

  mcpServer.registerTool(
    "get_metadata",
    {
      title: "Get Metadata",
      description: "Get non-secret metadata for a vault item. Returns name or username immediately. Returns URI only after Telegram approval (URIs may contain embedded credentials). Rejects all secret fields — use remote_exec or api_action to act on secrets.",
      inputSchema: {
        itemId: z.string().describe("Item ID from search_vault"),
        field: z.enum(["name", "username", "uri"]).describe("Metadata field to retrieve"),
        context: z.string().optional().describe("Why this metadata is needed (shown in approval for uri)"),
      },
      annotations: {
        readOnlyHint: true,
      },
    },
    async ({ itemId, field, context }) => {
      if (!checkRateLimit("get_metadata")) {
        return textResult("Rate limit exceeded. Try again later.", true);
      }

      try {
        rejectNullBytes(itemId, "itemId");
        if (context) {
          rejectNullBytes(context, "context");
        }
      } catch {
        return textResult("Invalid input.", true);
      }

      if (field === "uri") {
        const state = await approval.requestMetadataApproval(
          itemId,
          "uri",
          context ? sanitizeContext(context) : "Agent requested URI",
        );
        if (state !== "approved") {
          return textResult("Request denied.", true);
        }
      }

      try {
        const item = await vault.getItem(itemId);
        switch (field) {
          case "name":
            return textResult(item.name);
          case "username":
            return textResult(item.login?.username ?? `No username on "${itemId}".`);
          case "uri": {
            const uri = item.login?.uris?.[0]?.uri;
            if (!uri) {
              return textResult(`No URI on "${itemId}".`);
            }
            return textResult(scrubUri(uri));
          }
        }
      } catch (err) {
        console.error("[get_metadata] Vault fetch failed:", err);
        return textResult("Vault lookup failed.", true);
      }
    },
  );

  if (bridgeClient) {
    mcpServer.registerTool(
      "remote_exec",
      {
        title: "Remote Execute",
        description: "Execute a CLI command using a vault credential. The credential is injected as an environment variable and never returned to you — only the command output is returned. Always use search_vault first to find the item ID.",
        inputSchema: {
          itemId: z.string().describe("Item ID from search_vault"),
          field: z.enum(["password", "username"]).default("password").describe("Which credential field to use"),
          context: z.string().describe("Why this command needs the credential. Shown to the user in the Telegram approval."),
          command: z.string().describe("Command to execute (must be in bridge allowlist)"),
          args: z.array(z.string()).default([]).describe("Command arguments. Must include a hostname like user@host."),
          credentialAs: z.enum([
            "SSHPASS", "PGPASSWORD", "MYSQL_PWD", "API_KEY",
            "TOKEN", "AWS_SECRET_ACCESS_KEY", "DATABASE_URL",
          ]).describe("Environment variable name to inject the credential into"),
        },
      },
      async ({ itemId, field, context, command, args, credentialAs }) => {
        if (!checkRateLimit("remote_exec")) {
          return textResult("Rate limit exceeded. Try again later.", true);
        }

        try {
          rejectNullBytes(itemId, "itemId");
          rejectNullBytes(context, "context");
          rejectNullBytes(command, "command");
        } catch {
          return textResult("Invalid input.", true);
        }

        const target = deriveRemoteExecTarget(args);
        if (!target) {
          return textResult(
            "Cannot derive target hostname from args. Include a hostname like user@host.example.com.",
            true,
          );
        }

        const safeContext = sanitizeContext(context);
        const execDetail = `${command} ${args.join(" ")}`.trim();

        const state = await approval.requestExecuteApproval({
          itemName: itemId,
          field,
          tool: "remote_exec",
          target,
          execDetail,
          context: safeContext,
        });

        if (state === "denied") {
          return textResult("Request denied.", true);
        }
        if (state === "timeout") {
          return textResult("Request timed out.", true);
        }

        try {
          const response = await bridgeClient.execute({
            requestId: randomUUID(),
            itemId,
            field,
            executor: "exec",
            execConfig: {
              command,
              args,
              envCredentialKey: credentialAs,
            },
            timestamp: Date.now(),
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
          console.error("[remote_exec] Bridge call failed:", err);
          return textResult("Bridge execution failed.", true);
        }
      },
    );

    mcpServer.registerTool(
      "api_action",
      {
        title: "API Action",
        description: "Make an HTTPS request using a vault credential injected into the Authorization header. The credential is never returned — only the response body. Always use search_vault first to find the item ID.",
        inputSchema: {
          itemId: z.string().describe("Item ID from search_vault"),
          field: z.enum(["password", "username"]).default("password").describe("Which credential field to inject"),
          context: z.string().describe("Why this API call needs the credential. Shown to the user in the Telegram approval."),
          method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]).default("GET").describe("HTTP method"),
          url: z.string().url().describe("Target URL (must be HTTPS)"),
          authHeader: z.string().optional().describe("Authorization header template. Use {{credential}} as placeholder, e.g. 'Bearer {{credential}}'"),
          body: z.string().optional().describe("Request body template. Use {{credential}} as placeholder if needed."),
          contentType: z.string().optional().describe("Content-Type header for requests with a body"),
        },
      },
      async ({ itemId, field, context, method, url, authHeader, body, contentType }) => {
        if (!checkRateLimit("api_action")) {
          return textResult("Rate limit exceeded. Try again later.", true);
        }

        try {
          rejectNullBytes(itemId, "itemId");
          rejectNullBytes(context, "context");
          rejectNullBytes(url, "url");
        } catch {
          return textResult("Invalid input.", true);
        }

        let parsedUrl: URL;
        try {
          parsedUrl = new URL(url);
        } catch {
          return textResult("Invalid URL.", true);
        }

        if (parsedUrl.protocol !== "https:") {
          return textResult("api_action requires HTTPS. Plain HTTP is not allowed.", true);
        }

        const target = parsedUrl.hostname;
        const safeContext = sanitizeContext(context);
        const execDetail = `${method} ${url}`;

        const state = await approval.requestExecuteApproval({
          itemName: itemId,
          field,
          tool: "api_action",
          target,
          execDetail,
          context: safeContext,
        });

        if (state === "denied") {
          return textResult("Request denied.", true);
        }
        if (state === "timeout") {
          return textResult("Request timed out.", true);
        }

        try {
          const response = await bridgeClient.execute({
            requestId: randomUUID(),
            itemId,
            field,
            executor: "api",
            apiConfig: {
              method,
              url,
              authHeader,
              body,
              contentType,
            },
            timestamp: Date.now(),
          });

          if (!response.success) {
            return textResult(response.error ?? "API call failed.", true);
          }

          return textResult(response.stdout ?? "Success.");
        } catch (err) {
          console.error("[api_action] Bridge call failed:", err);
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
