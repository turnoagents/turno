import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, lstat, mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

/**
 * Where the vault sits when nobody names it.
 *
 * `/opt/data` is the one home a container already persists: the desktop compose and the VPS mount
 * it (HERMES_HOME), and the image creates it for the server user. Without it the old per-database
 * `~/.openbot` home is used, which is right outside a container and wrong inside one — a restart
 * forgot every connected plan. A named `HERMES_MODEL_ACCOUNTS_HOME` always wins, for an operator
 * who mounted the vault elsewhere.
 */
export function modelAccountsRoot(input: {
  named?: string;
  home: string;
  databaseUrl: string;
  dataDirectory?: string;
}): string {
  const named = input.named?.trim();
  if (named) return named;
  if (input.dataDirectory && existsSync(input.dataDirectory))
    return join(input.dataDirectory, "model-accounts");
  return join(
    input.home,
    ".openbot",
    "model-accounts",
    createHash("sha256").update(input.databaseUrl).digest("hex"),
  );
}

export type Operation =
  | "list"
  | "list-all"
  | "add"
  | "remove"
  | "move"
  | "strategy"
  | "providers";
export type Scope = { kind: "person"; userId: string } | { kind: "company" };

/**
 * A pool failure with the two facts a log may safely carry: the code the helper reported (or the
 * filesystem/driver code), and the helper's exit status. Never the helper's stderr: it can contain
 * a provider's response or a secret. The routes log this instead of swallowing the failure.
 */
export class ModelAccountOperationError extends Error {
  constructor(
    readonly code: string,
    readonly exitCode: number | null,
    readonly operation: Operation,
  ) {
    super(code);
    this.name = "ModelAccountOperationError";
  }
}

function safeCode(value: unknown): string | null {
  return typeof value === "string" && /^[A-Za-z0-9_]{1,80}$/.test(value)
    ? value
    : null;
}

