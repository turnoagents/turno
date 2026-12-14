import { eq, sql } from "drizzle-orm";
import type { Database } from "../db/client";
import { users } from "../db/schema";

/**
 * Where one person is in first-run onboarding.
 *
 * A null `completedAt` is what gates the app into /onboarding. `step` is the step somebody was last
 * on, written on every move, so arriving at /onboarding without `?step=` opens it again. The number
 * is the app's: each step has one of its own (`STEP_NUMBER` in `routes/_authed/onboarding.tsx`),
 * never its position in the list, which changes with who is reading. 0 is "not started".
 */
export type OnboardingStatus = {
  step: number;
  completedAt: string | null;
  /**
   * When the person saw the first-run celebration (#504). Absent on a server that predates it,
   * which reads as "not seen"; the client only celebrates on a live completion event, so an older
   * account does not get the pop-up just because the field is missing.
   */
  celebratedAt?: string | null;
};

export type OnboardingStore = {
  status: (userId: string) => Promise<OnboardingStatus>;
  setStep: (userId: string, step: number) => Promise<void>;
  complete: (userId: string) => Promise<void>;
  celebrate: (userId: string) => Promise<void>;
};

export function createOnboardingStore(database: Database): OnboardingStore {
  return {
    async status(userId) {
      const [row] = await database
        .select({
          step: users.onboardingStep,
          completedAt: users.onboardingCompletedAt,
          celebratedAt: users.onboardingCelebratedAt,
        })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);

      /*
       * No row reads as not started rather than as an error. It should not happen — a session
       * cannot outlive its users row (the foreign key cascades) and the single-user actor's row is
       * seeded at startup — but a guard that throws here would take /api/me down with it.
       */
      return {
        step: row?.step ?? 0,
        completedAt: row?.completedAt ? row.completedAt.toISOString() : null,
        celebratedAt: row?.celebratedAt ? row.celebratedAt.toISOString() : null,
      };
    },

    async setStep(userId, step) {
      await database
        .update(users)
        .set({ onboardingStep: step, updatedAt: new Date() })
        .where(eq(users.id, userId));
    },

    async complete(userId) {
      await database
        .update(users)
        .set({
          // Idempotent: finishing again keeps the first timestamp, so "when did they onboard"
          // stays one answer.
          onboardingCompletedAt: sql`coalesce(${users.onboardingCompletedAt}, now())`,
          updatedAt: new Date(),
        })
        .where(eq(users.id, userId));
    },

    async celebrate(userId) {
      await database
        .update(users)
        .set({
          // The first sight wins, like completion: the pop-up is shown once.
          onboardingCelebratedAt: sql`coalesce(${users.onboardingCelebratedAt}, now())`,
          updatedAt: new Date(),
        })
        .where(eq(users.id, userId));
    },
  };
}
