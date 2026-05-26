import { execFile, spawn } from "node:child_process";
import { realpath } from "node:fs/promises";
import { promisify } from "node:util";
import type { ExecConfig } from "../types.js";
import { minimalEnv } from "../env.js";
import { sanitizeOutput } from "../sanitize.js";
import { ALLOWED_CREDENTIAL_ENV_VARS } from "../constants.js";

const which = promisify(execFile);

const DEFAULT_TIMEOUT_MS = 30_000;
const SHELL_COMMANDS = new Set([
  "bash", "sh", "zsh", "fish", "csh", "dash", "ksh",
  "node", "python", "python3", "perl", "ruby",
]);

interface ExecResult {
  readonly stdout: string;
  readonly stderr: string;
}

async function resolveCommand(command: string): Promise<string> {
  if (command.startsWith("/")) {
    return realpath(command);
  }
  const { stdout } = await which("/usr/bin/which", [command]);
  const rawPath = stdout.trim();
  return realpath(rawPath);
}

export async function executeCommand(
  config: ExecConfig,
  credential: string,
  allowlist: readonly string[],
  maxStdoutBytes: number,
): Promise<ExecResult> {
  const resolvedPath = await resolveCommand(config.command);

  const basename = resolvedPath.split("/").pop() ?? "";
  if (SHELL_COMMANDS.has(basename)) {
    throw new Error(`Command "${config.command}" is a shell/interpreter and is not allowed`);
  }

  const isAllowed = allowlist.some((allowed) => resolvedPath === allowed);
  if (!isAllowed) {
    throw new Error(`Command "${config.command}" (resolved: ${resolvedPath}) is not in the allowlist`);
  }

  const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const env = minimalEnv();

  if (config.envCredentialKey) {
    if (!ALLOWED_CREDENTIAL_ENV_VARS.has(config.envCredentialKey)) {
      throw new Error(`Env var "${config.envCredentialKey}" is not in the allowed list`);
    }
    env[config.envCredentialKey] = credential;
  }

  return new Promise<ExecResult>((resolve, reject) => {
    const child = spawn(resolvedPath, [...config.args], {
      env,
      stdio: ["pipe", "pipe", "pipe"],
      timeout: timeoutMs,
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutSize = 0;
    let stderrSize = 0;
    let isKilled = false;

    child.stdout.on("data", (chunk: Buffer) => {
      stdoutSize += chunk.length;
      if (stdoutSize > maxStdoutBytes) {
        isKilled = true;
        child.kill("SIGKILL");
        return;
      }
      stdoutChunks.push(chunk);
    });

    child.stderr.on("data", (chunk: Buffer) => {
      stderrSize += chunk.length;
      if (stderrSize > maxStdoutBytes) {
        isKilled = true;
        child.kill("SIGKILL");
        return;
      }
      stderrChunks.push(chunk);
    });

    if (config.stdinCredential) {
      child.stdin.write(credential);
      child.stdin.end();
    } else {
      child.stdin.end();
    }

    child.on("close", (code) => {
      if (isKilled) {
        reject(new Error("Output exceeded size limit"));
        return;
      }

      const stdout = sanitizeOutput(Buffer.concat(stdoutChunks).toString("utf-8"), credential);
      const stderr = sanitizeOutput(Buffer.concat(stderrChunks).toString("utf-8"), credential);

      if (code !== 0) {
        resolve({ stdout, stderr: stderr || `Process exited with code ${code}` });
        return;
      }
      resolve({ stdout, stderr });
    });

    child.on("error", (err) => {
      reject(err);
    });
  });
}
