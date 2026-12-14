import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "@/i18n";
import { settleReactWork } from "./settle-react-work";
import { vendoredMarkFor } from "./vendored-marks";

/*
 * Admin, Providers puts the company's AI accounts first: accounts, then the default model and the
 * allowed models grouped by the provider that serves them, then usage. The legacy installation
 * screen was removed (#214), so the page has no folded form at the end. Checked with no account,
 * one, and accounts at two providers, in Portuguese, with no English left on the page or in the
 * labels it hands to assistive technology.
 */
mock.module("@/lib/marks", () => ({ markFor: vendoredMarkFor }));
const { ProvidersPage } = await import("@/components/admin/providers-page");

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await i18n.changeLanguage("en");
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

const PROVIDERS = [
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
  {
    vendor: "xai",
    label: "xAI Grok",
    keyProvider: "xai",
    subscriptionProvider: "xai-oauth",
    keyUrl: null,
    perPersonKey: true,
    acceptsSubscription: true,
    available: true,
  },
];
const account = (n: number, vendor: string, kind: string) => ({
  id: `00000000-0000-4000-8000-00000000000${n}`,
  provider: vendor,
  vendor,
  label: `Conta ${n}`,
  kind,
  priority: 0,
  status: "ok",
  pausedUntil: null,
  lastError: null,
  accountIdentifier: null,
});

type Case = "none" | "one" | "two";

function serve(which: Case) {
  const accounts =
    which === "none"
      ? []
      : which === "one"
        ? [account(1, "openai", "subscription")]
        : [account(1, "openai", "subscription"), account(2, "xai", "api_key")];
  const models =
    which === "none"
      ? [{ id: "gpt-5.6-terra", label: "GPT-5.6 Terra", vendor: "openai" }]
      : which === "one"
        ? [
            {
              id: "gpt-6-sol",
              label: "GPT-6 Sol",
              vendor: "openai",
              provider: "openai",
              account: { id: "a1", label: "Conta 1", via: "subscription" },
            },
            {
              id: "gpt-5.6-terra",
              label: "GPT-5.6 Terra",
              vendor: "openai",
              provider: "openai",
              account: { id: "a1", label: "Conta 1", via: "subscription" },
            },
          ]
        : [
            {
              id: "gpt-6-sol",
              label: "GPT-6 Sol",
              vendor: "openai",
              provider: "openai",
              account: { id: "a1", label: "Conta 1", via: "subscription" },
            },
            {
              id: "gpt-5.6-api",
              label: "GPT-5.6 API",
              vendor: "openai",
              provider: "openai",
              account: { id: "a3", label: "Chave da OpenAI", via: "key" },
            },
            {
              id: "grok-4",
              label: "Grok 4",
              vendor: "xai",
              provider: "xai",
              account: { id: "a2", label: "Conta 2", via: "key" },
            },
          ];
  const puts: unknown[] = [];
  let defaultProvider = which === "two" ? "xai" : "openai";
  let defaultModel = which === "two" ? "grok-4" : models[0]?.id;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (init?.method === "PUT" && path === "/api/admin/model-settings") {
      const body = JSON.parse(String(init.body)) as {
        provider: string;
        model: string;
      };
      puts.push(body);
      defaultProvider =
        body.provider === "openai-chatgpt" ? "openai" : body.provider;
      defaultModel = body.model;
      return Response.json({});
    }
    if (path === "/api/admin/model-accounts/providers")
      return Response.json({ providers: PROVIDERS });
    if (path === "/api/admin/model-accounts")
      return Response.json({ accounts, strategies: {} });
    if (path === "/api/models")
      return Response.json({
        provider: "openai",
        source: "install",
        exposure: "allowed",
        default: defaultModel,
        models,
        choosable: models.length > 1,
        usable: true,
      });
    if (path === "/api/models/available")
      return Response.json({
        provider: "openai",
        source: "openai",
        exposure: "allowed",
        default: defaultModel,
        defaultProvider,
        accountBacked: which !== "none",
        listed: true,
        models,
      });
    if (path === "/api/admin/enterprise")
      return Response.json({
        capabilities: [],
        settings: {
          ssoRequired: false,
          actionRecording: false,
          inactiveComputerDays: 30,
          modelAllowlist: { enabled: false, models: [] },
          mcpAllowlist: { enabled: false, servers: [] },
          skillSharing: false,
          proactiveDailyRuns: 24,
          modelSelection: false,
        },
        groups: [],
        network: [],
        defaultDestinations: [],
        mcpServers: [],
        builtInModel: "openai/gpt-5.6-terra",
        scim: {
          configured: false,
          connectionId: "d",
          baseUrl: null,
          rotating: false,
        },
        otel: { configured: false },
        actionRecordRetentionDays: 90,
      });
    if (path.startsWith("/api/admin/enterprise/models/usage"))
      return Response.json({ days: 30, summary: [], recent: [] });
    return Response.json({ error: "not served" }, { status: 404 });
  }) as unknown as typeof fetch;
  return puts;
}

