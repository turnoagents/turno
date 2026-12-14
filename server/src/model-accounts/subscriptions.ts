import { randomUUID } from "node:crypto";

/**
 * Providers whose subscription login the platform relays through Hermes.
 *
 * Claude is deliberately absent: its plan is signed in with the official Claude Code CLI, one named
 * account with its own folders (see `agents/claude-code.ts`), never through a Hermes pool
 * credential. The vendor keeps `subscriptionProvider: "anthropic"` so the screen offers its Plan,
 * and that Plan path opens the Claude Code screen. See DECISOES.md, 14/11.
 */
export const SUBSCRIPTION_PROVIDERS = [
  "openai-codex",
  "xai-oauth",
  "minimax-oauth",
  "nous",
  "qwen-oauth",
] as const;

/**
 * The subscription providers the screen shows, which includes the plans signed in with the
 * provider's own CLI: Claude Code and Gemini through Antigravity.
 */
export function offersPlan(provider: string): boolean {
  return (
    provider === "anthropic" ||
    provider === "antigravity-plan" ||
    supportsSubscriptionLogin(provider)
  );
}

export function supportsSubscriptionLogin(provider: string): boolean {
  return (SUBSCRIPTION_PROVIDERS as readonly string[]).includes(provider);
}

export type LoginMode = "default" | "callback";

/** What the helper writes on stdout, one JSON object per line. Anything else is ignored. */
export type LoginEvent =
  | { event: "code"; url: string; code: string; expiresIn: number }
  /**
   * A browser flow: either waits for a pasted code (`submitCode`) or a relayed loopback callback
   * (`submitCallback`, when `callbackPort` is set).
   */
  | { event: "authorize"; url: string; callbackPort?: number }
  | {
      event: "done";
      createdId: string;
      label: string;
      identifier: string | null;
    }
  | { event: "failed"; error: string };

export type LoginHandle = {
  lines: AsyncIterable<string>;
  kill: () => void;
  /** Write the pasted code or relayed callback payload to the helper. */
  submit?: (code: string) => boolean;
};
export type LoginSpawn<S> = (
  scope: S,
  provider: string,
  label: string,
  options?: { mode?: LoginMode },
) => Promise<LoginHandle>;

export type LoginStatus =
  | "starting"
  /** A browser flow: the person is on the provider's page and will paste a code here. */
  | "authorize"
  | "pending"
  | "done"
  | "failed"
  | "cancelled"
  | "expired";

export type LoginSession<S> = {
  id: string;
  owner: string;
  scope: S;
  provider: string;
  label: string;
  status: LoginStatus;
  url: string | null;
  code: string | null;
  /** Loopback port for browser-callback flows (e.g. 1455 for ChatGPT on Mac Desktop, #809). */
  callbackPort?: number | null;
  /** Single-use guard so only the first valid callback is forwarded to the helper. */
  callbackRelayed?: boolean;
  expiresAt: number;
  error: string | null;
  createdId: string | null;
  /** The sign-in e-mail the helper read from the token's claims; never the token itself. */
  identifier: string | null;
  accountId: string | null;
  /** The login refreshed an account the person already had instead of adding one. */
  reconnected?: boolean;
  kill: () => void;
  /** The helper's stdin, for a flow that asks the pasted code or relayed callback back. */
  submit?: (code: string) => boolean;
};

export class LoginError extends Error {
  constructor(readonly code: "login_in_progress" | "login_failed") {
    super(code);
  }
}

const ERROR_CODE = /^[a-z_]{1,60}$/;
const MAX_EXPIRES_IN_SECONDS = 3600;
const ACTIVE: ReadonlySet<LoginStatus> = new Set([
  "starting",
  "authorize",
  "pending",
]);

/**
 * In-memory login sessions, one active per owner. A session never outlives its window, and a restart
 * drops pending logins (the person starts again). Only the URL and the code are kept; the helper's
 * stdout is parsed strictly and nothing else from it is stored.
 */