/** Invoke the installed Hermes pool without returning credentials to the application. */
export function createModelAccountsPool(config: {
  root: string;
  source: string;
  python: string;
  script: string;
  loginScript?: string;
  usageScript?: string;
}) {
  const root = resolve(config.root);

  async function homeFor(scope: Scope): Promise<string> {
    const identity =
      scope.kind === "company" ? "company" : `person:${scope.userId}`;
    const name = createHash("sha256").update(identity).digest("hex");
    const home = join(root, name);
    await mkdir(root, { recursive: true, mode: 0o700 });
    if ((await lstat(root)).isSymbolicLink())
      throw new Error("unsafe_profile_root");
    await chmod(root, 0o700);
    await mkdir(home, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
    });
    if (!(await lstat(home)).isDirectory())
      throw new Error("unsafe_profile_home");
    await chmod(home, 0o700);
    // Never inherit the operator's local Codex or Claude Code login.
    await writeFile(
      join(home, "config.yaml"),
      "auth:\n  adopt_external_logins: false\n",
      {
        mode: 0o600,
        flag: "wx",
      },
    ).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
    });
    return home;
  }

  async function invoke(
    scope: Scope,
    provider: string,
    operation: Operation,
    body: object,
  ) {
    let exitCode: number | null = null;
    let timedOut = false;
    try {
      const home = await homeFor(scope);
      const child = Bun.spawn(
        [
          config.python,
          "-I",
          config.script,
          config.source,
          provider,
          operation,
        ],
        {
          env: childEnv(home),
          stdin: "pipe",
          stdout: "pipe",
          stderr: "ignore",
        },
      );
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill();
      }, 20_000);
      try {
        child.stdin.write(JSON.stringify(body));
        child.stdin.end();
        const [raw, exit] = await Promise.all([
          new Response(child.stdout).text(),
          child.exited,
        ]);
        exitCode = exit;
        if (timedOut)
          throw new ModelAccountOperationError(
            "hermes_timeout",
            exitCode,
            operation,
          );
        if (raw.length > 100_000)
          throw new ModelAccountOperationError(
            "hermes_output_too_large",
            exitCode,
            operation,
          );
        let result: unknown;
        try {
          result = JSON.parse(raw);
        } catch {
          throw new ModelAccountOperationError(
            "hermes_invalid_output",
            exitCode,
            operation,
          );
        }
        if (exit !== 0) {
          const scriptCode = safeCode(
            (result as { error?: unknown } | null)?.error,
          );
          throw new ModelAccountOperationError(
            scriptCode ?? "hermes_account_operation_failed",
            exitCode,
            operation,
          );
        }
        return result;
      } catch (error) {
        /*
         * Hermes or a provider may include a secret in its diagnostics. The route logs only the
         * safe code and the exit status; the helper's stderr never enters the error.
         */
        if (error instanceof ModelAccountOperationError) throw error;
        throw new ModelAccountOperationError(
          safeCode((error as NodeJS.ErrnoException).code) ??
            "hermes_account_operation_failed",
          exitCode,
          operation,
        );
      } finally {
        clearTimeout(timer);
      }
    } catch (error) {
      if (error instanceof ModelAccountOperationError) throw error;
      const code =
        error instanceof Error &&
        /^unsafe_profile_(root|home)$/.test(error.message)
          ? error.message
          : (safeCode((error as NodeJS.ErrnoException).code) ??
            "home_unavailable");
      throw new ModelAccountOperationError(code, null, operation);
    }
  }

  /**
   * One subscription login. The helper runs in the person's own profile and reports the verification
   * URL and code, then the outcome, as JSON lines on stdout. Nothing else is read from it.
   */
  async function spawnLogin(
    scope: Scope,
    provider: string,
    label: string,
    mode?: "default" | "callback",
  ) {
    if (!config.loginScript) throw new Error("login_helper_not_configured");
    const home = await homeFor(scope);
    const args = [
      config.python,
      "-I",
      config.loginScript,
      config.source,
      provider,
      label,
      ...(mode === "callback" ? ["callback"] : []),
    ];
    const child = Bun.spawn(args, {
      env: childEnv(home),
      // A pipe, because browser-callback flows write the relayed callback back on stdin;
      // device-code providers never read it, so the pipe simply stays unused there.
      stdin: "pipe",
      stdout: "pipe",
      stderr: "ignore",
    });
    return {
      lines: splitLines(child.stdout),
      kill: () => {
        child.kill();
      },
      submit: (code: string) => {
        // One line, which is all the helper reads. A closed stdin means the flow already ended.
        try {
          const stdin = child.stdin;
          if (!stdin || typeof stdin === "number") return false;
          stdin.write(`${code.replace(/\r?\n/g, "")}\n`);
          stdin.flush();
          return true;
        } catch {
          return false;
        }
      },
    };
  }

  /**
   * Run a read-only helper inside the scope's own profile and return its one answer line. Hard
   * limit of 30 seconds; a helper that prints nothing, or more than 100 KB, yields null.
   */
  async function runProfileHelper(
    scope: Scope,
    script: string,
    args: string[],
  ): Promise<string | null> {
    const home = await homeFor(scope);
    const child = Bun.spawn(
      [config.python, "-I", script, config.source, ...args],
      {
        env: childEnv(home),
        stdin: "ignore",
        stdout: "pipe",
        stderr: "ignore",
      },
    );
    const timer = setTimeout(() => child.kill(), 30_000);
    try {
      const raw = await new Response(child.stdout).text();
      await child.exited;
      if (raw.length > 100_000) return null;
      const line = raw.split("\n").find((item) => item.trim().length > 0);
      return line ? line.trim() : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * One account's plan usage, read inside the scope's own profile, BY ACCOUNT.
   *
   * The account id is the pool's own entry id, and it has to be: a scope may hold two accounts with
   * one provider, and the provider-wide read answers for whichever credential the pool selects. Both
   * screens then drew the same percentage for both accounts, which is the defect this signature
   * fixes. Null when nothing came back.
   */
  async function readAccountUsage(
    scope: Scope,
    provider: string,
    accountId: string,
  ) {
    if (!config.usageScript) return null;
    return runProfileHelper(scope, config.usageScript, [provider, accountId]);
  }

  return { invoke, spawnLogin, runProfileHelper, readAccountUsage, homeFor };
}

function childEnv(home: string): Record<string, string> {
  return {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: home,
    HERMES_HOME: home,
    HERMES_DISABLE_LAZY_INSTALLS: "1",
  };
}

/** Lines from a child's stdout, as they arrive. A line over 100 KB ends the stream. */
async function* splitLines(
  stream: ReadableStream<Uint8Array>,
): AsyncGenerator<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let index = buffer.indexOf("\n");
    while (index >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (line) yield line;
      index = buffer.indexOf("\n");
    }
    if (buffer.length > 100_000) throw new Error("login_output_too_large");
  }
  const rest = buffer.trim();
  if (rest) yield rest;
}
