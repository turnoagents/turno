import { describe, expect, test } from "bun:test";
import {
  COMMAND_TEXT,
  commandTable,
  createCommandRouter,
  parseCommand,
  say,
} from "../src/delivery/commands";
import type { DeliveryBinding } from "../src/delivery/types";

/**
 * #125 slice 1: the command router and `/ajuda`.
 *
 * A command answered by the server never becomes a turn; a message that is not a command always
 * does; a customer's chat never gets command answers. The table is the one list, so `/ajuda` and
 * what actually runs cannot disagree.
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

function fixture(
  over: { binding?: DeliveryBinding; locale?: "pt-BR" | "en" } = {},
) {
  const replies: { text: string; dedupeKey: string }[] = [];
  const router = createCommandRouter({
    reply: async ({ text, dedupeKey }) => {
      replies.push({ text, dedupeKey });
      return true;
    },
    locale: over.locale ?? "pt-BR",
  });
  return { router, replies, binding: over.binding ?? owner };
}

describe("#125 slice 1 — the router", () => {
  test("a command answers and never becomes a turn", async () => {
    const { router, replies, binding } = fixture();
    const result = await router({
      binding,
      text: "/ajuda",
      externalId: "msg-1",
      source: "whatsapp",
    });
    expect(result.handled).toBe(true);
    expect(replies).toHaveLength(1);
    expect(replies[0]?.text).toContain("Comandos que eu entendo:");
    expect(replies[0]?.dedupeKey).toBe("command:ajuda:msg-1");
  });

  test("an ordinary message is not a command", async () => {
    const { router, replies, binding } = fixture();
    for (const text of ["Oi", "1", "/", "quero /ajuda", "/  "]) {
      const result = await router({
        binding,
        text,
        externalId: `msg-${text}`,
        source: "whatsapp",
      });
      expect(result.handled).toBe(false);
    }
    expect(replies).toHaveLength(0);
  });

  test("a customer's chat gets no command answer", async () => {
    const { router, replies } = fixture({
      binding: { ...owner, audience: "external" },
    });
    const result = await router({
      binding: { ...owner, audience: "external" },
      text: "/ajuda",
      externalId: "msg-2",
      source: "whatsapp",
    });
    expect(result.handled).toBe(false);
    expect(replies).toHaveLength(0);
  });

  test("an unknown command is refused and still starts no turn", async () => {
    const { router, replies, binding } = fixture();
    const result = await router({
      binding,
      text: "/relatorio",
      externalId: "msg-3",
      source: "whatsapp",
    });
    expect(result.handled).toBe(true);
    expect(replies[0]?.text).toContain("/relatorio");
    expect(replies[0]?.text).toContain("/ajuda");
  });

  test("Telegram's @botname suffix does not change the command", async () => {
    const { router, replies, binding } = fixture();
    await router({
      binding,
      text: "/ajuda@TurnoBot extra",
      externalId: "msg-4",
      source: "telegram",
    });
    expect(replies).toHaveLength(1);
    expect(replies[0]?.text).toContain("Comandos");
  });

  test("a provider retry of one message answers once", async () => {
    const { router, replies, binding } = fixture();
    await router({
      binding,
      text: "/ajuda",
      externalId: "same",
      source: "whatsapp",
    });
    await router({
      binding,
      text: "/ajuda",
      externalId: "same",
      source: "whatsapp",
    });
    expect(replies[0]?.dedupeKey).toBe(replies[1]?.dedupeKey);
  });
});

describe("#125 slice 1 — the table is the list", () => {
  test("/ajuda lists every command in the table, with its own summary", async () => {
    const { router, replies, binding } = fixture();
    await router({
      binding,
      text: "/ajuda",
      externalId: "m",
      source: "whatsapp",
    });
    const help = replies[0]?.text ?? "";
    for (const command of commandTable({ reply: async () => true })) {
      expect(help).toContain(`/${command.name}`);
      expect(help).toContain(say(command.summary, "pt-BR"));
    }
  });

  test("no sentence is written in English in a Portuguese answer", async () => {
    const { router, replies, binding } = fixture();
    await router({
      binding,
      text: "/ajuda",
      externalId: "m",
      source: "whatsapp",
    });
    const help = replies[0]?.text ?? "";
    expect(help).not.toContain("Commands I understand");
    expect(help).not.toContain("Send the command");
  });

  test("every text key has both languages", () => {
    for (const [key, value] of Object.entries(COMMAND_TEXT)) {
      expect(value["pt-BR"], key).toBeTruthy();
      expect(value.en, key).toBeTruthy();
    }
  });

  test("an English deployment gets English answers", async () => {
    const { router, replies, binding } = fixture({ locale: "en" });
    await router({
      binding,
      text: "/ajuda",
      externalId: "m",
      source: "whatsapp",
    });
    expect(replies[0]?.text).toContain("Commands I understand:");
  });
});

describe("#125 slice 1 — parsing", () => {
  test("the name, the arguments and the rest", () => {
    expect(parseCommand("/aprovar 2")).toEqual({
      name: "aprovar",
      args: ["2"],
      text: "/aprovar 2",
    });
    expect(parseCommand("  /AJUDA  ")).toEqual({
      name: "ajuda",
      args: [],
      text: "/AJUDA",
    });
    expect(parseCommand("texto")).toBeNull();
    expect(parseCommand("/")).toBeNull();
    expect(parseCommand("/123")).toBeNull();
  });
});

describe("#125 — one delivery of one message", () => {
  test("a provider retry claims once and answers once", async () => {
    const seen = new Set<string>();
    const replies: string[] = [];
    const settled: string[] = [];
    const router = createCommandRouter({
      reply: async ({ text }) => {
        replies.push(text);
        return true;
      },
      claim: async ({ externalId }) => {
        if (seen.has(externalId)) return null;
        seen.add(externalId);
        return `inbox-${externalId}`;
      },
      settle: async (id, state) => {
        settled.push(`${id}:${state}`);
        return true;
      },
      locale: "pt-BR",
    });
    await router({
      binding: owner,
      text: "/ajuda",
      externalId: "same",
      source: "whatsapp",
    });
    await router({
      binding: owner,
      text: "/ajuda",
      externalId: "same",
      source: "whatsapp",
    });
    expect(replies).toHaveLength(1);
    expect(settled).toEqual(["inbox-same:sent"]);
  });

  test("a different message is a different claim", async () => {
    const seen = new Set<string>();
    const replies: string[] = [];
    const router = createCommandRouter({
      reply: async ({ text }) => {
        replies.push(text);
        return true;
      },
      claim: async ({ externalId }) => {
        if (seen.has(externalId)) return null;
        seen.add(externalId);
        return `inbox-${externalId}`;
      },
      locale: "pt-BR",
    });
    await router({
      binding: owner,
      text: "/ajuda",
      externalId: "one",
      source: "whatsapp",
    });
    await router({
      binding: owner,
      text: "/ajuda",
      externalId: "two",
      source: "whatsapp",
    });
    expect(replies).toHaveLength(2);
  });

  test("a reply that cannot be filed leaves the claim failed", async () => {
    const settled: string[] = [];
    const router = createCommandRouter({
      reply: async () => {
        throw new Error("outbox down");
      },
      claim: async () => "inbox-1",
      settle: async (id, state) => {
        settled.push(`${id}:${state}`);
        return true;
      },
      locale: "pt-BR",
    });
    await expect(
      router({
        binding: owner,
        text: "/ajuda",
        externalId: "m",
        source: "whatsapp",
      }),
    ).rejects.toThrow();
    expect(settled).toEqual(["inbox-1:failed"]);
  });
});
