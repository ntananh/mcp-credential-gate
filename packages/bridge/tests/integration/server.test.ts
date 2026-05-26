import {
  describe,
  it,
  expect,
  vi,
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
} from "vitest";
import { createHmac, randomUUID } from "node:crypto";
import type { Server } from "node:http";

// ---------------------------------------------------------------------------
// Hoisted mutable state shared between vi.mock factories and tests.
// ---------------------------------------------------------------------------
const serverRef = vi.hoisted(
  (): { value: Server | null } => ({ value: null }),
);

const allowedIps = vi.hoisted(
  (): string[] => ["127.0.0.1", "::1", "::ffff:127.0.0.1"],
);

const fetchCredentialMock = vi.hoisted(() => vi.fn());
const executeCommandMock = vi.hoisted(() => vi.fn());
const executeBrowserFillMock = vi.hoisted(() => vi.fn());

// ---------------------------------------------------------------------------
// Mock node:http so we can capture the Server instance created by startServer().
// ---------------------------------------------------------------------------
vi.mock("node:http", async () => {
  // eslint-disable-next-line @typescript-eslint/consistent-type-imports -- vitest importActual pattern
  const actual = await vi.importActual<typeof import("node:http")>("node:http");
  return {
    ...actual,
    createServer: (handler: Parameters<(typeof actual)["createServer"]>[0]) => {
      const server = actual.createServer(handler);
      serverRef.value = server;
      return server;
    },
  };
});

// ---------------------------------------------------------------------------
// Mock config so the server uses a fixed secret, known port, and our allowedIps
// reference (same array object so splice/push mutations are reflected).
// ---------------------------------------------------------------------------
vi.mock("../../src/config.js", () => ({
  loadBridgeConfig: () => ({
    port: 13201,
    hmacSecret: "x".repeat(32),
    allowedIps,
    commandAllowlist: ["/bin/echo"],
    browserAllowedDomains: ["example.com"],
    browserCdpPort: 9222,
    maxStdoutBytes: 1_048_576,
    vaultProvider: "bitwarden",
    bwSession: "test-session",
    tlsCert: undefined,
    tlsKey: undefined,
  }),
}));

vi.mock("../../src/vault.js", () => ({ fetchCredential: fetchCredentialMock }));
vi.mock("../../src/executors/exec.js", () => ({ executeCommand: executeCommandMock }));
vi.mock("../../src/executors/browser-fill.js", () => ({
  executeBrowserFill: executeBrowserFillMock,
}));

// Import server module after mocks are registered. The module calls startServer()
// as a side effect, which binds the HTTP server via our mocked createServer.
await import("../../src/server.js");

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const HOST = "127.0.0.1";
const PORT = 13201;
const SECRET = "x".repeat(32);

function sign(body: string, timestamp: number, requestId: string): string {
  return createHmac("sha256", SECRET)
    .update(`${timestamp}.${requestId}.${body}`)
    .digest("hex");
}

interface RequestOptions {
  method?: string;
  path?: string;
  headers?: Record<string, string>;
  body?: string;
}

async function request(opts: RequestOptions): Promise<{ status: number; body: unknown }> {
  const http = await import("node:http");
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: HOST,
        port: PORT,
        path: opts.path ?? "/execute",
        method: opts.method ?? "POST",
        headers: {
          "Content-Type": "application/json",
          ...opts.headers,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString();
          resolve({ status: res.statusCode ?? 0, body: JSON.parse(text) });
        });
      },
    );
    req.on("error", reject);
    if (opts.body) {
      req.write(opts.body);
    }
    req.end();
  });
}

function makeExecBody(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    requestId: randomUUID(),
    itemId: "item-1",
    field: "password",
    executor: "exec",
    execConfig: { command: "echo", args: [] },
    timestamp: Date.now(),
    ...overrides,
  });
}

function signedHeaders(
  body: string,
  override: Record<string, string> = {},
): Record<string, string> {
  const ts = Date.now();
  const rid = randomUUID();
  return {
    "x-bridge-timestamp": String(ts),
    "x-bridge-request-id": rid,
    "x-bridge-signature": sign(body, ts, rid),
    ...override,
  };
}

// ---------------------------------------------------------------------------
// Wait for server to start listening before running any test.
// ---------------------------------------------------------------------------
beforeAll(
  () =>
    new Promise<void>((resolve) => {
      if (serverRef.value?.listening) {
        resolve();
        return;
      }
      serverRef.value?.once("listening", () => resolve());
    }),
  10_000,
);

afterAll(
  () =>
    new Promise<void>((resolve) => {
      serverRef.value?.close(() => resolve());
    }),
);

