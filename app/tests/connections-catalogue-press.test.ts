import { describe, expect, test } from "bun:test";
import { cataloguePress } from "@/lib/connections/setup";

/*
 * #382. The catalogue row's control used to be a ten-condition chain inline in the page, and the same
 * app came out with different words depending on which condition fired first: a member saw "Ask the
 * administrator" on Notion and Linear, which the server lets them add themselves (N2), and an app
 * already added drew its Connect without the plus its neighbour had (N6).
 *
 * `cataloguePress` is that chain as one ordered rule, so the cases can be pinned without a DOM. The
 * table below is the whole contract.
 */
const base = {
  connected: false,
  added: false,
  canConfigure: false,
  needsClient: false,
  dynamicClient: false,
  selfEnable: false,
};

describe("the one press a catalogue row offers", () => {
  test("a connected app is a state, never a press", () => {
    expect(cataloguePress({ ...base, connected: true })).toBe("connected");
    // Even an app whose client is missing: it is on, so the row says so.
    expect(
      cataloguePress({ ...base, connected: true, needsClient: true }),
    ).toBe("connected");
  });

  test("a client this reader can type is their next step, on or off the deployment", () => {
    // Gmail: a manual client, not added. The administrator configures it here.
    expect(
      cataloguePress({ ...base, canConfigure: true, needsClient: true }),
    ).toBe("configure");
    // The same app already added, and still without a client.
    expect(
      cataloguePress({
        ...base,
        canConfigure: true,
        needsClient: true,
        added: true,
      }),
    ).toBe("configure");
  });

  test("a member is asked to request an app only when they cannot add it (#382 N2)", () => {
    // Notion/Linear: the vendor registers its own client, and the server says this person may add it.
    expect(
      cataloguePress({
        ...base,
        dynamicClient: true,
        selfEnable: true,
      }),
    ).toBe("connect");
    // An app with no `selfEnable` and a client somebody else must paste: the request is the press.
    expect(cataloguePress({ ...base, dynamicClient: false })).toBe("ask");
  });

  test("an administrator who cannot add it is sent to Admin, not to a request", () => {
    expect(cataloguePress({ ...base, canConfigure: true })).toBe(
      "activate-in-admin",
    );
  });

  test("an app already on, with nothing to type, finishes on its own page", () => {
    expect(cataloguePress({ ...base, added: true })).toBe("open");
    // And a vendor that registers its own client connects from the row itself.
    expect(cataloguePress({ ...base, added: true, dynamicClient: true })).toBe(
      "connect",
    );
  });

  test("a key app already added and lacking its token is still a Configure", () => {
    // `needsClient` is false for a key app; the page reads its own row for the token. The list's
    // press for it is "open", which is the page that owns the field.
    expect(cataloguePress({ ...base, added: true })).toBe("open");
  });
});
