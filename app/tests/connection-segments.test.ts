import { expect, test } from "bun:test";
import {
  appKeyOf,
  groupBySegment,
  OTHER_SEGMENT,
  segmentIndex,
  segmentOf,
} from "@/lib/connections/segments";

/**
 * The shelf an app sits on: the provider's own group, and only a fallback of our own where the
 * catalogue publishes none. Every app must land somewhere, because a row outside every segment is
 * an app a person cannot find.
 */

const app = (key: string, category?: string | null) => ({ key, category });

test("the provider's group wins, in its own words", () => {
  expect(segmentOf(app("linear", "Development and hosting"))).toBe(
    "Development and hosting",
  );
  expect(segmentOf(app("close-mcp", "Sales and CRM"))).toBe("Sales and CRM");
});

test("an app the catalogue leaves uncategorised joins a known segment, not a new one", () => {
  expect(segmentOf(app("parallel"))).toBe("Web search and data");
  expect(segmentOf(app("exa-authenticated"))).toBe("Web search and data");
  expect(segmentOf(app("routines"))).toBe("Automation");
});

test("the linked accounts have a shelf of their own", () => {
  expect(segmentOf(app("github"))).toBe("Development and hosting");
  expect(segmentOf(app("slack"))).toBe("Communication");
});

test("a broker's spelling of an app is the same app", () => {
  expect(appKeyOf("composio-gmail")).toBe("gmail");
  expect(appKeyOf("arcade-Notion")).toBe("notion");
  expect(appKeyOf("gmail-mcp")).toBe("gmail");
  expect(appKeyOf("google_sheets")).toBe("google-sheets");
});

test("a brokered row takes the group the catalogue gives its app", () => {
  const index = segmentIndex([
    app("gmail-mcp", "Email, calendar and meetings"),
    app("notion", "Documents and knowledge"),
  ]);
  expect(index.get(appKeyOf("composio-gmail"))).toBe(
    "Email, calendar and meetings",
  );
  expect(
    segmentOf({ key: "composio-gmail", category: index.get("gmail") }),
  ).toBe("Email, calendar and meetings");
});

test("an app nobody describes lands in Others rather than nowhere", () => {
  expect(segmentOf(app("something-nobody-reviewed"))).toBe(OTHER_SEGMENT);
  expect(groupBySegment([app("something-nobody-reviewed")])[0]?.key).toBe(
    OTHER_SEGMENT,
  );
});

test("an app drawn twice is one row", () => {
  const groups = groupBySegment([
    app("notion", "Documents and knowledge"),
    app("notion", "Documents and knowledge"),
  ]);
  expect(groups).toHaveLength(1);
  expect(groups[0]?.apps).toHaveLength(1);
});

test("two spellings of one app sit on the same shelf", () => {
  const groups = groupBySegment([app("composio-gmail"), app("gmail-mcp")]);
  expect(groups).toHaveLength(1);
  expect(groups[0]?.apps).toHaveLength(2);
});

test("the biggest segment comes first, then alphabetically", () => {
  const groups = groupBySegment([
    app("a", "Design and creative"),
    app("b", "Development and hosting"),
    app("c", "Development and hosting"),
    app("d", "Marketing and SEO"),
  ]);
  expect(groups.map((group) => [group.key, group.apps.length])).toEqual([
    ["Development and hosting", 2],
    ["Design and creative", 1],
    ["Marketing and SEO", 1],
  ]);
});
