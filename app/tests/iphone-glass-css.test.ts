import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The glass is CSS, and CSS has no types to break. These read the stylesheet for the promises that
 * the design makes and that a later edit could drop without anyone noticing on a desktop screen:
 * Safari needs the prefixed property, a person who asked for solid surfaces must get them, and a
 * browser without the filter must get a plain fill.
 */
const css = readFileSync(
  join(import.meta.dir, "../src/styles/iphone.css"),
  "utf8",
);
const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, "");
/** The same, with an `@supports` condition blanked: it names `backdrop-filter` without declaring it. */
const declarationsOnly = withoutComments.replace(
  /@supports[^{]*\{/g,
  "@supports {",
);

describe("iphone.css, the glass", () => {
  test("every backdrop-filter has the prefixed twin Safari reads", () => {
    const plain =
      declarationsOnly.match(/(?<!-webkit-)backdrop-filter:/g) ?? [];
    const prefixed = declarationsOnly.match(/-webkit-backdrop-filter:/g) ?? [];
    expect(plain.length).toBeGreaterThan(0);
    expect(prefixed.length).toBe(plain.length);
  });

  test("blur is always paired with saturate: glass without it reads as dirty plastic", () => {
    const declarations =
      declarationsOnly.match(/(?<!-webkit-)backdrop-filter:[^;]+;/g) ?? [];
    const blurred = declarations.filter((line) => line.includes("blur("));
    expect(blurred.length).toBeGreaterThan(0);
    for (const line of blurred) {
      // The reduced-transparency block sets `none`, and a variable stands for the pair.
      expect(line).toMatch(/saturate\(|var\(--glass-blur\)/);
    }
    expect(withoutComments).toContain(
      "--glass-blur: blur(26px) saturate(180%)",
    );
  });

  test("reduced transparency makes every glass surface solid", () => {
    const block = withoutComments.split(
      "@media (prefers-reduced-transparency: reduce)",
    )[1];
    expect(block).toBeDefined();
    const reduced = block?.split("@supports")[0] ?? "";
    expect(reduced).toContain("--glass-fill: var(--card)");
    expect(reduced).toContain("--glass-blur: none");
    for (const surface of [
      ".phone-tabs",
      '[data-slot="phone-menu"]',
      '[data-slot="sheet-content"]',
      '[data-slot="dialog-content"]',
      '[data-slot="popover-content"]',
      '[data-slot="dropdown-menu-content"]',
    ]) {
      expect(reduced).toContain(surface);
    }
    expect(reduced).toContain("backdrop-filter: none");
  });

  test("the dark theme goes solid too: the override is as specific as the dark tokens", () => {
    // The dark theme sets the glass variables on `:root.dark[...]`. A reduction written only for
    // `:root[...]` is one class weaker, loses, and leaves the dark tab bar see-through.
    const reduced =
      withoutComments.split(
        "@media (prefers-reduced-transparency: reduce)",
      )[1] ?? "";
    const reducedSelectors = reduced.slice(0, reduced.indexOf("--glass-fill"));
    expect(reducedSelectors).toContain(
      ':root.dark[data-device="ios"][data-install="installed"]',
    );
    const supports = withoutComments.split("@supports not")[1] ?? "";
    expect(supports.slice(0, supports.indexOf("--glass-fill"))).toContain(
      ":root.dark[",
    );
  });

  test("a browser without backdrop-filter gets a plain fill", () => {
    expect(withoutComments).toMatch(
      /@supports\s+not\s*\(\s*\(backdrop-filter:\s*blur\(1px\)\)/,
    );
  });

  test("increased contrast firms up the edge", () => {
    expect(withoutComments).toContain("@media (prefers-contrast: more)");
  });

  test("every rule is for the installed iPhone: nothing leaks to a computer", () => {
    const selectors = withoutComments
      .replace(/\{[^{}]*\}/g, "{}")
      .split(/[{}]/)
      .map((part) => part.trim())
      .filter((part) => part && !part.startsWith("@") && !part.startsWith(":"));
    const loose = selectors.filter(
      (selector) =>
        !selector.includes('[data-device="ios"][data-install="installed"]') &&
        !selector.startsWith(".phone-tab"),
    );
    // `.phone-tabs` and `.phone-tab` outside the attribute only hide or lay out an element that is
    // not drawn anywhere else (`display: none` by default).
    expect(loose).toEqual([]);
  });

  test("the tab bar is hidden unless the attributes say it belongs", () => {
    expect(withoutComments).toMatch(
      /\.phone-tabs\s*\{\s*display:\s*none;?\s*\}/,
    );
  });

  test("inside a conversation the reserve is the safe area plus one gap", () => {
    // #486: the composer column drops its own 16px in a conversation, so the page's clear is the
    // whole gap under the field: the home indicator plus 8.
    expect(withoutComments).toMatch(
      /:root\[data-device="ios"\]\[data-install="installed"\]\[data-phone-tabs="off"\]\s*\{[^}]*--phone-tab-clear:\s*calc\(var\(--phone-inset-bottom\)\s*\+\s*8px\)/,
    );
  });

  test("an open keyboard pins the shell to the visible viewport", () => {
    expect(withoutComments).toMatch(
      /:root\[data-device="ios"\]\[data-install="installed"\]\[data-phone-keyboard="open"\]\s*\{[^}]*--phone-tab-clear:\s*8px/,
    );
    expect(withoutComments).toMatch(
      /\[data-phone-keyboard="open"\]\s*\[data-app-frame\]\s*\{[^}]*position:\s*fixed;[^}]*top:\s*var\(--phone-vv-top,\s*0px\);[^}]*height:\s*var\(--phone-vh,\s*100svh\)/,
    );
  });

  test("a conversation's header is solid, hairlined only after scrolling", () => {
    expect(withoutComments).toContain(
      '[data-slot="phone-bar"][data-phone-conversation="yes"]',
    );
    expect(withoutComments).toMatch(
      /background:\s*var\(--background\);[^}]*border-bottom:\s*1px solid transparent/,
    );
    expect(withoutComments).toMatch(
      /\[data-edge="scrolled"\][^{]*\[data-slot="phone-bar"\]\[data-phone-solid="yes"\]\s*\{[^}]*border-bottom-color:\s*var\(--border\)/,
    );
    expect(withoutComments).toMatch(
      /\[data-phone-conversation="yes"\]::before,[\s\S]*?display:\s*none/,
    );
  });

  test("the home bar is solid like a conversation's, without marking it as one", () => {
    expect(withoutComments).toMatch(
      /\[data-slot="phone-bar"\]\[data-phone-solid="yes"\]\s*\{[^}]*background:\s*var\(--background\)/,
    );
    expect(withoutComments).toMatch(
      /\[data-slot="phone-bar"\]\[data-phone-solid="yes"\]::before\s*\{\s*display:\s*none/,
    );
    expect(withoutComments).toContain('data-phone-conversation="yes"');
  });

  test("the tab capsule is one element that moves, not a pseudo per tab", () => {
    expect(withoutComments).toContain(".phone-tab-pill");
    expect(withoutComments).not.toMatch(/\.phone-tab\.is-current::before/);
    expect(withoutComments).toMatch(
      /\.phone-tab\s*\{[^}]*transition:\s*color 200ms ease/,
    );
  });

  test("a conversation names the agent at the top too, not only after scrolling", () => {
    expect(withoutComments).toMatch(
      /\[data-slot="phone-bar"\]\[data-phone-conversation="yes"\]\s*\[data-slot="page-trail"\]\s*\{\s*opacity:\s*1/,
    );
  });
});
