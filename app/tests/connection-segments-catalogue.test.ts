import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  groupBySegment,
  OTHER_SEGMENT,
  segmentOf,
} from "@/lib/connections/segments";

/**
 * EVERY APP THE CATALOGUE SHIPS LANDS IN A SEGMENT.
 *
 * Connections groups by segment, so an app the catalogue publishes without a group and this fallback
 * has never heard of draws under "Outros" — a shelf that is not a shelf, which the review rejects.
 * Reading the server's catalogue here rather than a fixture is the point: a connector added later
 * arrives in that file and this test names it before it reaches a screen.
 *
 * The app test does not import the server (its bundle would come along), so the group is read off
 * the source with the same one-entry-at-a-time rule the catalogue is written in: `key:` opens an
 * entry, `category:` inside it is its group, and the closing brace ends it.
 */
const SOURCE = readFileSync(
  join(import.meta.dir, "../../server/src/plugins/catalogue.ts"),
  "utf8",
);

function catalogueEntries(): { key: string; category: string | null }[] {
  const entries: { key: string; category: string | null }[] = [];
  let key: string | null = null;
  let category: string | null = null;
  for (const line of SOURCE.split("\n")) {
    const keyMatch = /^\s{4}key: "([^"]+)",/.exec(line);
    if (keyMatch?.[1]) key = keyMatch[1];
    const categoryMatch = /^\s{4}category: "([^"]+)",/.exec(line);
    if (categoryMatch?.[1]) category = categoryMatch[1];
    if (key && /^\s{4}\},?$/.test(line)) {
      entries.push({ key, category });
      key = null;
      category = null;
    }
  }
  return entries;
}

test("the catalogue's own source is read as its entries, not as one blob", () => {
  const entries = catalogueEntries();
  // A parse that silently found nothing would make the assertion below pass for the wrong reason.
  expect(entries.length).toBeGreaterThan(150);
  expect(entries.find((entry) => entry.key === "notion")?.category).toBe(
    "Documents and knowledge",
  );
});

test("no app in the catalogue falls into Others", () => {
  const withoutSegment = catalogueEntries()
    .filter((entry) => segmentOf(entry) === OTHER_SEGMENT)
    .map((entry) => entry.key);
  expect(withoutSegment).toEqual([]);
});

test("every app in the catalogue is drawn exactly once, in exactly one segment", () => {
  const entries = catalogueEntries();
  const groups = groupBySegment(entries);
  const drawn = groups.flatMap((group) => group.apps.map((app) => app.key));
  expect(drawn.sort()).toEqual(entries.map((entry) => entry.key).sort());
  for (const group of groups) expect(group.key).not.toBe("");
});
