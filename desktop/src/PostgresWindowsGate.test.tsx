import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render, waitFor } from "@testing-library/react";

/*
 * The screen writes English and `main.tsx` translates it into Portuguese on the way to the DOM, so a
 * test that renders the component on its own reads English — the source of truth. What a person
 * reads in either language is `i18n.test.ts`'s business (#445).
 */
const { PostgresWindowsGate } = await import("./PostgresWindowsGate");
let pending = false;
let blocker: "wsl-absent" | null = null;
let failed = false;
const calls: string[] = [];
const checks = {
  pending: async () => {
    calls.push("pending");
    if (failed) throw new Error("probe failed");
    return pending;
  },
  blocker: async () => {
    calls.push("blocker");
    return blocker;
  },
  instruction: async () => "",
};
function Gate() {
  return (
    <PostgresWindowsGate checks={checks}>
      <div>setup allowed</div>
    </PostgresWindowsGate>
  );
}
beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3020/" }));
afterEach(() => {
  cleanup();
  pending = false;
  blocker = null;
  failed = false;
  calls.length = 0;
});
afterAll(() => GlobalRegistrator.unregister());

test("a pending reboot prevents installation", async () => {
  pending = true;
  const view = render(<Gate />);
  await waitFor(() =>
    expect(view.getByText("Restart Windows to continue")).toBeTruthy(),
  );
  expect(view.queryByText("setup allowed")).toBeNull();
  expect(calls).not.toContain("blocker");
});

test("a WSL blocker prevents installation", async () => {
  blocker = "wsl-absent";
  const view = render(<Gate />);
  await waitFor(() => expect(view.getByText("Set up Windows")).toBeTruthy());
  expect(view.queryByText("setup allowed")).toBeNull();
});

test("a ready machine reaches setup", async () => {
  const view = render(<Gate />);
  await waitFor(() => expect(view.getByText("setup allowed")).toBeTruthy());
});

test("an unreadable restart state stops setup", async () => {
  failed = true;
  const view = render(<Gate />);
  await waitFor(() =>
    expect(view.getByText("This computer could not be checked")).toBeTruthy(),
  );
  expect(view.queryByText("setup allowed")).toBeNull();
});
