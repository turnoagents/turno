import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { ENTERPRISE_TOPIC } from "./admin/settings-store";
import type { Database } from "./db/client";
import { enterpriseSettings } from "./db/schema/admin";
import { peopleInvitations, revokedAccess, users } from "./db/schema/core";
import type { Edition } from "./edition";

/**
 * What would be lost on a switch to Solo: the people who can still sign in and the invitations that
 * can still be accepted. Solo has no screen for either, so the switch waits until both are gone.
 */
export type SoloBlockers = {
  /** Active people, the administrator included: a person is active while their address is not revoked. */
  activePeople(): Promise<number>;
  /** Invitations not yet accepted and not yet expired. An expired one can no longer be used. */
  openInvitations(): Promise<number>;
};

export function createSoloBlockers(database: Database): SoloBlockers {
  return {
    async activePeople() {
      const [row] = await database
        .select({ value: sql<number>`count(*)::int` })
        .from(users)
        .where(
          sql`not exists (select 1 from ${revokedAccess} where ${revokedAccess.email} = lower(${users.email}))`,
        );
      return row?.value ?? 0;
    },
    async openInvitations() {
      const [row] = await database
        .select({ value: sql<number>`count(*)::int` })
        .from(peopleInvitations)
        .where(
          and(
            isNull(peopleInvitations.acceptedAt),
            gt(peopleInvitations.expiresAt, sql`now()`),
          ),
        );
      return row?.value ?? 0;
    },
  };
}

/** Workspace mode is independent of runtime mode and of the desktop edition. */
export type WorkspaceMode = "solo" | "company";
export type WorkspaceModeStore = ReturnType<typeof createWorkspaceModeStore>;

/** Product availability; personal desktop retains its existing edition policy separately. */
export const WORKSPACE_CAPABILITIES = {
  memory: { solo: true, company: true },
  learning: { solo: true, company: true },
  routines: { solo: true, company: true },
  knowledge: { solo: true, company: true },
  connections: { solo: true, company: true },
  personalMessaging: { solo: true, company: true },
  audit: { solo: true, company: true },
  people: { solo: false, company: true },
  groupPermissions: { solo: false, company: true },
  companyModelAccounts: { solo: false, company: true },
  customerMessaging: { solo: false, company: true },
  slackTeams: { solo: false, company: true },
  sso: { solo: false, company: true },
} as const;
const KEY = "workspace_mode";

export function createWorkspaceModeStore(database: Database, edition: Edition) {
  return {
    async get(): Promise<WorkspaceMode> {
      if (edition === "personal") return "solo";
      const [row] = await database
        .select({ value: enterpriseSettings.value })
        .from(enterpriseSettings)
        .where(eq(enterpriseSettings.key, KEY));
      if (!row) return "company"; // Preserve existing installations until the first explicit choice.
      const value = (row.value as { value?: unknown }).value;
      if (value !== "solo" && value !== "company")
        throw new Error("Invalid workspace mode.");
      return value;
    },
    async set(value: WorkspaceMode, actorId: string): Promise<void> {
      if (edition === "personal") {
        if (value !== "solo")
          throw new Error(
            "The personal desktop edition cannot switch to company mode.",
          );
        return;
      }
      await database.transaction(async (transaction) => {
        await transaction
          .insert(enterpriseSettings)
          .values({
            key: KEY,
            value: { value },
            updatedBy: actorId,
            updatedAt: new Date(),
          })
          .onConflictDoUpdate({
            target: enterpriseSettings.key,
            set: {
              value: { value },
              updatedBy: actorId,
              updatedAt: new Date(),
            },
          });
        await transaction.execute(
          sql`select pg_notify(${ENTERPRISE_TOPIC}, '')`,
        );
      });
    },
  };
}
