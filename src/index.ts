#!/usr/bin/env node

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

const SEARCH_CACHE_TTL_MS = 30_000;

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

const server = new McpServer({
  name: "mcp-credential-gate",
  version: "0.1.0",
});

server.registerTool(
  "search_vault",
  {
    title: "Search Vault",
    description: "Search the vault for items. Returns names and IDs only, no secrets. May require approval depending on server configuration.",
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

server.registerTool(
  "get_credential",
  {
    title: "Get Credential",
    description: "Request a credential from the vault. Sends a notification for user approval before returning the credential.",
    inputSchema: {
      name: z.string().describe("Item name or ID to retrieve"),
      context: z.string().describe("Why this credential is needed (shown in approval request)"),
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

async function startStdio(): Promise<void> {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

async function startHttp(): Promise<void> {
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: () => crypto.randomUUID(),
  });

  const httpServer = createServer((req, res) => {
    if (req.url === "/mcp") {
      void transport.handleRequest(req, res);
      return;
    }

    if (req.url === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "ok" }));
      return;
    }

    res.writeHead(404);
    res.end();
  });

  await server.connect(transport);

  httpServer.listen(config.httpPort, () => {
    console.error(`MCP server listening on http://0.0.0.0:${config.httpPort}/mcp`);
  });
}

async function main(): Promise<void> {
  console.error(`[credential-gate] Starting with transport=${config.transport}, vault=${config.vaultProvider}, notifier=${config.notificationProvider}`);
  await notifier.start();
  console.error("[credential-gate] Notification provider started");

  if (config.transport === "http") {
    await startHttp();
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
