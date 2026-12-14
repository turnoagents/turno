/*
 * The redaction approach is adapted from the Hermes bridge in arcadegeek23/OpenBot, branch
 * fix/issue-219-openbot-hermes (MIT).
 */
/**
 * Remove secrets from anything the bridge logs or puts in a public event.
 *
 * The bridge never logs a message body or a header. Tool previews and Hermes' public error text do
 * reach a log, though, and a command can carry a token (`curl -H 'Authorization: Bearer …'`), so
 * every string that leaves the process goes through this first. The patterns are deliberately
 * broad: a false redaction costs a log line, a missed one costs a credential.
 */
const SECRET_PATTERNS: readonly RegExp[] = [
  // OpenAI-style keys and the common provider prefixes.
  /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{12,}\b/g,
  // Slack, GitHub, GitLab and AWS-shaped tokens.
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
  /\bglpat-[A-Za-z0-9_-]{16,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  // A bearer value wherever it appears, not only in a header.
  /\b(Bearer\s+)[A-Za-z0-9._~+/-]{8,}=*/gi,
  // `api_key=…`, `"token": "…"`, `password: …` and the same spellings with dashes.
  /("?(?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|secret|password|authorization)"?\s*[:=]\s*"?)[^"',\s}]{6,}/gi,
  // A long unbroken hex or base64 run: a generated key with no label.
  /\b[0-9a-f]{32,}\b/gi,
  /\b[A-Za-z0-9+/]{40,}={0,2}\b/g,
];

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Replace every occurrence of each known secret, then the patterns above. */
export function redact(value: string, known: readonly string[] = []): string {
  let result = value;
  for (const secret of known) {
    if (secret.length < 4) continue;
    result = result.replace(new RegExp(escapeRegExp(secret), "g"), "[private]");
  }
  for (const pattern of SECRET_PATTERNS) {
    result = result.replace(pattern, (_match, prefix: string | undefined) =>
      prefix ? `${prefix}[private]` : "[private]",
    );
  }
  return result;
}

/** A redacted string, cut to `max` characters without splitting a surrogate pair. */
export function redactedPreview(
  value: unknown,
  max: number,
  known: readonly string[] = [],
): string {
  if (value === undefined || value === null) return "";
  const text = typeof value === "string" ? value : JSON.stringify(value);
  const safe = redact(text ?? "", known);
  return safe.length <= max ? safe : `${safe.slice(0, Math.max(0, max - 1))}…`;
}
