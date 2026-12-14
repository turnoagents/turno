import { markFor } from "@/lib/marks";
import { INVERT_ON_DARK, PALE_ON_LIGHT } from "@/lib/marks-dark";
import { markDarkFor } from "@/lib/marks-dark-files";
import {
  MONOCHROME_MARKS,
  markFileId,
  OWN_GROUND_MARKS,
} from "@/lib/marks-traits";
import { cn } from "@/lib/utils";

/**
 * A vendor's own mark beside its name, from the files in `shared/marks`.
 *
 * The artwork is drawn from the vendored file, never redrawn here: `shared/marks/README.md` says
 * why an invented monogram is worse than no mark. The mark is decorative whenever a name sits
 * beside it, so it is always hidden from assistive technology.
 *
 * A ONE-COLOUR MARK (`currentColor`, such as OpenAI or Grok) is drawn as a mask in the text colour,
 * so it is white on dark and black on light with nothing behind it.
 *
 * A MARK THAT DRAWS ITS OWN GROUND gets none of ours (CEO 15/11, #130): WhatsApp's green disc and
 * Telegram's blue one are filled circles, and CommandCode's is a rounded black tile, so the white
 * tile that used to sit behind every coloured mark showed as a white SQUARE around them — the
 * loudest thing on the Connections page in dark mode. A mark with fixed colours that is itself a
 * shape on transparency (a wordmark, a glyph) still needs the tile, or its dark strokes vanish;
 * those are named in `OWN_GROUND_MARKS` by file, because the answer is about the artwork, not about
 * the vendor.
 */
export const MARK_TILE = "size-5 shrink-0";

/** Bound the data-URI inspection caches so dynamic SVGs cannot grow unbounded over long sessions. */
export const MAX_DATA_URI_CACHE = 500;
/** Per data URI (a file's URL is answered by `marks-traits.ts`): each is read once. */
const monochrome = new Map<string, boolean>();
/** Per data URI: whether the artwork already fills its own square with a coloured ground. */
const ground = new Map<string, boolean>();

function cacheBool(
  map: Map<string, boolean>,
  key: string,
  value: boolean,
): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > MAX_DATA_URI_CACHE) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

/** Current entry counts of the data-URI caches. */
export function dataUriCacheSize(): { monochrome: number; ground: number } {
  return { monochrome: monochrome.size, ground: ground.size };
}

/**
 * Whether a mark is drawn in ONE colour that the page decides (`currentColor`, no fixed colour of
 * its own), such as OpenAI or Grok. Those take the text colour: white on dark, black on light, with
 * no tile behind them (CEO, 15/11: the ChatGPT mark sat in a white square in dark mode).
 */
