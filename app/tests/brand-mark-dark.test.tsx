import { expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

/*
 * #318: how `BrandMark` draws a mark on the dark theme, by the kind of mark. The lookups are
 * stubbed (Bun has no `import.meta.glob`), so each id stands for one kind.
 */
const svg = (body: string) =>
  `data:image/svg+xml;utf8,${encodeURIComponent(`<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">${body}</svg>`)}`;
const FILES: Record<string, string> = {
  mask: svg('<path fill="currentColor" d="M1 1h4v4z"/>'),
  github: svg('<path fill="#181717" d="M1 1h4v4z"/>'),
  omnisend: svg(
    '<image href="data:image/png;base64,AAAA" width="24" height="24"/>',
  ),
  coloured: svg('<path fill="#1783ff" d="M1 1h4v4z"/>'),
  gitbook: svg('<path fill="#b5d8e5" d="M1 1h4v4z"/>'),
};
mock.module("@/lib/marks", () => ({
  markFor: (id: string) => FILES[id] ?? null,
}));
mock.module("@/lib/marks-dark-files", () => ({
  markDarkFor: (id: string) =>
    id === "github" ? svg('<path fill="#ffffff" d="M1 1h4v4z"/>') : null,
}));
const { BrandMark } = await import("../src/components/marks/brand-mark");
const html = (id: string) =>
  renderToStaticMarkup(<BrandMark id={id} name={id} />);

test("a currentColor mark is a mask in the text colour: white on dark, black on light, no box", () => {
  const out = html("mask");
  expect(out).toContain("bg-current");
  expect(out).not.toContain("<img");
});

test("a fixed near-black mark swaps to its white version on dark, with no white tile", () => {
  const out = html("github");
  expect(out.match(/<img/g)).toHaveLength(2);
  expect(out).toContain("dark:hidden");
  expect(out).toContain("hidden rounded-sm dark:block");
  expect(out).not.toContain("dark:bg-white");
});

test("a picture of black ink is inverted on dark, not boxed", () => {
  const out = html("omnisend");
  expect(out).toContain("dark:invert");
  expect(out).not.toContain("dark:bg-white");
});

test("a mark with colours of its own keeps them and its tile on dark", () => {
  const out = html("coloured");
  expect(out).toContain("dark:bg-white");
  expect(out).not.toContain("dark:invert");
});

test("a mark too pale for a white page gets a hairline edge on light only", () => {
  const out = html("gitbook");
  expect(out).toContain("ring-1");
  expect(out).toContain("dark:ring-0");
});
