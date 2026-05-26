import { z } from "zod";

export const vaultItemSchema = z.object({
  id: z.string(),
  name: z.string(),
  login: z.object({
    username: z.string().optional(),
    password: z.string().optional(),
    uris: z.array(z.object({ uri: z.string() })).optional(),
    totp: z.string().optional(),
  }).optional(),
  notes: z.string().nullish().transform((v) => v ?? undefined),
  fields: z.array(z.object({ name: z.string(), value: z.string() })).optional(),
}).strip();
