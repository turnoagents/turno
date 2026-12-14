import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { SetupChecklist } from "@/components/setup/setup-checklist";
import i18n from "@/i18n";

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3010" }));
afterAll(async () => {
  await i18n.changeLanguage("en");
  GlobalRegistrator.unregister();
});
afterEach(() => cleanup());

const rows = [
  {
    id: "intelligence",
    scope: "deployment",
    title: "Back end",
    required: true,
    status: "needs_setup",
    ready: false,
    detail: "Acme couldn't reach its back end. Check its address and key.",
    fix: {
      kind: "env",
      names: ["COPILOTKIT_API_URL", "COPILOTKIT_API_KEY"],
      docsUrl: "https://example.invalid/docs",
    },
  },
  {
    id: "model",
    scope: "deployment",
    title: "AI model",
    required: true,
    status: "needs_setup",
    ready: false,
    detail: "Without a model key, Acme can't answer.",
    fix: {
      kind: "env",
      names: ["OPENAI_API_KEY"],
      docsUrl: "https://example.invalid/docs",
      page: { label: "Credentials", path: "/admin/credentials" },
    },
  },
  {
    id: "computer",
    scope: "deployment",
    title: "Agent computer",
    required: false,
    status: "not_checked",
    ready: false,
    detail: "It's set up. A computer starts when an agent first needs one.",
    fix: { kind: "page", label: "Computers", path: "/admin/computers" },
  },
  {
    id: "apps",
    scope: "deployment",
    title: "More apps",
    required: false,
    status: "needs_setup",
    ready: false,
    detail: "Without it, people can connect only the apps an admin adds.",
    fix: {
      kind: "env",
      names: ["COMPOSIO_API_KEY"],
      docsUrl: "https://example.invalid/docs",
    },
  },
  {
    id: "chat",
    scope: "deployment",
    title: "Slack and Teams",
    required: false,
    status: "ready",
    ready: true,
    detail: "People can talk to Acme in Slack and Microsoft Teams.",
    fix: null,
  },
];

async function mount() {
  const original = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async () => Response.json({ checklist: { audience: "admin", rows } }),
    original,
  );
  const ui = render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <SetupChecklist openPage={() => {}} />
    </QueryClientProvider>,
  );
  await ui.findByText("Slack e Teams");
  globalThis.fetch = original;
  return ui;
}

test("the Getting started checklist reads in Portuguese, with no English left", async () => {
  await i18n.changeLanguage("pt-BR");
  const ui = await mount();
  const text = ui.container.textContent ?? "";
  for (const english of [
    "Required",
    "Needs setup",
    "Not checked",
    "Ready",
    "Check again",
    "Setup guide",
    "back end",
    "can't",
    "Without",
    "People can",
    "Set ",
    "then restart",
    "Or add",
    "Open ",
    "Back end",
    "AI model",
    "Agent computer",
  ])
    expect(text).not.toContain(english);
  expect(text).toContain("Obrigatório");
  expect(text).toContain("Verificar novamente");
  expect(text).toContain("Guia de configuração");
  expect(text).toContain("Acme não conseguiu acessar o servidor");
  expect(text).toContain(
    "Sem uma chave de modelo, Acme não consegue responder.",
  );
  expect(text).toContain("COPILOTKIT_API_URL");
});

test("the checklist keeps the server's English by default", async () => {
  await i18n.changeLanguage("en");
  const original = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async () => Response.json({ checklist: { audience: "admin", rows } }),
    original,
  );
  const ui = render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <SetupChecklist openPage={() => {}} />
    </QueryClientProvider>,
  );
  expect(await ui.findByText("Slack and Teams")).toBeTruthy();
  expect(ui.container.textContent).toContain(
    "Without a model key, Acme can't answer.",
  );
  globalThis.fetch = original;
});

/**
 * #376, D17: the home screen counted the person's own AI account as done while this page said
 * "Modelo de IA — Precisa de configuração". The row keeps the server's sentence and adds which key
 * it is about, so the two screens stop contradicting each other.
 */
