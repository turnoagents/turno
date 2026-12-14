import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { ConfirmDialog } from "@/components/layout/confirm-dialog";
import { settleReactWork } from "./settle-react-work";

/**
 * The one dialog every destructive action asks in: the question as its title, what stops working,
 * focus on Cancel, the danger button named for the action, and a refusal said inside it.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function draw(onConfirm: () => void = () => undefined) {
  return render(
    <ConfirmDialog
      action="Revoke key"
      onConfirm={onConfirm}
      onOpenChange={() => undefined}
      open
      pending={false}
      pendingAction="Revoking…"
      title="Revoke this Bot's key?"
    >
      <p>Your agent can't use the tools with this key anymore.</p>
    </ConfirmDialog>,
  );
}

test("asks the question, says what stops, and starts focus on Cancel", async () => {
  const view = draw();
  const dialog = await view.findByRole("dialog");
  expect(within(dialog).getByText("Revoke this Bot's key?")).toBeTruthy();
  expect(
    within(dialog).getByText(
      "Your agent can't use the tools with this key anymore.",
    ),
  ).toBeTruthy();
  const cancel = within(dialog).getByRole("button", { name: "Cancel" });
  await waitFor(() => expect(document.activeElement).toBe(cancel));
});

test("the danger button is named for the action, and Cancel asks to close without doing it", async () => {
  let confirmed = 0;
  let closed = 0;
  const view = render(
    <ConfirmDialog
      action="Revoke key"
      onConfirm={() => {
        confirmed += 1;
      }}
      onOpenChange={() => {
        closed += 1;
      }}
      open
      pending={false}
      pendingAction="Revoking…"
      title="Revoke this Bot's key?"
    >
      <p>It stops working right away.</p>
    </ConfirmDialog>,
  );
  const dialog = await view.findByRole("dialog");
  const user = userEvent.setup({ document });
  await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(closed).toBe(1);
  expect(confirmed).toBe(0);
  expect(
    within(dialog).getByRole("button", { name: "Revoke key" }),
  ).toBeTruthy();
});

test("while the write is under way the button says so and cannot be pressed again", async () => {
  const view = render(
    <ConfirmDialog
      action="Revoke key"
      onConfirm={() => undefined}
      onOpenChange={() => undefined}
      open
      pending
      pendingAction="Revoking…"
      title="Revoke this Bot's key?"
    >
      <p>It stops working right away.</p>
    </ConfirmDialog>,
  );
  const dialog = await view.findByRole("dialog");
  const button = within(dialog).getByRole("button", { name: "Revoking…" });
  expect(button).toHaveProperty("disabled", true);
});

test("a refusal is said inside the dialog, which stays open", async () => {
  const view = render(
    <ConfirmDialog
      action="Revoke key"
      error={{ message: "The server could not revoke this key." }}
      onConfirm={() => undefined}
      onOpenChange={() => undefined}
      open
      pending={false}
      pendingAction="Revoking…"
      title="Revoke this Bot's key?"
    >
      <p>It stops working right away.</p>
    </ConfirmDialog>,
  );
  const dialog = await view.findByRole("dialog");
  const alert = within(dialog).getByRole("alert");
  expect(alert.textContent).toBe("The server could not revoke this key.");
  expect(within(dialog).getByText("Revoke this Bot's key?")).toBeTruthy();
});

test("closing and reopening keeps the caller's state, not the dialog's", async () => {
  function Harness() {
    const [open, setOpen] = useState(true);
    return (
      <>
        <button onClick={() => setOpen(true)} type="button">
          Ask again
        </button>
        <ConfirmDialog
          action="Remove"
          onConfirm={() => undefined}
          onOpenChange={setOpen}
          open={open}
          pending={false}
          pendingAction="Removing…"
          title="Remove this device?"
        >
          <p>It stops getting notifications.</p>
        </ConfirmDialog>
      </>
    );
  }
  const view = render(<Harness />);
  const dialog = await view.findByRole("dialog");
  const user = userEvent.setup({ document });
  await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  await user.click(view.getByRole("button", { name: "Ask again" }));
  expect(await view.findByRole("dialog")).toBeTruthy();
});
