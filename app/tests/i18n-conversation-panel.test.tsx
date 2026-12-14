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
    if (path === "/api/admin/enterprise/me")
      return json({
        capabilities: { isolatedComputers: false },
        enforced: false,
      });
    if (path === "/api/agents") return json({ agents: [AGENT] });
    if (path === "/api/agents/ada") return json({ agent: AGENT });
    if (path.startsWith("/api/computers/") && path.endsWith("/status"))
      return json({ botId: "ada", state: "ready" });
    if (path.startsWith("/api/computers/") && path.includes("/files"))
      return json({ path: "", entries: [], truncated: false });
    if (path.startsWith("/api/plugins/for/"))
      return json({
        tools: [
          {
            ref: "slack/post_message",
            toolName: "Post message",
            description: "",
            inputSchema: {},
          },
        ],
        skills: [{ slug: "pdf", title: "PDF", summary: "", instructions: "" }],
      });
    if (path === "/api/capabilities")
      return json({ edition: "team", projects: false });
    // Every list a Bot's page reads, empty, and its two state objects: a superset, so whichever
    // key a query unwraps is there. What the page says then is its own empty and quiet states.
    return json({
      teamBots: [],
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
      user: {
        id: "u1",
        role: "member",
        email: "a@b.c",
        name: "Pessoa",
        capabilities: { isolatedComputers: false },
      },
      role: "member",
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

const PANEL_TEXT = {
  activity: "Nada ainda",
  browser: "Esperando a tela do agente",
  files: "Esta conversa ainda não tem arquivos.",
  agent: "Cérebro",
} as const;

test("the panel's tabs are named in Portuguese", async () => {
  const { PanelTabs } = await import(
    "../src/components/channels/conversation-panel"
  );
  const { view, missing } = await inPortuguese(() => (
    <PanelTabs
      onTab={() => {}}
      tab="activity"
      tabs={["activity", "browser", "terminal", "files", "agent"]}
    />
  ));
  expect(missing).toEqual([]);
  const names = Array.from(view.container.querySelectorAll("[role=tab]")).map(
    (tab) => tab.getAttribute("aria-label"),
  );
  expect(names).toEqual([
    "Atividade",
    "Navegador",
    "Terminal",
    "Arquivos",
    "Agente",
  ]);
  expect(englishOnScreen(view.container)).toEqual([]);
});

for (const tab of [
  "activity",
  "browser",
  "terminal",
  "files",
  "agent",
] as const) {
  test(`the ${tab} tab has every text in Portuguese`, async () => {
    const { PanelBody } = await import(
      "../src/components/channels/conversation-panel"
    );
    const { view, missing } = await inPortuguese(
      () => (
        <PanelBody
          agentId="ada"
          channelId="c1"
          name="Ada"
          tab={tab}
          threadId="t1"
        />
      ),
      900,
    );
    expect(missing).toEqual([]);
    expect(englishOnScreen(view.container)).toEqual([]);
    // It drew the tab, not the router's error screen.
    const expected = PANEL_TEXT[tab as keyof typeof PANEL_TEXT];
    if (expected) expect(view.container.textContent).toContain(expected);
  });
}

test("the Agent tab no longer repeats the sidebar", async () => {
  const { PanelBody } = await import(
    "../src/components/channels/conversation-panel"
  );
  const { view } = await inPortuguese(
    () => (
      <PanelBody
        agentId="ada"
        channelId="c1"
        name="Ada"
        tab="agent"
        threadId="t1"
      />
    ),
    900,
  );
  const text = view.container.textContent ?? "";
  expect(text).not.toContain("Nova conversa");
  expect(text).not.toContain("Abrir Ada");
  for (const section of ["Cérebro", "Sabe", "Faz", "Regras"])
    expect(text).toContain(section);
  // The count of apps and skills stays on one line; the loose tags moved out of Sabe.
  expect(text).toContain("Habilidades e acesso");
  expect(text).toContain("1 habilidade, 1 app");
});

test("the bar's menu items are in Portuguese", async () => {
  const { useConversationMenu } = await import(
    "../src/components/channels/conversation-actions"
  );
  const { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } =
    await import("../src/components/ui/dropdown-menu");
  function Menu() {
    const menu = useConversationMenu({
      channelId: "c1",
      leave: async () => {},
      name: "Ada",
      title: "Ada",
    });
    return (
      <DropdownMenu open>
        <DropdownMenuTrigger render={<button type="button">m</button>} />
        <DropdownMenuContent>{menu.items}</DropdownMenuContent>
        {menu.dialog}
      </DropdownMenu>
    );
  }
  const { view, missing } = await inPortuguese(() => <Menu />);
  expect(missing).toEqual([]);
  const text = document.body.textContent ?? "";
  expect(text).toContain("Fixar conversa");
  expect(text).toContain("Excluir conversa…");
  expect(englishOnScreen(document.body)).toEqual([]);
  view.unmount();
});

test("the effort is named in Portuguese", async () => {
  const { effortLabel } = await import("../src/lib/models/effort");
  await i18n.changeLanguage("pt-BR");
  expect(effortLabel("medium")).toBe("Médio");
});

test("the check sees an English sentence", () => {
  const holder = document.createElement("div");
  holder.innerHTML = "<p>Nothing yet. Your agent</p><p>Nada ainda</p>";
  expect(englishOnScreen(holder)).toEqual(["Nothing yet. Your agent"]);
});

test("agent settings open and return inside the conversation panel", async () => {
  const { fireEvent, waitFor } = await import("@testing-library/react");
  const { PanelBody } = await import(
    "../src/components/channels/conversation-panel"
  );
  const { view } = await inPortuguese(() => (
    <div>
      <p>Conversa preservada</p>
      <PanelBody
        agentId="ada"
        channelId="c1"
        name="Ada"
        tab="agent"
        threadId="t1"
      />
    </div>
  ));
  /*
   * "Memórias" only exists where the deployment offers Hermes learning (#376, D05); this stub's
   * `/api/capabilities` does not, and the row's absence is asserted below.
   */
  for (const [label, title] of [
    ["Rotinas", "Rotinas"],
    ["Habilidades e acesso", "Habilidades e acesso"],
    ["Instruções", "Configuração"],
    ["Conhecimento", "Conhecimento"],
    ["Regras de aprovação", "Regras de aprovação"],
  ] as const) {
    fireEvent.click(view.getByRole("button", { name: new RegExp(label) }));
    await waitFor(() =>
      expect(view.getByRole("heading", { name: title })).toBeTruthy(),
    );
    expect(view.getByText("Conversa preservada")).toBeTruthy();
    fireEvent.click(view.getByRole("button", { name: "Voltar" }));
    await waitFor(() =>
      expect(
        view.getByRole("button", { name: new RegExp(label) }),
      ).toBeTruthy(),
    );
  }
  expect(view.queryByRole("button", { name: /Memórias/ })).toBeNull();
});
