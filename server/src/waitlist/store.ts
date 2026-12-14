import { createHash, randomBytes } from "node:crypto";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import type { Database } from "../db/client";
import { waitlistEntries, waitlistTokens } from "../db/schema";

export type WaitlistInput = {
  origin: string;
  email: string | null;
  company: string | null;
  name: string | null;
  contact: string | null;
  size: string | null;
  routine: string | null;
  whereRuns: string | null;
  /** `pt-BR`, `en`, or null when the form did not ask. */
  locale: string | null;
  /** The campaign the site sent with the first step; null when it sent none (#615). */
  utmSource?: string | null;
  utmMedium?: string | null;
  utmCampaign?: string | null;
  utmContent?: string | null;
};

/** What the optional second step may add. Every field is optional (#615). */
export type WaitlistProfileInput = {
  profile: string | null;
  area: string | null;
  objectives: string[] | null;
  aiTools: string[] | null;
  channel: string | null;
  note: string | null;
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  utmContent: string | null;
};

/** The filters the admin list takes. Absent or null means every row. */
export type WaitlistFilters = {
  profile?: string | null;
  area?: string | null;
  channel?: string | null;
  /** Part of a `utm_content`, matched case-insensitively (#615). */
  utmContent?: string | null;
};

/** How long the single-use link that completes an entry stays good. */
export const WAITLIST_TOKEN_TTL_MS = 30 * 60_000;