test("with the person's own AI account, the model row says which key it means", async () => {
  await i18n.changeLanguage("pt-BR");
  const original = globalThis.fetch;
  globalThis.fetch = Object.assign(async (input: RequestInfo | URL) => {
    const path = String(input);
    if (path.startsWith("/api/me/model-accounts"))
      return Response.json({
        accounts: [
          {
            id: "acc-1",
            provider: "claude-code",
            vendor: "anthropic",
            label: "Claude",
            kind: "subscription",
            priority: 0,
            status: "ok",
            pausedUntil: null,
            lastError: null,
            accountIdentifier: "qa@turno.local",
          },
        ],
      });
    return Response.json({ checklist: { audience: "admin", rows } });
  }, original);
  const ui = render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <SetupChecklist openPage={() => {}} />
    </QueryClientProvider>,
  );
  await ui.findByText("Slack e Teams");
  await ui.findByText("Você usa a sua conta Claude.");
  expect(ui.container.textContent).not.toContain(
    "Sem uma chave de modelo, Acme não consegue responder.",
  );
  /*
   * #320: with a usable personal account, the model row shows "Você usa a sua conta X."
   * and is marked ready instead of showing "Precisa de configuração" or "Obrigatório".
   */
  const modelRow = ui.container.querySelector(
    '[data-setup-row="model"]',
  ) as HTMLElement;
  expect(modelRow.dataset.status).toBe("ready");
  expect(modelRow.textContent).toContain("Pronto");
  expect(modelRow.textContent).not.toContain("Precisa de configuração");
  expect(modelRow.textContent).not.toContain("Obrigatório");
  expect(modelRow.textContent).not.toMatch(/text-destructive/);
  globalThis.fetch = original;
});

test("in English, a usable personal AI account shows You use your X account and Ready (#320)", async () => {
  await i18n.changeLanguage("en");
  const original = globalThis.fetch;
  globalThis.fetch = Object.assign(async (input: RequestInfo | URL) => {
    const path = String(input);
    if (path.startsWith("/api/me/model-accounts"))
      return Response.json({
        accounts: [
          {
            id: "acc-1",
            provider: "openai",
            vendor: "openai",
            label: "CommandCode",
            kind: "subscription",
            priority: 0,
            status: "ok",
            pausedUntil: null,
            lastError: null,
            accountIdentifier: "ceo@turno.local",
          },
        ],
      });
    return Response.json({ checklist: { audience: "admin", rows } });
  }, original);
  const ui = render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <SetupChecklist openPage={() => {}} />
    </QueryClientProvider>,
  );
  await ui.findByText("Slack and Teams");
  await ui.findByText("You use your CommandCode account.");
  const modelRow = ui.container.querySelector(
    '[data-setup-row="model"]',
  ) as HTMLElement;
  expect(modelRow.dataset.status).toBe("ready");
  expect(modelRow.textContent).toContain("Ready");
  expect(modelRow.textContent).not.toContain("Needs setup");
  expect(modelRow.textContent).not.toContain("Required");
  globalThis.fetch = original;
});

test("with no account of their own, the model row says nothing extra", async () => {
  await i18n.changeLanguage("pt-BR");
  const original = globalThis.fetch;
  globalThis.fetch = Object.assign(async (input: RequestInfo | URL) => {
    const path = String(input);
    if (path.startsWith("/api/me/model-accounts"))
      return Response.json({ accounts: [] });
    return Response.json({ checklist: { audience: "admin", rows } });
  }, original);
  const ui = render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <SetupChecklist openPage={() => {}} />
    </QueryClientProvider>,
  );
  await ui.findByText("Slack e Teams");
  expect(ui.container.textContent).not.toContain("Você usa a sua conta");
  const modelRow = ui.container.querySelector(
    '[data-setup-row="model"]',
  ) as HTMLElement;
  expect(modelRow.textContent).toContain("Precisa de configuração");
  globalThis.fetch = original;
});
