import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render } from "@testing-library/react";
import type { WorkEntry, WorkGroup } from "@/components/channels/tool-activity";
import { WorkBlock } from "@/components/channels/work-block";
import { settleReactWork } from "./settle-react-work";

const EXPECTED_WINDOW = 25;

/**
 * Prisma round — WorkBlock step windowing:
 * A 500-step turn renders at most `WORK_BLOCK_STEP_WINDOW` steps initially and exposes
 * "Show earlier" so every single step stays accessible without dropping any.
 */

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
});

afterEach(() => {
  cleanup();
});

afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function makeGroup(count: number): WorkGroup {
  const entries: WorkEntry[] = Array.from({ length: count }, (_, index) => {
    const stepNumber = index + 1;
    return {
      kind: "tool",
      id: `step-${stepNumber}`,
      messageId: `msg-${stepNumber}`,
      toolCall: {
        id: `call-${stepNumber}`,
        type: "function",
        function: {
          name: "read_file",
          arguments: JSON.stringify({
            path: `dir/step_file_${stepNumber}.txt`,
          }),
        },
      },
      result: `ok-${stepNumber}`,
    };
  });
  return {
    id: "work-500",
    kind: "work",
    entries,
  };
}

test("500-step WorkBlock renders at most the window initially and reveals all earlier steps on demand", () => {
  const total = 500;
  const view = render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <WorkBlock active={false} group={makeGroup(total)} />
    </QueryClientProvider>,
  );

  // Open the work block via its header button.
  const toggle = view.container.querySelector(
    '[data-slot="work-block"] > button',
  ) as HTMLButtonElement | null;
  expect(toggle).toBeTruthy();
  fireEvent.click(toggle as HTMLButtonElement);

  // Initially renders at most WORK_BLOCK_STEP_WINDOW (the latest N entries).
  const initialRows = view.container.querySelectorAll(
    "[data-work-step] ul > li",
  );
  expect(initialRows.length).toBe(EXPECTED_WINDOW);
  expect(initialRows[initialRows.length - 1]?.textContent).toContain(
    `step_file_${total}.txt`,
  );
  expect(view.queryByText("step_file_1.txt")).toBeNull();

  // "Show earlier" button shows exact hidden count.
  const expectedHidden = total - EXPECTED_WINDOW;
  const showEarlier = view.container.querySelector(
    '[data-slot="work-block-show-earlier"]',
  ) as HTMLButtonElement | null;
  expect(showEarlier).toBeTruthy();
  expect(showEarlier?.textContent).toContain(String(expectedHidden));

  // Clicking "Show earlier" progressively reveals earlier steps until step 1 is visible.
  let clicks = 0;
  while (clicks < 50) {
    const btn = view.container.querySelector(
      '[data-slot="work-block-show-earlier"]',
    ) as HTMLButtonElement | null;
    if (!btn) break;
    fireEvent.click(btn);
    clicks += 1;
  }

  expect(
    view.container.querySelector('[data-slot="work-block-show-earlier"]'),
  ).toBeNull();
  const allRows = view.container.querySelectorAll("[data-work-step] ul > li");
  expect(allRows.length).toBe(total);
  expect(allRows[0]?.textContent).toContain("step_file_1.txt");
  expect(allRows[allRows.length - 1]?.textContent).toContain(
    `step_file_${total}.txt`,
  );
});
