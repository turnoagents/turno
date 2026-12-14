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
import { cleanup, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "@/i18n";
import { authKeys } from "@/lib/auth/queries";
import { Route as AcceptInvitationRoute } from "@/routes/accept-invitation";
import { settleReactWork } from "./settle-react-work";

/**
 * #278 — an invitation opened in a browser that is already signed in as somebody else.
 *
 * The screen must not paint the form in that case: it names the current person, offers to sign out,
 * and only after the session is gone does the form appear. A 401 is the normal, signed-out path.
 */

beforeAll(async () => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  await i18n.changeLanguage("en");
});
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

let signedIn = true;
let signOutCalls = 0;
let acceptCalls = 0;
let invitationLive = true;

function serving() {
  signedIn = true;
  signOutCalls = 0;
  acceptCalls = 0;
  invitationLive = true;
  global.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const path = String(input).split("?")[0] ?? String(input);
      const method = init?.method ?? "GET";
      if (path === "/api/me") {
        return signedIn
          ? Response.json({
              user: {
                id: "person-1",
                email: "ana@example.test",
                name: "Ana",
                role: "admin",
                onboarding: { step: 3, completedAt: "2026-11-01T10:00:00Z" },
              },
              version: "test",
            })
          : new Response(null, { status: 401 });
      }
      if (path === "/api/capabilities") {
        return Response.json({
          authProviders: [],
          ssoConfigured: false,
          ssoRequired: false,
          passwordAuth: true,
          peopleProvisioning: true,
        });
      }
      if (path === "/api/auth/sign-out" && method === "POST") {
        signOutCalls += 1;
        signedIn = false;
        return Response.json({ ok: true });
      }
      if (path === "/api/invitations/accept" && method === "POST") {
        acceptCalls += 1;
        return Response.json({ ok: true });
      }
      if (path === "/api/invitations") {
        // The screen asks what the link knows before drawing the form (#377, D18).
        return invitationLive
          ? Response.json({ email: "beatriz@example.test" })
          : Response.json(
              {
                error: "invalid_invitation",
                message: "This invitation link is not valid or has expired.",
              },
              { status: 404 },
            );
      }
      return new Response(null, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
}

function draw() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(authKeys.providers(), {
    providers: [],
    sso: false,
    ssoRequired: false,
    passwordAuth: true,
    peopleProvisioning: true,
  });

  const root = createRootRoute();
  const accept = (
    AcceptInvitationRoute as unknown as {
      update: (options: unknown) => unknown;
    }
  ).update({
    id: "/accept-invitation",
    path: "/accept-invitation",
    getParentRoute: () => root,
  });
  const sign = createRoute({
    getParentRoute: () => root,
    path: "/sign",
    component: () => null,
  });
  const index = createRoute({
    getParentRoute: () => root,
    path: "/",
    component: () => null,
  });
  const router = createRouter({
    history: createMemoryHistory({
      initialEntries: ["/accept-invitation?token=preview"],
    }),
    routeTree: root.addChildren([accept as never, sign, index]),
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("a session already open shows who it is and no invitation form", async () => {
  serving();
  const user = userEvent.setup({ document });
  const view = draw();

  expect(
    await view.findByRole("heading", {
      name: "You're signed in as Ana",
    }),
  ).toBeTruthy();
  expect(
    view.getByText(
      "To accept this invitation, sign out of this account first.",
    ),
  ).toBeTruthy();
  expect(view.queryByRole("button", { name: "Accept invitation" })).toBeNull();
  expect(view.queryByLabelText("Name")).toBeNull();
  expect(acceptCalls).toBe(0);

  await user.click(view.getByRole("button", { name: "Sign out and continue" }));

  expect(
    await view.findByRole("heading", { name: "Join this deployment" }),
  ).toBeTruthy();
  expect(view.getByLabelText("Name")).toBeTruthy();
  expect(signOutCalls).toBe(1);
  expect(acceptCalls).toBe(0);
});

test("a 409 from the server brings back the session screen instead of accepting", async () => {
  serving();
  signedIn = false;
  const baseFetch = global.fetch;
  global.fetch = (async (
    input: Parameters<typeof fetch>[0],
    init?: RequestInit,
  ) => {
    const path = String(input).split("?")[0] ?? String(input);
    if (path === "/api/invitations/accept") {
      acceptCalls += 1;
      signedIn = true;
      return Response.json({ code: "signed_in_as_other" }, { status: 409 });
    }
    return baseFetch(input, init);
  }) as typeof fetch;
  const user = userEvent.setup({ document });
  const view = draw();
  await view.findByRole("heading", { name: "Join this deployment" });
  await user.type(view.getByLabelText("Name"), "Beatriz");
  await user.type(view.getByLabelText("Password"), "long-enough");
  await user.type(view.getByLabelText("Confirm password"), "long-enough");
  await user.click(view.getByRole("button", { name: "Accept invitation" }));

  expect(
    await view.findByRole("heading", { name: "You're signed in as Ana" }),
  ).toBeTruthy();
  expect(acceptCalls).toBe(1);
  expect(
    view.queryByText("This invitation link is not valid or has expired."),
  ).toBeNull();
});

test("with no session, the invitation form is the screen", async () => {
  serving();
  signedIn = false;
  const view = draw();
  expect(
    await view.findByRole("heading", { name: "Join this deployment" }),
  ).toBeTruthy();
  expect(view.getByLabelText("Name")).toBeTruthy();
  expect(view.queryByRole("heading", { name: /signed in as/ })).toBeNull();
});

test("a spent link says so before the form, instead of after the password (#377, D18)", async () => {
  serving();
  signedIn = false;
  invitationLive = false;
  const view = draw();
  expect(
    await view.findByRole("heading", {
      name: "Invitation link no longer valid",
    }),
  ).toBeTruthy();
  expect(view.queryByLabelText("Name")).toBeNull();
  expect(view.queryByRole("button", { name: "Accept invitation" })).toBeNull();
  expect(
    view.getByText(
      "This invitation has expired or was already used. Ask an administrator for a new one.",
    ),
  ).toBeTruthy();
  expect(acceptCalls).toBe(0);
});

test("a failed sign-out keeps the person on the session screen and says so", async () => {
  serving();
  global.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0]) => {
      const path = String(input).split("?")[0] ?? String(input);
      if (path === "/api/auth/sign-out")
        return Response.json({ error: "no" }, { status: 500 });
      return signedIn
        ? Response.json({
            user: {
              id: "person-1",
              email: "ana@example.test",
              name: "Ana",
              role: "admin",
              onboarding: { step: 3, completedAt: "2026-11-01T10:00:00Z" },
            },
            version: "test",
          })
        : new Response(null, { status: 401 });
    },
    { preconnect: originalFetch.preconnect },
  );
  const user = userEvent.setup({ document });
  const view = draw();
  await view.findByRole("heading", { name: "You're signed in as Ana" });
  await user.click(view.getByRole("button", { name: "Sign out and continue" }));
  expect(
    await view.findByText("Signing out did not finish. Try again."),
  ).toBeTruthy();
  expect(
    view.getByRole("heading", { name: "You're signed in as Ana" }),
  ).toBeTruthy();
});
