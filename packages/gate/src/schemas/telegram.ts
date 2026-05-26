import { z } from "zod";

export const telegramSchema = z.object({
  botToken: z.string().min(1),
  chatId: z.string().min(1),
  allowedUserIds: z.array(z.number().int()).default([]),
});

export type TelegramConfig = z.infer<typeof telegramSchema>;
