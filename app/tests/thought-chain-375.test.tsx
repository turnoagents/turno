import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import { ServerToolLine } from "@/components/channels/chat-transcript";
import { SourcesRow } from "@/components/channels/reasoning-row";
import i18n from "@/i18n";
import { readResearchSources } from "@/lib/plugins/research-results";

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3010" }));
afterEach(async () => {
  cleanup();
  await i18n.changeLanguage("en");
});
afterAll(() => GlobalRegistrator.unregister());

const source = (n: number) => ({
  url: `https://example.com/${n}`,
  site: "example.com",
  title: `Page ${n}`,
  excerpts: ["x"],
  index: n,
});

test("a single source reads '1 source' in English, not '1 sources'", async () => {
  await i18n.changeLanguage("en");
  const view = render(<SourcesRow sources={[source(1)] as never} />);
  expect(view.getByRole("button", { name: "1 source" })).toBeTruthy();
  view.rerender(<SourcesRow sources={[source(1), source(2)] as never} />);
  expect(view.getByRole("button", { name: "2 sources" })).toBeTruthy();
});

test("the same count reads 'fonte' and 'fontes' in Portuguese", async () => {
  await i18n.changeLanguage("pt-BR");
  const view = render(<SourcesRow sources={[source(1)] as never} />);
  expect(view.getByRole("button", { name: "1 fonte" })).toBeTruthy();
  view.rerender(<SourcesRow sources={[source(1), source(2)] as never} />);
  expect(view.getByRole("button", { name: "2 fontes" })).toBeTruthy();
});

test("an expandable tool chip wears the tool's icon, not a bare arrow", async () => {
  await i18n.changeLanguage("en");
  const result = JSON.stringify({
    results: [{ url: "https://example.com/a", title: "A", excerpts: ["a"] }],
  });
  expect(readResearchSources(result)).not.toBeNull();
  const view = render(
    <ServerToolLine name="mcp__parallel__web_search" result={result} />,
  );
  const summary = view.container.querySelector("summary");
  expect(summary).not.toBeNull();
  expect(summary?.textContent ?? "").not.toContain("▸");
  expect(summary?.querySelector("svg")).not.toBeNull();
});
