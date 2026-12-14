import { describe, expect, test } from "bun:test";
import { createCommandRouter } from "../src/delivery/commands";
import { createDeliveryRouter } from "../src/delivery/router";
import type { DeliveryBinding } from "../src/delivery/types";

/**
 * #125 slice 1 at the router's door: `/ajuda` is answered by the server and starts no turn.
 *
 * The command is handled where the message arrives, beside the approval answers, so the Bot never
 * sees the text and no run is paid for it. Anything else reaches the Bot exactly as before.
 */

const owner: DeliveryBinding = {
  id: "db_1",
  ownerUserId: "owner-1",
  channelId: "channel-1",
  agentId: "bot-1",
  threadId: "thread-1",
  transport: "whatsapp",
  realm: "wa",
  identity: "+5551999999999",
  address: null,
  audience: "owner",
  createdAt: new Date(0),
  updatedAt: new Date(0),
} as DeliveryBinding;

function fixture(over: { binding?: DeliveryBinding } = {}) {
  const bound = over.binding ?? owner;
  const queued: string[] = [];
  const replied: { text: string; dedupeKey: string }[] = [];
  const made = createDeliveryRouter({
    store: {
      findBinding: async () => bound,
      offerInbox: async (input: { text: string }) => {
        queued.push(input.text);
        return { queued: true as const, inboxId: "inbox-1" };
      },
    } as never,
    queue: {} as never,
    owner: "worker",
    authoriseScope: async () => true,
    scopeFor: async () => null,
    runTurn: async () => ({ replyText: "" }),
    providers: {},
    chatCommands: createCommandRouter({
      reply: async ({ text, dedupeKey }) => {
        replied.push({ text, dedupeKey });
        return true;
      },
      locale: "pt-BR",
    }),
  });
  return { router: made, queued, replied, binding: bound };
}

async function send(
  router: ReturnType<typeof createDeliveryRouter>,
  binding: DeliveryBinding,
  text: string,
  externalId = "msg-1",
) {
  return router.receive({
    source: binding.transport as never,
    realm: binding.realm,
    identity: binding.identity,
    externalId,
    text,
  });
}

describe("#125 slice 1 — the router's door", () => {
  test("/ajuda is answered and starts no turn", async () => {
    const { router, queued, replied, binding } = fixture();
    const result = await send(router, binding, "/ajuda");
    expect(replied).toHaveLength(1);
    expect(replied[0]?.text).toContain("Comandos que eu entendo:");
    expect(queued).toEqual([]);
    expect(result.queued).toBe(false);
  });

  test("a normal message still reaches the Bot", async () => {
    const { router, queued, replied, binding } = fixture();
    await send(router, binding, "como está a previsão?");
    expect(queued).toEqual(["como está a previsão?"]);
    expect(replied).toHaveLength(0);
  });

  test("a customer's chat treats /ajuda as a message", async () => {
    const customer = { ...owner, audience: "external" as const };
    const { router, queued, replied, binding } = fixture({ binding: customer });
    await send(router, binding, "/ajuda");
    expect(replied).toHaveLength(0);
    expect(queued).toEqual(["/ajuda"]);
  });

  test("no command router means every message is a message", async () => {
    const queued: string[] = [];
    const made = createDeliveryRouter({
      store: {
        findBinding: async () => owner,
        offerInbox: async (input: { text: string }) => {
          queued.push(input.text);
          return { queued: true as const, inboxId: "inbox-1" };
        },
      } as never,
      queue: {} as never,
      owner: "worker",
      authoriseScope: async () => true,
      scopeFor: async () => null,
      runTurn: async () => ({ replyText: "" }),
      providers: {},
    });
    await made.receive({
      source: "whatsapp",
      realm: "wa",
      identity: "+5551999999999",
      externalId: "msg-1",
      text: "/ajuda",
    });
    expect(queued).toEqual(["/ajuda"]);
  });
});
