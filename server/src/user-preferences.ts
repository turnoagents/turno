import {
  DEFAULT_USER_PREFERENCES,
  type UserPreferences,
} from "@openbot/shared/user-preferences";
import { and, eq, sql } from "drizzle-orm";
import type { Database } from "./db/client";
import { users } from "./db/schema";

/*
 * What is stored, over the defaults.
 *
 * A row saved by a build that still carried the look's key keeps it: `skin` is not a field any more,
 * so spreading the stored object does not bring it back, and nothing reads it. An account that had
 * one is read as the app's one look, which is what it draws anyway.
 */
function withDefaults(stored: Partial<UserPreferences>): UserPreferences {
  /*
   * `skin` is the legacy key: a row saved by an older build still carries it, and spreading the
   * stored object would put it back on every read even though the type no longer has it. Only that
   * key is dropped; the optional runtime keys the type keeps (the starter tour) stay.
   */
  const { skin: _skin, ...kept } = stored as Partial<UserPreferences> & {
    skin?: unknown;
  };
  return { ...DEFAULT_USER_PREFERENCES, ...kept };
}

export type UserPreferencesStore = {
  claimStarterTour: (userId: string, channelId: string) => Promise<void>;
  read: (userId: string) => Promise<UserPreferences>;
  patch: (
    userId: string,
    preferences: Partial<UserPreferences>,
  ) => Promise<UserPreferences>;
};

export function createUserPreferencesStore(
  database: Database,
): UserPreferencesStore {
  return {
    async claimStarterTour(userId, channelId) {
      // PostgreSQL rechecks the condition after a concurrent row update. Only one
      // new conversation can win, even across server processes; merge keeps other preferences.
      await database
        .update(users)
        .set({
          preferences: sql`${users.preferences} || ${{ starterTourChannelId: channelId }}::jsonb`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(users.id, userId),
            sql`NOT (${users.preferences} ? 'starterTourChannelId')`,
          ),
        );
    },
    async read(userId) {
      const [user] = await database
        .select({ preferences: users.preferences })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);
      if (!user) throw new Error("User preferences could not be found.");
      return withDefaults(user.preferences);
    },
    async patch(userId, preferences) {
      const [user] = await database
        .update(users)
        .set({
          // Merge in Postgres so simultaneous updates to different preferences are preserved.
          preferences: sql`${users.preferences} || ${preferences}::jsonb`,
          updatedAt: new Date(),
        })
        .where(eq(users.id, userId))
        .returning({ preferences: users.preferences });
      if (!user) throw new Error("User preferences could not be saved.");
      return withDefaults(user.preferences);
    },
  };
}
