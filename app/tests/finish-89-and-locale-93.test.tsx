import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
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
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { SavedSecrets } from "@/components/settings/saved-secrets";
import { LazyBlockErrorBoundary } from "@/components/ui/lazy-block-error-boundary";
import i18n, {
  ensureLocaleLoaded,
  loadInitialLocaleWithTimeout,
  setLocale,
} from "@/i18n";
import { agentKeys } from "@/lib/agents/queries";
import {
  type ComponentRecord,
  componentKeys,
  dataFunctionsQueryOptions,
} from "@/lib/components/queries";
import { queryClient as appQueryClient } from "@/query-client";
import { Route as AdminComponentRoute } from "@/routes/_authed/admin/components/$name";
import { Route as ResetPasswordRoute } from "@/routes/reset-password";
import { settleReactWork } from "./settle-react-work";

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));

afterEach(() => {
  cleanup();
  appQueryClient.clear();
  window.localStorage.clear();
});

afterAll(async () => {
  await settleReactWork();
  await i18n.changeLanguage("en");
  await GlobalRegistrator.unregister();
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

function makeQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
      mutations: { retry: false },
    },
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function mountAdminComponent(component: ComponentRecord) {
  appQueryClient.clear();
  appQueryClient.setQueryData(componentKeys.list(), [component]);
  appQueryClient.setQueryData(agentKeys.list(), [
    { id: "bot-1", name: "Alice" },
    { id: "bot-2", name: "Bob" },
  ]);
  appQueryClient.setQueryData(dataFunctionsQueryOptions().queryKey, [
    { name: "readSales", description: "Read sales metrics", reads: "sales" },
  ]);

  const rootRoute = createRootRoute({ component: Outlet });
  const adminRoute = createRoute({
    path: "/admin/components",
    getParentRoute: () => rootRoute,
    component: Outlet,
  });
  const detailRoute = createRoute({
    path: "/$name",
    getParentRoute: () => adminRoute,
    component: AdminComponentRoute.options.component,
  });
  const useParams = spyOn(AdminComponentRoute, "useParams").mockImplementation(
    (() => detailRoute.useParams()) as never,
  );
  const router = createRouter({
    routeTree: rootRoute.addChildren([adminRoute.addChildren([detailRoute])]),
    history: createMemoryHistory({
      initialEntries: [`/admin/components/${component.name}`],
    }),
  });
  const view = render(
    <QueryClientProvider client={appQueryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { view, restore: () => useParams.mockRestore() };
}

const SAMPLE_COMPONENT: ComponentRecord = {
  name: "showSalesCard",
  title: "Sales card",
  kind: "sandboxed",
  draftDescription: "Initial description",
  publishedDescription: "Initial description",
  published: true,
  publishedAt: "2026-12-10T00:00:00Z",
  updatedBy: "Admin",
  updatedAt: "2026-12-10T00:00:00Z",
  hasUnpublishedChanges: false,
  withheldFrom: [],
  functions: [],
};

test("Admin Components: grants dialog shows error inside dialog, disables switch in flight, blocks rapid double-click, and reverts on failure", async () => {
  await i18n.changeLanguage("en");
  const originalFetch = globalThis.fetch;
  let grantCalls = 0;
  const gate = deferred<Response>();

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/api/components/showSalesCard/grants")) {
      grantCalls += 1;
      return gate.promise;
    }
    if (url.endsWith("/api/components")) {
      return json({ components: [SAMPLE_COMPONENT] });
    }
    if (url.endsWith("/api/agents")) {
      return json({
        agents: [
          { id: "bot-1", name: "Alice" },
          { id: "bot-2", name: "Bob" },
        ],
      });
    }
    if (url.endsWith("/api/components/functions")) {
      return json({
        functions: [{ name: "readSales", description: "Read sales metrics" }],
      });
    }
    return json({ error: "unexpected" }, 404);
  }) as typeof fetch;

  const { view, restore } = mountAdminComponent(SAMPLE_COMPONENT);
  try {
    const grantsRow = await view.findByTestId("grants-showSalesCard");
    fireEvent.click(grantsRow);

    const dialog = await view.findByRole("dialog");
    const toggle = await view.findByTestId("grant-showSalesCard-bot-1");
    expect(toggle.getAttribute("aria-checked")).toBe("true");

    // Two rapid clicks while request is in flight -> only 1 call
    fireEvent.click(toggle);
    fireEvent.click(toggle);

    await waitFor(() => expect(grantCalls).toBe(1));
    await waitFor(() =>
      expect(
        toggle.hasAttribute("disabled") ||
          toggle.getAttribute("aria-disabled") === "true",
      ).toBe(true),
    );

    // Network fails -> error appears inside the open dialog and switch reverts
    gate.resolve(json({ error: "Server refused grant change" }, 500));

    await waitFor(() => {
      const alert = dialog.querySelector('[role="alert"]');
      expect(alert?.textContent).toContain("Server refused grant change");
    });
    expect(grantCalls).toBe(1);
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(toggle.hasAttribute("disabled")).toBe(false);
  } finally {
    restore();
    globalThis.fetch = originalFetch;
  }
});

