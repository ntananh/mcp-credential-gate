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

Returns non-secret fields for orchestration.

| Field | Approval required | Rationale |
|-------|-------------------|-----------|
| `name` | No | Public item name, already visible from `search_vault` |
| `username` | No | Needed for orchestration (constructing SSH commands, etc.) |
| `uri` | Yes | May contain embedded credentials (`postgres://user:pass@host`) |

Rejected fields (always): `password`, `totp`, `notes`, `all`.
Requesting a rejected field returns:
`"This is a secret field. Use remote_exec or api_action instead."`

Rate limit: 10 requests per minute.

```
get_metadata({ itemId: "abc-123", field: "username" })
→ "admin"

get_metadata({ itemId: "abc-123", field: "uri" })
→ 📱 Telegram: "Metadata request for staging-server (uri) [Approve] [Deny]"
→ "staging.example.com"
```

### `remote_exec`

Execute a CLI command with credential injected as env var or stdin.

The `credentialAs` env var name must match a strict allowlist:
`SSHPASS`, `PGPASSWORD`, `MYSQL_PWD`, `API_KEY`, `TOKEN`,
`AWS_SECRET_ACCESS_KEY`, `DATABASE_URL`.
Rejected: `PATH`, `LD_PRELOAD`, `LD_LIBRARY_PATH`, `NODE_OPTIONS`,
`PYTHONPATH`, `BASH_ENV`, `HOME`, or any name not on the allowlist.

Rate limit: 5 executions per minute.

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

Constraints:
- **HTTPS only.** Plain HTTP URLs are rejected.
- **No redirects.** The bridge does not follow redirects to prevent
  credential leakage to a different host via `Authorization` header
  forwarding.
- **Target = URL hostname.** Ref is bound to the hostname of the URL.
  A ref issued for `api.github.com` cannot be used against any other host.

Rate limit: 10 requests per minute.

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

Constraints:
- **Domain allowlist.** Only pre-configured domains are permitted.
  Exact match, no wildcard subdomains.
- **HTTPS only.** Plain HTTP URLs are rejected.
- **Selector allowlist.** Only `#id`, `.class`, `input[type=...]`, and
  `[name=...]` selectors are permitted. Attribute value selectors,
  `:has()`, and complex combinators are rejected to prevent
  selector-based data probing.
- **No JavaScript execution.** The bridge does not evaluate
  `page.evaluate()` or inject scripts. Only CDP `DOM.querySelector`
  and `Input.dispatchKeyEvent` / `Input.dispatchMouseEvent`.
- **Network isolation.** After credential fill, the bridge blocks
  outbound requests to any domain not on the allowlist until the
  action completes. Prevents page-level exfiltration via XHR/fetch
  to attacker-controlled endpoints.
- **No screenshot or DOM capture.** The bridge never returns page
  content, screenshots, or DOM state that could contain the filled
  credential. Only success/failure status.

Rate limit: 3 actions per minute.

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

Constraints:
- **Algorithm allowlist.** Only `hmac-sha256` and `hmac-sha512`.
  No symmetric encryption, no raw key export.
- **Payload size limit.** Max 64 KB. Prevents abuse as a
  general-purpose HMAC oracle.
- **Payload logged in audit.** The full payload is written to the
  audit log (it contains no secrets — only the signing key is secret).
  This allows post-incident review of what was signed.

Rate limit: 10 signatures per minute.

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
  target: string;           // derived from config per tool (see below)
  credential: string;       // the actual secret (in-memory only)
  createdAt: number;
  ttlMs: number;            // default 10_000 (10 seconds)
  redeemed: boolean;        // single-use flag
}
```

### Target derivation

The gate derives `target` deterministically from the tool config.
The agent does not supply the target directly.

| Tool | Target derivation | Example |
|------|-------------------|---------|
| `remote_exec` | First hostname-like argument from `args` | `staging.example.com` |
| `api_action` | `new URL(url).hostname` | `api.github.com` |
| `browser_action` | `new URL(url).hostname` | `accounts.google.com` |
| `sign_request` | `itemId` (no external target) | `aws-secret-key` |

If the gate cannot derive a target (e.g., `remote_exec` with no
recognizable hostname in args), the request is rejected.

### Enforcement rules

1. **Single-use**: ref is invalidated after first redemption
2. **TTL**: ref expires after 10 seconds regardless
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

Bridge scrubs the credential value and common encoded forms from all
output before returning to the gate.

### Redaction targets

The bridge builds a set of patterns from the credential and redacts
all of them:

```typescript
function buildRedactionSet(credential: string): string[] {
  if (credential.length < 4) return [];
  return [
    credential,
    Buffer.from(credential).toString("base64"),
    encodeURIComponent(credential),
    Buffer.from(credential).toString("hex"),
    credential.replace(/"/g, '\\"'),       // JSON-escaped
    credential.toLowerCase(),
    credential.toUpperCase(),
  ].filter((v, i, a) => a.indexOf(v) === i); // deduplicate
}

function sanitizeOutput(output: string, credential: string): string {
  const patterns = buildRedactionSet(credential);
  if (patterns.length === 0) return output;
  let result = output;
  for (const pattern of patterns) {
    result = result.replaceAll(pattern, "[REDACTED]");
  }
  return result;
}
```

### Short credentials

Credentials shorter than 4 characters are not redacted by pattern
matching (too many false positives). Instead, the bridge suppresses
all output entirely and returns only the exit code.

### Limitations

Pattern-based redaction cannot catch arbitrary transformations
(e.g., ROT13, custom hashing, character-by-character split). The
command allowlist is the primary defense — only pre-approved
commands run. Output sanitization is a second layer, not the
sole defense.

Applied to: stdout, stderr, HTTP response body, error messages.

## Approval Binding

The approval message shown to the user must reflect the actual
execution parameters, not just the agent-supplied context string.

### Message format

```
🔐 Credential request

Item:     staging-server
Field:    password
Tool:     remote_exec
Target:   staging.example.com
Command:  ssh admin@staging.example.com ./deploy.sh

Context (agent-supplied):
> Deploy app to staging

Ref:      a1b2c3d4 (10s TTL)

[Approve] [Deny]
```

Rules:
1. **System fields** (Item, Field, Tool, Target, Command/URL) are
   derived by the gate and cannot be influenced by the agent.
2. **Context** is displayed in a quoted block, visually separated
   from system fields, so it cannot spoof them.
3. **Newlines in context** are replaced with spaces to prevent
   layout injection.
4. **Target in approval must match ref target.** The gate computes
   the target before sending the approval. The same target is bound
   to the ref. There is no gap between what the user sees and what
   the bridge verifies.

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

## Rate Limits

Per-tool rate limits, enforced at the gate regardless of approval
status:

| Tool | Limit | Window |
|------|-------|--------|
| `search_vault` | 10 | 60s |
| `get_metadata` | 10 | 60s |
| `remote_exec` | 5 | 60s |
| `api_action` | 10 | 60s |
| `browser_action` | 3 | 60s |
| `sign_request` | 10 | 60s |

Global ceiling: 20 requests per minute across all tools combined.
Concurrent pending approvals: max 3.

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
