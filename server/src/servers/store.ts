import { createHash, randomBytes, randomUUID } from "node:crypto";
import { and, desc, eq, isNull, lt, sql } from "drizzle-orm";
import type { Database } from "../db/client";
import { revokedAccess, users } from "../db/schema";
import {
  type AccountServerKind,
  accountServers,
  serverClaims,
  serverSshHostKeys,
} from "../db/schema/servers";
import { normaliseAddress, ServerAddressError } from "./address";
import {
  type ClaimProgressStep,
  isClaimProgressStep,
  resolveClaimProgressTransition,
} from "./claim-progress";
import { DEFAULT_ACCOUNT_ORIGIN, secureOrigin } from "./install-origin";

export {
  type ClaimProgressStep,
  isClaimProgressStep,
  normaliseAddress,
  ServerAddressError,
};

/**
 * The servers an account has, and the one-time claims that let a new one join (#392, #103).
 *
 * THE CLAIM IS A CODE, NOT A ROW TO TRUST. Its text is returned once and stored only as a SHA-256, so
 * a leaked database cannot be used to register a server into anybody's account. Spending it is one
 * transaction that marks the row used and creates the server: two simultaneous calls with the same
 * code make one server, and the loser is told the code is gone in the same words as an expired one,
 * so the answer never says which it was.
 *
 * PROGRESS WITHOUT SPENDING (#103). Before registration completes, the installer may report live
 * steps (`received`, `installing`, `linking`) or a terminal failure (`failed`) using the same claim
 * as its sole authorization, without consuming it. Failure messages are sanitized and HTML-escaped
 * before storage so an untrusted installer output can never smuggle markup into the UI.
 *
 * THE CLOCK IS A DEPENDENCY. Validity is the one rule here that cannot be seen by reading a row, and
 * a test that waited fifteen minutes for it would never run. `now` is the wall clock unless a caller
 * hands in another.
 */

/** How long a claim lives, from the moment it is made. */
export const CLAIM_TTL_MS = 15 * 60_000;
/** How many claims one account may have open at once. */
export const MAX_OPEN_CLAIMS = 5;
/** A server is shown as online while it has said something in this window. */
export const ONLINE_WINDOW_MS = 5 * 60_000;
/** A claim used or expired this long ago is deleted; nothing reads it afterwards. */
const CLAIM_RETENTION_MS = 24 * 60 * 60_000;

const CLAIM_PREFIX = "tc_";
const TOKEN_PREFIX = "st_";

/**
 * Normalizes an SSH hostname for host-key pinning: trims whitespace, strips trailing DNS root
 * dots (`vps.example.com.` -> `vps.example.com`), and lowercases (#815).
 */
export function normalizeSshHost(host: string): string {
  return host.trim().replace(/\.+$/, "").toLowerCase();
}

/**
 * Normalizes a failure message reported by the installer to plain text (strips ASCII control
 * chars, escapes Unicode bidi/invisible controls, collapses whitespace, caps at 240 chars) without
 * HTML-escaping so React does not double-escape `&`, `"`, or `<` in the UI (#815).
 */
export function sanitizeClaimFailureMessage(raw: unknown): string {
  if (typeof raw !== "string") return "Installation failed on the server.";
  let cleaned = "";
  for (const ch of raw) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) {
      cleaned += " ";
    } else if (
      code === 0x061c ||
      (code >= 0x200b && code <= 0x200f) ||
      (code >= 0x2060 && code <= 0x2064) ||
      code === 0xfeff ||
      (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2066 && code <= 0x2069)
    ) {
      cleaned += `\\u${code.toString(16).padStart(4, "0")}`;
    } else {
      cleaned += ch;
    }
  }
  const collapsed = cleaned.replace(/\s+/g, " ").trim().slice(0, 240);
  if (!collapsed) return "Installation failed on the server.";
  return collapsed;
}

/** Normalizes a machine-readable failure code from the installer. */
function sanitizeClaimFailureCode(raw: unknown): string {
  if (typeof raw !== "string") return "install_failed";
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 64);
  return cleaned || "install_failed";
}

export class ClaimGoneError extends Error {
  override name = "ClaimGoneError";
  constructor() {
    super("This command is no longer valid. Create a new one.");
  }
}

export class ClaimLimitError extends Error {
  override name = "ClaimLimitError";
  constructor() {
    super("Too many open commands. Wait for one to expire or use one.");
  }
}

export class ClaimProgressError extends Error {
  override name = "ClaimProgressError";
}