export function svgIsMonochrome(svg: string): boolean {
  return (
    /currentColor/.test(svg) &&
    !/(?:fill|stroke|stop-color)\s*[=:]\s*["']?\s*(?:#|rgb)/i.test(svg)
  );
}

function isMonochrome(uri: string, id: string | null | undefined): boolean {
  /*
   * A mark served as a file cannot be read here, so its answer is the table's (`marks-traits.ts`,
   * checked against the files by a test). A data URI is still read, which is what a test that stubs
   * `markFor`, and Vite's own inlining of a tiny asset elsewhere, hand this.
   */
  if (!uri.startsWith("data:"))
    return id ? MONOCHROME_MARKS.has(markFileId(id)) : false;
  const known = monochrome.get(uri);
  if (known !== undefined) return known;
  let svg = "";
  const comma = uri.indexOf(",");
  try {
    const body = uri.slice(comma + 1);
    svg = uri.slice(0, comma).endsWith(";base64")
      ? atob(body)
      : decodeURIComponent(body);
  } catch {
    svg = "";
  }
  const answer = svgIsMonochrome(svg);
  cacheBool(monochrome, uri, answer);
  return answer;
}

/**
 * Whether the artwork is a filled disc that already covers its square, so a tile behind it would
 * show as a white FRAME around a coloured circle — WhatsApp's green and Telegram's blue in dark mode
 * (CEO 15/11, #130).
 *
 * The test is the drawing, not the vendor: a disc's first path starts at the middle of the top edge
 * and curves to the corners, which nothing else does. Measured against all 235 marks shipped here:
 * 8 are discs (canva, digitalocean, picsart, stepfun, telegram, ticktick, vercel, whatsapp), and the
 * wordmarks and glyphs keep the tile they need.
 */
export function drawsOwnGround(uri: string, id?: string | null): boolean {
  if (!uri.startsWith("data:"))
    return id ? OWN_GROUND_MARKS.has(markFileId(id)) : false;
  const known = ground.get(uri);
  if (known !== undefined) return known;
  let svg = "";
  const comma = uri.indexOf(",");
  try {
    const body = uri.slice(comma + 1);
    svg = uri.slice(0, comma).endsWith(";base64")
      ? atob(body)
      : decodeURIComponent(body);
  } catch {
    svg = "";
  }
  const answer = svgDrawsOwnGround(svg);
  cacheBool(ground, uri, answer);
  return answer;
}

/**
 * An attribute's value, WHICHEVER QUOTES THE MARKUP USES.
 *
 * This is why the rule below used to fail on the screen and pass in its test. Read from disk, a mark
 * is `<svg viewBox="0 0 720 720">`; inlined by Vite's `?inline` it arrives as
 * `<svg viewBox='0 0 720 720'>`, with single quotes. A regex that spelled `viewBox="` matched only
 * the file, so every disc was measured as "no own ground" in the app and the white tile came back.
 */
function attribute(markup: string, name: string): string | undefined {
  const match = markup.match(
    new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i"),
  );
  return match?.[1] ?? match?.[2];
}

/**
 * Whether an SVG's own artwork fills its square. Exported so the rule can be tested on a file.
 *
 * Two drawings do: a disc, whose first path starts at the middle of the top edge, and a tile — a
 * rounded square that covers the square, like CommandCode's (#544) — whose first path starts at the
 * middle of the left edge. Both would show a white frame if the app put its tile behind them.
 */
export function svgDrawsOwnGround(svg: string): boolean {
  const box = attribute(svg, "viewBox")?.match(/-?\d+(?:\.\d+)?/g);
  const width = box ? Number(box[2]) : Number.NaN;
  const height = box ? Number(box[3]) : Number.NaN;
  if (!Number.isFinite(width) || !Number.isFinite(height)) return false;
  // The first path that starts where a disc or a tile starts.
  for (const path of svg.match(/<path\b[^>]*>/gi) ?? []) {
    const start = attribute(path, "d")?.match(
      /^\s*[Mm]\s*(-?\d+(?:\.\d+)?)[ ,]+(-?\d+(?:\.\d+)?)/,
    );
    if (!start) continue;
    const x = Number(start[1]);
    const y = Number(start[2]);
    const disc =
      Math.abs(x - width / 2) <= Math.max(1, width * 0.06) &&
      Math.abs(y) <= Math.max(0.5, height * 0.02);
    const tile =
      Math.abs(x) <= Math.max(1, width * 0.06) &&
      Math.abs(y - height / 2) <= Math.max(1, height * 0.06);
    return disc || tile;
  }
  return false;
}

/** Whether the mark for `id` draws its own ground. False when there is no mark, or no id. */
export function marksOwnGround(id: string | null | undefined): boolean {
  const uri = markFor(id);
  return uri ? drawsOwnGround(uri, id) : false;
}

export function BrandMark({
  id,
  name,
  className,
  surface = "theme",
}: {
  id: string | null | undefined;
  /** The product the mark belongs to; used only to label the image for tests and debugging. */
  name: string;
  /** A smaller tile where the row is smaller. Merged over the default. */
  className?: string;
  /**
   * What the mark is drawn ON. `"theme"` is the page itself, so the dark theme takes the white
   * version of a fixed-dark mark. `"light"` is a surface that is white in BOTH themes — the 40px
   * tile of the Connections row, for one — and there the white version and the inversion would be
   * white ink on white: the mark vanished into an empty square (#374, Sentry, Omnisend, Kit).
   */
  surface?: "theme" | "light";
}) {
  const uri = markFor(id);
  if (!uri) return null;
  const onLight = surface === "light";
  if (isMonochrome(uri, id))
    return (
      <span
        aria-hidden="true"
        className={cn(MARK_TILE, "inline-block bg-current", className)}
        data-mark={name}
        style={{
          WebkitMask: `url("${uri}") center / contain no-repeat`,
          mask: `url("${uri}") center / contain no-repeat`,
        }}
      />
    );
  /*
   * A FIXED NEAR-BLACK MARK GETS ITS OWN DARK VERSION INSTEAD OF A WHITE TILE (#318): the same
   * drawing in white, chosen by the theme, so GitHub or Notion read as a white glyph on the dark
   * page like OpenAI does, with no box around them. Two images, one hidden by the theme class,
   * because an <img> cannot follow the page's colours.
   */
  const dark = markDarkFor(id);
  if (dark && !onLight)
    return (
      <>
        <img
          alt=""
          aria-hidden="true"
          className={cn(MARK_TILE, "rounded-sm dark:hidden", className)}
          data-mark={name}
          src={uri}
        />
        <img
          alt=""
          aria-hidden="true"
          className={cn(MARK_TILE, "hidden rounded-sm dark:block", className)}
          data-mark={name}
          src={dark}
        />
      </>
    );
  if (id && INVERT_ON_DARK.has(id) && !onLight)
    return (
      <img
        alt=""
        aria-hidden="true"
        className={cn(MARK_TILE, "rounded-sm dark:invert", className)}
        data-mark={name}
        src={uri}
      />
    );
  return (
    <img
      alt=""
      aria-hidden="true"
      className={cn(
        MARK_TILE,
        "rounded-sm",
        /*
         * A LIFTED TILE ON THE DARK PAGE, EXCEPT WHERE THERE IS NOTHING TO LIFT IT OFF. A fixed
         * coloured drawing needs the white tile to read on the dark page; a mark that already fills
         * its square with its own ground gets none (`drawsOwnGround`, #130); and on a white surface
         * of its own the tile would be a white box on white, so it is not drawn there either (#374).
         */
        !onLight && !drawsOwnGround(uri, id) && "dark:bg-white dark:p-0.5",
        id && PALE_ON_LIGHT.has(id) && "ring-1 ring-foreground/15 dark:ring-0",
        className,
      )}
      data-mark={name}
      src={uri}
    />
  );
}
