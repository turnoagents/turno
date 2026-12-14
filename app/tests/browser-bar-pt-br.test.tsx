import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { BrowserTab } from "@openbot/shared/openbot-browser";
import { cleanup, render, waitFor } from "@testing-library/react";
import i18n from "@/i18n";

/**
 * The browser a Bot drives opens in the person's language (#176): its tab is the browser's own name
 * for an empty page, and the bar above it is the app's.
 *
 * #183: the same bar on a phone cannot hold the whole sentence — "Pesquise ou digite um endereço"
 * was cut mid-word at 390 px — so a narrow screen gets the short example and a wide one the full
 * sentence.
 */
const BLANK: BrowserTab = {
  id: "tab-1",
  url: "about:blank",
  title: "about:blank",
  active: true,
};

let width = 0;
/*
 * LOADED AFTER THE DOM EXISTS. `browser-bar` reads the browser at module scope, and this file may be
 * the first one bun loads after another unregistered happy-dom — a static import then threw
 * "window is not defined" before `beforeAll` could register anything.
 */
let AddressBar: typeof import("@/components/browser/browser-bar")["AddressBar"];
let tabName: typeof import("@/components/browser/browser-bar")["tabName"];

beforeAll(async () => {
  GlobalRegistrator.register();
  const bar = await import("@/components/browser/browser-bar");
  AddressBar = bar.AddressBar;
  tabName = bar.tabName;
  width = window.innerWidth;
  await i18n.changeLanguage("pt-BR");
});

afterEach(cleanup);

afterAll(async () => {
  cleanup();
  window.innerWidth = width;
  await i18n.changeLanguage("en");
  GlobalRegistrator.unregister();
});

/**
 * The width the hook reads after mount. `defineProperty` rather than assignment because a file
 * earlier in the suite may have left `innerWidth` non-writable, and then the assignment silently did
 * nothing and the bar stayed narrow.
 */
function setWidth(pixels: number) {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: pixels,
  });
}

function bar() {
  return render(
    <AddressBar
      address=""
      disabled={false}
      onGo={() => undefined}
      onMove={() => undefined}
    />,
  );
}

test("an empty tab carries the browser's own name in the interface's language", () => {
  expect(tabName(BLANK)).toBe("Nova aba");
});

test("a phone shows the short example, which fits the bar", async () => {
  setWidth(390);
  const view = bar();

  // The hook reads the width after mount; the effect then swaps the sentence.
  await waitFor(() =>
    expect(view.getByPlaceholderText("Busca ou endereço")).toBeTruthy(),
  );
  expect(
    view.queryByPlaceholderText("Pesquise ou digite um endereço"),
  ).toBeNull();
});

test("a wide screen shows the whole sentence", async () => {
  setWidth(1440);
  const view = bar();

  await waitFor(() =>
    expect(
      view.getByPlaceholderText("Pesquise ou digite um endereço"),
    ).toBeTruthy(),
  );
  expect(view.queryByPlaceholderText("Busca ou endereço")).toBeNull();
});
