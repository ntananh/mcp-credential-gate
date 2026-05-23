import { appSchema } from "./schemas/app.js";
import type { AppConfig } from "./schemas/app.js";

export type { AppConfig } from "./schemas/app.js";

export function loadConfig(): AppConfig {
  const timeoutSec = parseInt(process.env.APPROVAL_TIMEOUT ?? "60", 10);

  return appSchema.parse({
    approvalTimeoutMs: timeoutSec * 1000,
    vaultProvider: process.env.VAULT_PROVIDER ?? "bitwarden",
    notificationProvider: process.env.NOTIFICATION_PROVIDER ?? "telegram",
    requireApprovalForSearch: process.env.REQUIRE_APPROVAL_FOR_SEARCH === "true",
    transport: process.env.MCP_TRANSPORT ?? "stdio",
    httpPort: parseInt(process.env.MCP_PORT ?? "3100", 10),
  });
}
