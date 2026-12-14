import { expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

/*
 * #374, item 3. The Connections row draws a 40px tile that is white in BOTH themes — it has to be,
 * because the initial and the Routines clock take the text colour and would vanish on the dark page.
 * `BrandMark` only knew the page, so on that tile the dark theme swapped Sentry and Kit to their white
 * versions and inverted Omnisend's black ink to white: a white square with a white drawing in it,
 * which the CEO photographed as an empty box. `surface="light"` says what the mark is drawn on.
 */
const svg = (body: string) =>
  `data:image/svg+xml;utf8,${encodeURIComponent(`<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">${body}</svg>`)}`;
const FILES: Record<string, string> = {
  sentry: svg('<path fill="#362d59" d="M1 1h4v4z"/>'),
  omnisend: svg(
    '<image href="data:image/png;base64,AAAA" width="24" height="24"/>',
  ),
  slack: svg('<path fill="#4a154b" d="M1 1h4v4z"/>'),
  mask: svg('<path fill="currentColor" d="M1 1h4v4z"/>'),
};
mock.module("@/lib/marks", () => ({
  markFor: (id: string) => FILES[id] ?? null,
}));
mock.module("@/lib/marks-dark-files", () => ({
  markDarkFor: (id: string) =>
    id === "sentry" ? svg('<path fill="#ffffff" d="M1 1h4v4z"/>') : null,
}));
const { BrandMark } = await import("../src/components/marks/brand-mark");

const html = (id: string, surface?: "theme" | "light") =>
  renderToStaticMarkup(<BrandMark id={id} name={id} surface={surface} />);

test("on the page, a fixed-dark mark still swaps to its white version in the dark theme", () => {
  const out = html("sentry");
  expect(out.match(/<img/g)).toHaveLength(2);
  expect(out).toContain("dark:hidden");
  expect(out).toContain("dark:block");
});

test("on a white tile, a fixed-dark mark keeps its own dark drawing", () => {
  const out = html("sentry", "light");
  // One image, never the white version: that was the empty square.
  expect(out.match(/<img/g)).toHaveLength(1);
  expect(out).not.toContain("dark:block");
  expect(out).not.toContain('fill="#ffffff"');
});

test("on a white tile, a picture of black ink is not inverted to white", () => {
  const out = html("omnisend", "light");
  expect(out).not.toContain("dark:invert");
});

test("on a white tile the mark gets no white box of its own behind it", () => {
  const colour = html("slack", "light");
  expect(colour).not.toContain("dark:bg-white");
  // The page itself still lifts a fixed-colour mark off the dark ground with one.
  expect(html("slack")).toContain("dark:bg-white");
});

test("a currentColor mark is still the text colour on a white tile", () => {
  const out = html("mask", "light");
  // A mask in the text colour, which is dark on the tile: it does not follow the page's theme here.
  expect(out).toContain("bg-current");
  expect(out).not.toContain("<img");
});
