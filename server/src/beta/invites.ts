import { createHash, randomBytes } from "node:crypto";
import { and, desc, eq, gt, isNull } from "drizzle-orm";
import type { Database } from "../db/client";
import { betaInvites } from "../db/schema";

/** The most addresses one request may add; enough for a pasted list, small enough to answer. */
export const MAX_BETA_INVITES_PER_REQUEST = 100;
/** A waitlist invitation link is good for a week, the same window the People invitation uses. */
export const BETA_INVITE_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_NOTE_LENGTH = 500;
const MAX_INVITED_BY_LENGTH = 200;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type BetaInvite = {
  email: string;
  invitedBy: string;
  note: string | null;
  tokenExpiresAt: Date | null;
  usedAt: Date | null;
  createdAt: Date;
};

export type BetaInviteToken = {
  email: string;
  expiresAt: Date;
};

export type BetaInviteStore = {
  /** Whether an address may create an account, compared case-insensitively. */
  isInvited: (email: string) => Promise<boolean>;
  /** One guest-list row, for the admin's resend. Null when the address is not on the list. */
  find: (email: string) => Promise<BetaInvite | null>;
  list: () => Promise<BetaInvite[]>;
  /**
   * Adds the valid addresses that are not there yet. Invalid ones are reported, never written; an
   * address already invited stays as it was, with the name and note of whoever invited it first.
   */
  addMany: (
    invitedBy: string,
    emails: readonly string[],
    note?: string,
  ) => Promise<{ added: string[]; existing: string[]; invalid: string[] }>;
  remove: (email: string) => Promise<boolean>;
  /**
   * Gives one address a single-use signup token and returns it once. Only the hash is written; a
   * later read of the row cannot reconstruct the link. Reissuing replaces any previous token.
   */
  createTokenInvite: (input: {
    email: string;
    invitedBy: string;
    note?: string;
    ttlMs?: number;
  }) => Promise<{ token: string; email: string; expiresAt: Date }>;
  /** Reads a token without consuming it, for the sign-up screen's prefill and validation. */
  checkToken: (token: string) => Promise<BetaInviteToken | null>;
  /** Reads a token only when it belongs to this address. */
  checkTokenForEmail: (
    token: string,
    email: string,
  ) => Promise<BetaInviteToken | null>;
  /** Burns a token after the account exists. Atomic: two requests cannot both use it. */
  consumeToken: (token: string, email: string) => Promise<boolean>;
};

/** One spelling for both sides: the guest list and the address a provider returns. */
export function normalizeBetaInviteEmail(value: unknown): string {
  return String(value ?? "")
    .trim()
    .toLowerCase();
}

