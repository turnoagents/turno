import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { splitClientChannels } from "@/components/app-sidebar/app-sidebar";
import { ClientChannels } from "@/components/delivery/client-channels-page";
import { CloudApiSheet } from "@/components/delivery/cloud-api-sheet";
import i18n from "@/i18n";
import type { ChannelSummary } from "@/lib/channels/queries";
import { companyDeliveryQueryOptions } from "@/lib/delivery-admin";
import { deliveryWindow } from "@/lib/delivery-window";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

const oldFetch = globalThis.fetch;
beforeAll(async () => {
  GlobalRegistrator.register({ url: "http://localhost:3000/" });
  await i18n.changeLanguage("pt-BR");
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  globalThis.fetch = oldFetch;
});
afterAll(async () => {
  await settleReactWork();
  await i18n.changeLanguage("en");
  GlobalRegistrator.unregister();
});

test("the 24-hour window counts down and stops at zero", () => {
  const now = Date.parse("2026-11-12T12:00:00.000Z");
  expect(deliveryWindow("2026-11-12T15:00:00.000Z", now)).toEqual({
    open: true,
    hours: 3,
    minutes: 0,
  });
  expect(deliveryWindow("2026-11-12T12:05:00.000Z", now)).toEqual({
    open: true,
    hours: 0,
    minutes: 5,
  });
  expect(deliveryWindow("2026-11-12T11:59:00.000Z", now)).toEqual({
    open: false,
  });
  expect(deliveryWindow(null, now)).toBeNull();
  expect(deliveryWindow("not a date", now)).toBeNull();
});

test("customer conversations split from the person's own", () => {
  const client = {
    id: "c1",
    name: "WhatsApp · Maria",
    delivery: {
      transport: "whatsapp",
      contactName: "Maria",
      windowEndsAt: null,
    },
  } as unknown as ChannelSummary;
  const own = { id: "c2", name: "Planejamento" } as unknown as ChannelSummary;
  const split = splitClientChannels([client, own]);
  expect(split.clients.map((channel) => channel.id)).toEqual(["c1"]);
  expect(split.own.map((channel) => channel.id)).toEqual(["c2"]);
});

test("without the admin route the screen reads the accounts the owner already has", async () => {
  const calls: string[] = [];
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url.startsWith("/api/delivery/admin/"))
        return new Response("{}", { status: 404 });
      return Response.json({
        bindings: [],
        accounts: [
          {
            id: "a1",
            transport: "whatsapp",
            mode: "company",
            label: "WhatsApp da loja",
            maskedExternalId: "****1234",
            status: "connected",
            errorCode: null,
          },
          {
            id: "a2",
            transport: "telegram",
            mode: "personal",
            label: "Meu Telegram",
            maskedExternalId: null,
            status: "connected",
            errorCode: null,
          },
        ],
        devices: [],
        deliveries: [
          {
            id: "d1",
            transport: "whatsapp",
            kind: "reply",
            state: "failed",
            error: "blocked",
            errorCode: "delivery_window_closed",
            accountId: "a1",
            createdAt: "2026-11-12T12:00:00.000Z",
          },
        ],
        available: {},
      });
    },
    { preconnect: oldFetch.preconnect },
  );
  const data = await queryClient.fetchQuery(companyDeliveryQueryOptions());
  expect(calls).toEqual([
    "/api/delivery/admin/accounts",
    "/api/delivery/admin/failures?limit=50",
    "/api/delivery/admin/clients?limit=100",
    "/api/delivery",
  ]);
  expect(data.accounts.map((account) => account.id)).toEqual(["a1"]);
  expect(data.refused[0]?.errorCode).toBe("delivery_window_closed");
});

