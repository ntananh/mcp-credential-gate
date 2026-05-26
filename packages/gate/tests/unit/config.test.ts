import { describe, it, expect, vi, afterEach } from "vitest";
import { loadConfig } from "../../src/config.js";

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
    expect(config.httpHost).toBe("127.0.0.1");
    expect(config.bearerToken).toBeUndefined();
    expect(config.disableGetCredential).toBe(false);
    expect(config.telegramAllowedUserIds).toEqual([]);
  });

  it("reads APPROVAL_TIMEOUT and converts to milliseconds", () => {
    vi.stubEnv("APPROVAL_TIMEOUT", "120");
    expect(loadConfig().approvalTimeoutMs).toBe(120_000);
  });

  it("falls back to default for invalid APPROVAL_TIMEOUT", () => {
    vi.stubEnv("APPROVAL_TIMEOUT", "abc");
    expect(loadConfig().approvalTimeoutMs).toBe(60_000);
  });

  it("rejects APPROVAL_TIMEOUT below 10 seconds", () => {
    vi.stubEnv("APPROVAL_TIMEOUT", "5");
    expect(() => loadConfig()).toThrow();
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

  it("reads MCP_TRANSPORT with bearer token", () => {
    vi.stubEnv("MCP_TRANSPORT", "http");
    vi.stubEnv("BEARER_TOKEN", "test-token");
    const config = loadConfig();
    expect(config.transport).toBe("http");
    expect(config.bearerToken).toBe("test-token");
  });

  it("requires BEARER_TOKEN when transport is http", () => {
    vi.stubEnv("MCP_TRANSPORT", "http");
    expect(() => loadConfig()).toThrow();
  });

  it("allows missing BEARER_TOKEN for stdio transport", () => {
    expect(() => loadConfig()).not.toThrow();
  });

  it("reads MCP_PORT", () => {
    vi.stubEnv("MCP_PORT", "8080");
    expect(loadConfig().httpPort).toBe(8080);
  });

  it("falls back to default for invalid MCP_PORT", () => {
    vi.stubEnv("MCP_PORT", "not-a-number");
    expect(loadConfig().httpPort).toBe(3100);
  });

  it("reads HTTP_HOST", () => {
    vi.stubEnv("HTTP_HOST", "0.0.0.0");
    expect(loadConfig().httpHost).toBe("0.0.0.0");
  });

  it("reads DISABLE_GET_CREDENTIAL", () => {
    vi.stubEnv("DISABLE_GET_CREDENTIAL", "true");
    expect(loadConfig().disableGetCredential).toBe(true);
  });

  it("reads TELEGRAM_ALLOWED_USER_IDS", () => {
    vi.stubEnv("TELEGRAM_ALLOWED_USER_IDS", "123,456,789");
    expect(loadConfig().telegramAllowedUserIds).toEqual([123, 456, 789]);
  });

  it("ignores invalid entries in TELEGRAM_ALLOWED_USER_IDS", () => {
    vi.stubEnv("TELEGRAM_ALLOWED_USER_IDS", "123,abc,789");
    expect(loadConfig().telegramAllowedUserIds).toEqual([123, 789]);
  });
});
