import { describe, it, expect } from "vitest";
import {
  fillStepSchema,
  execConfigSchema,
  browserConfigSchema,
  bridgeRequestSchema,
  bridgeResponseSchema,
  bridgeConfigSchema,
} from "../src/schemas.js";

describe("fillStepSchema", () => {
  it("accepts valid fill step", () => {
    const result = fillStepSchema.safeParse({ selector: "#username", action: "fill" });
    expect(result.success).toBe(true);
  });

  it("accepts click action", () => {
    const result = fillStepSchema.safeParse({ selector: "button[type=submit]", action: "click" });
    expect(result.success).toBe(true);
  });

  it("accepts submit action", () => {
    const result = fillStepSchema.safeParse({ selector: "form", action: "submit" });
    expect(result.success).toBe(true);
  });

  it("accepts optional credentialField", () => {
    const result = fillStepSchema.safeParse({
      selector: "#password",
      action: "fill",
      credentialField: "password",
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.credentialField).toBe("password");
    }
  });

  it("rejects invalid action", () => {
    const result = fillStepSchema.safeParse({ selector: "#el", action: "hover" });
    expect(result.success).toBe(false);
  });

  it("rejects empty selector", () => {
    const result = fillStepSchema.safeParse({ selector: "", action: "fill" });
    expect(result.success).toBe(false);
  });

  it("rejects missing selector", () => {
    const result = fillStepSchema.safeParse({ action: "fill" });
    expect(result.success).toBe(false);
  });
});

describe("execConfigSchema", () => {
  it("accepts minimal config and defaults args to empty array", () => {
    const result = execConfigSchema.safeParse({ command: "echo" });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.args).toEqual([]);
    }
  });

  it("accepts full config", () => {
    const result = execConfigSchema.safeParse({
      command: "bw",
      args: ["get", "item"],
      stdinCredential: true,
      envCredentialKey: "SECRET",
      cwd: "/tmp",
      timeoutMs: 5000,
    });
    expect(result.success).toBe(true);
  });

  it("rejects empty command string", () => {
    const result = execConfigSchema.safeParse({ command: "" });
    expect(result.success).toBe(false);
  });

  it("rejects zero timeoutMs", () => {
    const result = execConfigSchema.safeParse({ command: "echo", timeoutMs: 0 });
    expect(result.success).toBe(false);
  });

  it("rejects float timeoutMs", () => {
    const result = execConfigSchema.safeParse({ command: "echo", timeoutMs: 1.5 });
    expect(result.success).toBe(false);
  });
});

describe("browserConfigSchema", () => {
  it("accepts valid browser config", () => {
    const result = browserConfigSchema.safeParse({
      url: "https://example.com/login",
      steps: [{ selector: "#user", action: "fill" }],
    });
    expect(result.success).toBe(true);
  });

  it("rejects empty steps array", () => {
    const result = browserConfigSchema.safeParse({
      url: "https://example.com",
      steps: [],
    });
    expect(result.success).toBe(false);
  });

  it("rejects non-URL string", () => {
    const result = browserConfigSchema.safeParse({
      url: "not-a-url",
      steps: [{ selector: "#el", action: "click" }],
    });
    expect(result.success).toBe(false);
  });
});

