import { describe, expect, test } from "bun:test";
import {
  approvalReply,
  type ChatApprovalDeps,
  decideByReply,
} from "../src/delivery/approval-reply";
import type { DeliveryBinding } from "../src/delivery/types";

/**
 * #123: an approval decided by a message in the chat it was sent to.
 *
 * The approval used to reach the person's WhatsApp in English and with no way back: only the Slack
 * card could decide. Now "1", "2" and — where the card offers it — "3" answer it, and the rules are
 * the ones the card already has: only the owner of the binding decides, a request already decided or
 * past its deadline decides nothing, and a customer's binding never gets one of these at all.
 */

const NOW = Date.parse("2026-11-15T12:00:00.000Z");

function binding(over: Partial<DeliveryBinding> = {}): DeliveryBinding {
  return {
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
    agentIdPinned: null,
    createdAt: new Date(NOW),
    updatedAt: new Date(NOW),
    ...over,
  } as DeliveryBinding;
}

/** An approval, as the store holds it, with everything the reply path reads. */
function record(over: Record<string, unknown> = {}) {
  return {
    id: "approval-1",
    status: "pending",
    expiresAt: new Date(NOW + 60_000).toISOString(),
    action: {
      botId: "bot-1",
      threadId: "thread-1",
      // The shape a brokered app's tool really has: the app leads the tool's name.
      toolRef: "composio-gmail/GMAIL_SEND_EMAIL",
      scope: "composio-gmail",
      args: { to: "ana@example.com", subject: "Resumo" },
      createdAt: new Date(NOW).toISOString(),
    },
    ...over,
  };
}

/** A store that answers with the record, and remembers what was decided. */
function store(
  over: { found?: ReturnType<typeof record> | null; throws?: boolean } = {},
) {
  const decided: { approvalId: string; decision: string }[] = [];
  const offered: { text: string; dedupeKey: string }[] = [];
  return {
    decided,
    offered,
    deps: {
      store: {
        openApprovals: async () => ["approval-1"],
        get: async () => {
          if (over.throws) throw new Error("gone");
          return over.found === undefined ? record() : over.found;
        },
      },
      approvals: {
        store: {
          get: async () => {
            if (over.throws) throw new Error("gone");
            return over.found === undefined ? record() : over.found;
          },
        },
        decide: async (
          _ownerUserId: string,
          approvalId: string,
          decision: string,
        ) => {
          decided.push({ approvalId, decision });
        },
      },
      botName: async () => "Assistente",
      offerReply: async (input: { text: string; dedupeKey: string }) => {
        offered.push(input);
      },
      now: () => NOW,
      locale: "pt-BR" as const,
    } as unknown as ChatApprovalDeps,
  };
}

