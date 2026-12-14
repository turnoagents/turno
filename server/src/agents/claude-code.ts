/**
 * Claude Code accounts, signed in with the official CLI.
 *
 * Anthropic permits an end user signing in to the unmodified Claude Code binary with their own
 * subscription, and forbids platform flows that intermediate claude.ai credentials. So this module
 * runs `claude auth login` and hands it the code the person pasted from the page it opened; it
 * never speaks the OAuth protocol itself. The credential belongs to the CLI, inside that account's
 * own `CLAUDE_CONFIG_DIR`, and is confirmed with `claude auth status --json` — never read.
 *
 * The pattern follows OpenMausBot's `server/drivers/claude-login-auth.ts` (Apache-2.0): one login
 * per credential home, a startup timeout for a link the CLI never prints, a lifetime and a timeout
 * for a CLI that hangs after the code, and a sign-out that waits for the CLI to leave.
 *
 * Accounts are named and each one has its own folders, so two subscriptions never share a login:
 *
 *   <home>/claude-code/<account-id>/auth   CLAUDE_CONFIG_DIR (the credential lives here)
 *   <home>/claude-code/<account-id>/home   HOME for the CLI (no ~/.claude of the person is read)
 */
import { randomUUID } from "node:crypto";
import {
  chmod,
  mkdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import {
  type CallbackRelayEntry,
  type CallbackRelayResult,
  extractLoopbackCallback,
  relayLoopbackCallback,
} from "./antigravity-plan";

/** Anthropic's sign-in host. Anything else in the CLI's output is not a link we show. */
const SIGN_IN_HOSTS = ["claude.com", "claude.ai", "console.anthropic.com"];
const MAX_OUTPUT = 64_000;
const ACCOUNT_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const LABEL = /^[\p{L}\p{N}_ .-]{1,80}$/u;

export type ClaudeCodeAccount = {
  id: string;
  label: string;
  createdAt: string;
  /**
   * From `claude auth status --json`; never the credential.
   *
   * KEPT WHEN THE LOGIN IS GONE (#467). The screen names an account by its e-mail, and when the
   * status could not answer it fell back to "Claude, Claude 2, Claude 3" — three rows a person
   * could not tell apart at the moment they most needed to. The last e-mail a status read gave is
   * stored (`accounts.json`) and answered here until a new login replaces it.
   */
  email: string | null;
  organization: string | null;
  authMethod: string | null;
  plan: string | null;
  enabled?: boolean;
  priority?: number;
  /** The CLI's own answer, or the credential file when the CLI could not answer. */
  connected: boolean;
  /**
   * The login is gone and the person has to connect the account again: the credential file has no
   * access token (emptied, deleted, or never written), or the CLI says nobody is signed in.
   */
  needsReconnect: boolean;
  /**
   * WHY it needs reconnecting, as one of the codes below. Never a sentence: the screen translates
   * it, so the same account reads in pt-BR and in English (#467 review, point 6).
   */
  reconnectReason: ReconnectReason | null;
};

/**
 * The closed vocabulary of reasons a Claude Plan account cannot be used as it is.
 *
 * CODES, NOT SENTENCES (#467 review, point 6). A server that sends "Abra o Claude e entre na sua
 * conta" to a screen in English has answered in the wrong language, and it also cannot know what the
 * button does. The screen owns both. Three of these mean the person must sign in again; three mean
 * only that the reading failed.
 *
 *   not_signed_in      never signed in, or signed out; there is no credential file.
 *   credentials_empty  the file exists and its tokens have length 0 — the #467 damage.
 *   token_refused      the file has a token, and the reader could not resolve it (the renewal was
 *                      refused: the login expired or was revoked).
 *   login_expired      the provider answered the renewal with `invalid_grant`: no retry will ever
 *                      work and only a new sign-in fixes it (#669). Named by the usage helper,
 *                      which is the one that sees the provider refuse.
 *   read_timeout       the usage read passed its 30 s ceiling.
 *   read_failed        the usage read failed for another reason (the CLI or Hermes is unavailable).
 *   not_read_yet       no reading has happened yet.
 */
export type ReconnectReason =
  | "not_signed_in"
  | "credentials_empty"
  | "token_refused"
  | "login_expired"
  | "read_timeout"
  | "read_failed"
  | "not_read_yet";

/** The four that mean "sign in again": the screen shows Reconectar for exactly these. */
export const SIGN_IN_AGAIN: ReadonlySet<ReconnectReason> = new Set([
  "not_signed_in",
  "credentials_empty",
  "token_refused",
  "login_expired",
]);

/** Whether a reason asks the person for a new login rather than for another try. */
export function asksForSignIn(reason: ReconnectReason | null): boolean {
  return reason !== null && SIGN_IN_AGAIN.has(reason);
}

export type ClaudeCodeStatus = {
  accounts: ClaudeCodeAccount[];
  /** False when the official CLI cannot be run at all. */
  installed: boolean;
  /** The path the server runs, for the screen's "not installed" sentence. */
  executable: string;
};

/** One account's plan windows, as Hermes' own usage reader reports them. */
export type ClaudeCodeUsage = {
  plan: string | null;
  source: string;
  windows: Array<{
    key: "session" | "week" | "week_model" | "month" | "other";
    usedPercent: number | null;
    resetAt: string | null;
    scope: "account" | "model";
  }>;
  details: string[];
  /** A stable code from the closed vocabulary above; the screen translates it. */
  unavailableReason: ReconnectReason | "unavailable" | null;
  /** The login has to be made again; the screens read this instead of guessing from the words. */
  needsReconnect: boolean;
};

export type ClaudeCodeLogin = {
  id: string;
  accountId: string;
  /** The page the person signs in on (code fallback); null until the CLI prints it. */
  url: string | null;
  /** Loopback port parsed from the CLI's captured browser URL, for the Mac Desktop relay (#809). */
  callbackPort?: number | null;
  /**
   * Loopback-callback sign-in URL captured via per-login BROWSER wrapper (#809). Opened by the
   * screen only after the Mac relay confirms it bound `callbackPort`.
   */
  callbackUrl?: string | null;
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
  /**
   * The sign-in was the same Claude account (same e-mail) as one the person already has: that one
   * stays and this new entry was taken back out, so nothing is listed twice (CEO, 14/11).
   */
  duplicateOf?: string | null;
};

type StoredAccount = {
  id: string;
  label: string;
  createdAt: string;
  /**
   * Whose account this is. Every read, login, logout and usage answers only for it (§ multi-person
   * installs: one person's Claude subscription is not another's to list, disconnect or spend).
   * Accounts written before the field existed have no owner and are discarded on read: they cannot
   * be attributed safely, and the Claude Plan was never connected for real before this.
   */
  ownerUserId?: string;
  /**
   * The e-mail the CLI last reported for this login (#467).
   *
   * NOT A SECRET AND NOT A CREDENTIAL: it is what `claude auth status --json` says the account is,
   * it is already shown on the screen, and keeping it is what lets a row still name itself after the
   * tokens are gone. Written on every status read that answers with one.
   */
  email?: string;
  enabled?: boolean;
  priority?: number;
};

/** The stored shape; an account without an owner is not attributable and never surfaces. */
type OwnedAccount = StoredAccount & { ownerUserId: string };

type Stored = { version: 1; accounts: StoredAccount[] };

type Flow = {
  login: ClaudeCodeLogin;
  /** Whose sign-in this is: only that person may hand it a code, read it or cancel it. */
  ownerUserId: string;
  callbackPort: number | null;
  callbackPath: string;
  callbackState: string | null;
  callbackRelayed: boolean;
  captureDir: string | null;
  child: Bun.Subprocess | null;
  output: string;
  codeSent: boolean;
  /** The CLI said the sign-in succeeded on its own, through its local callback. */
  succeeded?: boolean;
  kill: () => void;
  expiryTimer: ReturnType<typeof setTimeout>;
  waiters: Array<() => void>;
};

/** Strip the terminal escapes and box drawing the CLI prints around its link. */
/**
 * Claude Code's own words when a sign-in has finished. With its local callback the browser
 * completes the sign-in and the page shows no code, but the CLI may go on waiting at "paste code
 * here", so nothing ever settled (CEO, 14/11: "I accept on the site and nothing happens").
 */
export function signedInByCallback(output: string): boolean {
  return /\bLogin successful\b|Claude Code login successful/i.test(
    plain(output),
  );
}

function plain(text: string): string {
  // The escape character is built from its code so this source has none in it.
  const ansi = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[a-zA-Z]`, "g");
  return text.replace(ansi, "").replace(/[│╭╮╰╯─]+/g, " ");
}

function isTrustedClaudeHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return SIGN_IN_HOSTS.some(
    (allowed) => host === allowed || host.endsWith(`.${allowed}`),
  );
}

/** The first link on Anthropic's own sign-in host, if the CLI printed one. */
export function signInLink(output: string): string | null {
  for (const raw of plain(output).split(/\r?\n/)) {
    const match = /(https:\/\/[^\s<>"']+)/.exec(raw.trim());
    if (!match) continue;
    const value = match[1].replace(/[),.;]+$/, "");
    try {
      const url = new URL(value);
      if (
        url.protocol === "https:" &&
        isTrustedClaudeHost(url.hostname) &&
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
 * Validate a Claude CLI loopback-callback sign-in URL captured via `BROWSER` (#809).
 * Must be `https:` on Anthropic's own host, with no userinfo, and a `redirect_uri` pointing to
 * `http://localhost:<port>/callback` or `http://127.0.0.1:<port>/callback` with port >= 1024.
 */
function validateClaudeCallbackUrl(raw: string): {
  url: string;
  port: number;
  path: string;
  state: string | null;
} | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 8192 || /[\r\n]/.test(trimmed)) return null;
  try {
    const url = new URL(trimmed);
    if (
      url.protocol !== "https:" ||
      !isTrustedClaudeHost(url.hostname) ||
      url.username ||
      url.password
    )
      return null;
    const cb = extractLoopbackCallback(url.href);
    if (cb?.path !== "/callback") return null;
    return { url: url.href, port: cb.port, path: cb.path, state: cb.state };
  } catch {
    return null;
  }
}

