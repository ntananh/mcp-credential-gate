import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NonceStore } from "../../src/nonce-store.js";

describe("NonceStore", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("reports unused nonce as not used", () => {
    const store = new NonceStore(300_000);
    expect(store.hasBeenUsed("abc")).toBe(false);
  });

  it("reports used nonce as used", () => {
    const store = new NonceStore(300_000);
    store.markUsed("abc");
    expect(store.hasBeenUsed("abc")).toBe(true);
  });

  it("evicts stale nonces after maxAge", () => {
    const store = new NonceStore(300_000);
    store.markUsed("abc");

    vi.advanceTimersByTime(300_001);
    expect(store.hasBeenUsed("abc")).toBe(false);
  });

  it("keeps nonces within maxAge", () => {
    const store = new NonceStore(300_000);
    store.markUsed("abc");

    vi.advanceTimersByTime(200_000);
    expect(store.hasBeenUsed("abc")).toBe(true);
  });
});
