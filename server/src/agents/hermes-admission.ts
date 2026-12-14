import { randomUUID } from "node:crypto";
import { SQL } from "bun";
import { addressOf } from "../db/client";

/** Persistent admission fence for one company's Hermes. Unwired until all run paths use it. */
export function createHermesAdmission(
  databaseUrl: string,
  installation: string,
) {
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(installation))
    throw new Error("Invalid Hermes installation.");
  const sql = new SQL({ ...addressOf(databaseUrl), max: 8 });
  let ready: Promise<void> | undefined;
  const ensure = () => {
    ready ??= sql
      .begin(async (tx) => {
        // Concurrent first starts must not race on Postgres' table/type catalog creation.
        await tx`SELECT pg_advisory_xact_lock(hashtext('openbot.agent_hermes_admission.ddl'))`;
        await tx.unsafe(`CREATE TABLE IF NOT EXISTS agent_hermes_admission (
        installation text PRIMARY KEY,
        closed boolean NOT NULL DEFAULT false,
        owner text,
        disconnecting_since timestamptz,
        CHECK ((closed AND owner IS NOT NULL) OR (NOT closed AND owner IS NULL))
      )`);
        await tx`ALTER TABLE agent_hermes_admission ADD COLUMN IF NOT EXISTS disconnecting_since timestamptz`;
        await tx`INSERT INTO agent_hermes_admission (installation)
        VALUES (${installation}) ON CONFLICT DO NOTHING`;
      })
      .catch((error: unknown) => {
        ready = undefined;
        throw error;
      });
    return ready;
  };
  return {
    /** A transaction-scoped mutex serializes normal disconnect and boot recovery across replicas. */
    async withExclusive<T>(act: () => Promise<T>): Promise<T> {
      await ensure();
      return sql.begin(async (tx) => {
        const lockKey = `openbot.hermes.disconnect:${installation}`;
        const rows =
          await tx`SELECT pg_try_advisory_xact_lock(hashtextextended(${lockKey}, 0)) AS locked`;
        if (rows[0]?.locked !== true)
          throw new Error("Model account is already being disconnected.");
        return await act();
      }) as Promise<T>;
    },
    /** Hold the shared row lock across the actual, bounded act—not just the initial check. */
    async withAdmission<T>(act: () => Promise<T>): Promise<T> {
      await ensure();
      return sql.begin(async (tx) => {
        const rows = await tx`SELECT closed FROM agent_hermes_admission
          WHERE installation = ${installation} FOR SHARE`;
        if (rows[0]?.closed !== false)
          throw new Error("Model account is being disconnected.");
        return await act();
      }) as Promise<T>;
    },
    /** Acquires the exclusive row lock and waits for earlier admitted actions to finish. */
    async closeAdmission(): Promise<string> {
      await ensure();
      const owner = randomUUID();
      const rows = await sql`UPDATE agent_hermes_admission
        SET closed = true, owner = ${owner}, disconnecting_since = now()
        WHERE installation = ${installation} AND closed = false
        RETURNING owner`;
      if (!rows[0])
        throw new Error("Model account is already being disconnected.");
      return owner;
    },
    /** A stale or concurrent logout cannot reopen another logout's persistent fence. */
    async openAdmission(owner: string): Promise<void> {
      await ensure();
      const rows = await sql`UPDATE agent_hermes_admission
        SET closed = false, owner = NULL, disconnecting_since = NULL
        WHERE installation = ${installation} AND closed = true AND owner = ${owner}
        RETURNING installation`;
      if (!rows[0])
        throw new Error("The admission fence is not owned by this operation.");
    },
    /** Read-only recovery information; a closed fence never opens merely because time passed. */
    async state(): Promise<{
      state: "open" | "disconnecting";
      since: string | null;
    }> {
      await ensure();
      const rows =
        await sql`SELECT closed, disconnecting_since FROM agent_hermes_admission
        WHERE installation = ${installation}`;
      const row = rows[0];
      if (!row) throw new Error("Admission state is unavailable.");
      return {
        state: row.closed ? "disconnecting" : "open",
        since: row.disconnecting_since
          ? new Date(row.disconnecting_since).toISOString()
          : null,
      };
    },
    /** Execute an idempotent forward-only repair while keeping admission closed on failure. */
    async recoverDisconnecting(
      finish: (owner: string) => Promise<void>,
    ): Promise<boolean> {
      await ensure();
      return this.withExclusive(async () => {
        const rows = await sql`SELECT closed, owner FROM agent_hermes_admission
          WHERE installation = ${installation}`;
        const row = rows[0];
        if (!row) throw new Error("Admission state is unavailable.");
        if (!row.closed) return false;
        if (typeof row.owner !== "string" || !row.owner)
          throw new Error("The admission fence has no owner.");
        await finish(row.owner);
        await this.openAdmission(row.owner);
        return true;
      });
    },
    async close(): Promise<void> {
      await sql.close();
    },
  };
}
