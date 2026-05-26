import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { mockExecFileFn } = vi.hoisted(() => ({
  mockExecFileFn: vi.fn(),
}));

vi.mock("node:child_process", () => ({
  execFile: mockExecFileFn,
}));

import { BitwardenProvider } from "../../src/providers/bitwarden.js";

const UNLOCK_STDOUT = 'Info export BW_SESSION="sess-abc123"\n';

const ITEM_FIXTURE = JSON.stringify({
  id: "item-001",
  name: "My Service",
  login: {
    username: "alice",
    password: "hunter2",
    uris: [{ uri: "https://example.com" }],
  },
});

const SEARCH_FIXTURE = JSON.stringify([
  { id: "item-001", name: "My Service", login: { username: "alice" } },
  { id: "item-002", name: "Other", login: { username: "bob" } },
]);

function execOk(stdout: string) {
  return (...args: unknown[]) => {
    const cb = args[args.length - 1] as (
      err: null,
      result: { stdout: string; stderr: string },
    ) => void;
    cb(null, { stdout, stderr: "" });
  };
}

function execFail(err: Error) {
  return (...args: unknown[]) => {
    const cb = args[args.length - 1] as (err: Error) => void;
    cb(err);
  };
}

function sessionProvider(): BitwardenProvider {
  vi.stubEnv("BW_AUTH_MODE", "session");
  vi.stubEnv("BW_SESSION", "test-session");
  return BitwardenProvider.fromEnv();
}

function apikeyProvider(): BitwardenProvider {
  vi.stubEnv("BW_AUTH_MODE", "apikey");
  vi.stubEnv("BW_CLIENTID", "client-id");
  vi.stubEnv("BW_CLIENTSECRET", "client-secret");
  vi.stubEnv("BW_PASSWORD", "vault-password");
  return BitwardenProvider.fromEnv();
}

function setupApikeySequence(operationOutputs: string[]): void {
  mockExecFileFn.mockImplementationOnce(execOk(""));
  mockExecFileFn.mockImplementationOnce(execOk(UNLOCK_STDOUT));
  for (const out of operationOutputs) {
    mockExecFileFn.mockImplementationOnce(execOk(out));
  }
  mockExecFileFn.mockImplementationOnce(execOk(""));
}

