import { describe, it, expect } from "vitest";
import { deriveRemoteExecTarget, scrubUri } from "../../src/utils.js";

describe("deriveRemoteExecTarget", () => {
  it("extracts hostname from user@host arg", () => {
    expect(deriveRemoteExecTarget(["admin@staging.example.com"])).toBe("staging.example.com");
  });

  it("extracts bare hostname", () => {
    expect(deriveRemoteExecTarget(["staging.example.com"])).toBe("staging.example.com");
  });

  it("extracts hostname with port", () => {
    expect(deriveRemoteExecTarget(["admin@staging.example.com:2222"])).toBe("staging.example.com");
  });

  it("extracts IPv4 address", () => {
    expect(deriveRemoteExecTarget(["admin@192.168.1.1"])).toBe("192.168.1.1");
  });

  it("extracts bare IPv4 address", () => {
    expect(deriveRemoteExecTarget(["10.0.0.5"])).toBe("10.0.0.5");
  });

  it("extracts IPv4 address with port", () => {
    expect(deriveRemoteExecTarget(["192.168.1.1:2222"])).toBe("192.168.1.1");
  });

  it("returns the first match when multiple args are given", () => {
    expect(deriveRemoteExecTarget(["--flag", "admin@first.example.com", "second.example.com"])).toBe(
      "first.example.com",
    );
  });

  it("skips non-host args and finds the host further along", () => {
    expect(deriveRemoteExecTarget(["-v", "./deploy.sh", "admin@prod.example.com"])).toBe(
      "prod.example.com",
    );
  });

  it("returns undefined when no hostname is found", () => {
    expect(deriveRemoteExecTarget(["--dry-run", "./local-script.sh"])).toBeUndefined();
  });

  it("returns undefined for empty args array", () => {
    expect(deriveRemoteExecTarget([])).toBeUndefined();
  });
});

describe("scrubUri", () => {
  it("strips embedded username and password from a postgres URI", () => {
    const result = scrubUri("postgres://user:pass@db.example.com/mydb");
    expect(result).not.toContain("user");
    expect(result).not.toContain("pass");
    expect(result).toContain("db.example.com");
  });

  it("strips embedded credentials from an HTTP URL", () => {
    const result = scrubUri("https://admin:secret@api.example.com/v1");
    expect(result).not.toContain("admin");
    expect(result).not.toContain("secret");
    expect(result).toContain("api.example.com");
  });

  it("returns URIs without credentials unchanged", () => {
    expect(scrubUri("https://api.example.com/v1")).toBe("https://api.example.com/v1");
  });

  it("returns non-URL strings unchanged", () => {
    expect(scrubUri("not-a-url")).toBe("not-a-url");
  });

  it("handles URIs with only a username and no password", () => {
    const result = scrubUri("https://user@example.com/path");
    expect(result).not.toContain("user@");
    expect(result).toContain("example.com");
  });
});
