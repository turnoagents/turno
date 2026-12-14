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
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MessagesPersonal } from "@/components/delivery/messages-personal";
import { TooltipProvider } from "@/components/ui/tooltip";
import i18n from "@/i18n";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/*
 * #816: official WhatsApp in Conexões › Mensagens › Você (Figma "WhatsApp oficial", quadros 14–17).
 * The card offers the key from WhatsApp › Settings › Agents first and the QR as the old way; the
 * window sends the key with who answers and where; Meta refusing the key says so on the field; and
 * an account whose key Meta stopped accepting asks only for a new key.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3010" }));
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = globalThis.fetch;
const defaults = queryClient.getDefaultOptions();

type Call = { method: string; path: string; body: unknown };
let calls: Call[];
let accounts: Record<string, unknown>[];
let bindings: Record<string, unknown>[];
let connectAnswer: () => Response;

beforeEach(() => {
  queryClient.clear();
  queryClient.setDefaultOptions({
    ...defaults,
    queries: { ...defaults.queries, retry: false },
    mutations: { ...defaults.mutations, retry: false },
  });
  void i18n.changeLanguage("en");
  calls = [];
  accounts = [];
  bindings = [];
  connectAnswer = () =>
    Response.json({ account: { id: "wa1" } }, { status: 201 });
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).replace(/^https?:\/\/[^/]+/, "");
      const method = init?.method ?? "GET";
      calls.push({
        method,
        path,
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
      if (path.startsWith("/api/delivery/whatsapp-agent/accounts"))
        return Response.json({ accounts: [], activeCount: 1, maxAccounts: 5 });
      if (path === "/api/delivery/whatsapp-agent/connect")
        return connectAnswer();
      if (path.startsWith("/api/delivery/whatsapp-agent/"))
        return Response.json({ account: { id: "wa1" } });
      if (path === "/api/delivery")
        return Response.json({
          bindings,
          accounts,
          devices: [],
          deliveries: [],
          available: {
            slack: false,
            teams: false,
            sms: false,
            push: false,
            whatsappPersonal: true,
            whatsappAgent: true,
            telegram: true,
          },
        });
      if (path.startsWith("/api/channels"))
        return Response.json({
          channels: [
            {
              id: "ch1",
              name: "Atlas",
              agentIds: ["ag1"],
              active: true,
              summary: null,
              lastMessage: null,
              lastMessageAgentId: null,
              createdAt: "2026-12-12T10:00:00Z",
              pinned: false,
              lastReadAt: null,
            },
          ],
          nextCursor: null,
        });
      if (path.startsWith("/api/agents"))
        return Response.json({
          agents: path.includes("hidden") ? [] : [{ id: "ag1", name: "Atlas" }],
        });
      return Response.json({});
    },
    { preconnect: originalFetch.preconnect },
  ) as typeof globalThis.fetch;
});

afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
  queryClient.clear();
  queryClient.setDefaultOptions(defaults);
});

const draw = () =>
  render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <MessagesPersonal />
      </TooltipProvider>
    </QueryClientProvider>,
  );

test("with no number yet, WhatsApp offers the official key first and the QR as the old way", async () => {
  const view = draw();
  await view.findByText(
    "Create an agent in WhatsApp and paste the API key. Takes 1 minute.",
  );
  expect(view.getByText("Official")).toBeTruthy();
  expect(view.getByText("Connect with a QR code")).toBeTruthy();
  expect(
    view.getByText("The old way, the number can get blocked."),
  ).toBeTruthy();
});

test("the window sends the key with who answers and where, then closes", async () => {
  const view = draw();
  await view.findByText("Official");
  await userEvent.click(view.getAllByRole("button", { name: "Connect" })[0]!);
  await view.findByText("Connect official WhatsApp");
  expect(
    view.getByText("In WhatsApp on your phone, open Settings › Agents."),
  ).toBeTruthy();
  await view.findByText("1 of 5 WhatsApp agents in use");
  const field = view.getByLabelText("API key") as HTMLInputElement;
  expect(field.type).toBe("password");
  await userEvent.type(field, "meta-agent-key-0123456789");
  const dialog = view.getByRole("dialog");
  const submit = [...dialog.querySelectorAll("button")].find(
    (button) => button.textContent === "Connect",
  )!;
  await waitFor(() => expect(submit.disabled).toBe(false));
  await userEvent.click(submit);
  await waitFor(() =>
    expect(
      calls.find((call) => call.path === "/api/delivery/whatsapp-agent/connect")
        ?.body,
    ).toEqual({
      agentId: "ag1",
      channelId: "ch1",
      apiKey: "meta-agent-key-0123456789",
    }),
  );
  await waitFor(() =>
    expect(view.queryByText("Connect official WhatsApp")).toBeNull(),
  );
});

test("a key Meta refuses is said on the field, and the window stays open", async () => {
  connectAnswer = () =>
    Response.json(
      { error: "x", code: "whatsapp_agent_token_invalid" },
      { status: 400 },
    );
  const view = draw();
  await view.findByText("Official");
  await userEvent.click(view.getAllByRole("button", { name: "Connect" })[0]!);
  const field = (await view.findByLabelText("API key")) as HTMLInputElement;
  await userEvent.type(field, "meta-agent-key-0123456789{Enter}");
  await view.findByText(
    "Meta didn't accept this key. Check it in WhatsApp under Settings › Agents and paste it again.",
  );
  expect(field.getAttribute("aria-invalid")).toBe("true");
  expect(view.getByText("Connect official WhatsApp")).toBeTruthy();
});

test("a key Meta stopped accepting asks only for a new key, sent to that account", async () => {
  accounts = [
    {
      id: "wa1",
      transport: "whatsapp_agent",
      mode: "personal",
      label: "WhatsApp Agent",
      maskedExternalId: null,
      status: "action_required",
      errorCode: "whatsapp_agent_token_invalid",
    },
  ];
  bindings = [
    {
      id: "b1",
      transport: "whatsapp_agent",
      channelId: "ch1",
      agentId: "ag1",
      accountId: "wa1",
      address: "",
      enabled: true,
    },
  ];
  const view = draw();
  await view.findByText(
    "Meta no longer accepts the key. It was deleted or replaced in WhatsApp.",
  );
  await userEvent.click(view.getByRole("button", { name: "Paste a new key" }));
  await view.findByText("Paste a new WhatsApp key");
  // Who answers and where are already on the card.
  expect(view.getByRole("dialog").textContent).not.toContain("Appears in");
  await userEvent.type(
    view.getByLabelText("API key"),
    "meta-agent-key-new-98765{Enter}",
  );
  await waitFor(() =>
    expect(
      calls.find(
        (call) =>
          call.method === "PUT" &&
          call.path === "/api/delivery/whatsapp-agent/wa1/key",
      )?.body,
    ).toEqual({ apiKey: "meta-agent-key-new-98765" }),
  );
});
