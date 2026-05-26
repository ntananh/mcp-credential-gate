import { z } from "zod";

export const bitwardenApiSchema = z.object({
  baseUrl: z.string().url().refine(
    (url) => {
      const parsed = new URL(url);
      if (parsed.protocol === "https:") {
        return true;
      }
      return parsed.protocol === "http:" && ["localhost", "127.0.0.1"].includes(parsed.hostname);
    },
    { message: "BW_SERVE_URL must be https:// or http://localhost/127.0.0.1" },
  ),
});

export type BitwardenApiConfig = z.infer<typeof bitwardenApiSchema>;
