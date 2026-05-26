# mcp-credential-gate

MCP server for password vault credentials with a human approval gate.
When an AI agent requests a credential, you get a notification with
Approve/Deny buttons.

```mermaid
sequenceDiagram
    participant Agent as AI Agent
    participant MCP as MCP Server
    participant Notify as Telegram
    participant User as Your Phone
    participant Vault as Bitwarden

    Agent->>MCP: get_credential(name, context, field)
    MCP->>Notify: Send approval request
    Notify->>User: 🔔 Approve / Deny
    User->>Notify: ✅ Approve
    Notify->>MCP: Approved
    MCP->>Vault: Fetch credential
    Vault->>MCP: Credential data
    MCP->>Agent: Return credential
```

## Architecture

```mermaid
graph LR
    A[AI Agent] -->|MCP protocol| G[Gate]
    G -->|approval request| T[Telegram]
    T -->|approve/deny| G
    G -->|fetch credential| V[Bitwarden]
    G -.->|optional| B[Bridge]
    B -->|execute on host| H[Browser / CLI]
```

The project is a monorepo with two packages:

| Package | Description |
| ------- | ----------- |
| `packages/gate` | MCP server — vault search, credential retrieval, Telegram approval |
| `packages/bridge` | Host-side executor — runs actions with retrieved credentials (browser fill, CLI) |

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

### Local (stdio)

The server runs as a child process — Claude Code manages its lifecycle.

```bash
claude mcp add credential-gate \
  -e VAULT_PROVIDER=bitwarden-api \
  -e BW_SERVE_URL=http://localhost:8087 \
  -e TELEGRAM_BOT_TOKEN=xxx \
  -e TELEGRAM_CHAT_ID=xxx \
  -- node /path/to/mcp-credential-gate/dist/index.js
```

### Remote (HTTP)

For remote deployment (e.g., an LXC or VPS), the server runs
independently and agents connect over HTTP.

**On the server:**

```bash
# Set env vars (or use .env file)
export MCP_TRANSPORT=http
export MCP_PORT=3100
export VAULT_PROVIDER=bitwarden-api
export TELEGRAM_BOT_TOKEN=xxx
export TELEGRAM_CHAT_ID=xxx

# Start bw serve first (see bitwarden-api section above)
bw serve --port 8087 &

# Start the MCP server
npm start
# => MCP server listening on http://0.0.0.0:3100/mcp
```

**On the client (Claude Code):**

```bash
claude mcp add credential-gate \
  --transport http \
  --url http://<server-ip>:3100/mcp
```

Replace `<server-ip>` with the server's IP or hostname. If running
behind a reverse proxy, point to the proxy URL instead.

**Health check:**

```bash
curl http://<server-ip>:3100/health
# => {"status":"ok"}
```

## Usage

1. Start `bw serve` (see [bitwarden-api](#bitwarden-api--via-bw-serve-recommended))
2. Start the MCP server: `npm start` (or add to Claude Code)
3. Ask the AI agent to find or use a credential
4. Check your phone — approve or deny the request on Telegram
5. The credential is returned to the agent (or denied/timed out)

### Testing with the MCP Inspector

```bash
npm run inspect
```

Opens a web UI to call tools interactively. Use an incognito window
if you see browser extension errors.

## Tools

### `search_vault`

Search the vault by keyword. Returns item names and IDs only — no
secrets. Approval required only if `REQUIRE_APPROVAL_FOR_SEARCH=true`.

### `get_credential`

Request a credential. Sends a Telegram notification and waits for
approval before returning the value.

| Parameter | Description                                                                       |
| --------- | ----------------------------------------------------------------------------------|
| `name`    | Item name or ID                                                                   |
| `context` | Why the credential is needed (shown in notification)                              |
| `field`   | `password` / `username` / `totp` / `notes` / `uri` / `all` (default: `password`)  |

### Example workflow

```
You:   "Deploy my app to staging"
Agent: I need the staging server credentials. Let me search the vault.
       → calls search_vault(query: "staging")
       ← Found 1 item: staging-server (ID: abc-123) [admin]

Agent: I'll request the password for the staging server.
       → calls get_credential(name: "abc-123", context: "Deploying app to staging server", field: "password")
       📱 You receive a Telegram notification:
          Item: staging-server
          Field: password
          Context: Deploying app to staging server
          [Approve] [Deny]
       ← You tap Approve
       ← Agent receives the password and uses it for deployment
```

The `context` field is shown in the Telegram notification so you can
judge whether the request is legitimate before approving.

## Security

- Only the configured notification recipient can approve requests
- Unanswered requests time out (default: 60s)
- With `bitwarden-api`, the master password never touches the MCP server
- Consider a dedicated Bitwarden user with access to a single shared vault