describe("bridgeRequestSchema", () => {
  const validUuid = "550e8400-e29b-41d4-a716-446655440000";
  const baseExec = {
    requestId: validUuid,
    itemId: "item-1",
    field: "password",
    executor: "exec" as const,
    execConfig: { command: "echo", args: [] },
    timestamp: 1_700_000_000_000,
  };
  const baseBrowser = {
    requestId: "550e8400-e29b-41d4-a716-446655440001",
    itemId: "item-2",
    field: "password",
    executor: "browser-fill" as const,
    browserConfig: {
      url: "https://example.com",
      steps: [{ selector: "#pass", action: "fill" as const }],
    },
    timestamp: 1_700_000_000_000,
  };

  it("accepts valid exec request", () => {
    expect(bridgeRequestSchema.safeParse(baseExec).success).toBe(true);
  });

  it("accepts valid browser-fill request", () => {
    expect(bridgeRequestSchema.safeParse(baseBrowser).success).toBe(true);
  });

  it("rejects exec executor without execConfig", () => {
    const result = bridgeRequestSchema.safeParse({ ...baseExec, execConfig: undefined });
    expect(result.success).toBe(false);
  });

  it("rejects browser-fill executor without browserConfig", () => {
    const result = bridgeRequestSchema.safeParse({ ...baseBrowser, browserConfig: undefined });
    expect(result.success).toBe(false);
  });

  it("rejects non-UUID requestId", () => {
    const result = bridgeRequestSchema.safeParse({ ...baseExec, requestId: "not-a-uuid" });
    expect(result.success).toBe(false);
  });

  it("rejects float timestamp", () => {
    const result = bridgeRequestSchema.safeParse({ ...baseExec, timestamp: 1_700_000_000.5 });
    expect(result.success).toBe(false);
  });

  it("rejects zero timestamp", () => {
    const result = bridgeRequestSchema.safeParse({ ...baseExec, timestamp: 0 });
    expect(result.success).toBe(false);
  });
});

describe("bridgeResponseSchema", () => {
  const validUuid = "550e8400-e29b-41d4-a716-446655440000";

  it("accepts minimal response", () => {
    const result = bridgeResponseSchema.safeParse({ requestId: validUuid, success: true });
    expect(result.success).toBe(true);
  });

  it("accepts response with error field", () => {
    const result = bridgeResponseSchema.safeParse({
      requestId: validUuid,
      success: false,
      error: "Something went wrong",
    });
    expect(result.success).toBe(true);
  });

  it("accepts full response with stdout and stderr", () => {
    const result = bridgeResponseSchema.safeParse({
      requestId: validUuid,
      success: true,
      stdout: "output",
      stderr: "warnings",
    });
    expect(result.success).toBe(true);
  });

  it("rejects non-UUID requestId", () => {
    const result = bridgeResponseSchema.safeParse({ requestId: "bad-id", success: true });
    expect(result.success).toBe(false);
  });
});

describe("bridgeConfigSchema", () => {
  const minimalConfig = {
    hmacSecret: "a".repeat(32),
    allowedIps: [],
    commandAllowlist: [],
  };

  it("accepts 32-char hmacSecret", () => {
    expect(bridgeConfigSchema.safeParse(minimalConfig).success).toBe(true);
  });

  it("rejects 31-char hmacSecret", () => {
    const result = bridgeConfigSchema.safeParse({
      ...minimalConfig,
      hmacSecret: "a".repeat(31),
    });
    expect(result.success).toBe(false);
  });

  it("defaults port to 3200", () => {
    const result = bridgeConfigSchema.safeParse(minimalConfig);
    if (result.success) {
      expect(result.data.port).toBe(3200);
    }
  });

  it("defaults browserCdpPort to 9222", () => {
    const result = bridgeConfigSchema.safeParse(minimalConfig);
    if (result.success) {
      expect(result.data.browserCdpPort).toBe(9222);
    }
  });

  it("defaults vaultProvider to bitwarden", () => {
    const result = bridgeConfigSchema.safeParse(minimalConfig);
    if (result.success) {
      expect(result.data.vaultProvider).toBe("bitwarden");
    }
  });

  it("accepts bwSession as absent (undefined)", () => {
    const result = bridgeConfigSchema.safeParse(minimalConfig);
    if (result.success) {
      expect(result.data.bwSession).toBeUndefined();
    }
  });

  it("rejects empty string bwSession", () => {
    const result = bridgeConfigSchema.safeParse({ ...minimalConfig, bwSession: "" });
    expect(result.success).toBe(false);
  });

  it("accepts custom port", () => {
    const result = bridgeConfigSchema.safeParse({ ...minimalConfig, port: 8080 });
    if (result.success) {
      expect(result.data.port).toBe(8080);
    }
  });

  it("accepts allowedIps array with entries", () => {
    const result = bridgeConfigSchema.safeParse({
      ...minimalConfig,
      allowedIps: ["127.0.0.1", "::1"],
    });
    if (result.success) {
      expect(result.data.allowedIps).toEqual(["127.0.0.1", "::1"]);
    }
  });
});
