export function buildRedactionSet(credential: string): string[] {
  if (credential.length < 4) {
    return [];
  }
  const candidates = [
    credential,
    Buffer.from(credential).toString("base64"),
    encodeURIComponent(credential),
    Buffer.from(credential).toString("hex"),
    credential.replace(/"/g, '\\"'),
    credential.toLowerCase(),
    credential.toUpperCase(),
  ];
  return candidates.filter((v, i, a) => v.length >= 4 && a.indexOf(v) === i);
}

export function sanitizeOutput(output: string, credential: string): string {
  const patterns = buildRedactionSet(credential);
  if (patterns.length === 0) {
    // Credential too short to pattern-match safely — suppress all output.
    return output.length > 0 ? "[output suppressed: credential too short to redact safely]" : "";
  }
  let result = output;
  for (const pattern of patterns) {
    result = result.replaceAll(pattern, "[REDACTED]");
  }
  return result;
}
