import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render, waitFor } from "@testing-library/react";
import { LiveLabel } from "@/components/channels/live-label";
import { settleReactWork } from "./settle-react-work";

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

test("a burst of phrases keeps the first for the window and shows only the latest", async () => {
  const view = render(<LiveLabel text="First" />);
  view.rerender(<LiveLabel text="Second" />);
  view.rerender(<LiveLabel text="Third" />);
  // The window has not passed: the phrases in between are skipped, not flashed.
  expect(view.getByText("First")).toBeTruthy();
  expect(view.queryByText("Second")).toBeNull();
  expect(view.queryByText("Third")).toBeNull();

  await waitFor(() => expect(view.getByText("Third")).toBeTruthy(), {
    timeout: 1_500,
  });
  expect(view.queryByText("Second")).toBeNull();
});

test("a phrase that holds longer than the window changes at once", async () => {
  const view = render(<LiveLabel text="First" />);
  await new Promise((resolve) => setTimeout(resolve, 720));
  view.rerender(<LiveLabel text="Second" />);
  expect(view.getByText("Second")).toBeTruthy();
});
