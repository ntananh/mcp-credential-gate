import { describe, it, expect } from "vitest";
import { buildRedactionSet, sanitizeOutput } from "../../src/sanitize.js";

describe("buildRedactionSet", () => {
  it("includes the plaintext credential", () => {
    expect(buildRedactionSet("mySecret")).toContain("mySecret");
  });

  it("includes base64-encoded form", () => {
    const cred = "mySecret";
    const b64 = Buffer.from(cred).toString("base64");
    expect(buildRedactionSet(cred)).toContain(b64);
  });

  it("includes URL-encoded form", () => {
    const cred = "p@ssw0rd!";
    expect(buildRedactionSet(cred)).toContain(encodeURIComponent(cred));
  });

  it("includes hex-encoded form", () => {
    const cred = "mySecret";
    const hex = Buffer.from(cred).toString("hex");
    expect(buildRedactionSet(cred)).toContain(hex);
  });

  it("includes lowercase and uppercase variants", () => {
    const cred = "MySecret";
    const set = buildRedactionSet(cred);
    expect(set).toContain("mysecret");
    expect(set).toContain("MYSECRET");
  });

  it("returns empty array for credentials shorter than 4 chars", () => {
    expect(buildRedactionSet("abc")).toEqual([]);
    expect(buildRedactionSet("")).toEqual([]);
  });

  it("deduplicates patterns (e.g. lowercase === plaintext for already-lower creds)", () => {
    const cred = "abcdef";
    const set = buildRedactionSet(cred);
    expect(set.filter((v) => v === cred).length).toBe(1);
  });

  it("filters out patterns that would be shorter than 4 chars after encoding", () => {
    // All returned patterns must be at least 4 chars long
    const set = buildRedactionSet("abcd");
    for (const p of set) {
      expect(p.length).toBeGreaterThanOrEqual(4);
    }
  });
});

describe("sanitizeOutput", () => {
  it("replaces plaintext credential with [REDACTED]", () => {
    expect(sanitizeOutput("token is mySecret here", "mySecret")).toBe("token is [REDACTED] here");
  });

  it("replaces base64-encoded credential", () => {
    const cred = "mySecret";
    const b64 = Buffer.from(cred).toString("base64");
    const output = `encoded: ${b64}`;
    expect(sanitizeOutput(output, cred)).not.toContain(b64);
    expect(sanitizeOutput(output, cred)).toContain("[REDACTED]");
  });

  it("replaces hex-encoded credential", () => {
    const cred = "mySecret";
    const hex = Buffer.from(cred).toString("hex");
    expect(sanitizeOutput(hex, cred)).not.toContain(hex);
    expect(sanitizeOutput(hex, cred)).toContain("[REDACTED]");
  });

  it("returns suppression message for short credentials with non-empty output", () => {
    expect(sanitizeOutput("some output", "ab")).toBe(
      "[output suppressed: credential too short to redact safely]",
    );
  });

  it("returns empty string for short credentials with empty output", () => {
    expect(sanitizeOutput("", "ab")).toBe("");
  });

  it("redacts credential regardless of case", () => {
    const result = sanitizeOutput("value is MYSECRET here", "mySecret");
    expect(result).not.toContain("MYSECRET");
    expect(result).toContain("[REDACTED]");
  });

  it("does not alter output when credential is not present", () => {
    expect(sanitizeOutput("clean output", "notPresent")).toBe("clean output");
  });
});
