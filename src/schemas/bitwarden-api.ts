import { z } from "zod";

export const bitwardenApiSchema = z.object({
  baseUrl: z.string().url(),
});

export type BitwardenApiConfig = z.infer<typeof bitwardenApiSchema>;
