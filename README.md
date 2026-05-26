# mcp-credential-gate

MCP server that gates vault credentials behind Telegram approval and executes commands with secrets injected locally, so the AI agent never sees the credential.

```mermaid
sequenceDiagram
    participant Agent as AI Agent
    participant Gate as Gate (MCP Server)
    participant Notify as Telegram
    participant User as Your Phone
    participant Bridge as Bridge (Host)
    participant Vault as Bitwarden

    Agent->>Gate: remote_exec(itemId, command, args)
    Gate->>Notify: Approval request with full command
    Notify->>User: Approve / Deny
    User->>Notify: Approve
    Notify->>Gate: Approved
    Gate->>Bridge: HMAC-signed request
    Bridge->>Vault: Fetch credential
    Vault->>Bridge: Credential
    Bridge->>Bridge: Execute command with credential injected
    Bridge->>Gate: Sanitized stdout/stderr (credential redacted)
    Gate->>Agent: Command output only
```

## Architecture

```mermaid
graph LR
    A[AI Agent] -->|MCP protocol| G[Gate]
    G -->|approval request| T[Telegram]
    T -->|approve/deny| G
    G -->|HMAC-signed HTTPS| B[Bridge]
    B -->|fetch credential| V[Bitwarden]
    B -->|execFile / HTTPS / CDP| E[CLI / API / Browser]
```

The project is a monorepo with two packages:

| Package | Description |
| ------- | ----------- |
| `packages/gate` | MCP server -- vault search, metadata, Telegram approval, bridge client |
| `packages/bridge` | Host-side executor -- runs CLI commands, API calls, and browser actions with credentials injected |

The gate never handles raw credentials. It sends an HMAC-signed request to the bridge, which fetches the credential from the vault, injects it into the execution environment, and returns only the sanitized output.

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

### Gate (`packages/gate`)

#### Vault providers

Set `VAULT_PROVIDER` to choose a provider (default: `bitwarden`).

##### `bitwarden-api` -- via `bw serve` (recommended)

Talks to a running `bw serve` instance over HTTP. No master password in the MCP server's environment.

Start `bw serve` in a separate terminal **before** running the MCP server:

```bash
bw login
export BW_SESSION=$(bw unlock --raw)
bw serve --port 8087
```

| Var | Required | Description |
| --- | -------- | ----------- |
| `VAULT_PROVIDER` | yes | `bitwarden-api` |
| `BW_SERVE_URL` | no | Default: `http://localhost:8087`. Must be `https://` or `http://localhost`/`http://127.0.0.1`. |

##### `bitwarden` -- CLI direct (default)

Shells out to `bw` CLI for each operation.

**Session mode** (dev/quick start):

```bash
bw login
export BW_SESSION=$(bw unlock --raw)
```

| Var | Required | Description |
| --- | -------- | ----------- |
| `BW_AUTH_MODE` | no | `session` (default) |
| `BW_SESSION` | yes | Session token from `bw unlock --raw` |

**API key mode** (persistent):

| Var | Required | Description |
| --- | -------- | ----------- |
| `BW_AUTH_MODE` | yes | `apikey` |
| `BW_CLIENTID` | yes | API client ID |
| `BW_CLIENTSECRET` | yes | API client secret |
| `BW_PASSWORD` | yes | Master password for vault unlock |

#### Notification providers

Set `NOTIFICATION_PROVIDER` to choose a provider (default: `telegram`).

##### `telegram` -- Telegram bot (default)

| Var | Required | Description |
| --- | -------- | ----------- |
| `TELEGRAM_BOT_TOKEN` | yes | Bot token from @BotFather |
| `TELEGRAM_CHAT_ID` | yes | Your Telegram chat ID |
| `TELEGRAM_ALLOWED_USER_IDS` | no | Comma-separated user IDs allowed to press Approve/Deny buttons |

When `TELEGRAM_ALLOWED_USER_IDS` is set, only those users can respond to approval requests. Others see "Not authorized".

#### Transport

Set `MCP_TRANSPORT` to choose how clients connect (default: `stdio`).

| Var | Required | Description |
| --- | -------- | ----------- |
| `MCP_TRANSPORT` | no | `stdio` (default) or `http` |
| `MCP_PORT` | no | HTTP port (default: `3100`) |
| `HTTP_HOST` | no | Bind address (default: `127.0.0.1`) |
| `BEARER_TOKEN` | when `http` | Required for HTTP transport. Checked on every request via `Authorization: Bearer <token>`. |

Use `stdio` for local Claude Code. Use `http` for remote deployment (e.g., LXC). The HTTP transport validates `Content-Type: application/json`, binds sessions to originating IPs, and caps concurrent sessions at 100.

#### Bridge connection

Required for `remote_exec` and `api_action` tools. Without these, only `search_vault` and `get_metadata` are available.

| Var | Required | Description |
| --- | -------- | ----------- |
| `BRIDGE_URL` | yes | Bridge server URL (e.g., `https://192.168.101.1:3200`) |
| `BRIDGE_HMAC_SECRET` | yes | Shared secret, minimum 32 characters |
| `BRIDGE_TLS_CA` | no | Path to CA cert for self-signed bridge TLS |

