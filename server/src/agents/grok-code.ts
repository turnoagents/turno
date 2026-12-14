/**
 * xAI Plan accounts, signed in with the official `grok` CLI.
 *
 * xAI documents the CLI for exactly this: "use it via an interactive TUI, headlessly in scripts, or
 * through the Agent Client Protocol (ACP) in other apps", and the launch post says "full ACP support
 * to build your own bots and agent orchestration apps". So this module runs the **unmodified** CLI
 * and talks to it over ACP; it never speaks xAI's OAuth protocol itself, never reads a browser
 * session, and never calls the CLI's private HTTP endpoints. The credential belongs to the CLI,
 * inside that account's own `GROK_HOME`.
 *
 * The shape follows `claude-code.ts`: one login per credential home, a startup timeout for a page
 * the CLI never prints, a lifetime for the whole flow, one queue per account so a status read cannot
 * touch a credential another process is writing, and a sign-out that waits for the CLI to leave.
 *
 * Accounts are named and each one has its own folders, so two subscriptions never share a login:
 *
 *   <home>/grok/<account-id>/auth   GROK_HOME (the credential lives here, as `auth.json`)
 *   <home>/grok/<account-id>/home   HOME for the CLI (no ~/.grok of the person is read)
 *
 * TWO THINGS IT DELIBERATELY DOES NOT DO:
 *
 * 1. It never exports `XAI_API_KEY` to the child. The CLI resolves `model.api_key` > `model.env_key`
 *    > session token > `XAI_API_KEY`, so a leaked key in the server's environment would silently
 *    turn a paid subscription into pay-per-token billing. OpenMausBot deletes it for the same reason.
 * 2. It never invents a ring. xAI publishes one shared WEEKLY pool and no absolute number; there is
 *    no 5-hour window. When `x.ai/billing` does not answer, the windows come back empty with a
 *    reason — never zero, and never a made-up figure.
 */
