import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render } from "@testing-library/react";
import i18n from "@/i18n";

/**
 * With the language in Portuguese, the Agents tab shows no interface text in English. Two checks per
 * screen, because each catches what the other cannot:
 *
 *  - no `t()` key is missing from `pt-BR.json` (a key that falls back to its English text asks
 *    i18next for a translation first, and the miss is recorded here);
 *  - no sentence is written in English without going through `t()` at all, which no key lookup can
 *    see. That one reads the drawn text for English words that Portuguese does not use.
 *
 * What comes from the server (a Bot's name, title and role) is data, not interface, and is left out.
 */

beforeAll(async () => {
  GlobalRegistrator.register({ url: "http://localhost:3000/" });
  await import("@/lib/auth/client");
  await i18n.changeLanguage("pt-BR");
});
afterEach(cleanup);
afterAll(async () => {
  await i18n.changeLanguage("en");
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

const AGENT = {
  id: "ada",
  name: "Ada",
  title: "Zzz title from the server",
  roleDescription: "Zzz role from the server",
  avatarSeed: "ada",
  visibility: "private",
  hidden: false,
  pinned: false,
  systemOwned: false,
  endpoint: null,
  hasAuth: false,
  hasCallbackToken: false,
  isolated: false,
  canManage: true,
  mine: true,
  assignedToMe: false,
  builtIn: true,
  runsOnOpenBotModel: true,
  keyFromOpenBot: true,
  isolationActive: false,
  isolationOffReason: null,
};

function serve() {
  global.fetch = (async (input: RequestInfo | URL) => {
    const path = new URL(String(input), "http://localhost:3000").pathname;
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    if (path === "/api/agents") return json({ agents: [AGENT] });
    if (path === "/api/agents/ada") return json({ agent: AGENT });
    if (path === "/api/capabilities")
      return json({ edition: "team", projects: false });
    // Every list a Bot's page reads, empty, and its two state objects: a superset, so whichever
    // key a query unwraps is there. What the page says then is its own empty and quiet states.
    return json({
      teamBots: [],
      channels: [],
      month: "2026-11",
      months: ["2026-11"],
      fx: null,
      rows: [],
      totals: {
        calls: 0,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        costMicroUsd: 0,
        costBrlMicro: 0,
        unpricedCalls: 0,
      },
      budgets: [],
      publishable: [],
      responsibilities: [],
      suggestions: [],
      tasks: [],
      done: [],
      memories: [],
      sources: [],
      routines: [],
      bindings: [],
      rules: [],
      servers: [],
      skills: [],
      tools: [],
      grants: [],
      giveable: [],
      settings: [],
      items: [],
      attention: [],
      bots: [],
      transports: [],
      lifecycle: { paused: false, notify: "all" },
      activity: { inProgress: [], scheduled: [], completed: [], onDemand: [] },
      available: { slack: false, teams: false, sms: false },
      devices: [],
      deliveries: [],
      user: { id: "u1", role: "member", email: "a@b.c", name: "Pessoa" },
      role: "member",
      capabilities: { isolatedComputers: true },
    });
  }) as unknown as typeof fetch;
}

/** Words an English sentence has and a Portuguese one does not. */
const ENGLISH =
  /\b(the|your|you|and|with|for this|None|No rules|Nothing|Settings|Goals|Memory|Routines|Sharing|Manage|Pinned|Hidden|Duplicate|Reset|Delete|Activity|Setup|Start a|Active|Notifications)\b/i;

function draw(component: () => React.ReactNode) {
  const root = createRootRoute({ component: component as never });
  const router = createRouter({
    routeTree: root,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

function englishOnScreen(root: HTMLElement): string[] {
  const found: string[] = [];
  const walker = document.createTreeWalker(root, 4);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = (node.textContent ?? "").trim();
    if (!text || text.includes("Zzz")) continue;
    if (/^(script|style)$/i.test((node as Text).parentElement?.tagName ?? ""))
      continue;
    if (ENGLISH.test(text)) found.push(text.slice(0, 120));
  }
  for (const element of Array.from(root.querySelectorAll("[aria-label]"))) {
    const value = element.getAttribute("aria-label") ?? "";
    if (ENGLISH.test(value)) found.push(`aria-label: ${value}`);
  }
  return found;
}

async function inPortuguese(component: () => React.ReactNode, settle = 700) {
  const missing = new Set<string>();
  const record = (_: readonly string[], __: string, key: string) =>
    void missing.add(key);
  i18n.options.saveMissing = true;
  i18n.on("missingKey", record);
  serve();
  const view = draw(component);
  await new Promise((resolve) => setTimeout(resolve, settle));
  i18n.off("missingKey", record);
  i18n.options.saveMissing = false;
  return { view, missing: [...missing].sort() };
}

test("/bots/:id has every text in Portuguese", async () => {
  const { BotProfileScreen } = await import(
    "../src/routes/_authed/_app/bots.$agentId.index"
  );
  const { view, missing } = await inPortuguese(() => (
    <BotProfileScreen agentId="ada" />
  ));
  expect(missing).toEqual([]);
  expect(englishOnScreen(view.container)).toEqual([]);
  // The page did draw: its own sections are there, not an empty shell.
  expect(view.container.textContent).toContain("Configurações deste agente");
});

const SUBPAGES = [
  {
    name: "goals",
    module: "@/routes/_authed/_app/bots.$agentId.responsibilities",
    component: "ResponsibilitiesPage",
    marker: "Metas",
  },
  {
    name: "reaching you",
    module: "@/routes/_authed/_app/bots.$agentId.reach",
    component: "ReachPage",
    marker: "Como falar com você",
  },
  {
    name: "memory",
    module: "@/routes/_authed/_app/bots.$agentId.memory",
    component: "MemoryPage",
    marker: "Memória",
  },
  {
    name: "approval rules",
    module: "@/routes/_authed/_app/bots.$agentId.approvals",
    component: "ApprovalRulesPage",
    marker: "Regras de aprovação",
  },
  {
    name: "routines",
    module: "@/routes/_authed/_app/bots.$agentId.routines",
    component: "RoutinesPage",
    marker: "Rotinas",
  },
  {
    name: "skills and access",
    module: "@/routes/_authed/_app/bots.$agentId.access",
    component: "AccessPage",
    marker: "Habilidades e acesso",
  },
  {
    name: "sharing",
    module: "@/routes/_authed/_app/bots.$agentId.sharing",
    component: "SharingPage",
    marker: "Compartilhamento",
  },
  {
    name: "setup",
    module: "@/routes/_authed/_app/bots.$agentId.setup",
    component: "SetupPage",
    marker: "Configuração",
  },
  {
    name: "activity",
    module: "@/routes/_authed/_app/bots.$agentId.activity",
    component: "ActivityPage",
    marker: "Atividade",
  },
] as const;

for (const page of SUBPAGES) {
  test(`/bots/:id/${page.name} has every text in Portuguese`, async () => {
    const module = (await import(page.module)) as Record<
      string,
      (props: { agentId: string }) => React.ReactNode
    >;
    const Page = module[page.component];
    if (!Page) throw new Error(`${page.component} is not exported`);
    const { view, missing } = await inPortuguese(() => <Page agentId="ada" />);
    expect(missing).toEqual([]);
    expect(englishOnScreen(view.container)).toEqual([]);
    expect(view.container.textContent).toContain(page.marker);
  });
}

test("the composer has every text in Portuguese", async () => {
  const { Composer } = await import("@/components/channels/composer/composer");
  const { view, missing } = await inPortuguese(() => (
    <Composer compact onAttachFiles={async () => {}} onSubmit={() => {}} />
  ));
  expect(missing).toEqual([]);
  expect(englishOnScreen(view.container)).toEqual([]);
  expect(view.getByRole("textbox", { name: "Mensagem" })).toBeTruthy();
  expect(view.getByRole("button", { name: "Anexar um arquivo" })).toBeTruthy();
});

test("/bots has every text in Portuguese", async () => {
  const { BotsScreen } = await import("../src/routes/_authed/_app/bots.index");
  const { view, missing } = await inPortuguese(() => (
    <BotsScreen creating={false} onClose={() => {}} onCreated={() => {}} />
  ));
  expect(missing).toEqual([]);
  expect(englishOnScreen(view.container)).toEqual([]);
  // It drew the page, not the router's error screen.
  expect(view.container.textContent).toContain("Seus");
});

test("the check sees an English sentence", () => {
  const holder = document.createElement("div");
  holder.innerHTML = "<p>Your agents</p><p>Seus agentes</p>";
  expect(englishOnScreen(holder)).toEqual(["Your agents"]);
});

test("the check sees a key with no Portuguese", async () => {
  const { missing } = await inPortuguese(
    () => <p>{i18n.t("A sentence nobody translated")}</p>,
    100,
  );
  expect(missing).toEqual(["A sentence nobody translated"]);
});
