import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { EventEmitter } from "node:events";
import { createHmac } from "node:crypto";
import { request as httpRequest } from "node:http";
import type { ClientRequest, IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { readFileSync } from "node:fs";
import { BridgeClient } from "../../src/bridge-client.js";
import type { BridgeRequest } from "../../src/bridge-client.js";

vi.mock("node:http", () => ({ request: vi.fn() }));
vi.mock("node:https", () => ({ request: vi.fn() }));
vi.mock("node:fs", () => ({ readFileSync: vi.fn() }));

const HMAC_SECRET = "test-secret";
const HTTP_URL = "http://localhost:3001";
const HTTPS_URL = "https://bridge.example.com";
const FAKE_CA = Buffer.from("fake-ca-cert");
const VALID_RESPONSE = { requestId: "req-abc", success: true, stdout: "output" };
const FIXED_TIMESTAMP = 1_700_000_000_000;

function makeSampleRequest(overrides: Partial<BridgeRequest> = {}): BridgeRequest {
  return {
    requestId: "req-abc",
    itemId: "item-xyz",
    field: "password",
    executor: "exec",
    timestamp: 1_000_000,
    ...overrides,
  };
}

type MockReq = EventEmitter & {
  write: ReturnType<typeof vi.fn>;
  end: ReturnType<typeof vi.fn>;
  destroy: ReturnType<typeof vi.fn>;
};

type MockRes = EventEmitter & { statusCode?: number };

// Structural interface satisfied by both vi.mocked(httpRequest) and vi.mocked(httpsRequest).
interface MockableRequest {
  mockImplementation(fn: (...args: never[]) => unknown): void;
}

function createMockReq(): MockReq {
  const req = new EventEmitter() as unknown as MockReq;
  req.write = vi.fn();
  req.end = vi.fn();
  req.destroy = vi.fn();
  return req;
}

function createMockRes(statusCode?: number): MockRes {
  const res = new EventEmitter() as unknown as MockRes;
  res.statusCode = statusCode;
  return res;
}

function computeExpectedSignature(
  body: string,
  secret: string,
  timestamp: number,
  requestId: string,
): string {
  const payload = `${timestamp}.${requestId}.${body}`;
  return createHmac("sha256", secret).update(payload).digest("hex");
}

/**
 * Configures requestMock to synchronously deliver a response when execute() is called.
 * Returns the MockReq so tests can assert on write/end calls.
 */
function setupSyncResponse(
  requestMock: MockableRequest,
  statusCode: number,
  responseData: unknown,
): MockReq {
  const mockReq = createMockReq();
  const mockRes = createMockRes(statusCode);

  (requestMock as ReturnType<typeof vi.fn>).mockImplementation(
    ((_opts: unknown, cb: ((res: IncomingMessage) => void) | undefined) => {
      cb?.(mockRes as unknown as IncomingMessage);
      mockRes.emit("data", Buffer.from(JSON.stringify(responseData)));
      mockRes.emit("end");
      return mockReq as unknown as ClientRequest;
    }) as never,
  );

  return mockReq;
}

/**
 * Configures requestMock to hang without delivering a response.
 * Tests emit "timeout" or "error" on the returned MockReq to drive failure paths.
 */
function setupHangingRequest(requestMock: MockableRequest): MockReq {
  const mockReq = createMockReq();

  (requestMock as ReturnType<typeof vi.fn>).mockImplementation(
    ((_opts: unknown, _cb: unknown) => {
      return mockReq as unknown as ClientRequest;
    }) as never,
  );

  return mockReq;
}

describe("BridgeClient", () => {
  beforeEach(() => {
    vi.mocked(readFileSync).mockReturnValue(FAKE_CA);
  });

  afterEach(() => {
    vi.resetAllMocks();
  });

  describe("HMAC signature", () => {
    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(FIXED_TIMESTAMP);
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("sends X-Bridge-Signature that is HMAC-SHA256 of timestamp.requestId.body", async () => {
      const client = new BridgeClient(HTTP_URL, HMAC_SECRET);
      const request = makeSampleRequest();
      setupSyncResponse(vi.mocked(httpRequest), 200, VALID_RESPONSE);

      await client.execute(request);

      const body = JSON.stringify(request);
      const expected = computeExpectedSignature(
        body,
        HMAC_SECRET,
        FIXED_TIMESTAMP,
        request.requestId,
      );
      const opts = vi.mocked(httpRequest).mock.calls[0][0] as {
        headers: Record<string, string>;
      };
      expect(opts.headers["X-Bridge-Signature"]).toBe(expected);
    });

    it("uses the hmacSecret passed to the constructor when computing the signature", async () => {
      const secret = "a-different-secret";
      const client = new BridgeClient(HTTP_URL, secret);
      const request = makeSampleRequest();
      setupSyncResponse(vi.mocked(httpRequest), 200, VALID_RESPONSE);

      await client.execute(request);

      const body = JSON.stringify(request);
      const correctSig = computeExpectedSignature(body, secret, FIXED_TIMESTAMP, request.requestId);
      const wrongSig = computeExpectedSignature(body, "wrong-secret", FIXED_TIMESTAMP, request.requestId);
      const opts = vi.mocked(httpRequest).mock.calls[0][0] as {
        headers: Record<string, string>;
      };

      expect(opts.headers["X-Bridge-Signature"]).toBe(correctSig);
      expect(opts.headers["X-Bridge-Signature"]).not.toBe(wrongSig);
    });
  });

  describe("request headers", () => {
    it("sends Content-Type: application/json", async () => {
      const client = new BridgeClient(HTTP_URL, HMAC_SECRET);
      setupSyncResponse(vi.mocked(httpRequest), 200, VALID_RESPONSE);

      await client.execute(makeSampleRequest());

      const opts = vi.mocked(httpRequest).mock.calls[0][0] as {
        headers: Record<string, string>;
      };
      expect(opts.headers["Content-Type"]).toBe("application/json");
    });

    it("sends Content-Length matching the byte length of the serialized body", async () => {
      const client = new BridgeClient(HTTP_URL, HMAC_SECRET);
      const request = makeSampleRequest();
      setupSyncResponse(vi.mocked(httpRequest), 200, VALID_RESPONSE);

      await client.execute(request);

      const body = JSON.stringify(request);
      const opts = vi.mocked(httpRequest).mock.calls[0][0] as {
        headers: Record<string, string>;
      };
      expect(opts.headers["Content-Length"]).toBe(String(Buffer.byteLength(body)));
    });

    it("sends X-Bridge-Timestamp as a string of the current epoch milliseconds", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(FIXED_TIMESTAMP);

      try {
        const client = new BridgeClient(HTTP_URL, HMAC_SECRET);
        setupSyncResponse(vi.mocked(httpRequest), 200, VALID_RESPONSE);

        await client.execute(makeSampleRequest());

        const opts = vi.mocked(httpRequest).mock.calls[0][0] as {
          headers: Record<string, string>;
        };
        expect(opts.headers["X-Bridge-Timestamp"]).toBe(String(FIXED_TIMESTAMP));
      } finally {
        vi.useRealTimers();
      }
    });

    it("sends X-Bridge-Request-Id matching the request requestId", async () => {
      const client = new BridgeClient(HTTP_URL, HMAC_SECRET);
      const request = makeSampleRequest({ requestId: "unique-id-xyz" });
      setupSyncResponse(vi.mocked(httpRequest), 200, {
        ...VALID_RESPONSE,
        requestId: "unique-id-xyz",
      });

      await client.execute(request);

      const opts = vi.mocked(httpRequest).mock.calls[0][0] as {
        headers: Record<string, string>;
      };
      expect(opts.headers["X-Bridge-Request-Id"]).toBe("unique-id-xyz");
    });

    it("uses POST as the request method", async () => {
      const client = new BridgeClient(HTTP_URL, HMAC_SECRET);
      setupSyncResponse(vi.mocked(httpRequest), 200, VALID_RESPONSE);

      await client.execute(makeSampleRequest());

      const opts = vi.mocked(httpRequest).mock.calls[0][0] as { method: string };
      expect(opts.method).toBe("POST");
    });

    it("sets timeout to 60 seconds", async () => {
      const client = new BridgeClient(HTTP_URL, HMAC_SECRET);
      setupSyncResponse(vi.mocked(httpRequest), 200, VALID_RESPONSE);

      await client.execute(makeSampleRequest());

      const opts = vi.mocked(httpRequest).mock.calls[0][0] as { timeout: number };
      expect(opts.timeout).toBe(60_000);
    });
  });

  describe("URL and transport routing", () => {
    it("uses node:http for http:// URLs and does not call node:https", async () => {
      const client = new BridgeClient(HTTP_URL, HMAC_SECRET);
      setupSyncResponse(vi.mocked(httpRequest), 200, VALID_RESPONSE);

      await client.execute(makeSampleRequest());

      expect(vi.mocked(httpRequest)).toHaveBeenCalledOnce();
      expect(vi.mocked(httpsRequest)).not.toHaveBeenCalled();
    });

    it("uses node:https for https:// URLs and does not call node:http", async () => {
      const client = new BridgeClient(HTTPS_URL, HMAC_SECRET);
      setupSyncResponse(vi.mocked(httpsRequest), 200, VALID_RESPONSE);

      await client.execute(makeSampleRequest());

      expect(vi.mocked(httpsRequest)).toHaveBeenCalledOnce();
      expect(vi.mocked(httpRequest)).not.toHaveBeenCalled();
    });

    it("sets the request path to /execute", async () => {
      const client = new BridgeClient(HTTP_URL, HMAC_SECRET);
      setupSyncResponse(vi.mocked(httpRequest), 200, VALID_RESPONSE);

      await client.execute(makeSampleRequest());

      const opts = vi.mocked(httpRequest).mock.calls[0][0] as { path: string };
      expect(opts.path).toBe("/execute");
    });

    it("sets hostname from the URL", async () => {
      const client = new BridgeClient("http://bridge.internal:9000", HMAC_SECRET);
      setupSyncResponse(vi.mocked(httpRequest), 200, VALID_RESPONSE);

      await client.execute(makeSampleRequest());

      const opts = vi.mocked(httpRequest).mock.calls[0][0] as { hostname: string };
      expect(opts.hostname).toBe("bridge.internal");
    });

    it("uses the explicit port from the URL", async () => {
      const client = new BridgeClient("http://bridge.internal:9000", HMAC_SECRET);
      setupSyncResponse(vi.mocked(httpRequest), 200, VALID_RESPONSE);

      await client.execute(makeSampleRequest());

      const opts = vi.mocked(httpRequest).mock.calls[0][0] as { port: string | number };
      expect(opts.port).toBe("9000");
    });

    it("defaults port to 80 for http:// when no port is specified", async () => {
      const client = new BridgeClient("http://bridge.internal", HMAC_SECRET);
      setupSyncResponse(vi.mocked(httpRequest), 200, VALID_RESPONSE);

      await client.execute(makeSampleRequest());

      const opts = vi.mocked(httpRequest).mock.calls[0][0] as { port: string | number };
      expect(opts.port).toBe(80);
    });

    it("defaults port to 443 for https:// when no port is specified", async () => {
      const client = new BridgeClient(HTTPS_URL, HMAC_SECRET);
      setupSyncResponse(vi.mocked(httpsRequest), 200, VALID_RESPONSE);

      await client.execute(makeSampleRequest());

      const opts = vi.mocked(httpsRequest).mock.calls[0][0] as { port: string | number };
      expect(opts.port).toBe(443);
    });
  });

  describe("TLS / CA certificate", () => {
    it("passes ca buffer in options for https:// URL when tlsCaPath is provided", async () => {
      const client = new BridgeClient(HTTPS_URL, HMAC_SECRET, "/certs/ca.pem");
      setupSyncResponse(vi.mocked(httpsRequest), 200, VALID_RESPONSE);

      await client.execute(makeSampleRequest());

      expect(vi.mocked(readFileSync)).toHaveBeenCalledWith("/certs/ca.pem");
      const opts = vi.mocked(httpsRequest).mock.calls[0][0] as { ca?: Buffer };
      expect(opts.ca).toEqual(FAKE_CA);
    });

    it("omits ca from options for http:// URLs even when tlsCaPath is provided", async () => {
      const client = new BridgeClient(HTTP_URL, HMAC_SECRET, "/certs/ca.pem");
      setupSyncResponse(vi.mocked(httpRequest), 200, VALID_RESPONSE);

      await client.execute(makeSampleRequest());

      const opts = vi.mocked(httpRequest).mock.calls[0][0] as { ca?: Buffer };
      expect(opts.ca).toBeUndefined();
    });

    it("omits ca from options when no tlsCaPath is provided", async () => {
      const client = new BridgeClient(HTTPS_URL, HMAC_SECRET);
      setupSyncResponse(vi.mocked(httpsRequest), 200, VALID_RESPONSE);

      await client.execute(makeSampleRequest());

      const opts = vi.mocked(httpsRequest).mock.calls[0][0] as { ca?: Buffer };
      expect(opts.ca).toBeUndefined();
    });

    it("does not call readFileSync when no tlsCaPath is provided", () => {
      new BridgeClient(HTTP_URL, HMAC_SECRET);

      expect(vi.mocked(readFileSync)).not.toHaveBeenCalled();
    });
  });

  describe("successful response parsing", () => {
    it("resolves with the parsed BridgeResponse on a valid 200 response", async () => {
      const client = new BridgeClient(HTTP_URL, HMAC_SECRET);
      const response = { requestId: "req-abc", success: true, stdout: "done", stderr: "" };
      setupSyncResponse(vi.mocked(httpRequest), 200, response);

      const result = await client.execute(makeSampleRequest());

      expect(result).toEqual(response);
    });

    it("resolves when optional fields stdout, stderr, and error are absent", async () => {
      const client = new BridgeClient(HTTP_URL, HMAC_SECRET);
      setupSyncResponse(vi.mocked(httpRequest), 200, { requestId: "req-abc", success: false });

      const result = await client.execute(makeSampleRequest());

      expect(result.requestId).toBe("req-abc");
      expect(result.success).toBe(false);
      expect(result.stdout).toBeUndefined();
      expect(result.stderr).toBeUndefined();
      expect(result.error).toBeUndefined();
    });

    it("resolves on 201 Created status code", async () => {
      const client = new BridgeClient(HTTP_URL, HMAC_SECRET);
      setupSyncResponse(vi.mocked(httpRequest), 201, VALID_RESPONSE);

      await expect(client.execute(makeSampleRequest())).resolves.toEqual(VALID_RESPONSE);
    });

    it("reassembles the body from multiple data chunks before parsing", async () => {
      const client = new BridgeClient(HTTP_URL, HMAC_SECRET);
      const response = { requestId: "req-abc", success: true };
      const json = JSON.stringify(response);
      const mockReq = createMockReq();
      const mockRes = createMockRes(200);

      vi.mocked(httpRequest).mockImplementation(
        ((_opts: unknown, cb: ((res: IncomingMessage) => void) | undefined) => {
          cb?.(mockRes as unknown as IncomingMessage);
          mockRes.emit("data", Buffer.from(json.slice(0, 10)));
          mockRes.emit("data", Buffer.from(json.slice(10)));
          mockRes.emit("end");
          return mockReq as unknown as ClientRequest;
        }) as never,
      );

      const result = await client.execute(makeSampleRequest());
      expect(result).toEqual(response);
    });
  });

  describe("invalid response handling", () => {
    it("rejects with an invalid JSON message when the body is malformed", async () => {
      const client = new BridgeClient(HTTP_URL, HMAC_SECRET);
      const mockReq = createMockReq();
      const mockRes = createMockRes(200);

      vi.mocked(httpRequest).mockImplementation(
        ((_opts: unknown, cb: ((res: IncomingMessage) => void) | undefined) => {
          cb?.(mockRes as unknown as IncomingMessage);
          mockRes.emit("data", Buffer.from("{not valid json}"));
          mockRes.emit("end");
          return mockReq as unknown as ClientRequest;
        }) as never,
      );

      await expect(client.execute(makeSampleRequest())).rejects.toThrow(
        "Bridge returned invalid JSON",
      );
    });

    it("rejects when the response is missing the required requestId field", async () => {
      const client = new BridgeClient(HTTP_URL, HMAC_SECRET);
      setupSyncResponse(vi.mocked(httpRequest), 200, { success: true });

      await expect(client.execute(makeSampleRequest())).rejects.toThrow(
        "Invalid bridge response",
      );
    });

    it("rejects when the response is missing the required success field", async () => {
      const client = new BridgeClient(HTTP_URL, HMAC_SECRET);
      setupSyncResponse(vi.mocked(httpRequest), 200, { requestId: "req-abc" });

      await expect(client.execute(makeSampleRequest())).rejects.toThrow(
        "Invalid bridge response",
      );
    });

    it("rejects when the success field has the wrong type", async () => {
      const client = new BridgeClient(HTTP_URL, HMAC_SECRET);
      setupSyncResponse(vi.mocked(httpRequest), 200, { requestId: "req-abc", success: "yes" });

      await expect(client.execute(makeSampleRequest())).rejects.toThrow(
        "Invalid bridge response",
      );
    });

    it("rejects when the response is an empty object", async () => {
      const client = new BridgeClient(HTTP_URL, HMAC_SECRET);
      setupSyncResponse(vi.mocked(httpRequest), 200, {});

      await expect(client.execute(makeSampleRequest())).rejects.toThrow(
        "Invalid bridge response",
      );
    });
  });

  describe("non-2xx status codes", () => {
    it("rejects with a message containing status 400 and the response body", async () => {
      const client = new BridgeClient(HTTP_URL, HMAC_SECRET);
      setupSyncResponse(vi.mocked(httpRequest), 400, { message: "bad request" });

      await expect(client.execute(makeSampleRequest())).rejects.toThrow("Bridge returned 400:");
    });

    it("rejects with a message containing status 500 and the response body", async () => {
      const client = new BridgeClient(HTTP_URL, HMAC_SECRET);
      setupSyncResponse(vi.mocked(httpRequest), 500, { message: "internal server error" });

      await expect(client.execute(makeSampleRequest())).rejects.toThrow("Bridge returned 500:");
    });

    it("rejects with a message containing status 404 and the response body", async () => {
      const client = new BridgeClient(HTTP_URL, HMAC_SECRET);
      setupSyncResponse(vi.mocked(httpRequest), 404, "Not Found");

      await expect(client.execute(makeSampleRequest())).rejects.toThrow("Bridge returned 404:");
    });

    it("rejects when statusCode is undefined on the response", async () => {
      const client = new BridgeClient(HTTP_URL, HMAC_SECRET);
      const mockReq = createMockReq();
      const mockRes = createMockRes(undefined);

      vi.mocked(httpRequest).mockImplementation(
        ((_opts: unknown, cb: ((res: IncomingMessage) => void) | undefined) => {
          cb?.(mockRes as unknown as IncomingMessage);
          mockRes.emit("data", Buffer.from("no status code"));
          mockRes.emit("end");
          return mockReq as unknown as ClientRequest;
        }) as never,
      );

      await expect(client.execute(makeSampleRequest())).rejects.toThrow("Bridge returned undefined:");
    });
  });

  describe("timeout handling", () => {
    it("rejects with a timeout error when the request emits a timeout event", async () => {
      const client = new BridgeClient(HTTP_URL, HMAC_SECRET);
      const mockReq = setupHangingRequest(vi.mocked(httpRequest));

      const promise = client.execute(makeSampleRequest());
      mockReq.emit("timeout");

      await expect(promise).rejects.toThrow("Bridge request timed out");
    });

    it("calls req.destroy() when the timeout event fires", async () => {
      const client = new BridgeClient(HTTP_URL, HMAC_SECRET);
      const mockReq = setupHangingRequest(vi.mocked(httpRequest));

      const promise = client.execute(makeSampleRequest());
      mockReq.emit("timeout");
      await promise.catch(() => undefined);

      expect(mockReq.destroy).toHaveBeenCalledOnce();
    });
  });

  describe("network error handling", () => {
    it("rejects with the emitted error when the request emits an error event", async () => {
      const client = new BridgeClient(HTTP_URL, HMAC_SECRET);
      const mockReq = setupHangingRequest(vi.mocked(httpRequest));
      const networkError = new Error("ECONNREFUSED");

      const promise = client.execute(makeSampleRequest());
      mockReq.emit("error", networkError);

      await expect(promise).rejects.toThrow("ECONNREFUSED");
    });

    it("rejects with the exact error object without wrapping", async () => {
      const client = new BridgeClient(HTTP_URL, HMAC_SECRET);
      const mockReq = setupHangingRequest(vi.mocked(httpRequest));
      const networkError = new Error("ETIMEDOUT");

      const promise = client.execute(makeSampleRequest());
      mockReq.emit("error", networkError);

      await expect(promise).rejects.toBe(networkError);
    });
  });

  describe("request body", () => {
    it("writes the JSON-serialized BridgeRequest to the socket", async () => {
      const client = new BridgeClient(HTTP_URL, HMAC_SECRET);
      const request = makeSampleRequest();
      const mockReq = setupSyncResponse(vi.mocked(httpRequest), 200, VALID_RESPONSE);

      await client.execute(request);

      expect(mockReq.write).toHaveBeenCalledWith(JSON.stringify(request));
    });

    it("calls end() on the request socket after writing the body", async () => {
      const client = new BridgeClient(HTTP_URL, HMAC_SECRET);
      const mockReq = setupSyncResponse(vi.mocked(httpRequest), 200, VALID_RESPONSE);

      await client.execute(makeSampleRequest());

      expect(mockReq.end).toHaveBeenCalledOnce();
    });
  });
});
