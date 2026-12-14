import { describe, expect, test } from "bun:test";
import type { Scope } from "../src/model-accounts/pool";
import {
  createProviderCatalogue,
  type ProviderCataloguePool,
} from "../src/model-accounts/provider-catalogue";

/**
 * #415 — the provider list is fetched once per process.
 *
 * `providers` used to spawn the Hermes helper on every open of Settings → AI (~3 s) to read a table
 * that is fixed by the Hermes version in the image. The two properties that must hold are tested
 * here rather than through the route: the cache is shared, and a failure is not cached.
 */

const company: Scope = { kind: "company" };

/** A pool that counts invocations and answers whatever the test queued. */
function poolOf(
  ...answers: Array<
    | { providers: { id: string; label: string; keyUrl: string | null }[] }
    | Error
  >
) {
  const calls: string[] = [];
  let index = 0;
  const pool: ProviderCataloguePool = {
    invoke: async (_scope, provider, operation) => {
      calls.push(`${provider}/${operation}`);
      const answer = answers[Math.min(index, answers.length - 1)];
      index += 1;
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
  return { pool, calls };
}

const ONE = {
  providers: [
    {
      id: "openai",
      label: "OpenAI",
      keyUrl: "https://platform.openai.com/keys",
    },
  ],
};

describe("the provider catalogue", () => {
  test("the second request does not invoke the helper again", async () => {
    const { pool, calls } = poolOf(ONE);
    const catalogue = createProviderCatalogue(pool);

    expect((await catalogue(company)).providers).toEqual(ONE.providers);
    expect((await catalogue(company)).providers).toEqual(ONE.providers);

    // The whole point: one spawn, whatever the number of opens of the screen.
    expect(calls).toEqual(["openrouter/providers"]);
  });

  test("requests that arrive together share one invocation", async () => {
    const { pool, calls } = poolOf(ONE);
    const catalogue = createProviderCatalogue(pool);

    /*
     * The screen makes its provider call and the admin screen makes another; both arriving during
     * the same slow helper must not queue two subprocesses. The promise is shared, not just the
     * value it eventually holds.
     */
    const [first, second, third] = await Promise.all([
      catalogue(company),
      catalogue(company),
      catalogue(company),
    ]);

    expect(calls).toHaveLength(1);
    expect(first.providers).toEqual(ONE.providers);
    expect(second.providers).toEqual(ONE.providers);
    expect(third.providers).toEqual(ONE.providers);
  });

  test("a failure is NOT kept: the next request tries again", async () => {
    const { pool, calls } = poolOf(new Error("the helper is not ready"), ONE);
    const catalogue = createProviderCatalogue(pool);

    await expect(catalogue(company)).rejects.toThrow(/not ready/);
    // If the rejection had been cached, this would throw the same error and the screen would stay
    // broken until a restart.
    expect((await catalogue(company)).providers).toEqual(ONE.providers);
    expect(calls).toHaveLength(2);
  });

  test("the warm-up loads the list so the first click does not", async () => {
    const { pool, calls } = poolOf(ONE);
    const catalogue = createProviderCatalogue(pool);

    await catalogue.warm(company);
    expect(calls).toHaveLength(1);

    await catalogue(company);
    // Already loaded at boot.
    expect(calls).toHaveLength(1);
  });

  test("a warm-up that fails is silent and leaves the cache empty", async () => {
    const { pool, calls } = poolOf(new Error("no Hermes on this machine"), ONE);
    const catalogue = createProviderCatalogue(pool);

    // Never throws: boot must not depend on the helper.
    await expect(catalogue.warm(company)).resolves.toBeUndefined();

    // And the request path still tries, and still reports the real reason.
    expect((await catalogue(company)).providers).toEqual(ONE.providers);
    expect(calls).toHaveLength(2);
  });
});
