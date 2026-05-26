import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

// The checkRateLimit function is not exported from index.ts because it is
// deeply coupled to the server startup side-effects. The logic is reproduced
// here verbatim so it can be unit-tested in isolation.
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX = 10;

function makeRateLimiter(): {
  check: (key: string) => boolean;
  reset: () => void;
} {
  const rateCounts = new Map<string, { count: number; resetAt: number }>();

  function check(key: string): boolean {
    const now = Date.now();
    const entry = rateCounts.get(key);

    if (!entry || now > entry.resetAt) {
      rateCounts.set(key, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
      return true;
    }

    entry.count += 1;
    return entry.count <= RATE_LIMIT_MAX;
  }

  function reset(): void {
    rateCounts.clear();
  }

  return { check, reset };
}

describe("checkRateLimit", () => {
  let limiter: ReturnType<typeof makeRateLimiter>;

  beforeEach(() => {
    // Pin the clock to a fixed epoch so all time arithmetic is predictable
    vi.useFakeTimers({ now: 0 });
    limiter = makeRateLimiter();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("allows the first request for a new key", () => {
    expect(limiter.check("key-a")).toBe(true);
  });

  it("allows requests up to and including RATE_LIMIT_MAX within the window", () => {
    for (let i = 1; i <= RATE_LIMIT_MAX; i++) {
      expect(limiter.check("key-b")).toBe(true);
    }
  });

  it("rejects the request immediately after RATE_LIMIT_MAX within the same window", () => {
    for (let i = 0; i < RATE_LIMIT_MAX; i++) {
      limiter.check("key-c");
    }
    // The 11th call within the same window should be rejected
    expect(limiter.check("key-c")).toBe(false);
  });

  it("resets the counter after the fixed window expires", () => {
    for (let i = 0; i < RATE_LIMIT_MAX; i++) {
      limiter.check("key-d");
    }
    // Confirm the 11th call is rejected before the window ends
    expect(limiter.check("key-d")).toBe(false);

    // The window resets when now > resetAt. resetAt = 0 + 60_000 = 60_000.
    // We need Date.now() to be strictly greater than 60_000.
    vi.advanceTimersByTime(RATE_LIMIT_WINDOW_MS + 1);

    // After the window has expired, requests are allowed again
    expect(limiter.check("key-d")).toBe(true);
  });

  it("does not reset the window on each new request (fixed-window, not sliding)", () => {
    // Clock starts at t=0. First call sets resetAt = 60_000.
    limiter.check("key-e");

    // Advance to t=59_999 — still inside the window.
    vi.advanceTimersByTime(RATE_LIMIT_WINDOW_MS - 1);

    // Use up the remaining 9 requests of the quota.
    for (let i = 1; i < RATE_LIMIT_MAX; i++) {
      limiter.check("key-e");
    }
    // The 11th call should be denied — quota is exhausted.
    expect(limiter.check("key-e")).toBe(false);

    // Advance 2 ms: t becomes 60_001. The condition now > 60_000 is true.
    vi.advanceTimersByTime(2);

    // The fixed window has expired; the counter resets for a fresh window.
    expect(limiter.check("key-e")).toBe(true);
  });

  it("tracks independent counters for different keys", () => {
    // Exhaust key-f
    for (let i = 0; i < RATE_LIMIT_MAX; i++) {
      limiter.check("key-f");
    }
    expect(limiter.check("key-f")).toBe(false);

    // key-g has its own counter and should still be allowed
    expect(limiter.check("key-g")).toBe(true);
  });

  it("rejects requests consistently until the window expires", () => {
    for (let i = 0; i < RATE_LIMIT_MAX; i++) {
      limiter.check("key-h");
    }

    // Multiple calls beyond the limit should all be rejected
    expect(limiter.check("key-h")).toBe(false);
    expect(limiter.check("key-h")).toBe(false);
    expect(limiter.check("key-h")).toBe(false);
  });

  it("allows exactly RATE_LIMIT_MAX requests and rejects only the one after", () => {
    const results: boolean[] = [];
    // Make RATE_LIMIT_MAX + 1 requests and record each outcome
    for (let i = 0; i <= RATE_LIMIT_MAX; i++) {
      results.push(limiter.check("key-i"));
    }

    // The first RATE_LIMIT_MAX calls must all be allowed
    expect(results.slice(0, RATE_LIMIT_MAX).every(Boolean)).toBe(true);
    // The (RATE_LIMIT_MAX + 1)-th call must be rejected
    expect(results[RATE_LIMIT_MAX]).toBe(false);
  });
});
