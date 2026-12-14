import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import type { ErrorComponentProps } from "@tanstack/react-router";
import { RouteError } from "@/components/layout/route-error";

/**
 * A page that could not open used to show the router's English "Something went wrong!" with the
 * technical message and an internal address. A person now gets one sentence in their language and
 * one action, and the detail goes to the console.
 */

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
});

afterAll(async () => {
  cleanup();
  await GlobalRegistrator.unregister();
});

test("a page that fails opens in words, with a way out and no internal address", () => {
  const props = {
    error: new Error(
      "Failed to fetch dynamically imported module: http://127.0.0.1:3927/src/routes/_authed.tsx",
    ),
    reset: () => {},
  } as ErrorComponentProps;
  // The technical detail belongs in the console; this test is about what the person reads.
  const consoleError = console.error;
  console.error = () => {};
  const view = render(<RouteError {...props} />);
  console.error = consoleError;
  const text = view.container.textContent ?? "";
  expect(text).toContain("Turno couldn't open this page");
  expect(text).toContain("Reload to try again");
  expect(text).not.toContain("127.0.0.1");
  expect(text).not.toContain("dynamically imported module");
  expect(text).not.toContain("Something went wrong");
  expect(view.getByRole("button", { name: "Reload" })).toBeTruthy();
});
