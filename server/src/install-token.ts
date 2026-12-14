import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { InstallConfig, SingleUserAccess } from "./config";

/**
 * The secret that lets the Turno app be the administrator on its own machine (#425).
 *
 * WHY IT EXISTS. Single-user mode used to admit any request from loopback. On the Mac that is the
 * Bot's own shell: the computer runs in the same container as the API, and a command can reach
 * `127.0.0.1:3001` as the administrator, approve its own pending request or change the policy.
 * The peer and the Host are facts about a connection, not a person; this secret is the app.
 *
 * WHAT IS KEPT. Nothing in memory that is not a hash: the one-time entry code is stored as its
 * SHA-256. The session cookie is NOT stored at all — it is a signed statement, keyed from the
 * installation secret, so a restart keeps every open window working and a rotation ends all of
 * them by construction. The install token itself is never stored in this process beyond the file
 * read, never logged, and never put in a response except by `/rotate`, to the app that already
 * proved it holds the current one.
 *
 * WHERE IT LIVES. `OPENBOT_INSTALL_TOKEN_FILE` is preferred. The file is read on every check, so a
 * rotation written by the app takes effect without a restart. `OPENBOT_INSTALL_TOKEN` is
 * compatibility for scripts and tests.
 *
 * A HOST WITH NO SECRET STAYS AS IT WAS, for `bun run dev`: only a container, a network address or
 * a configured secret requires it (see `installRefusal`). A packaged Turno always has one.
 */

/** The shortest secret accepted. A short one is not a secret; an empty file is not a fallback. */
export const INSTALL_TOKEN_MIN_BYTES = 32;
export const INSTALL_HEADER = "x-openbot-install-token";
export const INSTALL_COOKIE = "turno-install";
export const INSTALL_SETUP_REFUSAL =
  "This Turno only opens from its own app. Open or update the Turno app.";

const ENTRY_CODE_TTL_MS = 60_000;
/**
 * Twelve hours, not thirty days. The advisor's review dropped the long-lived cookie: the automatic
 * re-entry — the app asks the native side for a one-use code when the server refuses — covers a
 * restart and an expiry without keeping a bearer for a month. The validity is inside the signed
 * cookie; sessions are not stored anywhere.
 */
export const SESSION_TTL_MS = 12 * 60 * 60_000;
const SESSION_VERSION = 1;
const MAX_SESSION_LENGTH = 512;

/**
 * The session lifetime, shortened only by a development run that asks for it (#629).
 *
 * A test needs to watch a session expire without waiting half a day. `OPENBOT_DEV` is the switch
 * that already means "this is not a release"; a release ignores the variable entirely, so a stray
 * environment value cannot shorten a person's session. The floor keeps a typo from making a session
 * that dies between two requests.
 */
export function sessionTtlMs(
  environment: Record<string, string | undefined> = process.env,
): number {
  if (environment.OPENBOT_DEV?.trim() !== "true") return SESSION_TTL_MS;
  const requested = Number(environment.OPENBOT_SESSION_TTL_MS);
  if (!Number.isFinite(requested)) return SESSION_TTL_MS;
  return requested >= 10_000 && requested <= SESSION_TTL_MS
    ? requested
    : SESSION_TTL_MS;
}

type EntryCode = { expiresAt: number; tokenHash: string };
type Session = { sid: string; iat: number; exp: number };

/*
 * Process memory, on purpose. An entry code is one use and 60 seconds; a restart ends them, which
 * is the safe direction. The map is keyed by a hash, so a heap dump does not hand anybody the code.
 */
const entryCodes = new Map<string, EntryCode>();

const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");

/** The token as configured now, or null when there is none (or it is shorter than the floor). */
export function currentInstallToken(
  config: InstallConfig | undefined,
): string | null {
  if (!config) return null;
  if (config.file) {
    try {
      const token = readFileSync(config.file, "utf8").trim();
      return Buffer.byteLength(token, "utf8") >= INSTALL_TOKEN_MIN_BYTES
        ? token
        : null;
    } catch {
      return null;
    }
  }
  const token = config.token?.trim();
  return token && Buffer.byteLength(token, "utf8") >= INSTALL_TOKEN_MIN_BYTES
    ? token
    : null;
}

function sameSecret(offered: string, expected: string): boolean {
  const a = Buffer.from(offered, "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

/** `Cookie` without a framework: one name, the first occurrence, trimmed. */
function cookieValue(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() !== name) continue;
    const value = part.slice(separator + 1).trim();
    return value || null;
  }
  return null;
}

