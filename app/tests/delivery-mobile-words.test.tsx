import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { MobileAccounts } from "@/components/delivery/mobile-accounts";
import i18n from "@/i18n";
import type { Reachability } from "@/lib/delivery";
import type { DeliveryAccount } from "@/lib/delivery-accounts";
import { settleReactWork } from "./settle-react-work";

/**
 * WhatsApp and Telegram on the personal settings page, after the Mac pass (#69).
 *
 * Three of the four findings are about the words the screen uses: a group called "Connected" above
 * an account that is only waiting, one sentence shared by two different services, and a panel that
 * asked for a conversation before it would show a QR. The behaviours are asserted, not the markup.
 */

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

function account(over: Partial<DeliveryAccount> = {}): DeliveryAccount {
  return {
    id: "a",
    transport: "whatsapp",
    mode: "personal",
    label: "WhatsApp pessoal",
    maskedExternalId: "****e25d",
    status: "pairing",
    errorCode: null,
    ...over,
  };
}

function reach(accounts: DeliveryAccount[]): Reachability {
  return {
    bindings: [],
    devices: [],
    deliveries: [],
    accounts,
    available: {
      slack: false,
      teams: false,
      sms: false,
      push: false,
      whatsappPersonal: true,
      telegram: true,
    },
  };
}

function draw(accounts: DeliveryAccount[]) {
  globalThis.fetch = Object.assign(
    async () => Response.json({ channels: [], nextCursor: null, agents: [] }),
    { preconnect: oldFetch.preconnect },
  );
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MobileAccounts reach={reach(accounts)} />
    </QueryClientProvider>,
  );
}

test("an account that is only waiting is not filed under Connected", () => {
  const view = draw([account({ status: "pairing" })]);
  expect(view.getByText("Waiting for connection")).toBeTruthy();
  expect(view.queryByText("Connected")).toBeNull();
});

test("a group with one connected account and one waiting says both", () => {
  const view = draw([
    account({ status: "connected", transport: "telegram", label: "Telegram" }),
    account({ status: "pairing" }),
  ]);
  expect(view.getByText("Connected and waiting")).toBeTruthy();
});

test("every account connected is still simply Connected", () => {
  const view = draw([account({ status: "connected" })]);
  expect(view.getByText("Connected")).toBeTruthy();
  expect(view.queryByText("Connected and waiting")).toBeNull();
});

test("WhatsApp and Telegram say different things, each about its own way of connecting", () => {
  const view = draw([]);
  expect(
    view.getByText("Scan a QR code with the number your agent will answer on."),
  ).toBeTruthy();
  expect(
    view.getByText("Create a bot with BotFather and paste its token here."),
  ).toBeTruthy();
});

test("the panel asks which agent, not which of its conversations", async () => {
  const view = draw([]);
  // Opening WhatsApp is the row itself.
  (await view.findByText("WhatsApp")).click();
  expect(await view.findByText("Which agent answers?")).toBeTruthy();
  expect(view.queryByText("Conversation")).toBeNull();
  expect(view.getByText("Advanced")).toBeTruthy();
});

test("Advanced is where the conversation is, for somebody who wants another", async () => {
  const view = draw([]);
  (await view.findByText("WhatsApp")).click();
  (await view.findByText("Advanced")).click();
  expect(await view.findByText("Conversation")).toBeTruthy();
});
