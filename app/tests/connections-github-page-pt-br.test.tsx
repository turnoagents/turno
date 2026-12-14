import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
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
import i18n from "@/i18n";
import { identityKeys } from "@/lib/identity/queries";
import { pluginKeys } from "@/lib/plugins/queries";
import { settleReactWork } from "./settle-react-work";
import { vendoredMarkFor } from "./vendored-marks";

// The real `markFor` is Vite's glob; the stub resolves the same files from `shared/marks`.
mock.module("@/lib/marks", () => ({ markFor: vendoredMarkFor }));
const { Route: GithubRoute } = await import(
  "@/routes/_authed/_app/connections.$key"
);

/**
 * The GitHub page under Connections draws end to end, in Portuguese.
 *
 * WHAT THIS CATCHES that a unit test of one component cannot. `linked-accounts.tsx` calls `t()`
 * inside `AvailableAccountRow`, a component of its own: the first version took `t` from the caller's
 * scope, where it is not defined. TypeScript was happy (the identifier exists in an enclosing
 * function), every unit test of the sections passed, and the browser showed "O Turno não conseguiu
 * abrir esta página" — `ReferenceError: t is not defined` — because nothing rendered the page as a
 * page. This one does, and fails on either the crash or the English leak.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await i18n.changeLanguage("en");
  await settleReactWork();
  GlobalRegistrator.unregister();
});

/** What the page may only say in Portuguese. */
const MUST_BE_PORTUGUESE = [
  "Conexões",
  "Sua conta",
  "Desconectar",
  "Repositórios que os agentes alcançam",
  "ainda não está instalado em nenhum repositório",
  "Instalar no GitHub",
  "Ferramentas do GitHub",
  "Conectado",
];
const MUST_NOT_APPEAR = [
  "Connections",
  "Disconnect",
  "Your account",
  "Repositories your agents can reach",
  "isn't installed on any repository yet",
  "Install on GitHub",
  "GitHub tools",
  "couldn't open this page",
];

function drawPage(seed?: {
  links?: unknown[];
  providers?: { slack: boolean; github: boolean; githubDevice?: boolean };
}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  // Every read the page makes, seeded so the render is about markup and not about the network.
  client.setQueryData(
    identityKeys.links(),
    seed?.links ?? [
      {
        id: "link-github",
        provider: "github",
        title: "GitHub",
        handle: "octocat",
        status: "active",
        createdAt: new Date().toISOString(),
      },
    ],
  );
  client.setQueryData(
    identityKeys.providers(),
    seed?.providers ?? {
      slack: false,
      github: true,
    },
  );
  client.setQueryData(pluginKeys.page(), {
    catalogue: [],
    servers: [
      {
        id: "github-mcp",
        title: "GitHub",
        vendor: "GitHub",
        url: "https://api.githubcopilot.com/mcp/",
        enabled: true,
        accountMode: "personal",
      },
    ],
    skills: [],
    botsMayCallBack: true,
    redirectUri: null,
    composioConfigured: false,
  } as never);
  client.setQueryData(pluginKeys.connections(), {
    connections: [],
    redirectUri: null,
  });
  client.setQueryData(identityKeys.githubRepositories(), {
    account: null,
    installed: false,
    installUrl: "https://github.com/apps/turnogit/installations/new",
    repositories: [],
    total: 0,
    truncated: false,
  });

  const root = createRootRoute({ component: () => <Outlet /> });
  const page = createRoute({
    getParentRoute: () => root,
    path: "/connections/$key",
    component: GithubRoute.options.component,
  });
  const router = createRouter({
    routeTree: root.addChildren([page]),
    history: createMemoryHistory({ initialEntries: ["/connections/github"] }),
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("the device flow shows the code and turns into the connected row (#571)", async () => {
  await i18n.changeLanguage("pt-BR");
  const originalFetch = globalThis.fetch;
  let polls = 0;
  globalThis.fetch = (async (
    input: Parameters<typeof fetch>[0],
    init?: RequestInit,
  ) => {
    const url = new URL(
      typeof input === "string" ? input : String(input),
      "http://localhost",
    );
    if (
      url.pathname === "/api/identity/github/device" &&
      init?.method === "POST"
    )
      return Response.json({
        device: {
          userCode: "WDJB-MJHT",
          verificationUri: "https://github.com/login/device",
          expiresIn: 900,
          interval: 0.01,
          flowId: "flow-1",
        },
      });
    if (url.pathname === "/api/identity/github/device/flow-1") {
      polls += 1;
      return Response.json(
        polls < 2
          ? { status: "pending" }
          : { status: "connected", login: "octocat" },
      );
    }
    if (url.pathname === "/api/identity/links")
      return Response.json({
        links: [
          {
            id: "link-github",
            provider: "github",
            title: "GitHub",
            handle: "octocat",
            status: "active",
            createdAt: new Date().toISOString(),
          },
        ],
      });
    if (url.pathname === "/api/identity/github/repositories")
      return Response.json({
        account: { login: "octocat", avatarUrl: null },
        installed: true,
        installUrl: "https://github.com/apps/turnogit/installations/new",
        repositories: [],
        total: 0,
        truncated: false,
      });
    throw new Error(`unexpected fixture request: ${url.pathname}`);
  }) as typeof fetch;

  try {
    const rendered = drawPage({
      links: [],
      providers: { slack: false, github: false, githubDevice: true },
    });
    await settleReactWork();
    fireEvent.click(rendered.getByRole("button", { name: "Connect GitHub" }));
    await waitFor(() =>
      expect(rendered.getByTestId("github-device-code").textContent).toBe(
        "WDJB-MJHT",
      ),
    );
    expect(
      rendered.getByText(
        "No GitHub, abra github.com/login/device e digite este código:",
      ),
    ).toBeTruthy();
    // One second after the pending answer the fake reports the person approved; the section then
    // drops the code and draws the same linked row the web flow draws.
    await waitFor(() => expect(rendered.getByText("@octocat")).toBeTruthy(), {
      timeout: 4000,
    });
    expect(rendered.queryByTestId("github-device")).toBeNull();
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("the GitHub page draws, and reads in Portuguese", async () => {
  await i18n.changeLanguage("pt-BR");
  // A render that throws leaves the container empty; React logs it rather than rethrowing here.
  const rendered = drawPage();
  await settleReactWork();
  const text = rendered.container.textContent ?? "";
  const html = rendered.container.innerHTML;

  // 1. It drew at all. An empty page is the crash this test exists for.
  expect(text.trim().length).toBeGreaterThan(40);
  // 2. Nothing leaked from the English source.
  expect(MUST_NOT_APPEAR.filter((word) => text.includes(word))).toEqual([]);
  // 3. The sentences that only the catalog can supply, in the language it is set to.
  expect(MUST_BE_PORTUGUESE.filter((word) => !html.includes(word))).toEqual([]);
  // 4. The official GitHub mark, not a line icon drawn from the icon set: both places carry the
  // file from `shared/marks`.
  expect(
    rendered.container.querySelectorAll('[data-mark="GitHub"]').length,
  ).toBeGreaterThanOrEqual(2);
});
