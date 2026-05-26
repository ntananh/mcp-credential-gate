import { z } from "zod";

export const fillStepSchema = z.object({
  selector: z.string().min(1),
  action: z.enum(["fill", "click", "submit"]),
  credentialField: z.string().optional(),
});

export const execConfigSchema = z.object({
  command: z.string().min(1),
  args: z.array(z.string()).default([]),
  stdinCredential: z.boolean().optional(),
  envCredentialKey: z.string().optional(),
  timeoutMs: z.number().int().positive().optional(),
});

export const browserConfigSchema = z.object({
  url: z.string().url(),
  steps: z.array(fillStepSchema).min(1),
});

export const bridgeRequestSchema = z.object({
  requestId: z.string().uuid(),
  itemId: z.string().min(1),
  field: z.string().min(1),
  executor: z.enum(["exec", "browser-fill"]),
  execConfig: execConfigSchema.optional(),
  browserConfig: browserConfigSchema.optional(),
  timestamp: z.number().int().positive(),
}).refine(
  (data) => {
    if (data.executor === "exec") {
      return data.execConfig !== undefined;
    }
    return data.browserConfig !== undefined;
  },
  { message: "execConfig required for exec executor, browserConfig required for browser-fill" },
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
