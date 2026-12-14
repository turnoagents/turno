import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render } from "@testing-library/react";
import i18n from "@/i18n";
import { settleReactWork } from "./settle-react-work";
import { vendoredMarkFor } from "./vendored-marks";

/*
 * Admin, Providers in Portuguese: the sections model-sections.tsx draws read in pt-BR, while the
 * model names and numbers the server sends stay as they are.
 */
mock.module("@/lib/marks", () => ({ markFor: vendoredMarkFor }));

// After the stub: a static import is hoisted and would load the real marks module first.
const { allowedSummary } = await import(
  "@/components/admin/controls/model-sections"
);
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

test("the Providers page reads in Portuguese end to end", async () => {
  global.fetch = (async (input: RequestInfo | URL) => {
    const path = String(input);
    if (path === "/api/models/available")
      return Response.json({
        provider: "openai",
        source: "openai",
        exposure: "allowed",
        default: "gpt-5.6-terra",
        listed: true,
        models: [
          {
            id: "gpt-6-sol",
            label: "GPT-6 Sol",
            vendor: "openai",
            efforts: ["low", "medium", "high"],
          },
          { id: "gpt-5.6-terra", label: "GPT-5.6 Terra", vendor: "openai" },
          { id: "gpt-4o", label: "GPT-4o", vendor: "openai" },
        ],
      });
    if (path === "/api/admin/enterprise")
      return Response.json({
        capabilities: [],
        settings: {
          ssoRequired: false,
          actionRecording: false,
          inactiveComputerDays: 30,
          modelAllowlist: { enabled: true, models: ["openai/gpt-5.6-terra"] },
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
          connectionId: "directory",
          baseUrl: null,
          rotating: false,
        },
        otel: { configured: false },
        actionRecordRetentionDays: 90,
      });
    if (path.startsWith("/api/admin/enterprise/models/usage"))
      return Response.json({
        days: 30,
        summary: [
          {
            model: "openai/gpt-5.6-terra",
            source: "configured",
            runs: 12,
            refused: 2,
            people: 3,
            lastUsedAt: "2026-11-01T10:00:00.000Z",
          },
        ],
        recent: [],
      });
    return Response.json({ error: "not served" }, { status: 404 });
  }) as unknown as typeof fetch;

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

  expect(await view.findByText("Contas")).toBeTruthy();
  expect(view.getByText("Nas conversas")).toBeTruthy();
  expect(view.getAllByText("Modelos permitidos").length).toBeGreaterThan(0);
  expect(view.getByText("Uso")).toBeTruthy();
  expect(view.getByText("Somente modelos permitidos")).toBeTruthy();
  expect(
    (await view.findByText(/12 execuções por 3 pessoas/)).textContent,
  ).toContain("2 fora da lista de permitidos · configurado");
  for (const english of [
    "Connected",
    "In conversations",
    "Allowed models",
    "Usage",
    "Every listed model",
    "Only allowed models",
    "No recent runs",
  ])
    expect(view.queryByText(english)).toBeNull();

  // The allowlist dialog, which is where the remaining screen text lives.
  fireEvent.click(view.getByRole("button", { name: /Modelos permitidos/ }));
  const dialog = await view.findByRole("dialog");
  expect(view.getByRole("textbox", { name: "Buscar modelos" })).toBeTruthy();
  expect(dialog.textContent).toContain("openai/gpt-5.6-terra · padrão");
  expect(dialog.textContent).toContain("Raciocínio: Baixo, Médio, Alto");
  expect(view.getByRole("textbox", { name: "Outro modelo" })).toBeTruthy();
  expect(dialog.textContent).toContain("Adicionar");
  expect(dialog.textContent).toContain("Salvar");
  expect(dialog.textContent).toContain("Cancelar");
  expect(
    dialog.querySelector('[aria-label="Permitir GPT-6 Sol"]'),
  ).toBeTruthy();

  expect(
    allowedSummary(["openai/a", "openai/b", "openai/c", "openai/d", "x/e"]),
  ).toBe("openai/a, openai/b, openai/c e mais 2");
});
