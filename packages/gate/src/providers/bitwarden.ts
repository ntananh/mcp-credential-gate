import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";
import { sessionSchema, apikeySchema } from "../schemas/bitwarden.js";
import type { BitwardenConfig } from "../schemas/bitwarden.js";
import { vaultItemSchema } from "../schemas/vault-item.js";
import type { VaultProvider, VaultItem, SearchResult } from "../types/vault.js";

const exec = promisify(execFile);

function minimalEnv(extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  if (process.env.PATH) {
    env.PATH = process.env.PATH;
  }
  if (process.env.HOME) {
    env.HOME = process.env.HOME;
  }
  if (process.env.LANG) {
    env.LANG = process.env.LANG;
  }
  return { ...env, ...extra };
}

export class BitwardenProvider implements VaultProvider {
  private readonly config: BitwardenConfig;
  private queue: Promise<unknown> = Promise.resolve();

  private constructor(config: BitwardenConfig) {
    this.config = config;
  }

  static fromEnv(): BitwardenProvider {
    const authMode = process.env.BW_AUTH_MODE ?? "session";

    if (authMode === "apikey") {
      return new BitwardenProvider(apikeySchema.parse({
        authMode,
        bwClientId: process.env.BW_CLIENTID ?? "",
        bwClientSecret: process.env.BW_CLIENTSECRET ?? "",
        bwPassword: process.env.BW_PASSWORD ?? "",
      }));
    }

    return new BitwardenProvider(sessionSchema.parse({
      authMode,
      bwSession: process.env.BW_SESSION ?? "",
    }));
  }

  async search(query: string): Promise<SearchResult[]> {
    return this.withSession(async (session) => {
      const { stdout } = await exec("bw", [
        "list", "items", "--session", session, "--search", query, "--",
      ], { env: minimalEnv() });

      const items = z.array(vaultItemSchema).parse(JSON.parse(stdout));
      return items.map((item) => ({
        id: item.id,
        name: item.name,
        username: item.login?.username,
      }));
    });
  }

  async getItem(idOrName: string): Promise<VaultItem> {
    return this.withSession(async (session) => {
      const { stdout } = await exec("bw", [
        "get", "item", "--session", session, "--", idOrName,
      ], { env: minimalEnv() });

      return vaultItemSchema.parse(JSON.parse(stdout));
    });
  }

  async getTotp(idOrName: string): Promise<string> {
    return this.withSession(async (session) => {
      const { stdout } = await exec("bw", [
        "get", "totp", "--session", session, "--", idOrName,
      ], { env: minimalEnv() });
      return stdout.trim();
    });
  }

  private async withSession<T>(fn: (session: string) => Promise<T>): Promise<T> {
    if (this.config.authMode === "session") {
      return fn(this.config.bwSession);
    }

    const task = this.queue.then(async () => {
      const session = await this.login();
      try {
        return await fn(session);
      } finally {
        await this.logout();
      }
    });
    // Swallow rejections on the queue chain so a failed task doesn't block subsequent ones
    this.queue = task.catch(() => {});
    return task;
  }

  private async login(): Promise<string> {
    if (this.config.authMode !== "apikey") {
      throw new Error("login() requires apikey auth mode");
    }

    await exec("bw", ["login", "--apikey"], {
      env: minimalEnv({
        BW_CLIENTID: this.config.bwClientId,
        BW_CLIENTSECRET: this.config.bwClientSecret,
      }),
    }).catch((err: unknown) => {
      if (
        err instanceof Error
        && "stderr" in err
        && String(err.stderr).includes("You are already logged in")
      ) {
        return;
      }
      throw err;
    });

    const { stdout } = await exec("bw", ["unlock", "--passwordenv", "BW_PASSWORD"], {
      env: minimalEnv({ BW_PASSWORD: this.config.bwPassword }),
    });

    const match = stdout.match(/BW_SESSION="([^"]+)"/);
    if (!match) {
      throw new Error("Failed to extract BW_SESSION from unlock output");
    }
    return match[1];
  }

  private async logout(): Promise<void> {
    await exec("bw", ["logout"], { env: minimalEnv() }).catch(() => {});
  }
}
