export interface VaultItem {
  readonly id: string;
  readonly name: string;
  readonly login?: {
    readonly username?: string;
    readonly password?: string;
    readonly uris?: ReadonlyArray<{ readonly uri: string }>;
    readonly totp?: string;
  };
  readonly notes?: string;
  readonly fields?: ReadonlyArray<{ readonly name: string; readonly value: string }>;
}

export interface SearchResult {
  readonly id: string;
  readonly name: string;
  readonly username?: string;
}

export interface VaultProvider {
  search(query: string): Promise<SearchResult[]>;
  getItem(idOrName: string): Promise<VaultItem>;
  getTotp(idOrName: string): Promise<string>;
}
