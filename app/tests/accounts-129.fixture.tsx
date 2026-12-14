import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { AccountsPanel } from "@/components/accounts/accounts-panel";
import i18n from "@/i18n";
import "@/styles.css";

/**
 * "Minhas contas" and "Adicionar conta de IA", drawn from the real components, for the #129 photos.
 *
 * THE TWO SCREENS THE CEO POINTED AT. One is a renamed plan account: the name is on top and the
 * e-mail is the second line that still tells two plans apart. The other is the provider list on
 * open, where xAI now appears without pressing "See all providers". The rows are the shapes the
 * server answers with (`GET /api/me/model-accounts`), including the e-mail a subscription carries —
 * which is the field that used to be drawn over the saved name.
 *
 * The sheet is opened by the page's own state, so the fixture drives it by asking for the add flow
 * rather than reaching into the component.
 */

const ORIGIN = "http://openbot.test";

const ACCOUNTS = {
  accounts: [
    {
      id: "11111111-1111-4111-8111-111111111111",
      provider: "claude-code",
      vendor: "anthropic",
      // Renamed by the person, and this is what the row must draw.
      label: "Trabalho",
      kind: "subscription",
      priority: 0,
      status: "ok",
      pausedUntil: null,
      lastError: null,
      accountIdentifier: "ana@exemplo.com",
      createdAt: "2026-11-10T10:00:00.000Z",
    },
    {
      id: "22222222-2222-4222-8222-222222222222",
      provider: "claude-code",
      vendor: "anthropic",
      label: "Pessoal",
      kind: "subscription",
      priority: 1,
      status: "paused",
      pausedUntil: "2026-11-15T21:30:00.000Z",
      lastError: null,
      accountIdentifier: "pessoal@exemplo.com",
      createdAt: "2026-11-11T10:00:00.000Z",
    },
    {
      id: "33333333-3333-4333-8333-333333333333",
      provider: "commandcode",
      vendor: "commandcode",
      label: "CommandCode",
      kind: "api_key",
      priority: 0,
      status: "ok",
      pausedUntil: null,
      lastError: null,
      accountIdentifier: null,
      createdAt: "2026-11-12T10:00:00.000Z",
    },
  ],
  strategies: { "claude-code": "fill_first", commandcode: "fill_first" },
};

const PROVIDERS = {
  providers: [
    p("openai", "ChatGPT", "openai"),
    p("anthropic", "Claude", "anthropic"),
    p("xai", "xAI", "xai"),
    p("opencode-go", "OpenCode Go", "opencode"),
    p("gemini", "Gemini", "google"),
    p("openrouter", "OpenRouter", "openrouter"),
    p("deepseek", "DeepSeek", "deepseek"),
  ],
};

function p(vendor: string, label: string, id: string) {
  return {
    vendor,
    label,
    name: label,
    id,
    keyUrl: null,
    perPersonKey: true,
    acceptsSubscription:
      vendor === "anthropic" || vendor === "openai" || vendor === "xai",
    available: true,
  };
}

globalThis.fetch = (async (input: RequestInfo | URL) => {
  const url = String(input);
  const path = url.startsWith(ORIGIN) ? new URL(url).pathname : url;
  const json = (body: unknown) =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  if (path === "/api/me/model-accounts/providers") return json(PROVIDERS);
  if (path === "/api/me/model-accounts") return json(ACCOUNTS);
  if (path === "/api/me/usage") return json({ accounts: [], windows: [] });
  if (path.startsWith("/api/me")) return json({});
  return new Response(null, { status: 200 });
}) as typeof fetch;

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, staleTime: Infinity } },
});

function Panel({ adding }: { adding: boolean }) {
  return (
    <QueryClientProvider client={queryClient}>
      <I18nextProvider i18n={i18n}>
        <main className="mx-auto max-w-3xl bg-background px-6 py-10 text-foreground">
          <h1 className="mb-1 text-2xl font-semibold tracking-tight">
            Contas de IA
          </h1>
          <p className="mb-6 text-sm text-muted-foreground">
            Cada conta é um caminho para os seus agentes. A primeira funciona
            até parar.
          </p>
          <AccountsPanel adding={adding} onAddingChange={() => {}} scope="me" />
        </main>
      </I18nextProvider>
    </QueryClientProvider>
  );
}

await i18n.changeLanguage("pt-BR");
const root = createRoot(document.getElementById("root") as HTMLElement);
root.render(<Panel adding={window.location.hash === "#add"} />);
