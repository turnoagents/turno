import { describe, expect, test } from "bun:test";
import { createDeliveryRouter } from "../src/delivery/router";
import type { DeliveryBinding } from "../src/delivery/types";

/**
 * #123 at the router's door: a message that answers an approval never becomes a turn.
 *
 * The answer is applied where the message arrives, and the Bot is not asked about a decision that
 * was already made. Anything that is not an answer goes on to the Bot exactly as it always did, so
 * "1" decides and "quero 2 pizzas" is still a message.
 */

const binding: DeliveryBinding = {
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

function router(over: { handled: boolean }) {
  const queued: string[] = [];
  const decided: string[] = [];
  const made = createDeliveryRouter({
    store: {
      findBinding: async () => binding,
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
    chatApprovals: {
      store: { openApprovals: async () => ["approval-1"] },
      approvals: {
        store: {
          get: async () => ({
            id: "approval-1",
            status: "pending",
            expiresAt: null,
            action: {
              botId: "bot-1",
              threadId: "thread-1",
              toolRef: "composio-gmail/GMAIL_SEND_EMAIL",
              scope: "composio-gmail",
            },
          }),
        },
        decide: async (_owner: string, id: string) => {
          decided.push(id);
        },
      },
      botName: async () => "Assistente",
      offerReply: async () => true,
      locale: "pt-BR" as const,
    },
  });
  return { router: made, queued, decided, handled: over.handled };
}

describe("#123 the router's door", () => {
  test("a reply that decides starts no turn", async () => {
    const { router: made, queued, decided } = router({ handled: true });
    const result = await made.receive({
      source: "whatsapp",
      realm: "wa",
      identity: "+5551999999999",
      externalId: "msg-1",
      text: "1",
    });
    expect(decided).toEqual(["approval-1"]);
    expect(queued).toEqual([]);
    expect(result.queued).toBe(false);
  });

  test("an ordinary message still reaches the Bot", async () => {
    const { router: made, queued, decided } = router({ handled: false });
    await made.receive({
      source: "whatsapp",
      realm: "wa",
      identity: "+5551999999999",
      externalId: "msg-2",
      text: "quero 2 pizzas",
    });
    expect(decided).toEqual([]);
    expect(queued).toEqual(["quero 2 pizzas"]);
  });

  test("a deployment with no approval store treats 1 as a message", async () => {
    /*
     * `chatApprovals` absent is a deployment with no approvals to answer. "1" is then whatever the
     * person meant, and the Bot gets it.
     */
    const queued: string[] = [];
    const made = createDeliveryRouter({
      store: {
        findBinding: async () => binding,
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
      externalId: "msg-3",
      text: "1",
    });
    expect(queued).toEqual(["1"]);
  });
});

describe("#125 the commands slot", () => {
  test("a command answered there starts no turn, and an ordinary text still does", async () => {
    /*
     * #125 studies the commands; this pins the slot they will use, beside the approval answers: a
     * `/comando` is acted on by the server and never becomes a turn, and anything else goes through
     * exactly as before. The commands themselves are not implemented.
     */
    const queued: string[] = [];
    const seen: string[] = [];
    const made = createDeliveryRouter({
      store: {
        findBinding: async () => binding,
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
      chatCommands: async ({ text }) => {
        seen.push(text);
        return { handled: text.startsWith("/") };
      },
    });

    await made.receive({
      source: "whatsapp",
      realm: "wa",
      identity: "+5551999999999",
      externalId: "msg-c1",
      text: "/ajuda",
    });
    expect(seen).toEqual(["/ajuda"]);
    expect(queued).toEqual([]);

    await made.receive({
      source: "whatsapp",
      realm: "wa",
      identity: "+5551999999999",
      externalId: "msg-c2",
      text: "bom dia",
    });
    // The slot was asked about both, and only the command was answered there.
    expect(seen).toEqual(["/ajuda", "bom dia"]);
    expect(queued).toEqual(["bom dia"]);
  });
});
