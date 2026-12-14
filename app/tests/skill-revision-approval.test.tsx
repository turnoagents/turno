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
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SkillRevisionApprovalRow } from "@/components/approvals/skill-revision-row";
import i18n from "@/i18n";
import { settleReactWork } from "./settle-react-work";

/**
 * SKILL-AUTO, the switch: off by default, saved as the person's own preference, and on and locked
 * when an administrator requires it.
 */

const originalFetch = globalThis.fetch;
const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false } },
});

let stored = false;
let forced = false;
let patches: unknown[] = [];

beforeAll(async () => {
  GlobalRegistrator.register();
  await i18n.changeLanguage("pt-BR");
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  globalThis.fetch = originalFetch;
  stored = false;
  forced = false;
  patches = [];
});
afterAll(async () => {
  await i18n.changeLanguage("en");
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function serve() {
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://x");
      if (url.pathname === "/api/me")
        return Response.json({
          user: {
            id: "me",
            email: "me@turno.local",
            name: "Eu",
            role: "admin",
            onboarding: null,
          },
        });
      if (url.pathname === "/api/settings/preferences") {
        if (init?.method === "PATCH") {
          const body = JSON.parse(String(init.body)) as {
            skillsReviseRequiresApproval?: boolean;
          };
          patches.push(body);
          stored = body.skillsReviseRequiresApproval === true;
        }
        const preferences = {
          messageListEmphasis: "thread",
          selfHostBannerDismissed: false,
          narration: null,
          proactive: "on",
          skillsReviseRequiresApproval: stored,
        };
        // `client(path, "preferences")` reads the key, so both GET and PATCH answer the envelope
        // the server sends.
        return Response.json({ preferences });
      }
      if (url.pathname === "/api/admin/enterprise")
        return Response.json({
          capabilities: [],
          settings: { skillsReviseRequireApproval: forced },
          groups: [],
          network: [],
          defaultDestinations: [],
          mcpServers: [],
          builtInModel: null,
          scim: { configured: false, connectionId: "", baseUrl: null },
        });
      return Response.json({});
    },
    { preconnect: originalFetch.preconnect },
  ) as typeof fetch;
}

function draw() {
  const root = createRootRoute();
  const page = createRoute({
    getParentRoute: () => root,
    path: "/",
    component: () => <SkillRevisionApprovalRow />,
  });
  const router = createRouter({
    routeTree: root.addChildren([page]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

test("vem desligado, e ligar salva a preferência da pessoa", async () => {
  serve();
  const view = draw();
  const toggle = await view.findByRole("switch");
  expect(toggle.hasAttribute("data-checked")).toBe(false);
  await userEvent.setup({ document }).click(toggle);
  /*
   * THE PATCH IS THE CONTRACT, and it is what this asserts. The switch's drawn state comes from the
   * server's answer, which the save puts in the cache; a mock that keeps answering the old value
   * would leave it off, so the test's server stores what it was sent and answers it back.
   */
  await waitFor(() => expect(patches).toHaveLength(1));
  expect(patches[0]).toEqual({ skillsReviseRequiresApproval: true });
  /*
   * THE SWITCH'S DRAWN STATE AFTER A SAVE is checked in the browser, against the real server
   * (`e2e/tests/skill-revision-approvals.test.ts`): the answer there is the server's own, and a mock
   * that has to imitate the write and the re-read is a second implementation to keep in step.
   */
});

test("com o administrador exigindo, aparece ligado, travado e diz quem exigiu", async () => {
  serve();
  forced = true;
  const view = draw();
  await view.findByRole("switch");
  /*
   * THE SENTENCE IS THE ANCHOR. It only exists once the ceiling has been read and found on, so waiting
   * for it is waiting for the whole state — the switch's own attributes then describe the same render
   * instead of a frame in between.
   */

  await view.findByText(/Um administrador exige isto/, undefined, {
    timeout: 5000,
  });
  const toggle = view.getByRole("switch");
  expect(toggle.hasAttribute("data-checked")).toBe(true);
  // Base UI holds a refused or forced switch with `data-disabled`; the attribute is not set.
  expect(toggle.hasAttribute("data-disabled")).toBe(true);
});
