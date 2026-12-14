import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import i18n from "@/i18n";
import { queryClient } from "@/query-client";
import type { RouterContext } from "@/router-context";
import { Route as OnboardingRoute } from "@/routes/_authed/onboarding";
import { settleReactWork } from "./settle-react-work";

/**
 * Onboarding tour (#809, #505): 7 steps ending on "About you" (step 17).
 * Retired guided-onboarding steps (1–9, 16) go straight to Turno's conversation.
 */
beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3010" }));
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = globalThis.fetch;
const defaults = queryClient.getDefaultOptions();

type World = {
  saved: number;
  completed: boolean;
  saves: number[];
  modes: unknown[];
  aboutSaves: unknown[];
  providersDown: boolean;
  catalogue: unknown[];
  agents: unknown[];
};
let world: World;

beforeEach(() => {
  queryClient.clear();
  queryClient.setDefaultOptions({
    ...defaults,
    queries: { ...defaults.queries, retry: false },
    mutations: { ...defaults.mutations, retry: false },
  });
  world = {
    saved: 0,
    completed: false,
    saves: [],
    modes: [],
    aboutSaves: [],
    providersDown: false,
    catalogue: [],
    agents: [
      { id: "assistente", name: "Turno", guide: true, systemOwned: true },
    ],
  };
  void i18n.changeLanguage("en");
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      const method = init?.method ?? "GET";
      const json = (body: unknown, status = 200) =>
        Response.json(body, { status });
      if (path === "/api/me")
        return json({
          user: {
            id: "person-1",
            email: "maya@example.com",
            name: "Maya",
            needsName: false,
            role: "admin",
            onboarding: {
              step: world.saved,
              completedAt: world.completed ? "2026-10-23T00:00:00Z" : null,
            },
          },
        });
      if (path === "/api/me/onboarding" && method === "POST") {
        const body = JSON.parse(String(init?.body)) as {
          step?: number;
          completed?: boolean;
        };
        if (body.completed) world.completed = true;
        else if (body.step !== undefined) {
          world.saved = body.step;
          world.saves.push(body.step);
        }
        return json({
          onboarding: {
            step: world.saved,
            completedAt: world.completed ? "2026-10-23T00:00:00Z" : null,
          },
        });
      }
      if (path === "/api/onboarding/about" && method === "PUT") {
        const body = JSON.parse(String(init?.body));
        world.aboutSaves.push(body);
        return json({ about: body });
      }
      if (path === "/api/onboarding/about") {
        return json({
          about: { segment: null, usage: null, wantsBusiness: false },
        });
      }
      if (path === "/api/agents") return json({ agents: world.agents });
      if (path === "/api/capabilities") return json({ agentAvatar: true });
      if (path === "/api/models")
        return json({
          provider: "openai",
          source: "chatgpt",
          exposure: "all",
          default: "",
          models: [],
          choosable: false,
          usable: false,
        });
      if (path === "/api/me/model-accounts/providers" && world.providersDown)
        return json({ error: "providers_unavailable" }, 502);
      if (path === "/api/me/model-accounts/providers")
        return json({
          providers: [
            {
              vendor: "anthropic",
              label: "Claude / Anthropic",
              keyProvider: "anthropic",
              subscriptionProvider: null,
              keyUrl: "https://console.anthropic.com/settings/keys",
              perPersonKey: true,
              acceptsSubscription: false,
              available: true,
            },
            {
              vendor: "deepseek",
              label: "DeepSeek",
              keyProvider: "deepseek",
              subscriptionProvider: null,
              keyUrl: "https://platform.deepseek.com/api_keys",
              perPersonKey: true,
              acceptsSubscription: false,
              available: true,
            },
          ],
        });
      if (path === "/api/me/model-accounts")
        return json({ accounts: [], strategies: {} });
      if (path === "/api/approvals/preferences" && method === "PATCH") {
        const body = JSON.parse(String(init?.body));
        world.modes.push(body);
        return json(body);
      }
      if (path === "/api/plugins/connections")
        return json({ connections: [], redirectUri: null });
      if (path === "/api/plugins")
        return json({
          catalogue: world.catalogue,
          servers: [],
          skills: [],
          botsMayCallBack: false,
          redirectUri: null,
          composioConfigured: false,
          authorizesPerAction: false,
        });
      return json({});
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
  queryClient.clear();
  queryClient.setDefaultOptions(defaults);
});

