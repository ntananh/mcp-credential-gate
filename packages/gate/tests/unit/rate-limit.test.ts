import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

// checkRateLimit is not exported from index.ts (side-effect-laden startup).
// This reproduces the exact logic for isolated unit testing.
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_PER_TOOL: Record<string, number> = {
  search_vault: 10,
  get_metadata: 10,
  remote_exec: 5,
  api_action: 10,
  browser_action: 3,
};
const RATE_LIMIT_GLOBAL_MAX = 20;

function makeRateLimiter(): { check: (tool: string) => boolean; reset: () => void } {
  const rateCounts = new Map<string, { count: number; resetAt: number }>();

  function pruneExpiredRateCounts(now: number): void {
    for (const [k, v] of rateCounts) {
      if (now > v.resetAt) {
        rateCounts.delete(k);
      }
    }
  }

  function check(tool: string): boolean {
    const now = Date.now();

    const toolMax = RATE_LIMIT_MAX_PER_TOOL[tool] ?? 10;
    const toolKey = `tool:${tool}`;
    const toolEntry = rateCounts.get(toolKey);
    const toolCount = toolEntry && now <= toolEntry.resetAt ? toolEntry.count : 0;
    const toolResetAt = toolEntry && now <= toolEntry.resetAt
      ? toolEntry.resetAt
      : now + RATE_LIMIT_WINDOW_MS;

    const globalEntry = rateCounts.get("global");
    const globalCount = globalEntry && now <= globalEntry.resetAt ? globalEntry.count : 0;
    const globalResetAt = globalEntry && now <= globalEntry.resetAt
      ? globalEntry.resetAt
      : now + RATE_LIMIT_WINDOW_MS;

    if (toolCount >= toolMax || globalCount >= RATE_LIMIT_GLOBAL_MAX) {
      return false;
    }

    rateCounts.set(toolKey, { count: toolCount + 1, resetAt: toolResetAt });
    rateCounts.set("global", { count: globalCount + 1, resetAt: globalResetAt });

    if (toolCount === 0) {
      pruneExpiredRateCounts(now);
    }

    return true;
  }

  function reset(): void {
    rateCounts.clear();
  }

  return { check, reset };
}

describe("checkRateLimit", () => {
  let limiter: ReturnType<typeof makeRateLimiter>;

  beforeEach(() => {
    vi.useFakeTimers({ now: 0 });
    limiter = makeRateLimiter();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("per-tool limits", () => {
    it("allows the first request for a new tool", () => {
      expect(limiter.check("search_vault")).toBe(true);
    });

    it("allows requests up to the tool limit", () => {
      for (let i = 0; i < 10; i++) {
        expect(limiter.check("search_vault")).toBe(true);
      }
    });

    it("rejects the request immediately after the tool limit", () => {
      for (let i = 0; i < 10; i++) {
        limiter.check("search_vault");
      }
      expect(limiter.check("search_vault")).toBe(false);
    });

    it("enforces a lower limit for remote_exec (5/min)", () => {
      for (let i = 0; i < 5; i++) {
        expect(limiter.check("remote_exec")).toBe(true);
      }
      expect(limiter.check("remote_exec")).toBe(false);
    });

    it("enforces a lower limit for browser_action (3/min)", () => {
      for (let i = 0; i < 3; i++) {
        expect(limiter.check("browser_action")).toBe(true);
      }
      expect(limiter.check("browser_action")).toBe(false);
    });

    it("tracks independent counters for different tools", () => {
      for (let i = 0; i < 10; i++) {
        limiter.check("search_vault");
      }
      expect(limiter.check("search_vault")).toBe(false);
      expect(limiter.check("get_metadata")).toBe(true);
    });

    it("resets the tool counter after the window expires", () => {
      for (let i = 0; i < 10; i++) {
        limiter.check("search_vault");
      }
      expect(limiter.check("search_vault")).toBe(false);

      vi.advanceTimersByTime(RATE_LIMIT_WINDOW_MS + 1);
      expect(limiter.check("search_vault")).toBe(true);
    });
  });

  describe("global ceiling", () => {
    it("rejects once the global limit (20) is exceeded across mixed tools", () => {
      // Use 5 tools × 4 requests each = 20 global
      const tools = ["search_vault", "get_metadata", "remote_exec", "api_action", "browser_action"];
      let allowed = 0;
      let toolIdx = 0;
      while (allowed < 20) {
        if (limiter.check(tools[toolIdx % tools.length])) {
          allowed++;
        }
        toolIdx++;
        if (toolIdx > 200) {
          break;
        }
      }
      expect(allowed).toBe(20);
      // 21st request across any tool should be rejected
      for (const tool of tools) {
        expect(limiter.check(tool)).toBe(false);
      }
    });

    it("does not increment per-tool count when global limit blocks the request", () => {
      // Fill global ceiling using two tools (search_vault max 10 + api_action max 10 = 20 global)
      for (let i = 0; i < 10; i++) {
        limiter.check("search_vault");
      }
      for (let i = 0; i < 10; i++) {
        limiter.check("api_action");
      }
      // remote_exec has only used 0 of its 5 slots, but global is exhausted
      expect(limiter.check("remote_exec")).toBe(false);

      // Reset the window; remote_exec should still have its full quota available
      vi.advanceTimersByTime(RATE_LIMIT_WINDOW_MS + 1);
      for (let i = 0; i < 5; i++) {
        expect(limiter.check("remote_exec")).toBe(true);
      }
      expect(limiter.check("remote_exec")).toBe(false);
    });

    it("does not leak a partial increment when global check fails", () => {
      // Fill 19 of the 20 global slots: 10 search_vault + 9 api_action
      for (let i = 0; i < 10; i++) {
        limiter.check("search_vault");
      }
      for (let i = 0; i < 9; i++) {
        limiter.check("api_action");
      }
      // One slot left globally. remote_exec is at 0/5 — should pass.
      expect(limiter.check("remote_exec")).toBe(true);

      // Global is now at 20. Next remote_exec (would be 2/5) must be blocked.
      expect(limiter.check("remote_exec")).toBe(false);

      // Verify remote_exec tool counter was NOT incremented for the blocked call.
      // After window reset, remote_exec should have its full 5 slots again.
      vi.advanceTimersByTime(RATE_LIMIT_WINDOW_MS + 1);
      for (let i = 0; i < 5; i++) {
        expect(limiter.check("remote_exec")).toBe(true);
      }
      expect(limiter.check("remote_exec")).toBe(false);
    });
  });

  describe("window reset", () => {
    it("resets both per-tool and global after the window expires", () => {
      for (let i = 0; i < 10; i++) {
        limiter.check("search_vault");
      }
      expect(limiter.check("search_vault")).toBe(false);

      vi.advanceTimersByTime(RATE_LIMIT_WINDOW_MS + 1);
      expect(limiter.check("search_vault")).toBe(true);
    });

    it("does not reset the window on each new request (fixed-window)", () => {
      limiter.check("search_vault");
      vi.advanceTimersByTime(RATE_LIMIT_WINDOW_MS - 1);

      for (let i = 1; i < 10; i++) {
        limiter.check("search_vault");
      }
      expect(limiter.check("search_vault")).toBe(false);

      vi.advanceTimersByTime(2);
      expect(limiter.check("search_vault")).toBe(true);
    });
  });
});
