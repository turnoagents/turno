import { readFileSync } from "node:fs";

/**
 * The SHA-256 the server expects the installed `grok` binary to have.
 *
 * WHY A FILE AND NOT ONLY THE VARIABLE. The hash is per architecture, and a Dockerfile `ENV` has no
 * way to express one value per `TARGETARCH`: whatever literal it carried would be wrong on the other
 * architecture, and a wrong hash is worse than none. The image installs the binary and writes the
 * hash beside it in the same build step (`server/scripts/grok-install.sh`), so this reads what was
 * verified rather than a second copy somebody typed.
 *
 * `HERMES_GROK_SHA256` still wins when the operator set it, so a deployment that pins its own build
 * keeps working exactly as before. A missing or unreadable file is an empty answer, not a throw.
 */
export function readGrokSha256(
  env: Record<string, string | undefined>,
  readFile: (path: string) => string = (path) => readFileSync(path, "utf8"),
): string {
  const named = env.HERMES_GROK_SHA256?.trim();
  if (named) return named;
  const file = env.HERMES_GROK_SHA256_FILE?.trim();
  if (!file) return "";
  try {
    return readFile(file).trim();
  } catch {
    return "";
  }
}
