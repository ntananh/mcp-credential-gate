import { bitwardenApiSchema } from "../schemas/bitwarden-api.js";
import type { VaultProvider, VaultItem, SearchResult } from "../types/vault.js";

interface ApiEnvelope {
  readonly success: boolean;
  readonly message?: string;
  readonly data: unknown;
}

interface ListWrapper {
  readonly data: readonly VaultItem[];
}

interface StringWrapper {
  readonly data: string;
}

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
    const wrapper = await this.request<ListWrapper>(
      `/list/object/items?${params.toString()}`,
    );
    return wrapper.data.map((item) => ({
      id: item.id,
      name: item.name,
      username: item.login?.username,
    }));
  }

  async getItem(idOrName: string): Promise<VaultItem> {
    return this.request<VaultItem>(
      `/object/item/${encodeURIComponent(idOrName)}`,
    );
  }

  async getTotp(idOrName: string): Promise<string> {
    const wrapper = await this.request<StringWrapper>(
      `/object/totp/${encodeURIComponent(idOrName)}`,
    );
    return wrapper.data;
  }

  private async request<T>(path: string): Promise<T> {
    const url = `${this.baseUrl}${path}`;
    const res = await fetch(url);
    const body = (await res.json()) as ApiEnvelope;

    if (!body.success) {
      throw new Error(body.message ?? `bw serve request failed: ${path}`);
    }

    return body.data as T;
  }
}
