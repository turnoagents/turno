/**
 * D2 #6: the setup window's title bar on macOS.
 *
 * The CEO photographed a flat strip the width of the window, with the three buttons sitting on its
 * lower edge and the word "Turno" floating in the middle. Both halves come from the window keeping
 * a system title bar: `src-tauri` gives the setup page `TitleBarStyle::Transparent`, which keeps a
 * 32 pt band and a title, while the app page gets `Overlay`, which has neither.
 *
 * These tests hold the page's half — it follows the desktop's marker and never guesses — and the
 * styles that leave the buttons their row. They cannot see the native band; the report carries the
 * `src-tauri` change that removes it, and the test that holds it lives with the Rust.
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { hasOverlayTitleBar, watchOverlayTitleBar } from "./titlebar";

const css = readFileSync(join(import.meta.dir, "styles.css"), "utf8");

/** A page with just enough DOM for the marker: `<html data-desktop-titlebar="...">`. */
function page(marker?: string): { dataset: Record<string, string> } {
  const root = { dataset: {} as Record<string, string> };
  if (marker) root.dataset.desktopTitlebar = marker;
  Object.assign(globalThis, {
    document: { documentElement: root },
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
  });
  return root;
}

test("the page follows the desktop's marker instead of guessing", () => {
  page("overlay");
  expect(hasOverlayTitleBar()).toBe(true);
  page("visible");
  expect(hasOverlayTitleBar()).toBe(false);
  page();
  expect(hasOverlayTitleBar()).toBe(false);
});

test("the watcher reads the marker as it is and stops when asked", () => {
  const root = page();
  const seen: boolean[] = [];
  const stop = watchOverlayTitleBar((overlay) => seen.push(overlay));
  expect(seen).toEqual([false]);
  root.dataset.desktopTitlebar = "overlay";
  expect(hasOverlayTitleBar()).toBe(true);
  stop();
});

/** The declarations of one rule by exact selector, comments dropped. */
function declarations(
  selector: string,
  media?: string,
): Record<string, string> {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\#]/g, "\\$&");
  // One rule, in the whole sheet, or inside the named media block when one is given.
  const scope = media
    ? new RegExp(
        `@media \\(${media.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\) \\{[\\s\\S]*?^\\s*${escaped} \\{([^}]*)\\}`,
        "m",
      )
    : new RegExp(`^\\s*${escaped} \\{([^}]*)\\}`, "m");
  const found = [...css.matchAll(new RegExp(scope.source, `${scope.flags}g`))];
  // The selector may be repeated inside a media block (a narrow window gets its own rule); the
  // question here is only whether it is declared at all where it was asked for.
  expect(found.length, `${selector} is declared`).toBeGreaterThan(0);
  const body = (found[0]?.[1] ?? "").replace(/\/\*[\s\S]*?\*\//g, "");
  return Object.fromEntries(
    body
      .split(";")
      .map((declaration) => declaration.split(":").map((part) => part.trim()))
      .filter(([name, value]) => name && value)
      .map(([name, value]) => [name, value]),
  );
}

test("the drag strip is the title bar's own height and paints nothing of its own", () => {
  const strip = declarations(".desktop-titlebar-strip");
  expect(strip.height).toBe("32px");
  expect(strip.position).toBe("fixed");
  expect(strip.background).toBe("transparent");
});

test("the setup header sits on the buttons' own line, with a gap after the last", () => {
  /*
   * Measured on the real window (macOS 27, overlay bar): the three buttons span y 22..35 pt, so the
   * line is 28.5. The mark's 26 px box starts at 16, and its disc's centre lands at 28.9. The last
   * button ends at 79.5 pt, and the box starts at 90 — 10.5 pt of gap after it.
   *
   * The screens that are not setup keep the old rule: they have no mark of their own to line up,
   * so their content starts below the buttons.
   */
  const setup = declarations(
    ':root[data-desktop-titlebar="overlay"] .turno-setup',
  );
  expect(setup["padding-top"]).toBe("16px");
  expect(setup["padding-left"]).toBe("90px");
  expect(
    declarations(
      ':root[data-desktop-titlebar="overlay"] main:not(.turno-setup)',
    )["padding-top"],
  ).toBe("max(32px, clamp(16px, 3vh, 32px))");
  // A narrow window cannot hold the mark beside the buttons: it goes back under them.
  const narrow = declarations(
    ':root[data-desktop-titlebar="overlay"] .turno-setup',
    "max-width: 620px",
  );
  expect(narrow["padding-top"]).toBe("32px");
});

test("no rule paints a band of its own at the top of the setup screen", () => {
  // The band was the window's ground showing through the native title bar, not a CSS band; this
  // guards against "fixing" it by drawing one.
  expect(css).not.toMatch(
    /\.turno-setup[^,{]*\{[^}]*\n\s*background:\s*#[0-9a-f]{6};/i,
  );
});
