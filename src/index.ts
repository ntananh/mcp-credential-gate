#!/usr/bin/env node

import { readFileSync } from "node:fs";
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
import type { VaultProvider } from "./types/vault.js";
import type { SearchResult } from "./types/vault.js";
import type { NotificationProvider } from "./types/notification.js";
import { TtlCache } from "./cache.js";

const SEARCH_CACHE_TTL_MS = 30_000;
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

function createNotificationProvider(name: string): NotificationProvider {
  switch (name) {
    case "telegram":
      return TelegramProvider.fromEnv();
    default:
      throw new Error(`Unknown notification provider: "${name}". Supported: telegram`);
  }
}

const config = loadConfig();
const vault = createVaultProvider(config.vaultProvider);
const notifier = createNotificationProvider(config.notificationProvider);
const searchCache = new TtlCache<string, SearchResult[]>(SEARCH_CACHE_TTL_MS);
const approval = new ApprovalStateMachine(
  notifier,
  vault,
  config.approvalTimeoutMs,
);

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
        const message = err instanceof Error ? err.message : String(err);
        return textResult(`Search failed: ${message}`, true);
      }
    },
  );

  mcpServer.registerTool(
    "get_credential",
    {
      title: "Get Credential",
      description: "Request a credential from the password vault. Sends a Telegram notification for user approval and waits for a response. Use search_vault first to find the item ID. Provide a clear context explaining why the credential is needed — the user sees this in the approval notification.",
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
      const result = await approval.requestCredential(name, context, field);

      if (result.error) {
        return textResult(result.error, true);
      }

      return textResult(result.data ?? "");
    },
  );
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

function startHttp(): void {
  const transports = new Map<string, StreamableHTTPServerTransport>();

  const httpServer = createServer((req, res) => {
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

    const sessionId = req.headers["mcp-session-id"] as string | undefined;

    if (sessionId) {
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
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => crypto.randomUUID(),
        onsessioninitialized: (id) => {
          console.error(`[http] Session created: ${id}`);
          transports.set(id, transport);
        },
      });

      transport.onclose = () => {
        const id = transport.sessionId;
        if (id) {
          console.error(`[http] Session closed: ${id}`);
          transports.delete(id);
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

  httpServer.listen(config.httpPort, () => {
    console.error(`[http] MCP server listening on http://0.0.0.0:${config.httpPort}/mcp`);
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