/**
 * The shape of the CLI's credential file, as far as this module needs to tell a login from a wreck.
 *
 * READ AS A FILE, NEVER AS A SECRET. Only the LENGTHS and the expiry are looked at; no token ever
 * leaves this function, and nothing here is returned to a route. That is enough to answer the one
 * question the guard asks: is there still something to run on?
 */
export type CredentialShape = {
  /** Whether the file exists and parses as the CLI's own `{ claudeAiOauth: … }`. */
  present: boolean;
  /** Length of `accessToken`; 0 means the field is empty or missing. */
  accessTokenLength: number;
  /** Length of `refreshToken`. */
  refreshTokenLength: number;
  /** Whether `expiresAt` names a real instant in the future. */
  unexpired: boolean;
};

/** How a credential file reads, without ever handing back a value. */
export function credentialShape(text: string, now: number): CredentialShape {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return {
      present: false,
      accessTokenLength: 0,
      refreshTokenLength: 0,
      unexpired: false,
    };
  }
  const oauth = (value as { claudeAiOauth?: unknown } | null)?.claudeAiOauth;
  if (!oauth || typeof oauth !== "object") {
    return {
      present: false,
      accessTokenLength: 0,
      refreshTokenLength: 0,
      unexpired: false,
    };
  }
  const fields = oauth as {
    accessToken?: unknown;
    refreshToken?: unknown;
    expiresAt?: unknown;
  };
  const length = (field: unknown) =>
    typeof field === "string" ? field.length : 0;
  const expiresAt =
    typeof fields.expiresAt === "number" && Number.isFinite(fields.expiresAt)
      ? fields.expiresAt
      : 0;
  return {
    present: true,
    accessTokenLength: length(fields.accessToken),
    refreshTokenLength: length(fields.refreshToken),
    // A credential with no expiry is one the CLI does not date (a managed key, a borrowed login):
    // it is not treated as expired, and only an empty token makes it "not there".
    unexpired: expiresAt === 0 || expiresAt > now,
  };
}

/**
 * Whether a credential file still has something a run could use.
 *
 * THE FIELD CASE (#467). At 14:21:35 UTC the three accounts' `.credentials.json` were rewritten
 * with `accessToken: ""`, `refreshToken: ""`, `expiresAt: ""` within the same fraction of a second,
 * while the server was still running and twelve seconds before the update was asked for. The CLI
 * does not do that on a refused refresh (measured: it leaves the file untouched, or deletes it on
 * `auth logout`), and the usage reader below only ever commits a rotation that succeeded. A writer
 * that BUILDS the payload from a credentials record (§ Hermes' borrowed pool row) does, and it is
 * what the preserved `scopes` in the damaged files says had happened: the record it wrote from had
 * the metadata and none of the tokens.
 *
 * Whatever wrote it, the platform must not treat the result as a login: `accessTokenLength === 0`
 * is either a wreck or a sign-out, and both mean "connect again".
 */
export function usableCredential(shape: CredentialShape): boolean {
  return shape.present && shape.accessTokenLength > 0;
}

