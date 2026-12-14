import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import { Badge as GalleryBadge } from "@/components/gallery/frame";
import { Badge } from "@/components/ui/badge";

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

/*
 * One small label for the whole app (#186, piece 3). A state, a count and a fact about a routine are
 * the same 19px label with a corner of 7; before there was a rectangle for states, a dark circle for
 * counts and three separate pills called `Chip`. The Audit's filter is a button, not a label.
 */
const cls = (el: Element | null) => (el?.getAttribute("class") ?? "") as string;

test("a label is 19px with the app's corner, and says its state in a tone", () => {
  const { getByText } = render(
    <>
      <Badge>Plain</Badge>
      <Badge tone="positive">Done</Badge>
      <Badge tone="caution">Waiting</Badge>
      <Badge tone="negative">Failed</Badge>
    </>,
  );
  for (const word of ["Plain", "Done", "Waiting", "Failed"]) {
    expect(cls(getByText(word))).toContain("rounded-md");
    expect(cls(getByText(word))).not.toContain("rounded-full");
  }
  expect(cls(getByText("Waiting"))).toContain("amber");
  expect(cls(getByText("Done"))).toContain("emerald");
});

test("a count is the same label, at least as wide as it is tall, with steady digits", () => {
  const { getByText } = render(
    <Badge count tone="caution">
      2
    </Badge>,
  );
  const c = cls(getByText("2"));
  expect(c).toContain("min-w-[19px]");
  expect(c).toContain("tabular-nums");
  expect(c).toContain("rounded-md");
});

test("a state with a colour carries it on a dot, so the words stay readable", () => {
  const { container } = render(
    <Badge dot="bg-emerald-500" tone="positive">
      Ran 2 h ago
    </Badge>,
  );
  const dot = container.querySelector("span > span");
  expect(cls(dot)).toContain("bg-emerald-500");
  expect(dot?.getAttribute("aria-hidden")).toBe("true");
});

test("the gallery still hands out the same label", () => {
  expect(GalleryBadge).toBe(Badge);
});

const read = (path: string) =>
  readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");

test("the pills and the dark circle are gone from the places that drew them", () => {
  expect(read("components/usage/parts.tsx")).not.toMatch(/function Chip/);
  expect(read("components/routines/routines-list.tsx")).not.toMatch(
    /function Chip/,
  );
  expect(read("components/bots/bot-roster.tsx")).not.toContain("rounded-full");
  expect(read("components/bot-profile/attention.tsx")).not.toMatch(
    /rounded-full bg-primary px-1\.5/,
  );
});

test("the Audit's filter is a button with an outline, not a filled pill", () => {
  const source = read("components/audit/audit-filters.tsx");
  expect(source).toContain("function FilterButton");
  expect(source).not.toContain("bg-secondary text-secondary-foreground");
});
