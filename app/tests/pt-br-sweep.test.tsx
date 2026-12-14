import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import { AccountsPanel } from "@/components/accounts/accounts-panel";
import { AppSidebar } from "@/components/app-sidebar/app-sidebar";
import { ConversationAllowances } from "@/components/approvals/conversation-allowances";
import { ApprovalSettings } from "@/components/approvals/settings";
import { Composer } from "@/components/channels/composer/composer";
import { ConversationModelMenu } from "@/components/channels/conversation-model-menu";
import { WorkingNow } from "@/components/channels/working-now";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import { SkillsPage } from "@/components/manage/skills-page";
import { RoutinesList } from "@/components/routines/routines-list";
import { SidebarInset } from "@/components/ui/sidebar";
import { MyUsageBody } from "@/components/usage/my-usage";
import i18n from "@/i18n";
import { accountKeys } from "@/lib/accounts/queries";
import { agentKeys } from "@/lib/agents/queries";
import { approvalInboxOptions } from "@/lib/approvals";
import { authKeys } from "@/lib/auth/queries";
import { channelKeys } from "@/lib/channels/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { identityKeys } from "@/lib/identity/queries";
import { pluginKeys } from "@/lib/plugins/queries";
import { routineKeys } from "@/lib/routines/queries";
import type { UsageEnvelope } from "@/lib/usage/model";
import { usageKeys } from "@/lib/usage/queries";
import { Route as ConnectionsRoute } from "@/routes/_authed/_app/connections.index";
import { settleReactWork } from "./settle-react-work";

/**
 * NOTHING IN ENGLISH REACHES A PERSON READING IN PORTUGUESE (#10).
 *
 * `routes-i18n-pt-br.test.ts` already proves that every `t("…")` key a route uses has a Portuguese
 * entry. It cannot see the other half: text that never went through `t()` at all — a word typed
 * straight into the JSX, an `aria-label`, a `title`, a `placeholder`, an `alt`. Those render in
 * English with no key to be missing, and no static scan of `t()` calls will ever find them.
 *
 * So this renders the real screens, in Portuguese, and reads what a person would actually see and
 * hear. The rendered screen is the authority: a string that is in the DOM is English on somebody's
 * screen, whatever the source intended.
 */

const NativeResponse = globalThis.Response;
const SOURCE = join(import.meta.dir, "..", "src");
const ptBR = JSON.parse(
  readFileSync(join(SOURCE, "i18n/locales/pt-BR.json"), "utf8"),
) as Record<string, string>;

/** Every Portuguese sentence the catalogue knows: if a rendered string is one of them, it is fine. */
const TRANSLATED = new Set(Object.values(ptBR).map((value) => value.trim()));

/**
 * Words that are English and are NOT Portuguese. Short and unambiguous on purpose: a word spelled
 * the same in both languages ("total", "status", "app", "menu") would flag translated text, and a
 * check that cries wolf is a check somebody turns off.
 *
 * `the`/`your`/`with` and friends do the heavy lifting: they are function words, so a single one in
 * a sentence means the sentence is English, and they never appear in Portuguese prose.
 */
const ENGLISH = [
  "account",
  "account's",
  "accounts",
  "add",
  "agent",
  "agents",
  "allowed",
  "always",
  "and",
  "are",
  "back",
  "before",
  "browser",
  "cancel",
  "cannot",
  "change",
  "choose",
  "close",
  "connect",
  "connected",
  "copy",
  "create",
  "delete",
  "disabled",
  "does",
  "done",
  "download",
  "edit",
  "email",
  "enabled",
  "error",
  "failed",
  "for",
  "from",
  "here",
  "how",
  "into",
  "learn",
  "loading",
  "message",
  "model",
  "models",
  "more",
  "name",
  "never",
  "new",
  "next",
  "not",
  "now",
  "off",
  "open",
  "opened",
  "or",
  "out",
  "password",
  "please",
  "remove",
  "rename",
  "retry",
  "save",
  "saved",
  "search",
  "send",
  "settings",
  "show",
  "sign",
  "skill",
  "skills",
  "some",
  "start",
  "started",
  "stop",
  "stopped",
  "the",
  "then",
  "there",
  "this",
  "to",
  "try",
  "upload",
  "usage",
  "use",
  "used",
  "view",
  "waiting",
  "was",
  "when",
  "will",
  "with",
  "without",
  "you",
  "your",
];

