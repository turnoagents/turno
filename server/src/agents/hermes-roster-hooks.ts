/**
 * Keeps a Hermes profile in step with its Bot as the Bot is created, duplicated or deleted, so no
 * deployment needs a list of Bots to name. The hook runs after the store has committed; a failure
 * is logged and never fails the request, because the boot sync and the first run write what is missing.
 */
import type { AgentProfileStore } from "./profile-store";

export type HermesRosterHooks = {
  /** Writes the profile of this Bot. Idempotent: a profile already there is refreshed, not duplicated. */
  ensure(agentId: string): Promise<void>;
  /** Removes the profile of this Bot after it is deleted. */
  remove(agentId: string): Promise<void>;
  log?: (line: Record<string, unknown>) => void;
};

export function withHermesRosterHooks(
  store: AgentProfileStore,
  hooks: HermesRosterHooks,
): AgentProfileStore {
  const log = hooks.log ?? ((line) => console.error(JSON.stringify(line)));
  const attempt = async (
    type: string,
    agentId: string,
    work: () => Promise<void>,
  ) => {
    try {
      await work();
    } catch (error) {
      log({
        type: `hermes-profile-${type}-failed`,
        agentId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };
  return {
    ...store,
    async create(actor, input) {
      const created = await store.create(actor, input);
      await attempt("ensure", created.id, () => hooks.ensure(created.id));
      return created;
    },
    async duplicate(actor, id) {
      const copy = await store.duplicate(actor, id);
      await attempt("ensure", copy.id, () => hooks.ensure(copy.id));
      return copy;
    },
    async softDelete(actor, id) {
      await store.softDelete(actor, id);
      await attempt("remove", id, () => hooks.remove(id));
    },
  };
}
