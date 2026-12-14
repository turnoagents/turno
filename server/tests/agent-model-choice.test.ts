import { describe, expect, test } from "bun:test";
import { createModelChoices } from "../src/channels/model-choice";

/*
 * The order a run uses: the person's pick for the conversation, then the agent's own model, then the
 * default. The catalogue here is a stand-in with the same `choose` contract as the real one: a saved
 * model that is not offered falls back to the default, and an effort is kept only where it is taken.
 */

const offered: { id: string; efforts: string[]; provider?: string }[] = [
  { id: "gpt-default", efforts: ["low", "high"] },
  { id: "gpt-conversation", efforts: ["low", "high"] },
  { id: "gpt-agent", efforts: ["low", "high"] },
  { id: "gpt-reserve", efforts: ["low", "high"] },
  // An account-backed model of another vendor, as a connected CommandCode lists DeepSeek (#230).
  {
    id: "deepseek/deepseek-v4.1-flash",
    efforts: ["low", "high", "max"],
    provider: "commandcode",
  },
  // A Claude plan, which runs the whole agent (#365, #370).
  {
    id: "claude-opus-5-5",
    efforts: ["low", "high", "max"],
    provider: "claude-code",
  },
];

const catalogue = {
  async choose(
    saved:
      | {
          model?: string | null;
          effort?: string | null;
          provider?: string | null;
        }
      | null
      | undefined,
    atLeast?: string,
  ) {
    // As the real catalogue: a provider, when given, must be the model's own (catalogue-for-actor).
    const hit = saved?.model
      ? offered.find(
          (model) =>
            model.id === saved.model &&
            (!saved.provider ||
              (model.provider ?? "openai") === saved.provider),
        )
      : undefined;
    const model = hit ?? offered[0]!;
    const effort =
      saved?.effort && model.efforts.includes(saved.effort)
        ? saved.effort
        : atLeast && model.efforts.includes(atLeast)
          ? atLeast
          : undefined;
    return {
      model: model.id,
      label: model.id,
      listed: true,
      ...(effort ? { effort } : {}),
    };
  },
  async read() {
    return { provider: "openai", default: "gpt-default", models: offered };
  },
  async allows() {
    return true;
  },
  async effortsFor() {
    return ["low", "high"];
  },
};

/** The conversation row the run reads: null when the person picked nothing for this thread. */
function choicesWith(options: {
  conversation?: {
    provider: string;
    modelProvider?: string;
    model: string;
    effort?: string;
  } | null;
  agent?: { provider: string; model: string; effort?: string | null } | null;
  fallback?: {
    policy: "ask" | "automatic";
    candidates: {
      provider: string;
      model: string;
      accountId?: string | null;
    }[];
  } | null;
  reserve?: {
    provider: string;
    model: string;
    accountId: string | null;
    until: string;
    reason: string;
  } | null;
  clearReserve?: () => void;
  enabled?: boolean;
}) {
  const database = {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => [{ saved: options.conversation ?? null }],
        }),
      }),
    }),
  };
  return createModelChoices({
    database: database as never,
    model: { provider: "openai" } as never,
    catalogue: catalogue as never,
    enabled: () => options.enabled ?? true,
    agentModel: async () =>
      options.agent || options.fallback || options.reserve
        ? {
            model: options.agent ?? null,
            fallback: options.fallback ?? null,
            reserve: options.reserve ?? null,
          }
        : null,
    ...(options.clearReserve
      ? { clearReserve: async () => options.clearReserve?.() }
      : {}),
  });
}

