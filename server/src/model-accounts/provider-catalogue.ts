import type { Scope } from "./pool";

/** One provider as the helper publishes it: what Settings → AI lists and links to. */
export type CatalogueProvider = {
  id: string;
  label: string;
  keyUrl: string | null;
};

/**
 * The provider list, fetched once per process because it is the same for everyone and barely changes.
 *
 * WHY IT IS WORTH CACHING. `pool.invoke(scope, "openrouter", "providers")` stops everything and
 * starts the Hermes helper as a subprocess (`Bun.spawn`) just to read `canonical_registry_rows()`.
 * That list is fixed by the Hermes version in the image: it does not depend on the person, the
 * account, the network or the time. It cost ~3 s (`Server-Timing: app;dur=2957`) on every open of
 * Settings → AI, and the answer a minute later would have been identical.
 *
 * THE PROMISE IS CACHED, NOT THE VALUE. Two requests arriving together share one spawn instead of
 * queueing two. A REJECTION IS NOT CACHED: a helper that failed once — runtime not mounted, timeout,
 * transient filesystem error — must be tried again on the next request, or one bad minute would pin
 * the provider list as broken until restart.
 *
 * The scope belongs to the CALLER: the helper is invoked in the scope of whoever asked first, and
 * the answer it returns is the canonical catalogue, which carries no person's data. That is what
 * makes sharing correct rather than convenient.
 */
export type ProviderCatalogue = (
  scope: Scope,
) => Promise<{ providers: CatalogueProvider[] }>;

/** The pool surface this needs, so a test can supply one without the whole pool. */
export type ProviderCataloguePool = {
  invoke: (
    scope: Scope,
    provider: string,
    operation: "providers",
    body: object,
  ) => Promise<unknown>;
};

/**
 * A catalogue over one pool, cached for the life of the process.
 *
 * `warm()` is exposed for the boot path: the first click of the day should not pay the spawn either.
 * It never throws — a deployment whose helper is not ready at boot must still start, and the request
 * path is where a failure is reported with a message somebody can act on.
 */
export function createProviderCatalogue(
  pool: ProviderCataloguePool,
): ProviderCatalogue & { warm: (scope: Scope) => Promise<void> } {
  let cached: Promise<{ providers: CatalogueProvider[] }> | undefined;

  const load = (scope: Scope): Promise<{ providers: CatalogueProvider[] }> => {
    const started = pool
      .invoke(scope, "openrouter", "providers", {})
      .then((result) => result as { providers: CatalogueProvider[] });
    cached = started;
    /*
     * Cleared only if THIS attempt is still the cached one. A slow failure that lands after a newer
     * attempt has already replaced the cache must not wipe the newer one.
     */
    started.catch(() => {
      if (cached === started) cached = undefined;
    });
    return started;
  };

  const catalogue = ((scope: Scope) =>
    cached ?? load(scope)) as ProviderCatalogue & {
    warm: (scope: Scope) => Promise<void>;
  };

  catalogue.warm = async (scope) => {
    try {
      await (cached ?? load(scope));
    } catch {
      // Deliberately silent: the request path reports it, and boot must not depend on it.
    }
  };

  return catalogue;
}
