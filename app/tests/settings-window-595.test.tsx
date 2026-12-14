import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  mock,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRouteWithContext,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SettingsWindow } from "@/components/settings/settings-frame";
import i18n from "@/i18n";
import {
  isSettingsPath,
  rememberSettingsReturn,
  settingsReturnHref,
} from "@/lib/settings-return";
import type { RouterContext } from "@/router-context";

import { settleReactWork } from "./settle-react-work";

/**
 * #595, the Settings window.
 *
 * The desktop window is a modal over the app: it has to be a dialog (focus trap and `aria-modal`
 * come from Base UI), carry the Settings menu, and close by the ✕ and by Escape. The address rules
 * are in `lib/settings-return.ts`: what counts as Settings, and what the close button consumes.
 */
beforeAll(async () => {
  GlobalRegistrator.register({ url: "http://localhost:3010" });
  await i18n.changeLanguage("en");
});
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  await i18n.changeLanguage("en");
  GlobalRegistrator.unregister();
});

const originalFetch = globalThis.fetch;
beforeEach(() => {
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === "/api/me")
        return Response.json({
          user: {
            id: "person-1",
            email: "maya@example.com",
            name: "Maya",
            needsName: false,
            role: "user",
          },
        });
      if (path === "/api/capabilities")
        return Response.json({ edition: "personal", localEvaluation: false });
      return Response.json({});
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  globalThis.fetch = originalFetch;
});

const client = new QueryClient({
  defaultOptions: { queries: { retry: false } },
});

function draw(onClose: () => void = () => {}) {
  const rootRoute = createRootRouteWithContext<RouterContext>()({
    component: () => (
      <SettingsWindow onClose={onClose}>
        <p>Approvals page</p>
      </SettingsWindow>
    ),
  });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/"] }),
    context: { queryClient: client },
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("the window is a modal dialog with the Settings menu and the page inside it", async () => {
  const view = draw();
  const dialog = await view.findByRole("dialog");
  expect(dialog.getAttribute("aria-modal")).toBe("true");
  expect(within(dialog).getByText("Approvals page")).toBeTruthy();
  expect(
    within(dialog).getByRole("navigation", { name: "Settings" }),
  ).toBeTruthy();
  // Focus starts inside the window, not on the page behind it.
  expect(dialog.contains(document.activeElement)).toBe(true);
});

test("the ✕ closes the window", async () => {
  const onClose = mock();
  const view = draw(onClose);
  await view.findByRole("dialog");
  const user = userEvent.setup({ document });
  await user.click(
    within(await view.findByRole("dialog")).getByRole("button", {
      name: "Close settings",
    }),
  );
  expect(onClose).toHaveBeenCalled();
});

test("Escape closes the window", async () => {
  const onClose = mock();
  const view = draw(onClose);
  await view.findByRole("dialog");
  const user = userEvent.setup({ document });
  await user.keyboard("{Escape}");
  expect(onClose).toHaveBeenCalled();
});

test("only /settings and the pages inside it are the window", () => {
  expect(isSettingsPath("/settings")).toBe(true);
  expect(isSettingsPath("/settings/approvals")).toBe(true);
  expect(isSettingsPath("/settings/")).toBe(true);
  expect(isSettingsPath("/settingsomething")).toBe(false);
  expect(isSettingsPath("/admin/approvals")).toBe(false);
});

test("the close returns to the page Settings opened over, once", () => {
  rememberSettingsReturn("/tasks?view=board");
  expect(settingsReturnHref()).toBe("/tasks?view=board");
  // Consumed: a second close cannot send the person to the same page again by accident.
  expect(settingsReturnHref()).toBeNull();
  // A direct visit has no opener, and closes to Início.
  rememberSettingsReturn(null);
  expect(settingsReturnHref()).toBeNull();
});
