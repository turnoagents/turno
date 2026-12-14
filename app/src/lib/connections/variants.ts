/**
 * ONE VENDOR, TWO WAYS IN — AND ONE CARD.
 *
 * The catalogue lists the same service twice: `exa` and `exa-authenticated`, `parallel` and
 * `parallel-authenticated`, `firecrawl` and `firecrawl-authenticated`. They are not two apps. They
 * are the two ways one app is reached — without a key, or with one — and drawing them as two cards
 * made the list say "Exa Search" and "Exa Search (API key)" side by side, as though a person had
 * two accounts with Exa to keep apart.
 *
 * PAIRING IS EXACT, NEVER A GUESS. Only the catalogue's `-authenticated` suffix forms a pair, and
 * only with the exact key it was added to. Other suffixes that look like variants are not:
 * `github-mcp` and the linked `github` account are two different connections (one is a Bot's app,
 * the other recognises a person), and a brokered `composio-gmail` beside a first-party `gmail-mcp`
 * is two accounts with their own state. Merging those would hide a connection somebody has, so
 * they keep their own cards. `connectorMarkId` still strips every suffix when it looks for artwork.
 *
 * WHAT THE CARD KEEPS. Every press stays the one its own row already had: the pair card only puts
 * the two presses that existed on two rows into one row. Nothing here decides what a press does.
 */

/** The catalogue's own name for a vendor's keyed form. */
const KEYED_SUFFIX = /-authenticated$/i;

/** Which of the two ways in a key names. */
export type VariantForm = "plain" | "keyed";

export function variantFormOf(key: string): VariantForm {
  return KEYED_SUFFIX.test(key.trim()) ? "keyed" : "plain";
}

/**
 * The plain key a keyed form belongs to, or null for a key that is not a keyed form.
 *
 * `exa-authenticated` answers `exa`; `exa` answers null. The answer is the exact key, so a missing
 * sibling is a card of its own rather than a guess at a name.
 */
export function plainVariantOf(key: string): string | null {
  const trimmed = key.trim();
  return KEYED_SUFFIX.test(trimmed) ? trimmed.replace(KEYED_SUFFIX, "") : null;
}

/** The card a key shares with its other form, read from either spelling. */
export function variantFamilyOf(key: string): string {
  return plainVariantOf(key) ?? key.trim();
}

/** A card on Connections: one row as it is, or the two ways into one vendor. */
export type VariantCardGroup<T> =
  | { kind: "single"; key: string; item: T }
  | { kind: "pair"; key: string; plain: T; keyed: T };

/**
 * The list with each complete pair collapsed into one card, in the order it arrived.
 *
 * A family pairs only when exactly two of its members are drawn — one plain and one keyed. A third
 * spelling, or a single half with its sibling filtered out, is not a pair of ways in and stays as
 * it is. `pairable` lets the screen keep rows that are not the app's own catalogue entry (a linked
 * GitHub account, a brokered server) out of the pairing.
 */
export function groupVariantCards<T extends { key: string }>(
  items: T[],
  options: { pairable?: (item: T) => boolean } = {},
): VariantCardGroup<T>[] {
  const pairable = options.pairable ?? (() => true);
  const families = new Map<string, T[]>();
  for (const item of items) {
    if (!pairable(item)) continue;
    const family = variantFamilyOf(item.key);
    families.set(family, [...(families.get(family) ?? []), item]);
  }
  const pairs = new Map<string, { plain: T; keyed: T }>();
  for (const [family, members] of families) {
    if (members.length !== 2) continue;
    const plain = members.find((item) => variantFormOf(item.key) === "plain");
    const keyed = members.find((item) => variantFormOf(item.key) === "keyed");
    if (plain && keyed) pairs.set(family, { plain, keyed });
  }
  const drawn = new Set<string>();
  const cards: VariantCardGroup<T>[] = [];
  for (const item of items) {
    if (!pairable(item)) {
      cards.push({ kind: "single", key: item.key, item });
      continue;
    }
    const family = variantFamilyOf(item.key);
    const pair = pairs.get(family);
    if (!pair) {
      cards.push({ kind: "single", key: item.key, item });
      continue;
    }
    if (drawn.has(family)) continue;
    drawn.add(family);
    cards.push({
      kind: "pair",
      key: family,
      plain: pair.plain,
      keyed: pair.keyed,
    });
  }
  return cards;
}