describe("#123 an approval answered by a message", () => {
  test("the owner answers 1 and it is allowed once", async () => {
    const { deps, decided, offered } = store();
    await decideByReply(deps, {
      binding: binding(),
      text: "1",
      externalId: "msg-1",
    });
    expect(decided).toEqual([
      { approvalId: "approval-1", decision: "allow_once" },
    ]);
    // A short confirmation, in the person's language, and only one of it.
    expect(offered).toHaveLength(1);
    expect(offered[0]?.text).toContain("Permitido uma vez");
    expect(offered[0]?.dedupeKey).toContain("approval-reply:approval-1");
  });

  test("2 denies it", async () => {
    const { deps, decided, offered } = store();
    await decideByReply(deps, {
      binding: binding(),
      text: " 2 ",
      externalId: "msg-2",
    });
    expect(decided).toEqual([{ approvalId: "approval-1", decision: "deny" }]);
    expect(offered[0]?.text).toContain("Negado");
  });

  test("3 is always, only when the card offers it", async () => {
    const { deps, decided } = store();
    await decideByReply(deps, {
      binding: binding(),
      text: "3",
      externalId: "msg-3",
    });
    expect(decided).toEqual([
      { approvalId: "approval-1", decision: "allow_always" },
    ]);

    // A request that offers no standing rule treats "3" as no answer at all.
    const once = store({
      // A request whose kind asks every time: no standing answer is offered, so "3" is no answer.
      found: record({ action: { ...record().action, alwaysAsks: true } }),
    });
    const answer = await decideByReply(once.deps, {
      binding: binding(),
      text: "3",
      externalId: "msg-3b",
    });
    expect(once.decided).toEqual([]);
    expect(answer.handled).toBe(false);
  });

  test("another number does not decide", async () => {
    /*
     * The rule is the binding's owner's, and the router only reaches this with a binding it found
     * for the sender. A binding whose audience is a customer is refused here as well, because the
     * customer's chat must never carry the owner's approval.
     */
    const { deps, decided, offered } = store();
    const answer = await decideByReply(deps, {
      binding: binding({ audience: "external" }),
      text: "1",
      externalId: "msg-4",
    });
    expect(decided).toEqual([]);
    expect(offered).toEqual([]);
    expect(answer.handled).toBe(false);
  });

  test("a request already decided decides nothing, and says so", async () => {
    const { deps, decided, offered } = store({
      found: record({ status: "allowed" }),
    });
    await decideByReply(deps, {
      binding: binding(),
      text: "1",
      externalId: "msg-5",
    });
    expect(decided).toEqual([]);
    expect(offered[0]?.text).toContain("já foi decidido");
  });

  test("a request past its deadline decides nothing, and says so", async () => {
    const { deps, decided, offered } = store({
      found: record({ expiresAt: new Date(NOW - 1000).toISOString() }),
    });
    await decideByReply(deps, {
      binding: binding(),
      text: "1",
      externalId: "msg-6",
    });
    expect(decided).toEqual([]);
    expect(offered[0]?.text).toContain("venceu");
  });

  test("with two requests open, an ordinary message still goes to the Bot; only an answer hears 'more than one'", async () => {
    const { deps, decided, offered } = store();
    (deps.store as { openApprovals: () => Promise<string[]> }).openApprovals =
      async () => ["approval-1", "approval-2"];
    const chat = await decideByReply(deps, {
      binding: binding(),
      text: "bom dia",
      externalId: "msg-20",
    });
    expect(chat.handled).toBe(false);
    expect(offered).toEqual([]);
    const answer = await decideByReply(deps, {
      binding: binding(),
      text: "1",
      externalId: "msg-21",
    });
    expect(answer.handled).toBe(true);
    expect(decided).toEqual([]);
    expect(offered[0]?.text).toContain("mais de um pedido");
  });

  test("a number that is not an answer goes on to the Bot", async () => {
    const { deps, decided, offered } = store();
    const answer = await decideByReply(deps, {
      binding: binding(),
      text: "quero 2 pizzas",
      externalId: "msg-7",
    });
    expect(answer.handled).toBe(false);
    expect(decided).toEqual([]);
    expect(offered).toEqual([]);
  });

  test("the notice is in Portuguese, with the card's own lines", () => {
    const text = approvalReply({
      botName: "Assistente",
      action: record().action,
      locale: "pt-BR",
      options: { always: true },
    });
    // What will be done, who is asking, and when — the card's lines, not a bare sentence.
    expect(text).toContain("Assistente");
    // Mid-sentence the verb is lower case; the app's own name keeps its capital.
    expect(text).toContain("enviar e-mail no Gmail");
    expect(text).toContain("Quando");
    // The three answers, numbered, as the reply reads them.
    expect(text).toContain('"1"');
    expect(text).toContain('"2"');
    expect(text).toContain('"3"');
    expect(text).toContain("Permitir uma vez");
    expect(text).toContain("Negar");
    expect(text).toContain("Sempre permitir para Assistente");
  });

  test("the notice in English keeps English", () => {
    const text = approvalReply({
      botName: "Assistant",
      action: record().action,
      locale: "en",
      options: { always: false },
    });
    expect(text).toContain("Allow once");
    expect(text).toContain("Deny");
    expect(text).not.toContain("Sempre permitir");
    // No standing rule offered: no third answer to give.
    expect(text).not.toContain('"3"');
  });
});

describe("#123 — how a phone types the answer", () => {
  for (const written of ["1", "/1", "1."]) {
    test(`"${written}" is the first answer`, async () => {
      const { deps, decided } = store();
      await decideByReply(deps, {
        binding: binding(),
        text: written,
        externalId: `msg-${written}`,
      });
      expect(decided).toEqual([
        { approvalId: "approval-1", decision: "allow_once" },
      ]);
    });
  }

  test("a sentence that merely starts with a number is still a message", async () => {
    const { deps, decided } = store();
    const answer = await decideByReply(deps, {
      binding: binding(),
      text: "1. manda também pro João",
      externalId: "msg-extra",
    });
    expect(answer.handled).toBe(false);
    expect(decided).toEqual([]);
  });
});
