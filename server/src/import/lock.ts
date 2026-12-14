/**
 * The database lock that keeps two applies by the same administrator from running at once.
 *
 * A Set lived in one process; a second server replica, or a restart between requests, did not see
 * it. The row is the person's own `users.preferences`, updated conditionally: only the request
 * that changes the free/stale row wins the `UPDATE`, so the database is the arbiter. The timestamp
 * is cleared on every path; a process that dies leaves it stale after an hour.
 *
 * This is a transient key, not a preference the person set. It never reaches `/api/me`, because
 * `UserPreferences` does not declare it and the profile reader ignores unknown keys.
 */
import { sql } from "drizzle-orm";
import type { Database } from "../db/client";

/** An apply that has not finished after this is treated as a crashed one. */
export const IMPORT_LOCK_STALE_MINUTES = 60;

export async function acquireImportLock(
  database: Database,
  userId: string,
): Promise<boolean> {
  const rows = await database.execute(sql`
    UPDATE users
    SET preferences = jsonb_set(
          coalesce(preferences, '{}'::jsonb),
          '{importInProgressAt}',
          to_jsonb(now())
        ),
        updated_at = now()
    WHERE id = ${userId}
      AND (
        preferences->>'importInProgressAt' IS NULL
        OR (preferences->>'importInProgressAt')::timestamptz
             < now() - ${IMPORT_LOCK_STALE_MINUTES} * interval '1 minute'
      )
    RETURNING id
  `);
  return Array.isArray(rows) && rows.length > 0;
}

export async function releaseImportLock(
  database: Database,
  userId: string,
): Promise<void> {
  await database.execute(sql`
    UPDATE users
    SET preferences = coalesce(preferences, '{}'::jsonb) - 'importInProgressAt',
        updated_at = now()
    WHERE id = ${userId}
  `);
}
