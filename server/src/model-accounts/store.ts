import { and, asc, eq, isNull } from "drizzle-orm";
import type { Database } from "../db/client";
import {
  type AccountStrategy,
  modelAccountStrategies,
  modelAccounts,
} from "../db/schema";
import type { Scope } from "./pool";

/** The key the unique index uses; a company is one scope, a person is one per id. */
function scopeKey(scope: Scope) {
  return scope.kind === "company" ? "company" : `person:${scope.userId}`;
}

export function createModelAccountStore(database: Database) {
  const owner = (scope: Scope) =>
    scope.kind === "company"
      ? and(
          eq(modelAccounts.ownerType, "company"),
          isNull(modelAccounts.ownerUserId),
        )
      : and(
          eq(modelAccounts.ownerType, "person"),
          eq(modelAccounts.ownerUserId, scope.userId),
        );
  return {
    /** Every scope that has at least one account, for the background model-listing refresh. */
    async scopes(): Promise<Scope[]> {
      const rows = await database
        .select({
          ownerType: modelAccounts.ownerType,
          ownerUserId: modelAccounts.ownerUserId,
        })
        .from(modelAccounts)
        .groupBy(modelAccounts.ownerType, modelAccounts.ownerUserId);
      return rows.map((row) =>
        row.ownerType === "company"
          ? { kind: "company" as const }
          : { kind: "person" as const, userId: row.ownerUserId ?? "" },
      );
    },
    /**
     * The strategies this scope chose, by provider.
     *
     * An absent provider is NOT `fill_first`: it is "not chosen", and the route reports it as null.
     * The pool's own default is what makes it behave as fill_first at run time.
     */
    async strategies(scope: Scope): Promise<Map<string, AccountStrategy>> {
      const rows = await database
        .select({
          provider: modelAccountStrategies.provider,
          strategy: modelAccountStrategies.strategy,
        })
        .from(modelAccountStrategies)
        .where(eq(modelAccountStrategies.scopeKey, scopeKey(scope)));
      return new Map(rows.map((row) => [row.provider, row.strategy]));
    },
    /** Record an explicit choice for one provider's pool, replacing a previous one. */
    async setStrategy(
      scope: Scope,
      provider: string,
      strategy: AccountStrategy,
    ) {
      const [item] = await database
        .insert(modelAccountStrategies)
        .values({
          scopeKey: scopeKey(scope),
          ownerUserId: scope.kind === "person" ? scope.userId : null,
          provider,
          strategy,
        })
        .onConflictDoUpdate({
          target: [
            modelAccountStrategies.scopeKey,
            modelAccountStrategies.provider,
          ],
          set: { strategy, updatedAt: new Date() },
        })
        .returning();
      if (!item) throw new Error("account_strategy_save_failed");
      return item;
    },
    async list(scope: Scope) {
      return database
        .select()
        .from(modelAccounts)
        .where(owner(scope))
        .orderBy(
          asc(modelAccounts.provider),
          asc(modelAccounts.priority),
          asc(modelAccounts.createdAt),
        );
    },
    async get(scope: Scope, id: string) {
      const [item] = await database
        .select()
        .from(modelAccounts)
        .where(and(owner(scope), eq(modelAccounts.id, id)))
        .limit(1);
      return item ?? null;
    },
    async create(
      scope: Scope,
      input: {
        provider: string;
        label: string;
        poolEntryId: string;
        priority: number;
        kind?: "api_key" | "subscription";
        accountIdentifier?: string | null;
      },
    ) {
      const [item] = await database
        .insert(modelAccounts)
        .values({
          ownerType: scope.kind,
          ownerUserId: scope.kind === "person" ? scope.userId : null,
          status: "ok",
          ...input,
          kind: input.kind ?? "api_key",
        })
        .returning();
      if (!item) throw new Error("account_metadata_save_failed");
      return item;
    },
    async remove(scope: Scope, id: string) {
      return database
        .delete(modelAccounts)
        .where(and(owner(scope), eq(modelAccounts.id, id)))
        .returning();
    },
    /**
     * The account's name, and nothing else.
     *
     * Its own method rather than a field on `update`: `update` writes what the pool says about an
     * account on every listing, and a rename carried through it would be overwritten by the next
     * read. The name belongs to the person; the pool never sends one.
     */
    async rename(scope: Scope, id: string, label: string) {
      const [item] = await database
        .update(modelAccounts)
        .set({ label })
        .where(and(owner(scope), eq(modelAccounts.id, id)))
        .returning();
      return item ?? null;
    },
    async update(
      scope: Scope,
      id: string,
      data: {
        priority?: number;
        status?: string;
        lastError?: string | null;
        enabled?: boolean;
        appealUrl?: string | null;
      },
    ) {
      return database
        .update(modelAccounts)
        .set(data)
        .where(and(owner(scope), eq(modelAccounts.id, id)))
        .returning();
    },
    /** Toggle an account on or off without deleting its row or credential (#715). */
    async setEnabled(scope: Scope, id: string, enabled: boolean) {
      const [item] = await database
        .update(modelAccounts)
        .set({ enabled })
        .where(and(owner(scope), eq(modelAccounts.id, id)))
        .returning();
      return item ?? null;
    },
    /**
     * Point an account at a new pool entry: the same plan authorized again. The row (its name, its
     * place in the queue, the Bots that use it) stays; only the credential it reads is the new one.
     */
    async replacePoolEntry(scope: Scope, id: string, poolEntryId: string) {
      return database
        .update(modelAccounts)
        .set({ poolEntryId, status: "ok", lastError: null })
        .where(and(owner(scope), eq(modelAccounts.id, id)))
        .returning();
    },
    /** Keep only the last plan-quota answer for the account, and when it was read. */
    async setQuota(
      scope: Scope,
      id: string,
      quota: { snapshot: Record<string, unknown>; fetchedAt: Date },
    ) {
      return database
        .update(modelAccounts)
        .set({
          quotaSnapshot: quota.snapshot,
          quotaFetchedAt: quota.fetchedAt,
        })
        .where(and(owner(scope), eq(modelAccounts.id, id)))
        .returning();
    },
    /**
     * Forget the last plan-quota answer: the account was reconnected and the new credential may
     * belong to another plan. Keeping the old windows would show the previous login's usage
     * until the freshness window expired (#559).
     */
    async clearQuota(scope: Scope, id: string) {
      return database
        .update(modelAccounts)
        .set({ quotaSnapshot: null, quotaFetchedAt: null })
        .where(and(owner(scope), eq(modelAccounts.id, id)))
        .returning();
    },
  };
}
export type ModelAccountStore = ReturnType<typeof createModelAccountStore>;
