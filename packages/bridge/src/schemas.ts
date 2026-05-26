import { z } from "zod";
import { ALLOWED_CREDENTIAL_ENV_VARS } from "./constants.js";

export const fillStepSchema = z.object({
  selector: z.string().min(1),
  action: z.enum(["fill", "click", "submit"]),
  credentialField: z.string().optional(),
});

export const execConfigSchema = z.object({
  command: z.string().min(1),
  args: z.array(z.string()).default([]),
  stdinCredential: z.boolean().optional(),
  envCredentialKey: z.string().refine(
    (v) => ALLOWED_CREDENTIAL_ENV_VARS.has(v),
    (v) => ({ message: `"${v}" not in allowed env var list: ${[...ALLOWED_CREDENTIAL_ENV_VARS].join(", ")}` }),
  ).optional(),
  timeoutMs: z.number().int().positive().optional(),
});

function isHttpsUrl(u: string): boolean {
  try {
    return new URL(u).protocol === "https:";
  } catch {
    return false;
  }
}

export const browserConfigSchema = z.object({
  url: z.string().url().refine(isHttpsUrl, { message: "browser_action requires HTTPS" }),
  steps: z.array(fillStepSchema).min(1),
});

export const apiConfigSchema = z.object({
  method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
  url: z.string().url().refine(isHttpsUrl, { message: "api_action requires HTTPS" }),
  authHeader: z.string().optional(),
  body: z.string().optional(),
  contentType: z.string().optional(),
});

export const bridgeRequestSchema = z.object({
  requestId: z.string().uuid(),
  itemId: z.string().min(1),
  field: z.string().min(1),
  executor: z.enum(["exec", "browser-fill", "api"]),
  execConfig: execConfigSchema.optional(),
  browserConfig: browserConfigSchema.optional(),
  apiConfig: apiConfigSchema.optional(),
  timestamp: z.number().int().positive(),
}).refine(
  (data) => {
    if (data.executor === "exec") return data.execConfig !== undefined;
    if (data.executor === "browser-fill") return data.browserConfig !== undefined;
    if (data.executor === "api") return data.apiConfig !== undefined;
    return false;
  },
  { message: "Executor config missing for the specified executor type" },
);

export const bridgeResponseSchema = z.object({
  requestId: z.string().uuid(),
  success: z.boolean(),
  stdout: z.string().optional(),
  stderr: z.string().optional(),
  error: z.string().optional(),
});

export const bridgeConfigSchema = z.object({
  port: z.number().int().positive().default(3200),
  tlsCert: z.string().optional(),
  tlsKey: z.string().optional(),
  hmacSecret: z.string().min(32),
  allowedIps: z.array(z.string().min(1)),
  commandAllowlist: z.array(z.string().min(1)),
  browserAllowedDomains: z.array(z.string().min(1)).default([]),
  browserCdpPort: z.number().int().positive().default(9222),
  maxStdoutBytes: z.number().int().positive().default(1_048_576),
  vaultProvider: z.string().min(1).default("bitwarden"),
  bwSession: z.string().min(1).optional(),
});

export type BridgeConfig = z.infer<typeof bridgeConfigSchema>;
