import { describe, it, expect } from "vitest";
import { appSchema } from "../../src/schemas/app.js";
import { sessionSchema, apikeySchema } from "../../src/schemas/bitwarden.js";
import { bitwardenApiSchema } from "../../src/schemas/bitwarden-api.js";
import { telegramSchema } from "../../src/schemas/telegram.js";
import { vaultItemSchema } from "../../src/schemas/vault-item.js";

describe("appSchema", () => {
  it("accepts a valid full config", () => {
    const result = appSchema.parse({
      approvalTimeoutMs: 30_000,
      vaultProvider: "bitwarden",
      notificationProvider: "telegram",
      requireApprovalForSearch: true,
      transport: "http",
      httpPort: 8080,
      httpHost: "0.0.0.0",
      bearerToken: "secret-token",
      disableGetCredential: true,
      telegramAllowedUserIds: [111, 222],
      bridgeUrl: "https://bridge.example.com",
      bridgeHmacSecret: "a".repeat(32),
      bridgeTlsCa: "/certs/ca.pem",
    });

    expect(result.approvalTimeoutMs).toBe(30_000);
    expect(result.bearerToken).toBe("secret-token");
    expect(result.telegramAllowedUserIds).toEqual([111, 222]);
  });

  it("applies defaults for all optional fields when given an empty object", () => {
    const result = appSchema.parse({});

    expect(result.approvalTimeoutMs).toBe(60_000);
    expect(result.vaultProvider).toBe("bitwarden");
    expect(result.notificationProvider).toBe("telegram");
    expect(result.requireApprovalForSearch).toBe(false);
    expect(result.transport).toBe("stdio");
    expect(result.httpPort).toBe(3100);
    expect(result.httpHost).toBe("127.0.0.1");
    expect(result.bearerToken).toBeUndefined();
    expect(result.disableGetCredential).toBe(false);
    expect(result.telegramAllowedUserIds).toEqual([]);
    expect(result.bridgeUrl).toBeUndefined();
    expect(result.bridgeHmacSecret).toBeUndefined();
    expect(result.bridgeTlsCa).toBeUndefined();
  });

  it("rejects approvalTimeoutMs below 10_000", () => {
    expect(() => appSchema.parse({ approvalTimeoutMs: 9_999 })).toThrow();
  });

  it("accepts approvalTimeoutMs exactly at the minimum boundary of 10_000", () => {
    const result = appSchema.parse({ approvalTimeoutMs: 10_000 });
    expect(result.approvalTimeoutMs).toBe(10_000);
  });

  it("rejects an empty string for vaultProvider", () => {
    expect(() => appSchema.parse({ vaultProvider: "" })).toThrow();
  });

  it("rejects an invalid transport value", () => {
    expect(() => appSchema.parse({ transport: "websocket" })).toThrow();
  });

  it("requires bearerToken when transport is http", () => {
    expect(() =>
      appSchema.parse({ transport: "http" }),
    ).toThrow(/BEARER_TOKEN is required when transport is http/);
  });

  it("allows missing bearerToken when transport is stdio", () => {
    const result = appSchema.parse({ transport: "stdio" });
    expect(result.bearerToken).toBeUndefined();
  });

  it("accepts a valid bridgeUrl", () => {
    const result = appSchema.parse({ bridgeUrl: "https://bridge.example.com/path" });
    expect(result.bridgeUrl).toBe("https://bridge.example.com/path");
  });

  it("rejects an invalid bridgeUrl that is not a URL", () => {
    expect(() => appSchema.parse({ bridgeUrl: "not-a-url" })).toThrow();
  });

  it("requires bridgeHmacSecret to be at least 32 characters", () => {
    expect(() => appSchema.parse({ bridgeHmacSecret: "a".repeat(31) })).toThrow();
  });

  it("accepts bridgeHmacSecret of exactly 32 characters", () => {
    const result = appSchema.parse({ bridgeHmacSecret: "a".repeat(32) });
    expect(result.bridgeHmacSecret).toBe("a".repeat(32));
  });

  it("accepts telegramAllowedUserIds as an array of integers", () => {
    const result = appSchema.parse({ telegramAllowedUserIds: [1, 2, 3] });
    expect(result.telegramAllowedUserIds).toEqual([1, 2, 3]);
  });

  it("rejects telegramAllowedUserIds containing non-integers", () => {
    expect(() => appSchema.parse({ telegramAllowedUserIds: [1.5] })).toThrow();
  });
});

describe("sessionSchema", () => {
  it("accepts a valid session config", () => {
    const result = sessionSchema.parse({
      authMode: "session",
      bwSession: "valid-session-token",
    });

    expect(result.authMode).toBe("session");
    expect(result.bwSession).toBe("valid-session-token");
  });

  it("rejects an empty bwSession string", () => {
    expect(() =>
      sessionSchema.parse({ authMode: "session", bwSession: "" }),
    ).toThrow();
  });

  it("rejects wrong authMode literal", () => {
    expect(() =>
      sessionSchema.parse({ authMode: "apikey", bwSession: "token" }),
    ).toThrow();
  });
});

