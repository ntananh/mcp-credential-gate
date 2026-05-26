import { describe, it, expect, vi, beforeEach } from "vitest";

// mockExecAsync must be hoisted so it is defined before vi.mock factory runs.
const mockExecAsync = vi.hoisted(() => vi.fn());

vi.mock("node:child_process", async () => {
  // eslint-disable-next-line @typescript-eslint/consistent-type-imports -- vitest importActual pattern
  const utilModule = await vi.importActual<typeof import("node:util")>("node:util");
  const execFile = vi.fn();
  // Attach promisify.custom so promisify(execFile) returns mockExecAsync directly,
  // rather than generating a callback-based wrapper that returns a string.
  (execFile as unknown as Record<PropertyKey, unknown>)[
    utilModule.promisify.custom as symbol
  ] = mockExecAsync;
  return { execFile };
});

import { fetchCredential } from "../../src/vault.js";

describe("fetchCredential", () => {
  const BW_SESSION = "test-bw-session";
  const ITEM_ID = "abc-item-123";

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("fetches password from login.password", async () => {
    const item = { id: ITEM_ID, name: "My Login", login: { password: "secret-pass" } };
    mockExecAsync.mockResolvedValueOnce({ stdout: JSON.stringify(item), stderr: "" });

    const result = await fetchCredential(ITEM_ID, "password", BW_SESSION);

    expect(result).toBe("secret-pass");
  });

  it("fetches username from login.username", async () => {
    const item = {
      id: ITEM_ID,
      name: "My Login",
      login: { username: "user@example.com", password: "pass" },
    };
    mockExecAsync.mockResolvedValueOnce({ stdout: JSON.stringify(item), stderr: "" });

    const result = await fetchCredential(ITEM_ID, "username", BW_SESSION);

    expect(result).toBe("user@example.com");
  });

  it("fetches notes from item.notes", async () => {
    const item = { id: ITEM_ID, name: "My Note", notes: "some notes here" };
    mockExecAsync.mockResolvedValueOnce({ stdout: JSON.stringify(item), stderr: "" });

    const result = await fetchCredential(ITEM_ID, "notes", BW_SESSION);

    expect(result).toBe("some notes here");
  });

  it("throws when notes is null", async () => {
    const item = { id: ITEM_ID, name: "My Note", notes: null };
    mockExecAsync.mockResolvedValueOnce({ stdout: JSON.stringify(item), stderr: "" });

    await expect(fetchCredential(ITEM_ID, "notes", BW_SESSION)).rejects.toThrow(
      `Field "notes" is empty or missing on item "${ITEM_ID}"`,
    );
  });

  it("throws when login.password is absent", async () => {
    const item = { id: ITEM_ID, name: "My Login", login: {} };
    mockExecAsync.mockResolvedValueOnce({ stdout: JSON.stringify(item), stderr: "" });

    await expect(fetchCredential(ITEM_ID, "password", BW_SESSION)).rejects.toThrow(
      `Field "password" is empty or missing on item "${ITEM_ID}"`,
    );
  });

  it("uses bw get totp command for totp field", async () => {
    mockExecAsync.mockResolvedValueOnce({ stdout: "123456\n", stderr: "" });

    const result = await fetchCredential(ITEM_ID, "totp", BW_SESSION);

    expect(result).toBe("123456");
    const [command, args] = mockExecAsync.mock.calls[0] as [string, string[], unknown];
    expect(command).toBe("bw");
    expect(args).toContain("totp");
    expect(args).not.toContain("item");
  });

  it("uses bw get item command for non-totp fields", async () => {
    const item = { id: ITEM_ID, name: "My Login", login: { password: "pw" } };
    mockExecAsync.mockResolvedValueOnce({ stdout: JSON.stringify(item), stderr: "" });

    await fetchCredential(ITEM_ID, "password", BW_SESSION);

    const [, args] = mockExecAsync.mock.calls[0] as [string, string[], unknown];
    expect(args).toContain("item");
    expect(args).not.toContain("totp");
  });

  it("passes -- separator before itemId to prevent flag injection", async () => {
    const item = { id: ITEM_ID, name: "item", login: { password: "pw" } };
    mockExecAsync.mockResolvedValueOnce({ stdout: JSON.stringify(item), stderr: "" });

    await fetchCredential(ITEM_ID, "password", BW_SESSION);

    const [, args] = mockExecAsync.mock.calls[0] as [string, string[], unknown];
    const separatorIndex = args.indexOf("--");
    expect(separatorIndex).toBeGreaterThanOrEqual(0);
    expect(args[separatorIndex + 1]).toBe(ITEM_ID);
  });

  it("passes bwSession via BW_SESSION env var instead of CLI arg", async () => {
    const item = { id: ITEM_ID, name: "item", login: { password: "pw" } };
    mockExecAsync.mockResolvedValueOnce({ stdout: JSON.stringify(item), stderr: "" });

    await fetchCredential(ITEM_ID, "password", BW_SESSION);

    const [, args, opts] = mockExecAsync.mock.calls[0] as [
      string,
      string[],
      { env?: Record<string, string> },
    ];
    expect(args).not.toContain("--session");
    expect(opts.env?.BW_SESSION).toBe(BW_SESSION);
  });

  it("does not include sensitive env vars in exec environment", async () => {
    process.env.SENSITIVE_TOKEN = "should-not-leak";
    const item = { id: ITEM_ID, name: "item", login: { password: "pw" } };
    mockExecAsync.mockResolvedValueOnce({ stdout: JSON.stringify(item), stderr: "" });

    await fetchCredential(ITEM_ID, "password", BW_SESSION);

    delete process.env.SENSITIVE_TOKEN;
    const [, , opts] = mockExecAsync.mock.calls[0] as [
      string,
      string[],
      { env?: Record<string, string> },
    ];
    expect(opts.env?.SENSITIVE_TOKEN).toBeUndefined();
  });

  it("throws for unsupported field name", async () => {
    const item = { id: ITEM_ID, name: "item", login: { password: "pw" } };
    mockExecAsync.mockResolvedValueOnce({ stdout: JSON.stringify(item), stderr: "" });

    await expect(fetchCredential(ITEM_ID, "card_number", BW_SESSION)).rejects.toThrow(
      "Unsupported field: card_number",
    );
  });
});