describe("BitwardenProvider", () => {
  beforeEach(() => {
    mockExecFileFn.mockReset();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  describe("fromEnv()", () => {
    it("creates a session provider when BW_AUTH_MODE is session", () => {
      vi.stubEnv("BW_AUTH_MODE", "session");
      vi.stubEnv("BW_SESSION", "my-session-token");
      expect(() => BitwardenProvider.fromEnv()).not.toThrow();
    });

    it("creates an apikey provider when BW_AUTH_MODE is apikey", () => {
      vi.stubEnv("BW_AUTH_MODE", "apikey");
      vi.stubEnv("BW_CLIENTID", "cid");
      vi.stubEnv("BW_CLIENTSECRET", "csecret");
      vi.stubEnv("BW_PASSWORD", "pass");
      expect(() => BitwardenProvider.fromEnv()).not.toThrow();
    });

    it("defaults to session mode when BW_AUTH_MODE is absent", () => {
      vi.stubEnv("BW_SESSION", "some-session");
      expect(() => BitwardenProvider.fromEnv()).not.toThrow();
    });

    it("throws when session mode has an empty BW_SESSION", () => {
      vi.stubEnv("BW_AUTH_MODE", "session");
      vi.stubEnv("BW_SESSION", "");
      expect(() => BitwardenProvider.fromEnv()).toThrow();
    });

    it("throws when apikey mode has an empty BW_CLIENTID", () => {
      vi.stubEnv("BW_AUTH_MODE", "apikey");
      vi.stubEnv("BW_CLIENTID", "");
      vi.stubEnv("BW_CLIENTSECRET", "s");
      vi.stubEnv("BW_PASSWORD", "p");
      expect(() => BitwardenProvider.fromEnv()).toThrow();
    });
  });

  describe("search() – session mode", () => {
    it("calls bw list items with the correct session and query args", async () => {
      const provider = sessionProvider();
      mockExecFileFn.mockImplementationOnce(execOk(SEARCH_FIXTURE));

      await provider.search("My Service");

      expect(mockExecFileFn).toHaveBeenCalledOnce();
      const [cmd, args] = mockExecFileFn.mock.calls[0] as [string, string[]];
      expect(cmd).toBe("bw");
      expect(args).toContain("list");
      expect(args).toContain("items");
      expect(args).toContain("--session");
      expect(args).toContain("test-session");
      expect(args).toContain("--search");
      expect(args).toContain("My Service");
    });

    it("returns mapped id, name, and username for each result", async () => {
      const provider = sessionProvider();
      mockExecFileFn.mockImplementationOnce(execOk(SEARCH_FIXTURE));

      const results = await provider.search("anything");

      expect(results).toHaveLength(2);
      expect(results[0]).toEqual({ id: "item-001", name: "My Service", username: "alice" });
      expect(results[1]).toEqual({ id: "item-002", name: "Other", username: "bob" });
    });

    it("passes only PATH, HOME, LANG from process.env – no full env spread", async () => {
      const provider = sessionProvider();
      mockExecFileFn.mockImplementationOnce(execOk(SEARCH_FIXTURE));
      vi.stubEnv("SECRET_TOKEN", "should-not-leak");

      await provider.search("q");

      const opts = mockExecFileFn.mock.calls[0][2] as { env: Record<string, string> };
      expect(opts.env).not.toHaveProperty("SECRET_TOKEN");
      for (const key of Object.keys(opts.env)) {
        expect(["PATH", "HOME", "LANG"]).toContain(key);
      }
    });

    it("rejects when bw exits with a non-zero code", async () => {
      const provider = sessionProvider();
      mockExecFileFn.mockImplementationOnce(execFail(new Error("bw exited with code 1")));

      await expect(provider.search("anything")).rejects.toThrow("bw exited with code 1");
    });

    it("rejects when bw stdout is not valid JSON", async () => {
      const provider = sessionProvider();
      mockExecFileFn.mockImplementationOnce(execOk("not json"));

      await expect(provider.search("anything")).rejects.toThrow();
    });
  });

  describe("getItem() – session mode", () => {
    it("calls bw get item with the -- separator before the id", async () => {
      const provider = sessionProvider();
      mockExecFileFn.mockImplementationOnce(execOk(ITEM_FIXTURE));

      await provider.getItem("item-001");

      const [cmd, args] = mockExecFileFn.mock.calls[0] as [string, string[]];
      expect(cmd).toBe("bw");
      expect(args).toContain("get");
      expect(args).toContain("item");
      expect(args).toContain("--session");
      expect(args).toContain("test-session");
      const dashDashIdx = args.indexOf("--");
      expect(dashDashIdx).toBeGreaterThan(-1);
      expect(args[dashDashIdx + 1]).toBe("item-001");
    });

    it("returns a parsed VaultItem with login credentials", async () => {
      const provider = sessionProvider();
      mockExecFileFn.mockImplementationOnce(execOk(ITEM_FIXTURE));

      const item = await provider.getItem("item-001");

      expect(item.id).toBe("item-001");
      expect(item.name).toBe("My Service");
      expect(item.login?.username).toBe("alice");
      expect(item.login?.password).toBe("hunter2");
    });

    it("rejects when bw stdout fails vaultItemSchema validation", async () => {
      const provider = sessionProvider();
      mockExecFileFn.mockImplementationOnce(execOk(JSON.stringify({ id: "x" })));

      await expect(provider.getItem("x")).rejects.toThrow();
    });

    it("rejects when bw exits with an error", async () => {
      const provider = sessionProvider();
      mockExecFileFn.mockImplementationOnce(execFail(new Error("not found")));

      await expect(provider.getItem("missing-id")).rejects.toThrow("not found");
    });
  });

  describe("getTotp() – session mode", () => {
    it("calls bw get totp with the -- separator before the id", async () => {
      const provider = sessionProvider();
      mockExecFileFn.mockImplementationOnce(execOk("654321\n"));

      await provider.getTotp("item-001");

      const [cmd, args] = mockExecFileFn.mock.calls[0] as [string, string[]];
      expect(cmd).toBe("bw");
      expect(args).toContain("get");
      expect(args).toContain("totp");
      const dashDashIdx = args.indexOf("--");
      expect(dashDashIdx).toBeGreaterThan(-1);
      expect(args[dashDashIdx + 1]).toBe("item-001");
    });

    it("returns the TOTP code with surrounding whitespace stripped", async () => {
      const provider = sessionProvider();
      mockExecFileFn.mockImplementationOnce(execOk("  654321\n  "));

      const totp = await provider.getTotp("item-001");

      expect(totp).toBe("654321");
    });

    it("rejects when bw exits with an error", async () => {
      const provider = sessionProvider();
      mockExecFileFn.mockImplementationOnce(execFail(new Error("totp not configured")));

      await expect(provider.getTotp("item-001")).rejects.toThrow("totp not configured");
    });
  });

  describe("apikey mode – login/unlock/logout lifecycle", () => {
    it("passes BW_CLIENTID and BW_CLIENTSECRET to the login call", async () => {
      const provider = apikeyProvider();
      setupApikeySequence([ITEM_FIXTURE]);

      await provider.getItem("item-001");

      const [, , loginOpts] = mockExecFileFn.mock.calls[0] as [string, string[], { env: Record<string, string> }];
      expect(loginOpts.env["BW_CLIENTID"]).toBe("client-id");
      expect(loginOpts.env["BW_CLIENTSECRET"]).toBe("client-secret");
    });

    it("passes BW_PASSWORD to the unlock call", async () => {
      const provider = apikeyProvider();
      setupApikeySequence([ITEM_FIXTURE]);

      await provider.getItem("item-001");

      const [, unlockArgs, unlockOpts] = mockExecFileFn.mock.calls[1] as [string, string[], { env: Record<string, string> }];
      expect(unlockArgs).toContain("unlock");
      expect(unlockOpts.env["BW_PASSWORD"]).toBe("vault-password");
    });

    it("uses the extracted BW_SESSION token from unlock for the operation", async () => {
      const provider = apikeyProvider();
      setupApikeySequence([ITEM_FIXTURE]);

      await provider.getItem("item-001");

      const [, opArgs] = mockExecFileFn.mock.calls[2] as [string, string[]];
      expect(opArgs).toContain("sess-abc123");
    });

    it("calls bw logout after the operation completes", async () => {
      const provider = apikeyProvider();
      setupApikeySequence([ITEM_FIXTURE]);

      await provider.getItem("item-001");

      const lastCall = mockExecFileFn.mock.calls[mockExecFileFn.mock.calls.length - 1];
      const [, lastArgs] = lastCall as [string, string[]];
      expect(lastArgs).toContain("logout");
    });

    it("makes exactly four bw calls for one apikey operation: login, unlock, op, logout", async () => {
      const provider = apikeyProvider();
      setupApikeySequence([SEARCH_FIXTURE]);

      await provider.search("test");

      expect(mockExecFileFn).toHaveBeenCalledTimes(4);
    });

    it("continues when bw login returns 'already logged in'", async () => {
      const provider = apikeyProvider();
      const alreadyLoggedInErr = Object.assign(new Error("already logged in"), {
        stderr: "You are already logged in as user@example.com.",
      });
      mockExecFileFn
        .mockImplementationOnce(execFail(alreadyLoggedInErr))
        .mockImplementationOnce(execOk(UNLOCK_STDOUT))
        .mockImplementationOnce(execOk(ITEM_FIXTURE))
        .mockImplementationOnce(execOk(""));

      const item = await provider.getItem("item-001");
      expect(item.id).toBe("item-001");
    });

    it("propagates non-'already-logged-in' login errors to the caller", async () => {
      const provider = apikeyProvider();
      mockExecFileFn.mockImplementationOnce(execFail(new Error("network unreachable")));

      await expect(provider.getItem("item-001")).rejects.toThrow("network unreachable");
    });

    it("rejects when unlock stdout does not contain a BW_SESSION token", async () => {
      const provider = apikeyProvider();
      mockExecFileFn
        .mockImplementationOnce(execOk(""))
        .mockImplementationOnce(execOk("unlock succeeded but no session here"));

      await expect(provider.getItem("item-001")).rejects.toThrow("Failed to extract BW_SESSION");
    });

    it("resolves even when bw logout fails because cleanup is best-effort", async () => {
      const provider = apikeyProvider();
      mockExecFileFn
        .mockImplementationOnce(execOk(""))
        .mockImplementationOnce(execOk(UNLOCK_STDOUT))
        .mockImplementationOnce(execOk(ITEM_FIXTURE))
        .mockImplementationOnce(execFail(new Error("logout failed")));

      await expect(provider.getItem("item-001")).resolves.toMatchObject({ id: "item-001" });
    });
  });

  describe("apikey mode – queue serialization", () => {
    it("serializes concurrent requests so full lifecycle sequences do not interleave", async () => {
      const provider = apikeyProvider();
      const callOrder: string[] = [];

      mockExecFileFn
        .mockImplementationOnce((...args: unknown[]) => { callOrder.push("login1"); execOk("")(...args); })
        .mockImplementationOnce((...args: unknown[]) => { callOrder.push("unlock1"); execOk(UNLOCK_STDOUT)(...args); })
        .mockImplementationOnce((...args: unknown[]) => { callOrder.push("op1"); execOk(SEARCH_FIXTURE)(...args); })
        .mockImplementationOnce((...args: unknown[]) => { callOrder.push("logout1"); execOk("")(...args); })
        .mockImplementationOnce((...args: unknown[]) => { callOrder.push("login2"); execOk("")(...args); })
        .mockImplementationOnce((...args: unknown[]) => { callOrder.push("unlock2"); execOk(UNLOCK_STDOUT)(...args); })
        .mockImplementationOnce((...args: unknown[]) => { callOrder.push("op2"); execOk(SEARCH_FIXTURE)(...args); })
        .mockImplementationOnce((...args: unknown[]) => { callOrder.push("logout2"); execOk("")(...args); });

      await Promise.all([provider.search("a"), provider.search("b")]);

      expect(callOrder).toEqual([
        "login1", "unlock1", "op1", "logout1",
        "login2", "unlock2", "op2", "logout2",
      ]);
    });

    it("processes a second request after the first fails without blocking the queue", async () => {
      const provider = apikeyProvider();

      mockExecFileFn
        .mockImplementationOnce(execOk(""))
        .mockImplementationOnce(execFail(new Error("unlock failed")))
        .mockImplementationOnce(execOk(""))
        .mockImplementationOnce(execOk(UNLOCK_STDOUT))
        .mockImplementationOnce(execOk(SEARCH_FIXTURE))
        .mockImplementationOnce(execOk(""));

      const first = provider.search("fail");
      const second = provider.search("ok");

      await expect(first).rejects.toThrow("unlock failed");
      await expect(second).resolves.toHaveLength(2);
    });
  });
});