/** The SHA-256 of a token, hex. Only this reaches the table. */
export function waitlistTokenHash(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/**
 * A fresh token: 32 random bytes, URL-safe, so it survives a query string and a link.
 *
 * Base64url of 32 bytes is 43 characters and 256 bits of entropy; guessing one is not a thing a
 * rate limit has to be sized for, but the route still spends the caller's quota on every attempt.
 */
export function newWaitlistToken(): string {
  return randomBytes(32).toString("base64url");
}

export type WaitlistStore = ReturnType<typeof createWaitlistStore>;

export function createWaitlistStore(database: Database) {
  return {
    async create(input: WaitlistInput): Promise<{ id: string }> {
      // One spelling for the address, so the repeated submission from the same form finds the
      // row instead of adding a second one. Forms without an address (the full trial form) skip
      // the lookup and always insert.
      const email = input.email?.trim().toLowerCase() || null;
      if (email) {
        const [existing] = await database
          .select({ id: waitlistEntries.id })
          .from(waitlistEntries)
          .where(
            and(
              eq(waitlistEntries.origin, input.origin),
              eq(waitlistEntries.email, email),
            ),
          )
          .limit(1);
        if (existing) {
          /*
           * A SECOND SUBMISSION OF THE SAME ADDRESS IS THE SAME PERSON (#615). The row it finds
           * may already have a profile, and this step never clears one; the campaign it carries now
           * is the most recent, which is what the admin screen reads.
           */
          if (
            input.utmSource != null ||
            input.utmMedium != null ||
            input.utmCampaign != null ||
            input.utmContent != null
          ) {
            await database
              .update(waitlistEntries)
              .set({
                utmSource: input.utmSource ?? null,
                utmMedium: input.utmMedium ?? null,
                utmCampaign: input.utmCampaign ?? null,
                utmContent: input.utmContent ?? null,
              })
              .where(eq(waitlistEntries.id, existing.id));
          }
          return existing;
        }
      }
      const [row] = await database
        .insert(waitlistEntries)
        .values({
          origin: input.origin,
          email,
          company: input.company,
          name: input.name,
          contact: input.contact,
          size: input.size,
          routine: input.routine,
          whereRuns: input.whereRuns,
          locale: input.locale,
          utmSource: input.utmSource ?? null,
          utmMedium: input.utmMedium ?? null,
          utmCampaign: input.utmCampaign ?? null,
          utmContent: input.utmContent ?? null,
        })
        .returning({ id: waitlistEntries.id });
      if (!row) throw new Error("waitlist insert returned no row");
      return row;
    },

    /**
     * A single-use link for one entry: the token in the answer, its hash in the table (#615).
     *
     * A fresh token every time the first step runs, even for an address already on the list:
     * issuing is cheap, and the newest link is the one the person just asked for. The older rows
     * keep their own tokens until they expire or are used.
     */
    async issueProfileToken(
      entryId: string,
      options: { ttlMs?: number; now?: number } = {},
    ): Promise<{ token: string; expiresAt: Date }> {
      const now = options.now ?? Date.now();
      const expiresAt = new Date(
        now + (options.ttlMs ?? WAITLIST_TOKEN_TTL_MS),
      );
      const token = newWaitlistToken();
      await database.insert(waitlistTokens).values({
        tokenHash: waitlistTokenHash(token),
        entryId,
        expiresAt,
      });
      return { token, expiresAt };
    },

    /**
     * Use a token once, and write what the second step answered (#615).
     *
     * ONE STATEMENT DECIDES WHO MAY WRITE. The token is spent with an `UPDATE … WHERE used_at IS
     * NULL AND expires_at > now() RETURNING entry_id`, inside the same transaction as the profile
     * write, so two requests with the same link cannot both complete an entry: the second finds
     * nothing and writes nothing. Every refusal — unknown, spent, expired — is the same `null`, so
     * the caller cannot learn which one it was.
     *
     * The email is never consulted: a token names its entry, and no other field of the request can.
     */
    async completeProfile(
      token: string,
      input: WaitlistProfileInput,
    ): Promise<{ entryId: string } | null> {
      const tokenHash = waitlistTokenHash(token);
      return database.transaction(async (tx) => {
        const [spent] = await tx
          .update(waitlistTokens)
          .set({ usedAt: sql`now()` })
          .where(
            and(
              eq(waitlistTokens.tokenHash, tokenHash),
              isNull(waitlistTokens.usedAt),
              sql`${waitlistTokens.expiresAt} > now()`,
            ),
          )
          .returning({ entryId: waitlistTokens.entryId });
        if (!spent) return null;
        /*
         * THE CAMPAIGN IS NOT CLEARED BY A STEP THAT DOES NOT SEND IT. The site carries the UTMs on
         * both steps, but a page that forgets one, or a request made by hand, must not erase what
         * the first step recorded: a null here means "not sent", never "unset it".
         */
        await tx
          .update(waitlistEntries)
          .set({
            profile: input.profile,
            area: input.area,
            objectives: input.objectives,
            aiTools: input.aiTools,
            channel: input.channel,
            note: input.note,
            ...(input.utmSource !== null ? { utmSource: input.utmSource } : {}),
            ...(input.utmMedium !== null ? { utmMedium: input.utmMedium } : {}),
            ...(input.utmCampaign !== null
              ? { utmCampaign: input.utmCampaign }
              : {}),
            ...(input.utmContent !== null
              ? { utmContent: input.utmContent }
              : {}),
            completedAt: sql`now()`,
          })
          .where(eq(waitlistEntries.id, spent.entryId));
        return { entryId: spent.entryId };
      });
    },

    /**
     * The admin read: newest first, bounded, filtered (#615).
     *
     * A filter is applied only with a value; the screen sends none until the person chooses one.
     * The filters are slugs from the closed lists, already checked by the route.
     */
    async list(limit = 200, filters: WaitlistFilters = {}) {
      const where = [
        filters.profile
          ? eq(waitlistEntries.profile, filters.profile)
          : undefined,
        filters.area ? eq(waitlistEntries.area, filters.area) : undefined,
        filters.channel
          ? eq(waitlistEntries.channel, filters.channel)
          : undefined,
        /*
         * A post id, typed by the person reading the list: part of a value, never case-sensitive,
         * and its own wildcards are taken literally — typing "50%" finds that text, not everything.
         */
        filters.utmContent
          ? sql`${waitlistEntries.utmContent} ILIKE ${`%${filters.utmContent.replace(/[%_\\]/g, "\\$&")}%`}`
          : undefined,
      ].filter((clause) => clause !== undefined);
      return database
        .select()
        .from(waitlistEntries)
        .where(where.length > 0 ? and(...where) : undefined)
        .orderBy(desc(waitlistEntries.createdAt))
        .limit(Math.min(Math.max(limit, 1), 500));
    },

    /** The newest entry for an address, for the admin resending its invitation. */
    async findByEmail(email: string) {
      const normalized = email.trim().toLowerCase();
      if (!normalized) return null;
      const [row] = await database
        .select()
        .from(waitlistEntries)
        .where(eq(waitlistEntries.email, normalized))
        .orderBy(desc(waitlistEntries.createdAt))
        .limit(1);
      return row ?? null;
    },

    /** One entry, for an administrator approving it into a beta invitation. */
    async find(id: string) {
      const [row] = await database
        .select()
        .from(waitlistEntries)
        .where(eq(waitlistEntries.id, id))
        .limit(1);
      return row ?? null;
    },
  };
}
