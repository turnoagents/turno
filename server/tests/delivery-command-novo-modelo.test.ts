import { describe, expect, test } from "bun:test";
import { createCommandRouter } from "../src/delivery/commands";
import type { DeliveryBinding } from "../src/delivery/types";

/**
 * #125 slices 4 and 3: `/novo` and `/modelo`.
 *
 * `/novo` must move where the conversation happens while leaving the old one readable; `/modelo`
 * must list what the catalogue offers and save through the same store the app's picker uses. An
 * invalid pick changes nothing and says why.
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
  over: {
    conversations?: boolean;
    models?: boolean;
    current?: string | null;
    offered?: Array<{ id: string; label: string }>;
    choosable?: boolean;
  } = {},
) {
  const replies: string[] = [];
  const made: unknown[] = [];
  const moved: unknown[] = [];
  const saved: Array<string | null> = [];
  const offered = over.offered ?? [
    { id: "gpt-5.1", label: "GPT-5.1" },
    { id: "claude-sonnet-4.5", label: "Claude Sonnet 4.5" },
  ];
  const router = createCommandRouter({
    reply: async ({ text }) => {
      replies.push(text);
      return true;
    },
    locale: "pt-BR",
    ...(over.conversations === false
      ? {}
      : {
          conversations: {
            create: async (scope: unknown) => {
              made.push(scope);
              return { channelId: "channel-2", threadId: "thread-2" };
            },
            move: async (binding: DeliveryBinding, to: unknown) => {
              moved.push({ binding, to });
              return true;
            },
          },
        }),
    ...(over.models === false
      ? {}
      : {
          models: {
            read: async () => ({
              model: over.current ?? null,
              defaultModel: "gpt-5.1",
              offered,
              choosable: over.choosable ?? true,
            }),
            save: async (_scope: unknown, model: string | null) => {
              saved.push(model);
              return { model: model === "gpt-5.1" ? null : model };
            },
          },
        }),
  });
  return { router, replies, made, moved, saved };
}

async function send(
  router: ReturnType<typeof createCommandRouter>,
  text: string,
) {
  return router({
    binding: owner,
    text,
    externalId: `m-${text}`,
    source: "whatsapp",
  });
}

describe("#125 slice 4 — /novo", () => {
  test("a new conversation is made with the same Bot, and the chat moves to it", async () => {
    const { router, replies, made, moved } = fixture();
    await send(router, "/novo");
    expect(made).toEqual([{ ownerUserId: "owner-1", agentId: "bot-1" }]);
    expect(moved).toHaveLength(1);
    expect(moved[0]).toMatchObject({
      to: { channelId: "channel-2", threadId: "thread-2" },
    });
    expect(replies[0]).toContain("Conversa nova aberta");
  });

  test("the answer says the old conversation is still there", async () => {
    const { router, replies } = fixture();
    await send(router, "/novo");
    expect(replies[0]).toContain("A anterior continua");
  });

  test("no conversation store says so and moves nothing", async () => {
    const { router, replies, moved } = fixture({ conversations: false });
    await send(router, "/novo");
    expect(moved).toEqual([]);
    expect(replies[0]).toContain("Não consegui abrir uma conversa nova");
  });
});

describe("#125 slice 3 — /modelo", () => {
  test("the list names the current model and numbers the others", async () => {
    const { router, replies } = fixture();
    await send(router, "/modelo");
    const answer = replies[0] ?? "";
    expect(answer).toContain("GPT-5.1");
    expect(answer).toContain("1. ");
    expect(answer).toContain("2. ");
    expect(answer).toContain("(em uso)");
  });

  test("/modelo 2 saves the second one", async () => {
    const { router, replies, saved } = fixture();
    await send(router, "/modelo 2");
    expect(saved).toEqual(["claude-sonnet-4.5"]);
    expect(replies[0]).toContain("Claude Sonnet 4.5");
    expect(replies[0]).toContain("Esta conversa agora usa");
  });

  test("a number off the list changes nothing and says why", async () => {
    const { router, replies, saved } = fixture();
    await send(router, "/modelo 9");
    expect(saved).toEqual([]);
    expect(replies[0]).toContain("não está na lista");
  });

  test("nothing choosable says to ask the admin", async () => {
    const { router, replies } = fixture({ choosable: false });
    await send(router, "/modelo");
    expect(replies[0]).toContain("Não há outros modelos");
  });

  test("no catalogue says so", async () => {
    const { router, replies } = fixture({ models: false });
    await send(router, "/modelo");
    expect(replies[0]).toContain("Não consegui ler os modelos");
  });

  test("the answer is Portuguese end to end", async () => {
    const { router, replies } = fixture();
    await send(router, "/modelo");
    expect(replies[0]).not.toMatch(/\b(available|models|switch)\b/i);
  });
});
