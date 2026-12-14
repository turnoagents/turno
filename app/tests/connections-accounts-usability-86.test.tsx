import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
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
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { AccountActions } from "@/components/accounts/account-row";
import { ClaudeCodeAccounts } from "@/components/accounts/claude-code-accounts";
import { GeminiPlanAccounts } from "@/components/accounts/gemini-plan-accounts";
import { GrokAccounts } from "@/components/accounts/grok-accounts";
import { PasswordsAndKeysDialog } from "@/components/connections/passwords-and-keys-dialog";
import { AccessRequestsSection } from "@/components/plugins/access-requests";
import { ConnectHero } from "@/components/plugins/connect-hero";
import { GrantList } from "@/components/plugins/grant-list";
import i18n from "@/i18n";
import { authKeys } from "@/lib/auth/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { authorizationNoticeFor } from "@/routes/_authed/_app/connections.index";
import { settleReactWork } from "./settle-react-work";

/**
 * #86 — Usability round for Connections, App Actions, and AI Accounts:
 * - P0.1: account removal surfaces HTTP/network failures instead of closing silently.
 * - P0.2: GrantList is fully localized in pt-BR.
 * - P0.3: visible Connections strings use "Turno" instead of "OpenBot".
 * - P1.1 & P1.2: PasswordsAndKeysDialog & AccessRequestsSection show skeletons and retryable LoadError.
 * - P1.3: GrantList & AI plan accounts render LoadingRows while pending instead of null.
 * - P1.4: connect/disconnect network rejections surface error feedback instead of unhandled rejections.
 * - P2.1 & P2.2: "Removing…" and "Opening…" in-progress button labels.
 */

const originalFetch = global.fetch;

beforeAll(() => GlobalRegistrator.register());
afterEach(async () => {
  cleanup();
  global.fetch = originalFetch;
  await i18n.changeLanguage("en");
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function renderWithProviders(ui: ReactNode, client?: QueryClient) {
  const queryClient =
    client ??
    new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
  return render(
    <QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>,
  );
}

function renderInRouter(Page: () => ReactNode, client?: QueryClient) {
  const queryClient =
    client ??
    new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
  const root = createRootRoute({ component: Outlet });
  const index = createRoute({
    getParentRoute: () => root,
    path: "/",
    component: Page,
  });
  const newCred = createRoute({
    getParentRoute: () => root,
    path: "/settings/credentials/new",
    component: () => null,
  });
  const creds = createRoute({
    getParentRoute: () => root,
    path: "/settings/credentials",
    component: () => null,
  });
  const router = createRouter({
    routeTree: root.addChildren([index, newCred, creds]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("P0.1 & P2.1: AccountActions shows Removing… while pending and keeps confirmation open on error", async () => {
  let rejectRemove!: (err: Error) => void;
  const onRemove = () =>
    new Promise<void>((_resolve, reject) => {
      rejectRemove = reject;
    });

  const view = renderWithProviders(
    <AccountActions menu={[]} name="Grok" onRemove={onRemove} />,
  );

  fireEvent.click(view.getByRole("button", { name: "Remove Grok" }));
  const confirm = view.getByRole("button", { name: "Remove" });
  fireEvent.click(confirm);

  expect(view.getByRole("button", { name: "Removing…" })).toBeTruthy();

  await act(async () => {
    rejectRemove(new Error("boom"));
    await Promise.resolve();
  });

  // Confirmation stays open on failure so the person knows it did not succeed.
  expect(view.getByRole("button", { name: "Remove" })).toBeTruthy();
});

test("P0.1: GrokAccounts surfaces DELETE failure instead of failing silently", async () => {
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (url === "/api/me/grok" && method === "GET") {
      return Response.json({
        installed: true,
        executable: "grok",
        accounts: [
          {
            id: "g1",
            label: "Grok",
            email: "g@example.test",
            plan: "SuperGrok",
            connected: true,
          },
        ],
      });
    }
    if (url === "/api/me/grok/g1" && method === "DELETE") {
      return Response.json(
        { message: "Could not delete Grok account." },
        { status: 500 },
      );
    }
    if (url.endsWith("/usage")) {
      return Response.json({
        usage: {
          plan: null,
          windows: [],
          details: [],
          unavailableReason: null,
        },
      });
    }
    return Response.json({});
  }) as unknown as typeof fetch;

  const view = renderWithProviders(<GrokAccounts onAdded={() => {}} />);
  fireEvent.click(await view.findByRole("button", { name: "Remove Grok" }));
  fireEvent.click(view.getByRole("button", { name: "Remove" }));

  expect(await view.findByText("Could not delete Grok account.")).toBeTruthy();
});

test("P0.1: ClaudeCodeAccounts surfaces DELETE failure instead of failing silently", async () => {
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (url === "/api/me/claude-code" && method === "GET") {
      return Response.json({
        installed: true,
        executable: "claude",
        accounts: [
          {
            id: "c1",
            label: "Claude",
            email: "c@example.test",
            organization: null,
            authMethod: null,
            plan: "Pro",
            connected: true,
          },
        ],
      });
    }
    if (url === "/api/me/claude-code/c1" && method === "DELETE") {
      return Response.json(
        { message: "Could not remove Claude account." },
        { status: 500 },
      );
    }
    if (url.endsWith("/usage")) {
      return Response.json({
        usage: {
          plan: null,
          windows: [],
          details: [],
          unavailableReason: null,
        },
      });
    }
    return Response.json({});
  }) as unknown as typeof fetch;

  const view = renderWithProviders(<ClaudeCodeAccounts onAdded={() => {}} />);
  fireEvent.click(
    await view.findByRole("button", { name: "Remove c@example.test" }),
  );
  fireEvent.click(view.getByRole("button", { name: "Remove" }));

  expect(
    await view.findByText("Could not remove Claude account."),
  ).toBeTruthy();
});

test("P0.1: GeminiPlanAccounts surfaces DELETE failure instead of failing silently", async () => {
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (url === "/api/me/antigravity-plan" && method === "GET") {
      return Response.json({
        installed: true,
        executable: "antigravity",
        version: "1.0.0",
        accounts: [
          {
            id: "gem1",
            label: "Gemini",
            email: "gem@example.test",
            plan: "AI Pro",
            connected: true,
          },
        ],
      });
    }
    if (url === "/api/me/antigravity-plan/gem1" && method === "DELETE") {
      return Response.json({ error: "account_not_found" }, { status: 404 });
    }
    if (url.endsWith("/usage")) {
      return Response.json({
        usage: {
          plan: null,
          windows: [],
          details: [],
          unavailableReason: null,
        },
      });
    }
    return Response.json({});
  }) as unknown as typeof fetch;

  const view = renderWithProviders(<GeminiPlanAccounts onAdded={() => {}} />);
  fireEvent.click(await view.findByRole("button", { name: "Remove Gemini" }));
  fireEvent.click(view.getByRole("button", { name: "Remove" }));

  expect(
    await view.findByText("This account is no longer in the list."),
  ).toBeTruthy();
});