#### Shared

| Var | Required | Description |
| --- | -------- | ----------- |
| `APPROVAL_TIMEOUT` | no | Timeout in seconds (default: `60`, minimum: `10`) |
| `REQUIRE_APPROVAL_FOR_SEARCH` | no | Require Telegram approval for vault search (default: `false`) |
| `DISABLE_GET_CREDENTIAL` | no | Reserved for disabling legacy credential retrieval (default: `false`) |

### Bridge (`packages/bridge`)

The bridge runs on the host machine (or wherever credentials should be used). It receives HMAC-signed requests from the gate, fetches credentials from its own vault access, executes the action, and returns sanitized output.

| Var | Required | Description |
| --- | -------- | ----------- |
| `BRIDGE_PORT` | no | Listen port (default: `3200`) |
| `BRIDGE_TLS_CERT` | no | Path to TLS certificate |
| `BRIDGE_TLS_KEY` | no | Path to TLS private key |
| `BRIDGE_HMAC_SECRET` | yes | Shared secret (must match gate) |
| `BRIDGE_ALLOWED_IPS` | yes | Comma-separated IPs allowed to call the bridge |
| `BRIDGE_COMMAND_ALLOWLIST` | yes | Comma-separated absolute paths of allowed commands (e.g., `/usr/bin/curl,/usr/bin/ssh`) |
| `BRIDGE_BROWSER_ALLOWED_DOMAINS` | no | Comma-separated domains for browser-fill executor |
| `BRIDGE_MAX_STDOUT_BYTES` | no | Max output size (default: `1048576` / 1 MB) |
| `VAULT_PROVIDER` | no | `bitwarden` (default) |
| `BW_SESSION` | yes | Session token for vault access |

## Setup

### 1. Start the gate

**Local (stdio):**

```bash
claude mcp add credential-gate \
  -e VAULT_PROVIDER=bitwarden-api \
  -e BW_SERVE_URL=http://localhost:8087 \
  -e TELEGRAM_BOT_TOKEN=xxx \
  -e TELEGRAM_CHAT_ID=xxx \
  -e TELEGRAM_ALLOWED_USER_IDS=123456 \
  -e BRIDGE_URL=https://host:3200 \
  -e BRIDGE_HMAC_SECRET=your-32-char-secret \
  -- node /path/to/packages/gate/dist/index.js
```

**Remote (HTTP):**

On the server:

```bash
export MCP_TRANSPORT=http
export BEARER_TOKEN=your-secret-token
export BRIDGE_URL=https://host:3200
export BRIDGE_HMAC_SECRET=your-32-char-secret
# ... other env vars
npm start --workspace=packages/gate
```

On the client:

```bash
claude mcp add credential-gate \
  --transport http \
  --header "Authorization: Bearer your-secret-token" \
  --url http://<gate-ip>:3100/mcp
```

### 2. Start the bridge

On the host machine where credentials will be used:

```bash
export BRIDGE_HMAC_SECRET=your-32-char-secret
export BRIDGE_ALLOWED_IPS=192.168.101.99
export BRIDGE_COMMAND_ALLOWLIST=/usr/bin/curl,/usr/bin/ssh,/usr/bin/psql
export BW_SESSION=$(bw unlock --raw)
# Optional TLS:
export BRIDGE_TLS_CERT=/path/to/cert.pem
export BRIDGE_TLS_KEY=/path/to/key.pem

npm start --workspace=packages/bridge
```

### 3. Interactive setup wizard

```bash
npx mcp-credential-gate init
```

Walks through vault provider, Telegram bot, transport, and bridge configuration. Generates a `.env` file with secrets masked in the output.

## Tools

### `search_vault`

Search the vault by keyword. Returns item names and IDs only -- no secrets. Approval required only if `REQUIRE_APPROVAL_FOR_SEARCH=true`.

| Parameter | Description |
| --------- | ----------- |
| `query` | Search term to find vault items |

### `get_metadata`

Get non-secret metadata for a vault item. Returns `name` or `username` immediately. Returns `uri` only after Telegram approval (URIs may contain embedded credentials, which are scrubbed before returning).

| Parameter | Description |
| --------- | ----------- |
| `itemId` | Item ID from `search_vault` |
| `field` | `name`, `username`, or `uri` |
| `context` | Why this metadata is needed (shown in approval for `uri`) |

### `remote_exec`

Execute a CLI command with a vault credential injected as an environment variable. The credential is never returned -- only the command's stdout/stderr after redaction.

| Parameter | Description |
| --------- | ----------- |
| `itemId` | Item ID from `search_vault` |
| `field` | `password` or `username` (default: `password`) |
| `context` | Why the credential is needed (shown in Telegram approval) |
| `command` | Command to execute (must be in bridge allowlist) |
| `args` | Command arguments, must include a hostname (e.g., `user@host`) |
| `credentialAs` | Env var to inject: `SSHPASS`, `PGPASSWORD`, `MYSQL_PWD`, `API_KEY`, `TOKEN`, `AWS_SECRET_ACCESS_KEY`, or `DATABASE_URL` |

