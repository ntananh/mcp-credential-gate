import { z } from "zod";

export const appSchema = z.object({
  approvalTimeoutMs: z.number().int().min(10_000).default(60_000),
  vaultProvider: z.string().min(1).default("bitwarden"),
  notificationProvider: z.string().min(1).default("telegram"),
  requireApprovalForSearch: z.boolean().default(false),
  transport: z.enum(["stdio", "http"]).default("stdio"),
  httpPort: z.number().int().positive().default(3100),
  httpHost: z.string().default("127.0.0.1"),
  bearerToken: z.string().optional(),
  disableGetCredential: z.boolean().default(false),
  telegramAllowedUserIds: z.array(z.number().int()).default([]),
  bridgeUrl: z.string().url().optional(),
  bridgeHmacSecret: z.string().min(32).optional(),
  bridgeTlsCa: z.string().optional(),
}).refine(
  (data) => data.transport !== "http" || data.bearerToken !== undefined,
  { message: "BEARER_TOKEN is required when transport is http", path: ["bearerToken"] },
);

export type AppConfig = z.infer<typeof appSchema>;
