import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AddFlow } from "@/components/accounts/add-flow";
import { ClaudeCodeAccounts } from "@/components/accounts/claude-code-accounts";
import { TooltipProvider } from "@/components/ui/tooltip";
import i18n from "@/i18n";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * #467, the screen fixes for Claude accounts, each one proved by failing without it.
 *
 * THE SCREEN IS `ClaudeCodeAccounts`, which holds the Claude rows. The fixture starts with the list
 * as the server answers it for a login that is still good, and the tests then flip it to the code
 * that says the login is gone — which is the only way a row learns that.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3010" }));
afterAll(async () => {
  await settleReactWork();
  // The client is the app's own, shared by every test file in the run.
  queryClient.setDefaultOptions(defaults);
  GlobalRegistrator.unregister();
});

const originalFetch = globalThis.fetch;
const defaults = queryClient.getDefaultOptions();

const BROKEN = "ana";
const HEALTHY = "bia";

let accounts: {
  id: string;
  label: string;
  email: string | null;
  organization: string | null;
  authMethod: string | null;
  plan: string | null;
  connected: boolean;
  needsReconnect?: boolean;
  reconnectReason?: string | null;
}[];
let calls: { method: string; path: string; body: unknown }[];
let usageAnswer: { status: number; body: unknown };

beforeEach(() => {
  queryClient.clear();
  queryClient.setDefaultOptions({
    ...defaults,
    queries: { ...defaults.queries, retry: false },
    mutations: { ...defaults.mutations, retry: false },
  });
  void i18n.changeLanguage("en");
  calls = [];
  accounts = [
    {
      id: BROKEN,
      label: "Claude",
      email: "ana@empresa.test",
      organization: null,
      authMethod: "oauth",
      plan: "max",
      connected: true,
    },
    {
      id: HEALTHY,
      label: "Claude 2",
      email: "bia@empresa.test",
      organization: null,
      authMethod: "oauth",
      plan: "max",
      connected: true,
    },
  ];
  usageAnswer = {
    status: 200,
    body: { usage: { windows: [], unavailableReason: "read_failed" } },
  };
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      if (method !== "GET") calls.push({ method, path, body });
      if (path.endsWith("/api/me/claude-code"))
        return Response.json({
          accounts,
          installed: true,
          executable: "claude",
        });
      if (method === "GET" && path.endsWith("/model-accounts"))
        return Response.json({
          accounts: accounts.map((account, index) => ({
            id: `claude-code:${account.id}`,
            provider: "claude-code",
            vendor: "anthropic",
            label: account.email ?? account.label,
            kind: "subscription",
            priority: index + 1,
            status: account.connected ? "ok" : "invalid",
            pausedUntil: null,
            lastError: account.connected ? null : "not_logged_in",
            accountIdentifier: account.email,
            needsReconnect: account.needsReconnect,
            reconnectReason: account.reconnectReason,
          })),
          strategies: {},
        });
      if (path.endsWith("/providers"))
        return Response.json({
          providers: [
            {
              vendor: "anthropic",
              label: "Anthropic",
              keyProvider: "anthropic",
              subscriptionProvider: "claude-code",
              keyUrl: null,
              perPersonKey: true,
              acceptsSubscription: true,
              available: true,
            },
          ],
        });
      if (path.includes("/usage"))
        return Response.json(usageAnswer.body, {
          status: usageAnswer.status,
        });
      if (path.endsWith("/login"))
        return Response.json({
          login: {
            id: "l1",
            accountId: BROKEN,
            url: null,
            status: "authorize",
            code: null,
            error: null,
          },
        });
      return Response.json({});
    },
  ) as unknown as typeof fetch;
});

afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
});

async function screen() {
  const view = render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <ClaudeCodeAccounts onAdded={() => undefined} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
  await view.findByText("ana@empresa.test");
  return view;
}

/** The user a test drives the screen with, made the way the app's other tests make one. */
function userOf() {
  return userEvent.setup({ document });
}

/** The row of one account, by the address drawn in it. */
function rowOf(view: ReturnType<typeof render>, email: string) {
  const name = view.getByText(email);
  const row = name.closest("[data-account-row]");
  if (!row) throw new Error(`no row for ${email}`);
  return within(row as HTMLElement);
}

/** The server says this account's login is gone, and the list is read again. */
async function breakLogin(view: ReturnType<typeof render>) {
  accounts = [
    {
      ...(accounts[0] as (typeof accounts)[number]),
      connected: false,
      needsReconnect: true,
      reconnectReason: "credentials_empty",
    },
    accounts[1] as (typeof accounts)[number],
  ];
  await queryClient.invalidateQueries({ queryKey: ["claude-code"] });
  await waitFor(() =>
    expect(view.queryByText(/sign-in is empty/)).toBeTruthy(),
  );
}