function open(path: string) {
  const rootRoute = createRootRouteWithContext<RouterContext>()({
    component: Outlet,
  });
  const authedRoute = createRoute({
    id: "/_authed",
    getParentRoute: () => rootRoute,
    component: Outlet,
  });
  const homeRoute = createRoute({
    path: "/",
    getParentRoute: () => authedRoute,
    component: () => <p>Home</p>,
  });
  const newChannel = createRoute({
    path: "/channel/new",
    getParentRoute: () => authedRoute,
    validateSearch: (search: Record<string, unknown>) => search,
    component: () => <p>New conversation</p>,
  });
  const wired = (
    OnboardingRoute as unknown as {
      update: (options: unknown) => typeof OnboardingRoute;
    }
  ).update({
    id: "/onboarding",
    path: "/onboarding",
    getParentRoute: () => authedRoute,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      authedRoute.addChildren([homeRoute, newChannel, wired]),
    ]),
    history: createMemoryHistory({ initialEntries: [path] }),
    context: { queryClient },
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return Object.assign(view, { router });
}

const heading = (view: ReturnType<typeof open>, name: string | RegExp) =>
  view.findByRole("heading", { name }, { timeout: 3500 });
const press = async (view: ReturnType<typeof open>, name: string | RegExp) =>
  fireEvent.click(await view.findByRole("button", { name }));

test("arriving without a step opens the tour (#809) and writes it into the address", async () => {
  const view = open("/onboarding");
  await heading(view, "Your team keeps going when you stop.");
  await waitFor(() =>
    expect((view.router.state.location.search as { step?: string }).step).toBe(
      "team",
    ),
  );
});

test("the tour walks its seven screens ending on About you, and Enter Turno opens Turno's chat", async () => {
  const view = open("/onboarding");
  await heading(view, "Your team keeps going when you stop.");
  await press(view, "Continue");
  await heading(view, "Your data stays with you.");
  await press(view, "Continue");
  await heading(view, "Connect your AI account.");
  await press(view, "Not now");
  await heading(view, "Tasks done start to finish.");
  await press(view, "Continue");
  await heading(view, "Your apps work with the team.");
  await press(view, "Not now");
  await heading(view, "Alerts only when it matters.");
  await press(view, "Not now");
  await heading(view, "One last thing: tell me about you.");
  await waitFor(() => expect(world.saves).toContain(17));
  expect(world.saves).toEqual(expect.arrayContaining([10, 11, 12, 13, 14, 15]));
  await press(view, "Enter Turno");
  await waitFor(() => expect(world.completed).toBe(true));
  expect(
    await view.findByText("New conversation", undefined, { timeout: 3500 }),
  ).toBeTruthy();
  expect(world.aboutSaves).toHaveLength(0);
});

test("Skip on About you enters Turno without saving anything", async () => {
  const view = open("/onboarding?step=about");
  await heading(view, "One last thing: tell me about you.");
  await press(view, "Technology");
  await press(view, "Skip");
  await waitFor(() => expect(world.completed).toBe(true));
  expect(world.aboutSaves).toHaveLength(0);
  expect(
    await view.findByText("New conversation", undefined, { timeout: 3500 }),
  ).toBeTruthy();
});

test("the freedom switch on Your data writes the approval mode the server keeps", async () => {
  const view = open("/onboarding?step=data");
  await heading(view, "Your data stays with you.");
  const full = await view.findByRole("radio", { name: "Full access" });
  expect(full.getAttribute("aria-checked")).toBe("false");
  expect(
    (await view.findByRole("radio", { name: "Auto" })).getAttribute(
      "aria-checked",
    ),
  ).toBe("true");
  fireEvent.click(full);
  await waitFor(() => expect(world.modes).toEqual([{ mode: "full" }]));
  expect(
    await view.findByText(
      "With Full access, that includes every folder on this computer.",
    ),
  ).toBeTruthy();
});

test("Back walks the tour backwards, and the first screen has no way back", async () => {
  const view = open("/onboarding?step=models");
  await heading(view, "Connect your AI account.");
  await press(view, "Back");
  await heading(view, "Your data stays with you.");
  await press(view, "Back");
  await heading(view, "Your team keeps going when you stop.");
  expect(view.queryByRole("button", { name: "Back" })).toBeNull();
});

