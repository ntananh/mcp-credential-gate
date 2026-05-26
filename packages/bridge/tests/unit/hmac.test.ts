import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { signRequest, verifyRequest } from "../../src/hmac.js";

describe("HMAC auth", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2025-01-01T00:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const secret = "a".repeat(32);
  const body = '{"test": true}';
  const requestId = "550e8400-e29b-41d4-a716-446655440000";

  it("sign and verify round-trip succeeds", () => {
    const timestamp = Date.now();
    const signature = signRequest(body, secret, timestamp, requestId);
    expect(verifyRequest(body, signature, secret, timestamp, requestId, 300_000)).toBe(true);
  });

  it("rejects tampered body", () => {
    const timestamp = Date.now();
    const signature = signRequest(body, secret, timestamp, requestId);
    expect(verifyRequest('{"test": false}', signature, secret, timestamp, requestId, 300_000)).toBe(false);
  });

  it("rejects wrong secret", () => {
    const timestamp = Date.now();
    const signature = signRequest(body, secret, timestamp, requestId);
    expect(verifyRequest(body, signature, "b".repeat(32), timestamp, requestId, 300_000)).toBe(false);
  });

  it("rejects wrong requestId", () => {
    const timestamp = Date.now();
    const signature = signRequest(body, secret, timestamp, requestId);
    expect(verifyRequest(body, signature, secret, timestamp, "different-id", 300_000)).toBe(false);
  });

  it("rejects expired timestamp", () => {
    const timestamp = Date.now() - 400_000;
    const signature = signRequest(body, secret, timestamp, requestId);
    expect(verifyRequest(body, signature, secret, timestamp, requestId, 300_000)).toBe(false);
  });

  it("rejects future timestamp", () => {
    const timestamp = Date.now() + 100_000;
    const signature = signRequest(body, secret, timestamp, requestId);
    expect(verifyRequest(body, signature, secret, timestamp, requestId, 300_000)).toBe(false);
  });

  it("accepts request within window", () => {
    const timestamp = Date.now() - 200_000;
    const signature = signRequest(body, secret, timestamp, requestId);
    expect(verifyRequest(body, signature, secret, timestamp, requestId, 300_000)).toBe(true);
  });

  it("rejects invalid hex signature", () => {
    const timestamp = Date.now();
    expect(verifyRequest(body, "not-hex", secret, timestamp, requestId, 300_000)).toBe(false);
  });
});
