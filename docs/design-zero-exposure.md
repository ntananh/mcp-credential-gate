# Zero-Exposure Credential Design

Credentials are never returned to the agent. The agent orchestrates;
the bridge executes. This document describes the target architecture.

## Current State

```
search_vault          → item name, ID, username (metadata)
get_credential        → raw secret returned to agent ⚠️
execute_with_credential → bridge executes, no secret to agent ✓
```

`get_credential` exists as a deprecated fallback. The goal is to
eliminate all paths where secrets reach the agent context.

## Target Architecture

```mermaid
sequenceDiagram
    participant Agent
    participant Gate as Gate (MCP)
    participant Telegram
    participant RefStore as Ref Store
    participant Bridge
    participant Vault as Bitwarden

    Agent->>Gate: remote_exec(itemId, context, config)
    Gate->>Telegram: Approval request (item, context, executor, target)
    Telegram->>Gate: ✅ Approved

    Note over Gate,RefStore: Issue scoped ref

    Gate->>Vault: Fetch credential
    Gate->>RefStore: Store ref (bound to executor + target)
    Gate->>Bridge: ref + action config
    Bridge->>RefStore: Redeem ref (verify executor + target match)
    RefStore->>Bridge: Credential (ref invalidated)
    Bridge->>Bridge: Execute action
    Bridge->>Gate: Sanitized output (credential scrubbed)
    Gate->>Agent: Result (success/failure + stdout)
```

## Tools

### `search_vault`

Returns item name and ID only. No usernames, no URIs.

Rate-limited to prevent enumeration:
- Max 10 searches per minute
- No bulk listing endpoint

```
search_vault({ query: "staging" })
→ Found 1 item: staging-server (ID: abc-123)
```

### `get_metadata`

Returns non-secret fields for orchestration. Requires approval.

Allowed fields: `username`, `uri`, `name`.
Rejected fields: `password`, `totp`, `notes`, `all`.

```
get_metadata({ itemId: "abc-123", field: "username" })
→ 📱 Telegram: "Metadata request for staging-server (username) [Approve] [Deny]"
→ "admin"
```

### `remote_exec`

Execute a CLI command with credential injected as env var or stdin.

```
remote_exec({
  itemId: "abc-123",
  field: "password",
  context: "Deploy app to staging",
  command: "ssh",
  args: ["admin@staging.example.com", "./deploy.sh"],
  credentialAs: "env:SSHPASS"
})
```

### `api_action`

Execute an HTTP request with credential injected into headers or body.

```
api_action({
  itemId: "github-token",
  field: "password",
  context: "List open PRs",
  method: "GET",
  url: "https://api.github.com/repos/owner/repo/pulls",
  authHeader: "Bearer {{credential}}"
})
```

### `browser_action`

Fill a browser form via CDP. Credential injected into selectors.

```
browser_action({
  itemId: "google-workspace",
  field: "password",
  context: "Login to Google Workspace",
  url: "https://accounts.google.com",
  steps: [
    { selector: "#identifierId", action: "fill", credentialField: "username" },
    { selector: "#identifierNext", action: "click" },
    { selector: "input[type=password]", action: "fill", credentialField: "password" },
    { selector: "#passwordNext", action: "click" }
  ]
})
```

### `sign_request`

Sign a payload with a credential. Returns signature only, never the key.

```
sign_request({
  itemId: "aws-secret-key",
  field: "password",
  context: "Sign S3 upload",
  algorithm: "hmac-sha256",
  payload: "PUT\n/bucket/key\n..."
})
→ { signature: "a1b2c3..." }
```

## Ref Store

### Structure

```typescript
interface CredentialRef {
  id: string;               // random UUID
  tool: string;             // "remote_exec" | "api_action" | "browser_action" | "sign_request"
  target: string;           // derived from config (hostname, URL domain, etc.)
  credential: string;       // the actual secret (in-memory only)
  createdAt: number;
  ttlMs: number;            // default 60_000
  redeemed: boolean;        // single-use flag
}
```

### Enforcement rules

1. **Single-use**: ref is invalidated after first redemption
2. **TTL**: ref expires after 60 seconds regardless
3. **Tool-bound**: `remote_exec` ref cannot be redeemed by `api_action`
4. **Target-bound**: ref for `staging-01` cannot be used against `production`
5. **No listing**: no endpoint to enumerate active refs

### Redemption verification

```
Bridge calls: POST /redeem { refId, tool, target }

Gate checks:
  ✓ ref exists
  ✓ ref.tool === request.tool
  ✓ ref.target === request.target
  ✓ ref.redeemed === false
  ✓ now < ref.createdAt + ref.ttlMs

If all pass → return credential, mark redeemed
If any fail → 403
```

## Output Sanitization

Bridge scrubs the credential value from all output before returning
to the gate:

```typescript
function sanitizeOutput(output: string, credential: string): string {
  if (credential.length < 4) return output;
  return output.replaceAll(credential, "[REDACTED]");
}
```

Applied to: stdout, stderr, HTTP response body, error messages.

## Audit Log

Every tool invocation is logged with these fields:

| Field | Example | Contains secret? |
|-------|---------|-----------------|
| timestamp | 2026-05-26T10:30:00Z | No |
| tool | remote_exec | No |
| itemId | abc-123 | No |
| target | staging.example.com | No |
| refId | (hashed) | No |
| approval | approved | No |
| outcome | success | No |
| errorCategory | vault_locked | No |

Never logged: credential values, decrypted payloads, ref plaintext.

## Migration Path

### Phase 1: Restrict (now)

- `search_vault`: remove username from results
- `get_credential`: restrict to `username`, `uri`, `name` only.
  Reject `password`, `totp`, `notes`, `all`.
- `execute_with_credential`: split into `remote_exec`, `api_action`,
  `browser_action`, `sign_request`

### Phase 2: Ref store (next)

- Add ref store to gate
- Add `/redeem` endpoint (HMAC-authed, bridge-only)
- Bind refs to tool + target
- Bridge redeems instead of fetching from vault directly

### Phase 3: Harden (later)

- Output sanitization in bridge
- Audit logging
- Rate limiting per tool (not just global)
- `get_credential` removed entirely or behind feature flag

## Deleted: `get_credential` for secrets

Once Phase 1 is complete, no tool returns secret fields to the agent.

For "show me my password" use cases: the gate sends the credential
to Telegram as a private message. The user reads it on their phone.
The agent receives confirmation that the credential was sent, not
the credential itself.

```
get_metadata({ itemId: "abc-123", field: "password" })
→ "This is a secret field. Sent to your Telegram instead."
→ 📱 Telegram: "Password for staging-server: ****"
```
