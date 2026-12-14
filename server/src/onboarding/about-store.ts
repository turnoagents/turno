import {
  type AboutSegment,
  type AboutUsage,
  EMPTY_ONBOARDING_ABOUT,
  type OnboardingAboutInput,
  type OnboardingAboutProfile,
} from "@openbot/shared/about-you";
import { and, eq, isNull, or } from "drizzle-orm";
import type { Database } from "../db/client";
import { onboardingProfile } from "../db/schema/profile";

export type OnboardingAboutStore = {
  read(userId: string): Promise<OnboardingAboutProfile>;
  save(
    userId: string,
    input: OnboardingAboutInput,
  ): Promise<OnboardingAboutProfile>;
  markCentralSynced(userId: string, at?: Date): Promise<void>;
  listUnsyncedInterest(): Promise<
    Array<{ userId: string; profile: OnboardingAboutProfile }>
  >;
};

function toProfile(
  row: typeof onboardingProfile.$inferSelect | undefined,
): OnboardingAboutProfile {
  if (!row) return { ...EMPTY_ONBOARDING_ABOUT };
  return {
    segment: (row.segment as AboutSegment | null) ?? null,
    usage: (row.usage as AboutUsage | null) ?? null,
    wantsBusiness: row.wantsBusiness === true,
    updatedAt: row.updatedAt.toISOString(),
    centralSyncedAt: row.centralSyncedAt
      ? row.centralSyncedAt.toISOString()
      : null,
  };
}

export function createOnboardingAboutStore(
  database: Database,
): OnboardingAboutStore {
  return {
    async read(userId) {
      const [row] = await database
        .select()
        .from(onboardingProfile)
        .where(eq(onboardingProfile.userId, userId))
        .limit(1);
      return toProfile(row);
    },
    async save(userId, input) {
      const current = await this.read(userId);
      const segment =
        input.segment !== undefined ? input.segment : current.segment;
      const usage = input.usage !== undefined ? input.usage : current.usage;
      const wantsBusiness =
        input.wantsBusiness !== undefined
          ? input.wantsBusiness
          : current.wantsBusiness;
      const now = new Date();
      const [saved] = await database
        .insert(onboardingProfile)
        .values({
          userId,
          segment,
          usage,
          wantsBusiness,
          centralSyncedAt: null,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: onboardingProfile.userId,
          set: {
            segment,
            usage,
            wantsBusiness,
            centralSyncedAt: null,
            updatedAt: now,
          },
        })
        .returning();
      return toProfile(saved);
    },
    async markCentralSynced(userId, at = new Date()) {
      await database
        .update(onboardingProfile)
        .set({ centralSyncedAt: at })
        .where(eq(onboardingProfile.userId, userId));
    },
    async listUnsyncedInterest() {
      const rows = await database
        .select()
        .from(onboardingProfile)
        .where(
          and(
            isNull(onboardingProfile.centralSyncedAt),
            or(
              eq(onboardingProfile.usage, "team"),
              eq(onboardingProfile.wantsBusiness, true),
            ),
          ),
        );
      return rows.map((row) => ({
        userId: row.userId,
        profile: toProfile(row),
      }));
    },
  };
}

/** In-memory implementation for unit tests and degraded deployments without Postgres. */
export function createMemoryOnboardingAboutStore(): OnboardingAboutStore {
  const rows = new Map<string, OnboardingAboutProfile>();
  return {
    async read(userId) {
      return rows.get(userId) ?? { ...EMPTY_ONBOARDING_ABOUT };
    },
    async save(userId, input) {
      const current = rows.get(userId) ?? { ...EMPTY_ONBOARDING_ABOUT };
      const next: OnboardingAboutProfile = {
        segment: input.segment !== undefined ? input.segment : current.segment,
        usage: input.usage !== undefined ? input.usage : current.usage,
        wantsBusiness:
          input.wantsBusiness !== undefined
            ? input.wantsBusiness
            : current.wantsBusiness,
        updatedAt: new Date().toISOString(),
        centralSyncedAt: null,
      };
      rows.set(userId, next);
      return next;
    },
    async markCentralSynced(userId, at = new Date()) {
      const current = rows.get(userId);
      if (!current) return;
      rows.set(userId, { ...current, centralSyncedAt: at.toISOString() });
    },
    async listUnsyncedInterest() {
      const pending: Array<{
        userId: string;
        profile: OnboardingAboutProfile;
      }> = [];
      for (const [userId, profile] of rows.entries()) {
        if (
          profile.centralSyncedAt === null &&
          (profile.usage === "team" || profile.wantsBusiness)
        ) {
          pending.push({ userId, profile });
        }
      }
      return pending;
    },
  };
}

export type CentralInterestForwarder = (payload: {
  email: string | null;
  segment: AboutSegment | null;
  usage: AboutUsage | null;
  wantsBusiness: boolean;
}) => Promise<boolean>;

/**
 * Sends a team/business interest signal to central (`POST /v1/interest`).
 *
 * Only invoked when `usage === "team"` or `wantsBusiness === true`. Network errors and non-2xx
 * responses are swallowed and return `false` so local onboarding entry is never blocked.
 */
export function createCentralInterestForwarder(options: {
  centralUrl?: string;
  token?: () => Promise<string | null> | string | null;
  fetchImpl?: typeof fetch;
}): CentralInterestForwarder {
  const fetchImpl = options.fetchImpl ?? fetch;
  return async (payload) => {
    if (payload.usage !== "team" && !payload.wantsBusiness) return false;
    const base = options.centralUrl?.trim();
    if (!base) return false;
    try {
      const token = await options.token?.();
      const url = `${base.replace(/\/$/, "")}/v1/interest`;
      const response = await fetchImpl(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(payload),
      });
      return response.ok;
    } catch {
      return false;
    }
  };
}
