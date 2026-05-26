import { createHmac, timingSafeEqual } from "node:crypto";

export function signRequest(body: string, secret: string, timestamp: number, requestId: string): string {
  const payload = `${timestamp}.${requestId}.${body}`;
  return createHmac("sha256", secret).update(payload).digest("hex");
}

export function verifyRequest(
  body: string,
  signature: string,
  secret: string,
  timestamp: number,
  requestId: string,
  maxAgeMs: number,
): boolean {
  const age = Date.now() - timestamp;
  if (age < 0 || age > maxAgeMs) {
    return false;
  }

  if (!/^[0-9a-f]{64}$/.test(signature)) {
    return false;
  }

  const expected = signRequest(body, secret, timestamp, requestId);

  const sigBuf = Buffer.from(signature, "hex");
  const expectedBuf = Buffer.from(expected, "hex");

  if (sigBuf.length !== expectedBuf.length) {
    return false;
  }

  return timingSafeEqual(sigBuf, expectedBuf);
}
