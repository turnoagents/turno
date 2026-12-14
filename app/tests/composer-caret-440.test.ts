import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

/**
 * THE COMPOSER'S CARET WITH AN EMPTY FIELD (#440, CEO 22/11).
 *
 * It vanished only while the field was empty, and three things together did it: the caret inherited
 * the text's ink (#b2b5c1 on the dark skin) which all but matched the hint's #a4a4a4; it began at
 * the hint's own x, so it touched the stem of the "M"; and the hint is painted after the editor, at
 * the same top/left, so it covered half the caret.
 *
 * The fix is a caret with a colour of its own, at full ink, and a hint moved 3px to the right. No
 * z-index: with the gap there is nothing to be covered by. Measured in a WKWebView showing the
 * built app; these rules are what carries that measurement into the stylesheet.
 */

const css = readFileSync(
  new URL("../src/styles/app-look.css", import.meta.url),
  "utf8",
).replace(/\/\*[\s\S]*?\*\//g, "");

/** The declarations of one selector block, whitespace collapsed. */
function rule(selector: string): string {
  // Selectors here wrap across lines, so the search runs on the collapsed sheet and the selector is
  // collapsed the same way before it is looked for.
  const flat = css.replace(/\s+/g, " ");
  const wanted = selector.replace(/\s+/g, " ");
  const at = flat.indexOf(wanted);
  if (at < 0) throw new Error(`No rule for ${selector}`);
  const open = flat.indexOf("{", at);
  const close = flat.indexOf("}", open);
  return flat.slice(open + 1, close).trim();
}

/** A custom property's value in a theme block. */
function token(block: string, name: string): string {
  const at = css.indexOf(`${block} {`);
  const body = css.slice(at, css.indexOf("}", at));
  const match = body.match(new RegExp(`${name}:\\s*([^;]+);`));
  if (!match) throw new Error(`No ${name} in ${block}`);
  return match[1].trim();
}

describe("the caret has a colour of its own", () => {
  test("the editor takes it from a token, not from the text's ink", () => {
    const body = rule('[data-slot="composer-input"] [contenteditable="true"]');
    expect(body).toContain("caret-color: var(--app-composer-caret)");
  });

  test("it is full ink at each end, so it cannot be mistaken for the hint", () => {
    expect(token(":root", "--app-composer-caret")).toBe("#000000");
    expect(token(".dark", "--app-composer-caret")).toBe("#ffffff");
  });

  test("the hint's own grey is far from both, which is why it needed its own colour", () => {
    // The hint reads #a4a4a4 on the dark skin; the caret used to inherit #b2b5c1.
    const dark = token(".dark", "--app-persona-ink");
    expect(dark).toBe("#a4a4a4");
  });
});

describe("the hint stands off the caret", () => {
  test("it is painted 3px to the right of the editor's edge", () => {
    const body = rule(
      '[data-slot="composer-input"] [contenteditable="true"] + [aria-hidden="true"]',
    );
    expect(body).toContain("left: 3px");
  });

  test("nothing is layered with a z-index: the gap is what stops the overlap", () => {
    // The rejected first attempt lifted the editor instead, and the caret stayed glued and grey.
    expect(css).not.toContain("z-index: 1");
  });

  test("it is reached by contenteditable, not by the package's class names", () => {
    const body = rule('[data-slot="composer-input"] [contenteditable="true"]');
    expect(body).not.toContain("prompt-area");
  });
});