test("P0.2, P1.3 & P2.2: GrantList renders LoadingRows while pending, translates in pt-BR, and shows Abrindo… while authorizing", async () => {
  await i18n.changeLanguage("pt-BR");

  let resolveGrants: ((res: Response) => void) | undefined;
  let resolveAuthorize: ((res: Response) => void) | undefined;
  global.fetch = ((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/grants")) {
      return new Promise<Response>((resolve) => {
        resolveGrants = resolve;
      });
    }
    if (url.includes("/authorize")) {
      return new Promise<Response>((resolve) => {
        resolveAuthorize = resolve;
      });
    }
    return Promise.resolve(Response.json({}));
  }) as unknown as typeof fetch;

  const view = renderWithProviders(
    <GrantList
      appNames={["gmail", "Gmail"]}
      canAuthorize
      landedAction={null}
      returnTo="settings"
      serverId="gmail"
    />,
  );

  expect(view.getByTestId("load-state-skeleton")).toBeTruthy();
  expect(view.getByText("Ações")).toBeTruthy();
  await waitFor(() => expect(resolveGrants).toBeDefined());

  await act(async () => {
    resolveGrants?.(
      Response.json({
        actions: [
          {
            action: "Gmail.ListEmails",
            state: "authorized",
            scopes: ["gmail.readonly"],
            authorization: "held",
          },
          {
            action: "Gmail.SendEmail",
            state: "needs-consent",
            scopes: ["gmail.send"],
          },
        ],
      }),
    );
  });

  expect(await view.findByLabelText("Buscar ações")).toBeTruthy();
  expect(view.getByText("Autorizada.")).toBeTruthy();
  expect(view.getByText("Ainda não autorizada.")).toBeTruthy();
  expect(view.getByText("Precisa de gmail.readonly")).toBeTruthy();

  fireEvent.click(view.getByRole("button", { name: "Autorizar" }));
  const continueBtn = await view.findByRole("button", {
    name: "Continuar para autorização",
  });
  fireEvent.click(continueBtn);

  expect(await view.findByRole("button", { name: "Abrindo…" })).toBeTruthy();
  await waitFor(() => expect(resolveAuthorize).toBeDefined());

  await act(async () => {
    resolveAuthorize?.(Response.json({ authorizationUrl: null }));
  });

  expect(
    await view.findByText(/O Turno respondeu sem um link de autorização/),
  ).toBeTruthy();
  expect(view.container.textContent).not.toContain("OpenBot");
});

