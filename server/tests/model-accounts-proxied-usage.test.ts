import { describe, expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type ProxiedUsageDeps,
  recordProxiedUsage,
} from "../src/model-accounts/proxied-usage";

const line = (fields: Record<string, unknown>) => `${JSON.stringify(fields)}\n`;

function setup() {
  const home = mkdtempSync(join(tmpdir(), "openbot-proxied-usage-"));
  const ledger = join(home, "openbot-proxy-usage.jsonl");
  writeFileSync(
    ledger,
    line({
      provider: "openai-api",
      botId: "bot-1",
      accountId: "acc-key",
      accountLabel: "Chave",
      model: "gpt",
      status: 200,
      answered: true,
      promptTokens: 10,
      completionTokens: 2,
    }) +
      line({
        provider: "openai-api",
        botId: "bot-1",
        accountId: "acc-gone",
        accountLabel: "Antiga",
        model: "gpt",
        status: 200,
        answered: true,
        promptTokens: 3,
        completionTokens: 1,
      }) +
      line({
        provider: "openai-api",
        botId: "bot-1",
        accountId: "acc-key",
        accountLabel: "Chave",
        model: "gpt",
        status: 402,
        answered: false,
      }) +
      line({
        provider: "openai-api",
        botId: "bot-2",
        accountId: "acc-sub",
        accountLabel: "ChatGPT",
        model: "gpt",
        status: 200,
        answered: true,
        promptTokens: 7,
        completionTokens: 4,
      }),
  );
  const recorded: Array<{
    userId: string | null;
    agentId: string;
    fxE4: number | null;
    fxDay: string | null;
    entries: Array<Record<string, unknown>>;
  }> = [];
  const priced: string[] = [];
  let failNext = false;
  const deps: ProxiedUsageDeps<{ unit: number }> = {
    homeFor: async () => home,
    accountsOf: async () => [
      { id: "row-key", poolEntryId: "acc-key", kind: "api_key" },
      { id: "row-sub", poolEntryId: "acc-sub", kind: "subscription" },
    ],
    fx: async () => ({ brlPerUsdE4: 50000, day: "2026-11-12" }),
    priceOf: async (provider, model) => {
      priced.push(`${provider}/${model}`);
      return { id: "price-1", unit: 1 };
    },
    costOf: (_price, tokens) => (tokens.inputTokens ?? 0) * 100,
    record: async (input) => {
      if (failNext) {
        failNext = false;
        throw new Error("database unavailable");
      }
      recorded.push({
        ...input,
        entries: input.entries.map((entry) => ({ ...entry })),
      });
    },
  };
  return {
    home,
    recorded,
    priced,
    deps,
    failNextWrite: () => {
      failNext = true;
    },
    cleanup: () => rmSync(home, { recursive: true, force: true }),
  };
}

