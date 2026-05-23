import { z } from "zod";

export const appSchema = z.object({
  approvalTimeoutMs: z.number().int().positive().default(60_000),
  vaultProvider: z.string().min(1).default("bitwarden"),
  notificationProvider: z.string().min(1).default("telegram"),
  requireApprovalForSearch: z.boolean().default(false),
  transport: z.enum(["stdio", "http"]).default("stdio"),
  httpPort: z.number().int().positive().default(3100),
});

export type AppConfig = z.infer<typeof appSchema>;