/** What Anthropic's page shows after sign-in: a code, sometimes with `#state`. */
export function loginCode(value: string): string | null {
  const code = value.trim();
  return /^[A-Za-z0-9_\-#.:]{8,1024}$/.test(code) ? code : null;
}

/** The one answer of `claude auth status --json`, as far as this module keeps it. */
export function statusOf(raw: string): {
  loggedIn: boolean;
  email: string | null;
  organization: string | null;
  authMethod: string | null;
  plan: string | null;
} {
  try {
    const value = JSON.parse(raw) as Record<string, unknown>;
    const text = (key: string) =>
      typeof value[key] === "string" && value[key]
        ? (value[key] as string)
        : null;
    const plan = (() => {
      const subscription = value.subscriptionType ?? value.subscription_type;
      if (typeof subscription === "string" && subscription) return subscription;
      const plan = value.plan;
      return typeof plan === "string" && plan ? plan : null;
    })();
    return {
      loggedIn: value.loggedIn === true,
      email: text("email"),
      organization: text("organization") ?? text("orgName"),
      authMethod: text("authMethod"),
      plan,
    };
  } catch {
    return {
      loggedIn: false,
      email: null,
      organization: null,
      authMethod: null,
      plan: null,
    };
  }
}

/**
 * Whether a Bot may run on this account: only its own owner's.
 *
 * The screen offers the person's accounts and nothing else, but the screen is not the authority —
 * the saved pick can be edited, replayed or copied between installations. `ownerUserId` is the Bot
 * owner's id, `accountOwnerId` the account's, and a pick with no account is refused as well: the
 * Claude Plan always names one.
 */
export function claudeAccountBelongsTo(
  ownerUserId: string | null,
  accountOwnerId: string | null | undefined,
): boolean {
  if (!ownerUserId || !accountOwnerId) return false;
  return ownerUserId === accountOwnerId;
}

export function createClaudeCodeAccounts(options: {
  /** The Hermes profiles home: accounts live beside the profiles, at `claude-code/`. */
  home: string;
  /** The official binary the deployment runs; empty when none is configured. */
  executable: string;
  /** Extra segments for the CLI's PATH, such as Homebrew's bin. */
  path?: string;
  /**
   * The person's real HOME, for a CLI that keeps its credential in the operating system's store.
   * On macOS Claude Code saves the login in the Keychain, which macOS finds under HOME: run with
   * the account's own HOME, the login itself succeeds and then macOS shows "Keychain not found" and
   * nothing is saved (CEO, 14/11). There the accounts stay apart by CLAUDE_CONFIG_DIR alone. Unset,
   * each account gets its own HOME, as in the container, where the credential is a file.
   */
  systemHome?: string;
  /** The usage reader, and the interpreter and Hermes source it needs. */
  usageHelper?: string;
  /** Arguments between the interpreter and the helper; `-I` for Python, none for a test runner. */
  usageHelperArgs?: string[];
  python?: string;
  hermesSource?: string;
  /** The account signed in, out, or was removed: anything read about it before is stale. */
  onLoginChanged?: (ownerUserId: string, accountId: string) => void;
  now?: () => number;
  fetch?: typeof fetch;
  startupMs?: number;
  lifetimeMs?: number;
  completeMs?: number;
  /** Grace window to wait for the BROWSER capture script after the CLI prints a link (#809). */
  captureGraceMs?: number;
  /** How long a `list()` snapshot stays fresh before background revalidation (#757 / #436). */
  listCacheTtlMs?: number;
}) {
  const root = join(options.home, "claude-code");
  const now = options.now ?? Date.now;
  const startupMs = options.startupMs ?? 30_000;
  const lifetimeMs = options.lifetimeMs ?? 15 * 60_000;
  const completeMs = options.completeMs ?? 90_000;
  const captureGraceMs =
    options.captureGraceMs ??
    Math.min(1_500, Math.max(100, Math.floor(startupMs / 4)));
  const listCacheTtlMs = options.listCacheTtlMs ?? 60_000;
  type ListCacheEntry = { value: ClaudeCodeStatus; at: number };
  const listCache = new Map<string, ListCacheEntry>();
  const listInFlight = new Map<string, Promise<ClaudeCodeStatus>>();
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
  /** One login per credential home at a time; turns are never blocked by this. */
  const busy = new Set<string>();
  const flows = new Map<string, Flow>();
  const children = new Set<Bun.Subprocess>();
  /**
   * One CLI per credential home at a time, always.
   *
   * `claude auth login` writes the credential at the end; `auth status` reads it. Running the two
   * on the same folder at once (a screen listing the accounts while a login finishes) made the
   * status read a half-written file and report "not connected". Every per-account command goes
   * through this queue.
   */
  const queues = new Map<string, Promise<void>>();
  /** Wait for this account's queue, then own it until `release` is called. */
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

  /*
   * A PHOTO IN MEMORY, FOR THE DURATION OF ONE CALL (#467).
   *
   * The first version of this guard wrote copies beside the credential, in `auth/backups`. That was
   * wrong three ways, and the review was right:
   *   - `list()` runs on every screen, so a copy was taken every time — including of the file that
   *     was ALREADY empty, which pushed the good copies out after three reads;
   *   - the copy taken before `auth logout` left a live token on disk after the person signed out;
   *   - refresh tokens rotate, so an old copy is almost always a dead pair, not a rescue.
   *
   * What is left is what a call can honestly promise: the text of the file as it was when the call
   * started. If the file went from usable to empty DURING that call — the only window this process
   * can see — the photo goes back, and the event is recorded: which operation, when, and the
   * LENGTHS. Never a value, and the text is never returned by anything here.
   *
   * THE GENERATION IS WHAT KEEPS A SIGN-OUT A SIGN-OUT (#467 review v3, point 1). A `usage` read
   * does not hold the account's queue (it never did, and serialising it would make a slow read block
   * a person's stop), so a sign-out can land in the middle of one. Restoring the photo then would
   * UNDO the sign-out — the token comes back and the account is signed in again. Every command that
   * ends a login (`logout`, `remove`, `login`, and the pasted code) bumps the account's generation;
   * `restore()` writes only when the generation is the one the photo was taken in AND the file is
   * still there and empty. A file that is gone is a sign-out, and absence is never undone.
   *
   * It cannot cover a writer that ran while nobody was calling us; that is the writer's job, and
   * patch 0003 in `server/scripts/hermes-patches/` is the guard on that side.
   */
  const credentialPath = (id: string) =>
    join(dirs(id).auth, ".credentials.json");

  /**
   * How many times this account's login has been ended since the process started.
   *
   * In memory on purpose: it orders THIS process's calls against THIS process's commands, which is
   * the race that exists (a read and a sign-out of the same account, both through here). A restart
   * loses it, and after a restart there is no read in flight to restore anything.
   */
  const credentialGeneration = new Map<string, number>();
  /** Reconnects whose new sign-in is not confirmed yet: its e-mail is not this row's until it is. */
  const confirming = new Set<string>();
  const generationOf = (id: string) => credentialGeneration.get(id) ?? 0;
  /** A command that changes who is signed in: photos taken before it are stale. */
  function bumpCredentialGeneration(id: string): void {
    credentialGeneration.set(id, generationOf(id) + 1);
  }

  /** How the account's credential file reads right now, without ever handing back a token. */
  async function credentialOf(id: string): Promise<CredentialShape> {
    const text = await readFile(credentialPath(id), "utf8").catch(() => null);
    return credentialShape(text ?? "", now());
  }

  /** The file's own text, kept only for the length of one call. Never leaves this closure. */
  async function credentialText(id: string): Promise<string | null> {
    return readFile(credentialPath(id), "utf8").catch(() => null);
  }

  /**
   * What a call saw: the text before it, whether the login was usable then, and the generation it
   * saw. `restore()` puts the text back only when nothing has ended the login since.
   */
  function credentialPhoto(id: string, text: string | null) {
    const before = credentialShape(text ?? "", now());
    const generation = generationOf(id);
    return {
      before,
      /**
       * Put the photo back when the call emptied a login that was usable AND no command ended the
       * login in between. Answers "restored" when it wrote, "kept" when the file is still usable,
       * "gone" when it was already unusable before this call, "no_photo" when there was no file to
       * begin with, and "signed_out" when a `logout`/`remove`/`login` happened first — in which case
       * the file being gone or empty is the person's wish, not damage.
       */
      async restore(): Promise<
        "restored" | "kept" | "gone" | "no_photo" | "signed_out"
      > {
        if (text === null) return "no_photo";
        if (!usableCredential(before)) return "gone";
        // The sign-out wins, whatever the file looks like now.
        if (generationOf(id) !== generation) return "signed_out";
        const after = await credentialOf(id);
        /*
         * ABSENCE IS A SIGN-OUT, never damage to undo. The CLI deletes the file on `auth logout`;
         * recreating it from a photo would sign the person back in.
         */
        if (!after.present) return "signed_out";
        if (usableCredential(after)) return "kept";
        await writeCredentialText(id, text);
        logCredentialEvent("restored", id, before, after);
        return "restored";
      },
    };
  }

  /**
   * Write the credential text the way the CLI does: one temp file and a rename.
   *
   * A HALF-WRITTEN CREDENTIAL IS WORSE THAN AN EMPTY ONE (#467 review v3, point 1): a reader that
   * catches the file mid-write parses nothing and the account looks signed out. The rename is atomic,
   * and 0600 belongs to the temp file from its first byte.
   */
  async function writeCredentialText(id: string, text: string): Promise<void> {
    const target = credentialPath(id);
    const temporary = `${target}.${randomUUID()}.tmp`;
    await writeFile(temporary, text, { mode: 0o600 });
    await chmod(temporary, 0o600);
    await rename(temporary, target);
  }

  /**
   * The record of a credential that changed under a call: an act, not a value.
   *
   * LENGTHS AND A MOMENT, the same rule the rest of this module keeps about the file. It goes to the
   * process log as one JSON line so a report can be written from it later, including the field case
   * this issue is about.
   */
  function logCredentialEvent(
    event: "emptied" | "restored",
    id: string,
    before: CredentialShape,
    after: CredentialShape,
  ): void {
    console.log(
      JSON.stringify({
        type: "claude-credential-changed",
        event,
        accountId: id,
        at: new Date(now()).toISOString(),
        before: {
          present: before.present,
          accessTokenLength: before.accessTokenLength,
          refreshTokenLength: before.refreshTokenLength,
          unexpired: before.unexpired,
        },
        after: {
          present: after.present,
          accessTokenLength: after.accessTokenLength,
          refreshTokenLength: after.refreshTokenLength,
          unexpired: after.unexpired,
        },
      }),
    );
  }

  /**
   * Run `work` with the credential protected for its duration.
   *
   * THE ONE PLACE THE GUARD LIVES, so every caller gets the same rule: the photo is taken before the
   * call, and if the call leaves an emptied file where a usable one was, the photo goes back and the
   * event is logged. The caller still learns what the file looked like BEFORE, which is what decides
   * whether the account can run.
   */
  async function whileProtectingCredential<T>(
    id: string,
    work: (before: CredentialShape) => Promise<T>,
  ): Promise<T> {
    const text = await credentialText(id);
    const photo = credentialPhoto(id, text);
    const generation = generationOf(id);
    try {
      return await work(photo.before);
    } finally {
      const after = await credentialOf(id);
      // A sign-out in between is the person's word, not something to report.
      if (
        usableCredential(photo.before) &&
        !usableCredential(after) &&
        generationOf(id) === generation
      )
        logCredentialEvent("emptied", id, photo.before, after);
      await photo.restore();
    }
  }

  async function readStored(): Promise<Stored> {
    try {
      const text = await readFile(join(root, "accounts.json"), "utf8");
      const value = JSON.parse(text) as Stored;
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

  /** The person's own accounts. One written before ownership existed has no owner: it is dropped. */
  async function owned(ownerUserId: string): Promise<OwnedAccount[]> {
    if (!ownerUserId.trim()) return [];
    return (await readStored()).accounts
      .filter(
        (item): item is OwnedAccount =>
          typeof item.ownerUserId === "string" &&
          item.ownerUserId.trim() === ownerUserId,
      )
      .map((item, idx) => ({
        ...item,
        enabled: item.enabled !== false,
        priority: typeof item.priority === "number" ? item.priority : idx,
      }))
      .sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0));
  }

  /** This person's account, or undefined: somebody else's answers exactly as one that is gone. */
  async function accountOf(
    ownerUserId: string,
    accountId: string,
  ): Promise<OwnedAccount | undefined> {
    return (await owned(ownerUserId)).find((item) => item.id === accountId);
  }

  /** One writer at a time for `accounts.json`, across every caller of this closure. */
  let registryTail: Promise<unknown> = Promise.resolve();

  /**
   * Apply `change` to the stored registry, one writer at a time.
   *
   * THE THREE PARALLEL READS (#467 review, point 2). `list()` asks the status of every account with
   * `Promise.all`, and each answer may carry an e-mail to remember. Three `read → modify → write`
   * runs that interleave are three writes of three different snapshots: the last one wins and the
   * other two e-mails are lost. `writeStored` itself was already atomic (temp file + rename), which
   * keeps the FILE whole but does not make the SEQUENCE safe. This serialises the sequence, and the
   * change is applied to the freshest read inside the turn, so nothing is overwritten by a stale
   * copy.
   */
  async function updateStored(
    change: (stored: Stored) => void | Promise<void>,
  ): Promise<void> {
    const run = registryTail.then(async () => {
      const stored = await readStored();
      await change(stored);
      await writeStored(stored);
    });
    // A failed write must not block the next one; its caller still sees the rejection.
    registryTail = run.catch(() => undefined);
    await run;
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

  function env(
    id: string,
    extra?: Record<string, string>,
  ): Record<string, string> {
    const { auth, home } = dirs(id);
    const basePath = options.path ?? process.env.PATH ?? "/usr/bin:/bin";
    return {
      PATH: extra?.PATH ? `${extra.PATH}:${basePath}` : basePath,
      ...(process.env.USER ? { USER: process.env.USER } : {}),
      ...(process.env.LANG ? { LANG: process.env.LANG } : {}),
      HOME: options.systemHome ?? home,
      CLAUDE_CONFIG_DIR: auth,
      NO_COLOR: "1",
      HERMES_DISABLE_LAZY_INSTALLS: "1",
      ...(extra?.BROWSER ? { BROWSER: extra.BROWSER } : {}),
    };
  }

  /**
   * Per-login `BROWSER` capture script in a private `0700` directory (#809). Records the URL the
   * Claude CLI tries to open without launching a browser, so the Mac Desktop relay can bind the
   * loopback port first.
   */
  async function prepareBrowserCapture(loginId: string): Promise<{
    captureDir: string;
    browserScript: string;
    urlFile: string;
  }> {
    const captureDir = join(root, ".tmp", loginId);
    const urlFile = join(captureDir, "url.txt");
    const browserScript = join(captureDir, "browser.sh");
    await mkdir(captureDir, { recursive: true, mode: 0o700 });
    await chmod(captureDir, 0o700);
    const escapedTarget = urlFile.replaceAll("'", "'\\''");
    const script = [
      "#!/bin/sh",
      `target='${escapedTarget}'`,
      'for arg in "$@"; do',
      '  case "$arg" in https://*) printf \'%s\\n\' "$arg" > "$target"; break ;; esac',
      "done",
      "exit 0",
      "",
    ].join("\n");
    for (const name of ["browser.sh", "open", "xdg-open"]) {
      const file = join(captureDir, name);
      await writeFile(file, script, { mode: 0o700 });
      await chmod(file, 0o700);
    }
    return { captureDir, browserScript, urlFile };
  }

  function spawnCli(
    id: string,
    args: string[],
    extraEnv?: Record<string, string>,
  ) {
    if (!options.executable) throw new Error("claude_code_not_installed");
    const child = Bun.spawn([options.executable, ...args], {
      env: env(id, extraEnv),
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });
    children.add(child);
    void child.exited.finally(() => children.delete(child));
    return child;
  }

  /** `claude auth status --json` for one account, bounded; false when it cannot answer. */
  async function authStatusRaw(
    id: string,
  ): Promise<ReturnType<typeof statusOf> | null> {
    let child: Bun.Subprocess;
    try {
      child = spawnCli(id, ["auth", "status", "--json"]);
    } catch {
      return null;
    }
    const timer = setTimeout(() => child.kill(), 10_000);
    try {
      const [text, exit] = await Promise.all([
        new Response(child.stdout as ReadableStream<Uint8Array>).text(),
        child.exited,
      ]);
      if (exit !== 0) return null;
      return statusOf(text);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * The status read, with the credential protected for its duration.
   *
   * `auth status` is one of the calls that can renew the login, so it is a writer as far as this
   * module is concerned: the photo is taken here, and a login emptied mid-call is put back.
   */
  async function authStatus(
    id: string,
  ): Promise<ReturnType<typeof statusOf> | null> {
    return whileProtectingCredential(id, () => authStatusRaw(id));
  }

  async function publicAccount(
    stored: StoredAccount,
  ): Promise<ClaudeCodeAccount> {
    /*
     * THE CREDENTIAL FILE IS THE FACT THE CLI CANNOT MISREPORT (#467).
     *
     * `claude auth status --json` answered `loggedIn: true` for a file whose access token was an
     * empty string (measured against 2.1.330): "signed in" is its opinion about the file existing,
     * not about there being a token to send. The file itself says whether anything is left, so both
     * are asked, and a file with no token is never reported as connected.
     */
    /*
     * THE FILE IS READ AROUND THE STATUS CALL, NOT ONLY BEFORE IT. `authStatus` protects the
     * credential for its own duration, but this row must answer about the state that call LEFT, and
     * the two reads of the file are what make that a fact rather than a guess.
     */
    // The status read waits for any command already writing this account's credential.
    /*
     * AN OPEN SIGN-IN DOES NOT HOLD THE LIST (#467). The login keeps this account's queue until its
     * CLI exits, up to fifteen minutes, and the list, the rings and the Bots' profiles all read
     * here. Meanwhile the row is answered from what is on disk, which the sign-in does not touch
     * until it succeeds.
     */
    const status = busy.has(dirs(stored.id).auth)
      ? null
      : await serialized(stored.id, () => authStatus(stored.id));
    if (
      status?.email &&
      status.email !== stored.email &&
      !confirming.has(stored.id)
    )
      await rememberEmail(stored.id, status.email);
    const after = await credentialOf(stored.id);
    // On a Mac running the server itself the login is in the Keychain and there may be no file.
    const connected = options.systemHome
      ? status?.loggedIn === true ||
        (status === null && usableCredential(after))
      : usableCredential(after) &&
        (status === null || status.loggedIn === true);
    return {
      id: stored.id,
      label: stored.label,
      createdAt: stored.createdAt,
      // The last e-mail a status read gave, when this one could not answer.
      email: status?.email ?? stored.email ?? null,
      organization: status?.organization ?? null,
      authMethod: status?.authMethod ?? null,
      plan: status?.plan ?? null,
      connected,
      enabled: stored.enabled !== false,
      priority: typeof stored.priority === "number" ? stored.priority : 0,
      needsReconnect: !connected,
      reconnectReason: connected ? null : reconnectReasonFor(after),
    };
  }

  /**
   * Why a row is not usable, as a code.
   *
   * The three answers the screen needs to choose its own sentence, and no phrase from here. A file
   * that never existed is a sign-out or a sign-in that never happened; one whose tokens have length
   * 0 is the #467 damage; one that has a token while the CLI says nobody is signed in is a refusal.
   */
  function reconnectReasonFor(after: CredentialShape): ReconnectReason {
    if (!after.present) return "not_signed_in";
    if (after.accessTokenLength === 0 || after.refreshTokenLength === 0)
      return "credentials_empty";
    return "token_refused";
  }

  /**
   * Remember the e-mail the CLI reported, so the row still names itself after a lost login.
   *
   * Through `updateStored`, so three accounts read in parallel each keep their own e-mail instead of
   * the last write erasing the two before it.
   */
  async function rememberEmail(
    accountId: string,
    email: string,
  ): Promise<void> {
    await updateStored((stored) => {
      const index = stored.accounts.findIndex((item) => item.id === accountId);
      const current = stored.accounts[index];
      if (!current || current.email === email) return;
      stored.accounts[index] = { ...current, email };
    }).catch(() => undefined);
    // Nothing to report: the e-mail is a convenience, and a failed write must not fail a list.
  }

  async function readList(ownerUserId: string): Promise<ClaudeCodeStatus> {
    return {
      accounts: await Promise.all(
        (await owned(ownerUserId)).map(publicAccount),
      ),
      installed: Boolean(options.executable),
      executable: options.executable,
    };
  }

  function refreshList(ownerUserId: string): Promise<ClaudeCodeStatus> {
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

  async function list(ownerUserId: string): Promise<ClaudeCodeStatus> {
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

  async function add(
    ownerUserId: string,
    label: string,
  ): Promise<ClaudeCodeAccount> {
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
    // A read that dropped ownerless rows is written back on the next change, tidying the file.
    const kept = stored.accounts.filter(
      (item) => typeof item.ownerUserId === "string" && item.ownerUserId,
    );
    await writeStored({ ...stored, accounts: [...kept, account] });
    invalidateList(ownerUserId);
    return publicAccount(account);
  }

  /**
   * The account is removed from the list and its folders are kept: deleting a config from the
   * screen must never destroy a credential the person may still need in the official CLI.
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
    /*
     * TAKING THE ACCOUNT OFF ALSO TAKES ITS LOGIN OFF (#467 review v3, point 4). The folder held a
     * credential; leaving it behind keeps a token for an account the person removed, and a read
     * already in flight could otherwise put it back. The generation bump comes first, so any photo
     * taken before this is stale.
     */
    bumpCredentialGeneration(accountId);
    const { auth, home } = dirs(accountId);
    await rm(auth, { recursive: true, force: true }).catch(() => undefined);
    await rm(home, { recursive: true, force: true }).catch(() => undefined);
    await updateStored((current) => {
      current.accounts = current.accounts.filter(
        (item) => item.id !== accountId,
      );
    });
    invalidateList(ownerUserId);
    options.onLoginChanged?.(ownerUserId, accountId);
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
      // Being signed into right now: not an account this one could be a copy of yet.
      if (busy.has(dirs(other.id).auth)) continue;
      const status = await serialized(other.id, () => authStatus(other.id));
      if (status?.loggedIn && status.email?.trim().toLowerCase() === wanted)
        return other.id;
    }
    return null;
  }

  async function hasLogin(accountId: string): Promise<boolean> {
    const { auth } = dirs(accountId);
    try {
      const info = await stat(join(auth, ".credentials.json"));
      return info.isFile() && info.size > 0;
    } catch {
      return false;
    }
  }

  function finish(
    flow: Flow,
    status: ClaudeCodeLogin["status"],
    error: string | null,
  ) {
    if (flow.login.status === "done" || flow.login.status === "failed") return;
    flow.login.status = status;
    flow.login.error = error;
    invalidateList(flow.ownerUserId);
    if (status === "done")
      options.onLoginChanged?.(flow.ownerUserId, flow.login.accountId);
    clearTimeout(flow.expiryTimer);
    flow.kill();
    if (flow.captureDir) {
      const dir = flow.captureDir;
      flow.captureDir = null;
      void rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
    for (const wake of flow.waiters.splice(0)) wake();
  }

  function output(flow: Flow, chunk: string) {
    if (flow.login.status === "done" || flow.login.status === "failed") return;
    flow.output = `${flow.output}${chunk}`.slice(-MAX_OUTPUT);
    if (!flow.succeeded && signedInByCallback(flow.output)) {
      // Done in the browser: stop waiting for a code so the CLI exits and the status confirms it.
      flow.succeeded = true;
      const stdin = flow.child?.stdin;
      if (stdin && typeof stdin !== "number") stdin.end();
      // A CLI that still does not exit has nothing left to write: the credential is saved.
      const child = flow.child;
      setTimeout(() => {
        try {
          child?.kill();
        } catch {
          // Already gone.
        }
      }, 5_000).unref?.();
    }
    if (!flow.login.url) {
      const link = signInLink(flow.output);
      if (link) {
        flow.login.url = link;
        flow.login.status = "authorize";
        for (const wake of flow.waiters.splice(0)) wake();
      }
    }
  }

  /**
   * Start the CLI's own sign-in for one named account. Returns as soon as the link is known.
   *
   * The login holds the account's queue until its CLI exits, so a status read (the screen's list,
   * a logout) cannot touch the credential while the CLI is writing it.
   */
  async function login(
    ownerUserId: string,
    accountId: string,
    options_: { reconnect?: boolean } = {},
  ): Promise<ClaudeCodeLogin> {
    if (!options.executable) throw new Error("claude_code_not_installed");
    // Somebody else's account is answered exactly as one that does not exist.
    const account = await accountOf(ownerUserId, accountId);
    if (!account) throw new Error("account_not_found");
    for (const existing of flows.values())
      if (
        existing.login.accountId === accountId &&
        (existing.login.status === "starting" ||
          existing.login.status === "authorize" ||
          existing.login.status === "code-sent")
      )
        return existing.login;
    const key = dirs(accountId).auth;
    if (busy.has(key)) throw new Error("login_in_progress");
    // The login owns this account's queue until its CLI exits (see `finish`/`kill`).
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
        callbackPort: null,
        callbackUrl: null,
        status: "starting",
        expiresAt: new Date(now() + lifetimeMs).toISOString(),
        error: null,
      },
      callbackPort: null,
      callbackPath: "/callback",
      callbackState: null,
      callbackRelayed: false,
      captureDir: null,
      child: null,
      output: "",
      codeSent: false,
      kill: () => {},
      expiryTimer: setTimeout(() => {
        finish(flow, "expired", "expired");
      }, lifetimeMs),
      waiters: [],
    };
    flows.set(id, flow);
    /*
     * A sign-in already on disk is a success, not a second login. A FILE
     * WITH NO TOKEN IS NOT A SIGN-IN (#467): the CEO's screen answered "Esta conta já está
     * conectada" for an account whose tokens had just been emptied, and the reconnect button then
     * did nothing at all. `hasLogin` only proves the file is there; the shape proves it is a login.
     *
     * A RECONNECT IS NOT "ALREADY CONNECTED" (#467 review v3, point 2). The screen sends
     * `{reconnect: true}` when the person pressed Reconectar. "Already connected" needs the CLI to
     * agree, and a CLI that does not answer is not a "no": the account is left exactly as it is.
     */
    const usable = usableCredential(await credentialOf(accountId));
    // The raw read: this login already holds the account's queue, and asking again would wait on
    // itself.
    const status =
      usable && !options_.reconnect ? await authStatusRaw(accountId) : null;
    if (usable && !options_.reconnect && status?.loggedIn !== false) {
      if (status === null) finish(flow, "failed", "cli_failed");
      else {
        finish(flow, "authorize", null);
        flow.login.url = "already-connected";
      }
      busy.delete(key);
      releaseQueue();
      if (status === null) flows.delete(id);
      return flow.login;
    }
    /*
     * THE OLD LOGIN STAYS WHERE IT IS (#467). Measured on 2.1.325, in a container with no account:
     * `auth login` opens the sign-in over a credential that is in place, and leaves the file byte for
     * byte as it was after a wrong code, a refused exchange, no network and a kill. It is replaced
     * only by a sign-in that succeeded, so a reconnect that is closed halfway costs nothing and the
     * Bots on this account keep running meanwhile.
     */
    bumpCredentialGeneration(accountId);
    const before = await credentialText(accountId);
    // Who this row is. A reconnect is for that person's login, not for whoever the browser holds.
    const expected = options_.reconnect ? (account.email ?? null) : null;
    if (expected) confirming.add(accountId);

    const capture = await prepareBrowserCapture(id).catch(() => null);
    flow.captureDir = capture?.captureDir ?? null;

    let child: Bun.Subprocess;
    try {
      child = spawnCli(
        accountId,
        ["auth", "login"],
        capture
          ? { BROWSER: capture.browserScript, PATH: capture.captureDir }
          : undefined,
      );
    } catch (error) {
      if (capture) {
        void rm(capture.captureDir, { recursive: true, force: true }).catch(
          () => undefined,
        );
      }
      confirming.delete(accountId);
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
      if (!flow.login.url && !flow.login.callbackUrl)
        finish(flow, "failed", "no_link");
    }, startupMs);
    let capturePoller: ReturnType<typeof setInterval> | null = null;
    const stopCapturePoller = () => {
      if (capturePoller) {
        clearInterval(capturePoller);
        capturePoller = null;
      }
    };
    const checkCapturedUrl = async () => {
      if (!capture || flow.login.callbackUrl) return;
      const raw = await readFile(capture.urlFile, "utf8").catch(() => "");
      if (!raw.trim()) return;
      const validated = validateClaudeCallbackUrl(raw);
      if (!validated) return;
      flow.login.callbackUrl = validated.url;
      flow.login.callbackPort = validated.port;
      flow.callbackPort = validated.port;
      flow.callbackPath = validated.path;
      flow.callbackState = validated.state;
      if (flow.login.status === "starting") flow.login.status = "authorize";
      stopCapturePoller();
      for (const wake of flow.waiters.splice(0)) wake();
    };
    if (capture) {
      capturePoller = setInterval(() => {
        void checkCapturedUrl();
      }, 50);
      capturePoller.unref?.();
    }
    flow.kill = () => {
      clearTimeout(startup);
      stopCapturePoller();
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
    const settled = async (code: number) => {
      clearTimeout(startup);
      busy.delete(key);
      release();
      if (flow.login.status === "done" || flow.login.status === "failed")
        return;
      if (flow.login.status === "cancelled") return;
      if (code === 0 || flow.succeeded) {
        const status = await authStatus(accountId);
        if (
          status?.loggedIn &&
          expected &&
          status.email &&
          status.email.trim().toLowerCase() !== expected.trim().toLowerCase()
        ) {
          /*
           * SIGNED IN AS SOMEBODY ELSE (#467). With three rows to reconnect and one Claude session
           * in the browser this is the likely mistake, and keeping it would rename this row to the
           * other account and then drop the other row, with its Bots, as a copy. The sign-in is
           * undone and what was here comes back.
           */
          bumpCredentialGeneration(accountId);
          await runCliLogout(accountId).catch(() => false);
          if (before !== null) await writeCredentialText(accountId, before);
          finish(flow, "failed", "wrong_account");
          return;
        }
        if (status?.loggedIn) {
          const twin = options_.reconnect
            ? null
            : await twinOf(flow.ownerUserId, accountId, status.email);
          if (twin) flow.login.duplicateOf = twin;
          finish(flow, "done", null);
          // The person's existing account stays; this second copy of it leaves the list.
          if (twin)
            await remove(flow.ownerUserId, accountId).catch(() => false);
        } else finish(flow, "failed", "not_logged_in");
      } else finish(flow, "failed", "cli_failed");
    };
    void child.exited.then(settled).finally(() => confirming.delete(accountId));

    // Read the stdout the CLI writes as it goes, so the link is shown as soon as it exists.
    void (async () => {
      const decoder = new TextDecoder();
      const reader = (child.stdout as ReadableStream<Uint8Array>).getReader();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        output(flow, decoder.decode(value, { stream: true }));
      }
    })().catch(() => undefined);

    // Wait for the link (or a fast failure), never for the whole sign-in. If one URL arrives first
    // (stdout link vs. BROWSER callback capture), give the other a brief grace window so the first
    // response carries both when the CLI emits both.
    const terminal = () =>
      flow.login.status === "done" ||
      flow.login.status === "failed" ||
      flow.login.status === "cancelled" ||
      flow.login.status === "expired";
    await new Promise<void>((resolve) => {
      if (terminal() || (flow.login.url && flow.login.callbackUrl)) {
        resolve();
        return;
      }
      let done = false;
      let graceTimer: ReturnType<typeof setTimeout> | null = null;
      const finishWait = () => {
        if (done) return;
        done = true;
        clearTimeout(hardTimer);
        if (graceTimer) clearTimeout(graceTimer);
        resolve();
      };
      const hardTimer = setTimeout(finishWait, startupMs + 100);
      const onWake = () => {
        if (done) return;
        if (terminal() || (flow.login.url && flow.login.callbackUrl)) {
          finishWait();
          return;
        }
        if ((flow.login.url || flow.login.callbackUrl) && !graceTimer) {
          graceTimer = setTimeout(finishWait, captureGraceMs);
        }
        flow.waiters.push(onWake);
      };
      flow.waiters.push(onWake);
    });
    await checkCapturedUrl();
    if (terminal()) flows.delete(id);
    return flow.login;
  }

  async function code(
    ownerUserId: string,
    loginId: string,
    pasted: string,
  ): Promise<{ accepted: boolean; error?: string }> {
    const flow = flows.get(loginId);
    if (!flow || flow.ownerUserId !== ownerUserId)
      return { accepted: false, error: "not_found" };
    if (flow.login.status !== "authorize" || !flow.child || flow.codeSent)
      return { accepted: false, error: "not_awaiting_code" };
    const value = loginCode(pasted);
    if (!value) return { accepted: false, error: "invalid_code" };
    /*
     * THE CODE IS A NEW LOGIN (#467 review v3, point 1). A photo taken before it belongs to whatever
     * was signed in before; once the CLI writes the new credential, restoring the old one would put
     * a different account's token in place.
     */
    bumpCredentialGeneration(flow.login.accountId);
    flow.codeSent = true;
    flow.login.status = "code-sent";
    try {
      const stdin = flow.child.stdin;
      if (!stdin || typeof stdin === "number")
        return { accepted: false, error: "gone" };
      stdin.write(`${value}\n`);
      stdin.flush();
    } catch {
      finish(flow, "failed", "gone");
      return { accepted: false, error: "gone" };
    }
    // A CLI that never returns must not hold the credential home forever.
    setTimeout(() => {
      if (flow.login.status === "code-sent")
        finish(flow, "failed", "cli_failed");
    }, completeMs);
    return { accepted: true };
  }

  function get(ownerUserId: string, loginId: string): ClaudeCodeLogin | null {
    const flow = flows.get(loginId);
    return flow && flow.ownerUserId === ownerUserId ? flow.login : null;
  }

  async function wait(
    ownerUserId: string,
    loginId: string,
  ): Promise<ClaudeCodeLogin | null> {
    const flow = flows.get(loginId);
    if (!flow || flow.ownerUserId !== ownerUserId) return null;
    const settled = (status: ClaudeCodeLogin["status"]) =>
      status === "done" || status === "failed";
    if (settled(flow.login.status)) return flow.login;
    await new Promise<void>((resolve) => {
      flow.waiters.push(resolve);
      setTimeout(resolve, completeMs + 5_000);
    });
    // A login that settled is remembered a moment longer, so the screen's last poll still reads it.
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

  /**
   * Forward a single-use OAuth loopback callback captured by the Mac Desktop host relay to the
   * Claude CLI's own `127.0.0.1:<port>/callback` listener (#809). Never reads, copies, or logs
   * any credential or OAuth code/state.
   */
  async function relayCallback(
    ownerUserId: string,
    accountId: string,
    loginId: string,
    input: { path?: string; query: string },
  ): Promise<CallbackRelayResult> {
    const flow = flows.get(loginId);
    if (
      !flow ||
      flow.ownerUserId !== ownerUserId ||
      flow.login.accountId !== accountId
    )
      return { ok: false, status: 404, error: "not_found" };
    if (flow.login.status !== "authorize" && flow.login.status !== "starting") {
      return { ok: false, status: 409, error: "login_not_active" };
    }
    if (!flow.callbackState) {
      return { ok: false, status: 403, error: "missing_callback_state" };
    }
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
    const result = await relayLoopbackCallback(entry, ownerUserId, input, {
      now,
      fetch: options.fetch,
    });
    if (result.ok) bumpCredentialGeneration(flow.login.accountId);
    return result;
  }

  /**
   * Run the CLI's own `auth logout` for one account, bounded, and say whether it ran.
   *
   * Only the person's own sign-out runs it: a reconnect never signs out first (see `login`).
   */
  async function runCliLogout(accountId: string): Promise<boolean> {
    let child: Bun.Subprocess;
    try {
      child = spawnCli(accountId, ["auth", "logout"]);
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
    return true;
  }

  /** The CLI's own `auth logout`, for a person who wants the account off this machine. */
  async function logout(
    ownerUserId: string,
    accountId: string,
  ): Promise<boolean> {
    // Somebody else's is an error, not a failed CLI: the route answers it as one that is gone.
    if (!(await accountOf(ownerUserId, accountId)))
      throw new Error("account_not_found");
    if (busy.has(dirs(accountId).auth)) throw new Error("login_in_progress");
    /*
     * A SIGN-OUT WINS OVER A READ IN FLIGHT (#467 review v3, point 1). A `usage` read does not hold
     * this account's queue, so its photo may still be pending when the person signs out; bumping the
     * generation here makes that photo stale, and the file stays gone.
     */
    bumpCredentialGeneration(accountId);
    /*
     * NO COPY IS KEPT HERE (#467 review, point 1). A sign-out is meant to end the login, and a copy
     * beside the credential would leave a live token on disk after the person asked it to be gone.
     * The guard around `usage`/`status` covers accidental emptying; a deliberate logout is not one.
     */
    const signedOut = await runCliLogout(accountId);
    // Again after it: a read that started while the CLI was deleting holds a photo of this login.
    bumpCredentialGeneration(accountId);
    invalidateList(ownerUserId);
    options.onLoginChanged?.(ownerUserId, accountId);
    if (!signedOut) return false;
    const status = await authStatus(accountId);
    return status?.loggedIn !== true;
  }

  /**
   * One account's plan windows. The helper runs with that account's own folders, so Hermes resolves
   * the CLI's token itself; only windows and reset times come back, never a credential.
   *
   * THE GUARD IS AROUND THE WHOLE READ (#467). The helper is one of the calls that can renew the
   * login — and a writer that built a payload from a token-less record emptied three accounts while
   * one of these was running. If the file goes from usable to empty during this call, the photo
   * taken at its start goes back, and the event is logged with lengths only. What the caller is told
   * is the state it found, as a code the screen translates.
   */
  async function usage(
    ownerUserId: string,
    accountId: string,
  ): Promise<ClaudeCodeUsage> {
    if (!(await accountOf(ownerUserId, accountId)))
      throw new Error("account_not_found");
    const empty: ClaudeCodeUsage = {
      plan: null,
      source: "oauth_usage_api",
      windows: [],
      details: [],
      unavailableReason: "not_read_yet",
      needsReconnect: false,
    };
    if (!options.usageHelper) return empty;
    /*
     * NEVER SIGNED IN IS NOT THE SAME AS LOST THE LOGIN (#467), and the screen says which: the first
     * has nothing to read and never had, the second had a token and no longer does. Both ask for a
     * new login, and both are codes.
     */
    if (!(await hasLogin(accountId)))
      return {
        ...empty,
        unavailableReason: "not_signed_in",
        needsReconnect: true,
      };
    const shape = await credentialOf(accountId);
    if (!usableCredential(shape))
      return {
        ...empty,
        unavailableReason: "credentials_empty",
        needsReconnect: true,
      };
    return whileProtectingCredential(accountId, async () => {
      const answer = await readUsage(accountId);
      if (answer === "failed")
        return { ...empty, unavailableReason: "read_failed" };
      if (answer === "timeout")
        return { ...empty, unavailableReason: "read_timeout" };
      if (answer === "unreadable")
        return { ...empty, unavailableReason: "read_failed" };
      return answer;
    });
  }

  /**
   * What one run of the helper answered, before the codes: the reading, or why there is none.
   *
   * A separate function so the guard above wraps exactly one call and the three ways it can fail are
   * named rather than folded into one `catch`.
   */
  async function readUsage(
    accountId: string,
  ): Promise<ClaudeCodeUsage | "failed" | "timeout" | "unreadable"> {
    if (!options.usageHelper) return "failed";
    const { auth, home } = dirs(accountId);
    const child = Bun.spawn(
      [
        options.python ?? "python3",
        ...(options.usageHelperArgs ?? ["-I"]),
        options.usageHelper,
        options.hermesSource ?? "",
      ],
      {
        env: {
          PATH: options.path ?? process.env.PATH ?? "/usr/bin:/bin",
          HOME: home,
          CLAUDE_CONFIG_DIR: auth,
          HERMES_DISABLE_LAZY_INSTALLS: "1",
        },
        stdin: "ignore",
        stdout: "pipe",
        stderr: "ignore",
      },
    );
    let expired = false;
    const timer = setTimeout(() => {
      expired = true;
      child.kill();
    }, 30_000);
    try {
      const raw = await new Response(
        child.stdout as ReadableStream<Uint8Array>,
      ).text();
      await child.exited;
      // The ceiling of this module: the process was killed by us, so this answer is exact.
      if (expired) return "timeout";
      if (raw.length > 64_000) return "unreadable";
      const line = raw.split("\n").find((item) => item.trim().length > 0);
      if (!line) return "failed";
      const answer = JSON.parse(line) as {
        ok?: boolean;
        unavailableReason?: string;
        plan?: string | null;
        source?: string;
        windows?: Array<{
          key: "session" | "week" | "week_model" | "month" | "other";
          usedPercent: number | null;
          resetAt: string | null;
          scope: "account" | "model";
        }>;
        details?: string[];
      };
      if (answer.ok !== true) {
        /*
         * ONE FAILURE IS THE LOGIN ITSELF (#669). The helper now names a renewal the provider
         * answered with `invalid_grant` — a token no retry will ever accept — `login_expired`, and
         * only that one asks for a new sign-in: without it the account read "working" while its
         * three Claude plans had been dead for good. Every other failure stays a failed read
         * (#467): a network blip, a slow provider or a helper that died must not send a person
         * with a good login to replace it.
         */
        if (answer.unavailableReason === "login_expired")
          return {
            plan: null,
            source: "oauth_usage_api",
            windows: [],
            details: [],
            unavailableReason: "login_expired",
            needsReconnect: true,
          };
        return "failed";
      }
      return {
        plan: answer.plan ?? null,
        source: answer.source ?? "oauth_usage_api",
        unavailableReason: null,
        needsReconnect: false,
        windows: Array.isArray(answer.windows)
          ? answer.windows.slice(0, 12)
          : [],
        details: Array.isArray(answer.details)
          ? answer.details.slice(0, 6)
          : [],
      };
    } catch {
      return expired ? "timeout" : "failed";
    } finally {
      clearTimeout(timer);
    }
  }

  /** Kill every CLI this module started: a server shutting down leaves no orphan holding a home. */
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
    void rm(join(root, ".tmp"), { recursive: true, force: true }).catch(
      () => {},
    );
  }

  async function setEnabled(
    ownerUserId: string,
    accountId: string,
    enabled: boolean,
  ): Promise<boolean> {
    if (!(await accountOf(ownerUserId, accountId))) return false;
    let updated = false;
    await updateStored((stored) => {
      const index = stored.accounts.findIndex(
        (item) =>
          item.id === accountId &&
          typeof item.ownerUserId === "string" &&
          item.ownerUserId.trim() === ownerUserId,
      );
      if (index < 0) return;
      stored.accounts[index] = { ...stored.accounts[index]!, enabled };
      updated = true;
    });
    if (updated) invalidateList(ownerUserId);
    return updated;
  }

  async function reorder(
    ownerUserId: string,
    accountId: string,
    priority: number,
  ): Promise<boolean> {
    if (!(await accountOf(ownerUserId, accountId))) return false;
    let updated = false;
    await updateStored((stored) => {
      const index = stored.accounts.findIndex(
        (item) =>
          item.id === accountId &&
          typeof item.ownerUserId === "string" &&
          item.ownerUserId.trim() === ownerUserId,
      );
      if (index < 0) return;
      stored.accounts[index] = { ...stored.accounts[index]!, priority };
      updated = true;
    });
    if (updated) invalidateList(ownerUserId);
    return updated;
  }

  return {
    list,
    hasAccount,
    invalidateList,
    add,
    remove,
    setEnabled,
    reorder,
    login,
    code,
    relayCallback,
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
