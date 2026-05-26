#!/usr/bin/env node

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { execFileSync } from "node:child_process";
import * as p from "@clack/prompts";

const IS_WINDOWS = process.platform === "win32";

interface EnvConfig {
  readonly VAULT_PROVIDER: string;
  readonly BW_AUTH_MODE?: string;
  readonly BW_SESSION?: string;
  readonly BW_CLIENTID?: string;
  readonly BW_CLIENTSECRET?: string;
  readonly BW_PASSWORD?: string;
  readonly BW_SERVE_URL?: string;
  readonly NOTIFICATION_PROVIDER: string;
  readonly TELEGRAM_BOT_TOKEN: string;
  readonly TELEGRAM_CHAT_ID: string;
  readonly APPROVAL_TIMEOUT: string;
  readonly REQUIRE_APPROVAL_FOR_SEARCH: string;
  readonly MCP_TRANSPORT: string;
  readonly MCP_PORT?: string;
}

interface BwStatus {
  readonly status: "unauthenticated" | "locked" | "unlocked";
  readonly userEmail?: string;
}

function isCancelled(value: unknown): value is symbol {
  return p.isCancel(value);
}

function cancelled(): never {
  p.cancel("Setup cancelled.");
  process.exit(0);
}

function unwrapOrExit<T>(value: T | symbol): T {
  if (isCancelled(value)) {
    cancelled();
  }
  return value;
}

