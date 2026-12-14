import { expect, test } from "bun:test";
import {
  groupVariantCards,
  plainVariantOf,
  variantFamilyOf,
  variantFormOf,
} from "@/lib/connections/variants";

/**
 * ONE VENDOR, ONE CARD. The catalogue lists a service twice when it can be reached two ways — with
 * its vendor's key or without one — and the Connections screen draws that as one card with both
 * presses. These are the rules that decide when two entries are one card, kept apart from the
 * screen so they can be read without a router or a query client.
 */

test("only the catalogue's keyed suffix marks the second way in", () => {
  expect(variantFormOf("exa")).toBe("plain");
  expect(variantFormOf("exa-authenticated")).toBe("keyed");
  // A vendor whose own name ends in something else is not a variant of anything.
  expect(variantFormOf("github-mcp")).toBe("plain");
  expect(plainVariantOf("github-mcp")).toBeNull();
  expect(plainVariantOf("exa-authenticated")).toBe("exa");
  expect(plainVariantOf("exa")).toBeNull();
});

test("both spellings of a pair answer the same family, and nothing else does", () => {
  expect(variantFamilyOf("exa")).toBe("exa");
  expect(variantFamilyOf("exa-authenticated")).toBe("exa");
  /*
   * The broker's prefix and the `-mcp` suffix are spellings of an APP, not a second way into the
   * same account: `composio-gmail` and `gmail` are two connections with their own state, so they
   * must not collapse into one card here.
   */
  expect(variantFamilyOf("composio-gmail")).toBe("composio-gmail");
  expect(variantFamilyOf("gmail-mcp")).toBe("gmail-mcp");
  expect(variantFamilyOf("github")).toBe("github");
});

test("a complete pair becomes one card that keeps both members", () => {
  const cards = groupVariantCards([
    { key: "parallel", label: "free" },
    { key: "notion", label: "single" },
    { key: "parallel-authenticated", label: "keyed" },
  ]);
  expect(cards.map((card) => card.key)).toEqual(["parallel", "notion"]);
  const pair = cards[0];
  expect(pair.kind).toBe("pair");
  if (pair.kind !== "pair") throw new Error("expected a pair");
  // The plain half comes first, whichever order the list arrived in.
  expect(pair.plain.label).toBe("free");
  expect(pair.keyed.label).toBe("keyed");
});

test("a half with no sibling drawn is its own card, never a guess", () => {
  const cards = groupVariantCards([
    { key: "exa", label: "free" },
    { key: "firecrawl", label: "free-crawl" },
    { key: "firecrawl-authenticated", label: "keyed-crawl" },
  ]);
  // Firecrawl pairs; Exa, with only one form drawn, stays a card of its own.
  expect(cards.map((card) => card.key)).toEqual(["exa", "firecrawl"]);
  expect(cards[0]?.kind).toBe("single");
  expect(cards[1]?.kind).toBe("pair");
});

test("a brokered account beside the vendor's pair keeps its own card", () => {
  /*
   * `exa` and `exa-authenticated` are the two ways into Exa; `composio-exa` is a different
   * connection, brokered, with its own state. It is a separate row and must stay one—the pairing
   * reads the catalogue's own suffix, not the vendor's name.
   */
  const cards = groupVariantCards([
    { key: "exa" },
    { key: "exa-authenticated" },
    { key: "composio-exa" },
  ]);
  expect(cards.map((card) => card.key)).toEqual(["exa", "composio-exa"]);
  expect(cards[0]?.kind).toBe("pair");
  expect(cards[1]?.kind).toBe("single");
});

test("the card keeps the place of the pair's first half in the list", () => {
  const cards = groupVariantCards([
    { key: "notion" },
    { key: "exa-authenticated" },
    { key: "exa" },
  ]);
  // The keyed half arriving first still yields one card, drawn where it arrived.
  expect(cards.map((card) => card.key)).toEqual(["notion", "exa"]);
});
