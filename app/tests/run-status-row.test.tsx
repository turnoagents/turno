import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { RunStatusRow } from "@/components/channels/run-status";
import type { HermesRunStatus } from "@/lib/copilot/hermes-run-status";
import { settleReactWork } from "./settle-react-work";

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const WORDS: Record<HermesRunStatus, string> = {
  running: "Working",
  waiting_approval: "Waiting for your approval",
  completed: "Done",
  cancelled: "Cancelled",
  failed: "Failed",
  timeout: "Timed out",
};

test("each state says its own word", () => {
  for (const [status, word] of Object.entries(WORDS) as [
    HermesRunStatus,
    string,
  ][]) {
    const view = render(<RunStatusRow status={status} />);
    expect(view.getByRole("status").textContent).toContain(word);
    expect(
      view.container.querySelector(`[data-run-status="${status}"]`),
    ).not.toBeNull();
    view.unmount();
  }
});

test("waiting for approval offers the card, and only that", () => {
  const review = mock(() => {});
  const view = render(
    <RunStatusRow onReview={review} status="waiting_approval" />,
  );
  fireEvent.click(view.getByRole("button", { name: "Review" }));
  expect(review).toHaveBeenCalledTimes(1);
  expect(view.queryByRole("button", { name: "Try again" })).toBeNull();
});

test("a failure offers trying again once", () => {
  const retry = mock(() => {});
  for (const status of ["failed", "timeout"] as const) {
    const view = render(<RunStatusRow onRetry={retry} status={status} />);
    fireEvent.click(view.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledTimes(1);
    expect(view.queryByRole("button", { name: "Review" })).toBeNull();
    retry.mockClear();
    view.unmount();
  }
});

test("a stopped answer offers trying again when the screen can retry", () => {
  const retry = mock(() => {});
  const view = render(<RunStatusRow onRetry={retry} status="cancelled" />);
  fireEvent.click(view.getByRole("button", { name: "Try again" }));
  expect(retry).toHaveBeenCalledTimes(1);
});

test("done and cancelled are quiet lines with no action", () => {
  for (const status of ["completed", "cancelled"] as const) {
    const view = render(<RunStatusRow status={status} />);
    expect(view.queryAllByRole("button")).toHaveLength(0);
    view.unmount();
  }
});
