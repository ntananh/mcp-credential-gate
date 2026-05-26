// Captures group 1 = hostname or IPv4, with optional "user@" prefix and ":port" suffix.
const REMOTE_EXEC_HOST_RE =
  /^(?:[^@\s/]+@)?([a-zA-Z0-9][a-zA-Z0-9.-]+\.[a-zA-Z]{2,}|(?:\d{1,3}\.){3}\d{1,3})(?::\d+)?$/;

// Derives target from args (not agent input) to prevent approval-binding spoofing.
export function deriveRemoteExecTarget(args: readonly string[]): string | undefined {
  for (const arg of args) {
    const match = arg.match(REMOTE_EXEC_HOST_RE);
    if (match) {
      return match[1];
    }
  }
  return undefined;
}

export function scrubUri(uri: string): string {
  // Vault URI values can embed credentials (postgres://user:pass@host) — never return them raw.
  try {
    const parsed = new URL(uri);
    parsed.username = "";
    parsed.password = "";
    return parsed.toString();
  } catch {
    return uri;
  }
}
