/**
 * THE DARK-THEME VERSION OF A ONE-COLOUR MARK THAT IS NOT `currentColor` (#318, CEO 18/11).
 *
 * A mark in `shared/marks` is drawn one of three ways in the app (`BrandMark`):
 *  - `currentColor` only (OpenAI, Grok…): a CSS mask in the text colour, white on dark, black on light;
 *  - its own colours: an image, on a white tile in the dark theme;
 *  - a FIXED near-black one-colour drawing (GitHub, Notion, Sentry…, or a file with no fill at all,
 *    which draws black): invisible on a dark ground, so it either sat on a white tile or vanished.
 *
 * For the third kind this derives `<id>-dark.svg`: the SAME drawing with every near-black paint made
 * white and nothing else touched, so the shape is exactly the owner's and only its ink changes, as
 * the brand guidelines of such marks allow (a white version on dark). `scripts/marks-dark.ts` writes
 * the files with this and `tests/marks-dark.test.ts` fails when a file and its derivation differ or
 * when a fixed-dark mark has no dark version.
 *
 * Not derived, on purpose: a mark with ANY colour of its own (Kimi's blue, Hugging Face's yellow), a
 * gradient, or a white part, because turning part of it white would change the owner's artwork.
 * Those keep the tile.
 */

const luminance = (hex: string): number => {
  const channel = (offset: number) => {
    const value = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
};

/** "#abc" and "#aabbcc" and `black` as "#rrggbb"; anything else is not a colour this reads. */
function normalise(value: string): string | null {
  const text = value.trim().toLowerCase();
  if (text === "black") return "#000000";
  if (text === "white") return "#ffffff";
  const short = text.match(/^#([0-9a-f]{3})$/);
  if (short) return `#${[...(short[1] as string)].map((c) => c + c).join("")}`;
  const long = text.match(/^#([0-9a-f]{6})$/);
  return long ? `#${long[1]}` : null;
}

/** Near-black: dark enough that it needs white on a dark page. Brand navy and plum count. */
const DARK = 0.06;

type Paint = { value: string; start: number; end: number };

/** Every `fill`/`stroke` attribute value and `fill:`/`stroke:` in a style, with where it is. */
function paints(svg: string): Paint[] {
  const found: Paint[] = [];
  const attribute = /\b(?:fill|stroke)\s*=\s*(["'])(.*?)\1/gi;
  for (const match of svg.matchAll(attribute)) {
    const value = match[2] as string;
    const start = (match.index ?? 0) + match[0].lastIndexOf(value);
    found.push({ value, start, end: start + value.length });
  }
  const style = /\b(?:fill|stroke)\s*:\s*([^;"'}]+)/gi;
  for (const match of svg.matchAll(style)) {
    const value = match[1] as string;
    const start = (match.index ?? 0) + match[0].indexOf(value);
    found.push({ value, start, end: start + value.length });
  }
  return found;
}

/**
 * The white version of a fixed near-black one-colour mark, or null when the mark is not that kind
 * (it is `currentColor`, has colours of its own, a gradient, or a part that is not dark).
 */
export function darkSvgOf(svg: string): string | null {
  // A raster inside the SVG (`<image href="data:image/png…">`) is a picture, not ink: it has its own colours.
  if (/<image\b/i.test(svg)) return null;
  if (/currentcolor/i.test(svg) || /url\(#/i.test(svg)) return null;
  const all = paints(svg).filter((paint) => paint.value.trim() !== "none");
  const colours = all.map((paint) => normalise(paint.value));
  if (colours.some((colour) => colour === null)) return null;
  if (colours.some((colour) => luminance(colour as string) >= DARK))
    return null;
  let out = svg;
  // Right to left, so the offsets stay true while the text changes length.
  for (const paint of [...all].sort((a, b) => b.start - a.start))
    out = out.slice(0, paint.start) + "#ffffff" + out.slice(paint.end);
  // A drawing with no fill anywhere paints black by default: say white on the root.
  if (all.length === 0) out = out.replace(/<svg\b/i, '<svg fill="#ffffff"');
  return out;
}

/**
 * TWO MARKS THAT ARE A PICTURE, NOT INK. `omnisend` and `superhuman` are a PNG wrapped in an SVG,
 * drawn in pure black on transparency (measured: every opaque pixel near-black), so there is no
 * path to recolour. In the dark theme they are inverted (black → white), which changes the ink and
 * not one pixel of the shape. Any other raster mark has colours of its own and keeps its tile.
 */
export const INVERT_ON_DARK: ReadonlySet<string> = new Set([
  "omnisend",
  "superhuman",
]);

/**
 * TWO MARKS TOO PALE FOR A WHITE PAGE. GitBook's pale blue and Intercom's light teal sit at under
 * 1.5:1 against white (measured on the drawn mark), so on the light theme they get a hairline edge;
 * the colours and the shape are the owner's, untouched. On the dark theme they already read.
 */
export const PALE_ON_LIGHT: ReadonlySet<string> = new Set([
  "gitbook",
  "intercom",
]);