describe("proxied usage is costed from the ledger, per Bot, with the account that answered", () => {
  test("each Bot is written once, every answered call is an entry, and a repeat writes nothing", async () => {
    const f = setup();
    try {
      const count = await recordProxiedUsage(
        { ownerScope: { kind: "person", userId: "alice" } },
        f.deps,
      );
      expect(count).toBe(4 - 1);
      expect(f.recorded.map((write) => write.agentId)).toEqual([
        "bot-1",
        "bot-2",
      ]);
      const bot1 = f.recorded[0];
      expect(bot1?.userId).toBe("alice");
      expect(bot1?.fxE4).toBe(50000);
      expect(bot1?.fxDay).toBe("2026-11-12");
      expect(
        bot1?.entries.map((entry) => [
          entry.accountId,
          entry.source,
          entry.accountLabel,
        ]),
      ).toEqual([
        // The ledger names the pool entry; `model_calls.account_id` stores the account row's uuid.
        ["row-key", "person_key", "Chave"],
        // An account the scope no longer holds has no uuid to point at; the label keeps it visible.
        [null, "unknown", "Antiga"],
      ]);
      expect(bot1?.entries[0]).toMatchObject({
        inputTokens: 10,
        outputTokens: 2,
        costMicroUsd: 1000,
        priced: true,
        priceId: "price-1",
      });
      const bot2 = f.recorded[1];
      expect(bot2?.entries[0]).toMatchObject({
        accountId: "row-sub",
        source: "hermes_plan",
        costMicroUsd: null,
        priced: false,
      });
      expect(f.priced).toEqual(["openai-api/gpt", "openai-api/gpt"]);
      const again = await recordProxiedUsage(
        { ownerScope: { kind: "person", userId: "alice" } },
        f.deps,
      );
      expect(again).toBe(0);
      expect(f.recorded).toHaveLength(2);
    } finally {
      f.cleanup();
    }
  });

  test("a failed write keeps the cursor where it was, so the next run records the same calls once", async () => {
    const f = setup();
    try {
      f.failNextWrite();
      await expect(
        recordProxiedUsage(
          { ownerScope: { kind: "person", userId: "alice" } },
          f.deps,
        ),
      ).rejects.toThrow("database unavailable");
      expect(f.recorded).toHaveLength(0);
      const retried = await recordProxiedUsage(
        { ownerScope: { kind: "person", userId: "alice" } },
        f.deps,
      );
      expect(retried).toBe(3);
      expect(f.recorded.map((write) => write.entries.length)).toEqual([2, 1]);
    } finally {
      f.cleanup();
    }
  });

  test("a company's proxy writes no user: the cost belongs to the company", async () => {
    const f = setup();
    try {
      await recordProxiedUsage({ ownerScope: { kind: "company" } }, f.deps);
      expect(f.recorded.every((write) => write.userId === null)).toBe(true);
    } finally {
      f.cleanup();
    }
  });

  test("new ledger lines are picked up on the next call, and a partial line waits", async () => {
    const f = setup();
    try {
      await recordProxiedUsage(
        { ownerScope: { kind: "person", userId: "alice" } },
        f.deps,
      );
      appendFileSync(
        join(f.home, "openbot-proxy-usage.jsonl"),
        `${line({
          provider: "openai-api",
          botId: "bot-2",
          accountId: "acc-sub",
          accountLabel: "ChatGPT",
          model: "gpt",
          status: 200,
          answered: true,
          promptTokens: 1,
          completionTokens: 1,
        })}{"provider":`,
      );
      const next = await recordProxiedUsage(
        { ownerScope: { kind: "person", userId: "alice" } },
        f.deps,
      );
      expect(next).toBe(1);
      expect(f.recorded[2]?.agentId).toBe("bot-2");
    } finally {
      f.cleanup();
    }
  });

  test("embeddings lines stay out of the Bot's cost: the knowledge base charges them itself", async () => {
    const f = setup();
    try {
      writeFileSync(
        join(f.home, "openbot-proxy-usage.jsonl"),
        line({
          kind: "embeddings",
          provider: "openai-api",
          botId: null,
          accountId: "acc-key",
          accountLabel: "Chave",
          model: "text-embedding-3-small",
          status: 200,
          stream: false,
          answered: true,
          promptTokens: 120,
          completionTokens: 0,
        }) +
          line({
            kind: "chat",
            provider: "openai-api",
            botId: "bot-1",
            accountId: "acc-key",
            accountLabel: "Chave",
            model: "gpt",
            status: 200,
            answered: true,
            promptTokens: 5,
            completionTokens: 1,
          }),
      );
      const count = await recordProxiedUsage(
        { ownerScope: { kind: "person", userId: "alice" } },
        f.deps,
      );
      expect(count).toBe(1);
      expect(f.recorded).toHaveLength(1);
      expect(f.recorded[0]?.entries).toHaveLength(1);
      expect(f.recorded[0]?.entries[0]).toMatchObject({
        inputTokens: 5,
        outputTokens: 1,
      });
      // The cursor moved past both lines, so the next pass charges nothing again.
      expect(
        await recordProxiedUsage(
          { ownerScope: { kind: "person", userId: "alice" } },
          f.deps,
        ),
      ).toBe(0);
    } finally {
      f.cleanup();
    }
  });
});
