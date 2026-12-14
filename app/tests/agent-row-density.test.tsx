import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

/*
 * The agent's row in the places that are not a page (#186, piece 1): the sidebar draws the 44px
 * list density with a 28px avatar, and Home's "Your agents" draws the same card as the Agents page
 * (64px, 36px avatar, name over its subtitle). Before, the sidebar row was 24px/36px and Home's was
 * a 48px tile with only a name. These read the source because the rows sit inside the whole frame
 * and the router; the rendered sizes are measured in the mounted app and in the roster test.
 */
const read = (path: string) =>
  readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");

test("the sidebar's agent row is 44px with a 28px avatar", () => {
  const source = read("components/frame/sidebar-nav.tsx");
  const row = source.slice(source.indexOf('data-testid="app-bot"') - 900);
  expect(row).toContain("min-h-11");
  expect(row).not.toContain("min-h-9 gap-2.5");
  // The row wears the Bot's own AgentFace, not the generic abstract avatar (#376).
  expect(row).toContain("<AgentFace");
  expect(row).toContain("size={28}");
});

test("a conversation row in the sidebar is 44px with a 28px avatar", () => {
  expect(read("components/app-sidebar/channel-item-content.tsx")).toMatch(
    /size=\{28\}/,
  );
  expect(read("components/app-sidebar/channel-item-content.tsx")).not.toMatch(
    /size=\{32\}/,
  );
  expect(read("components/app-sidebar/channel.tsx")).toContain("min-h-11");
});

test("Home's agents are the roster's card: 66px, 32px avatar, subtitle, chevron", () => {
  // The approved #498 Home: 66px rows with the 32px face; the old 64/36 card is gone.
  const source = read("components/agents/home-agents.tsx");
  expect(source).toContain("min-h-[66px]");
  expect(source).toContain("size={32}");
  expect(source).toContain("agent.title");
  expect(source).toContain("IconChevronRight");
  expect(source).not.toContain("h-12");
  expect(source).not.toContain("rounded-xl");
});

test("`Item` has the card size and keeps the settings sizes", () => {
  const source = read("components/ui/item.tsx");
  expect(source).toMatch(/card: "min-h-16/);
  expect(source).toMatch(/sm: "gap-3 px-4 py-3\.5"/);
});
