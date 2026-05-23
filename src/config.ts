import { appSchema } from "./schemas/app.js";
import type { AppConfig } from "./schemas/app.js";
export type { AppConfig };

function parseIntOrDefault(value: string | undefined, fallback: number): number {
  if (value === undefined) {
    return fallback;
  }
  const parsed = parseInt(value, 10);
  return Number.isNaN(parsed) ? fallback : parsed;
}

export function loadConfig(): AppConfig {
  const timeoutSec = parseIntOrDefault(process.env.APPROVAL_TIMEOUT, 60);

  return appSchema.parse({
    approvalTimeoutMs: timeoutSec * 1000,
    vaultProvider: process.env.VAULT_PROVIDER ?? "bitwarden",
    notificationProvider: process.env.NOTIFICATION_PROVIDER ?? "telegram",
    requireApprovalForSearch: process.env.REQUIRE_APPROVAL_FOR_SEARCH === "true",
    transport: process.env.MCP_TRANSPORT ?? "stdio",
    httpPort: parseIntOrDefault(process.env.MCP_PORT, 3100),
  });
}
