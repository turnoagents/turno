/**
 * Antigravity Plan accounts, signed in with the official CLI.
 *
 * Google permits an end user signing the unmodified Antigravity CLI in with their own Google AI
 * plan, and the CLI keeps the session itself. This module never speaks Google's OAuth protocol: it
 * starts `antigravity acp --login`, shows the page the CLI prints, hands the pasted code back and
 * believes the CLI's exit, exactly like `agents/claude-code.ts` does for Claude.
 *
 * EVERY ACCOUNT IS A DIFFERENT MACHINE TO THE CLI. Each one gets its own `HOME`, `--app-data-dir`
 * and `--gemini-dir`. The `HOME` is private and has no `Library/Keychains`, so the macOS Keychain
 * that already holds the operator's Google login is not visible: a fresh account cannot silently
 * borrow the session of whoever is logged in on the machine. This is the behaviour measured on the
 * official 1.5.24 binary: with a fresh HOME, `acp --login` printed a new Google page instead of
 * reusing the Keychain entry. The test with the fake CLI asserts that the child never receives the
 * real HOME and that two accounts never share a folder.
 *
 * The credential lives inside the account's folders and is never read, copied or returned. A small
 * marker records only that a login finished and the e-mail the CLI printed, so the screen can name
 * the row between restarts.
 */
import { randomUUID } from "node:crypto";
import {
  chmod,
  mkdir,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { productName } from "@openbot/shared/product-name";
import {
  ANTIGRAVITY_LOCK,
  type AntigravityLock,
  antigravityDownloadAllowed,
  antigravityExecutablePath,
  installAntigravity,
  installedAntigravity,
  verifyInstalledAntigravity,
} from "./antigravity-install";

const ACCOUNT_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const LABEL = /^[\p{L}\p{N}_ .-]{1,80}$/u;
const MAX_OUTPUT = 64_000;
/** The only pages a login may show: Google's consent screen and Antigravity's own callback. */
const SIGN_IN_HOSTS = new Set(["accounts.google.com", "antigravity.google"]);

export type AntigravityReconnectReason =
  | "not_signed_in"
  | "login_expired"
  | "read_timeout"
  | "read_failed"
  | "not_read_yet"
  | "unavailable";

export type AntigravityPlanAccount = {
  id: string;
  label: string;
  createdAt: string;
  email: string | null;
  plan: string | null;
  connected: boolean;
  needsReconnect: boolean;
  reconnectReason: AntigravityReconnectReason | null;
};

export type AntigravityPlanStatus = {
  accounts: AntigravityPlanAccount[];
  installed: boolean;
  executable: string | null;
  version: string;
};

export type AntigravityPlanLogin = {
  id: string;
  accountId: string;
  url: string | null;
  /** Loopback port parsed from the Google OAuth `redirect_uri`, for the Mac Desktop relay (#77). */
  callbackPort?: number | null;
  status:
    | "starting"
    | "authorize"
    | "code-sent"
    | "done"
    | "failed"
    | "cancelled"
    | "expired";
  expiresAt: string;
  error: string | null;
};

export type AntigravityPlanUsage = {
  plan: string | null;
  source: "cli_usage";
  windows: Array<{
    key: "session" | "week" | "week_model" | "month" | "other";
    usedPercent: number | null;
    resetAt: string | null;
    scope: "account" | "model";
  }>;
  details: string[];
  unavailableReason: AntigravityReconnectReason | null;
  needsReconnect: boolean;
};

type StoredAccount = {
  id: string;
  label: string;
  createdAt: string;
  ownerUserId: string;
  email?: string | null;
};

type Stored = { accounts: StoredAccount[] };

type Flow = {
  ownerUserId: string;
  login: AntigravityPlanLogin;
  callbackPort: number | null;
  callbackPath: string;
  callbackState: string | null;
  callbackRelayed: boolean;
  child: Bun.Subprocess | null;
  output: string;
  codeSent: boolean;
  succeeded: boolean;
  kill: () => void;
  expiryTimer: ReturnType<typeof setTimeout>;
  waiters: Array<() => void>;
};

export type LoopbackCallbackInfo = {
  port: number;
  path: string;
  state: string | null;
};

export type CallbackRelayEntry = {
  ownerUserId: string;
  status: AntigravityPlanLogin["status"];
  expiresAt: string;
  callbackPort: number | null;
  callbackPath: string;
  callbackState: string | null;
  callbackRelayed: boolean;
};

export type CallbackRelayResult =
  | {
      ok: true;
      status: number;
      message?: string;
      messageEn?: string;
    }
  | {
      ok: false;
      status: 400 | 403 | 404 | 409 | 410 | 502;
      error: string;
      message?: string;
      messageEn?: string;
    };

/**
 * Extract loopback port, callback path, and OAuth `state` from the Google sign-in URL printed by
 * the Antigravity CLI (`redirect_uri=http://localhost:<port>/auth/callback`).
 */
export function extractLoopbackCallback(
  signInUrl: string,
): LoopbackCallbackInfo | null {
  try {
    const outer = new URL(signInUrl);
    const redirectRaw = outer.searchParams.get("redirect_uri");
    if (!redirectRaw) return null;
    const redirect = new URL(redirectRaw);
    if (redirect.protocol !== "http:") return null;
    if (
      redirect.hostname !== "localhost" &&
      redirect.hostname !== "127.0.0.1"
    ) {
      return null;
    }
    const port = Number(redirect.port);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) return null;
    const path = redirect.pathname?.startsWith("/")
      ? redirect.pathname
      : "/auth/callback";
    const state = outer.searchParams.get("state");
    return { port, path, state: state && state.length > 0 ? state : null };
  } catch {
    return null;
  }
}

