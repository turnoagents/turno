import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import {
  PasswordsAndKeysDialog,
  siteMarkId,
  siteName,
} from "@/components/connections/passwords-and-keys-dialog";
import { authKeys } from "@/lib/auth/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { passwordKeys } from "@/lib/passwords/queries";

/**
 * #745 — "Senhas e chaves" in Conexões. Copy puts the password on the clipboard and nowhere on the
 * screen, says which site was copied, and the list never carries a password at all.
 */

const PASSWORD = "Tr0ub4dor&3-never-show-me";
const realFetch = globalThis.fetch;

beforeAll(() => GlobalRegistrator.register());
afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
});
afterAll(() => GlobalRegistrator.unregister());

function draw() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(deploymentKeys.capabilities(), { edition: "team" });
  client.setQueryData(authKeys.currentUser(), {
    id: "me",
    email: "me@example.com",
    name: "Me",
    role: "admin",
    onboarding: { step: 3, completedAt: "2026-11-01T00:00:00.000Z" },
  });
  client.setQueryData(passwordKeys.logins(), {
    passwordManager: true,
    logins: [
      {
        id: "l1",
        origin: "https://www.notion.so",
        username: "maya@example.com",
        createdAt: "",
        updatedAt: "",
        lastUsedAt: null,
      },
    ],
  });
  const root = createRootRoute();
  const index = createRoute({
    getParentRoute: () => root,
    path: "/",
    component: () => <PasswordsAndKeysDialog onOpenChange={() => {}} open />,
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: root.addChildren([index]),
  });
  return (
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>
  );
}

test("a site's name and mark come from its address", () => {
  expect(siteName("https://www.notion.so")).toBe("notion.so");
  // The marks themselves come from Vite's glob, which bun's runner does not load; the screenshots
  // of #745 show them. An address with no vendor mark falls back to the globe.
  expect(siteMarkId("https://portal.unknown-vendor.test")).toBeNull();
});

test("copying puts the password on the clipboard, never on the screen, and says which site", async () => {
  const written: string[] = [];
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: mock(async (text: string) => void written.push(text)),
      readText: mock(async () => written.at(-1) ?? ""),
    },
  });
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ username: "maya", password: PASSWORD }), {
      status: 200,
      headers: { "content-type": "application/json" },
    })) as unknown as typeof fetch;
  const view = render(draw());
  const copy = await waitFor(() =>
    view.getByRole("button", { name: /Copy the password for notion\.so/ }),
  );
  expect(document.body.textContent).not.toContain(PASSWORD);
  await act(async () => {
    fireEvent.click(copy);
  });
  await waitFor(() =>
    expect(document.body.textContent).toContain("notion.so password copied"),
  );
  expect(written).toEqual([PASSWORD]);
  expect(document.body.textContent).not.toContain(PASSWORD);
});