describe("apikeySchema", () => {
  it("accepts a valid apikey config", () => {
    const result = apikeySchema.parse({
      authMode: "apikey",
      bwClientId: "client-id",
      bwClientSecret: "client-secret",
      bwPassword: "master-password",
    });

    expect(result.authMode).toBe("apikey");
    expect(result.bwClientId).toBe("client-id");
    expect(result.bwClientSecret).toBe("client-secret");
    expect(result.bwPassword).toBe("master-password");
  });

  it("rejects an empty bwClientId", () => {
    expect(() =>
      apikeySchema.parse({
        authMode: "apikey",
        bwClientId: "",
        bwClientSecret: "secret",
        bwPassword: "pass",
      }),
    ).toThrow();
  });

  it("rejects an empty bwClientSecret", () => {
    expect(() =>
      apikeySchema.parse({
        authMode: "apikey",
        bwClientId: "id",
        bwClientSecret: "",
        bwPassword: "pass",
      }),
    ).toThrow();
  });

  it("rejects an empty bwPassword", () => {
    expect(() =>
      apikeySchema.parse({
        authMode: "apikey",
        bwClientId: "id",
        bwClientSecret: "secret",
        bwPassword: "",
      }),
    ).toThrow();
  });
});

describe("bitwardenApiSchema", () => {
  it("accepts an https:// URL", () => {
    const result = bitwardenApiSchema.parse({
      baseUrl: "https://vault.bitwarden.com",
    });
    expect(result.baseUrl).toBe("https://vault.bitwarden.com");
  });

  it("accepts http://localhost", () => {
    const result = bitwardenApiSchema.parse({ baseUrl: "http://localhost:8087" });
    expect(result.baseUrl).toBe("http://localhost:8087");
  });

  it("accepts http://127.0.0.1", () => {
    const result = bitwardenApiSchema.parse({ baseUrl: "http://127.0.0.1:8087" });
    expect(result.baseUrl).toBe("http://127.0.0.1:8087");
  });

  it("rejects http:// on a non-localhost host", () => {
    expect(() =>
      bitwardenApiSchema.parse({ baseUrl: "http://example.com" }),
    ).toThrow(/BW_SERVE_URL must be https:\/\/ or http:\/\/localhost\/127\.0\.0\.1/);
  });

  it("rejects a non-URL string", () => {
    expect(() =>
      bitwardenApiSchema.parse({ baseUrl: "not-a-url" }),
    ).toThrow();
  });

  it("rejects http on a private IP that is not 127.0.0.1", () => {
    expect(() =>
      bitwardenApiSchema.parse({ baseUrl: "http://192.168.1.1:8087" }),
    ).toThrow();
  });
});

describe("telegramSchema", () => {
  it("accepts a valid telegram config", () => {
    const result = telegramSchema.parse({
      botToken: "123456:ABC-DEF",
      chatId: "987654321",
      allowedUserIds: [11, 22],
    });

    expect(result.botToken).toBe("123456:ABC-DEF");
    expect(result.chatId).toBe("987654321");
    expect(result.allowedUserIds).toEqual([11, 22]);
  });

  it("defaults allowedUserIds to an empty array when omitted", () => {
    const result = telegramSchema.parse({
      botToken: "token",
      chatId: "chat-id",
    });
    expect(result.allowedUserIds).toEqual([]);
  });

  it("rejects an empty botToken", () => {
    expect(() =>
      telegramSchema.parse({ botToken: "", chatId: "chat-id" }),
    ).toThrow();
  });

  it("rejects an empty chatId", () => {
    expect(() =>
      telegramSchema.parse({ botToken: "token", chatId: "" }),
    ).toThrow();
  });
});

describe("vaultItemSchema", () => {
  it("accepts a full item with all fields populated", () => {
    const result = vaultItemSchema.parse({
      id: "abc-123",
      name: "My Account",
      login: {
        username: "user@example.com",
        password: "s3cret",
        uris: [{ uri: "https://example.com" }],
        totp: "JBSWY3DPEHPK3PXP",
      },
      notes: "These are notes",
      fields: [{ name: "Custom", value: "data" }],
    });

    expect(result.id).toBe("abc-123");
    expect(result.name).toBe("My Account");
    expect(result.login?.username).toBe("user@example.com");
    expect(result.login?.password).toBe("s3cret");
    expect(result.login?.uris).toEqual([{ uri: "https://example.com" }]);
    expect(result.login?.totp).toBe("JBSWY3DPEHPK3PXP");
    expect(result.notes).toBe("These are notes");
    expect(result.fields).toEqual([{ name: "Custom", value: "data" }]);
  });

  it("accepts a minimal item with only id and name", () => {
    const result = vaultItemSchema.parse({ id: "min-1", name: "Minimal" });

    expect(result.id).toBe("min-1");
    expect(result.name).toBe("Minimal");
    expect(result.login).toBeUndefined();
    expect(result.notes).toBeUndefined();
    expect(result.fields).toBeUndefined();
  });

  it("transforms null notes to undefined", () => {
    const result = vaultItemSchema.parse({
      id: "null-notes",
      name: "Test",
      notes: null,
    });

    expect(result.notes).toBeUndefined();
  });

  it("strips unknown fields via .strip()", () => {
    const result = vaultItemSchema.parse({
      id: "strip-1",
      name: "Stripped",
      unknownField: "removed",
      nested: { foo: "bar" },
    });

    expect((result as Record<string, unknown>)["unknownField"]).toBeUndefined();
    expect((result as Record<string, unknown>)["nested"]).toBeUndefined();
  });

  it("accepts an item without a login block", () => {
    const result = vaultItemSchema.parse({
      id: "no-login",
      name: "Secure Note",
      notes: "Just a note",
    });

    expect(result.login).toBeUndefined();
    expect(result.notes).toBe("Just a note");
  });
});
