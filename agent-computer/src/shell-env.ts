import { readFileSync } from "node:fs";

export function egressShellEnvironment(): Record<string, string> {
  return {};
}

export type ShellResult = {
  command: string;
  exitCode: number;
  stdout: string;
  stderr: string;
  truncated: boolean;
  timedOut: boolean;
  /**
   * The command was killed by the cgroup's memory limit, which is a fact the kernel counts
   * (`oom_kill` in `/sys/fs/cgroup/memory.events`), not a guess from exit 137.
   */
  outOfMemory: boolean;
  /**
   * It ended on a signal (exit code 128 + the signal): 9 for SIGKILL, whichever the command did
   * not choose. Set even when the signal was not the memory limit's, so the person is not told
   * memory when nobody counted an OOM kill. Absent from a computer older than the field.
   */
  stoppedBySignal?: number;
  elapsedMs: number;
  /** Never typed: the shell was busy with something a person started. */
  notRun?: boolean;
};

const PATH_NAMES = ["PATH"] as const;
const LOCALE_NAMES = ["LANG", "LANGUAGE"] as const;
const TERMINAL_NAMES = ["TERM", "TERMINFO", "COLORTERM"] as const;
const PROXY_NAMES = [
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "ALL_PROXY",
  "FTP_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
  "all_proxy",
  "ftp_proxy",
] as const;

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const LOCALE_CATEGORY = /^LC_[A-Za-z0-9_]+$/;

const NEVER_PASSED = new Set([
  "BASH_ENV",
  "ENV",
  "BASH_XTRACEFD",
  "BASHOPTS",
  "SHELLOPTS",
  "CDPATH",
  "GLOBIGNORE",
  "IFS",
  "LD_PRELOAD",
  "LD_LIBRARY_PATH",
  "LD_AUDIT",
  "PS4",
]);

function extraShellEnvNames(raw: string | undefined): readonly string[] {
  if (raw === undefined || raw.trim() === "") return [];
  const named = raw.split(",").map((name) => name.trim());

  for (const name of named) {
    if (name === "") continue;
    if (!ENV_NAME.test(name)) {
      console.warn(
        JSON.stringify({
          type: "computer-shell-env-ignored",
          name,
          reason: "not a variable name",
        }),
      );
      continue;
    }
    if (NEVER_PASSED.has(name)) {
      console.warn(
        JSON.stringify({
          type: "computer-shell-env-refused",
          name,
          reason:
            "runs before every command rather than informing one, so it is never passed",
        }),
      );
    }
  }

  return named.filter((name) => ENV_NAME.test(name) && !NEVER_PASSED.has(name));
}

function decodeUserinfo(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch (e) {
    if (e instanceof URIError) return value;
    throw e;
  }
}

function stripProxyCredentials(raw: string): {
  server: string;
  username?: string;
  password?: string;
} {
  const trimmed = raw.trim();
  let url: URL | null = null;
  let synthetic = "";
  try {
    const asWritten = new URL(trimmed);
    if (asWritten.host !== "") url = asWritten;
  } catch (e) {
    if (!(e instanceof TypeError)) throw e;
  }
  if (!url) {
    synthetic = "http://";
    try {
      url = new URL(`${synthetic}${trimmed}`);
    } catch (e) {
      if (!(e instanceof TypeError)) throw e;
      return { server: trimmed };
    }
  }
  const username = url.username ? decodeUserinfo(url.username) : undefined;
  const password = url.password ? decodeUserinfo(url.password) : undefined;
  url.username = "";
  url.password = "";
  return {
    server: url.toString().replace(/\/$/, "").slice(synthetic.length),
    ...(username ? { username } : {}),
    ...(password ? { password } : {}),
  };
}

function withoutUserinfo(raw: string): string {
  const { server, username, password } = stripProxyCredentials(raw);
  if (username === undefined && password === undefined) return raw;
  return server;
}

export function environmentForCommand(
  source: NodeJS.ProcessEnv,
  workspaceDir: string,
): Record<string, string> {
  const env: Record<string, string> = {};

  const copy = (name: string) => {
    const value = source[name];
    if (value !== undefined) env[name] = value;
  };

  const copyProxy = (name: string) => {
    const value = source[name];
    if (value !== undefined) env[name] = withoutUserinfo(value);
  };

  for (const name of PATH_NAMES) copy(name);
  for (const name of LOCALE_NAMES) copy(name);
  for (const name of Object.keys(source)) {
    if (LOCALE_CATEGORY.test(name)) copy(name);
  }
  for (const name of TERMINAL_NAMES) copy(name);
  for (const name of PROXY_NAMES) copyProxy(name);
  for (const name of extraShellEnvNames(source.COMPUTER_SHELL_ENV)) copy(name);

  env.HOME = workspaceDir;
  env.BUN_INSTALL_CACHE_DIR = `${workspaceDir}/.cache/bun`;
  env.npm_config_cache = `${workspaceDir}/.cache/npm`;
  env.PIP_CACHE_DIR = `${workspaceDir}/.cache/pip`;
  env.XDG_CACHE_HOME = `${workspaceDir}/.cache/xdg`;
  env.CARGO_HOME = `${workspaceDir}/.cache/cargo`;
  if (env.DEBIAN_FRONTEND === undefined) env.DEBIAN_FRONTEND = "noninteractive";
  return env;
}

const CGROUP_MEMORY_EVENTS = "/sys/fs/cgroup/memory.events";

export function readCgroupOomKills(): number | null {
  try {
    const text = readFileSync(CGROUP_MEMORY_EVENTS, "utf8");
    const found = /^oom_kill\s+(\d+)$/m.exec(text);
    return found ? Number(found[1]) : null;
  } catch {
    return null;
  }
}
