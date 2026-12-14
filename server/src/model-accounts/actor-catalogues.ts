export const MAX_ACTOR_CATALOGUES = 200;

/**
 * The catalogues held per person, and the one way to forget one (#394, #456).
 *
 * WHY A MAP AT ALL. Building a person's catalogue asks the account pool, which spawns one process
 * per provider; the picker opening is the moment that cost lands on somebody waiting. So the
 * catalogue is built once per actor and reused, and the stale-while-revalidate cache inside it
 * expires on its own.
 *
 * WHY FORGETTING IS PART OF THE CONTRACT. "Reused" means a connected account can be invisible for as
 * long as the holding lasts: a person who has just signed a Claude plan in would keep reading the
 * answer from before, which on a deployment with no installation key says there is nothing to run.
 * That is the #456 complaint from the other side, so whoever changes an account says so here.
 *
 * A module of its own rather than a closure in `index.ts`: that file boots the whole server on
 * import, and a rule this easy to break is worth a test that does not need a deployment to run.
 */
export function createActorCatalogueHolding<T>(
  maxEntries: number = MAX_ACTOR_CATALOGUES,
) {
  const held = new Map<string, T>();
  return {
    /** The actor's catalogue, built by `build` only when there is none held. */
    get(actorId: string, build: () => T): T {
      const found = held.get(actorId);
      if (found !== undefined) {
        held.delete(actorId);
        held.set(actorId, found);
        return found;
      }
      const created = build();
      held.set(actorId, created);
      while (held.size > maxEntries) {
        const oldest = held.keys().next().value;
        if (oldest === undefined) break;
        held.delete(oldest);
      }
      return created;
    },
    /** Forget one person's catalogue: their next read builds again. */
    forget(actorId: string): void {
      held.delete(actorId);
    },
    /** Forget everybody's, for a change that is not one person's (a company account). */
    forgetAll(): void {
      held.clear();
    },
    /** How many are held, so a test can see the map do its job. */
    size(): number {
      return held.size;
    },
  };
}
