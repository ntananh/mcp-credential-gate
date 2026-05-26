import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { vi } from "vitest";
import { loadBridgeConfig } from "../../src/config.js";

const VALID_SECRET = "a".repeat(32);

describe("loadBridgeConfig", () => {
  let savedBwSession: string | undefined;

  beforeEach(() => {
    savedBwSession = process.env.BW_SESSION;
    delete process.env.BW_SESSION;
    vi.stubEnv("BRIDGE_HMAC_SECRET", VALID_SECRET);
    vi.stubEnv("BRIDGE_ALLOWED_IPS", "127.0.0.1");
    vi.stubEnv("BRIDGE_COMMAND_ALLOWLIST", "");
    vi.stubEnv("BRIDGE_BROWSER_ALLOWED_DOMAINS", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    if (savedBwSession !== undefined) {
      process.env.BW_SESSION = savedBwSession;
    } else {
      delete process.env.BW_SESSION;
    }
  });

  it("reads port from BRIDGE_PORT", () => {
    vi.stubEnv("BRIDGE_PORT", "4000");
    const config = loadBridgeConfig();
    expect(config.port).toBe(4000);
  });

  it("defaults port to 3200 when BRIDGE_PORT is absent", () => {
    vi.stubEnv("BRIDGE_PORT", "");
    const config = loadBridgeConfig();
    expect(config.port).toBe(3200);
  });

  it("parses comma-separated BRIDGE_ALLOWED_IPS with whitespace trimming", () => {
    vi.stubEnv("BRIDGE_ALLOWED_IPS", "127.0.0.1 , ::1 , 10.0.0.1");
    const config = loadBridgeConfig();
    expect(config.allowedIps).toEqual(["127.0.0.1", "::1", "10.0.0.1"]);
  });

  it("returns empty allowedIps when BRIDGE_ALLOWED_IPS is blank", () => {
    vi.stubEnv("BRIDGE_ALLOWED_IPS", "");
    const config = loadBridgeConfig();
    expect(config.allowedIps).toEqual([]);
  });

  it("parses comma-separated BRIDGE_COMMAND_ALLOWLIST", () => {
    vi.stubEnv("BRIDGE_COMMAND_ALLOWLIST", "/bin/echo,/usr/bin/printenv");
    const config = loadBridgeConfig();
    expect(config.commandAllowlist).toEqual(["/bin/echo", "/usr/bin/printenv"]);
  });

  it("parses comma-separated BRIDGE_BROWSER_ALLOWED_DOMAINS", () => {
    vi.stubEnv("BRIDGE_BROWSER_ALLOWED_DOMAINS", "example.com,other.org");
    const config = loadBridgeConfig();
    expect(config.browserAllowedDomains).toEqual(["example.com", "other.org"]);
  });

  it("defaults browserCdpPort to 9222 when absent", () => {
    vi.stubEnv("BRIDGE_BROWSER_CDP_PORT", "");
    const config = loadBridgeConfig();
    expect(config.browserCdpPort).toBe(9222);
  });

  it("reads custom BRIDGE_BROWSER_CDP_PORT", () => {
    vi.stubEnv("BRIDGE_BROWSER_CDP_PORT", "9333");
    const config = loadBridgeConfig();
    expect(config.browserCdpPort).toBe(9333);
  });

  it("reads BRIDGE_MAX_STDOUT_BYTES", () => {
    vi.stubEnv("BRIDGE_MAX_STDOUT_BYTES", "2097152");
    const config = loadBridgeConfig();
    expect(config.maxStdoutBytes).toBe(2_097_152);
  });

  it("defaults maxStdoutBytes to 1MB when absent", () => {
    vi.stubEnv("BRIDGE_MAX_STDOUT_BYTES", "");
    const config = loadBridgeConfig();
    expect(config.maxStdoutBytes).toBe(1_048_576);
  });

  it("reads BW_SESSION when set", () => {
    process.env.BW_SESSION = "my-session-token";
    const config = loadBridgeConfig();
    expect(config.bwSession).toBe("my-session-token");
  });

  it("leaves bwSession undefined when BW_SESSION is not set", () => {
    const config = loadBridgeConfig();
    expect(config.bwSession).toBeUndefined();
  });

  it("reads VAULT_PROVIDER", () => {
    vi.stubEnv("VAULT_PROVIDER", "1password");
    const config = loadBridgeConfig();
    expect(config.vaultProvider).toBe("1password");
  });

  it("defaults vaultProvider to bitwarden", () => {
    vi.stubEnv("VAULT_PROVIDER", "");
    // empty string fails schema; don't stub — let it fall through to default
    vi.unstubAllEnvs();
    vi.stubEnv("BRIDGE_HMAC_SECRET", VALID_SECRET);
    vi.stubEnv("BRIDGE_ALLOWED_IPS", "127.0.0.1");
    vi.stubEnv("BRIDGE_COMMAND_ALLOWLIST", "");
    vi.stubEnv("BRIDGE_BROWSER_ALLOWED_DOMAINS", "");
    delete process.env.VAULT_PROVIDER;
    const config = loadBridgeConfig();
    expect(config.vaultProvider).toBe("bitwarden");
    process.env.VAULT_PROVIDER = "bitwarden";
  });

  it("throws when hmacSecret is shorter than 32 chars", () => {
    vi.stubEnv("BRIDGE_HMAC_SECRET", "tooshort");
    expect(() => loadBridgeConfig()).toThrow();
  });
});