test("Connect Claude opens the same sign-in as Settings, inside the tour", async () => {
  const view = open("/onboarding?step=models");
  await heading(view, "Connect your AI account.");
  await press(view, "Connect Claude");
  await heading(view, /Claude/);
  expect(
    view.queryByRole("heading", { name: "Connect your AI account." }),
  ).toBeNull();
});

test("Another provider opens its list on the first press, and the list leads to a sign-in", async () => {
  const view = open("/onboarding?step=models");
  await heading(view, "Connect your AI account.");
  fireEvent.click(await view.findByRole("radio", { name: /Another provider/ }));
  await heading(view, "Which provider?");
  fireEvent.click(await view.findByRole("button", { name: /DeepSeek/ }));
  await heading(view, /DeepSeek/);
  await press(view, "Back");
  await heading(view, "Connect your AI account.");
});

test("Another provider says so and offers a retry when the list cannot be read", async () => {
  world.providersDown = true;
  const view = open("/onboarding?step=models");
  await heading(view, "Connect your AI account.");
  fireEvent.click(await view.findByRole("radio", { name: /Another provider/ }));
  await heading(view, "Which provider?");
  await view.findByRole("button", { name: "Try again" }, { timeout: 8000 });
  world.providersDown = false;
  await press(view, "Try again");
  await view.findByRole("button", { name: /DeepSeek/ });
}, 15_000);

test("the apps step only offers what can be connected there", async () => {
  const entry = (key: string, title: string, oneStep: boolean) => ({
    key,
    title,
    summary: title,
    oneStep,
  });
  world.catalogue = [
    entry("gmail-mcp", "Gmail", true),
    entry("notion", "Notion", true),
    entry("github-mcp", "GitHub", false),
    entry("hubspot", "HubSpot", false),
    entry("linear", "Linear", true),
    entry("email-app-password", "Email (app password)", true),
  ];
  const view = open("/onboarding?step=apps");
  await heading(view, "Your apps work with the team.");
  await waitFor(() =>
    expect(view.queryByRole("button", { name: "Connect GitHub" })).toBeNull(),
  );
  expect(view.getAllByRole("button", { name: "Connect Gmail" })).toHaveLength(
    2,
  );
  expect(view.getByRole("button", { name: "Connect Notion" })).toBeTruthy();
  expect(view.queryByText("WhatsApp")).toBeNull();
  view.getByText("You can set all of this up later too, in Connections.");
  await press(view, "See all apps");
  await view.findByRole("button", { name: /Linear/ });
  expect(view.queryByRole("button", { name: /HubSpot/ })).toBeNull();
  expect(view.queryByRole("button", { name: /app password/ })).toBeNull();
});

test("the company card keeps both sentences mounted and only changes which one is read", async () => {
  const view = open("/onboarding?step=about");
  await heading(view, "One last thing: tell me about you.");
  const card = view.getByRole("checkbox", {
    name: "I want Turno at my company",
  });
  const noted = view.getByText(/^Noted!/);
  const pitch = view.getByText(/^Talking to the tools/);
  expect(noted.getAttribute("aria-hidden")).toBe("true");
  fireEvent.click(card);
  expect(card.getAttribute("aria-checked")).toBe("true");
  expect(noted.getAttribute("aria-hidden")).toBe("false");
  expect(pitch.getAttribute("aria-hidden")).toBe("true");
  expect(view.getByText(/^Noted!/)).toBe(noted);
});

test("a retired guided step number (1–9 or 16) completes and routes straight to Turno's chat", async () => {
  world.saved = 4;
  const view = open("/onboarding");
  await waitFor(() =>
    expect(view.router.state.location.pathname).toBe("/channel/new"),
  );
  expect(world.completed).toBe(true);
});

test("a person who brought their own agents lands on Home, with no introduction", async () => {
  world.agents = [
    { id: "mine", name: "Atlas", guide: true, systemOwned: false },
  ];
  const view = open("/onboarding?step=about");
  await heading(view, "One last thing: tell me about you.");
  await press(view, "Enter Turno");
  await waitFor(() => expect(view.router.state.location.pathname).toBe("/"));
  expect(world.completed).toBe(true);
});

test("somebody who has finished is sent home, unless they came back on purpose", async () => {
  world.completed = true;
  const away = open("/onboarding?step=team");
  await waitFor(() => expect(away.router.state.location.pathname).toBe("/"));
  cleanup();
  const back = open("/onboarding?step=team&again=true");
  await heading(back, "Your team keeps going when you stop.");
});
