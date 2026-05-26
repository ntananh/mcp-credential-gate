const MAX_CONTEXT_LENGTH = 500;

// C0/C1 control chars (preserving \t \n \r), zero-width chars, bidi overrides, BOM
const CONTROL_CHAR_RE = new RegExp(
  "[" +
    "\\x00-\\x08\\x0B\\x0C\\x0E-\\x1F" +
    "\\x7F-\\x9F" +
    "\\u200B-\\u200F" +
    "\\u202A-\\u202E" +
    "\\uFEFF" +
  "]",
  "g",
);

export function sanitizeContext(raw: string): string {
  const cleaned = raw.replace(CONTROL_CHAR_RE, "");
  return cleaned.length > MAX_CONTEXT_LENGTH
    ? cleaned.slice(0, MAX_CONTEXT_LENGTH)
    : cleaned;
}

export function rejectNullBytes(value: string, fieldName: string): void {
  if (value.includes("\x00")) {
    throw new Error(`Null byte in ${fieldName}`);
  }
}
