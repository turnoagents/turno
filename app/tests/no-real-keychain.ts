/**
 * No test may touch the Mac's real Keychain (#467).
 *
 * The Claude Code CLI keeps its login in the macOS Keychain ("Claude Code-credentials", account =
 * the user name), and the `security` tool reads and writes it. A test that runs either one with the
 * real home stores or asks for secrets on the developer's own machine: on 23/11 the system showed
 * "Chaves Não Encontradas ... para armazenar 'ana'" while a suite was running.
 *
 * There is no switch that turns the CLI's keychain off, so the way to make it impossible is to
 * refuse to start the program. This runs before every test file (preload), and covers the two ways a
 * test starts a process: `Bun.spawn`/`Bun.spawnSync` and `node:child_process`.
 *
 * Allowed: a `claude` that is a fixture a test wrote itself (a path under the temp folder). Refused:
 * the real one (a bare `claude` found through PATH, or any path outside the temp folder), the
 * `security` tool, and a Chrome started without `--use-mock-keychain` (Playwright adds the flag).
 */

import childProcess from "node:child_process";
import { tmpdir } from "node:os";
import { basename, resolve } from "node:path";

const TEMP_ROOTS = [tmpdir(), "/tmp", "/private/tmp", "/var/folders"].map((p) =>
  resolve(p),
);

function insideTemp(path: string): boolean {
  const full = resolve(path);
  return TEMP_ROOTS.some(
    (root) => full === root || full.startsWith(`${root}/`),
  );
}

/** Why this command may not run, or null when it may. Exported so the rule has its own test. */
export function keychainRefusal(
  command: string,
  args: readonly string[] = [],
): string | null {
  const name = basename(command).toLowerCase();
  if (name === "security")
    return "`security` reads and writes the real macOS Keychain";
  if (name === "claude" && !(command.includes("/") && insideTemp(command)))
    return "the real `claude` stores its login in the real macOS Keychain; use a fixture under the temp folder";
  if (/chrom/.test(name) && !args.includes("--use-mock-keychain"))
    return "a Chrome without --use-mock-keychain asks the real macOS Keychain for its safe-storage key";
  return null;
}

function check(command: unknown, args: unknown): void {
  if (typeof command !== "string") return;
  const refusal = keychainRefusal(
    command,
    Array.isArray(args) ? args.map(String) : [],
  );
  if (refusal)
    throw new Error(`Blocked in tests (no real Keychain): ${refusal}.`);
}

/** The program a Bun.spawn call runs: `Bun.spawn(["cmd", ...])` or `Bun.spawn({ cmd: [...] })`. */
function bunCommand(first: unknown): [unknown, unknown] {
  const cmd = Array.isArray(first)
    ? first
    : (first as { cmd?: unknown[] } | undefined)?.cmd;
  return Array.isArray(cmd) ? [cmd[0], cmd.slice(1)] : [undefined, []];
}

const bun = Bun as unknown as Record<string, (...args: unknown[]) => unknown>;
for (const method of ["spawn", "spawnSync"] as const) {
  const original = bun[method].bind(Bun);
  bun[method] = (...args: unknown[]) => {
    const [command, rest] = bunCommand(args[0]);
    check(command, rest);
    return original(...args);
  };
}

const node = childProcess as unknown as Record<
  string,
  (...args: unknown[]) => unknown
>;
for (const method of [
  "spawn",
  "spawnSync",
  "execFile",
  "execFileSync",
  "fork",
] as const) {
  const original = node[method]?.bind(childProcess);
  if (!original) continue;
  node[method] = (...args: unknown[]) => {
    check(args[0], args[1]);
    return original(...args);
  };
}
for (const method of ["exec", "execSync"] as const) {
  const original = node[method]?.bind(childProcess);
  if (!original) continue;
  node[method] = (...args: unknown[]) => {
    // A shell line: refuse when its first word is one of the programs above.
    const line = typeof args[0] === "string" ? args[0].trim() : "";
    if (/(^|[\s;&|])(security|claude)(\s|$)/.test(line))
      check(line.match(/(security|claude)/)?.[0], []);
    return original(...args);
  };
}
