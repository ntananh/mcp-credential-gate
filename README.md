# mcp-credential-gate

MCP server for password vault credentials with a human approval gate.
When an AI agent requests a credential, you get a notification with
Approve/Deny buttons.

```
AI Agent  -->  MCP Server  -->  Notification  -->  Your phone
                                   <-- Approve/Deny <--
             MCP Server  -->  Vault provider  -->  credential returned
```

## Prerequisites

- Node.js >= 20
- [Bitwarden CLI](https://bitwarden.com/help/cli/) installed and on PATH
- A [Telegram bot](https://t.me/BotFather) and your chat ID

## Install

```bash
git clone <repo-url> && cd mcp-credential-gate
npm install
npm run build
```

## Configuration

### Vault providers

Set `VAULT_PROVIDER` to choose a provider (default: `bitwarden`).

#### `bitwarden-api` — via `bw serve` (recommended)

Talks to a running `bw serve` instance over HTTP.
No master password in the MCP server's environment.

Start `bw serve` in a separate terminal **before** running the MCP server.
All three commands must run in the same terminal, in order:

```bash
bw login                              # authenticate (once, persists)
export BW_SESSION=$(bw unlock --raw)  # unlock vault, capture session token
bw serve --port 8087                  # start HTTP API with unlocked session
```

The vault stays unlocked as long as `bw serve` is running.
You only need to repeat this after a reboot or if `bw serve` is stopped.

| Var                | Required | Description                        |
| ------------------ | -------- | ---------------------------------- |
| `VAULT_PROVIDER`   | yes      | `bitwarden-api`                    |
| `BW_SERVE_URL`     | no       | Default: `http://localhost:8087`   |

#### `bitwarden` — CLI direct (default)

Shells out to `bw` CLI for each operation.

**Session mode** (dev/quick start):

```bash
bw login                              # authenticate (once, persists)
export BW_SESSION=$(bw unlock --raw)  # unlock vault, capture session token
```

The session token expires after ~1 hour of inactivity. Re-run `bw unlock --raw` to get a new one.

| Var                | Required | Description                          |
| ------------------ | -------- | -------------------------------------|
| `BW_AUTH_MODE`     | no       | `session` (default)                  |
| `BW_SESSION`       | yes      | Session token from `bw unlock --raw` |

**API key mode** (persistent, requires master password):

| Var                | Required | Description                        |
| ------------------ | -------- | ---------------------------------- |
| `BW_AUTH_MODE`     | yes      | `apikey`                           |
| `BW_CLIENTID`      | yes      | API client ID                      |
| `BW_CLIENTSECRET`  | yes      | API client secret                  |
| `BW_PASSWORD`      | yes      | Master password for vault unlock   |

### Notification providers

Set `NOTIFICATION_PROVIDER` to choose a provider (default: `telegram`).

#### `telegram` — Telegram bot (default)

| Var                  | Required | Description                      |
| -------------------- | -------- | -------------------------------- |
| `TELEGRAM_BOT_TOKEN` | yes      | Bot token from @BotFather        |
| `TELEGRAM_CHAT_ID`   | yes      | Your Telegram chat ID            |

### Transport

Set `MCP_TRANSPORT` to choose how clients connect (default: `stdio`).

| Var                  | Required | Description                              |
| -------------------- | -------- | ---------------------------------------- |
| `MCP_TRANSPORT`      | no       | `stdio` (default) or `http`              |
| `MCP_PORT`           | no       | HTTP port when using `http` (default: 3100) |

Use `stdio` for local Claude Code. Use `http` for remote deployment
(e.g., an LXC) — exposes `/mcp` for MCP protocol and `/health` for
monitoring.

### Shared

| Var                            | Required | Description                                  |
| ------------------------------ | -------- | -------------------------------------------- |
| `APPROVAL_TIMEOUT`             | no       | Timeout in seconds (default: 60)             |
| `REQUIRE_APPROVAL_FOR_SEARCH`  | no       | Require approval for search (default: false) |

## Add to Claude Code

```bash
claude mcp add credential-gate \
  -e VAULT_PROVIDER=bitwarden-api \
  -e BW_SERVE_URL=http://localhost:8087 \
  -e TELEGRAM_BOT_TOKEN=xxx \
  -e TELEGRAM_CHAT_ID=xxx \
  -- node /path/to/mcp-credential-gate/dist/index.js
```

## Tools

### `search_vault`

Search the vault by keyword. Returns item names and IDs only — no
secrets, no approval needed.

### `get_credential`

Request a credential. Sends a notification and waits for approval.

| Parameter | Description                                                                       |
| --------- | ----------------------------------------------------------------------------------|
| `name`    | Item name or ID                                                                   |
| `context` | Why the credential is needed (shown in notification)                              |
| `field`   | `password` / `username` / `totp` / `notes` / `uri` / `all` (default: `password`)  |

## Security

- Only the configured notification recipient can approve requests
- Unanswered requests time out (default: 60s)
- With `bitwarden-api`, the master password never touches the MCP server
- Consider a dedicated Bitwarden user with access to a single shared vault
