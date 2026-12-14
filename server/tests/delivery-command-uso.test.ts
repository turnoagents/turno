import { describe, expect, test } from "bun:test";
import { createCommandRouter } from "../src/delivery/commands";
import type { DeliveryBinding } from "../src/delivery/types";

/**
 * #125 slice 5: `/uso` answers from the same call the Usage screen's rings read.
 *
 * The rule that matters is honesty: a window the provider did not report is "no data", never 0%
 * left, and an account with no window at all says so instead of drawing an empty bar.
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
  accounts: Parameters<
    NonNullable<Parameters<typeof createCommandRouter>[0]["planQuota"]>
  >[0] extends never
    ? never
    : Array<{
        label: string;
        plan: string | null;
        windows: Array<{
          key: "session" | "week" | "week_model" | "month" | "other";
          usedPercent: number | null;
          resetAt: string | null;
          scope: "account" | "model";
        }>;
        unavailableReason: string | null;
      }>,
) {
  const replies: string[] = [];
  const router = createCommandRouter({
    reply: async ({ text }) => {
      replies.push(text);
      return true;
    },
    planQuota: async () => accounts,
    untilReset: (iso, now) => {
      const minutes = Math.round((Date.parse(iso) - now) / 60_000);
      return minutes > 0 ? `${minutes} min` : null;
    },
    now: () => Date.parse("2026-11-15T12:00:00.000Z"),
    locale: "pt-BR",
  });
  return { router, replies };
}

async function ask(
  router: ReturnType<typeof createCommandRouter>,
  text: string,
) {
  await router({ binding: owner, text, externalId: "m", source: "whatsapp" });
}

const chatgpt = {
  label: "ChatGPT",
  plan: "Plus",
  unavailableReason: null,
  windows: [
    {
      key: "session" as const,
      usedPercent: 40,
      resetAt: "2026-11-15T12:34:00.000Z",
      scope: "account" as const,
    },
    {
      key: "week" as const,
      usedPercent: 85,
      resetAt: null,
      scope: "account" as const,
    },
  ],
};

describe("#125 slice 5 — /uso", () => {
  test("the session and the week, in the person's words", async () => {
    const { router, replies } = fixture([chatgpt]);
    await ask(router, "/uso");
    const answer = replies[0] ?? "";
    expect(answer).toContain("Sessão de 5 h");
    expect(answer).toContain("Semana");
    expect(answer).toContain("60% livre");
    expect(answer).toContain("15% livre");
  });

  test("a reset is shown only when the provider gave one", async () => {
    const { router, replies } = fixture([chatgpt]);
    await ask(router, "/uso");
    const answer = replies[0] ?? "";
    expect(answer).toContain("volta em 34 min");
    // The week's reset was not reported: no invented time.
    const week =
      answer.split("\n").find((line) => line.includes("Semana")) ?? "";
    expect(week).not.toContain("volta em");
  });

  test("a window the provider did not report is left out, not drawn at zero", async () => {
    const { router, replies } = fixture([
      {
        label: "Claude",
        plan: null,
        unavailableReason: null,
        windows: [
          {
            key: "session",
            usedPercent: null,
            resetAt: null,
            scope: "account",
          },
          {
            key: "week",
            usedPercent: 50,
            resetAt: null,
            scope: "account",
          },
        ],
      },
    ]);
    await ask(router, "/uso");
    const answer = replies[0] ?? "";
    expect(answer).toContain("Semana");
    expect(answer).not.toContain("Sessão de 5 h");
    expect(answer).not.toContain("100% livre");
  });

  test("an account with no window at all says there is no data", async () => {
    const { router, replies } = fixture([
      {
        label: "Claude",
        plan: null,
        unavailableReason: "not_read_yet",
        windows: [],
      },
    ]);
    await ask(router, "/uso");
    expect(replies[0]).toContain("O provedor não informou os limites agora");
  });

  test("no accounts says so instead of listing nothing", async () => {
    const { router, replies } = fixture([]);
    await ask(router, "/uso");
    expect(replies[0]).toContain("O provedor não informou os limites agora");
  });

  test("no quota reader at all says usage is unavailable", async () => {
    const replies: string[] = [];
    const router = createCommandRouter({
      reply: async ({ text }) => {
        replies.push(text);
        return true;
      },
      locale: "pt-BR",
    });
    await ask(router, "/uso");
    expect(replies[0]).toContain("Não tenho os dados de uso agora");
  });

  test("the answer is Portuguese end to end", async () => {
    const { router, replies } = fixture([chatgpt]);
    await ask(router, "/uso");
    expect(replies[0]).not.toMatch(/\b(left|Week|session|Usage)\b/);
  });
});
