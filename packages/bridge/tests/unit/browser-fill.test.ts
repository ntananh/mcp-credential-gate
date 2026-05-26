import { describe, it, expect } from "vitest";
import { executeBrowserFill } from "../../src/executors/browser-fill.js";
import type { BrowserConfig } from "../../src/types.js";

const allowedDomains = ["example.com", "login.myapp.io"];
const CDP_PORT = 9222;

function makeConfig(url: string, steps?: BrowserConfig["steps"]): BrowserConfig {
  return {
    url,
    steps: steps ?? [{ selector: "#username", action: "fill" }],
  };
}

describe("executeBrowserFill", () => {
  describe("domain allowlist enforcement", () => {
    it("rejects URL whose domain is not in the allowlist", async () => {
      await expect(
        executeBrowserFill(makeConfig("https://evil.com/login"), "cred", allowedDomains, CDP_PORT),
      ).rejects.toThrow("Domain not in allowlist");
    });

    it("rejects a subdomain of an allowed domain", async () => {
      await expect(
        executeBrowserFill(makeConfig("https://sub.example.com/login"), "cred", allowedDomains, CDP_PORT),
      ).rejects.toThrow("Domain not in allowlist");
    });

    it("rejects a malformed URL", async () => {
      await expect(
        executeBrowserFill(makeConfig("not-a-url"), "cred", allowedDomains, CDP_PORT),
      ).rejects.toThrow("Domain not in allowlist");
    });

    it("accepts URL whose hostname exactly matches an allowed domain", async () => {
      const result = await executeBrowserFill(
        makeConfig("https://example.com/login"),
        "cred",
        allowedDomains,
        CDP_PORT,
      );
      expect(result.success).toBe(false);
    });

    it("accepts second entry in the allowlist", async () => {
      const result = await executeBrowserFill(
        makeConfig("https://login.myapp.io/auth"),
        "cred",
        allowedDomains,
        CDP_PORT,
      );
      expect(result.success).toBe(false);
    });

    it("rejects when allowedDomains is empty", async () => {
      await expect(
        executeBrowserFill(makeConfig("https://example.com"), "cred", [], CDP_PORT),
      ).rejects.toThrow("Domain not in allowlist");
    });
  });

  describe("step validation", () => {
    it("rejects step with empty selector", async () => {
      await expect(
        executeBrowserFill(
          makeConfig("https://example.com", [{ selector: "", action: "fill" }]),
          "cred",
          allowedDomains,
          CDP_PORT,
        ),
      ).rejects.toThrow("Step missing selector");
    });

    it("rejects step with invalid action", async () => {
      await expect(
        executeBrowserFill(
          makeConfig("https://example.com", [
            { selector: "#el", action: "hover" as unknown as "fill" },
          ]),
          "cred",
          allowedDomains,
          CDP_PORT,
        ),
      ).rejects.toThrow("Invalid action: hover");
    });

    it("accepts fill action", async () => {
      const result = await executeBrowserFill(
        makeConfig("https://example.com", [{ selector: "#pass", action: "fill" }]),
        "cred",
        allowedDomains,
        CDP_PORT,
      );
      expect(result.success).toBe(false);
    });

    it("accepts click action", async () => {
      const result = await executeBrowserFill(
        makeConfig("https://example.com", [{ selector: "#btn", action: "click" }]),
        "cred",
        allowedDomains,
        CDP_PORT,
      );
      expect(result.success).toBe(false);
    });

    it("accepts submit action", async () => {
      const result = await executeBrowserFill(
        makeConfig("https://example.com", [{ selector: "form", action: "submit" }]),
        "cred",
        allowedDomains,
        CDP_PORT,
      );
      expect(result.success).toBe(false);
    });
  });

  describe("stub result", () => {
    it("returns not-yet-implemented message for valid config", async () => {
      const result = await executeBrowserFill(
        makeConfig("https://example.com"),
        "my-credential",
        allowedDomains,
        CDP_PORT,
      );
      expect(result.success).toBe(false);
      expect(result.message).toBe("Browser-fill executor not yet implemented");
    });
  });
});

