import { z } from "zod";
import { bitwardenApiSchema } from "../schemas/bitwarden-api.js";
import { vaultItemSchema } from "../schemas/vault-item.js";
import type { VaultProvider, VaultItem, SearchResult } from "../types/vault.js";

const apiEnvelopeSchema = z.object({
  success: z.boolean(),
  message: z.string().optional(),
  data: z.unknown(),
});

export class BitwardenApiProvider implements VaultProvider {
  private readonly baseUrl: string;

  private constructor(baseUrl: string) {
    this.baseUrl = baseUrl;
  }

  static fromEnv(): BitwardenApiProvider {
    const { baseUrl } = bitwardenApiSchema.parse({
      baseUrl: process.env.BW_SERVE_URL ?? "http://localhost:8087",
    });
    return new BitwardenApiProvider(baseUrl);
  }

  async search(query: string): Promise<SearchResult[]> {
    const params = new URLSearchParams({ search: query });
    const data = await this.request(`/list/object/items?${params.toString()}`);
    const wrapper = z.object({ data: z.array(vaultItemSchema) }).parse(data);
    return wrapper.data.map((item) => ({
      id: item.id,
      name: item.name,
      username: item.login?.username,
    }));
  }

  async getItem(idOrName: string): Promise<VaultItem> {
    const data = await this.request(`/object/item/${encodeURIComponent(idOrName)}`);
    return vaultItemSchema.parse(data);
  }

  async getTotp(idOrName: string): Promise<string> {
    const data = await this.request(`/object/totp/${encodeURIComponent(idOrName)}`);
    const wrapper = z.object({ data: z.string() }).parse(data);
    return wrapper.data;
  }

  private async request(path: string): Promise<unknown> {
    const url = `${this.baseUrl}${path}`;
    const res = await fetch(url);
    const body = apiEnvelopeSchema.parse(await res.json());

    if (!body.success) {
      throw new Error(body.message ?? "bw serve request failed");
    }

    return body.data;
  }
}
