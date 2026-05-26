import { describe, it, expect } from "vitest";
import { executeCommand } from "../src/executors/exec.js";

describe("exec executor", () => {
  it("executes an allowed command", async () => {
    const result = await executeCommand(
      { command: "echo", args: ["hello", "world"] },
      "secret123",
      ["/bin/echo"],
      1_048_576,
    );

    expect(result.stdout.trim()).toBe("hello world");
  });

  it("rejects commands not in allowlist", async () => {
    await expect(
      executeCommand(
        { command: "echo", args: ["test"] },
        "secret",
        ["/usr/bin/curl"],
        1_048_576,
      ),
    ).rejects.toThrow("not in the allowlist");
  });

  it("rejects shell interpreters", async () => {
    await expect(
      executeCommand(
        { command: "bash", args: ["-c", "echo test"] },
        "secret",
        ["/bin/bash"],
        1_048_576,
      ),
    ).rejects.toThrow("shell/interpreter");
  });

  it("redacts credential from stdout", async () => {
    const credential = "myS3cretP@ss";
    const result = await executeCommand(
      { command: "echo", args: [credential] },
      credential,
      ["/bin/echo"],
      1_048_576,
    );

    expect(result.stdout).not.toContain(credential);
    expect(result.stdout).toContain("[REDACTED]");
  });

  it("injects credential via env var", async () => {
    const result = await executeCommand(
      { command: "printenv", args: ["MY_SECRET"], envCredentialKey: "MY_SECRET" },
      "test-credential",
      ["/usr/bin/printenv"],
      1_048_576,
    );

    expect(result.stdout).not.toContain("test-credential");
    expect(result.stdout).toContain("[REDACTED]");
  });

  it("pipes credential via stdin", async () => {
    const result = await executeCommand(
      { command: "cat", args: [], stdinCredential: true },
      "stdin-secret",
      ["/bin/cat"],
      1_048_576,
    );

    expect(result.stdout).not.toContain("stdin-secret");
    expect(result.stdout).toContain("[REDACTED]");
  });

  it("kills process when stdout exceeds limit", async () => {
    await expect(
      executeCommand(
        { command: "dd", args: ["if=/dev/zero", "bs=1024", "count=100"] },
        "secret",
        ["/bin/dd"],
        1024,
      ),
    ).rejects.toThrow("size limit");
  });

  it("does not leak process.env to child", async () => {
    const result = await executeCommand(
      { command: "printenv", args: [] },
      "secret",
      ["/usr/bin/printenv"],
      1_048_576,
    );

    expect(result.stdout).not.toContain("TELEGRAM_BOT_TOKEN");
    expect(result.stdout).not.toContain("BRIDGE_HMAC_SECRET");
  });

  it("handles non-zero exit code", async () => {
    const result = await executeCommand(
      { command: "false", args: [] },
      "secret",
      ["/usr/bin/false"],
      1_048_576,
    );

    expect(result.stderr).toContain("exited with code");
  });
});