/**
 * Validate and relay a single-use OAuth loopback callback from the Mac Desktop host listener to
 * the CLI's `127.0.0.1:<port>` inside the container (#77).
 */
export async function relayLoopbackCallback(
  entry: CallbackRelayEntry | undefined,
  ownerUserId: string,
  input: { path?: string; query: string },
  deps?: { now?: () => number; fetch?: typeof fetch },
): Promise<CallbackRelayResult> {
  const now = deps?.now ?? Date.now;
  if (!entry || entry.ownerUserId !== ownerUserId) {
    return { ok: false, status: 404, error: "not_found" };
  }
  if (entry.status === "expired" || Date.parse(entry.expiresAt) <= now()) {
    return { ok: false, status: 410, error: "expired" };
  }
  if (entry.callbackRelayed) {
    return { ok: false, status: 409, error: "already_relayed" };
  }
  if (entry.status !== "authorize" && entry.status !== "starting") {
    return { ok: false, status: 409, error: "login_not_active" };
  }
  if (!entry.callbackPort) {
    return { ok: false, status: 409, error: "no_callback_port" };
  }
  const rawQuery = input.query.replace(/^\?/, "");
  if (rawQuery.length > 8192 || /[\r\n]/.test(rawQuery)) {
    return { ok: false, status: 400, error: "invalid_query" };
  }
  const params = new URLSearchParams(rawQuery);
  const incomingState = params.get("state");
  if (entry.callbackState && incomingState !== entry.callbackState) {
    return { ok: false, status: 403, error: "state_mismatch" };
  }
  if (
    input.path !== undefined &&
    input.path !== "" &&
    input.path !== entry.callbackPath
  ) {
    return { ok: false, status: 400, error: "invalid_callback_path" };
  }
  const targetPath = entry.callbackPath;
  entry.callbackRelayed = true;
  const targetUrl = `http://127.0.0.1:${entry.callbackPort}${targetPath}${rawQuery ? `?${rawQuery}` : ""}`;
  try {
    const fetchFn = deps?.fetch ?? fetch;
    const res = await fetchFn(targetUrl, { method: "GET", redirect: "manual" });
    if (res.status >= 500) {
      // A 5xx from the local CLI callback server is transient: release the slot so the person can retry.
      entry.callbackRelayed = false;
      return {
        ok: false,
        status: 502,
        error: "callback_cli_error",
        message:
          "O serviço local de login retornou um erro temporário. Tente novamente.",
        messageEn:
          "The local sign-in callback returned a temporary error. Please try again.",
      };
    }
    if (res.status >= 400) {
      // A 4xx means the CLI explicitly rejected the callback; keep it consumed and explain clearly.
      return {
        ok: true,
        status: res.status,
        message:
          "O código de login foi recusado pelo Antigravity. Inicie o login novamente.",
        messageEn:
          "The sign-in callback was rejected by Antigravity. Please start the login again.",
      };
    }
    return { ok: true, status: res.status };
  } catch {
    // Allow a subsequent retry (or manual paste) with the same state until the login expires.
    entry.callbackRelayed = false;
    return {
      ok: false,
      status: 502,
      error: "callback_unreachable",
      message:
        "Não foi possível alcançar o serviço local de login. Tente novamente.",
      messageEn:
        "Could not reach the local sign-in callback server. Please try again.",
    };
  }
}

