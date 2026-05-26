import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { TtlCache } from "../../src/cache.js";

describe("TtlCache", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns undefined for missing keys", () => {
    const cache = new TtlCache<string, string>(1000);
    expect(cache.get("missing")).toBeUndefined();
  });

  it("stores and retrieves a value", () => {
    const cache = new TtlCache<string, number>(1000);
    cache.set("key", 42);
    expect(cache.get("key")).toBe(42);
  });

  it("evicts entries after TTL expires", () => {
    const cache = new TtlCache<string, string>(500);
    cache.set("key", "value");

    vi.advanceTimersByTime(499);
    expect(cache.get("key")).toBe("value");

    vi.advanceTimersByTime(2);
    expect(cache.get("key")).toBeUndefined();
  });

  it("overwrites existing entries with a fresh TTL", () => {
    const cache = new TtlCache<string, string>(500);
    cache.set("key", "first");

    vi.advanceTimersByTime(400);
    cache.set("key", "second");

    vi.advanceTimersByTime(400);
    expect(cache.get("key")).toBe("second");

    vi.advanceTimersByTime(101);
    expect(cache.get("key")).toBeUndefined();
  });

  it("handles multiple independent keys", () => {
    const cache = new TtlCache<string, number>(1000);
    cache.set("a", 1);

    vi.advanceTimersByTime(500);
    cache.set("b", 2);

    vi.advanceTimersByTime(501);
    expect(cache.get("a")).toBeUndefined();
    expect(cache.get("b")).toBe(2);
  });
});
