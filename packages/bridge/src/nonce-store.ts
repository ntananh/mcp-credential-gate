export class NonceStore {
  private readonly seen = new Map<string, number>();
  private readonly maxAgeMs: number;

  constructor(maxAgeMs: number) {
    this.maxAgeMs = maxAgeMs;
  }

  hasBeenUsed(nonce: string): boolean {
    this.evictStale();
    return this.seen.has(nonce);
  }

  markUsed(nonce: string): void {
    this.seen.set(nonce, Date.now());
  }

  checkAndMark(nonce: string): boolean {
    this.evictStale();
    if (this.seen.has(nonce)) {
      return true;
    }
    this.seen.set(nonce, Date.now());
    return false;
  }

  private evictStale(): void {
    const cutoff = Date.now() - this.maxAgeMs;
    for (const [nonce, timestamp] of this.seen) {
      if (timestamp < cutoff) {
        this.seen.delete(nonce);
      }
    }
  }
}