describe("a run's model: conversation, then agent, then default", () => {
  test("nothing picked anywhere runs the default", async () => {
    const choice = await choicesWith({}).forRun("user-1", "thread-1", {
      agentId: "agent-1",
    });
    expect(choice.model).toBe("gpt-default");
  });

  test("the agent's own model runs when the conversation picked nothing", async () => {
    const choice = await choicesWith({
      agent: { provider: "openai", model: "gpt-agent", effort: "high" },
    }).forRun("user-1", "thread-1", { agentId: "agent-1" });
    expect(choice).toMatchObject({ model: "gpt-agent", effort: "high" });
  });

  test("the conversation's pick wins over the agent's model", async () => {
    const choice = await choicesWith({
      conversation: { provider: "openai", model: "gpt-conversation" },
      agent: { provider: "openai", model: "gpt-agent" },
    }).forRun("user-1", "thread-1", { agentId: "agent-1" });
    expect(choice.model).toBe("gpt-conversation");
  });

  /*
   * #370: the picker on the agent saves a Claude plan on the Bot, and a DeepSeek pick saved on the
   * conversation before that must not keep driving the run. A plan runs the whole agent, so the
   * agent's plan answers first; picking another model again writes the agent back as well.
   */
  test("a Claude plan on the agent runs over a conversation pick saved before it (#370)", async () => {
    // Saved under this deployment (`provider: "openai"`), for a DeepSeek model of CommandCode.
    const choice = await choicesWith({
      conversation: {
        provider: "openai",
        modelProvider: "commandcode",
        model: "deepseek/deepseek-v4.1-flash",
      },
      agent: {
        provider: "claude-code",
        model: "claude-opus-5-5",
        effort: "max",
      },
    }).forRun("user-1", "thread-1", { agentId: "agent-1" });
    expect(choice).toMatchObject({ model: "claude-opus-5-5", effort: "max" });
  });

  test("an agent model for another provider is not run by the embedded Bot, and the default runs", async () => {
    const choice = await choicesWith({
      agent: { provider: "anthropic", model: "gpt-agent" },
    }).forRun("user-1", "thread-1", { agentId: "agent-1" });
    expect(choice.model).toBe("gpt-default");
  });

  test("an agent set to an account model of another vendor runs it (#230)", async () => {
    const choice = await choicesWith({
      agent: {
        provider: "commandcode",
        model: "deepseek/deepseek-v4.1-flash",
        effort: "max",
      },
    }).forRun("user-1", "thread-1", { agentId: "agent-1" });
    expect(choice.model).toBe("deepseek/deepseek-v4.1-flash");
    expect(choice.effort).toBe("max");
  });

  test("a withdrawn agent model answers with the default, not an error", async () => {
    const choice = await choicesWith({
      agent: { provider: "openai", model: "gpt-withdrawn" },
    }).forRun("user-1", "thread-1", { agentId: "agent-1" });
    expect(choice.model).toBe("gpt-default");
  });

  test("with picking switched off, the agent's model does not apply either", async () => {
    const choice = await choicesWith({
      agent: { provider: "openai", model: "gpt-agent" },
      enabled: false,
    }).forRun("user-1", "thread-1", { agentId: "agent-1" });
    expect(choice.model).toBe("gpt-default");
  });

  test("the agent's fallback list rides on the choice, whichever layer picked the primary", async () => {
    const fallback = {
      policy: "automatic" as const,
      candidates: [
        {
          provider: "openai",
          model: "gpt-b",
          accountId: null,
          effort: "high",
        },
      ],
    };
    const fromAgent = await choicesWith({
      agent: { provider: "openai", model: "gpt-agent" },
      fallback,
    }).forRun("user-1", "thread-1", { agentId: "agent-1" });
    expect(fromAgent).toMatchObject({ model: "gpt-agent", fallback });
    const fromConversation = await choicesWith({
      conversation: { provider: "openai", model: "gpt-conversation" },
      fallback,
    }).forRun("user-1", "thread-1", { agentId: "agent-1" });
    expect(fromConversation).toMatchObject({
      model: "gpt-conversation",
      fallback,
    });
    const none = await choicesWith({
      agent: { provider: "openai", model: "gpt-agent" },
    }).forRun("user-1", "thread-1", { agentId: "agent-1" });
    expect(none.fallback).toBeUndefined();
  });

  test("a run without an agent id reads no agent model", async () => {
    const choice = await choicesWith({
      agent: { provider: "openai", model: "gpt-agent" },
    }).forRun("user-1", "thread-1");
    expect(choice.model).toBe("gpt-default");
  });
});