/** Whether the source is configured, or the deployment is one where a missing secret must refuse. */
export function installRequired(
  access: SingleUserAccess | undefined,
  config: InstallConfig | undefined,
): boolean {
  /*
   * NO SECRET IS A REFUSAL, EVERYWHERE. The old exception keyed on "this machine only", which is
   * false in a container but true on a VM of its own (#491) and on a host without
   * OPENBOT_IN_CONTAINER: a packaged image on such a machine would have been open. The only
   * exception left is the explicit development script (`bun run dev` sets OPENBOT_DEV), and it
   * still has to be a loopback address. A configured secret always requires it.
   */
  if (config !== undefined) return true;
  // Absent access is the strictest single-user case, and the doc for the guard says so: this
  // machine only. The dev script is the one exception, and only on that loopback.
  const thisMachineOnly = access?.thisMachineOnly ?? true;
  return !(process.env.OPENBOT_DEV === "true" && thisMachineOnly);
}

/**
 * The signing key for a session: one HMAC key derived from the current installation secret.
 *
 * This is why a rotation needs no session table: the old cookies were signed with the old key and
 * stop verifying the moment the file changes. The derivation string is a domain separator, so the
 * same secret used elsewhere cannot be replayed as a session key.
 */
function sessionKey(token: string): Buffer {
  return createHmac("sha256", "turno-install-session:v1")
    .update(token)
    .digest();
}

function sign(body: string, token: string): string {
  return createHmac("sha256", sessionKey(token))
    .update(body)
    .digest("base64url");
}

/** A fresh session cookie value, signed for this install token. */
export function issueSession(
  token: string,
  now = Date.now(),
): { value: string; expiresAt: Date } {
  const session: Session = {
    sid: randomBytes(24).toString("base64url"),
    iat: now,
    exp: now + sessionTtlMs(),
  };
  const body = Buffer.from(
    JSON.stringify({
      v: SESSION_VERSION,
      sid: session.sid,
      iat: session.iat,
      exp: session.exp,
    }),
  ).toString("base64url");
  return {
    value: `${body}.${sign(body, token)}`,
    expiresAt: new Date(session.exp),
  };
}