async function open(which: Case) {
  const puts = serve(which);
  await i18n.changeLanguage("pt-BR");
  const router = createRouter({
    routeTree: createRootRoute({ component: ProvidersPage }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  // The page names itself twice now: in the trail of the bar and in its heading.
  await view.findByRole("heading", { name: "Contas de IA da empresa" });
  return { view, puts };
}

const ENGLISH = [
  "Company AI accounts",
  "Default model",
  "Connect the AI accounts",
  "+ Add account",
  "No company account yet.",
  "Toggle sidebar",
  "Close",
];

test("the accounts come first, and the legacy installation screen is gone", async () => {
  const { view } = await open("none");
  // The section titles, in the order they sit on the page.
  const titles = [...view.container.querySelectorAll("h2")].map((node) =>
    node.textContent?.trim(),
  );
  const at = (title: string) => titles.indexOf(title);
  expect(at("Contas")).toBeGreaterThanOrEqual(0);
  expect(at("Contas")).toBeLessThan(at("Modelo padrão"));
  expect(at("Modelo padrão")).toBeLessThan(at("Nas conversas"));
  // #214: the old providers directory and its form are not on the page any more.
  expect(view.queryByText("IA da instalação")).toBeNull();
  expect(view.container.querySelector("details")).toBeNull();
});

test("with no account it says what the agents use, and offers adding one", async () => {
  const { view } = await open("none");
  expect(await view.findByText("Nenhuma conta da empresa ainda.")).toBeTruthy();
  expect(view.container.textContent).toContain(
    "Até você adicionar uma, os agentes usam a IA da instalação.",
  );
  expect(view.getByRole("button", { name: "+ Adicionar conta" })).toBeTruthy();
  expect(view.container.textContent).toContain(
    "Estes vêm da IA da instalação.",
  );
  for (const english of ENGLISH) expect(view.queryByText(english)).toBeNull();
});

test("with one account the models read as that provider's", async () => {
  const { view } = await open("one");
  expect(await view.findByText("Conta 1")).toBeTruthy();
  expect(view.container.textContent).toContain("De ChatGPT.");
  const trigger = view.getByRole("combobox", { name: "Modelo padrão" });
  expect(trigger.textContent).toContain("GPT-6 Sol");
});

test("with two providers the default model is grouped by each, and saved with its provider", async () => {
  const { view, puts } = await open("two");
  expect(await view.findByText("Conta 2")).toBeTruthy();
  expect(view.container.textContent).toContain(
    "Agrupados pela conta que serve cada modelo.",
  );
  const trigger = view.getByRole("combobox", { name: "Modelo padrão" });
  expect(trigger.textContent).toContain("Grok 4");
  const user = userEvent.setup({ document });
  await user.click(trigger);
  const list = await view.findByRole("listbox");
  expect(list.textContent).toContain("ChatGPT");
  /*
   * THE GROUP SPEAKS THE VENDOR'S NAME (#129). The heading used to read "xAI Grok", the name of the
   * product line; the person picks a vendor, and `brandName` now answers "xAI" for it, the same word
   * the provider list uses. Asserted on the label itself, not on the list text: "xAI" is a substring
   * of "xAI Grok", so a text match would keep passing if the heading drifted back.
   */
  const headings = [...list.querySelectorAll('[data-slot="select-label"]')].map(
    (label) => label.textContent?.trim(),
  );
  expect(headings).toEqual(["ChatGPT", "xAI"]);
  // A plan and a key of one vendor sit under one heading.
  expect(list.querySelectorAll('[data-slot="select-group"]').length).toBe(2);
  // Every account model can be the default; xAI saves under its own vendor.
  expect(
    view.getByRole("option", { name: "Grok 4" }).getAttribute("aria-disabled"),
  ).not.toBe("true");
  expect(view.container.textContent).not.toContain(
    "Por enquanto, só modelos da OpenAI, da Anthropic e do Google podem ser o padrão.",
  );
  await user.click(view.getByRole("option", { name: "GPT-6 Sol" }));
  await settleReactWork();
  expect(puts).toEqual([{ provider: "openai-chatgpt", model: "gpt-6-sol" }]);

  // The listing now reports that default; choosing xAI saves its own vendor.
  await user.click(trigger);
  const again = await view.findByRole("listbox");
  await user.click(within(again).getByRole("option", { name: "Grok 4" }));
  await settleReactWork();
  expect(puts).toEqual([
    { provider: "openai-chatgpt", model: "gpt-6-sol" },
    { provider: "xai", model: "grok-4" },
  ]);
});

test("the add-account sheet speaks Portuguese, including its close button", async () => {
  const { view } = await open("none");
  fireEvent.click(
    await view.findByRole("button", { name: "+ Adicionar conta" }),
  );
  const sheet = await view.findByRole("dialog");
  expect(sheet.textContent).toContain(
    "Escolha o provedor. Depois entre com a assinatura ou cole uma chave.",
  );
  expect(sheet.textContent).toContain("Fechar");
  expect(sheet.textContent).not.toContain("Close");
  expect(sheet.textContent).not.toContain("Depois cole a sua chave.");
});
