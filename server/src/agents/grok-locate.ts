import { accessSync, constants, statSync } from "node:fs";
import { delimiter, join } from "node:path";

/**
 * Where the official `grok` CLI is on this machine, for the xAI Plan sign-in.
 *
 * HERMES_GROK_EXECUTABLE wins when the operator set it, the same way the Claude locator honours its
 * own variable. Without it, connecting a plan used to begin with "install the Grok CLI" on a machine
 * that already had it, which is the failure `claude-code-locate.ts` was written to end: choosing a
 * plan is only authorizing it (CEO, 14/11).
 *
 * It looks where xAI's own installer puts it — `~/.grok/bin`, then `~/.local/bin`, then Homebrew,
 * then every directory on PATH. It only FINDS a binary: it never downloads, installs or modifies
 * one, and nothing here decides whether a binary is trustworthy.
 */
export function locateGrok(
  env: Record<string, string | undefined>,
  home: string,
  isExecutable: (path: string) => boolean = executable,
): string {
  const named = env.HERMES_GROK_EXECUTABLE?.trim();
  if (named) return named;
  const name = process.platform === "win32" ? "grok.exe" : "grok";
  const candidates = [
    /*
     * WHERE THE IMAGE PUTS IT, FIRST. In the product the server runs in a container and the person
     * connecting a plan has no shell there, so the binary this deployment verified is the one that
     * exists; a copy in a home directory is a development convenience, not the normal case.
     */
    "/opt/turno/grok/bin/grok",
    // xAI's installer (`curl -fsSL https://x.ai/cli/install.sh | bash`) writes here, and `grok
    // update` replaces the binary in place, so this path survives an update.
    join(home, ".grok", "bin", name),
    join(home, ".local", "bin", name),
    "/opt/homebrew/bin/grok",
    "/usr/local/bin/grok",
    ...(env.PATH ?? "")
      .split(delimiter)
      .filter(Boolean)
      .map((directory) => join(directory, name)),
  ];
  return candidates.find((path) => isExecutable(path)) ?? "";
}

function executable(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}
