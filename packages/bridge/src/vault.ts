import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";
import { minimalEnv } from "./env.js";

const exec = promisify(execFile);

const vaultItemSchema = z.object({
  id: z.string(),
  name: z.string(),
  login: z.object({
    username: z.string().optional(),
    password: z.string().optional(),
    totp: z.string().optional(),
  }).optional(),
  notes: z.string().nullish().transform((v) => v ?? undefined),
}).strip();

export async function fetchCredential(itemId: string, field: string, bwSession: string): Promise<string> {
  const env = minimalEnv({ BW_SESSION: bwSession });

  if (field === "totp") {
    const { stdout } = await exec("bw", [
      "get", "totp", "--", itemId,
    ], { env });
    return stdout.trim();
  }

  const { stdout } = await exec("bw", [
    "get", "item", "--", itemId,
  ], { env });

  const item = vaultItemSchema.parse(JSON.parse(stdout));

  const fieldMap: Record<string, string | undefined> = {
    password: item.login?.password,
    username: item.login?.username,
    notes: item.notes,
  };

  if (!(field in fieldMap)) {
    throw new Error(`Unsupported field: ${field}`);
  }

  const value = fieldMap[field];
  if (value === undefined || value === "") {
    throw new Error(`Field "${field}" is empty or missing on item "${itemId}"`);
  }

  return value;
}