const ENGLISH_WORD = new RegExp(`\\b(?:${ENGLISH.join("|")})\\b`, "i");

/**
 * WHAT MAY LEGITIMATELY STAY IN ENGLISH.
 *
 * Vendor and product names are not translations waiting to happen — they are the names a person
 * already knows, and "Traduzir" beside them would be wrong. Technical nouns the product uses in
 * Portuguese on purpose belong here too.
 */
const ALLOWED: RegExp[] = [
  /\b(?:Turno|OpenBot|Claude|ChatGPT|OpenAI|Anthropic|Gemini|GitHub|GitLab|Slack|Teams|Microsoft|Google|Gmail|Notion|Linear|Figma|Vercel|Netlify|WordPress|WhatsApp|Telegram|Discord|xAI|Grok|DeepSeek|Mistral|Groq|OpenRouter|Ollama|Firecrawl|Exa|Parallel|Composio|Arcade|Zapier|Make|n8n|AWS|Azure|Cloudflare|Docker|Kubernetes|Linux|macOS|Windows|iOS|Android|Safari|Chrome|Firefox|Edge|Tailscale|Hermes|CopilotKit|APK|QR|PDF|CSV|JSON|API|URL|ID|SKU|MCP|BYOK|LLM|SDK|CLI|GPU|CPU|RAM|SSD|OAuth|SAML|SSO|TLS|SSL|HTTP|HTTPS|UTF|Base64|Markdown|Tailwind|React|Next|TypeScript|JavaScript|Bun|Node|Postgres|PostgreSQL|Redis|Supabase|Render|Stripe|Pix|Boleto|CPF|CNPJ)\b/,
  // A file name, a path, a URL, a command, an e-mail or an identifier: not prose.
  /^[\w./:@#%&?=+~-]+$/,
  // Something a person must type or read exactly: a command, a key, a code.
  /```|`\w|\btailscale\b|\bcurl\b/i,
];

function isEnglish(text: string): boolean {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length < 3) return false;
  if (!ENGLISH_WORD.test(clean)) return false;
  if (ALLOWED.some((pattern) => pattern.test(clean))) return false;
  if (TRANSLATED.has(clean)) return false;
  return true;
}

/** Every string a person can see or hear in one rendered screen, with where it came from. */
function readScreen(root: HTMLElement): { kind: string; text: string }[] {
  const found: { kind: string; text: string }[] = [];
  const walker = root.ownerDocument.createTreeWalker(
    root,
    // 4 = NodeFilter.SHOW_TEXT
    4,
  );
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.textContent?.replace(/\s+/g, " ").trim() ?? "";
    if (text) found.push({ kind: "text", text });
  }
  for (const element of root.querySelectorAll("*")) {
    for (const name of [
      "aria-label",
      "title",
      "placeholder",
      "alt",
      "aria-description",
    ]) {
      const value = element.getAttribute(name)?.replace(/\s+/g, " ").trim();
      if (value) found.push({ kind: name, text: value });
    }
  }
  return found;
}

