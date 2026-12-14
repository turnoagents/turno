import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import { ResearchResults } from "@/components/channels/research-results";
import i18n from "@/i18n";

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3010" }));
afterEach(async () => {
  cleanup();
  await i18n.changeLanguage("en");
});
afterAll(() => GlobalRegistrator.unregister());

const excerpt = "Node.js is the current stable release. ".repeat(12);
const sources = Array.from({ length: 7 }, (_, i) => ({
  url: `https://example.com/${i}`,
  site: `example${i}.com`,
  title: `Release ${i}`,
  excerpt,
}));

test("the search results' own buttons are Portuguese on a Portuguese screen (#380 R09)", async () => {
  await i18n.changeLanguage("pt-BR");
  const view = render(
    <ResearchResults label="Search results" sources={sources as never} />,
  );
  const words = [...view.container.querySelectorAll("button")].map(
    (button) => button.textContent,
  );
  expect(words).toContain("Mostrar tudo");
  expect(words).toContain("Mostrar mais 2");
  expect(words.join(" ")).not.toMatch(/Show/);
});

test("and English stays English", async () => {
  await i18n.changeLanguage("en");
  const view = render(
    <ResearchResults label="Search results" sources={sources as never} />,
  );
  const words = [...view.container.querySelectorAll("button")].map(
    (button) => button.textContent,
  );
  expect(words).toContain("Show all");
  expect(words).toContain("Show 2 more");
});