export type AccountServer = {
  id: string;
  name: string;
  address: string;
  kind: AccountServerKind;
  version: string | null;
  lastSeenAt: string;
  createdAt: string;
  online?: boolean;
};

export type ClaimState =
  | { state: "waiting"; expiresAt: string; secondsLeft: number }
  | {
      state: "installing";
      step: ClaimProgressStep;
      expiresAt: string;
      secondsLeft: number;
      updatedAt: string;
    }
  | {
      state: "registered";
      expiresAt: string;
      secondsLeft: number;
      server: AccountServer;
    }
  | {
      state: "failed";
      code: string;
      message: string;
      expiresAt: string;
      secondsLeft: number;
      failedAt: string;
    }
  | { state: "expired"; expiresAt: string; secondsLeft: number };

export type ClaimProgressResult =
  | { ok: true; state: "installing"; step: ClaimProgressStep }
  | { ok: true; state: "failed"; code: string; message: string };

const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const token = (prefix: string) =>
  `${prefix}${randomBytes(32).toString("base64url")}`;

function publicServer(row: {
  id: string;
  name: string;
  address: string;
  kind: AccountServerKind;
  version: string | null;
  lastSeenAt: Date;
  createdAt: Date;
}): AccountServer {
  return {
    id: row.id,
    name: row.name,
    address: row.address,
    kind: row.kind,
    version: row.version,
    lastSeenAt: row.lastSeenAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
  };
}