/** The session a cookie carries, when its signature and dates are good for this token. */
function readSession(token: string, value: string): Session | null {
  if (!value || value.length > MAX_SESSION_LENGTH) return null;
  const point = value.lastIndexOf(".");
  if (point <= 0 || point === value.length - 1) return null;
  const body = value.slice(0, point);
  const mac = value.slice(point + 1);
  const expected = sign(body, token);
  const a = Buffer.from(mac, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    return null;
  const { v, sid, iat, exp } = parsed as Record<string, unknown>;
  if (
    v !== SESSION_VERSION ||
    typeof sid !== "string" ||
    !sid ||
    typeof iat !== "number" ||
    typeof exp !== "number" ||
    !Number.isFinite(iat) ||
    !Number.isFinite(exp)
  )
    return null;
  if (exp <= Date.now()) return null;
  return { sid, iat, exp };
}

/** The secret staged by a rotation, still alongside the current one until the app confirms it. */
export function pendingInstallToken(
  config: InstallConfig | undefined,
): string | null {
  if (!config?.file) return null;
  try {
    const token = readFileSync(`${config.file}.next`, "utf8").trim();
    return Buffer.byteLength(token, "utf8") >= INSTALL_TOKEN_MIN_BYTES
      ? token
      : null;
  } catch {
    return null;
  }
}

/** Every secret this deployment accepts during an exchange, current first. */
function acceptedTokens(config: InstallConfig | undefined): string[] {
  const current = currentInstallToken(config);
  const pending = pendingInstallToken(config);
  return [current, pending].filter((token): token is string => Boolean(token));
}

/**
 * The installation secret the caller presented, compared in constant time, or null.
 *
 * The rotation window is the door's: the current and the staged token are both legitimate while a
 * rotation waits for confirmation. A caller that presents no secret, or one this installation was
 * never given, gets null — never a best guess.
 */
export function matchingInstallToken(
  config: InstallConfig | undefined,
  presented: string | null | undefined,
): string | null {
  const token = presented?.trim();
  if (!token) return null;
  for (const expected of acceptedTokens(config)) {
    if (sameSecret(token, expected)) return expected;
  }
  return null;
}

/**
 * Why a request is not the app, or null when it is (or when this host does not need the secret).
 *
 * `access` is the single-user decision the caller already made. A host development server with no
 * token and no address beyond it keeps the old loopback rule; a container, a network address or a
 * configured secret always requires one. The host and origin checks stay where they are; this adds
 * a credential, it does not replace them.
 */
export function installRefusal(
  access: SingleUserAccess | undefined,
  config: InstallConfig | undefined,
  request: Request,
): string | null {
  if (!installRequired(access, config)) return null;
  const tokens = acceptedTokens(config);
  if (tokens.length === 0) return INSTALL_SETUP_REFUSAL;

  const header = request.headers.get(INSTALL_HEADER)?.trim();
  if (header && tokens.some((token) => sameSecret(header, token))) return null;

  const cookie = cookieValue(request.headers.get("cookie"), INSTALL_COOKIE);
  if (cookie && tokens.some((token) => readSession(token, cookie))) return null;
  return INSTALL_SETUP_REFUSAL;
}

/** Mint a one-time code against the current token. The caller has already checked the header. */
export function issueEntryCode(token: string): {
  code: string;
  expiresAt: string;
} {
  const code = randomBytes(32).toString("base64url");
  const expiresAt = Date.now() + ENTRY_CODE_TTL_MS;
  entryCodes.set(hash(code), { expiresAt, tokenHash: hash(token) });
  return { code, expiresAt: new Date(expiresAt).toISOString() };
}

/**
 * Spend a code and mint the signed session cookie, or null. One use: the row is deleted whether
 * it was valid or not after being found, so a replay cannot race a second exchange. A wrong token
 * burns the code too, so a guess cannot keep trying against the same one.
 */
export function consumeEntryCode(
  code: string,
  token: string,
): { session: string; expiresAt: Date } | null {
  if (!code) return null;
  const key = hash(code);
  const found = entryCodes.get(key);
  entryCodes.delete(key);
  if (
    !found ||
    found.expiresAt <= Date.now() ||
    found.tokenHash !== hash(token)
  )
    return null;

  const session = issueSession(token);
  return { session: session.value, expiresAt: session.expiresAt };
}

/**
 * Spend a code against either secret of an exchange, without burning it on the wrong one.
 *
 * Both the current and the staged token are legitimate while a rotation waits for confirmation;
 * the code names which one minted it, so the session is signed with that key and the exchange
 * cannot turn a valid code into a failed guess. An unknown code is still removed, so a guess does
 * not accumulate.
 */
export function consumeEntryCodeIn(
  config: InstallConfig | undefined,
  code: string,
): { session: string; expiresAt: Date } | null {
  if (!code) return null;
  const key = hash(code);
  const found = entryCodes.get(key);
  if (!found) return null;
  entryCodes.delete(key);
  if (found.expiresAt <= Date.now()) return null;
  const token = acceptedTokens(config).find(
    (candidate) => found.tokenHash === hash(candidate),
  );
  if (!token) return null;
  const session = issueSession(token);
  return { session: session.value, expiresAt: session.expiresAt };
}

/**
 * Stage `next` beside the current secret, for a rotation whose app has not confirmed it yet.
 *
 * Both are accepted while the file is there: the app can crash after writing its vault or after
 * this call, and either side still opens. The app confirms with the new secret (renaming it over
 * the current one, which ends the old header, the old cookies and the old codes), or cancels with
 * the old one. Nothing is lost in between, and a confirmed rotation cannot be undone by the next
 * `up` because the confirmed file is the persistent one and wins over the environment seed.
 */
export function stageInstallToken(
  config: InstallConfig | undefined,
  next: string,
): string {
  const token = next.trim();
  if (Buffer.byteLength(token, "utf8") < INSTALL_TOKEN_MIN_BYTES) {
    throw new Error("The new install token is shorter than the minimum.");
  }
  if (!config?.file) {
    throw new Error(
      "An install token can only be rotated where OPENBOT_INSTALL_TOKEN_FILE is configured.",
    );
  }
  if (sameSecret(token, currentInstallToken(config) ?? "")) {
    throw new Error("The new install token must differ from the current one.");
  }
  const stage = `${config.file}.next`;
  const directory = dirname(stage);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const temporary = join(
    directory,
    `.install-token.${process.pid}.${randomBytes(6).toString("hex")}`,
  );
  try {
    writeFileSync(temporary, `${token}\n`, { mode: 0o400 });
    renameSync(temporary, stage);
    chmodSync(stage, 0o400);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
  return token;
}

/** Make the staged secret the only one, and end every code minted under either. */
export function confirmInstallToken(
  config: InstallConfig | undefined,
): string | null {
  if (!config?.file) return null;
  const staged = pendingInstallToken(config);
  if (!staged) return null;
  renameSync(`${config.file}.next`, config.file);
  chmodSync(config.file, 0o400);
  entryCodes.clear();
  return staged;
}

/** Drop a staged secret, keeping the current one. */
export function cancelInstallToken(config: InstallConfig | undefined): boolean {
  if (!config?.file) return false;
  try {
    rmSync(`${config.file}.next`, { force: true });
    return true;
  } catch {
    return false;
  }
}

/** Generate a fresh secret without touching the server; the caller stages it. */
export function newInstallToken(): string {
  return randomBytes(32).toString("base64url");
}