function hasCommand(cmd: string): boolean {
  try {
    const lookup = IS_WINDOWS ? "where" : "which";
    execFileSync(lookup, [cmd], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function envQuote(value: string): string {
  if (value === "" || /[\s#"'\\$`!]/.test(value)) {
    const escaped = value
      .replace(/\\/g, "\\\\")
      .replace(/"/g, '\\"')
      .replace(/\$/g, "\\$")
      .replace(/`/g, "\\`");
    return `"${escaped}"`;
  }
  return value;
}

function getBwStatus(): BwStatus | null {
  try {
    const raw = execFileSync("bw", ["status"], {
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    // bw may print warnings before JSON
    const jsonStart = raw.indexOf("{");
    if (jsonStart === -1) {
      return null;
    }
    const parsed: unknown = JSON.parse(raw.slice(jsonStart));
    if (
      typeof parsed !== "object" || parsed === null
      || !("status" in parsed) || typeof (parsed as Record<string, unknown>).status !== "string"
    ) {
      return null;
    }
    return parsed as BwStatus;
  } catch {
    return null;
  }
}

function parseEnvFile(filePath: string): [string, string][] {
  if (!existsSync(filePath)) {
    return [];
  }
  const content = readFileSync(filePath, "utf-8");
  const pairs: [string, string][] = [];
  for (const line of content.split("\n")) {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) {
      continue;
    }
    const eqIndex = trimmed.indexOf("=");
    if (eqIndex === -1) {
      continue;
    }
    const key = trimmed.slice(0, eqIndex);
    let value = trimmed.slice(eqIndex + 1);
    if (value.startsWith('"') && value.endsWith('"')) {
      value = value.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, "\\");
    }
    pairs.push([key, value]);
  }
  return pairs;
}

function formatEnvFile(config: EnvConfig): string {
  const lines: string[] = [
    "# mcp-credential-gate configuration",
    `# Generated on ${new Date().toISOString()}`,
    "",
    "# Vault",
    `VAULT_PROVIDER=${config.VAULT_PROVIDER}`,
  ];

  if (config.VAULT_PROVIDER === "bitwarden") {
    lines.push(`BW_AUTH_MODE=${config.BW_AUTH_MODE ?? "session"}`);
    if (config.BW_AUTH_MODE === "session") {
      lines.push(`BW_SESSION=${envQuote(config.BW_SESSION ?? "")}`);
    } else {
      lines.push(`BW_CLIENTID=${envQuote(config.BW_CLIENTID ?? "")}`);
      lines.push(`BW_CLIENTSECRET=${envQuote(config.BW_CLIENTSECRET ?? "")}`);
      lines.push(`BW_PASSWORD=${envQuote(config.BW_PASSWORD ?? "")}`);
    }
  } else if (config.VAULT_PROVIDER === "bitwarden-api") {
    lines.push(`BW_SERVE_URL=${config.BW_SERVE_URL ?? "http://localhost:8087"}`);
  }

  lines.push(
    "",
    "# Notification",
    `NOTIFICATION_PROVIDER=${config.NOTIFICATION_PROVIDER}`,
    `TELEGRAM_BOT_TOKEN=${envQuote(config.TELEGRAM_BOT_TOKEN)}`,
    `TELEGRAM_CHAT_ID=${config.TELEGRAM_CHAT_ID}`,
    "",
    "# Approval",
    `APPROVAL_TIMEOUT=${config.APPROVAL_TIMEOUT}`,
    `REQUIRE_APPROVAL_FOR_SEARCH=${config.REQUIRE_APPROVAL_FOR_SEARCH}`,
    "",
    "# Transport",
    `MCP_TRANSPORT=${config.MCP_TRANSPORT}`,
  );

  if (config.MCP_TRANSPORT === "http") {
    lines.push(`MCP_PORT=${config.MCP_PORT ?? "3100"}`);
  }

  lines.push("");
  return lines.join("\n");
}

async function promptBwInstall(): Promise<boolean> {
  if (hasCommand("bw")) {
    p.log.success("Bitwarden CLI found");
    return true;
  }

  p.log.warn("Bitwarden CLI (bw) not found on PATH");

  const options: { value: string; label: string; hint?: string }[] = [
    { value: "npm", label: "npm (npm install -g @bitwarden/cli)" },
  ];
  if (!IS_WINDOWS) {
    options.push({
      value: "brew",
      label: "Homebrew (brew install bitwarden-cli)",
      hint: "macOS / Linux",
    });
  }
  options.push({ value: "manual", label: "I'll install it myself" });

  const installMethod = unwrapOrExit(await p.select({
    message: "Install Bitwarden CLI?",
    options,
  }));

  if (installMethod === "manual") {
    p.note(
      [
        "Install options:",
        "  npm:    npm install -g @bitwarden/cli",
        ...(!IS_WINDOWS ? ["  brew:   brew install bitwarden-cli"] : []),
        ...(!IS_WINDOWS ? ["  snap:   sudo snap install bw"] : []),
        "  docs:   https://bitwarden.com/help/cli/",
      ].join("\n"),
      "Install Bitwarden CLI",
    );
    return false;
  }

  const cmd = installMethod === "npm" ? "npm" : "brew";
  const args = installMethod === "npm"
    ? ["install", "-g", "@bitwarden/cli"]
    : ["install", "bitwarden-cli"];

  const spinner = p.spinner();
  spinner.start(`Running ${cmd} ${args.join(" ")}`);

  try {
    execFileSync(cmd, args, { stdio: "ignore" });
    spinner.stop("Bitwarden CLI installed");
    return true;
  } catch {
    spinner.stop("Installation failed");
    p.log.error(`Failed to run: ${cmd} ${args.join(" ")}`);
    p.log.info("You may need sudo or admin privileges. Install manually and re-run the setup.");
    return false;
  }
}

async function promptBwLogin(): Promise<boolean> {
  const loginMethod = unwrapOrExit(await p.select({
    message: "How do you want to log in?",
    options: [
      { value: "interactive", label: "Interactive (bw login)", hint: "opens a prompt" },
      { value: "apikey", label: "API key (bw login --apikey)", hint: "non-interactive" },
      { value: "skip", label: "Skip — I'll log in later" },
    ],
  }));

  if (loginMethod === "skip") {
    return false;
  }

  if (loginMethod === "apikey") {
    p.note(
      [
        "Get your API key from Bitwarden web vault:",
        "  Settings → Security → Keys → View API Key",
        "",
        "Set these env vars before running:",
        "  export BW_CLIENTID=...",
        "  export BW_CLIENTSECRET=...",
      ].join("\n"),
      "API Key Login",
    );
  }

  const loginArgs = loginMethod === "apikey" ? ["login", "--apikey"] : ["login"];
  p.log.step(`Running: bw ${loginArgs.join(" ")}`);

  try {
    execFileSync("bw", loginArgs, { stdio: "inherit" });
    p.log.success("Logged in");
    return true;
  } catch {
    p.log.warn("Login failed — you can log in manually later");
    return false;
  }
}

async function promptBwUnlock(): Promise<string | undefined> {
  const shouldUnlock = unwrapOrExit(await p.confirm({
    message: "Unlock vault now to get a session token?",
    initialValue: true,
  }));

  if (!shouldUnlock) {
    return undefined;
  }

  p.log.step("Running: bw unlock --raw");

  try {
    const session = execFileSync("bw", ["unlock", "--raw"], {
      encoding: "utf-8",
      stdio: ["inherit", "pipe", "inherit"],
    }).trim();

    if (session.length === 0) {
      p.log.warn("Unlock returned an empty session token — set BW_SESSION manually");
      return undefined;
    }

    p.log.success("Vault unlocked");
    return session;
  } catch {
    p.log.warn("Unlock failed — you can set BW_SESSION manually");
    return undefined;
  }
}

async function ensureBwReady(provider: string): Promise<string | undefined> {
  const status = getBwStatus();
  if (status === null) {
    p.log.warn("Could not read bw status — skipping vault checks");
    return undefined;
  }

  if (status.userEmail) {
    p.log.info(`Logged in as ${status.userEmail}`);
  }

  let currentStatus: BwStatus | null = status;

  if (status.status === "unauthenticated") {
    p.log.warn("Bitwarden vault is not logged in");

    const isLoggedIn = await promptBwLogin();
    if (!isLoggedIn) {
      return undefined;
    }

    currentStatus = getBwStatus();
    if (!currentStatus || currentStatus.status === "unauthenticated") {
      return undefined;
    }
  }

  if (currentStatus.status === "locked") {
    if (provider === "bitwarden-api") {
      p.log.info("Vault is locked — you'll unlock it when starting bw serve");
      return undefined;
    }

    p.log.warn("Vault is locked");
    return promptBwUnlock();
  }

  if (currentStatus.status === "unlocked" && provider === "bitwarden") {
    const existingSession = process.env.BW_SESSION;
    if (existingSession) {
      p.log.success("Vault is unlocked (using existing BW_SESSION)");
      return existingSession;
    }
    p.log.info("Vault is unlocked but BW_SESSION is not set in this shell");
  }

  return undefined;
}

async function promptVaultConfig(
  provider: string,
  sessionFromUnlock: string | undefined,
): Promise<Partial<EnvConfig>> {
  if (provider === "bitwarden-api") {
    const serveUrl = unwrapOrExit(await p.text({
      message: "BW_SERVE_URL:",
      placeholder: "http://localhost:8087",
      defaultValue: "http://localhost:8087",
      validate: (v) => {
        try {
          new URL(v);
          return undefined;
        } catch {
          return "Must be a valid URL (e.g. http://localhost:8087)";
        }
      },
    }));
    return { BW_SERVE_URL: serveUrl };
  }

  const authMode = unwrapOrExit(await p.select({
    message: "Bitwarden auth mode?",
    options: [
      {
        value: "session",
        label: "Session token",
        hint: sessionFromUnlock ? "auto-filled from unlock" : "from bw unlock --raw",
      },
      {
        value: "apikey",
        label: "API key",
        hint: "client ID + secret + master password",
      },
    ],
  }));

  if (authMode === "session") {
    if (sessionFromUnlock) {
      p.log.success("Using session token from vault unlock");
      return { BW_AUTH_MODE: "session", BW_SESSION: sessionFromUnlock };
    }

    const session = unwrapOrExit(await p.text({
      message: "BW_SESSION token (from `bw unlock --raw`):",
      placeholder: "paste your session token",
      validate: (v) => (v.length === 0 ? "Session token is required" : undefined),
    }));
    return { BW_AUTH_MODE: "session", BW_SESSION: session };
  }

  const clientId = unwrapOrExit(await p.text({
    message: "BW_CLIENTID:",
    placeholder: "client_id from vault settings",
    validate: (v) => (v.length === 0 ? "Client ID is required" : undefined),
  }));

  const clientSecret = unwrapOrExit(await p.password({
    message: "BW_CLIENTSECRET:",
    validate: (v) => (v.length === 0 ? "Client secret is required" : undefined),
  }));

  const bwPassword = unwrapOrExit(await p.password({
    message: "BW_PASSWORD (master password):",
    validate: (v) => (v.length === 0 ? "Master password is required" : undefined),
  }));

  return {
    BW_AUTH_MODE: "apikey",
    BW_CLIENTID: clientId,
    BW_CLIENTSECRET: clientSecret,
    BW_PASSWORD: bwPassword,
  };
}

async function promptTelegramConfig(): Promise<{ readonly botToken: string; readonly chatId: string }> {
  p.log.step("Telegram setup — sends approval notifications to your phone");
  p.log.info(
    [
      "To create a Telegram bot:",
      "  1. Open https://t.me/BotFather",
      "  2. Send /newbot and follow the prompts",
      "  3. Copy the bot token",
      "",
      "To find your chat ID:",
      "  1. Message your bot (send anything)",
      "  2. Open https://api.telegram.org/bot<TOKEN>/getUpdates",
      '  3. Look for "chat":{"id":<YOUR_ID>}',
    ].join("\n"),
  );

  const botToken = unwrapOrExit(await p.text({
    message: "TELEGRAM_BOT_TOKEN:",
    placeholder: "123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11",
    validate: (v) => {
      if (v.length === 0) {
        return "Bot token is required";
      }
      if (!v.includes(":")) {
        return "Token should contain a colon (e.g. 123456:ABC...)";
      }
      return undefined;
    },
  }));

  const chatId = unwrapOrExit(await p.text({
    message: "TELEGRAM_CHAT_ID:",
    placeholder: "123456789",
    validate: (v) => {
      if (v.length === 0) {
        return "Chat ID is required";
      }
      if (!/^-?\d+$/.test(v)) {
        return "Chat ID should be a number";
      }
      return undefined;
    },
  }));

  return { botToken, chatId };
}

async function promptApprovalConfig(): Promise<{ readonly timeout: string; readonly isSearchGated: boolean }> {
  const timeout = unwrapOrExit(await p.text({
    message: "Approval timeout (seconds):",
    placeholder: "60",
    defaultValue: "60",
    validate: (v) => {
      const n = parseInt(v, 10);
      if (Number.isNaN(n) || n < 5) {
        return "Must be a number >= 5";
      }
      return undefined;
    },
  }));

  const isSearchGated = unwrapOrExit(await p.confirm({
    message: "Require approval for search_vault too? (not just get_credential)",
    initialValue: false,
  }));

  return { timeout, isSearchGated };
}

async function promptTransportConfig(): Promise<{ readonly transport: string; readonly port?: string }> {
  const transport = unwrapOrExit(await p.select({
    message: "MCP transport:",
    options: [
      {
        value: "stdio",
        label: "stdio",
        hint: "standard — for Claude Code, Cursor, etc.",
      },
      {
        value: "http",
        label: "HTTP (Streamable)",
        hint: "for remote agents or multi-session use",
      },
    ],
  }));

  if (transport !== "http") {
    return { transport };
  }

  const port = unwrapOrExit(await p.text({
    message: "HTTP port:",
    placeholder: "3100",
    defaultValue: "3100",
    validate: (v) => {
      const n = parseInt(v, 10);
      if (Number.isNaN(n) || n < 1 || n > 65535) {
        return "Must be a valid port (1-65535)";
      }
      return undefined;
    },
  }));

  return { transport, port };
}

function writeEnvFile(envPath: string, content: string): boolean {
  try {
    writeFileSync(envPath, content, "utf-8");
    p.log.success(".env file written");
    return true;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    p.log.error(`Failed to write .env: ${message}`);
    p.log.info("You can copy the generated config above and save it manually.");
    return false;
  }
}

async function promptClaudeCodeRegistration(envPath: string): Promise<void> {
  if (!hasCommand("claude")) {
    return;
  }

  const shouldRegister = unwrapOrExit(await p.confirm({
    message: "Register this server with Claude Code? (claude mcp add)",
    initialValue: true,
  }));

  if (!shouldRegister) {
    return;
  }

  const scope = unwrapOrExit(await p.select({
    message: "Scope:",
    options: [
      { value: "user", label: "User (global)" },
      { value: "project", label: "Project (this repo only)" },
    ],
  }));

  const serverName = unwrapOrExit(await p.text({
    message: "Server name in Claude Code:",
    placeholder: "credential-gate",
    defaultValue: "credential-gate",
  }));

  const distPath = resolve(process.cwd(), "dist/index.js");

  try {
    const envVars = parseEnvFile(envPath);
    const args = [
      "mcp", "add",
      `--scope=${scope}`,
      ...envVars.flatMap(([k, v]) => ["-e", `${k}=${v}`]),
      serverName,
      "--",
      "node", "--env-file", envPath, distPath,
    ];

    execFileSync("claude", args, { stdio: "inherit" });
    p.log.success(`Registered "${serverName}" with Claude Code (${scope})`);
  } catch {
    p.log.error("Failed to register with Claude Code. You can do it manually:");
    p.log.message(`  claude mcp add credential-gate -- node --env-file ${envPath} ${distPath}`);
  }
}

function showNextSteps(config: EnvConfig, envPath: string): void {
  const steps: string[] = [];

  if (config.VAULT_PROVIDER === "bitwarden-api") {
    steps.push(
      "Start bw serve before running the MCP server:",
      "  bw login",
      "  export BW_SESSION=$(bw unlock --raw)",
      "  bw serve --port 8087",
      "",
    );
  }

  if (!hasCommand("claude")) {
    const distPath = resolve(process.cwd(), "dist/index.js");
    steps.push(
      "Add to your MCP client config:",
      `  "credential-gate": {`,
      `    "command": "node",`,
      `    "args": ["--env-file", "${envPath}", "${distPath}"]`,
      `  }`,
    );
  }

  if (steps.length > 0) {
    p.note(steps.join("\n"), "Next steps");
  }
}

async function main(): Promise<void> {
  if (!process.stdin.isTTY) {
    console.error("Error: mcp-credential-gate init requires an interactive terminal.");
    console.error("Run this command directly in your terminal, not piped or in CI.");
    process.exit(1);
  }

  p.intro("mcp-credential-gate setup");

  const envPath = resolve(process.cwd(), ".env");

  if (existsSync(envPath)) {
    const shouldOverwrite = unwrapOrExit(await p.confirm({
      message: ".env already exists. Overwrite it?",
      initialValue: false,
    }));
    if (!shouldOverwrite) {
      p.log.info("Keeping existing .env file.");
      p.outro("Done");
      return;
    }
  }

  const vaultProvider = unwrapOrExit(await p.select({
    message: "Which vault provider?",
    options: [
      {
        value: "bitwarden-api",
        label: "Bitwarden API (bw serve)",
        hint: "recommended — no master password in env",
      },
      {
        value: "bitwarden",
        label: "Bitwarden CLI (direct)",
        hint: "shells out to bw for each operation",
      },
    ],
  }));

  const isBwInstalled = await promptBwInstall();
  if (!isBwInstalled) {
    const shouldContinue = unwrapOrExit(await p.confirm({
      message: "Continue setup without Bitwarden CLI?",
      initialValue: true,
    }));
    if (!shouldContinue) {
      cancelled();
    }
  }

  const sessionFromUnlock = isBwInstalled
    ? await ensureBwReady(vaultProvider)
    : undefined;

  const vaultConfig = await promptVaultConfig(vaultProvider, sessionFromUnlock);
  const { botToken, chatId } = await promptTelegramConfig();
  const { timeout, isSearchGated } = await promptApprovalConfig();
  const { transport, port } = await promptTransportConfig();

  const config: EnvConfig = {
    VAULT_PROVIDER: vaultProvider,
    ...vaultConfig,
    NOTIFICATION_PROVIDER: "telegram",
    TELEGRAM_BOT_TOKEN: botToken,
    TELEGRAM_CHAT_ID: chatId,
    APPROVAL_TIMEOUT: timeout,
    REQUIRE_APPROVAL_FOR_SEARCH: isSearchGated ? "true" : "false",
    MCP_TRANSPORT: transport,
    MCP_PORT: port,
  };

  const envContent = formatEnvFile(config);
  const SENSITIVE_KEYS = new Set(["BW_SESSION", "BW_CLIENTSECRET", "BW_PASSWORD", "TELEGRAM_BOT_TOKEN"]);
  const maskedContent = envContent.replace(
    /^([A-Z_]+)=(.+)$/gm,
    (_, key: string, val: string) => SENSITIVE_KEYS.has(key) ? `${key}=****` : `${key}=${val}`,
  );
  p.log.step("Generated .env:");
  p.log.message(maskedContent);

  const shouldWrite = unwrapOrExit(await p.confirm({
    message: `Write to ${envPath}?`,
    initialValue: true,
  }));

  if (shouldWrite) {
    writeEnvFile(envPath, envContent);
  } else {
    p.log.info("Skipped writing .env");
  }

  await promptClaudeCodeRegistration(envPath);
  showNextSteps(config, envPath);

  p.outro("Setup complete");
}

main().catch((err: unknown) => {
  p.cancel("Unexpected error");
  console.error(err);
  process.exit(1);
});