/** The one page in the CLI's output that a person may be sent to. */
export function signInLink(text: string): string | null {
  for (const match of text.matchAll(/https:\/\/[^\s"'<>]+/g)) {
    try {
      const url = new URL(match[0]);
      if (SIGN_IN_HOSTS.has(url.hostname)) return url.href;
    } catch {
      // Not a URL; keep looking.
    }
  }
  return null;
}

/** What the CLI may print as the account's e-mail. Never a token. */
export function emailInOutput(text: string): string | null {
  const match = text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
  return match ? match[0] : null;
}

export function antigravityLoginCode(value: string): string | null {
  const code = value.trim();
  return /^\S{8,4096}$/.test(code) ? code : null;
}

export function createAntigravityPlanAccounts(options: {
  /** The Hermes profiles home; accounts live at `antigravity-plan/accounts/`. */
  home: string;
  /** An operator-provided binary; the pinned install is used when absent. */
  executable?: string;
  /** Extra PATH segments for the CLI. */
  path?: string;
  lock?: AntigravityLock;
  fetch?: typeof fetch;
  now?: () => number;
  startupMs?: number;
  lifetimeMs?: number;
  completeMs?: number;
  /** Test-only environment for the fake CLI; never a credential. */
  extraEnv?: Record<string, string>;
  /** The account appeared, connected, signed out or went: any held reading is stale. */
  onLoginChanged?: (ownerUserId: string, accountId: string) => void;
}) {
  const lock = options.lock ?? ANTIGRAVITY_LOCK;
  const root = join(options.home, "antigravity-plan");
  const accountsFile = join(root, "accounts.json");
  const now = options.now ?? Date.now;
  const startupMs = options.startupMs ?? 30_000;
  const lifetimeMs = options.lifetimeMs ?? 15 * 60_000;
  const completeMs = options.completeMs ?? 90_000;
  const busy = new Set<string>();
  const flows = new Map<string, Flow>();
  const children = new Set<Bun.Subprocess>();

  const dirs = (id: string) => {
    const base = join(root, "accounts", id);
    return {
      base,
      app: join(base, "app"),
      // The CLI's language server refuses an absolute `--app-data-dir`; it resolves the flag
      // relative to `--gemini-dir`, so the execution passes `../app`. HOME is the account root.
      home: base,
      gemini: join(base, "gemini"),
      usage: join(base, "usage"),
      bin: join(base, "bin"),
      loginUrl: join(base, "login-url.txt"),
      marker: join(base, "connected.json"),
    };
  };

  async function executable(): Promise<string | null> {
    if (options.executable) return options.executable;
    return installedAntigravity(options.home, lock);
  }

  async function readStored(): Promise<Stored> {
    try {
      const raw = JSON.parse(await readFile(accountsFile, "utf8")) as Stored;
      return {
        accounts: Array.isArray(raw.accounts)
          ? raw.accounts.filter(
              (item) =>
                typeof item?.id === "string" &&
                ACCOUNT_ID.test(item.id) &&
                typeof item.ownerUserId === "string" &&
                item.ownerUserId.length > 0,
            )
          : [],
      };
    } catch {
      return { accounts: [] };
    }
  }

  async function writeStored(stored: Stored): Promise<void> {
    await mkdir(root, { recursive: true, mode: 0o700 });
    const temporary = `${accountsFile}.${randomUUID()}.tmp`;
    await writeFile(temporary, `${JSON.stringify(stored, null, 2)}\n`, {
      mode: 0o600,
    });
    await rename(temporary, accountsFile);
  }

  async function owned(ownerUserId: string): Promise<StoredAccount[]> {
    return (await readStored()).accounts.filter(
      (item) => item.ownerUserId === ownerUserId,
    );
  }

  async function accountOf(
    ownerUserId: string,
    accountId: string,
  ): Promise<StoredAccount | undefined> {
    if (!ACCOUNT_ID.test(accountId)) return undefined;
    return (await owned(ownerUserId)).find((item) => item.id === accountId);
  }

  async function markerOf(id: string): Promise<{
    at?: string;
    email?: string | null;
    plan?: string | null;
  } | null> {
    try {
      return JSON.parse(await readFile(dirs(id).marker, "utf8")) as {
        at?: string;
        email?: string | null;
        plan?: string | null;
      };
    } catch {
      return null;
    }
  }

  async function hasLogin(id: string): Promise<boolean> {
    return (await markerOf(id)) !== null;
  }

  async function rememberLogin(
    id: string,
    plan: string | null = null,
  ): Promise<void> {
    await writeFile(
      dirs(id).marker,
      `${JSON.stringify({ at: new Date(now()).toISOString(), email: null, plan }, null, 2)}\n`,
      { mode: 0o600 },
    );
  }

  async function publicAccount(
    stored: StoredAccount,
  ): Promise<AntigravityPlanAccount> {
    const marker = await markerOf(stored.id);
    const connected = marker !== null;
    return {
      id: stored.id,
      label: stored.label,
      createdAt: stored.createdAt,
      email: marker?.email ?? stored.email ?? null,
      plan: marker?.plan ?? null,
      connected,
      needsReconnect: !connected,
      reconnectReason: connected ? null : "not_signed_in",
    };
  }

  /** The clean environment one account's CLI runs with. No keychain bridge, no provider keys. */
  function envFor(id: string, home = dirs(id).home): Record<string, string> {
    const { app, gemini, bin } = dirs(id);
    return {
      PATH: `${bin}:${options.path ?? process.env.PATH ?? "/usr/bin:/bin"}`,
      HOME: home,
      GEMINI_HOME: gemini,
      // The CLI's own app-data switches (the documented ACP flags) and the data directory its
      // background pieces read. Both point at this account and nowhere else.
      ANTIGRAVITY_EXECUTABLE_DATA_DIR: app,
      ANTIGRAVITY_SIDECAR_APP_DATA_DIR: app,
      ...(process.env.USER ? { USER: process.env.USER } : {}),
      ...(process.env.LANG ? { LANG: process.env.LANG } : {}),
      ...(process.env.LC_ALL ? { LC_ALL: process.env.LC_ALL } : {}),
      ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}),
      ...(process.env.TERM ? { TERM: process.env.TERM } : {}),
      ...(options.extraEnv ?? {}),
      NO_COLOR: "1",
    };
  }

  async function spawn(
    id: string,
    args: string[],
    run: { home?: string; cwd?: string } = {},
  ) {
    const binary = await executable();
    if (!binary) throw new Error("antigravity_not_installed");
    if (!(await verifyInstalledAntigravity(binary, lock)))
      throw new Error("antigravity_binary_hash_mismatch");
    await mkdir(dirs(id).base, { recursive: true, mode: 0o700 });
    const child = Bun.spawn([binary, ...args], {
      env: envFor(id, run.home),
      cwd: run.cwd ?? dirs(id).base,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });
    children.add(child);
    void child.exited.finally(() => children.delete(child));
    return child;
  }

  async function prepare(id: string): Promise<void> {
    const { base, app, gemini, bin } = dirs(id);
    for (const directory of [base, app, gemini, bin]) {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      await chmod(directory, 0o700);
    }
  }

  /**
   * The CLI's ACP `authenticate` opens Google through the system's `open`, with a loopback
   * callback. This wrapper captures the Google URL and opens nothing: the screen opens it, and the
   * CLI keeps waiting for `localhost:<port>/auth/callback`. It is the direct login, no code paste.
   */
  async function prepareBrowserCapture(id: string): Promise<void> {
    const { bin, loginUrl } = dirs(id);
    const script = [
      "#!/bin/sh",
      `target='${loginUrl.replaceAll("'", "'\\''")}'`,
      'for arg in "$@"; do',
      '  case "$arg" in https://accounts.google.com/*) printf \'%s\\n\' "$arg" > "$target" ;; esac',
      "done",
      "exit 0",
      "",
    ].join("\n");
    for (const name of ["open", "xdg-open"]) {
      const path = join(bin, name);
      await writeFile(path, script, { mode: 0o700 });
      await chmod(path, 0o700);
    }
    await rm(loginUrl, { force: true });
  }

  /** `usage` has no app-dir flag; a private HOME with the two default names pointing at the app. */
  async function prepareUsageHome(id: string): Promise<void> {
    const { app, usage } = dirs(id);
    await mkdir(join(usage, ".gemini"), { recursive: true, mode: 0o700 });
    await chmod(usage, 0o700);
    for (const link of [
      join(usage, "antigravity-cli"),
      join(usage, ".gemini", "antigravity-cli"),
    ]) {
      await rm(link, { recursive: true, force: true });
      await symlink(app, link);
    }
  }

  function finish(
    flow: Flow,
    status: AntigravityPlanLogin["status"],
    error: string | null,
  ) {
    if (flow.login.status === "done" || flow.login.status === "failed") return;
    flow.login.status = status;
    flow.login.error = error;
    if (status === "done")
      options.onLoginChanged?.(flow.ownerUserId, flow.login.accountId);
    clearTimeout(flow.expiryTimer);
    flow.kill();
    for (const wake of flow.waiters.splice(0)) wake();
  }

  async function status(): Promise<AntigravityPlanStatus> {
    const path = await executable();
    return {
      accounts: [],
      installed: path !== null,
      executable: path,
      version: lock.version,
    };
  }

  async function list(ownerUserId: string): Promise<AntigravityPlanStatus> {
    const base = await status();
    return {
      ...base,
      accounts: await Promise.all(
        (await owned(ownerUserId)).map(publicAccount),
      ),
    };
  }

  async function add(
    ownerUserId: string,
    label: string,
  ): Promise<AntigravityPlanAccount> {
    const trimmed = label.trim();
    if (!LABEL.test(trimmed)) throw new Error("invalid_label");
    if (!ownerUserId.trim()) throw new Error("invalid_request");
    const stored = await readStored();
    const account: StoredAccount = {
      id: randomUUID(),
      label: trimmed,
      createdAt: new Date(now()).toISOString(),
      ownerUserId,
    };
    await prepare(account.id);
    await writeStored({ accounts: [...stored.accounts, account] });
    return publicAccount(account);
  }

  async function remove(
    ownerUserId: string,
    accountId: string,
  ): Promise<boolean> {
    if (!(await accountOf(ownerUserId, accountId))) return false;
    for (const flow of flows.values())
      if (flow.login.accountId === accountId) finish(flow, "cancelled", null);
    busy.delete(accountId);
    await rm(dirs(accountId).base, { recursive: true, force: true });
    await writeStored({
      accounts: (await readStored()).accounts.filter(
        (item) => item.id !== accountId,
      ),
    });
    options.onLoginChanged?.(ownerUserId, accountId);
    return true;
  }

  /**
   * The direct login. The CLI's ACP `authenticate` opens Google through the system `open`, with a
   * loopback callback (`http://localhost:<port>/auth/callback`). The `open` wrapper in the
   * account's `bin/` captures the Google URL instead of opening a browser; the screen opens it.
   * `authenticate` resolves only after the person finishes in the browser, and that is the only
   * moment the account becomes connected. No code is pasted and no token is read.
   */
  async function login(
    ownerUserId: string,
    accountId: string,
    loginOptions: { reconnect?: boolean } = {},
  ): Promise<AntigravityPlanLogin> {
    if (!(await executable())) throw new Error("antigravity_not_installed");
    const account = await accountOf(ownerUserId, accountId);
    if (!account) throw new Error("account_not_found");
    for (const existing of flows.values())
      if (
        existing.login.accountId === accountId &&
        (existing.login.status === "starting" ||
          existing.login.status === "authorize")
      )
        return existing.login;
    if (busy.has(accountId)) throw new Error("login_in_progress");
    if (!loginOptions.reconnect && (await hasLogin(accountId))) {
      return {
        id: randomUUID(),
        accountId,
        url: "already-connected",
        status: "done",
        expiresAt: new Date(now() + lifetimeMs).toISOString(),
        error: null,
      };
    }
    busy.add(accountId);
    await prepare(accountId);
    await prepareBrowserCapture(accountId);
    const { base, gemini, loginUrl } = dirs(accountId);
    const id = randomUUID();
    const flow: Flow = {
      ownerUserId,
      login: {
        id,
        accountId,
        url: null,
        callbackPort: null,
        status: "starting",
        expiresAt: new Date(now() + lifetimeMs).toISOString(),
        error: null,
      },
      callbackPort: null,
      callbackPath: "/auth/callback",
      callbackState: null,
      callbackRelayed: false,
      child: null,
      output: "",
      codeSent: false,
      succeeded: false,
      kill: () => {},
      expiryTimer: setTimeout(
        () => finish(flow, "expired", "expired"),
        lifetimeMs,
      ),
      waiters: [],
    };
    flows.set(id, flow);

    let child: Bun.Subprocess;
    try {
      child = await spawn(
        accountId,
        ["acp", "--app-data-dir", "../app", "--gemini-dir", gemini],
        { cwd: base },
      );
    } catch (error) {
      busy.delete(accountId);
      flows.delete(id);
      throw error;
    }
    flow.child = child;

    const pending = new Map<
      number,
      { resolve: (value: unknown) => void; reject: (error: unknown) => void }
    >();
    let nextId = 1;
    const request = (
      method: string,
      params: Record<string, unknown>,
      timeout: number,
    ) =>
      new Promise<unknown>((resolve, reject) => {
        const requestId = nextId++;
        const timer = setTimeout(() => {
          pending.delete(requestId);
          reject(new Error(`timeout:${method}`));
        }, timeout);
        pending.set(requestId, {
          resolve: (value) => {
            clearTimeout(timer);
            resolve(value);
          },
          reject: (error) => {
            clearTimeout(timer);
            reject(error);
          },
        });
        const stdin = child.stdin;
        if (!stdin || typeof stdin === "number") {
          clearTimeout(timer);
          pending.delete(requestId);
          reject(new Error("no_stdin"));
          return;
        }
        stdin.write(
          `${JSON.stringify({
            jsonrpc: "2.0",
            id: requestId,
            method,
            params,
          })}\n`,
        );
        stdin.flush();
      });

    const settle = (
      status: AntigravityPlanLogin["status"],
      error: string | null,
    ) => {
      if (flow.login.status === "done" || flow.login.status === "failed")
        return;
      finish(flow, status, error);
    };
    flow.kill = () => {
      try {
        child.kill();
      } catch {
        // Already gone.
      }
      busy.delete(accountId);
    };

    // Read the ACP wire. The only server request a login can receive is a permission request;
    // cancel it, as the account has no session yet.
    const decoder = new TextDecoder();
    let buffer = "";
    void (async () => {
      for await (const chunk of child.stdout as ReadableStream<Uint8Array>) {
        buffer += decoder.decode(chunk, { stream: true });
        for (;;) {
          const newline = buffer.indexOf("\n");
          if (newline < 0) break;
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          if (!line) continue;
          let message: {
            id?: number;
            method?: string;
            params?: unknown;
            result?: unknown;
            error?: { code?: number; message?: string };
          };
          try {
            message = JSON.parse(line) as typeof message;
          } catch {
            continue;
          }
          if (typeof message.id === "number" && pending.has(message.id)) {
            const waiter = pending.get(message.id);
            pending.delete(message.id);
            if (message.error) waiter?.reject(message.error);
            else waiter?.resolve(message.result);
            continue;
          }
          if (typeof message.method === "string" && message.id !== undefined) {
            const stdin = child.stdin;
            if (stdin && typeof stdin !== "number") {
              stdin.write(
                `${JSON.stringify({
                  jsonrpc: "2.0",
                  id: message.id,
                  result: { outcome: { outcome: "cancelled" } },
                })}\n`,
              );
              stdin.flush();
            }
          }
        }
      }
    })().catch(() => undefined);
    void new Response(child.stderr as ReadableStream<Uint8Array>)
      .text()
      .then((text) => {
        flow.output = `${flow.output}${text}`.slice(-MAX_OUTPUT);
      })
      .catch(() => undefined);

    void (async () => {
      try {
        await request(
          "initialize",
          {
            protocolVersion: 1,
            clientCapabilities: {
              fs: { readTextFile: false, writeTextFile: false },
            },
            clientInfo: {
              name: "openbot-hermes",
              title: `${productName()} Hermes`,
              version: "0.0.0",
            },
          },
          startupMs,
        );
        const auth = (await request(
          "authenticate",
          { methodId: "oauth-personal" },
          lifetimeMs,
        )) as {
          _meta?: { antigravity?: { tier?: { name?: string } } };
        };
        const plan = auth?._meta?.antigravity?.tier?.name ?? null;
        // The URL wrapper may have written just before the callback resolved; keep it on the
        // flow so a screen that polls once still gets the page that was opened.
        if (!flow.login.url) {
          const link = signInLink(
            await readFile(loginUrl, "utf8").catch(() => ""),
          );
          if (link) {
            const cb = extractLoopbackCallback(link);
            flow.login.url = link;
            flow.login.callbackPort = cb?.port ?? null;
            flow.callbackPort = cb?.port ?? null;
            flow.callbackPath = cb?.path ?? "/auth/callback";
            flow.callbackState = cb?.state ?? null;
          }
        }
        await rememberLogin(accountId, plan).catch(() => undefined);
        settle("done", null);
      } catch (error) {
        if (
          flow.login.status === "expired" ||
          flow.login.status === "cancelled"
        )
          return;
        const code =
          typeof error === "object" && error && "message" in error
            ? String((error as { message?: unknown }).message ?? "login_failed")
            : "login_failed";
        settle(
          "failed",
          code === "Authentication required"
            ? "authentication_required"
            : "cli_failed",
        );
      }
    })();

    // The URL the CLI hands to `open`; waiting for it is bounded by the flow's lifetime.
    for (let waited = 0; waited < lifetimeMs; waited += 100) {
      if (
        flow.login.status === "done" ||
        flow.login.status === "failed" ||
        flow.login.status === "expired" ||
        flow.login.status === "cancelled"
      )
        break;
      const url = await readFile(loginUrl, "utf8").catch(() => "");
      const link = signInLink(url);
      if (link) {
        const cb = extractLoopbackCallback(link);
        flow.login.url = link;
        flow.login.callbackPort = cb?.port ?? null;
        flow.callbackPort = cb?.port ?? null;
        flow.callbackPath = cb?.path ?? "/auth/callback";
        flow.callbackState = cb?.state ?? null;
        flow.login.status = "authorize";
        for (const wake of flow.waiters.splice(0)) wake();
        return flow.login;
      }
      await Bun.sleep(100);
    }
    if (flow.login.status === "starting") settle("failed", "no_url");
    return flow.login;
  }

  async function code(
    ownerUserId: string,
    loginId: string,
    _pasted: string,
  ): Promise<{ accepted: boolean; error?: string }> {
    // Direct login has no code step. Kept so an old screen gets a clear answer, not a hung one.
    const flow = flows.get(loginId);
    if (!flow || flow.ownerUserId !== ownerUserId)
      return { accepted: false, error: "not_found" };
    return { accepted: false, error: "not_awaiting_code" };
  }

  async function wait(
    ownerUserId: string,
    loginId: string,
  ): Promise<AntigravityPlanLogin | null> {
    const flow = flows.get(loginId);
    if (!flow || flow.ownerUserId !== ownerUserId) return null;
    const settled = (status: AntigravityPlanLogin["status"]) =>
      status === "done" || status === "failed";
    if (settled(flow.login.status)) return flow.login;
    await new Promise<void>((resolve) => {
      flow.waiters.push(resolve);
      setTimeout(resolve, completeMs + 5_000);
    });
    if (settled(flow.login.status))
      setTimeout(() => flows.delete(loginId), 60_000).unref?.();
    return flow.login;
  }

  function cancel(ownerUserId: string, loginId: string): boolean {
    const flow = flows.get(loginId);
    if (!flow || flow.ownerUserId !== ownerUserId) return false;
    finish(flow, "cancelled", null);
    return true;
  }

  async function relayCallback(
    ownerUserId: string,
    loginId: string,
    input: { path?: string; query: string },
  ): Promise<CallbackRelayResult> {
    const flow = flows.get(loginId);
    if (!flow) return { ok: false, status: 404, error: "not_found" };
    // Live proxy over `flow.callbackRelayed` so reserving it inside `relayLoopbackCallback`
    // mutates `flow` synchronously BEFORE any `await`, blocking concurrent calls with 409.
    const entry: CallbackRelayEntry = {
      ownerUserId: flow.ownerUserId,
      status: flow.login.status,
      expiresAt: flow.login.expiresAt,
      callbackPort: flow.callbackPort,
      callbackPath: flow.callbackPath,
      callbackState: flow.callbackState,
      get callbackRelayed() {
        return flow.callbackRelayed;
      },
      set callbackRelayed(value: boolean) {
        flow.callbackRelayed = value;
      },
    };
    return relayLoopbackCallback(entry, ownerUserId, input, {
      now,
      fetch: options.fetch,
    });
  }

  async function logout(
    ownerUserId: string,
    accountId: string,
  ): Promise<boolean> {
    if (!(await accountOf(ownerUserId, accountId)))
      throw new Error("account_not_found");
    for (const flow of flows.values())
      if (flow.login.accountId === accountId) finish(flow, "cancelled", null);
    busy.delete(accountId);
    // The login is a file inside this account's own folders (its HOME has no Keychain), so
    // deleting them signs this account out without touching the operator's Google session.
    await rm(dirs(accountId).app, { recursive: true, force: true });
    await rm(dirs(accountId).gemini, { recursive: true, force: true });
    await rm(dirs(accountId).marker, { force: true });
    await prepare(accountId);
    options.onLoginChanged?.(ownerUserId, accountId);
    return true;
  }

  async function usage(
    ownerUserId: string,
    accountId: string,
  ): Promise<AntigravityPlanUsage> {
    if (!(await accountOf(ownerUserId, accountId)))
      throw new Error("account_not_found");
    const empty: AntigravityPlanUsage = {
      plan: null,
      source: "cli_usage",
      windows: [],
      details: [],
      unavailableReason: "not_read_yet",
      needsReconnect: false,
    };
    if (!(await hasLogin(accountId)))
      return {
        ...empty,
        unavailableReason: "not_signed_in",
        needsReconnect: true,
      };
    if (!(await executable()))
      return { ...empty, unavailableReason: "unavailable" };
    await prepareUsageHome(accountId);
    let child: Bun.Subprocess;
    try {
      child = await spawn(accountId, ["usage", "--json"], {
        home: dirs(accountId).usage,
        cwd: dirs(accountId).usage,
      });
    } catch {
      return { ...empty, unavailableReason: "read_failed" };
    }
    let expired = false;
    const timer = setTimeout(() => {
      expired = true;
      child.kill();
    }, 30_000);
    try {
      const raw = await new Response(
        child.stdout as ReadableStream<Uint8Array>,
      ).text();
      const exit = await child.exited;
      if (expired) return { ...empty, unavailableReason: "read_timeout" };
      if (exit !== 0 || raw.length > 64_000)
        return { ...empty, unavailableReason: "read_failed" };
      return parseUsage(raw);
    } catch {
      return { ...empty, unavailableReason: "read_failed" };
    } finally {
      clearTimeout(timer);
    }
  }

  async function install(): Promise<{
    installed: true;
    version: string;
    executable: string;
  }> {
    if (options.executable)
      return {
        installed: true,
        version: lock.version,
        executable: options.executable,
      };
    const path = await installAntigravity({
      home: options.home,
      ...(options.fetch ? { fetch: options.fetch } : {}),
      lock,
    });
    return { installed: true, version: lock.version, executable: path };
  }

  return {
    dirs,
    login,
    code,
    wait,
    cancel,
    relayCallback,
    list,
    add,
    remove,
    logout,
    usage,
    install,
    status,
    hasLogin,
    loginCode: antigravityLoginCode,
    accountBelongsTo: (
      ownerUserId: string,
      accountOwnerId: string | undefined,
    ) => ownerUserId.length > 0 && ownerUserId === accountOwnerId,
    executablePath: () => antigravityExecutablePath(options.home, lock),
    downloadAllowed: antigravityDownloadAllowed,
  };
}