test("the admin routes carry the risk, the link and the customer window", async () => {
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/delivery/admin/accounts")
        return Response.json({
          accounts: [
            {
              id: "a1",
              transport: "whatsapp_cloud",
              mode: "company",
              label: "WhatsApp oficial",
              maskedExternalId: "****1234",
              status: "connected",
              errorCode: null,
              riskAcceptedAt: "2026-11-10T12:00:00.000Z",
              riskAcceptedByName: "Ana",
              waLink: "https://wa.me/5551999999999",
            },
          ],
        });
      if (url.startsWith("/api/delivery/admin/failures"))
        return Response.json({ failures: [] });
      if (url.startsWith("/api/delivery/admin/clients"))
        return Response.json({
          clients: [
            {
              id: "c1",
              accountId: "a1",
              transport: "whatsapp_cloud",
              accountLabel: "WhatsApp oficial",
              contactName: "Maria",
              lastInboundAt: "2026-11-12T12:00:00.000Z",
              windowEndsAt: "2026-11-13T12:00:00.000Z",
            },
          ],
        });
      return new Response("{}", { status: 404 });
    },
    { preconnect: oldFetch.preconnect },
  );
  const data = await queryClient.fetchQuery(companyDeliveryQueryOptions());
  expect(data.source).toBe("admin");
  expect(data.accounts[0]?.waLink).toBe("https://wa.me/5551999999999");
  expect(data.accounts[0]?.riskAcceptedByName).toBe("Ana");
  expect(data.clients[0]?.windowEndsAt).toBe("2026-11-13T12:00:00.000Z");
});

test("the company screen shows the risk line and the refusal in words", async () => {
  queryClient.setQueryData(companyDeliveryQueryOptions().queryKey, {
    source: "admin",
    clients: [],
    accounts: [
      {
        id: "a1",
        transport: "whatsapp",
        mode: "company",
        label: "WhatsApp da loja",
        maskedExternalId: "****1234",
        status: "connected",
        errorCode: null,
        riskAcceptedAt: "2026-11-10T12:00:00.000Z",
        riskAcceptedByName: "Ana",
      },
    ],
    refused: [
      {
        id: "d1",
        transport: "whatsapp",
        accountId: "a1",
        accountLabel: "WhatsApp da loja",
        contactName: "Maria",
        text: "Oi",
        errorCode: "delivery_window_closed",
        createdAt: "2026-11-12T12:00:00.000Z",
      },
    ],
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <ClientChannels />
    </QueryClientProvider>,
  );
  await waitFor(() =>
    expect(view.container.textContent).toContain("Não oficial"),
  );
  expect(view.container.textContent).toContain("aceito por Ana em 10 nov");
  expect(view.container.textContent).toContain("Para Maria");
  expect(view.container.textContent).toContain(
    "A janela de 24 h fechou. Só um modelo aprovado pela Meta pode abrir a conversa de novo.",
  );
  // The stable code stays behind "Ver detalhes", for support.
  expect(view.container.querySelector("code")).toBeNull();
  fireEvent.click(view.getByRole("button", { name: "Ver detalhes" }));
  expect(view.container.querySelector("code")?.textContent).toBe(
    "delivery_window_closed",
  );
});

test("another administrator's number names its agent and cannot be changed here", async () => {
  queryClient.setQueryData(companyDeliveryQueryOptions().queryKey, {
    source: "admin",
    clients: [],
    refused: [],
    accounts: [
      {
        id: "a1",
        transport: "telegram",
        mode: "company",
        label: "@suporte_bot",
        maskedExternalId: null,
        status: "connected",
        errorCode: null,
        ownerId: "another-admin",
        agentId: "their-agent",
        agentName: "Suporte",
      },
    ],
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <ClientChannels />
    </QueryClientProvider>,
  );
  const select = await view.findByRole("combobox");
  expect(select.textContent).toContain("Suporte");
  expect(
    select.hasAttribute("disabled") ||
      select.getAttribute("aria-disabled") === "true",
  ).toBe(true);
  expect(view.queryByRole("button", { name: "Desconectar" })).toBeNull();
});

test("the desktop Cloud API form asks for a public address and cannot connect", async () => {
  const view = render(
    <QueryClientProvider client={queryClient}>
      <CloudApiSheet desktop onOpenChange={() => {}} open />
    </QueryClientProvider>,
  );
  await waitFor(() =>
    expect(view.container.ownerDocument.body.textContent).toContain(
      "Este computador não tem endereço público",
    ),
  );
  const button = view.getByRole("button", { name: "Testar e conectar" });
  expect(button.hasAttribute("disabled")).toBe(true);
});
