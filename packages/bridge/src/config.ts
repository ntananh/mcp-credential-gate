import { bridgeConfigSchema } from "./schemas.js";
import type { BridgeConfig } from "./schemas.js";
export type { BridgeConfig };

export function loadBridgeConfig(): BridgeConfig {
  return bridgeConfigSchema.parse({
    port: parseInt(process.env.BRIDGE_PORT ?? "3200", 10) || 3200,
    tlsCert: process.env.BRIDGE_TLS_CERT,
    tlsKey: process.env.BRIDGE_TLS_KEY,
    hmacSecret: process.env.BRIDGE_HMAC_SECRET ?? "",
    allowedIps: (process.env.BRIDGE_ALLOWED_IPS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
    commandAllowlist: (process.env.BRIDGE_COMMAND_ALLOWLIST ?? "").split(",").map((s) => s.trim()).filter(Boolean),
    browserAllowedDomains: (process.env.BRIDGE_BROWSER_ALLOWED_DOMAINS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
    browserCdpPort: parseInt(process.env.BRIDGE_BROWSER_CDP_PORT ?? "9222", 10) || 9222,
    maxStdoutBytes: parseInt(process.env.BRIDGE_MAX_STDOUT_BYTES ?? "1048576", 10) || 1_048_576,
    vaultProvider: process.env.VAULT_PROVIDER ?? "bitwarden",
    bwSession: process.env.BW_SESSION,
  });
}
