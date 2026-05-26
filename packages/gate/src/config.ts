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

function parseIntList(value: string | undefined): number[] {
  if (!value) {
    return [];
  }
  return value.split(",").map((s) => parseInt(s.trim(), 10)).filter((n) => !Number.isNaN(n));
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
    httpHost: process.env.HTTP_HOST ?? "127.0.0.1",
    bearerToken: process.env.BEARER_TOKEN,
    disableGetCredential: process.env.DISABLE_GET_CREDENTIAL === "true",
    telegramAllowedUserIds: parseIntList(process.env.TELEGRAM_ALLOWED_USER_IDS),
    bridgeUrl: process.env.BRIDGE_URL,
    bridgeHmacSecret: process.env.BRIDGE_HMAC_SECRET,
    bridgeTlsCa: process.env.BRIDGE_TLS_CA,
  });
}
