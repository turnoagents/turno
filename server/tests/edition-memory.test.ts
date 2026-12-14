import { describe, expect, test } from "bun:test";
import { editionHasMemory } from "../src/edition";
import { PERSONAL_CLOSED_ROUTES } from "../src/edition-routes";

/**
 * #547: the personal edition has memory, in OpenBot's own tables.
 *
 * The edition rule used to be "team only", inherited from the local Intelligence's licence. Turno's
 * store keeps everything in its own tables when no Intelligence client is given, so the edition
 * rule is now the same for both, and the personal route is not one of the closed prefixes.
 */
describe("memory in the personal edition", () => {
  test("both editions have memory", () => {
    expect(editionHasMemory("personal")).toBe(true);
    expect(editionHasMemory("team")).toBe(true);
  });

  test("the personal edition does not close the memory routes", () => {
    for (const path of ["/api/memory", "/api/memory/m1", "/api/memory/sources"])
      expect(
        PERSONAL_CLOSED_ROUTES.some((route) => route.test(path)),
        path,
      ).toBe(false);
  });
});