import { randomUUID } from "node:crypto";
import {
  chmod,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";

const MAX_OUTPUT = 64_000;
const ACCOUNT_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const LABEL = /^[\p{L}\p{N}_ .-]{1,80}$/u;
/** The device page xAI prints. Anything else is not a link we show. */
const SIGN_IN_HOSTS = ["x.ai", "accounts.x.ai"];

export type GrokAccount = {
  id: string;
  label: string;
  createdAt: string;
  /** From `x.ai/auth/info`; never the credential. */
  email: string | null;
  plan: string | null;
  connected: boolean;
};

export type GrokStatus = {
  accounts: GrokAccount[];
  /** False when the official CLI cannot be run at all. */
  installed: boolean;
  executable: string;
};

/** One account's plan windows, as the CLI's own `x.ai/billing` reports them. */
export type GrokUsage = {
  plan: string | null;
  source: string;
  windows: Array<{
    key: "session" | "week" | "week_model" | "month" | "other";
    usedPercent: number | null;
    resetAt: string | null;
    scope: "account" | "model";
  }>;
  details: string[];
  unavailableReason: string | null;
};

export type GrokLogin = {
  id: string;
  accountId: string;
  /** The page the person approves on; null until the CLI prints it. */
  url: string | null;
  /** The short code the CLI prints, when it prints one instead of a complete link. */
  userCode: string | null;
  status:
    | "starting"
    | "authorize"
    | "done"
    | "failed"
    | "cancelled"
    | "expired";
  expiresAt: string;
  error: string | null;
  /**
   * The sign-in was the same xAI account (same e-mail) as one the person already has: that one stays
   * and this new entry was taken back out, so nothing is listed twice (CEO, 14/11).
   */
  duplicateOf?: string | null;
};

type StoredAccount = {
  id: string;
  label: string;
  createdAt: string;
  /** Whose account this is; a read, login or spend is only ever for its owner. */
  ownerUserId?: string;
};

type OwnedAccount = StoredAccount & { ownerUserId: string };
type Stored = { version: 1; accounts: StoredAccount[] };

type Flow = {
  login: GrokLogin;
  ownerUserId: string;
  child: Bun.Subprocess | null;
  output: string;
  kill: () => void;
  expiryTimer: ReturnType<typeof setTimeout>;
  waiters: Array<() => void>;
};

/** Strip the terminal escapes and box drawing the CLI may print around its page. */
function plain(text: string): string {
  const ansi = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[a-zA-Z]`, "g");
  return text.replace(ansi, "").replace(/[│╭╮╰╯─]+/g, " ");
}

/** The first link on xAI's own sign-in host, if the CLI printed one. */
export function signInLink(output: string): string | null {
  for (const raw of plain(output).split(/\r?\n/)) {
    const match = /(https:\/\/[^\s<>"']+)/.exec(raw.trim());
    if (!match) continue;
    const value = match[1].replace(/[),.;]+$/, "");
    try {
      const url = new URL(value);
      const host = url.hostname.toLowerCase();
      const trusted = SIGN_IN_HOSTS.some(
        (allowed) => host === allowed || host.endsWith(`.${allowed}`),
      );
      if (
        url.protocol === "https:" &&
        trusted &&
        !url.username &&
        !url.password
      )
        return url.href;
    } catch {
      // Not a URL; keep looking.
    }
  }
  return null;
}

/**
 * The short code a device-code sign-in prints, e.g. `ABCD-1234`.
 *
 * Deliberately narrow: xAI's page takes a short alphanumeric code, and matching anything longer
 * would pick up the sentence around it. The separator is part of the code — matching only the part
 * before the hyphen cut `FAKE-GROK-1234` down to `FAKE-GROK`.
 */
export function deviceCode(output: string): string | null {
  const match = /\b([A-Z0-9]{4,8}(?:-[A-Z0-9]{4,8})+)\b/.exec(plain(output));
  return match ? (match[1] as string) : null;
}

/** What `x.ai/auth/info` answered, as far as this module keeps it. */
export function identityOf(answer: unknown): { email: string | null } {
  if (!answer || typeof answer !== "object") return { email: null };
  const value = answer as Record<string, unknown>;
  const email =
    typeof value.email === "string" && value.email.trim()
      ? value.email.trim()
      : null;
  return { email };
}

/**
 * The weekly ring, from the CLI's own billing answer.
 *
 * xAI has ONE shared weekly pool and publishes no absolute number; the CLI reports the used
 * percentage and the period. So this maps to a single `week` window, and anything missing stays
 * null rather than becoming zero — a person must never read "0%" from a read that did not happen.
 */
export function weeklyUsageOf(answer: unknown): GrokUsage {
  const empty: GrokUsage = {
    plan: null,
    source: "xai_billing_acp",
    windows: [],
    details: [],
    unavailableReason: "unavailable",
  };
  if (!answer || typeof answer !== "object") return empty;
  const value = answer as Record<string, unknown>;
  const config =
    value.config && typeof value.config === "object"
      ? (value.config as Record<string, unknown>)
      : null;
  const plan =
    typeof value.subscriptionTier === "string" && value.subscriptionTier
      ? value.subscriptionTier
      : null;
  if (!config)
    return { ...empty, plan, unavailableReason: "no_billing_config" };
  const period =
    config.currentPeriod && typeof config.currentPeriod === "object"
      ? (config.currentPeriod as Record<string, unknown>)
      : null;
  const percent =
    typeof config.creditUsagePercent === "number" &&
    Number.isFinite(config.creditUsagePercent)
      ? Math.min(Math.max(config.creditUsagePercent, 0), 100)
      : null;
  const resetAt =
    period &&
    typeof period.end === "string" &&
    !Number.isNaN(Date.parse(period.end))
      ? new Date(period.end).toISOString()
      : null;
  const details: string[] = [];
  if (typeof config.onDemandUsed === "object" && config.onDemandUsed)
    details.push("on_demand");
  const windows: GrokUsage["windows"] =
    percent === null
      ? []
      : [{ key: "week", usedPercent: percent, resetAt, scope: "account" }];
  return {
    plan,
    source: "xai_billing_acp",
    windows,
    details,
    // A config with no percentage is a real answer, not a failure: the ring is empty and says why.
    unavailableReason: percent === null ? "no_usage_percent" : null,
  };
}

export function createGrokAccounts(options: {
  /** The Hermes profiles home: accounts live beside the profiles, at `grok/`. */
  home: string;
  /** The official binary the deployment runs; empty when none is configured. */
  executable: string;
  /** Extra segments for the CLI's PATH, such as Homebrew's bin. */
  path?: string;
  now?: () => number;
  startupMs?: number;
  lifetimeMs?: number;
  /** How long one ACP question may take. */
  acpMs?: number;
  /** How long a `list()` snapshot stays fresh before background revalidation (#757 / #436). */
  listCacheTtlMs?: number;
}) {
  const root = join(options.home, "grok");
  const now = options.now ?? Date.now;
  const startupMs = options.startupMs ?? 30_000;
  const lifetimeMs = options.lifetimeMs ?? 15 * 60_000;
  const acpMs = options.acpMs ?? 20_000;
  const listCacheTtlMs = options.listCacheTtlMs ?? 60_000;
  type ListCacheEntry = { value: GrokStatus; at: number };
  const listCache = new Map<string, ListCacheEntry>();
  const listInFlight = new Map<string, Promise<GrokStatus>>();
  const listGen = new Map<string, number>();

  function invalidateList(ownerUserId?: string): void {
    if (ownerUserId === undefined) {
      listCache.clear();
      listInFlight.clear();
      for (const [key, gen] of listGen) listGen.set(key, gen + 1);
      return;
    }
    listCache.delete(ownerUserId);
    listInFlight.delete(ownerUserId);
    listGen.set(ownerUserId, (listGen.get(ownerUserId) ?? 0) + 1);
  }
  const busy = new Set<string>();
  const flows = new Map<string, Flow>();
  const children = new Set<Bun.Subprocess>();
  /** One CLI per credential home at a time; see `lease`. */
  const queues = new Map<string, Promise<void>>();

  async function lease(id: string): Promise<() => void> {
    const previous = queues.get(id) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => gate);
    queues.set(id, tail);
    await previous;
    return () => {
      release();
      if (queues.get(id) === tail) queues.delete(id);
    };
  }
  async function serialized<T>(id: string, run: () => Promise<T>): Promise<T> {
    const release = await lease(id);
    try {
      return await run();
    } finally {
      release();
    }
  }

  const dirs = (id: string) => ({
    auth: join(root, id, "auth"),
    home: join(root, id, "home"),
  });

  async function readStored(): Promise<Stored> {
    try {
      const value = JSON.parse(
        await readFile(join(root, "accounts.json"), "utf8"),
      ) as Stored;
      const accounts = Array.isArray(value?.accounts)
        ? value.accounts.filter(
            (item) =>
              item &&
              typeof item.id === "string" &&
              ACCOUNT_ID.test(item.id) &&
              typeof item.label === "string" &&
              typeof item.createdAt === "string",
          )
        : [];
      return { version: 1, accounts };
    } catch {
      return { version: 1, accounts: [] };
    }
  }

  /** The person's own accounts. One written before ownership existed has no owner: dropped. */
  async function owned(ownerUserId: string): Promise<OwnedAccount[]> {
    if (!ownerUserId.trim()) return [];
    return (await readStored()).accounts.filter(
      (item): item is OwnedAccount =>
        typeof item.ownerUserId === "string" &&
        item.ownerUserId.trim() === ownerUserId,
    );
  }

  async function accountOf(
    ownerUserId: string,
    accountId: string,
  ): Promise<OwnedAccount | undefined> {
    return (await owned(ownerUserId)).find((item) => item.id === accountId);
  }

  async function writeStored(stored: Stored): Promise<void> {
    await mkdir(root, { recursive: true, mode: 0o700 });
    await chmod(root, 0o700);
    const path = join(root, "accounts.json");
    const temporary = `${path}.${randomUUID()}.tmp`;
    await writeFile(temporary, `${JSON.stringify(stored, null, 2)}\n`, {
      mode: 0o600,
    });
    await chmod(temporary, 0o600);
    await rename(temporary, path);
  }

  /**
   * The child's environment.
   *
   * NO `XAI_API_KEY`, ever: the CLI prefers a session token over the key, but a key present in the
   * environment is the difference between a subscription and a metered bill the moment the session
   * lapses. HOME is the account's own so no `~/.grok` of the person is read.
   */
  function env(id: string): Record<string, string> {
    const { auth, home } = dirs(id);
    return {
      PATH: options.path ?? process.env.PATH ?? "/usr/bin:/bin",
      ...(process.env.USER ? { USER: process.env.USER } : {}),
      ...(process.env.LANG ? { LANG: process.env.LANG } : {}),
      HOME: home,
      GROK_HOME: auth,
      NO_COLOR: "1",
      // The CLI checks for its own updates in the background; a server must not.
      GROK_NO_AUTO_UPDATE: "1",
    };
  }

  function spawnCli(id: string, args: string[]) {
    if (!options.executable) throw new Error("grok_not_installed");
    const child = Bun.spawn([options.executable, ...args], {
      env: env(id),
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });
    children.add(child);
    void child.exited.finally(() => children.delete(child));
    return child;
  }

  /**
   * One ACP question to the CLI: `grok agent stdio`, one extension method, then exit.
   *
   * A fresh process per question is deliberate. The account's credential is read at start-up, so a
   * long-lived child would keep answering with a login that has since been replaced, and it would
   * hold the credential home open against `login` and `logout`.
   */
  async function ask(
    id: string,
    method: string,
    params: Record<string, unknown> = {},
  ): Promise<{ ok: true; result: unknown } | { ok: false; error: string }> {
    let child: Bun.Subprocess;
    try {
      child = spawnCli(id, ["agent", "stdio"]);
    } catch {
      return { ok: false, error: "grok_not_installed" };
    }
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        // Already gone.
      }
    }, acpMs);
    try {
      const stdin = child.stdin;
      if (!stdin || typeof stdin === "number")
        return { ok: false, error: "no_stdin" };
      const send = (message: unknown) =>
        stdin.write(`${JSON.stringify(message)}\n`);
      send({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: 1, clientCapabilities: {} },
      });
      send({ jsonrpc: "2.0", id: 2, method, params });
      // Keep the pipe open: closing it makes the CLI exit before it answers.
      const reader = (child.stdout as ReadableStream<Uint8Array>).getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let answer:
        | { ok: true; result: unknown }
        | { ok: false; error: string }
        | null = null;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        for (;;) {
          const at = buffer.indexOf("\n");
          if (at === -1) break;
          const line = buffer.slice(0, at).trim();
          buffer = buffer.slice(at + 1);
          if (!line) continue;
          let message: {
            id?: unknown;
            result?: unknown;
            error?: { message?: unknown; data?: unknown };
          };
          try {
            message = JSON.parse(line);
          } catch {
            continue;
          }
          if (message.id !== 2) continue;
          if (message.error)
            answer = {
              ok: false,
              error:
                typeof message.error.data === "string"
                  ? message.error.data.slice(0, 120)
                  : typeof message.error.message === "string"
                    ? message.error.message.slice(0, 120)
                    : "error",
            };
          else answer = { ok: true, result: message.result };
          break;
        }
        if (answer) break;
      }
      return answer ?? { ok: false, error: "no_answer" };
    } catch {
      return { ok: false, error: "unreadable" };
    } finally {
      clearTimeout(timer);
      try {
        child.kill();
      } catch {
        // Already gone.
      }
      await child.exited.catch(() => undefined);
    }
  }

  /** The credential file the CLI writes, as the real one does: `<GROK_HOME>/auth.json`. */
  async function hasLogin(accountId: string): Promise<boolean> {
    try {
      const value = JSON.parse(
        await readFile(join(dirs(accountId).auth, "auth.json"), "utf8"),
      ) as Record<string, unknown>;
      const token =
        typeof value.access_token === "string"
          ? value.access_token
          : typeof value.key === "string"
            ? value.key
            : "";
      return token.length > 0;
    } catch {
      // Some CLI versions keep the credential in a per-account file instead of `auth.json`.
      try {
        const entries = await readdir(dirs(accountId).auth);
        return entries.some((name) => /auth|credential/i.test(name));
      } catch {
        return false;
      }
    }
  }

  async function identity(
    accountId: string,
  ): Promise<{ email: string | null }> {
    const answer = await serialized(accountId, () =>
      ask(accountId, "x.ai/auth/info"),
    );
    if (!answer.ok) return { email: null };
    return identityOf(answer.result);
  }

  async function publicAccount(stored: StoredAccount): Promise<GrokAccount> {
    const connected = await hasLogin(stored.id);
    const who = connected ? await identity(stored.id) : { email: null };
    /*
     * `x.ai/billing` stays out of `list()` (#757 / #436): spawning a second ACP CLI per account
     * blocked Settings -> AI for up to 20 s per account. Plan and quota windows are read via
     * `usage()` through the background `usage-cache`.
     */
    return {
      id: stored.id,
      label: stored.label,
      createdAt: stored.createdAt,
      email: who.email,
      plan: null,
      connected,
    };
  }

  async function readList(ownerUserId: string): Promise<GrokStatus> {
    return {
      accounts: await Promise.all(
        (await owned(ownerUserId)).map(publicAccount),
      ),
      installed: Boolean(options.executable),
      executable: options.executable,
    };
  }

  function refreshList(ownerUserId: string): Promise<GrokStatus> {
    const existing = listInFlight.get(ownerUserId);
    if (existing) return existing;
    const gen = listGen.get(ownerUserId) ?? 0;
    const started = readList(ownerUserId)
      .then((value) => {
        if ((listGen.get(ownerUserId) ?? 0) === gen) {
          listCache.set(ownerUserId, { value, at: now() });
        }
        return value;
      })
      .finally(() => {
        if (listInFlight.get(ownerUserId) === started) {
          listInFlight.delete(ownerUserId);
        }
      });
    listInFlight.set(ownerUserId, started);
    return started;
  }

  async function list(ownerUserId: string): Promise<GrokStatus> {
    if (listCacheTtlMs <= 0) return readList(ownerUserId);
    const cached = listCache.get(ownerUserId);
    if (cached) {
      if (now() - cached.at >= listCacheTtlMs) {
        void refreshList(ownerUserId).catch(() => undefined);
      }
      return cached.value;
    }
    return refreshList(ownerUserId);
  }

  async function hasAccount(
    ownerUserId: string,
    accountId: string,
  ): Promise<boolean> {
    return Boolean(await accountOf(ownerUserId, accountId));
  }

  async function add(ownerUserId: string, label: string): Promise<GrokAccount> {
    const trimmed = label.trim();
    if (!LABEL.test(trimmed)) throw new Error("invalid_label");
    if (!ownerUserId.trim()) throw new Error("invalid_request");
    const stored = await readStored();
    const account: OwnedAccount = {
      id: randomUUID(),
      label: trimmed,
      createdAt: new Date(now()).toISOString(),
      ownerUserId,
    };
    const { auth, home } = dirs(account.id);
    await mkdir(auth, { recursive: true, mode: 0o700 });
    await mkdir(home, { recursive: true, mode: 0o700 });
    await chmod(auth, 0o700);
    await chmod(home, 0o700);
    const kept = stored.accounts.filter(
      (item) => typeof item.ownerUserId === "string" && item.ownerUserId,
    );
    await writeStored({ ...stored, accounts: [...kept, account] });
    invalidateList(ownerUserId);
    return publicAccount(account);
  }

  /**
   * Off the list, and its folders go with it.
   *
   * The Claude list keeps its folders, because that credential is a file the person's own CLI may
   * still use. Here the folder IS this server's own `GROK_HOME` — nothing else reads it — and an
   * xAI session that is no longer listed must not keep a live token on disk.
   */
  async function remove(
    ownerUserId: string,
    accountId: string,
  ): Promise<boolean> {
    const stored = await readStored();
    const mine = stored.accounts.some(
      (item) =>
        item.id === accountId &&
        typeof item.ownerUserId === "string" &&
        item.ownerUserId === ownerUserId,
    );
    if (!mine) return false;
    for (const flow of flows.values())
      if (flow.login.accountId === accountId) flow.kill();
    await writeStored({
      ...stored,
      accounts: stored.accounts.filter((item) => item.id !== accountId),
    });
    await rm(join(root, accountId), { recursive: true, force: true }).catch(
      () => undefined,
    );
    invalidateList(ownerUserId);
    return true;
  }

  /** Another account of this person signed in as the same e-mail, if any. */
  async function twinOf(
    ownerUserId: string,
    accountId: string,
    email: string | null | undefined,
  ): Promise<string | null> {
    const wanted = email?.trim().toLowerCase();
    if (!wanted) return null;
    for (const other of await owned(ownerUserId)) {
      if (other.id === accountId) continue;
      if (!(await hasLogin(other.id))) continue;
      const who = await identity(other.id);
      if (who.email?.trim().toLowerCase() === wanted) return other.id;
    }
    return null;
  }

  function finish(
    flow: Flow,
    status: GrokLogin["status"],
    error: string | null,
  ) {
    if (
      flow.login.status === "done" ||
      flow.login.status === "failed" ||
      flow.login.status === "cancelled"
    )
      return;
    flow.login.status = status;
    flow.login.error = error;
    invalidateList(flow.ownerUserId);
    clearTimeout(flow.expiryTimer);
    flow.kill();
    for (const wake of flow.waiters.splice(0)) wake();
  }

  function output(flow: Flow, chunk: string) {
    if (
      flow.login.status === "done" ||
      flow.login.status === "failed" ||
      flow.login.status === "cancelled"
    )
      return;
    flow.output = `${flow.output}${chunk}`.slice(-MAX_OUTPUT);
    if (!flow.login.url) {
      const link = signInLink(flow.output);
      if (link) {
        flow.login.url = link;
        flow.login.userCode = deviceCode(flow.output);
        flow.login.status = "authorize";
        for (const wake of flow.waiters.splice(0)) wake();
      }
    }
  }

  /**
   * Start the CLI's own device-code sign-in for one named account.
   *
   * The person opens the page, types the code and approves there; the CLI polls and writes the
   * credential itself. Nothing about the credential passes through here, and there is no code for
   * them to paste back — which is what this path improves on the Claude flow.
   */
  async function login(
    ownerUserId: string,
    accountId: string,
  ): Promise<GrokLogin> {
    if (!options.executable) throw new Error("grok_not_installed");
    if (!(await accountOf(ownerUserId, accountId)))
      throw new Error("account_not_found");
    for (const existing of flows.values())
      if (
        existing.login.accountId === accountId &&
        (existing.login.status === "starting" ||
          existing.login.status === "authorize")
      )
        return existing.login;
    const key = dirs(accountId).auth;
    if (busy.has(key)) throw new Error("login_in_progress");
    const releaseQueue = await lease(accountId);
    busy.add(key);

    const { auth, home } = dirs(accountId);
    await mkdir(auth, { recursive: true, mode: 0o700 });
    await mkdir(home, { recursive: true, mode: 0o700 });

    const id = randomUUID();
    const flow: Flow = {
      ownerUserId,
      login: {
        id,
        accountId,
        url: null,
        userCode: null,
        status: "starting",
        expiresAt: new Date(now() + lifetimeMs).toISOString(),
        error: null,
      },
      child: null,
      output: "",
      kill: () => {},
      expiryTimer: setTimeout(() => {
        finish(flow, "expired", "expired");
      }, lifetimeMs),
      waiters: [],
    };
    flows.set(id, flow);
    // A sign-in already on disk is a success, not a second login.
    if (await hasLogin(accountId)) {
      finish(flow, "authorize", null);
      flow.login.url = "already-connected";
      busy.delete(key);
      releaseQueue();
      return flow.login;
    }

    let child: Bun.Subprocess;
    try {
      child = spawnCli(accountId, ["login", "--device-auth"]);
    } catch (error) {
      busy.delete(key);
      releaseQueue();
      flows.delete(id);
      throw error;
    }
    flow.child = child;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      releaseQueue();
    };
    const startup = setTimeout(() => {
      if (!flow.login.url) finish(flow, "failed", "no_link");
    }, startupMs);
    flow.kill = () => {
      clearTimeout(startup);
      try {
        child.kill();
      } catch {
        // Already gone.
      }
      busy.delete(key);
    };
    void new Response(child.stderr as ReadableStream<Uint8Array>)
      .text()
      .then((text) => output(flow, text))
      .catch(() => undefined);
    void child.exited.then(async (code) => {
      clearTimeout(startup);
      busy.delete(key);
      release();
      if (
        flow.login.status === "done" ||
        flow.login.status === "failed" ||
        flow.login.status === "cancelled"
      )
        return;
      if (code !== 0) {
        finish(flow, "failed", "cli_failed");
        return;
      }
      if (!(await hasLogin(accountId))) {
        finish(flow, "failed", "not_logged_in");
        return;
      }
      const who = await identity(accountId);
      const twin = await twinOf(flow.ownerUserId, accountId, who.email);
      /*
       * THE DUPLICATE LEAVES BEFORE THE FLOW SAYS DONE.
       *
       * `finish` wakes whoever is waiting — the screen's poll, or `wait` in a test — and after that
       * the list is read. Removing the twin afterwards left a window in which the sign-in read
       * "done" while both entries were still listed, which is the one thing this rule exists to
       * prevent. So the list is made right first, and only then is the flow settled.
       */
      if (twin) await remove(flow.ownerUserId, accountId).catch(() => false);
      if (twin) flow.login.duplicateOf = twin;
      finish(flow, "done", null);
    });

    void (async () => {
      const decoder = new TextDecoder();
      const reader = (child.stdout as ReadableStream<Uint8Array>).getReader();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        output(flow, decoder.decode(value, { stream: true }));
      }
    })().catch(() => undefined);

    await new Promise<void>((resolve) => {
      flow.waiters.push(resolve);
      setTimeout(resolve, startupMs + 100);
    });
    return flow.login;
  }

  async function wait(
    ownerUserId: string,
    loginId: string,
  ): Promise<GrokLogin | null> {
    const flow = flows.get(loginId);
    if (!flow || flow.ownerUserId !== ownerUserId) return null;
    const settled = (status: GrokLogin["status"]) =>
      status === "done" || status === "failed";
    if (!settled(flow.login.status)) {
      await new Promise<void>((resolve) => {
        flow.waiters.push(resolve);
        setTimeout(resolve, 30_000);
      });
    }
    if (settled(flow.login.status))
      setTimeout(() => flows.delete(loginId), 60_000).unref?.();
    return flow.login;
  }

  function get(ownerUserId: string, loginId: string): GrokLogin | null {
    const flow = flows.get(loginId);
    return flow && flow.ownerUserId === ownerUserId ? flow.login : null;
  }

  function cancel(ownerUserId: string, loginId: string): boolean {
    const flow = flows.get(loginId);
    if (!flow || flow.ownerUserId !== ownerUserId) return false;
    finish(flow, "cancelled", null);
    return true;
  }

  /** Sign out through the CLI itself, so the account really leaves this machine. */
  async function logout(
    ownerUserId: string,
    accountId: string,
  ): Promise<boolean> {
    if (!(await accountOf(ownerUserId, accountId)))
      throw new Error("account_not_found");
    if (busy.has(dirs(accountId).auth)) throw new Error("login_in_progress");
    let child: Bun.Subprocess;
    try {
      child = spawnCli(accountId, ["logout"]);
    } catch {
      return false;
    }
    const timer = setTimeout(() => child.kill(), 20_000);
    try {
      const stdin = child.stdin;
      if (stdin && typeof stdin !== "number") stdin.end();
      await child.exited;
    } finally {
      clearTimeout(timer);
    }
    invalidateList(ownerUserId);
    return !(await hasLogin(accountId));
  }

  /**
   * One account's weekly ring, read through the CLI's own `x.ai/billing` over ACP.
   *
   * A failed read is a REASON, never zero: `unavailableReason` says what happened and `windows` is
   * empty, so the screen shows "usage not available" instead of a ring that claims nothing is used.
   */
  async function usage(
    ownerUserId: string,
    accountId: string,
  ): Promise<GrokUsage> {
    if (!(await accountOf(ownerUserId, accountId)))
      throw new Error("account_not_found");
    const empty: GrokUsage = {
      plan: null,
      source: "xai_billing_acp",
      windows: [],
      details: [],
      unavailableReason: "not_read_yet",
    };
    if (!(await hasLogin(accountId)))
      return { ...empty, unavailableReason: "not_connected" };
    const answer = await serialized(accountId, () =>
      ask(accountId, "x.ai/billing"),
    );
    if (!answer.ok) return { ...empty, unavailableReason: answer.error };
    return weeklyUsageOf(answer.result);
  }

  /** Kill every CLI this module started: a shutting-down server leaves no orphan holding a home. */
  function stop(): void {
    invalidateList();
    for (const flow of flows.values()) finish(flow, "cancelled", null);
    for (const child of children) {
      try {
        child.kill();
      } catch {
        // Already gone.
      }
    }
  }

  return {
    list,
    hasAccount,
    invalidateList,
    add,
    remove,
    login,
    get,
    wait,
    cancel,
    logout,
    usage,
    hasLogin,
    stop,
    dirs,
  };
}