/**
 * The CLI's usage answer, normalized. The exact envelope is the CLI's to change; only the fields
 * this module understands are kept, and an answer without a recognizable window is "unavailable"
 * rather than a guess. No raw payload is returned, so a field the CLI adds later cannot leak a
 * token through the screen.
 */
export function parseUsage(raw: string): AntigravityPlanUsage {
  const empty: AntigravityPlanUsage = {
    plan: null,
    source: "cli_usage",
    windows: [],
    details: [],
    unavailableReason: "unavailable",
    needsReconnect: false,
  };
  let value: Record<string, unknown>;
  try {
    value = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return empty;
  }
  const text = (key: string) =>
    typeof value[key] === "string" ? (value[key] as string) : null;
  const plan =
    text("plan") ??
    (typeof value.subscription === "object" && value.subscription
      ? textFrom(value.subscription as Record<string, unknown>, "name")
      : null);

  const windows: AntigravityPlanUsage["windows"] = [];
  const addWindow = (
    key: AntigravityPlanUsage["windows"][number]["key"],
    entry: unknown,
    scope: "account" | "model" = "account",
  ) => {
    if (!entry || typeof entry !== "object") return;
    const row = entry as Record<string, unknown>;
    const percent = firstNumber(row, [
      "usedPercent",
      "used_percent",
      "used",
      "utilization",
      "percent",
    ]);
    const reset = firstString(row, [
      "resetAt",
      "reset_at",
      "resetsAt",
      "resets_at",
      "reset",
    ]);
    if (percent === null && reset === null) return;
    windows.push({ key, usedPercent: percent, resetAt: reset, scope });
  };
  for (const key of ["session", "week", "week_model", "month"] as const)
    addWindow(key, value[key]);
  for (const key of ["five_hour", "fiveHour"] as const)
    addWindow("session", value[key]);
  for (const key of ["weekly", "seven_day", "sevenDay"] as const)
    addWindow("week", value[key]);
  const command = value.command;
  const data =
    command && typeof command === "object"
      ? (command as Record<string, unknown>).data
      : undefined;
  const groups =
    data && typeof data === "object"
      ? (data as Record<string, unknown>).groups
      : undefined;
  if (Array.isArray(groups))
    for (const group of groups) {
      if (!group || typeof group !== "object") continue;
      const buckets = (group as Record<string, unknown>).buckets;
      if (!Array.isArray(buckets)) continue;
      for (const bucket of buckets) {
        if (!bucket || typeof bucket !== "object") continue;
        const row = bucket as Record<string, unknown>;
        const window = firstString(row, ["window"]) ?? "other";
        const key =
          window === "weekly"
            ? "week"
            : window === "5h" || window === "five_hour" || window === "session"
              ? "session"
              : window === "monthly" || window === "month"
                ? "month"
                : "other";
        const remaining = firstNumber(row, ["remaining_fraction"]);
        const percent =
          remaining === null
            ? null
            : Math.max(0, Math.min(100, (1 - remaining) * 100));
        const reset = firstString(row, ["reset_time", "resetAt", "reset_at"]);
        if (percent === null && reset === null) continue;
        windows.push({
          key,
          usedPercent: percent,
          resetAt: reset,
          scope: "account",
        });
      }
    }
  if (Array.isArray(value.windows))
    for (const entry of value.windows) {
      if (!entry || typeof entry !== "object") continue;
      const row = entry as Record<string, unknown>;
      const key = firstString(row, ["key", "window"]) ?? "other";
      const known =
        key === "session" ||
        key === "week" ||
        key === "week_model" ||
        key === "month"
          ? key
          : "other";
      addWindow(known, entry, key === "week_model" ? "model" : "account");
    }
  return {
    ...empty,
    plan,
    windows,
    unavailableReason: windows.length > 0 ? null : "unavailable",
  };
}

function firstNumber(
  row: Record<string, unknown>,
  keys: readonly string[],
): number | null {
  for (const key of keys) {
    const value = row[key];
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "string" && value.trim() !== "") {
      const parsed = Number(value);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return null;
}

function firstString(
  row: Record<string, unknown>,
  keys: readonly string[],
): string | null {
  for (const key of keys) {
    const value = row[key];
    if (typeof value === "string" && value.trim() !== "") return value;
  }
  return null;
}

function textFrom(row: Record<string, unknown>, key: string): string | null {
  const value = row[key];
  return typeof value === "string" ? value : null;
}