test("Admin Components: functions dialog shows error inside dialog and blocks concurrent calls on rapid clicks", async () => {
  await i18n.changeLanguage("en");
  const originalFetch = globalThis.fetch;
  let fnCalls = 0;
  const gate = deferred<Response>();

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/api/components/showSalesCard/functions")) {
      fnCalls += 1;
      return gate.promise;
    }
    if (url.endsWith("/api/components")) {
      return json({ components: [SAMPLE_COMPONENT] });
    }
    if (url.endsWith("/api/agents")) {
      return json({
        agents: [
          { id: "bot-1", name: "Alice" },
          { id: "bot-2", name: "Bob" },
        ],
      });
    }
    if (url.endsWith("/api/components/functions")) {
      return json({
        functions: [{ name: "readSales", description: "Read sales metrics" }],
      });
    }
    return json({ error: "unexpected" }, 404);
  }) as typeof fetch;

  const { view, restore } = mountAdminComponent(SAMPLE_COMPONENT);
  try {
    const fnRow = await view.findByTestId("functions-showSalesCard");
    fireEvent.click(fnRow);

    const dialog = await view.findByRole("dialog");
    const toggle = await view.findByTestId("function-showSalesCard-readSales");
    expect(toggle.getAttribute("aria-checked")).toBe("false");

    fireEvent.click(toggle);
    fireEvent.click(toggle);

    await waitFor(() => expect(fnCalls).toBe(1));
    gate.resolve(json({ error: "Function update failed" }, 500));

    await waitFor(() => {
      const alert = dialog.querySelector('[role="alert"]');
      expect(alert?.textContent).toContain("Function update failed");
    });
    expect(fnCalls).toBe(1);
    expect(toggle.getAttribute("aria-checked")).toBe("false");
  } finally {
    restore();
    globalThis.fetch = originalFetch;
  }
});

test("Admin Components: description dialog stays open and preserves text with error on failure, closes on success", async () => {
  await i18n.changeLanguage("en");
  const originalFetch = globalThis.fetch;
  let attempt = 0;

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/api/components/showSalesCard/draft")) {
      attempt += 1;
      if (attempt === 1) {
        return json({ error: "Could not save draft" }, 500);
      }
      return json({ ok: true }, 200);
    }
    if (url.includes("/api/components")) {
      return json({ components: [SAMPLE_COMPONENT] }, 200);
    }
    return json({ error: "unexpected" }, 404);
  }) as typeof fetch;

  const { view, restore } = mountAdminComponent(SAMPLE_COMPONENT);
  try {
    const descRow = await view.findByTestId("description-showSalesCard");
    fireEvent.click(descRow);

    const dialog = await view.findByRole("dialog");
    const textarea = dialog.querySelector("textarea") as HTMLTextAreaElement;
    expect(textarea).not.toBeNull();
    const user = userEvent.setup({ document });
    await user.clear(textarea);
    await user.type(textarea, "Edited description text");
    expect(textarea.value).toBe("Edited description text");

    const saveBtn = view.getByRole("button", { name: "Save" });
    fireEvent.click(saveBtn);

    await waitFor(() => {
      const alert = dialog.querySelector('[role="alert"]');
      expect(alert?.textContent).toContain("Could not save draft");
    });
    // Dialog is still open and text was NOT lost
    expect(view.queryByRole("dialog")).not.toBeNull();
    expect(textarea.value).toBe("Edited description text");

    // Second attempt succeeds -> dialog closes
    fireEvent.click(saveBtn);
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    expect(attempt).toBe(2);
  } finally {
    restore();
    globalThis.fetch = originalFetch;
  }
});

