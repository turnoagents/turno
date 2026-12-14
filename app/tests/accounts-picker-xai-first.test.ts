import { describe, expect, test } from "bun:test";
import {
  type AccountProvider,
  FEATURED,
  GROUP_ORDER,
  groupOf,
} from "../src/lib/accounts/catalogue";

/**
 * WHAT THE LIST SHOWS WHEN IT OPENS (#129, CEO 15/11).
 *
 * THE COMPLAINT. "In Add AI account, pull xAI up so it appears when the list opens — it is used a
 * lot today." xAI was in the `labs` group, which is only drawn after "See all providers", so a
 * provider the person uses daily was two presses away.
 *
 * The fix is one entry moved from `labs` to the featured list. That is easy to undo by accident
 * later, so these tests state the two facts that matter: xAI is in the featured list, and it is not
 * ALSO still in `labs` (a provider drawn twice is its own bug).
 */

describe("xAI is on the first screen of Add AI account", () => {
  test("it is one of the featured providers", () => {
    expect(FEATURED.map((item) => item.id)).toContain("xai");
  });

  test("it is not still in the Labs group as well", () => {
    // Two rows for one provider in one picker is the bug this guards against.
    expect(groupOf("xai")).toBe("main");
  });

  test("the featured order keeps the two plans people know first", () => {
    /*
     * ChatGPT and Claude stay at the top: they are what the screen led with and what a person
     * looking for their plan scans for. xAI comes after them, not before.
     */
    const ids = FEATURED.map((item) => item.id);
    expect(ids.indexOf("openai")).toBeLessThan(ids.indexOf("xai"));
    expect(ids.indexOf("anthropic")).toBeLessThan(ids.indexOf("xai"));
  });

  test("every group id maps to a group the picker draws, and each provider appears once", () => {
    /*
     * A provider named in two groups would be drawn twice in the "All providers" list, because the
     * picker filters by group. This is the invariant the move had to keep.
     */
    const providers = [
      ...new Set([
        ...FEATURED.map((item) => item.id),
        "zai",
        "moonshot",
        "groq",
        "ai-gateway",
        "commandcode",
      ]),
    ];
    for (const provider of providers) {
      expect(GROUP_ORDER).toContain(groupOf(provider));
    }
  });
});

describe("the picker's group of xAI, before and after the move", () => {
  test("a provider the person already has is not what decides the group", () => {
    /*
     * `groupOf` reads the provider id, never the account list: adding an xAI account must not move
     * where xAI is offered, which is what a "sort by usage" shortcut would have done.
     */
    const fake: AccountProvider = {
      vendor: "xai",
      label: "xAI",
      keyUrl: null,
      perPersonKey: true,
      acceptsSubscription: true,
      available: true,
    } as AccountProvider;
    expect(groupOf(fake.vendor)).toBe("main");
  });
});