test("P0.3: ConnectHero and OAuth authorization notices use Turno, never OpenBot", async () => {
  global.fetch = (async () =>
    Response.json({ catalogue: [], servers: [] })) as unknown as typeof fetch;

  const view = renderWithProviders(
    <ConnectHero app={{ id: "gmail", name: "Gmail" }} waiting={false} />,
  );
  expect(view.container.textContent).toContain(
    "Turno never sees your password",
  );
  expect(view.container.textContent).not.toContain("OpenBot");

  expect(authorizationNoticeFor("vendor-unavailable")).toContain("Turno");
  expect(authorizationNoticeFor("vendor-unavailable")).not.toContain("OpenBot");
  expect(authorizationNoticeFor("name-changed")).toContain("Turno");
  expect(authorizationNoticeFor("name-changed")).not.toContain("OpenBot");
  expect(authorizationNoticeFor("not-recorded", "personal")).toContain("Turno");
  expect(authorizationNoticeFor("not-recorded", "personal")).not.toContain(
    "OpenBot",
  );
});

test("P1.1: PasswordsAndKeysDialog renders LoadingRows while pending and LoadError with retry on failure", async () => {
  let loginAttempts = 0;
  let resolveFirst: ((res: Response) => void) | undefined;

  global.fetch = ((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("passwords")) {
      loginAttempts += 1;
      if (loginAttempts === 1) {
        return new Promise<Response>((resolve) => {
          resolveFirst = resolve;
        });
      }
      return Promise.resolve(
        Response.json({
          passwordManager: true,
          logins: [
            {
              id: "l1",
              origin: "https://notion.so",
              username: "ada@example.test",
              createdAt: "",
              updatedAt: "",
              lastUsedAt: null,
            },
          ],
        }),
      );
    }
    return Promise.resolve(Response.json({}));
  }) as unknown as typeof fetch;

  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(deploymentKeys.capabilities(), { edition: "team" });
  client.setQueryData(authKeys.currentUser(), {
    id: "me",
    email: "me@example.com",
    name: "Me",
    role: "admin",
  });

  const view = renderInRouter(
    () => <PasswordsAndKeysDialog onOpenChange={() => {}} open />,
    client,
  );

  expect(await view.findByTestId("load-state-skeleton")).toBeTruthy();
  await waitFor(() => expect(resolveFirst).toBeDefined());

  await act(async () => {
    resolveFirst?.(Response.json({ error: "down" }, { status: 500 }));
  });

  const err = await view.findByTestId("load-state-error");
  expect(err.querySelector('[role="alert"]')?.textContent).toContain(
    "Couldn't load your passwords.",
  );

  fireEvent.click(view.getByRole("button", { name: "Retry" }));
  expect(await view.findByText("notion.so")).toBeTruthy();
  expect(loginAttempts).toBe(2);
});

test("P1.2: AccessRequestsSection shows retryable LoadError when inbox fails", async () => {
  let attempts = 0;
  global.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith("/api/plugins/access-requests")) {
      attempts += 1;
      if (attempts === 1) {
        return Response.json({ error: "boom" }, { status: 500 });
      }
      return Response.json({
        requests: [],
        counts: { total: 0, byApp: {} },
      });
    }
    return Response.json({});
  }) as unknown as typeof fetch;

  const view = renderInRouter(() => <AccessRequestsSection app="gmail" />);
  const err = await view.findByTestId("load-state-error");
  expect(err.querySelector('[role="alert"]')?.textContent).toContain(
    "Couldn't load access requests.",
  );

  fireEvent.click(view.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(attempts).toBe(2));
  await waitFor(() =>
    expect(view.queryByTestId("load-state-error")).toBeNull(),
  );
});

test("P1.3: ClaudeCodeAccounts, GeminiPlanAccounts, and GrokAccounts show LoadingRows while pending", async () => {
  global.fetch = (() =>
    new Promise<Response>(() => {})) as unknown as typeof fetch;

  const claude = renderWithProviders(<ClaudeCodeAccounts onAdded={() => {}} />);
  expect(claude.getByTestId("load-state-skeleton")).toBeTruthy();
  cleanup();

  const gemini = renderWithProviders(<GeminiPlanAccounts onAdded={() => {}} />);
  expect(gemini.getByTestId("load-state-skeleton")).toBeTruthy();
  cleanup();

  const grok = renderWithProviders(<GrokAccounts onAdded={() => {}} />);
  expect(grok.getByTestId("load-state-skeleton")).toBeTruthy();
});