The bridge resolves commands to absolute paths, rejects shells/interpreters, and uses `execFile` (never `sh -c`).

### `api_action`

Make an HTTPS request with a vault credential injected into the Authorization header. The credential is never returned -- only the response body after redaction.

| Parameter | Description |
| --------- | ----------- |
| `itemId` | Item ID from `search_vault` |
| `field` | `password` or `username` (default: `password`) |
| `context` | Why this API call needs the credential (shown in Telegram approval) |
| `method` | `GET`, `POST`, `PUT`, `PATCH`, or `DELETE` (default: `GET`) |
| `url` | Target URL (must be HTTPS) |
| `authHeader` | Authorization header template, e.g., `Bearer {{credential}}` |
| `body` | Request body template. Use `{{credential}}` as placeholder if needed. |
| `contentType` | Content-Type header for requests with a body |

Enforces HTTPS-only, no redirect following, and 1 MB response limit.

## Example workflow

```
You:   "Check the status of our staging database"
Agent: Let me find the database credentials.
       -> calls search_vault(query: "staging db")
       <- Found 1 item: staging-postgres (ID: abc-123)

Agent: I'll connect and check the status.
       -> calls remote_exec(
            itemId: "abc-123",
            field: "password",
            context: "Checking staging database status",
            command: "psql",
            args: ["-h", "db.staging.example.com", "-U", "admin", "-c", "SELECT version();"],
            credentialAs: "PGPASSWORD"
          )

       Your phone:
          remote_exec: psql -h db.staging.example.com ...
          Item: abc-123 | Field: password
          Target: db.staging.example.com
          Context: Checking staging database status
          [Approve] [Deny] (57s)

       You tap Approve.

       <- PostgreSQL 16.2 on x86_64-pc-linux-gnu

Agent: The staging database is running PostgreSQL 16.2.
```

The agent never saw the database password. It was injected into `PGPASSWORD` by the bridge, used by `psql`, and the output was redacted before returning.

## Rate limits

Per-tool limits within a 60-second window:

| Tool | Max/min |
| ---- | ------- |
| `search_vault` | 10 |
| `get_metadata` | 10 |
| `remote_exec` | 5 |
| `api_action` | 10 |
| Global (all tools) | 20 |

## Testing

```bash
npm test                            # all packages
npm test --workspace=packages/gate  # gate only
npm test --workspace=packages/bridge # bridge only
```

Tests are organized into `tests/unit/` and `tests/integration/`. Integration tests include zero-exposure proofs that verify credentials are used but never appear in any output returned to the agent.

### MCP Inspector

```bash
npm run inspect --workspace=packages/gate
```

Opens a web UI to call tools interactively.

## Security

### Zero-exposure model

The core security property: credentials are fetched by the bridge, used locally, and never returned through the MCP protocol. Output is sanitized against multiple encoding variants (plaintext, base64, URL-encoded, hex, JSON-escaped, case variants). The command allowlist is the primary control -- redaction is defense-in-depth.

### Gate hardening

- **Bearer token auth** on HTTP transport (timing-safe comparison)
- **Session-IP binding** prevents session hijacking across IPs
- **Telegram user ID allowlist** restricts who can approve/deny requests
- **Input sanitization** strips control characters, RTL overrides, zero-width characters, and null bytes
- **Error sanitization** returns generic messages to the agent; detailed errors go to server logs only
- **Rate limiting** per-tool and global, with automatic expiry
- **Search cache isolation** keyed by query, with max 1000 entries and LRU eviction
- **URI scrubbing** strips embedded credentials from URIs before returning to the agent
- **Target derivation** extracts hostnames from command args (not agent-supplied text)
- **Minimal subprocess env** for bw CLI calls (only `PATH`, `HOME`, `BW_SESSION`)
- **Zod validation** of all vault output before use

### Bridge hardening

- **IP allowlist** on all requests
- **HMAC-SHA256 authentication** over body + timestamp + requestId
- **Nonce replay protection** rejects duplicate requestIds within 5-minute window
- **Command allowlist by absolute path** with symlink resolution via `realpath`
- **Shell/interpreter blocking** rejects `bash`, `sh`, `zsh`, `node`, `python`, etc.
- **`execFile` only** -- never passes commands through a shell
- **Credential env var allowlist** blocks `PATH`, `LD_PRELOAD`, and other dangerous vars
- **Output redaction** across multiple encodings before returning
- **1 MB stdout cap** with process kill on overflow
- **TLS support** with configurable cert/key
- **Rate limiting** at 20 requests/minute per source IP
- **HTTPS-only** for API actions, no redirect following
- **Request body limit** of 1 MB

### Recommendations

- Use TLS between gate and bridge (`BRIDGE_TLS_CERT`/`BRIDGE_TLS_KEY`)
- Set `TELEGRAM_ALLOWED_USER_IDS` to restrict approval to specific users
- Keep the command allowlist minimal -- only the commands your workflows need
- Use `bitwarden-api` vault provider so the master password never touches the gate
- Set `.env` file permissions to `0600`
