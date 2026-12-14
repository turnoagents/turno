import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MobileAccounts } from "@/components/delivery/mobile-accounts";
import i18n from "@/i18n";
import type { Reachability } from "@/lib/delivery";
import { settleReactWork } from "./settle-react-work";

const oldFetch = globalThis.fetch;
beforeAll(async () => {
  GlobalRegistrator.register();
  await i18n.changeLanguage("en");
  window.matchMedia = (() => ({
    matches: true,
    addEventListener() {},
    removeEventListener() {},
  })) as unknown as typeof window.matchMedia;
});
afterEach(() => {
  cleanup();
  globalThis.fetch = oldFetch;
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});
const reach: Reachability = {
  bindings: [],
  devices: [],
  deliveries: [],
  accounts: [
    {
      id: "a",
      transport: "telegram",
      mode: "personal",
      label: "Telegram",
      maskedExternalId: "****bot",
      status: "connected",
      errorCode: null,
    },
  ],
  available: {
    slack: false,
    teams: false,
    sms: false,
    push: false,
    whatsappPersonal: true,
    telegram: true,
  },
};
test("account states are visible and disconnect requires an explicit confirmation", async () => {
  const writes: string[] = [];
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      writes.push(`${init?.method} ${String(input)}`);
      return new Response(null, { status: 204 });
    },
    { preconnect: oldFetch.preconnect },
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <MobileAccounts reach={reach} />
    </QueryClientProvider>,
  );
  expect(view.getByText(/\*\*\*\*bot/)).toBeTruthy();
  const user = userEvent.setup({ document });
  await user.click(view.getByRole("button", { name: "Disconnect" }));
  expect(writes).toEqual([]);
  expect(view.getByText("Disconnect this account?")).toBeTruthy();
  await user.click(view.getByRole("button", { name: "Cancel" }));
  expect(writes).toEqual([]);
});

test("company QR requires the explicit risk acknowledgement", async () => {
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      if (String(input).startsWith("/api/channels"))
        return Response.json({
          channels: [
            {
              id: "c1",
              name: "Example conversation",
              agentIds: ["a1"],
              active: true,
            },
          ],
          nextCursor: null,
        });
      return Response.json({ agents: [{ id: "a1", name: "Example agent" }] });
    },
    { preconnect: oldFetch.preconnect },
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const { MobileConnect } = await import(
    "@/components/delivery/mobile-accounts"
  );
  const view = render(
    <QueryClientProvider client={client}>
      <MobileConnect
        platform="whatsapp"
        fixedBot="a1"
        mode="company"
        close={() => {}}
      />
    </QueryClientProvider>,
  );
  const user = userEvent.setup({ document });
  await user.click(view.getByRole("combobox", { name: "Conversation" }));
  await user.click(
    await view.findByRole("option", { name: "Example conversation" }),
  );
  const button = view.getByRole("button", {
    name: "Generate QR code",
  }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  await user.click(view.getByRole("checkbox"));
  expect(button.disabled).toBe(false);
});

test("resuming a pairing reads the open QR instead of starting again", async () => {
  const writes: string[] = [];
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      writes.push(`${init?.method ?? "GET"} ${String(input)}`);
      return Response.json({
        account: {
          id: "a",
          transport: "whatsapp",
          mode: "personal",
          label: "WhatsApp",
          maskedExternalId: null,
          status: "pairing",
          errorCode: null,
        },
        pairing: {
          kind: "qr",
          value: "2@PIXEL-DEMO-QR",
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
        },
        linkCommand: "link 8f3c2a",
        pairingErrorCode: null,
      });
    },
    { preconnect: oldFetch.preconnect },
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <MobileAccounts
        reach={{
          ...reach,
          accounts: [
            {
              id: "a",
              transport: "whatsapp",
              mode: "personal",
              label: "WhatsApp",
              maskedExternalId: null,
              status: "pairing",
              errorCode: null,
            },
          ],
          bindings: [
            {
              id: "b",
              transport: "whatsapp",
              channelId: "c1",
              agentId: "ag1",
              accountId: "a",
              address: "+5551999999999",
              enabled: true,
            },
          ],
        }}
      />
    </QueryClientProvider>,
  );
  const user = userEvent.setup({ document });
  await user.click(view.getByRole("button", { name: "Continue" }));
  await waitFor(() =>
    expect(writes).toEqual(["GET /api/delivery/whatsapp/personal/a/status"]),
  );
  await waitFor(() => expect(view.getByText("link 8f3c2a")).toBeTruthy());
  expect(view.getByText("Scan this QR code in WhatsApp.")).toBeTruthy();
});
