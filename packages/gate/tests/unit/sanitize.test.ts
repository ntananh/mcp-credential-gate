import { describe, it, expect } from "vitest";
import { sanitizeContext, rejectNullBytes } from "../../src/sanitize.js";

describe("sanitizeContext", () => {
  it("passes through normal text", () => {
    expect(sanitizeContext("Deploy to staging")).toBe("Deploy to staging");
  });

  it("strips C0 control characters", () => {
    expect(sanitizeContext("hello\x01\x02\x03world")).toBe("helloworld");
  });

  it("strips null bytes", () => {
    expect(sanitizeContext("hello\x00world")).toBe("helloworld");
  });

  it("strips RTL override characters", () => {
    expect(sanitizeContext("hello‮world")).toBe("helloworld");
  });

  it("strips zero-width characters", () => {
    expect(sanitizeContext("hello​world")).toBe("helloworld");
  });

  it("strips BOM", () => {
    expect(sanitizeContext("﻿hello")).toBe("hello");
  });

  it("preserves newlines and tabs", () => {
    expect(sanitizeContext("line1\nline2\ttab")).toBe("line1\nline2\ttab");
  });

  it("truncates to 500 characters", () => {
    const long = "a".repeat(600);
    expect(sanitizeContext(long)).toHaveLength(500);
  });

  it("handles empty string", () => {
    expect(sanitizeContext("")).toBe("");
  });
});

describe("rejectNullBytes", () => {
  it("accepts normal strings", () => {
    expect(() => rejectNullBytes("hello", "test")).not.toThrow();
  });

  it("throws on null bytes", () => {
    expect(() => rejectNullBytes("hello\x00world", "test")).toThrow("Null byte in test");
  });

  it("accepts empty string", () => {
    expect(() => rejectNullBytes("", "test")).not.toThrow();
  });
});