export function isBetaInviteEmail(value: unknown): boolean {
  return EMAIL.test(normalizeBetaInviteEmail(value));
}

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function createBetaInviteStore(database: Database): BetaInviteStore {
  async function readToken(token: string): Promise<BetaInviteToken | null> {
    if (!token) return null;
    const [row] = await database
      .select({
        email: betaInvites.email,
        expiresAt: betaInvites.tokenExpiresAt,
        usedAt: betaInvites.usedAt,
      })
      .from(betaInvites)
      .where(eq(betaInvites.tokenHash, hashToken(token)))
      .limit(1);
    if (!row?.expiresAt || row.usedAt || row.expiresAt.getTime() <= Date.now())
      return null;
    return { email: row.email, expiresAt: row.expiresAt };
  }

  return {
    async isInvited(email) {
      const normalized = normalizeBetaInviteEmail(email);
      if (!normalized) return false;
      const [row] = await database
        .select({
          tokenExpiresAt: betaInvites.tokenExpiresAt,
          usedAt: betaInvites.usedAt,
        })
        .from(betaInvites)
        .where(eq(betaInvites.email, normalized))
        .limit(1);
      if (!row) return false;
      /*
       * THE LINK'S RULE IS THE LIST'S RULE (#448, CEO 24/11). This gate is asked only when an account
       * is about to be created, so somebody who already has one is not affected. An invitation that
       * was spent, or whose link ran out, does not create an account by any path: before this, Google
       * still did, because only the address was looked up. An address the administrator put on the
       * list by hand has no link, and stays invited until it is taken off.
       */
      if (row.usedAt) return false;
      return (
        row.tokenExpiresAt === null || row.tokenExpiresAt.getTime() > Date.now()
      );
    },

    async find(email) {
      const normalized = normalizeBetaInviteEmail(email);
      if (!normalized) return null;
      const [row] = await database
        .select({
          email: betaInvites.email,
          invitedBy: betaInvites.invitedBy,
          note: betaInvites.note,
          tokenExpiresAt: betaInvites.tokenExpiresAt,
          usedAt: betaInvites.usedAt,
          createdAt: betaInvites.createdAt,
        })
        .from(betaInvites)
        .where(eq(betaInvites.email, normalized))
        .limit(1);
      return row ?? null;
    },

    async list() {
      return database
        .select({
          email: betaInvites.email,
          invitedBy: betaInvites.invitedBy,
          note: betaInvites.note,
          tokenExpiresAt: betaInvites.tokenExpiresAt,
          usedAt: betaInvites.usedAt,
          createdAt: betaInvites.createdAt,
        })
        .from(betaInvites)
        .orderBy(desc(betaInvites.createdAt), betaInvites.email);
    },

    async addMany(invitedBy, emails, note) {
      const by = String(invitedBy ?? "")
        .trim()
        .slice(0, MAX_INVITED_BY_LENGTH);
      if (!by) throw new Error("invited_by_required");
      const normalized = [
        ...new Set(
          emails
            .map((email) => normalizeBetaInviteEmail(email))
            .filter(Boolean),
        ),
      ].slice(0, MAX_BETA_INVITES_PER_REQUEST);
      const invalid = normalized.filter((email) => !EMAIL.test(email));
      const valid = normalized.filter((email) => EMAIL.test(email));
      if (valid.length === 0) return { added: [], existing: [], invalid };

      const inserted = await database
        .insert(betaInvites)
        .values(
          valid.map((email) => ({
            email,
            invitedBy: by,
            note: note?.trim().slice(0, MAX_NOTE_LENGTH) || null,
          })),
        )
        .onConflictDoNothing({ target: betaInvites.email })
        .returning({ email: betaInvites.email });
      const added = inserted.map((row) => row.email);
      const addedSet = new Set(added);
      return {
        added,
        existing: valid.filter((email) => !addedSet.has(email)),
        invalid,
      };
    },

    async createTokenInvite(input) {
      const email = normalizeBetaInviteEmail(input.email);
      if (!EMAIL.test(email)) throw new Error("invalid_email");
      const by = String(input.invitedBy ?? "")
        .trim()
        .slice(0, MAX_INVITED_BY_LENGTH);
      if (!by) throw new Error("invited_by_required");
      const token = randomBytes(32).toString("base64url");
      const expiresAt = new Date(
        Date.now() + (input.ttlMs ?? BETA_INVITE_TOKEN_TTL_MS),
      );
      await database
        .insert(betaInvites)
        .values({
          email,
          invitedBy: by,
          note: input.note?.trim().slice(0, MAX_NOTE_LENGTH) || null,
          tokenHash: hashToken(token),
          tokenExpiresAt: expiresAt,
        })
        .onConflictDoUpdate({
          target: betaInvites.email,
          set: {
            invitedBy: by,
            note: input.note?.trim().slice(0, MAX_NOTE_LENGTH) || null,
            tokenHash: hashToken(token),
            tokenExpiresAt: expiresAt,
            usedAt: null,
          },
        });
      return { token, email, expiresAt };
    },

    checkToken: readToken,

    async checkTokenForEmail(token, email) {
      const found = await readToken(token);
      if (!found) return null;
      return found.email === normalizeBetaInviteEmail(email) ? found : null;
    },

    async consumeToken(token, email) {
      const normalized = normalizeBetaInviteEmail(email);
      if (!token || !normalized) return false;
      const consumed = await database
        .update(betaInvites)
        .set({ usedAt: new Date() })
        .where(
          and(
            eq(betaInvites.email, normalized),
            eq(betaInvites.tokenHash, hashToken(token)),
            isNull(betaInvites.usedAt),
            gt(betaInvites.tokenExpiresAt, new Date()),
          ),
        )
        .returning({ email: betaInvites.email });
      return consumed.length > 0;
    },

    async remove(email) {
      const normalized = normalizeBetaInviteEmail(email);
      if (!normalized) return false;
      const removed = await database
        .delete(betaInvites)
        .where(eq(betaInvites.email, normalized))
        .returning({ email: betaInvites.email });
      return removed.length > 0;
    },
  };
}