beforeEach(() => {
  vi.clearAllMocks();
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------
describe("bridge server", () => {
  describe("routing", () => {
    it("returns 404 for GET /execute", async () => {
      const { status } = await request({ method: "GET" });
      expect(status).toBe(404);
    });

    it("returns 404 for POST /unknown-path", async () => {
      const { status } = await request({ path: "/unknown-path" });
      expect(status).toBe(404);
    });
  });

  describe("IP allowlist", () => {
    afterEach(() => {
      // Restore the default IPs after each test in this block.
      allowedIps.splice(0, allowedIps.length, "127.0.0.1", "::1", "::ffff:127.0.0.1");
    });

    it("returns 403 when request IP is not in allowlist", async () => {
      allowedIps.splice(0); // empty the allowlist
      const body = makeExecBody();
      const { status } = await request({ body, headers: signedHeaders(body) });
      expect(status).toBe(403);
    });
  });

  describe("authentication headers", () => {
    it("returns 400 when all auth headers are missing", async () => {
      const body = makeExecBody();
      const { status } = await request({ body });
      expect(status).toBe(400);
    });

    it("returns 400 when signature header is missing", async () => {
      const body = makeExecBody();
      const headers = signedHeaders(body);
      delete headers["x-bridge-signature"];
      const { status } = await request({ body, headers });
      expect(status).toBe(400);
    });

    it("returns 400 when timestamp is not a number", async () => {
      const body = makeExecBody();
      const headers = signedHeaders(body);
      headers["x-bridge-timestamp"] = "not-a-number";
      const { status } = await request({ body, headers });
      expect(status).toBe(400);
    });
  });

  describe("request body", () => {
    it("returns 413 when body exceeds 1 MB", async () => {
      const largePart = "x".repeat(1_048_577);
      const body = JSON.stringify({ data: largePart });
      const ts = Date.now();
      const rid = randomUUID();
      const { status } = await request({
        body,
        headers: {
          "x-bridge-timestamp": String(ts),
          "x-bridge-request-id": rid,
          "x-bridge-signature": sign(body, ts, rid),
        },
      });
      expect(status).toBe(413);
    });
  });

  describe("HMAC validation", () => {
    it("returns 403 for invalid HMAC signature", async () => {
      const body = makeExecBody();
      const { status } = await request({
        body,
        headers: {
          "x-bridge-timestamp": String(Date.now()),
          "x-bridge-request-id": randomUUID(),
          "x-bridge-signature": "0".repeat(64),
        },
      });
      expect(status).toBe(403);
    });
  });

  describe("nonce replay protection", () => {
    it("returns 409 when the same requestId is used twice", async () => {
      fetchCredentialMock.mockResolvedValue("cred");
      executeCommandMock.mockResolvedValue({ stdout: "ok", stderr: "" });

      const requestId = randomUUID();
      const body = makeExecBody({ requestId });
      const ts = Date.now();
      const sig = sign(body, ts, requestId);
      const headers = {
        "x-bridge-timestamp": String(ts),
        "x-bridge-request-id": requestId,
        "x-bridge-signature": sig,
      };

      const first = await request({ body, headers });
      expect(first.status).toBe(200);

      const second = await request({ body, headers });
      expect(second.status).toBe(409);
    });
  });

  describe("schema validation", () => {
    it("returns 400 when request body fails schema validation", async () => {
      const body = JSON.stringify({ not: "valid" });
      const { status } = await request({ body, headers: signedHeaders(body) });
      expect(status).toBe(400);
    });
  });

  describe("executor dispatch — exec", () => {
    it("returns 200 with stdout on successful exec", async () => {
      fetchCredentialMock.mockResolvedValue("my-cred");
      executeCommandMock.mockResolvedValue({ stdout: "hello world", stderr: "" });

      const body = makeExecBody();
      const { status, body: resBody } = await request({
        body,
        headers: signedHeaders(body),
      });

      expect(status).toBe(200);
      expect((resBody as { success: boolean }).success).toBe(true);
      expect((resBody as { stdout: string }).stdout).toBe("hello world");
    });

    it("returns 400 when exec executor is requested without execConfig", async () => {
      const body = JSON.stringify({
        requestId: randomUUID(),
        itemId: "item-1",
        field: "password",
        executor: "exec",
        timestamp: Date.now(),
      });
      const { status } = await request({ body, headers: signedHeaders(body) });
      expect(status).toBe(400);
    });

    it("returns 500 when vault fetch fails", async () => {
      fetchCredentialMock.mockRejectedValue(new Error("vault unavailable"));

      const body = makeExecBody();
      const { status, body: resBody } = await request({
        body,
        headers: signedHeaders(body),
      });

      expect(status).toBe(500);
      expect((resBody as { error: string }).error).toMatch(/vault/i);
    });

    it("returns 500 when executor throws", async () => {
      fetchCredentialMock.mockResolvedValue("cred");
      executeCommandMock.mockRejectedValue(new Error("command not in allowlist"));

      const body = makeExecBody();
      const { status, body: resBody } = await request({
        body,
        headers: signedHeaders(body),
      });

      expect(status).toBe(500);
      expect((resBody as { success: boolean }).success).toBe(false);
    });
  });

  describe("executor dispatch — browser-fill", () => {
    it("returns 200 on successful browser-fill", async () => {
      fetchCredentialMock.mockResolvedValue("cred");
      executeBrowserFillMock.mockResolvedValue({
        success: false,
        message: "Browser-fill executor not yet implemented",
      });

      const body = JSON.stringify({
        requestId: randomUUID(),
        itemId: "item-1",
        field: "password",
        executor: "browser-fill",
        browserConfig: {
          url: "https://example.com",
          steps: [{ selector: "#pass", action: "fill" }],
        },
        timestamp: Date.now(),
      });
      const { status } = await request({ body, headers: signedHeaders(body) });
      expect(status).toBe(200);
    });
  });

  describe("rate limiting", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it("returns 429 after 20 requests within a 60-second window", async () => {
      // Use fake timers set far in the future so a fresh rate-limit window opens.
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2099-06-01T00:00:00Z"));

      // All requests use an invalid signature so we only care about rate-limit responses.
      const makeRateLimitRequest = async (): Promise<number> => {
        const body = makeExecBody();
        const ts = Date.now();
        const rid = randomUUID();
        const { status } = await request({
          body,
          headers: {
            "x-bridge-timestamp": String(ts),
            "x-bridge-request-id": rid,
            "x-bridge-signature": "0".repeat(64),
          },
        });
        return status;
      };

      // First 20 should be rejected by HMAC (403), not rate limit.
      for (let i = 0; i < 20; i++) {
        const status = await makeRateLimitRequest();
        expect(status).toBe(403);
      }

      // 21st request in the same window should be rate-limited.
      const status21 = await makeRateLimitRequest();
      expect(status21).toBe(429);
    });
  });
});