test("ResetPassword: 500/429 shows temporary verification error instead of expired link, while 400 INVALID_TOKEN shows expired link", async () => {
  await i18n.changeLanguage("pt-BR");
  const originalFetch = globalThis.fetch;

  const renderReset = (token: string) => {
    const qc = makeQueryClient();
    const rootRoute = createRootRoute({ component: Outlet });
    const resetRoute = createRoute({
      path: "/reset-password",
      getParentRoute: () => rootRoute,
      component: ResetPasswordRoute.options.component,
    });
    const useSearch = spyOn(ResetPasswordRoute, "useSearch").mockImplementation(
      (() => ({ token })) as never,
    );
    const router = createRouter({
      routeTree: rootRoute.addChildren([resetRoute]),
      history: createMemoryHistory({
        initialEntries: [`/reset-password?token=${token}`],
      }),
    });
    const view = render(
      <QueryClientProvider client={qc}>
        <RouterProvider router={router as never} />
      </QueryClientProvider>,
    );
    return { view, restore: () => useSearch.mockRestore() };
  };

  try {
    // 500 -> temporary error, NOT expired link
    globalThis.fetch = (async () =>
      json({ error: "Server down" }, 500)) as unknown as typeof fetch;
    const r500 = renderReset("tok-500");
    try {
      await waitFor(() => {
        expect(r500.view.container.textContent).toContain(
          "Não consegui verificar o link agora. Tente de novo em instantes.",
        );
      });
      expect(r500.view.container.textContent).not.toContain(
        "Link não é mais válido",
      );
    } finally {
      r500.restore();
      cleanup();
    }

    // 429 -> temporary error, NOT expired link
    globalThis.fetch = (async () =>
      json({ error: "Too many requests" }, 429)) as unknown as typeof fetch;
    const r429 = renderReset("tok-429");
    try {
      await waitFor(() => {
        expect(r429.view.container.textContent).toContain(
          "Não consegui verificar o link agora. Tente de novo em instantes.",
        );
      });
    } finally {
      r429.restore();
      cleanup();
    }

    // 400 INVALID_TOKEN -> expired link
    globalThis.fetch = (async () =>
      json(
        { code: "INVALID_TOKEN", error: "Expired" },
        400,
      )) as unknown as typeof fetch;
    const r400 = renderReset("tok-expired");
    try {
      await waitFor(() => {
        expect(r400.view.container.textContent).toContain(
          "Link não é mais válido",
        );
      });
    } finally {
      r400.restore();
      cleanup();
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("SavedSecrets: replacing secret A in flight does not close secret B editor or erase B's typed text", async () => {
  await i18n.changeLanguage("en");
  const originalFetch = globalThis.fetch;
  const replaceGate = deferred<Response>();

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    if (url.endsWith("/api/secrets") && method === "GET") {
      return json({
        secrets: [
          {
            id: "sec-a",
            name: "Alpha Secret",
            kind: "api_key",
            hint: "****1111",
            createdAt: "2026-12-01T00:00:00Z",
            updatedAt: "2026-12-01T00:00:00Z",
          },
          {
            id: "sec-b",
            name: "Beta Secret",
            kind: "api_key",
            hint: "****2222",
            createdAt: "2026-12-01T00:00:00Z",
            updatedAt: "2026-12-01T00:00:00Z",
          },
        ],
      });
    }
    if (url.includes("/api/secrets/sec-a") && method === "PUT") {
      return replaceGate.promise;
    }
    return json({ error: "unexpected" }, 404);
  }) as typeof fetch;

  try {
    const qc = makeQueryClient();
    const { getAllByRole, getByLabelText, queryByLabelText } = render(
      <QueryClientProvider client={qc}>
        <SavedSecrets />
      </QueryClientProvider>,
    );

    const replaceButtons = await waitFor(() =>
      getAllByRole("button", { name: "Replace" }),
    );
    expect(replaceButtons.length).toBe(2);

    const user = userEvent.setup({ document });

    // Open editor for secret A and submit replacement (stays in flight)
    fireEvent.click(replaceButtons[0] as HTMLElement);
    const inputA = getByLabelText("New value for Alpha Secret");
    await user.type(inputA, "new-alpha-value");
    fireEvent.click(getAllByRole("button", { name: "Save" })[0] as HTMLElement);

    // While A is in flight, open editor for secret B and type a value
    fireEvent.click(replaceButtons[1] as HTMLElement);
    const inputB = getByLabelText(
      "New value for Beta Secret",
    ) as HTMLInputElement;
    await user.type(inputB, "typing-beta-secret");
    expect(inputB.value).toBe("typing-beta-secret");

    // Resolve secret A's replacement
    replaceGate.resolve(
      json({
        secret: {
          id: "sec-a",
          name: "Alpha Secret",
          kind: "api_key",
          hint: "****9999",
          createdAt: "2026-12-01T00:00:00Z",
          updatedAt: "2026-12-10T00:00:00Z",
        },
      }),
    );

    // Secret A's editor closes, but secret B's editor stays open with its typed value intact
    await waitFor(() =>
      expect(queryByLabelText("New value for Alpha Secret")).toBeNull(),
    );
    const stillOpenB = getByLabelText(
      "New value for Beta Secret",
    ) as HTMLInputElement;
    expect(stillOpenB.value).toBe("typing-beta-secret");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("i18n: setLocale ignores stale out-of-order completion and loadInitialLocaleWithTimeout mounts in en on timeout then switches", async () => {
  await ensureLocaleLoaded("pt-BR");
  await i18n.changeLanguage("en");
  const prevBundle = i18n.getResourceBundle("pt-BR", "translation") as
    | Record<string, string>
    | undefined;
  if (prevBundle) i18n.removeResourceBundle("pt-BR", "translation");

  try {
    // 1) Stale setLocale race: pt-BR in flight, then en requested -> ends in en
    const slowSetPt = deferred<void>();
    const setPtPromise = setLocale("pt-BR", () => slowSetPt.promise);
    await setLocale("en");
    slowSetPt.resolve();
    await setPtPromise;
    expect(i18n.language).toBe("en");

    // 2) Timeout with subsequent setLocale("en"): stays in en when slow chunk resolves
    const slowPt = deferred<void>();
    await loadInitialLocaleWithTimeout("pt-BR", 20, () => slowPt.promise);
    expect(i18n.language).toBe("en");
    await setLocale("en");
    slowPt.resolve();
    await new Promise((r) => setTimeout(r, 20));
    expect(i18n.language).toBe("en");

    // 3) Timeout without subsequent setLocale: mounts in en, then switches to pt-BR when chunk arrives
    const slowPt2 = deferred<void>();
    await loadInitialLocaleWithTimeout("pt-BR", 20, async () => {
      await slowPt2.promise;
    });
    expect(i18n.language).toBe("en");
    slowPt2.resolve();
    await waitFor(() => expect(i18n.language).toBe("pt-BR"));
  } finally {
    if (prevBundle) {
      i18n.addResourceBundle("pt-BR", "translation", prevBundle, true, true);
    }
    await i18n.changeLanguage("en");
  }
});

test("index.html inline splash resolves default locale from __OPENBOT_DEFAULT_LOCALE__ rather than navigator.language", () => {
  const html = fs.readFileSync(
    path.resolve(import.meta.dir, "../index.html"),
    "utf8",
  );
  const start = html.indexOf("function resolveLocale()");
  const end = html.indexOf("var locale = resolveLocale();", start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);

  const fnSource = html.slice(start, end);
  const runResolve = new Function(
    "window",
    "localStorage",
    "navigator",
    `${fnSource}; return resolveLocale();`,
  ) as (
    win: Record<string, unknown>,
    storage: { getItem: (k: string) => string | null },
    nav: { language: string },
  ) => string;

  const emptyStorage = { getItem: () => null };
  expect(
    runResolve(
      {
        __OPENBOT_DEFAULT_LOCALE__: "pt-BR",
        localStorage: emptyStorage,
        location: { search: "" },
      },
      emptyStorage,
      { language: "en-US" },
    ),
  ).toBe("pt-BR");

  // Saved user choice still wins over defaultLocale
  const enStorage = { getItem: () => "en" };
  expect(
    runResolve(
      {
        __OPENBOT_DEFAULT_LOCALE__: "pt-BR",
        localStorage: enStorage,
        location: { search: "" },
      },
      enStorage,
      { language: "pt-BR" },
    ),
  ).toBe("en");
});

test("LazyBlockErrorBoundary isolates lazy block failure and recovers on local Retry without crashing sibling UI", async () => {
  await i18n.changeLanguage("pt-BR");
  const originalError = console.error;
  console.error = () => undefined;

  try {
    let shouldThrow = true;
    function FlakyBlock() {
      if (shouldThrow) throw new Error("ChunkLoadError: failed to fetch");
      return <div>Bloco carregado</div>;
    }

    function Harness() {
      const [ticks, setTicks] = useState(0);
      return (
        <div>
          <span data-testid="sibling">Resto da rota intacto ({ticks})</span>
          <button onClick={() => setTicks((n) => n + 1)} type="button">
            Interagir
          </button>
          <LazyBlockErrorBoundary message="Não foi possível carregar este gráfico.">
            <FlakyBlock />
          </LazyBlockErrorBoundary>
        </div>
      );
    }

    const { getByRole, getByTestId, getByText } = render(<Harness />);
    expect(getByTestId("sibling").textContent).toContain(
      "Resto da rota intacto",
    );
    expect(getByTestId("load-state-error").textContent).toContain(
      "Não foi possível carregar este gráfico.",
    );

    // Sibling UI still works
    fireEvent.click(getByRole("button", { name: "Interagir" }));
    expect(getByTestId("sibling").textContent).toContain("(1)");

    // Local retry recovers the block
    shouldThrow = false;
    fireEvent.click(getByRole("button", { name: "Tentar de novo" }));
    await waitFor(() => getByText("Bloco carregado"));
  } finally {
    console.error = originalError;
  }
});
