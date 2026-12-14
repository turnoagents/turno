import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { InstallHint } from "@/components/layout/install-hint";

beforeAll(() => GlobalRegistrator.register());
afterEach(() => {
  cleanup();
  window.localStorage.clear();
  document.documentElement.removeAttribute("data-device");
  document.documentElement.removeAttribute("data-install");
});
afterAll(() => GlobalRegistrator.unregister());

function mark(device: string, install: string) {
  document.documentElement.setAttribute("data-device", device);
  document.documentElement.setAttribute("data-install", install);
}

const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");

test("a touch screen's fields are 16px, so iOS does not zoom on focus; no viewport lock (#461)", () => {
  const block = css.match(/@media \(pointer: coarse\) \{([\s\S]*?)\n\}/);
  expect(block).not.toBeNull();
  const rule = block?.[1] ?? "";
  for (const selector of [
    "input:not(",
    "textarea",
    "select",
    "[contenteditable]",
  ]) {
    expect(rule).toContain(selector);
  }
  expect(rule).toContain("font-size: 16px !important");
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  expect(html).not.toContain("maximum-scale");
});

test("the full-screen hint shows in Safari on an iPhone that has not installed Turno, once (#461)", () => {
  mark("ios", "browser");
  const first = render(<InstallHint />);
  // One short line: the whole row opens the steps, so there is no path to wrap.
  expect(first.getByTestId("install-hint").textContent).toContain(
    "Full screen: add to Home Screen",
  );
  fireEvent.click(first.getByRole("button", { name: "Dismiss" }));
  expect(first.queryByTestId("install-hint")).toBeNull();
  first.unmount();
  // A later visit: it stays closed.
  const second = render(<InstallHint />);
  expect(second.queryByTestId("install-hint")).toBeNull();
});

test("the full-screen hint is not drawn in the installed app, on Android or on the desktop (#461)", () => {
  for (const [device, install] of [
    ["ios", "installed"],
    ["android", "browser"],
    ["other", "browser"],
  ]) {
    mark(device, install);
    const view = render(<InstallHint />);
    expect(view.queryByTestId("install-hint")).toBeNull();
    view.unmount();
  }
});

test("tapping the full-screen hint opens the three steps; 'Got it' closes and remembers (#466)", () => {
  mark("ios", "browser");
  const view = render(<InstallHint />);
  expect(view.queryByTestId("install-steps")).toBeNull();
  fireEvent.click(view.getByTestId("install-hint-open"));
  const sheet = view.getByTestId("install-steps");
  expect(sheet.querySelectorAll("ol > li").length).toBe(4);
  expect(sheet.textContent?.replaceAll("\u00a0", " ")).toContain(
    "Add to Home Screen",
  );
  expect(sheet.querySelectorAll("svg").length).toBeGreaterThanOrEqual(4);
  expect(sheet.textContent).toContain("Open as Web App");
  expect(window.localStorage.getItem("turno.installHint.dismissed")).toBeNull();
  fireEvent.click(view.getByText("Got it"));
  expect(window.localStorage.getItem("turno.installHint.dismissed")).toBe("1");
  expect(view.queryByTestId("install-hint")).toBeNull();
});

test("the X still closes the hint for good without opening the steps (#466)", () => {
  mark("ios", "browser");
  const view = render(<InstallHint />);
  fireEvent.click(view.getByLabelText("Dismiss"));
  expect(view.queryByTestId("install-steps")).toBeNull();
  expect(window.localStorage.getItem("turno.installHint.dismissed")).toBe("1");
});
