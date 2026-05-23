import { describe, it, expect, vi, afterEach } from "vitest";
import { loadConfig } from "../src/config.js";

describe("loadConfig", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("returns defaults when no env vars are set", () => {
    const config = loadConfig();

    expect(config.approvalTimeoutMs).toBe(60_000);
    expect(config.vaultProvider).toBe("bitwarden");
    expect(config.notificationProvider).toBe("telegram");
    expect(config.requireApprovalForSearch).toBe(false);
    expect(config.transport).toBe("stdio");
    expect(config.httpPort).toBe(3100);
  });

  it("reads APPROVAL_TIMEOUT and converts to milliseconds", () => {
    vi.stubEnv("APPROVAL_TIMEOUT", "120");
    expect(loadConfig().approvalTimeoutMs).toBe(120_000);
  });

  it("falls back to default for invalid APPROVAL_TIMEOUT", () => {
    vi.stubEnv("APPROVAL_TIMEOUT", "abc");
    expect(loadConfig().approvalTimeoutMs).toBe(60_000);
  });

  it("reads VAULT_PROVIDER", () => {
    vi.stubEnv("VAULT_PROVIDER", "bitwarden-api");
    expect(loadConfig().vaultProvider).toBe("bitwarden-api");
  });

  it("reads NOTIFICATION_PROVIDER", () => {
    vi.stubEnv("NOTIFICATION_PROVIDER", "telegram");
    expect(loadConfig().notificationProvider).toBe("telegram");
  });

  it("reads REQUIRE_APPROVAL_FOR_SEARCH", () => {
    vi.stubEnv("REQUIRE_APPROVAL_FOR_SEARCH", "true");
    expect(loadConfig().requireApprovalForSearch).toBe(true);
  });

  it("treats non-true REQUIRE_APPROVAL_FOR_SEARCH as false", () => {
    vi.stubEnv("REQUIRE_APPROVAL_FOR_SEARCH", "yes");
    expect(loadConfig().requireApprovalForSearch).toBe(false);
  });

  it("reads MCP_TRANSPORT", () => {
    vi.stubEnv("MCP_TRANSPORT", "http");
    expect(loadConfig().transport).toBe("http");
  });

  it("reads MCP_PORT", () => {
    vi.stubEnv("MCP_PORT", "8080");
    expect(loadConfig().httpPort).toBe(8080);
  });

  it("falls back to default for invalid MCP_PORT", () => {
    vi.stubEnv("MCP_PORT", "not-a-number");
    expect(loadConfig().httpPort).toBe(3100);
  });
});