export function createLoginRegistry<S>(options: {
  spawn: LoginSpawn<S>;
  ownerOf: (scope: S) => string;
  onDone: (session: LoginSession<S>) => Promise<void>;
  now?: () => number;
  ttlMs?: number;
  firstEventMs?: number;
}) {
  const sessions = new Map<string, LoginSession<S>>();
  const settled = new Map<string, () => void>();
  const now = options.now ?? Date.now;
  const ttlMs = options.ttlMs ?? 15 * 60_000;
  const firstEventMs = options.firstEventMs ?? 30_000;

  function finish(
    session: LoginSession<S>,
    status: LoginStatus,
    error: string | null,
  ) {
    session.status = status;
    session.error = error;
    settled.get(session.id)?.();
  }

  function fail(session: LoginSession<S>, error: string) {
    if (ACTIVE.has(session.status)) finish(session, "failed", error);
  }

  async function apply(session: LoginSession<S>, line: string) {
    let event: unknown;
    try {
      event = JSON.parse(line);
    } catch {
      return;
    }
    if (!event || typeof event !== "object") return;
    const data = event as Record<string, unknown>;
    if (!ACTIVE.has(session.status)) return;
    if (data.event === "code") {
      if (session.status !== "starting") return; // a repeated code changes nothing
      if (
        typeof data.url !== "string" ||
        typeof data.code !== "string" ||
        typeof data.expiresIn !== "number" ||
        !Number.isFinite(data.expiresIn) ||
        data.expiresIn <= 0
      ) {
        return fail(session, "login_failed");
      }
      session.url = data.url;
      session.code = data.code;
      const seconds = Math.min(data.expiresIn, MAX_EXPIRES_IN_SECONDS);
      session.expiresAt = Math.min(session.expiresAt, now() + seconds * 1000);
      finish(session, "pending", null);
      return;
    }
    if (data.event === "authorize") {
      // A browser flow. The status is what the screen polls; `code` stays null because there is no
      // code to show. When `callbackPort` is set, the Mac Desktop relay forwards the callback.
      if (session.status !== "starting") return;
      if (typeof data.url !== "string" || !data.url.startsWith("https://"))
        return fail(session, "login_failed");
      session.url = data.url;
      if (
        typeof data.callbackPort === "number" &&
        Number.isInteger(data.callbackPort) &&
        data.callbackPort >= 1024 &&
        data.callbackPort <= 65535
      ) {
        session.callbackPort = data.callbackPort;
      }
      finish(session, "authorize", null);
      return;
    }
    if (data.event === "done") {
      if (typeof data.createdId !== "string" || !data.createdId) {
        return fail(session, "login_failed");
      }
      session.createdId = data.createdId;
      session.identifier =
        typeof data.identifier === "string" &&
        data.identifier.length > 0 &&
        data.identifier.length <= 320
          ? data.identifier
          : null;
      try {
        await options.onDone(session);
      } catch {
        return fail(session, "account_save_failed");
      }
      if (ACTIVE.has(session.status)) finish(session, "done", null);
      return;
    }
    if (data.event === "failed") {
      const error =
        typeof data.error === "string" && ERROR_CODE.test(data.error)
          ? data.error
          : "login_failed";
      fail(session, error);
    }
  }

  async function pump(session: LoginSession<S>, lines: AsyncIterable<string>) {
    try {
      for await (const line of lines) await apply(session, line);
    } catch {
      // A broken or oversized stream ends the login below.
    }
    fail(session, "login_failed");
  }

  function prune() {
    for (const [id, session] of sessions) {
      if (!ACTIVE.has(session.status) && now() - session.expiresAt > ttlMs) {
        sessions.delete(id);
        settled.delete(id);
      }
    }
  }

  async function start(
    scope: S,
    provider: string,
    label: string,
    startOptions?: { mode?: LoginMode },
  ): Promise<LoginSession<S>> {
    prune();
    const owner = options.ownerOf(scope);
    for (const session of sessions.values()) {
      if (session.owner === owner && ACTIVE.has(session.status)) {
        throw new LoginError("login_in_progress");
      }
    }
    let handle: LoginHandle;
    try {
      handle = await options.spawn(scope, provider, label, startOptions);
    } catch {
      throw new LoginError("login_failed");
    }
    const session: LoginSession<S> = {
      id: randomUUID(),
      owner,
      scope,
      provider,
      label,
      status: "starting",
      url: null,
      code: null,
      callbackPort: null,
      callbackRelayed: false,
      expiresAt: now() + ttlMs,
      error: null,
      createdId: null,
      identifier: null,
      accountId: null,
      kill: handle.kill,
      ...(handle.submit ? { submit: handle.submit } : {}),
    };
    sessions.set(session.id, session);
    let wake = () => {};
    const reached = new Promise<void>((resolve) => {
      wake = resolve;
    });
    settled.set(session.id, wake);
    void pump(session, handle.lines);

    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, firstEventMs);
    });
    await Promise.race([reached, timeout]);
    clearTimeout(timer);
    if (session.status === "starting") {
      session.kill();
      finish(session, "failed", "login_failed");
    }
    if (session.status === "failed") {
      sessions.delete(session.id);
      settled.delete(session.id);
      throw new LoginError("login_failed");
    }
    return session;
  }

  /** The session if it belongs to this scope; an expired pending login is ended here. */
  function get(scope: S, id: string): LoginSession<S> | null {
    const session = sessions.get(id);
    if (!session || session.owner !== options.ownerOf(scope)) return null;
    if (ACTIVE.has(session.status) && now() >= session.expiresAt) {
      session.kill();
      finish(session, "expired", null);
    }
    return session;
  }

  /**
   * The code the person pasted, written to the helper that is waiting for it. Only a session in
   * `authorize` accepts one, and only for its owner; the helper holds the PKCE verifier and the
   * state, so a wrong code or a replayed one is refused there, never here.
   */
  function submitCode(scope: S, id: string, code: string): boolean {
    const session = get(scope, id);
    if (session?.status !== "authorize" || !session.submit) return false;
    if (!session.submit(code)) {
      fail(session, "login_failed");
      return false;
    }
    finish(session, "starting", null);
    return true;
  }

  /**
   * Forward a single-use loopback callback from the Mac Desktop relay to the helper's stdin (#809).
   * The helper holds the PKCE verifier and `state` and performs the token exchange itself.
   */
  function submitCallback(
    scope: S,
    id: string,
    input: { path?: string; query: string },
  ):
    | { ok: true }
    | { ok: false; status: 400 | 404 | 409 | 410; error: string } {
    const session = get(scope, id);
    if (!session) return { ok: false, status: 404, error: "not_found" };
    if (session.status === "expired")
      return { ok: false, status: 410, error: "expired" };
    if (session.callbackRelayed)
      return { ok: false, status: 409, error: "already_relayed" };
    if (
      session.status !== "authorize" ||
      !session.callbackPort ||
      !session.submit
    )
      return { ok: false, status: 409, error: "login_not_active" };
    const rawQuery = input.query.replace(/^\?/, "");
    if (!rawQuery || rawQuery.length > 8192 || /[\r\n]/.test(rawQuery))
      return { ok: false, status: 400, error: "invalid_query" };
    const path = input.path ?? "/auth/callback";
    if (path !== "" && path !== "/auth/callback")
      return { ok: false, status: 400, error: "invalid_callback_path" };
    // Reserve synchronously before writing to stdin so concurrent callbacks get 409.
    session.callbackRelayed = true;
    const payload = JSON.stringify({
      path: path || "/auth/callback",
      query: rawQuery,
    });
    if (!session.submit(payload)) {
      fail(session, "login_failed");
      return { ok: false, status: 409, error: "login_not_active" };
    }
    finish(session, "starting", null);
    return { ok: true };
  }

  function cancel(scope: S, id: string): boolean {
    const session = get(scope, id);
    if (!session || !ACTIVE.has(session.status)) return false;
    session.kill();
    finish(session, "cancelled", null);
    return true;
  }

  return { start, get, cancel, submitCode, submitCallback };
}