/** The English of one screen, with duplicates dropped so a shared word is reported once. */
function englishIn(root: HTMLElement): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const { kind, text } of readScreen(root)) {
    if (!isEnglish(text)) continue;
    const key = `${kind}: ${text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(key);
  }
  return out;
}

/** The app's socket, which nothing here answers: the words are what this file is about. */
class QuietSocket {
  static readonly OPEN = 1;
  readyState = 0;
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  send() {}
  close() {}
}

let originalSocket: typeof WebSocket;
let originalFetch: typeof fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost:3010" });
  originalSocket = globalThis.WebSocket;
  globalThis.WebSocket = QuietSocket as unknown as typeof WebSocket;
  /*
   * NOTHING HERE GOES TO A SERVER. Every screen is drawn from the cache primed above; a read that
   * still asks (a channel list, a quota) gets an empty answer rather than a connection error.
   */
  originalFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(async () => NativeResponse.json({}), {
    preconnect: () => undefined,
  });
});
afterAll(async () => {
  await settleReactWork();
  globalThis.WebSocket = originalSocket;
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

let client: QueryClient;

beforeEach(async () => {
  await i18n.changeLanguage("pt-BR");
  client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Infinity },
      mutations: { retry: false },
    },
  });
  // The fixtures every screen shares: a signed-in person, a team deployment, no hidden Bots.
  client.setQueryData(authKeys.currentUser(), {
    id: "user-1",
    email: "maya@example.com",
    name: "Maya",
    image: null,
  });
  client.setQueryData(deploymentKeys.capabilities(), {
    edition: "team",
    workspaceMode: "company",
  });
  client.setQueryData(agentKeys.list(false), []);
  client.setQueryData(agentKeys.list(true), []);
});

afterEach(async () => {
  cleanup();
  client.clear();
  /*
   * AWAITED, NOT FIRED AND FORGOTTEN. `void i18n.changeLanguage("en")` starts a language change that
   * finishes on a later tick, so it could land after the next test's `beforeEach` had already asked
   * for pt-BR — and that test then read English while asserting Portuguese. Awaiting it puts the
   * change before anything else.
   */
  await i18n.changeLanguage("en");
});

/** Renders a screen inside the router its links expect, and waits for it to settle. */
async function draw(element: React.ReactNode) {
  const root = createRootRoute({ component: Outlet });
  const stub = (path: string) =>
    createRoute({ getParentRoute: () => root, path, component: () => null });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: "/",
        component: () => <>{element}</>,
      }),
      stub("/$"),
      stub("/settings/$page"),
      stub("/admin/$page"),
      stub("/bots/$botId"),
      stub("/channel/$channelId"),
      stub("/routines"),
      stub("/connections"),
      stub("/capabilities"),
    ]),
  });
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  await settleReactWork();
  return view;
}

const envelope = (): UsageEnvelope => ({
  month: "2026-11",
  months: ["2026-11"],
  fx: { day: "2026-11-11", brlPerUsdE4: 54_200 },
  rows: [
    {
      agentId: "a1",
      agentName: "Pesquisador",
      userId: "u1",
      userName: "Marina",
      provider: "openai",
      model: "gpt-5.6-terra",
      source: "person_key",
      calls: 12,
      inputTokens: 120_000,
      outputTokens: 8_000,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costMicroUsd: 2_300_000,
      costBrlMicro: 12_466_000,
      unpricedCalls: 0,
      priced: true,
    },
  ],
  totals: {
    calls: 12,
    inputTokens: 120_000,
    outputTokens: 8_000,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costMicroUsd: 2_300_000,
    costBrlMicro: 12_466_000,
    unpricedCalls: 0,
  },
  budgets: [],
  planQuota: [
    {
      provider: "chatgpt",
      plan: "Plus",
      fetchedAt: new Date().toISOString(),
      windows: [{ key: "session", usedPercent: 40, resetAt: null }],
    },
  ],
});

test("Meu uso draws no English", async () => {
  const view = await draw(
    <MyUsageBody data={envelope()} isAdmin={false} locale="pt-BR" />,
  );
  expect(englishIn(view.container)).toEqual([]);
});

test("Meu uso vazio draws no English", async () => {
  const empty = envelope();
  const view = await draw(
    <MyUsageBody
      data={{
        ...empty,
        rows: [],
        totals: { ...empty.totals, calls: 0, costMicroUsd: 0, costBrlMicro: 0 },
        planQuota: [],
      }}
      isAdmin={false}
      locale="pt-BR"
    />,
  );
  expect(englishIn(view.container)).toEqual([]);
});

test("as permissões da conversa não deixam inglês", async () => {
  client.setQueryData(approvalInboxOptions().queryKey, {
    enabled: true,
    requests: [],
    rules: [],
    teamRules: [],
    conversationGrants: [
      {
        id: "grant-slack",
        threadId: "thread-1",
        botId: "assistant",
        toolRef: "composio-slack/SLACK_SEND_MESSAGE",
        effect: "write",
        scope: "composio-slack",
        kind: "sending",
        createdAt: "2026-11-09T10:00:00.000Z",
      },
      {
        id: "grant-gmail",
        threadId: "thread-1",
        botId: "assistant",
        toolRef: "composio-gmail/GMAIL_SEND_EMAIL",
        effect: "write",
        scope: "composio-gmail",
        kind: "sending",
        createdAt: "2026-11-09T10:00:00.000Z",
      },
    ],
    questions: [],
  });
  const view = await draw(<ConversationAllowances threadId="thread-1" />);
  expect(englishIn(view.container)).toEqual([]);
});

test("Minhas aprovações draws no English", async () => {
  client.setQueryData(approvalInboxOptions().queryKey, {
    enabled: true,
    preferences: {
      enabled: true,
      autoReview: false,
      hostCommands: "ask",
    },
    rules: [],
    teamRules: [],
    requests: [],
    questions: [],
  });
  const view = await draw(<ApprovalSettings />);
  expect(englishIn(view.container)).toEqual([]);
});

test("Minhas aprovações vazio draws no English", async () => {
  client.setQueryData(approvalInboxOptions().queryKey, {
    enabled: true,
    rules: [],
    teamRules: [],
    requests: [],
    questions: [],
  });
  const view = await draw(<ApprovalSettings />);
  expect(englishIn(view.container)).toEqual([]);
});

test("Habilidades draws no English", async () => {
  client.setQueryData(pluginKeys.page(), {
    skills: [
      {
        slug: "resumo",
        name: "Resumo",
        description: "Resume o que aconteceu.",
        scope: "personal",
        enabled: true,
        grantedTo: [],
        instructions: "",
        tools: [],
        proposed: false,
      },
    ],
    servers: [],
    apps: [],
  });
  const view = await draw(<SkillsPage />);
  expect(englishIn(view.container)).toEqual([]);
});

test("Habilidades vazia draws no English", async () => {
  client.setQueryData(pluginKeys.page(), {
    catalogue: [],
    servers: [],
    skills: [],
    botsMayCallBack: true,
    redirectUri: null,
  });
  const view = await draw(<SkillsPage />);
  expect(englishIn(view.container)).toEqual([]);
});

test("Rotinas draws no English", async () => {
  client.setQueryData(routineKeys.list(), {
    routines: [
      {
        id: "r1",
        agentId: "a1",
        schedule: "0 9 * * *",
        timezone: "America/Sao_Paulo",
        instruction: "Resuma o dia.",
        title: "Resumo diário",
        channel: {
          id: "c1",
          name: "Assistente",
          title: "Assistente",
          gone: false,
        },
        enabled: true,
        nextRunAt: "2026-11-16T12:00:00.000Z",
        lastRun: null,
      },
    ],
    sweep: { lastSweptAt: null, working: false },
  });
  const view = await draw(<RoutinesList />);
  await waitFor(() => expect(view.container.textContent).toContain("Resumo"));
  expect(englishIn(view.container)).toEqual([]);
});

test("o seletor de modelo draws no English", async () => {
  const view = await draw(
    <ConversationModelMenu
      catalogue={{
        provider: "openai",
        source: "openai",
        exposure: "all",
        default: "gpt-5.6-terra",
        models: [
          {
            id: "gpt-5.6-terra",
            label: "GPT-5.6 Terra",
            vendor: "openai",
            provider: "openai",
            efforts: ["low", "high"],
            defaultEffort: "high",
          },
        ],
        choosable: true,
        usable: true,
      }}
      value={{ model: "gpt-5.6-terra", effort: null }}
      onChange={() => {}}
    />,
  );
  // Closed, the trigger is the only thing drawn; the popup's own words are checked by opening it.
  expect(englishIn(view.container)).toEqual([]);
});

test("a barra lateral draws no English", async () => {
  client.setQueryData(channelKeys.list(), {
    pages: [
      {
        channels: [
          {
            id: "c1",
            name: "Assistente",
            agentIds: ["a1"],
            threadId: "t1",
            active: true,
            lastMessageAt: "2026-11-15T12:00:00.000Z",
            summary: null,
            lastMessage: null,
            lastMessageAgentId: null,
            createdAt: "2026-11-15T11:00:00.000Z",
            pinned: false,
            lastReadAt: null,
            busy: true,
          },
        ],
        nextCursor: null,
      },
    ],
    pageParams: [""],
  });
  const view = await draw(
    <SidebarShell className="h-svh" name="sweep" width="340px">
      <AppSidebar />
      <SidebarInset>
        <p>conteúdo</p>
      </SidebarInset>
    </SidebarShell>,
  );
  await waitFor(() =>
    expect(
      view.container.querySelector('[data-slot="sidebar-wrapper"]'),
    ).toBeTruthy(),
  );
  expect(englishIn(view.container)).toEqual([]);
});

test("Conexões draws no English", async () => {
  client.setQueryData(pluginKeys.page(), {
    catalogue: [],
    servers: [],
    skills: [],
    botsMayCallBack: true,
    redirectUri: null,
  });
  client.setQueryData(pluginKeys.connections(), {
    connections: [],
    redirectUri: null,
  });
  client.setQueryData(identityKeys.links(), []);
  client.setQueryData(identityKeys.providers(), {
    providers: [],
    available: false,
  });
  const ConnectionsComponent = ConnectionsRoute.options
    .component as React.ComponentType;
  const view = await draw(<ConnectionsComponent />);
  await waitFor(() => expect(view.container.textContent).toContain("Conexões"));
  expect(englishIn(view.container)).toEqual([]);
});

test("o aviso de Bot trabalhando draws no English", async () => {
  const view = await draw(
    <WorkingNow
      channels={[
        {
          id: "c1",
          name: "Assistente",
          agentIds: ["a1"],
          threadId: "t1",
          active: true,
          lastMessageAt: "2026-11-15T12:00:00.000Z",
          summary: "Pedido",
          lastMessage: null,
          lastMessageAgentId: null,
          createdAt: "2026-11-15T11:00:00.000Z",
          pinned: false,
          lastReadAt: null,
          busy: true,
        },
      ]}
    />,
  );
  await waitFor(() =>
    expect(view.container.textContent).toContain("trabalhando"),
  );
  expect(englishIn(view.container)).toEqual([]);
});

test("o campo de mensagem draws no English", async () => {
  const view = await draw(
    <Composer
      agents={[{ id: "a1", name: "Pesquisador" } as never]}
      channelId="c1"
      onSubmit={() => {}}
    />,
  );
  await waitFor(() =>
    expect(view.container.querySelector('[data-slot="composer"]')).toBeTruthy(),
  );
  expect(englishIn(view.container)).toEqual([]);
});

test("Ajustes › Contas draws no English", async () => {
  client.setQueryData(accountKeys.providers("me"), [
    {
      vendor: "openai",
      label: "ChatGPT / OpenAI",
      keyProvider: "openai-api",
      subscriptionProvider: "openai-codex",
      keyUrl: null,
      perPersonKey: true,
      acceptsSubscription: true,
      available: true,
    },
  ]);
  client.setQueryData(accountKeys.list("me"), { accounts: [], strategies: {} });
  client.setQueryData(usageKeys.mine(undefined), envelope());
  const view = await draw(<AccountsPanel scope="me" />);
  await waitFor(() =>
    expect(view.container.textContent).toContain("Adicionar conta"),
  );
  expect(englishIn(view.container)).toEqual([]);
});
