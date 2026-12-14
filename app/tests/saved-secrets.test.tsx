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
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SavedSecrets } from "@/components/settings/saved-secrets";
import i18n from "@/i18n";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * The list in Settings: what it says about a secret, and the two things it can do to one.
 *
 * The value is the thing this screen must never have. So the checks are: the row names the secret and
 * its scope but shows no value; replacing sends the new value and nothing else; removing asks first;
 * and the field is a password field, so a shoulder behind the person does not read it.
 */
beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3010" }));
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = globalThis.fetch;
const defaults = queryClient.getDefaultOptions();

type Call = { method: string; path: string; body: unknown };
let calls: Call[] = [];
let secrets: unknown[] = [];
let forbidden = false;

beforeEach(() => {
  queryClient.clear();
  queryClient.setDefaultOptions({
    ...defaults,
    queries: { ...defaults.queries, retry: false },
    mutations: { ...defaults.mutations, retry: false },
  });
  void i18n.changeLanguage("en");
  calls = [];
  forbidden = false;
  secrets = [
    {
      id: "secret-1",
      name: "STRIPE_API_KEY",
      title: "Stripe key for the report",
      scope: "person",
      agentId: null,
      updatedAt: "2026-11-14T10:00:00.000Z",
      lastUsedAt: "2026-11-14T11:00:00.000Z",
    },
    {
      id: "secret-2",
      name: "SMTP_PASSWORD",
      title: "Mailbox",
      scope: "agent",
      agentId: "bot-1",
      updatedAt: "2026-11-14T10:00:00.000Z",
      lastUsedAt: null,
    },
  ];
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      const method = init?.method ?? "GET";
      if (method !== "GET") calls.push({ method, path, body: init?.body });
      if (forbidden) return Response.json({ error: "no" }, { status: 403 });
      if (method === "GET" && path.endsWith("/api/secrets"))
        return Response.json({ secrets });
      if (method === "PUT") return Response.json({ secret: secrets[0] });
      if (method === "DELETE") {
        secrets = secrets.filter(
          (item) => !path.endsWith((item as { id: string }).id),
        );
        return Response.json({ deleted: true });
      }
      return Response.json({});
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
  queryClient.clear();
  queryClient.setDefaultOptions(defaults);
});

const open = () =>
  render(
    <QueryClientProvider client={queryClient}>
      <SavedSecrets />
    </QueryClientProvider>,
  );

test("a row names the secret and its scope, and never shows a value", async () => {
  const view = open();
  await view.findByText("Stripe key for the report");
  const text = view.container.textContent ?? "";
  expect(text).toContain("STRIPE_API_KEY");
  expect(text).toContain("All your agents");
  expect(text).toContain("This agent only");
  // The one that has never been used says so; the one that has, says when.
  expect(text).toContain("not used yet");
  expect(text).toContain("last used");
  // Nothing that looks like a value is on screen.
  expect(text).not.toContain("sk-");
});

test("replacing sends the new value to that secret and nothing else", async () => {
  const view = open();
  await view.findByText("Stripe key for the report");
  fireEvent.click(
    view.getAllByRole("button", { name: "Replace" })[0] as HTMLElement,
  );
  const field = view.getByLabelText(
    "New value for STRIPE_API_KEY",
  ) as HTMLInputElement;
  // A password field: what is typed is not readable over a shoulder.
  expect(field.type).toBe("password");
  // Typed, not assigned: the field is Base UI's, and this harness only routes keys it dispatches.
  await userEvent.setup({ document }).type(field, "sk-live-new-value");
  fireEvent.click(view.getByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(calls.at(-1)).toMatchObject({
      method: "PUT",
      path: "/api/secrets/secret-1",
      body: JSON.stringify({ value: "sk-live-new-value" }),
    }),
  );
});

test("removing asks first, and only the confirmation removes", async () => {
  const view = open();
  await view.findByText("Mailbox");
  fireEvent.click(view.getByRole("button", { name: "Remove SMTP_PASSWORD" }));
  expect(calls.filter((call) => call.method === "DELETE")).toHaveLength(0);
  fireEvent.click(await view.findByRole("button", { name: "Cancel" }));
  expect(calls.filter((call) => call.method === "DELETE")).toHaveLength(0);
  fireEvent.click(view.getByRole("button", { name: "Remove SMTP_PASSWORD" }));
  fireEvent.click(await view.findByRole("button", { name: "Remove" }));
  await waitFor(() =>
    expect(calls.at(-1)).toMatchObject({
      method: "DELETE",
      path: "/api/secrets/secret-2",
    }),
  );
});

test("an empty list says where these come from", async () => {
  secrets = [];
  const view = open();
  await view.findByText("No secrets saved yet");
  expect(view.container.textContent).toContain(
    "When an agent needs a key, it asks in the conversation",
  );
});

test("when the server refuses, the person reads one sentence and nothing is invented", async () => {
  forbidden = true;
  const view = open();
  await view.findByText("Couldn't load your saved secrets.");
  expect(view.queryByText("Stripe key for the report")).toBeNull();
});