test("1. the reason is on the row, and Refresh usage is not offered while the login is gone", async () => {
  const view = await screen();
  const user = userOf();
  await breakLogin(view);
  const broken = rowOf(view, "ana@empresa.test");
  // The sentence for the server's code, never the code itself.
  expect(
    broken.getByText(/sign-in is empty. Use Reconnect to sign in/),
  ).toBeTruthy();
  expect(view.queryByText("credentials_empty")).toBeNull();

  /*
   * THE MENU STILL OPENS — it has nothing wrong to offer. What it must not offer is Refresh usage,
   * which cannot read a usage for a login that is gone and used to replace the reason with
   * "try again", nor a second Reconnect beside the button now on the row.
   */
  await user.click(broken.getByRole("button", { name: /More actions/ }));
  await waitFor(() => expect(view.getByRole("menu")).toBeTruthy());
  expect(
    within(view.getByRole("menu")).queryByText("Refresh usage"),
  ).toBeNull();
  expect(within(view.getByRole("menu")).queryByText("Reconnect")).toBeNull();
  await user.keyboard("{Escape}");
  /* The healthy row keeps both, so the rule is about the login and not about the screen. */
  const healthy = rowOf(view, "bia@empresa.test");
  await user.click(healthy.getByRole("button", { name: /More actions/ }));
  await waitFor(() => expect(view.getByText("Refresh usage")).toBeTruthy());
});

test("2. Reconnect is a button on the row, and the menu does not repeat it", async () => {
  const view = await screen();
  const user = userOf();
  await breakLogin(view);
  const broken = rowOf(view, "ana@empresa.test");
  const button = broken.getByRole("button", { name: "Reconnect" });
  expect(button).toBeTruthy();
  /* ONE ACTION, ONE CONTROL: the menu does not offer a second Reconnect. */
  await user.click(broken.getByRole("button", { name: /More actions/ }));
  await waitFor(() => expect(view.getByRole("menu")).toBeTruthy());
  expect(within(view.getByRole("menu")).queryByText("Reconnect")).toBeNull();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(view.queryByRole("menu")).toBeNull());
  await user.click(button);
  await waitFor(() =>
    expect(calls.some((call) => call.path.endsWith("/login"))).toBe(true),
  );
});

test("3. the reconnect panel names the account it is for", async () => {
  /*
   * THE PANEL IS `AddFlow`. With three accounts on screen it said only "Claude", so somebody with
   * two rows needing a login could not tell which one they had pressed.
   */
  const view = render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <AddFlow
          heading={(text) => <h2>{text}</h2>}
          onAdded={() => undefined}
          onBack={() => undefined}
          provider={{
            vendor: "anthropic",
            label: "Anthropic",
            keyProvider: "anthropic",
            subscriptionProvider: "claude-code",
            keyUrl: null,
            perPersonKey: true,
            acceptsSubscription: true,
            available: true,
          }}
          reconnectAccountId={`claude-code:${BROKEN}`}
          scope="me"
        />
      </TooltipProvider>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(view.getByText(/ana@empresa\.test/)).toBeTruthy());
  expect(view.queryByText(/bia@empresa\.test/)).toBeNull();
});

test("4. a note about a failing account goes when the account works again", async () => {
  const view = await screen();
  const user = userOf();
  usageAnswer = { status: 503, body: { message: "read_failed" } };
  const healthy = rowOf(view, "bia@empresa.test");
  await user.click(healthy.getByRole("button", { name: /More actions/ }));
  await user.click(view.getByText("Refresh usage"));
  await waitFor(() =>
    expect(rowOf(view, "bia@empresa.test").getByText(/Try again/)).toBeTruthy(),
  );
  /*
   * The account is fine again — reconnected in another tab, or a moment later. The note is the
   * answer to one read and must not outlive it.
   */
  usageAnswer = {
    status: 200,
    body: { usage: { windows: [{ key: "session", usedPercent: 10 }] } },
  };
  await user.click(healthy.getByRole("button", { name: /More actions/ }));
  await user.click(view.getByText("Refresh usage"));
  await waitFor(() =>
    expect(rowOf(view, "bia@empresa.test").queryByText(/Try again/)).toBeNull(),
  );
});

test("5. a refusal that arrives as a code is never printed as one", async () => {
  const view = await screen();
  const user = userOf();
  usageAnswer = { status: 503, body: { message: "token_refused" } };
  const healthy = rowOf(view, "bia@empresa.test");
  await user.click(healthy.getByRole("button", { name: /More actions/ }));
  await user.click(view.getByText("Refresh usage"));
  await waitFor(() =>
    expect(
      rowOf(view, "bia@empresa.test").getByText(
        /Claude refused this account's sign-in/,
      ),
    ).toBeTruthy(),
  );
  expect(view.queryByText("token_refused")).toBeNull();
});