describe("a reserve holds the next runs until its reset (#609)", () => {
  test("an active reserve is the run's model, without asking the own one again", async () => {
    const choice = await choicesWith({
      agent: { provider: "openai", model: "gpt-agent" },
      reserve: {
        provider: "openai",
        model: "gpt-reserve",
        accountId: null,
        until: new Date(Date.now() + 60_000).toISOString(),
        reason: "provider_rate_limited",
      },
    }).forRun("user-1", "thread-1", { agentId: "agent-1" });
    expect(choice.model).toBe("gpt-reserve");
  });

  test("a reserve the catalogue no longer offers is dropped, not a failed run", async () => {
    let cleared = 0;
    const choice = await choicesWith({
      agent: { provider: "openai", model: "gpt-agent" },
      reserve: {
        provider: "openai",
        model: "gpt-gone",
        accountId: null,
        until: new Date(Date.now() + 60_000).toISOString(),
        reason: "provider_rate_limited",
      },
      clearReserve: () => {
        cleared += 1;
      },
    }).forRun("user-1", "thread-1", { agentId: "agent-1" });
    expect(choice.model).toBe("gpt-agent");
    expect(cleared).toBe(1);
  });

  test("after the reset the own model returns and the marker is cleared", async () => {
    let cleared = 0;
    const choice = await choicesWith({
      agent: { provider: "openai", model: "gpt-agent" },
      reserve: {
        provider: "openai",
        model: "gpt-reserve",
        accountId: null,
        until: new Date(Date.now() - 60_000).toISOString(),
        reason: "provider_rate_limited",
      },
      clearReserve: () => {
        cleared += 1;
      },
    }).forRun("user-1", "thread-1", { agentId: "agent-1" });
    expect(choice.model).toBe("gpt-agent");
    expect(cleared).toBe(1);
  });
});

/*
 * An imported agent's reserve names the provider and the model, never whose account (#441). Asked to
 * run, it has to find the account that serves it; a reserve that DOES name an account must not slide
 * onto another one.
 */
describe("a reserve saved without an account", () => {
  const account = (id: string) => ({ id, label: id });
  function choicesOver(
    models: { accountId: string; status?: string }[],
    asked: unknown[],
  ) {
    return createModelChoices({
      database: {
        select: () => ({
          from: () => ({ where: () => ({ limit: async () => [] }) }),
        }),
      } as never,
      model: { provider: "openai" } as never,
      catalogue: {
        read: async () => ({
          provider: "openai",
          models: models.map((entry) => ({
            id: "deepseek-v4.1-flash",
            provider: "opencode-go",
            efforts: ["max"],
            account: account(entry.accountId),
            ...(entry.status ? { accountStatus: entry.status } : {}),
          })),
        }),
        choose: async (saved: { accountId?: string | null }) => {
          asked.push(saved);
          return {
            model: "deepseek-v4.1-flash",
            route: { accountId: saved.accountId },
          };
        },
      } as never,
      enabled: () => true,
    });
  }
  const reserve = (accountId: string | null) => ({
    provider: "opencode-go",
    model: "deepseek-v4.1-flash",
    accountId,
    effort: null,
  });

  test("runs on the first account of its provider that can answer", async () => {
    const asked: unknown[] = [];
    await choicesOver(
      [{ accountId: "spent", status: "exhausted" }, { accountId: "second" }],
      asked,
    ).forRun("user-1", "thread-1", { candidate: reserve(null) });
    expect(asked).toEqual([expect.objectContaining({ accountId: "second" })]);
  });

  test("one that names a missing account is refused, not moved", async () => {
    await expect(
      choicesOver([{ accountId: "second" }], []).forRun("user-1", "thread-1", {
        candidate: reserve("gone"),
      }),
    ).rejects.toThrow("no longer available");
  });
});
