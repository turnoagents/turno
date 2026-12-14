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
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render } from "@testing-library/react";
import type { ReactNode } from "react";
import i18n from "@/i18n";
import { type PluginsPage, pluginKeys } from "@/lib/plugins/queries";
import { settleReactWork } from "./settle-react-work";
import { vendoredMarkFor } from "./vendored-marks";

/*
 * #293, lote 12.
 *  - Ready agents: the apps' row is a flex item per app, so an initial sits on the same line as the
 *    logos beside it. As a line of text it took the text baseline and dropped 4 px below them.
 *  - The skill drawer's "Apps this skill needs" draws the server's own upload where the app has one
 *    (it drew the initial of an app whose logo every other list shows) and names an app through the
 *    translator ("Routines" stayed English on a Portuguese screen).
 */
mock.module("@/lib/marks", () => ({ markFor: vendoredMarkFor }));
const { ReadyCard } = await import("@/components/agents/ready/ready-card");
const { InstallSkill } = await import("@/routes/_authed/_app/skills");

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const LOGO =
  "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciLz4=";
const originalFetch = global.fetch;
beforeEach(() => {
  global.fetch = Object.assign(
    async () => new Response(null, { status: 404 }),
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(async () => {
  global.fetch = originalFetch;
  await i18n.changeLanguage("en");
});

function inRouter(client: QueryClient, ui: ReactNode) {
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({ component: () => <>{ui}</> }),
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("every app in a ready agent's row is a flex item, marks and initials alike", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = inRouter(
    client,
    <ReadyCard
      template={{
        id: "comercial",
        name: "Comercial",
        title: "Comercial",
        roleDescription: "Organiza propostas.",
        avatarSeed: "c",
        apps: ["gmail", "acme-intranet", "notion", "orbit-docs"],
        routine: "",
        area: null,
        sample: [],
      }}
    />,
  );
  const items = await view.findAllByRole("listitem");
  expect(items).toHaveLength(4);
  for (const item of items) expect(item.className).toContain("flex");
  // The initials are boxes of the marks' own 20 px, so the step is the same for both.
  const boxes = view.container.querySelectorAll("li [title] > *");
  expect(boxes).toHaveLength(4);
  for (const box of boxes)
    expect(box.getAttribute("class")).toContain("size-5");
});

function pageWith(servers: unknown[]): PluginsPage {
  return {
    catalogue: [],
    servers,
    skills: [],
    botsMayCallBack: true,
    redirectUri: null,
    composioConfigured: false,
    authorizesPerAction: false,
  } as unknown as PluginsPage;
}

const SKILL = {
  id: "s1",
  slug: "chamado",
  ownerUserId: null,
  title: "Chamado",
  summary: "",
  instructions: "",
  readable: true,
  origin: "turno",
  installedBy: null,
  grantedTo: [],
  tools: ["acme-intranet/create_ticket", "routines/create_routine"],
};

async function drawer() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(
    pluginKeys.page(),
    pageWith([
      { id: "acme-intranet", title: "Acme Intranet", logo: LOGO, tools: [] },
      { id: "routines", title: "Routines", logo: null, tools: [] },
    ]),
  );
  client.setQueryData(pluginKeys.connections(), { connections: [] });
  return inRouter(
    client,
    <InstallSkill isAdmin={false} skill={SKILL as never} />,
  );
}

test("the skill drawer draws an app's uploaded logo, not its initial", async () => {
  const view = await drawer();
  const row = (await view.findByText("Acme Intranet")).closest(
    "li",
  ) as HTMLElement;
  const img = row.querySelector("img");
  expect(img?.getAttribute("src")).toBe(LOGO);
  // The initial an app with no artwork says is not drawn next to a logo.
  const initials = [...row.querySelectorAll("[aria-hidden]")].map(
    (el) => el.textContent,
  );
  expect(initials).not.toContain("A");
});

test("the skill drawer names Routines through the translator", async () => {
  await i18n.changeLanguage("pt-BR");
  const view = await drawer();
  expect(await view.findByText("Rotinas")).toBeTruthy();
  expect(view.queryByText("Routines")).toBeNull();
});

test("a ready agent's description keeps a hyphenated word whole and says the text as it is (#293)", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const text = "Cuida de propostas, follow-ups e e-mails comerciais.";
  const view = inRouter(
    client,
    <ReadyCard
      template={{
        id: "comercial",
        name: "Comercial",
        title: "Comercial",
        roleDescription: text,
        avatarSeed: "c",
        apps: [],
        routine: "",
        area: null,
        sample: [],
      }}
    />,
  );
  const paragraph = (await view.findByText(/Cuida de propostas/)).closest("p");
  expect(paragraph?.textContent).toBe(text);
  expect(
    [...(paragraph?.querySelectorAll("span.whitespace-nowrap") ?? [])].map(
      (el) => el.textContent,
    ),
  ).toEqual(["follow-ups", "e-mails"]);
});
