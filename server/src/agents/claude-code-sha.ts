import { readFileSync } from "node:fs";

/**
 * The SHA-256 the engine checks the Claude Code binary against.
 *
 * WHY A FILE AND NOT ONLY THE VARIABLE. `HERMES_CLAUDE_CODE_SHA256` is per architecture, and a
 * Dockerfile `ENV` has no way to express one value per `TARGETARCH`: whatever literal it carried
 * would be wrong on the other architecture, and a wrong hash is worse than none — the engine refuses
 * the binary and the Claude Plan never turns on. The image installs the binary and writes the hash
 * beside it in the same build step (`server/scripts/claude-code-install.sh`), so this reads what was
 * verified rather than a second copy somebody typed.
 *
 * `HERMES_CLAUDE_CODE_SHA256` still wins when the operator set it: a deployment that pins its own
 * build keeps working exactly as before. A file that is missing or unreadable is an empty answer,
 * not a throw — the caller treats "no hash" as "no Claude Plan", which is the honest state.
 */
export function readClaudeCodeSha256(
  env: Record<string, string | undefined>,
  readFile: (path: string) => string = (path) => readFileSync(path, "utf8"),
): string {
  const named = env.HERMES_CLAUDE_CODE_SHA256?.trim();
  if (named) return named;
  const file = env.HERMES_CLAUDE_CODE_SHA256_FILE?.trim();
  if (!file) return "";
  try {
    return readFile(file).trim();
  } catch {
    return "";
  }
}
