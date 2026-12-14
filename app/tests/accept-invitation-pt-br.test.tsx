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
import i18n from "@/i18n";
import { authKeys } from "@/lib/auth/queries";
import { Route as AcceptInvitationRoute } from "@/routes/accept-invitation";

/*
 * The invitation acceptance screen, which Sentinel found entirely in English. It now uses the same
 * Turno face and logotype as sign-in and every sentence comes from the pt-BR catalogue.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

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
  // This test is the form: nobody is signed in in this browser.
  client.setQueryData(authKeys.currentUser(), null);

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
  const router = createRouter({
    history: createMemoryHistory({
      initialEntries: ["/accept-invitation?token=preview"],
    }),
    routeTree: root.addChildren([accept as never, sign]),
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("the invitation screen is pt-BR and wears the sign-in screen's shell", async () => {
  await i18n.changeLanguage("pt-BR");
  try {
    const view = draw();
    expect(
      await view.findByRole("heading", { name: "Entrar nesta instalação" }),
    ).toBeTruthy();
    expect(
      view.getByText("Defina seu nome e uma senha para concluir."),
    ).toBeTruthy();
    expect(view.getByLabelText("Nome")).toBeTruthy();
    expect(view.getByLabelText("Senha")).toBeTruthy();
    expect(view.getByLabelText("Confirmar senha")).toBeTruthy();
    expect(view.getByRole("button", { name: "Aceitar convite" })).toBeTruthy();
    /*
     * THE SAME SHELL AS ENTRAR (#376, D18(b)): the split hero, with the brand half beside the
     * action instead of a small card in the middle of the window.
     */
    expect(view.container.querySelector(".ent")).not.toBeNull();
    expect(view.container.querySelector(".ent-marca")).not.toBeNull();
    expect(view.queryByText("Join this deployment")).toBeNull();
    expect(view.queryByText("Accept invitation")).toBeNull();
  } finally {
    await i18n.changeLanguage("en");
  }
});
