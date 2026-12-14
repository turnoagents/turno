import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { PhoneConnectDialog } from "@/components/phone/phone-connect-dialog";
import { StartCard } from "@/components/start/start-card";
import type { PhoneConnectState } from "@/lib/phone-connect";
import { startProgress } from "@/lib/start-steps";
import { settleReactWork } from "./settle-react-work";

/** #503: the third step opens the phone pop-up, and the pop-up tells only what the state says. */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const DONE_AI = startProgress({
  planDone: false,
  agentsDone: true,
  aiDone: true,
  phoneDone: false,
});

function drawn(phone?: PhoneConnectState) {
  const root = createRootRoute();
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({
        component: () => <StartCard phone={phone} progress={DONE_AI} />,
        getParentRoute: () => root,
        path: "/",
      }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

async function openPhone(view: ReturnType<typeof drawn>) {
  await view.findByTestId("start-card");
  fireEvent.click(await view.findByRole("button", { name: "Connect" }));
  return await view.findByTestId("phone-connect-dialog");
}

test("the third step opens a pop-up with the QR, the install guide and the waiting state", async () => {
  const view = drawn();
  const dialog = await openPhone(view);
  expect(dialog).not.toBeNull();
  expect(dialog.textContent).toContain("Connect your phone");
  expect(dialog.querySelector("svg")).not.toBeNull();
  expect(dialog.textContent).toContain("app.turnoagents.com");
  expect(dialog.textContent).toContain(
    "Scan the QR or type app.turnoagents.com in the browser.",
  );
  expect(dialog.textContent).toContain("Sign in with the same account");
  expect(dialog.textContent).toContain("Use the same Turno email.");
  expect(dialog.textContent).toContain("In Safari's bottom bar");
  expect(dialog.textContent).toContain("Waiting for the phone");
  expect(dialog.textContent).toContain(
    "Follow the steps above on your phone. This screen updates on its own.",
  );
  // No timer made a phone appear.
  expect(dialog.textContent).not.toContain("Connected");
});

test("Android switches to the Chrome guide, with its own drawings and words", async () => {
  const view = drawn();
  const dialog = await openPhone(view);
  await view.findByRole("button", { name: "Android" });
  fireEvent.click(view.getByRole("button", { name: "Android" }));
  expect(dialog.textContent).toContain(
    "In Chrome, tap the menu (three dots) at the top.",
  );
  expect(dialog.textContent).toContain("Install app");
  expect(dialog.textContent).toContain("Confirm with Install.");
});

test("a phone asking to sign in shows Refuse and Allow, and the buttons call their handlers", async () => {
  let refused = 0;
  let allowed = 0;
  const view = drawn({
    status: "request",
    deviceName: "iPhone de Ana",
    onApprove: () => allowed++,
    onRefuse: () => refused++,
  });
  const dialog = await openPhone(view);
  expect(dialog.textContent).toContain("iPhone de Ana wants to access");
  await view.findByRole("button", { name: "Refuse" });
  fireEvent.click(view.getByRole("button", { name: "Refuse" }));
  fireEvent.click(view.getByRole("button", { name: "Allow" }));
  expect(refused).toBe(1);
  expect(allowed).toBe(1);
});

test("a known phone with a new key says so in the pop-up, and Revoke calls its handler", async () => {
  let revoked = 0;
  const view = drawn({
    status: "request",
    deviceName: "iPhone de Ana",
    system: "iOS 19",
    keyChanged: true,
    onRevoke: () => revoked++,
  });
  const dialog = await openPhone(view);
  expect(
    dialog.querySelector(
      '[data-testid="phone-status-request"] [data-system="ios"]',
    ),
  ).not.toBeNull();
  expect(dialog.textContent).toContain("New key");
  expect(dialog.textContent).toContain(
    "This device had access before and came back with a different key. Approve only if it was you.",
  );
  await view.findByRole("button", { name: "Revoke" });
  fireEvent.click(view.getByRole("button", { name: "Revoke" }));
  expect(revoked).toBe(1);
  // The ordinary request keeps its own sentence, not the changed-key warning.
  cleanup();
  const ordinary = drawn({
    status: "request",
    deviceName: "iPhone de Ana",
    onApprove: () => undefined,
    onRefuse: () => undefined,
  });
  const ordinaryDialog = await openPhone(ordinary);
  expect(ordinaryDialog.textContent).not.toContain("New key");
  expect(ordinaryDialog.textContent).toContain(
    "It signed in with your account. Allow it only if it was you.",
  );
});

test("a connected phone marks the third step and the pop-up says so, never from a timer", async () => {
  const view = drawn({ status: "connected" });
  const card = await view.findByTestId("start-card");
  expect(
    card.querySelector('[data-step="phone"]')?.getAttribute("data-state"),
  ).toBe("done");
  expect(
    card.querySelector('[data-testid="start-card-count"]')?.textContent,
  ).toMatch(/3.*3/);
  const dialog = render(
    <PhoneConnectDialog
      onOpenChange={() => undefined}
      open
      phone={{ status: "connected" }}
    />,
  );
  const panel = await dialog.findByTestId("phone-connect-dialog");
  expect(panel.textContent).toContain("Connected");
  expect(panel.textContent).toContain("This phone can open Turno now.");
});
