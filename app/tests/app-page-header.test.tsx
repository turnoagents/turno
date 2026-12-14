import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppPageHeader } from "@/components/connections/app-page-header";
import { settleReactWork } from "./settle-react-work";

/*
 * #378, item 1. The app's page on Connections drew no visible heading: `PageShell` keeps its title for
 * the screen reader, and the mark and description the page passed it were never drawn, so a person
 * arriving from the list saw a trail, a status badge and a table with nothing naming the app. On a
 * phone, where the trail shows one level, not even the trail. It also said "Connected" three times —
 * a badge in the bar, the row's title, and the date.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function draw(ui: React.ReactNode) {
  return render(<div>{ui}</div>);
}

test("the header names the app, says what it does, and shows its own mark", () => {
  const view = draw(
    <AppPageHeader
      description="Consulte erros e problemas das aplicações."
      mark={<span data-testid="mark" />}
      name="Sentry"
      state={{ connected: true, label: "Conectado" }}
    />,
  );
  const header = view.container.querySelector(
    "[data-slot=app-page-header]",
  ) as HTMLElement;
  /*
   * THE NAME IS DRAWN, AND NOT AS A SECOND HEADING: `PageShell` already contributes the page's one
   * accessible `h1`, so this is the visible statement of the same name.
   */
  expect(header.textContent).toContain("Sentry");
  expect(header.querySelector("h1")).toBeNull();
  expect(header.textContent).toContain("Consulte erros e problemas");
  expect(header.querySelector("[data-testid=mark]")).not.toBeNull();
});

test("the state is stated once, in the header, and its colour follows the state", () => {
  for (const connected of [true, false]) {
    const view = draw(
      <AppPageHeader
        name="Sentry"
        state={{ connected, label: connected ? "Conectado" : "Não conectado" }}
      />,
    );
    const states = view.container.querySelectorAll("[data-state]");
    expect(states).toHaveLength(1);
    expect(states[0]?.getAttribute("data-state")).toBe(
      connected ? "connected" : "not-connected",
    );
    expect(states[0]?.textContent).toBe(
      connected ? "Conectado" : "Não conectado",
    );
  }
});

test("a page with no state draws none, and a page with no mark draws no tile", () => {
  const html = renderToStaticMarkup(<AppPageHeader name="Routines" />);
  expect(html).not.toContain("data-state");
  // No empty square where a mark would go.
  expect(html).not.toContain("bg-white");
});

test("the header's action sits beside the name, and drops below it on a phone", () => {
  const view = draw(
    <AppPageHeader
      action={<button type="button">Conectar</button>}
      name="Sentry"
      state={{ connected: false, label: "Não conectado" }}
    />,
  );
  const action = view.getByRole("button", { name: "Conectar" });
  const wrapper = action.parentElement as HTMLElement;
  expect(wrapper.className).toContain("max-[33.99rem]:basis-full");
  expect(
    view.container.querySelector("[data-slot=app-page-header]"),
  ).not.toBeNull();
});

test("a long app name wraps instead of pushing the state and the action off screen", () => {
  const html = renderToStaticMarkup(
    <AppPageHeader
      name={"Very long application name ".repeat(4).trim()}
      state={{ connected: true, label: "Conectado" }}
    />,
  );
  // The name breaks and the row of name + state wraps: neither can overflow a 390px screen.
  expect(html).toContain("break-words");
  expect(html).toContain("flex-wrap");
});
