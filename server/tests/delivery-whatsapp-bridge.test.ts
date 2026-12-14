import { describe, expect, test } from "bun:test";
import { createDeliveryRunners } from "../src/delivery/runners";
import {
  createBridgeClient,
  createBridgeTextTransport,
  createWhatsAppBridgeSupervisor,
  handleBridgePairEvent,
} from "../src/delivery/whatsapp-bridge";

describe("WhatsApp bridge", () => {
  test("a logged-out account waits for the owner instead of restarting", async () => {
    let starts = 0;
    const runner = createDeliveryRunners({
      store: {
        activeAccounts: async () => [
          {
            id: "account",
            status: "action_required",
            lastErrorCode: "whatsapp_logged_out",
          },
        ],
        setAccountStatus: async () => {},
      } as never,
      accounts: {
        bridgeClient: async () => {
          starts++;
          throw new Error("must not start");
        },
      } as never,
      inbound: {} as never,
    });
    await runner.sweepWhatsApp();
    expect(starts).toBe(0);
  });
  test("logout event is distinguished from transient disconnects", () => {
    let logouts = 0;
    const callback = {
      onLoggedOut: () => {
        logouts++;
      },
    };
    handleBridgePairEvent({ event: "disconnected" }, callback);
    handleBridgePairEvent({ event: "error", error: "logged_out" }, callback);
    expect(logouts).toBe(1);
  });
  test("the client sends the bearer and reads messages, health and numbers", async () => {
    const seen: Array<{ url: string; auth: string | null }> = [];
    const client = createBridgeClient({
      baseUrl: "http://127.0.0.1:5555",
      token: "bridge-token",
      fetch: async (url, init) => {
        seen.push({
          url: String(url),
          auth: new Headers(init?.headers).get("authorization"),
        });
        const path = new URL(String(url)).pathname;
        if (path === "/health") return Response.json({ status: "connected" });
        if (path === "/messages")
          return Response.json([
            {
              id: "m1",
              chatId: "5551999999999@s.whatsapp.net",
              senderId: "5551999999999",
              text: "oi",
              fromMe: false,
              isGroup: false,
              pushName: "Ana",
            },
          ]);
        if (path === "/send")
          return Response.json({ success: true, messageId: "out-1" });
        return Response.json({
          exists: true,
          chatId: "5551999999999@s.whatsapp.net",
        });
      },
    });
    expect(await client.health()).toEqual({ status: "connected" });
    expect(await client.messages()).toEqual([
      {
        id: "m1",
        chatId: "5551999999999@s.whatsapp.net",
        senderId: "5551999999999",
        senderAltId: null,
        text: "oi",
        fromMe: false,
        isGroup: false,
        timestamp: null,
        pushName: "Ana",
        media: false,
      },
    ]);
    expect(await client.send("5551999999999@s.whatsapp.net", "olá")).toBe(
      "out-1",
    );
    expect(await client.checkNumber("+5551999999999")).toBe(true);
    expect(seen.every((call) => call.auth === "Bearer bridge-token")).toBe(
      true,
    );
  });

  test("a send without a message id is a failure, not a silent success", async () => {
    const client = createBridgeClient({
      baseUrl: "http://127.0.0.1:5555",
      token: "bridge-token",
      fetch: async () => Response.json({ success: true }),
    });
    await expect(client.send("chat", "olá")).rejects.toThrow(
      "bridge_missing_message_id",
    );
  });

  test("the bridge is a TextTransport, so the router can use it like any provider", async () => {
    const sent: unknown[] = [];
    const client = createBridgeClient({
      baseUrl: "http://127.0.0.1:5555",
      token: "bridge-token",
      fetch: async (_url, init) => {
        sent.push(JSON.parse(String(init?.body)));
        return Response.json({ success: true, messageId: "out-2" });
      },
    });
    const transport = createBridgeTextTransport(client);
    expect(
      await transport.send({ id: "o", address: "chat", text: "olá" }),
    ).toEqual({ id: "out-2", status: "sent" });
    expect(sent[0]).toEqual({ chatId: "chat", message: "olá" });
  });

  test("with number verification on, a number without WhatsApp is refused before /send", async () => {
    const sent: unknown[] = [];
    const client = createBridgeClient({
      baseUrl: "http://127.0.0.1:5555",
      token: "bridge-token",
      fetch: async (url, init) => {
        if (String(url).includes("/check-number"))
          return Response.json({ exists: false });
        sent.push(JSON.parse(String(init?.body)));
        return Response.json({ success: true, messageId: "out-3" });
      },
    });
    const transport = createBridgeTextTransport(client, { verifyNumber: true });
    await expect(
      transport.send({
        id: "o",
        address: "5551999999999@s.whatsapp.net",
        text: "olá",
      }),
    ).rejects.toMatchObject({ code: "number_not_on_whatsapp" });
    expect(sent).toHaveLength(0);
  });

  test("the supervisor starts one process per account and stops it when idle", async () => {
    const spawned: string[] = [];
    const killed: string[] = [];
    const supervisor = createWhatsAppBridgeSupervisor({
      sessionRoot: "/tmp/openbot-wa",
      idleSeconds: 0,
      spawn: async ({ accountId, port }) => {
        spawned.push(accountId);
        let exit: (code: number) => void = () => {};
        const exited = new Promise<number>((resolve) => {
          exit = resolve;
        });
        return {
          port,
          token: "token",
          kill: () => {
            killed.push(accountId);
            exit(0);
          },
          exited,
        };
      },
    });
    const first = await supervisor.ensure("da_1");
    const again = await supervisor.ensure("da_1");
    expect(spawned).toEqual(["da_1"]);
    expect(again.baseUrl).toBe(first.baseUrl);
    expect(again.token).toBe("token");
    expect(supervisor.portOf("da_1")).toBeGreaterThan(0);
    expect(supervisor.sweep()).toEqual(["da_1"]);
    expect(killed).toEqual(["da_1"]);
    expect(supervisor.isRunning("da_1")).toBe(false);
  });
});
