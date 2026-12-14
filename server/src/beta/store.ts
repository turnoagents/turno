import { eq, sql } from "drizzle-orm";
import type { Database } from "../db/client";
import { userBeta } from "../db/schema";

/**
 * The server's memory of the beta welcome dialog.
 *
 * The dialog is the app's; this only records that it was shown, once per person. A second mark
 * keeps the first timestamp, so "seen since" stays one answer and a reload cannot restamp it.
 */
export type BetaStore = {
  welcomeSeenAt(userId: string): Promise<string | null>;
  markWelcomeSeen(userId: string): Promise<string>;
};

export function createBetaStore(
  database: Pick<Database, "select" | "insert">,
): BetaStore {
  return {
    async welcomeSeenAt(userId) {
      const [row] = await database
        .select({ welcomeSeenAt: userBeta.welcomeSeenAt })
        .from(userBeta)
        .where(eq(userBeta.userId, userId))
        .limit(1);
      return row?.welcomeSeenAt ? row.welcomeSeenAt.toISOString() : null;
    },
    async markWelcomeSeen(userId) {
      const [row] = await database
        .insert(userBeta)
        .values({ userId, welcomeSeenAt: new Date() })
        .onConflictDoUpdate({
          target: userBeta.userId,
          set: {
            welcomeSeenAt: sql`coalesce(${userBeta.welcomeSeenAt}, now())`,
          },
        })
        .returning({ welcomeSeenAt: userBeta.welcomeSeenAt });
      return (row?.welcomeSeenAt ?? new Date()).toISOString();
    },
  };
}
