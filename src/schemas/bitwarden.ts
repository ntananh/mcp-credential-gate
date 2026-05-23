import { z } from "zod";

export const sessionSchema = z.object({
  authMode: z.literal("session"),
  bwSession: z.string().min(1),
});

export const apikeySchema = z.object({
  authMode: z.literal("apikey"),
  bwClientId: z.string().min(1),
  bwClientSecret: z.string().min(1),
  bwPassword: z.string().min(1),
});

export type SessionConfig = z.infer<typeof sessionSchema>;
export type ApikeyConfig = z.infer<typeof apikeySchema>;
export type BitwardenConfig = SessionConfig | ApikeyConfig;
