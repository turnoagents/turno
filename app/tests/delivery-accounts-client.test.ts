import { afterEach, expect, test } from "bun:test";
import {
  connectTelegram,
  DeliveryAccountError,
  removeDeliveryAccount,
  retargetDeliveryAccount,
  startWhatsApp,
  whatsappStatus,
} from "@/lib/delivery-accounts";

const saved = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = saved;
});
test("personal pairing sends the exact target and reads its status without storing QR", async () => {
  const calls: { url: string; method?: string; body?: string }[] = [];
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({
        url: String(input),
        method: init?.method,
        body: init?.body as string | undefined,
      });
      return Response.json({
        account: { id: "a" },
        pairing: {
          kind: "qr",
          value: "example",
          expiresAt: "2026-01-01T00:00:00Z",
        },
        linkCommand: "link example",
      });
    },
    { preconnect: saved.preconnect },
  );
  const result = await startWhatsApp({
    channelId: "c",
    agentId: "a",
    mode: "personal",
  });
  expect(result.pairing?.value).toBe("example");
  await whatsappStatus("a/b");
  expect(calls[0]?.url).toBe("/api/delivery/whatsapp/personal/start");
  expect(JSON.parse(calls[0]?.body ?? "{}")).toEqual({
    channelId: "c",
    agentId: "a",
    mode: "personal",
  });
  expect(calls[1]?.url).toBe("/api/delivery/whatsapp/personal/a%2Fb/status");
});
test("a server refusal retains only code and status, never the body or token", async () => {
  globalThis.fetch = Object.assign(
    async () =>
      Response.json(
        { code: "telegram_token_invalid", error: "secret" },
        { status: 422 },
      ),
    { preconnect: saved.preconnect },
  );
  try {
    await connectTelegram({
      channelId: "c",
      agentId: "a",
      botToken: "secret",
      mode: "personal",
      webhook: false,
    });
    throw new Error("unexpected success");
  } catch (error) {
    expect(error).toBeInstanceOf(DeliveryAccountError);
    expect((error as DeliveryAccountError).code).toBe("telegram_token_invalid");
    expect((error as Error).message).not.toContain("secret");
  }
});
test("disconnect accepts an empty 204 response", async () => {
  globalThis.fetch = Object.assign(
    async () => new Response(null, { status: 204 }),
    { preconnect: saved.preconnect },
  );
  expect(await removeDeliveryAccount("account")).toBeUndefined();
});

test("changing who answers names only the conversation and the agent", async () => {
  const calls: { url: string; method?: string; body: unknown }[] = [];
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({
        url: String(input),
        method: init?.method,
        body: JSON.parse(String(init?.body)),
      });
      return Response.json({ channelId: "c", agentId: "b" });
    },
    { preconnect: saved.preconnect },
  );
  await retargetDeliveryAccount({ id: "a/b", channelId: "c", agentId: "b" });
  expect(calls).toEqual([
    {
      url: "/api/delivery/accounts/a%2Fb/target",
      method: "PUT",
      body: { channelId: "c", agentId: "b" },
    },
  ]);
});
