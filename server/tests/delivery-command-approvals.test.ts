import { describe, expect, test } from "bun:test";
import {
  type CommandApproval,
  createCommandRouter,
} from "../src/delivery/commands";
import type { DeliveryBinding } from "../src/delivery/types";

/**
 * #125 slice 2: `/aprovar` and `/recusar`, in the shape #123 gave a chat answer.
 *
 * The cases that matter are the ones an approval exists for: two requests open must never be
 * decided by guessing; a customer must never decide the owner's; a decided or expired request
 * decides nothing; and the decision must be the same call the card's route makes.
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

function approval(over: Partial<CommandApproval> = {}): CommandApproval {
  return {
    id: "approval-1",
    status: "pending",
    expiresAt: null,
    action: {
      botId: "bot-1",
      threadId: "thread-1",
      toolRef: "composio-gmail/GMAIL_SEND_EMAIL",
      scope: "composio-gmail",
      createdAt: "2026-11-15T11:00:00.000Z",
    },
    ...over,
  };
}

function fixture(
  over: {
    open?: string[];
    records?: Record<string, CommandApproval>;
    binding?: DeliveryBinding;
    now?: number;
    decideError?: Error;
  } = {},
) {
  const replies: string[] = [];
  const decided: { id: string; decision: string }[] = [];
  const open = over.open ?? ["approval-1"];
  const records = over.records ?? { "approval-1": approval() };
  const router = createCommandRouter({
    reply: async ({ text }) => {
      replies.push(text);
      return true;
    },
    locale: "pt-BR",
    now: () => over.now ?? Date.parse("2026-11-15T12:00:00.000Z"),
    approvals: {
      open: async () => open,
      get: async (_owner, id) => {
        const found = records[id];
        if (!found) throw new Error("not found");
        return found;
      },
      decide: async (_owner, id, decision) => {
        if (over.decideError) throw over.decideError;
        decided.push({ id, decision });
      },
      botName: async () => "Assistente",
      actionLine: () => "Enviar e-mail no Gmail",
      offersAlways: () => true,
    },
  });
  return { router, replies, decided, binding: over.binding ?? owner };
}

async function send(
  router: ReturnType<typeof createCommandRouter>,
  binding: DeliveryBinding,
  text: string,
) {
  return router({ binding, text, externalId: `m-${text}`, source: "whatsapp" });
}

describe("#125 slice 2 — one request", () => {
  test("/aprovar decides it, once", async () => {
    const { router, replies, decided, binding } = fixture();
    await send(router, binding, "/aprovar");
    expect(decided).toEqual([{ id: "approval-1", decision: "allow_once" }]);
    expect(replies[0]).toContain("Enviar e-mail no Gmail");
    expect(replies[0]).toContain("Aprovado uma vez");
  });

  test("/recusar denies it, once", async () => {
    const { router, replies, decided, binding } = fixture();
    await send(router, binding, "/recusar");
    expect(decided).toEqual([{ id: "approval-1", decision: "deny" }]);
    expect(replies[0]).toContain("Recusado");
  });

  test("nothing waiting says so and decides nothing", async () => {
    const { router, replies, decided, binding } = fixture({ open: [] });
    await send(router, binding, "/aprovar");
    expect(decided).toEqual([]);
    expect(replies[0]).toContain("Não há nenhum pedido esperando");
  });

  test("already decided says so and decides nothing", async () => {
    const { router, replies, decided, binding } = fixture({
      records: { "approval-1": approval({ status: "allowed" }) },
    });
    await send(router, binding, "/aprovar");
    expect(decided).toEqual([]);
    expect(replies[0]).toContain("já foi decidido");
  });

  test("past its deadline says so and decides nothing", async () => {
    const { router, replies, decided, binding } = fixture({
      records: {
        "approval-1": approval({ expiresAt: "2026-11-15T11:30:00.000Z" }),
      },
    });
    await send(router, binding, "/aprovar");
    expect(decided).toEqual([]);
    expect(replies[0]).toContain("venceu");
  });

  test("an action handed to the person is not approved by the Bot", async () => {
    const { router, replies, decided, binding } = fixture({
      records: {
        "approval-1": approval({
          action: {
            ...approval().action,
            policy: { behaviour: "hand_off" },
          },
        }),
      },
    });
    await send(router, binding, "/aprovar");
    expect(decided).toEqual([]);
    expect(replies[0]).toContain("é para você fazer");
  });
});

describe("#125 slice 2 — more than one request", () => {
  const records = {
    "approval-1": approval(),
    "approval-2": approval({
      id: "approval-2",
      action: {
        ...approval().action,
        toolRef: "composio-slack/SLACK_SEND_MESSAGE",
        scope: "composio-slack",
      },
    }),
  };

  test("a bare command lists them numbered and decides nothing", async () => {
    const { router, replies, decided, binding } = fixture({
      open: ["approval-1", "approval-2"],
      records,
    });
    await send(router, binding, "/aprovar");
    expect(decided).toEqual([]);
    expect(replies[0]).toContain("Há 2 pedidos esperando");
    expect(replies[0]).toContain("1. ");
    expect(replies[0]).toContain("2. ");
    expect(replies[0]).toContain("/aprovar 2");
  });

  test("/aprovar 2 decides the second one", async () => {
    const { router, decided, binding } = fixture({
      open: ["approval-1", "approval-2"],
      records,
    });
    await send(router, binding, "/aprovar 2");
    expect(decided).toEqual([{ id: "approval-2", decision: "allow_once" }]);
  });

  test("a number off the list asks again and decides nothing", async () => {
    const { router, replies, decided, binding } = fixture({
      open: ["approval-1", "approval-2"],
      records,
    });
    await send(router, binding, "/aprovar 7");
    expect(decided).toEqual([]);
    expect(replies[0]).toContain("não está na lista");
  });
});

describe("#125 slice 2 — who may decide", () => {
  test("a customer's chat never decides the owner's approval", async () => {
    const customer = { ...owner, audience: "external" as const };
    const { router, replies, decided, binding } = fixture({
      binding: customer,
    });
    const result = await send(router, binding, "/aprovar");
    expect(result.handled).toBe(false);
    expect(decided).toEqual([]);
    expect(replies).toEqual([]);
  });

  test("the person who asked is refused when they are not an admin", async () => {
    const replies: string[] = [];
    const router = createCommandRouter({
      reply: async ({ text }) => {
        replies.push(text);
        return true;
      },
      locale: "pt-BR",
      approvals: {
        open: async () => ["approval-1"],
        get: async () => approval(),
        // The service's own rule, as it reaches this command.
        decide: async () => {
          throw new Error(
            "You asked for this action, so somebody else has to approve it.",
          );
        },
        botName: async () => "Assistente",
        actionLine: () => "Enviar e-mail no Gmail",
        offersAlways: () => true,
        decider: async () => ({ id: "owner-1", role: "user" }),
      },
    });
    await send(router, owner, "/aprovar");
    expect(replies[0]).toContain("outra pessoa precisa aprovar");
  });

  test("the approval's own store refusal is named, not guessed", async () => {
    const { router, replies, binding } = fixture({
      decideError: new Error("This request was already decided."),
    });
    await send(router, binding, "/aprovar");
    expect(replies[0]).toContain("já foi decidido");
  });

  test("a deployment with no approval store says nothing is waiting", async () => {
    const replies: string[] = [];
    const router = createCommandRouter({
      reply: async ({ text }) => {
        replies.push(text);
        return true;
      },
      locale: "pt-BR",
    });
    await send(router, owner, "/aprovar");
    expect(replies[0]).toContain("Não há nenhum pedido esperando");
  });
});

describe("#125 slice 2 — how a phone types the answer", () => {
  const records = {
    "approval-1": approval(),
    "approval-2": approval({
      id: "approval-2",
      action: {
        ...approval().action,
        toolRef: "composio-slack/SLACK_SEND_MESSAGE",
        scope: "composio-slack",
      },
    }),
  };

  for (const written of ["2", "/2", "2."]) {
    test(`"${written}" names the second request`, async () => {
      const { router, decided, binding } = fixture({
        open: ["approval-1", "approval-2"],
        records,
      });
      await send(router, binding, `/aprovar ${written}`);
      expect(decided).toEqual([{ id: "approval-2", decision: "allow_once" }]);
    });
  }

  test("a word is not a number", async () => {
    const { router, replies, decided, binding } = fixture({
      open: ["approval-1", "approval-2"],
      records,
    });
    await send(router, binding, "/aprovar dois");
    expect(decided).toEqual([]);
    expect(replies[0]).toContain("Há 2 pedidos esperando");
  });
});
