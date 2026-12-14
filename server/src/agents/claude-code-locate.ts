import { accessSync, constants, statSync } from "node:fs";
import { delimiter, join } from "node:path";

/**
 * Where the official Claude Code is on this machine, for the Claude Plan sign-in.
 *
 * HERMES_CLAUDE_CODE_EXECUTABLE still wins when the operator set it. Without it the server used to
 * report "not installed" even with Claude Code installed, so connecting a plan began with "install
 * Claude Code from the official site" on a machine that already had it (CEO, 14/11: connecting a
 * plan is only authorizing it). This looks where the official installers put it: the native
 * installer's ~/.local/bin, the older ~/.claude/local, Homebrew, and then every directory on PATH.
 *
 * It only finds the binary. It never downloads or modifies one, and the engine itself still needs
 * HERMES_CLAUDE_CODE_SHA256 (see index.ts), so nothing runs a binary nobody pinned.
 */
export function locateClaudeCode(
  env: Record<string, string | undefined>,
  home: string,
  isExecutable: (path: string) => boolean = executable,
): string {
  const named = env.HERMES_CLAUDE_CODE_EXECUTABLE?.trim();
  if (named) return named;
  const name = process.platform === "win32" ? "claude.exe" : "claude";
  const candidates = [
    join(home, ".local", "bin", name),
    join(home, ".claude", "local", name),
    "/opt/homebrew/bin/claude",
    "/usr/local/bin/claude",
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