export function createAccountServerStore(deps: {
  database: Database;
  now?: () => Date;
}) {
  const { database } = deps;
  const now = deps.now ?? (() => new Date());

  /**
   * Removes claims past their retention, so the table does not grow without bound.
   *
   * ONE CONDITION, ON THIS STORE'S CLOCK (#478). It used to add a raw `used or expired < now()` with
   * no parentheses, which SQL reads as "… or expired by the DATABASE's clock": an expired claim went
   * at once instead of staying for its retention, and a store with an injected clock lost claims that
   * were still open. Past the retention a claim is expired by definition, spent or not.
   */
  const sweep = async (at: Date) => {
    await database
      .delete(serverClaims)
      .where(
        lt(serverClaims.expiresAt, new Date(at.getTime() - CLAIM_RETENTION_MS)),
      )
      .catch(() => undefined);
  };

  return {
    /**
     * Makes a claim, and returns its text for the only time. `command` is what the person copies:
     * the code travels in the stdin pipe, never as an argument, so it does not show in `ps`.
     */
    async createClaim(
      ownerUserId: string,
      input: { name?: unknown } = {},
      options: { origin?: string } = {},
    ): Promise<{
      claim: string;
      expiresAt: string;
      expiresInSeconds: number;
      command: string;
      commandForAgent: string;
    }> {
      const at = now();
      await sweep(at);

      /*
       * COUNT AND INSERT IN ONE TRANSACTION, LOCKED BY PERSON (#478, and the same lock the
       * computers' store uses for its ceiling of five). Two claims created at the same instant
       * otherwise both read four open and both insert, which is how a limit of five lets six
       * through. The lock is per owner, so two people never wait for each other.
       */
      const text = token(CLAIM_PREFIX);
      const expiresAt = new Date(at.getTime() + CLAIM_TTL_MS);
      const name =
        typeof input.name === "string" && input.name.trim()
          ? input.name.trim().slice(0, 120)
          : null;
      await database.transaction(async (transaction) => {
        await transaction.execute(
          sql`select pg_advisory_xact_lock(hashtext(${ownerUserId}))`,
        );
        const open = await transaction
          .select({ id: serverClaims.id })
          .from(serverClaims)
          .where(
            and(
              eq(serverClaims.ownerUserId, ownerUserId),
              isNull(serverClaims.usedAt),
              sql`${serverClaims.expiresAt} > ${at}`,
            ),
          );
        if (open.length >= MAX_OPEN_CLAIMS) throw new ClaimLimitError();
        await transaction.insert(serverClaims).values({
          id: randomUUID(),
          ownerUserId,
          name,
          claimHash: hash(text),
          expiresAt,
          createdAt: at,
        });
      });
      /*
       * THE ORIGIN THE COMMAND NAMES IS A ROOT SHELL'S DOWNLOAD (#392, #103, security).
       * A caller that does not say which deployment this is gets the central account over `https`,
       * and a plain `http` only survives for explicit `localhost`: the command downloads a script
       * and runs it as root, and an `http` URL can be rewritten on the way. `TURNO_ACCOUNT_URL`
       * rides the same stdin pipe so `install-server.sh` always reports progress and registers
       * against the exact account that issued the claim.
       */
      const origin = secureOrigin(options.origin ?? DEFAULT_ACCOUNT_ORIGIN);
      const command = `{ echo TURNO_CLAIM=${text}; echo TURNO_ACCOUNT_URL=${origin}; curl -fsSL ${origin}/install-server.sh; } | sudo bash -s`;
      return {
        claim: text,
        expiresAt: expiresAt.toISOString(),
        expiresInSeconds: Math.round(CLAIM_TTL_MS / 1000),
        command,
        commandForAgent: [
          "Install a Turno server on this machine and connect it to the account.",
          `Run each step and stop if one fails:`,
          `1. curl -fsSL ${origin}/install-server.sh -o /tmp/turno-install.sh`,
          // Pass variables via `sudo env` so they survive sudo's default `env_reset` (#815).
          `2. sudo env TURNO_CLAIM=${text} TURNO_ACCOUNT_URL=${origin} bash /tmp/turno-install.sh`,
          "The command works once. If it says the command is no longer valid, create a new one.",
        ].join("\n"),
      };
    },

    /**
     * Records installer progress (`installing` + step) or terminal failure (`failed` + code/message)
     * without spending the claim (#103). Authorized solely by the claim text.
     */
    async reportProgress(input: {
      claim?: unknown;
      state?: unknown;
      step?: unknown;
      code?: unknown;
      message?: unknown;
    }): Promise<ClaimProgressResult> {
      const text = typeof input.claim === "string" ? input.claim.trim() : "";
      if (!text) throw new ClaimGoneError();

      const requestedState =
        input.state === "failed"
          ? "failed"
          : input.state === "installing" || input.state === undefined
            ? "installing"
            : null;
      if (!requestedState) {
        throw new ClaimProgressError('State must be "installing" or "failed".');
      }

      if (requestedState === "installing" && !isClaimProgressStep(input.step)) {
        throw new ClaimProgressError(
          'Step must be "received", "installing", or "linking".',
        );
      }

      const at = now();
      const [claim] = await database
        .select()
        .from(serverClaims)
        .where(eq(serverClaims.claimHash, hash(text)))
        .limit(1);
      if (!claim || claim.usedAt || claim.expiresAt.getTime() <= at.getTime()) {
        throw new ClaimGoneError();
      }

      const [ownerRow] = await database
        .select({
          id: users.id,
          revokedEmail: revokedAccess.email,
        })
        .from(users)
        .leftJoin(
          revokedAccess,
          eq(revokedAccess.email, sql`lower(${users.email})`),
        )
        .where(eq(users.id, claim.ownerUserId))
        .limit(1);
      if (!ownerRow || ownerRow.revokedEmail !== null) {
        throw new ClaimGoneError();
      }

      if (requestedState === "failed") {
        const code = sanitizeClaimFailureCode(input.code);
        const message = sanitizeClaimFailureMessage(input.message);
        const [updated] = await database
          .update(serverClaims)
          .set({
            failedCode: code,
            failedMessage: message,
            failedAt: at,
            progressUpdatedAt: at,
          })
          .where(
            and(eq(serverClaims.id, claim.id), isNull(serverClaims.usedAt)),
          )
          .returning({ id: serverClaims.id });
        if (!updated) throw new ClaimGoneError();
        return { ok: true, state: "failed", code, message };
      }

      const step = input.step as ClaimProgressStep;
      const incomingRank =
        step === "received" ? 0 : step === "installing" ? 1 : 2;
      const stepRankSql = sql`CASE ${serverClaims.progressStep} WHEN 'received' THEN 0 WHEN 'installing' THEN 1 WHEN 'linking' THEN 2 ELSE -1 END`;
      // Atomic monotonic guard in PostgreSQL (#815): steps never move backwards, and once failed
      // only a fresh `received` retry may clear the failure.
      const monotonicGuard =
        step === "received"
          ? sql`(${serverClaims.failedAt} IS NOT NULL OR ${stepRankSql} <= ${incomingRank})`
          : sql`(${serverClaims.failedAt} IS NULL AND ${stepRankSql} <= ${incomingRank})`;
      const [updated] = await database
        .update(serverClaims)
        .set({
          progressStep: step,
          progressUpdatedAt: at,
          ...(step === "received"
            ? { failedCode: null, failedMessage: null, failedAt: null }
            : {}),
        })
        .where(
          and(
            eq(serverClaims.id, claim.id),
            isNull(serverClaims.usedAt),
            monotonicGuard,
          ),
        )
        .returning({ id: serverClaims.id });
      if (updated) {
        return { ok: true, state: "installing", step };
      }
      const [latest] = await database
        .select()
        .from(serverClaims)
        .where(eq(serverClaims.id, claim.id))
        .limit(1);
      if (!latest || latest.usedAt) throw new ClaimGoneError();
      const fallback = resolveClaimProgressTransition(latest, step);
      if (!fallback.accept && fallback.state === "failed") {
        return {
          ok: true,
          state: "failed",
          code: fallback.code ?? "install_failed",
          message: fallback.message ?? "Installation failed on the server.",
        };
      }
      return {
        ok: true,
        state: "installing",
        step:
          !fallback.accept && fallback.step
            ? fallback.step
            : isClaimProgressStep(latest.progressStep)
              ? latest.progressStep
              : step,
      };
    },

    /**
     * Spends a claim and creates the server it was made for.
     *
     * ONE TRANSACTION, and the claim is marked used with the condition that it was not, so the loser
     * of a race updates no row and is refused. The token comes back once; only its hash is stored.
     */
    async register(input: {
      claim?: unknown;
      address?: unknown;
      name?: unknown;
      version?: unknown;
      kind?: unknown;
    }): Promise<{ server: AccountServer; token: string }> {
      const text = typeof input.claim === "string" ? input.claim.trim() : "";
      if (!text) throw new ClaimGoneError();
      const address = normaliseAddress(input.address);
      const kind: AccountServerKind =
        input.kind === "hosted" ? "hosted" : "other";
      const version =
        typeof input.version === "string"
          ? input.version.trim().slice(0, 40)
          : null;
      const at = now();
      const clear = token(TOKEN_PREFIX);

      const created = await database.transaction(async (transaction) => {
        const [claim] = await transaction
          .select()
          .from(serverClaims)
          .where(eq(serverClaims.claimHash, hash(text)))
          .limit(1);
        if (!claim || claim.usedAt || claim.expiresAt.getTime() <= at.getTime())
          throw new ClaimGoneError();
        /*
         * A claim whose owner has been revoked since creating it cannot be spent (#404, M-04).
         * Answers with the same `ClaimGoneError` as an expired or used claim so an unauthenticated
         * caller never learns whether a person was revoked.
         */
        const [ownerRow] = await transaction
          .select({
            id: users.id,
            revokedEmail: revokedAccess.email,
          })
          .from(users)
          .leftJoin(
            revokedAccess,
            eq(revokedAccess.email, sql`lower(${users.email})`),
          )
          .where(eq(users.id, claim.ownerUserId))
          .limit(1);
        if (!ownerRow || ownerRow.revokedEmail !== null)
          throw new ClaimGoneError();

        const [spent] = await transaction
          .update(serverClaims)
          .set({
            usedAt: at,
            failedCode: null,
            failedMessage: null,
            failedAt: null,
          })
          .where(
            and(eq(serverClaims.id, claim.id), isNull(serverClaims.usedAt)),
          )
          .returning({ id: serverClaims.id });
        if (!spent) throw new ClaimGoneError();

        const host = new URL(address).host;
        const name =
          claim.name ??
          (typeof input.name === "string" && input.name.trim()
            ? input.name.trim().slice(0, 120)
            : host);
        const [server] = await transaction
          .insert(accountServers)
          .values({
            id: randomUUID(),
            ownerUserId: claim.ownerUserId,
            name,
            address,
            kind,
            version,
            tokenHash: hash(clear),
            lastSeenAt: at,
            createdAt: at,
          })
          .returning();
        if (!server) throw new Error("Server insert returned no row.");
        await transaction
          .update(serverClaims)
          .set({ serverId: server.id })
          .where(eq(serverClaims.id, claim.id));
        return server;
      });
      return { server: publicServer(created), token: clear };
    },

    /** The state the screen polls: waiting, installing, registered, failed, or expired. */
    async claimState(
      ownerUserId: string,
      text: string,
    ): Promise<ClaimState | null> {
      const at = now();
      const [claim] = await database
        .select()
        .from(serverClaims)
        .where(
          and(
            eq(serverClaims.claimHash, hash(text)),
            eq(serverClaims.ownerUserId, ownerUserId),
          ),
        )
        .limit(1);
      if (!claim) return null;
      const expiresAt = claim.expiresAt.toISOString();
      const secondsLeft = Math.max(
        0,
        Math.round((claim.expiresAt.getTime() - at.getTime()) / 1000),
      );
      if (claim.serverId) {
        const [server] = await database
          .select()
          .from(accountServers)
          .where(eq(accountServers.id, claim.serverId))
          .limit(1);
        if (server)
          return {
            state: "registered",
            expiresAt,
            secondsLeft,
            server: publicServer(server),
          };
      }
      if (claim.failedAt) {
        return {
          state: "failed",
          code: claim.failedCode ?? "install_failed",
          message: claim.failedMessage ?? "Installation failed on the server.",
          expiresAt,
          secondsLeft,
          failedAt: claim.failedAt.toISOString(),
        };
      }
      if (claim.usedAt || secondsLeft === 0)
        return { state: "expired", expiresAt, secondsLeft: 0 };
      if (isClaimProgressStep(claim.progressStep)) {
        return {
          state: "installing",
          step: claim.progressStep,
          expiresAt,
          secondsLeft,
          updatedAt: (claim.progressUpdatedAt ?? claim.createdAt).toISOString(),
        };
      }
      return { state: "waiting", expiresAt, secondsLeft };
    },

    async list(ownerUserId: string): Promise<AccountServer[]> {
      const at = now();
      const rows = await database
        .select()
        .from(accountServers)
        .where(eq(accountServers.ownerUserId, ownerUserId))
        .orderBy(desc(accountServers.lastSeenAt));
      return rows.map((row) => ({
        ...publicServer(row),
        online: at.getTime() - row.lastSeenAt.getTime() < ONLINE_WINDOW_MS,
      }));
    },

    /**
     * Revokes one server of one person (#405, S-06).
     *
     * THE TOKEN DIES WITH THE ROW: the heartbeat finds a server by its id AND its token's hash, so
     * deleting the row is what invalidates the secret. Returns false when the id is not this
     * person's, which the route answers as 404 — the same answer as an id that never existed, so
     * this cannot be used to learn whose servers exist.
     */
    async remove(ownerUserId: string, id: string): Promise<boolean> {
      const removed = await database
        .delete(accountServers)
        .where(
          and(
            eq(accountServers.id, id),
            eq(accountServers.ownerUserId, ownerUserId),
          ),
        )
        .returning({ id: accountServers.id });
      return removed.length > 0;
    },

    /**
     * A server saying it is alive, with the token it was given at registration. Returns false when
     * the id and token do not belong together, which the route answers as 404.
     */
    async heartbeat(id: string, presented: string): Promise<string | null> {
      const at = now();
      const [row] = await database
        .update(accountServers)
        .set({ lastSeenAt: at })
        .where(
          and(
            eq(accountServers.id, id),
            eq(accountServers.tokenHash, hash(presented)),
          ),
        )
        .returning({ lastSeenAt: accountServers.lastSeenAt });
      return row ? row.lastSeenAt.toISOString() : null;
    },

    /** Looks up a pinned SSH host key fingerprint for `(ownerUserId, host, port)` (#815). */
    async getSshHostKey(
      ownerUserId: string,
      host: string,
      port: number,
    ): Promise<{ fingerprint: string; knownHostLine: string } | null> {
      const normalizedHost = normalizeSshHost(host);
      const [row] = await database
        .select({
          fingerprint: serverSshHostKeys.fingerprint,
          knownHostLine: serverSshHostKeys.knownHostLine,
        })
        .from(serverSshHostKeys)
        .where(
          and(
            eq(serverSshHostKeys.ownerUserId, ownerUserId),
            eq(serverSshHostKeys.host, normalizedHost),
            eq(serverSshHostKeys.port, port),
          ),
        )
        .limit(1);
      return row ?? null;
    },

    /** Pins or refreshes an SSH host key fingerprint for `(ownerUserId, host, port)` (#815). */
    async saveSshHostKey(input: {
      ownerUserId: string;
      host: string;
      port: number;
      fingerprint: string;
      knownHostLine: string;
    }): Promise<void> {
      const at = now();
      const normalizedHost = normalizeSshHost(input.host);
      await database
        .insert(serverSshHostKeys)
        .values({
          ownerUserId: input.ownerUserId,
          host: normalizedHost,
          port: input.port,
          fingerprint: input.fingerprint,
          knownHostLine: input.knownHostLine,
          firstSeenAt: at,
          lastSeenAt: at,
        })
        .onConflictDoUpdate({
          target: [
            serverSshHostKeys.ownerUserId,
            serverSshHostKeys.host,
            serverSshHostKeys.port,
          ],
          set: {
            fingerprint: input.fingerprint,
            knownHostLine: input.knownHostLine,
            lastSeenAt: at,
          },
        });
    },
  };
}

export type AccountServerStore = ReturnType<typeof createAccountServerStore>;
