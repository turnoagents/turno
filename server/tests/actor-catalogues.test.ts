/**
 * #456 (acréscimo): a person's held catalogue is forgotten when their accounts change.
 *
 * The catalogue costs the account pool a process per provider, so it is kept per person (#394). Kept
 * is also the problem: connecting a Claude plan changes what that person can run, and the held answer
 * keeps saying there is nothing — the issue's complaint from the other side. This holds the map to
 * both halves: reuse while nothing changes, and a new build after `forget`.
 */
import { describe, expect, test } from "bun:test";
import { createActorCatalogueHolding } from "../src/model-accounts/actor-catalogues";

describe("the catalogue held per person", () => {
  test("builds once and reuses it while nothing changes", () => {
    const holding = createActorCatalogueHolding<{ built: number }>();
    let builds = 0;
    const build = () => ({ built: ++builds });

    const first = holding.get("person-1", build);
    const second = holding.get("person-1", build);
    expect(first).toBe(second);
    expect(builds).toBe(1);
    expect(holding.size()).toBe(1);
  });

  test("forget makes the next read build again, and only for that person", () => {
    const holding = createActorCatalogueHolding<{ built: number }>();
    let builds = 0;
    const build = () => ({ built: ++builds });
    const mine = holding.get("person-1", build);
    holding.get("person-2", build);
    expect(builds).toBe(2);

    holding.forget("person-1");
    const again = holding.get("person-1", build);
    expect(again).not.toBe(mine);
    expect(builds).toBe(3);
    // The other person's copy is untouched: one person connecting an account is not everybody's.
    expect(holding.size()).toBe(2);
  });

  test("a company change forgets everybody, because it changes everybody's list", () => {
    const holding = createActorCatalogueHolding<{ built: number }>();
    let builds = 0;
    const build = () => ({ built: ++builds });
    holding.get("person-1", build);
    holding.get("person-2", build);
    expect(holding.size()).toBe(2);

    holding.forgetAll();
    expect(holding.size()).toBe(0);
    holding.get("person-1", build);
    expect(builds).toBe(3);
  });
});
