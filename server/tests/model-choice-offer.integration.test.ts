import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import type { AppVariables } from "../src/auth/guards";
import {
  createModelChoiceRoutes,
  createModelChoices,
  ModelChoiceError,
} from "../src/channels/model-choice";
import { createDatabase } from "../src/db/client";
import {
  channelMemberships,
  channels,
  intelligenceChannelMappings,
  users,
} from "../src/db/schema";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/*
 * A refused run in ask mode leaves an offer in its conversation. It is answered there: accepting makes the
 * offered model the conversation's pick, declining or the next message forgets it.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `offer-${randomUUID()}`;
const createdUsers: string[] = [];
const createdChannels: string[] = [];

afterEach(async () => {
  for (const id of createdChannels.splice(0))
    await database.delete(channels).where(eq(channels.id, id));
  for (const id of createdUsers.splice(0))
    await database.delete(users).where(eq(users.id, id));
});

afterAll(async () => {
  await database.$client.close();
});

const offered = [
  { id: "gpt-default" },
  { id: "gpt-b", efforts: ["low", "high"] },
];
const catalogue = {
  async choose(
    saved: { model?: string | null; effort?: string | null } | null | undefined,
  ) {
    const hit = saved?.model
      ? offered.find((model) => model.id === saved.model)
      : undefined;
    const model = hit ?? offered[0]!;
    return {
      model: model.id,
      label: model.id,
      listed: true,
      ...(saved?.effort && model.efforts?.includes(saved.effort)
        ? { effort: saved.effort }
        : {}),
    };
  },
  async read() {
    return { provider: "openai", default: "gpt-default", models: offered };
  },
  async allows(model: string) {
    return offered.some((entry) => entry.id === model);
  },
  async effortsFor(model: string) {
    return offered.find((entry) => entry.id === model)?.efforts ?? [];
  },
};

async function conversation() {
  const userId = `${prefix}-user-${randomUUID()}`;
  await database
    .insert(users)
    .values({ id: userId, email: `${userId}@example.test`, name: "Offer" });
  createdUsers.push(userId);
  const channelId = `${prefix}-channel-${randomUUID()}`;
  const threadId = `${prefix}-thread-${randomUUID()}`;
  await database
    .insert(channels)
    .values({ id: channelId, name: "Test", description: "test" });
  createdChannels.push(channelId);
  await database.insert(channelMemberships).values({ channelId, userId });
  await database
    .insert(intelligenceChannelMappings)
    .values({ userId, channelId, threadId });
  return { userId, channelId, threadId };
}

/** Choices whose agent is configured with an `ask` list of one model, at an optional effort. */
function choicesWithAsk(effort: string | null = null) {
  return createModelChoices({
    database,
    model: { provider: "openai" } as never,
    catalogue: catalogue as never,
    agentModel: async () => ({
      model: null,
      fallback: {
        policy: "ask",
        candidates: [
          { provider: "openai", model: "gpt-b", accountId: null, effort },
        ],
      },
    }),
  });
}

describe("an offer in the conversation", () => {
  test("a refused ask run leaves the offer for the person, and the next run clears it", async () => {
    const { userId, channelId, threadId } = await conversation();
    const choices = choicesWithAsk();
    const choice = await choices.forRun(userId, threadId, {
      agentId: "agent-1",
    });
    await choice.fallback!.offer!(
      { provider: "openai", model: "gpt-b", accountId: null },
      "provider_out_of_credit",
    );
    const offered_ = await choices.read(userId, channelId);
    expect(offered_.pendingFallback).toMatchObject({
      provider: "openai",
      model: "gpt-b",
      reason: "provider_out_of_credit",
    });
    // The person's next message: the run that starts now clears the offer.
    await choices.forRun(userId, threadId, { agentId: "agent-1" });
    expect(
      (await choices.read(userId, channelId)).pendingFallback,
    ).toBeUndefined();
  });

  test("accepting makes the offered model the conversation's pick and clears the offer", async () => {
    const { userId, channelId, threadId } = await conversation();
    const choices = choicesWithAsk();
    const choice = await choices.forRun(userId, threadId, {
      agentId: "agent-1",
    });
    await choice.fallback!.offer!(
      { provider: "openai", model: "gpt-b", accountId: null },
      "provider_out_of_credit",
    );
    const accepted = await choices.acceptOffer(userId, channelId);
    expect(accepted).toEqual({ model: "gpt-b", effort: null });
    const after = await choices.read(userId, channelId);
    expect(after.model).toBe("gpt-b");
    expect(after.pendingFallback).toBeUndefined();
  });

  test("the offer keeps the backup's effort, and accepting saves it for the conversation", async () => {
    const { userId, channelId, threadId } = await conversation();
    const choices = choicesWithAsk("high");
    const choice = await choices.forRun(userId, threadId, {
      agentId: "agent-1",
    });
    expect(choice.fallback!.candidates[0]).toMatchObject({ effort: "high" });
    await choice.fallback!.offer!(
      { provider: "openai", model: "gpt-b", accountId: null, effort: "high" },
      "provider_out_of_credit",
    );
    expect(
      (await choices.read(userId, channelId)).pendingFallback,
    ).toMatchObject({ model: "gpt-b", effort: "high" });
    const accepted = await choices.acceptOffer(userId, channelId);
    expect(accepted).toEqual({ model: "gpt-b", effort: "high" });
    const after = await choices.read(userId, channelId);
    expect(after).toMatchObject({ model: "gpt-b", effort: "high" });
    expect(after.pendingFallback).toBeUndefined();
  });

  test("an accepted fallback keeps the exact account and effort on the next run", async () => {
    const { userId, channelId, threadId } = await conversation();
    const accounts = ["one", "two"].map((id) => ({
      id: "gpt-b",
      provider: "openai",
      account: { id },
      efforts: ["low", "high"],
    }));
    const specific = {
      ...catalogue,
      async read() {
        return { provider: "openai", default: "gpt-default", models: accounts };
      },
      async choose(
        saved: { model?: string; accountId?: string; effort?: string } | null,
      ) {
        return {
          model: saved?.model ?? "gpt-default",
          listed: true,
          effort: saved?.effort,
          ...(saved?.accountId
            ? {
                route: {
                  accountId: saved.accountId,
                  poolProvider: "openai-api",
                },
              }
            : {}),
        };
      },
    };
    const choices = createModelChoices({
      database,
      model: { provider: "openai" } as never,
      catalogue: specific as never,
      agentModel: async () => ({
        model: null,
        fallback: {
          policy: "ask",
          candidates: [
            {
              provider: "openai",
              model: "gpt-b",
              accountId: "two",
              effort: "high",
            },
          ],
        },
      }),
    });
    const choice = await choices.forRun(userId, threadId, {
      agentId: "agent-1",
    });
    await choice.fallback!.offer!(
      { provider: "openai", model: "gpt-b", accountId: "two", effort: "high" },
      "provider_out_of_credit",
    );
    await choices.acceptOffer(userId, channelId);
    expect(await choices.forRun(userId, threadId)).toMatchObject({
      model: "gpt-b",
      effort: "high",
      route: { accountId: "two" },
    });
    expect(
      await choices.forRun(userId, threadId, {
        candidate: {
          provider: "openai",
          model: "gpt-b",
          accountId: "one",
          effort: "low",
        },
      }),
    ).toMatchObject({ effort: "low", route: { accountId: "one" } });
  });

  test("declining forgets the offer and keeps the conversation's pick", async () => {
    const { userId, channelId, threadId } = await conversation();
    const choices = choicesWithAsk();
    const choice = await choices.forRun(userId, threadId, {
      agentId: "agent-1",
    });
    await choice.fallback!.offer!(
      { provider: "openai", model: "gpt-b", accountId: null },
      "provider_out_of_credit",
    );
    await choices.declineOffer(userId, channelId);
    const after = await choices.read(userId, channelId);
    expect(after.pendingFallback).toBeUndefined();
    expect(after.model).toBeNull();
  });

  test("accepting when nothing is offered is refused with 409", async () => {
    const { userId, channelId } = await conversation();
    const choices = choicesWithAsk();
    await expect(choices.acceptOffer(userId, channelId)).rejects.toBeInstanceOf(
      ModelChoiceError,
    );
    const routes = new Hono<{ Variables: AppVariables }>();
    const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
      c,
      next,
    ) => {
      c.set("actor", {
        id: userId,
        email: `${userId}@example.test`,
        role: "user",
      } as never);
      await next();
    };
    routes.route(
      "/api/channels",
      createModelChoiceRoutes(choices, requireUser),
    );
    const response = await routes.request(
      `/api/channels/${channelId}/model-offer`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accept: true }),
      },
    );
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: "There is no pending model offer for this conversation.",
    });
  });
});

/**
 * THE ACCOUNT A PICK NAMES IS KEPT ONLY WHEN THE CATALOGUE LISTED THE MODEL UNDER IT (`SCRUM` 15/11, #104).
 * The picker sends the account a row was listed under, so choosing a model of another account switches the
 * credential for that conversation. The server, not the screen, decides whether the pair is real: an
 * account that does not serve the model is dropped, never stored, and the model is picked all the same.
 */
describe("the account a pick names", () => {
  const shared = [
    { id: "gpt-default" },
    { id: "claude-b", account: { id: "one" } },
    { id: "claude-b", account: { id: "two" } },
  ];
  const twoAccounts = {
    ...catalogue,
    async read() {
      return { provider: "openai", default: "gpt-default", models: shared };
    },
    async choose(
      saved:
        | { model?: string | null; effort?: string | null }
        | null
        | undefined,
    ) {
      const model =
        shared.find((entry) => entry.id === saved?.model) ?? shared[0]!;
      return { model: model.id, label: model.id, listed: true };
    },
    async allows(model: string) {
      return shared.some((entry) => entry.id === model);
    },
    async effortsFor() {
      return [];
    },
  };
  const choices = () =>
    createModelChoices({
      database,
      model: { provider: "openai" } as never,
      catalogue: twoAccounts as never,
    });

  test("a model listed under that account is saved with it", async () => {
    const { userId, channelId } = await conversation();
    expect(
      await choices().save(userId, channelId, {
        model: "claude-b",
        effort: null,
        accountId: "two",
      }),
    ).toEqual({ model: "claude-b", effort: null, accountId: "two" });
  });

  test("an account that does not serve the model is dropped, and the model is still picked", async () => {
    const { userId, channelId } = await conversation();
    expect(
      await choices().save(userId, channelId, {
        model: "claude-b",
        effort: null,
        accountId: "stranger",
      }),
    ).toEqual({ model: "claude-b", effort: null });
  });

  /*
   * THE ACCOUNT COMES BACK ON THE NEXT READ. Saving it is not enough: the picker reads the
   * conversation again after a reload, and the same id under two accounts would otherwise resolve
   * to the first account and show a credential the person did not choose.
   */
  test("the account is read back while it still distinguishes the model", async () => {
    const { userId, channelId } = await conversation();
    await choices().save(userId, channelId, {
      model: "claude-b",
      effort: null,
      accountId: "two",
    });

    expect(await choices().read(userId, channelId)).toEqual({
      model: "claude-b",
      effort: null,
      accountId: "two",
    });
  });

  /* One account serving the model needs no account in the answer: the model id already says it. */
  test("an account alone in serving the model is not repeated on the read", async () => {
    const solo = {
      ...catalogue,
      async read() {
        return {
          provider: "openai",
          default: "gpt-default",
          models: [
            { id: "gpt-default" },
            { id: "claude-b", account: { id: "one" } },
          ],
        };
      },
      async choose(
        saved:
          | {
              model?: string | null;
              effort?: string | null;
            }
          | null
          | undefined,
      ) {
        return {
          model: saved?.model ?? "gpt-default",
          label: saved?.model ?? "gpt-default",
          listed: true,
        };
      },
      async allows(model: string) {
        return model === "gpt-default" || model === "claude-b";
      },
      async effortsFor() {
        return [];
      },
    };
    const { userId, channelId } = await conversation();
    const store = createModelChoices({
      database,
      model: { provider: "openai" } as never,
      catalogue: solo as never,
    });
    await store.save(userId, channelId, {
      model: "claude-b",
      effort: null,
      accountId: "one",
    });

    expect(await store.read(userId, channelId)).toEqual({
      model: "claude-b",
      effort: null,
    });
  });
});

/**
 * #458, point 1: a new conversation runs the model the agent was set to.
 *
 * THIS IS WHY THE CHOICE HAS TO LIVE ON THE AGENT. A new conversation has no pick of its own, so the
 * run falls to the agent's model — the layer the picker now writes. If the pick had stayed on the
 * old conversation, this new one would answer with the catalogue default, which is exactly the
 * "back to GPT-6 Astra" the person saw.
 */
describe("a conversation with no pick of its own (#458)", () => {
  test("runs the agent's model", async () => {
    const { userId, threadId } = await conversation();
    const choices = createModelChoices({
      database,
      model: { provider: "openai" } as never,
      catalogue: catalogue as never,
      agentModel: async () => ({
        model: {
          provider: "openai",
          model: "gpt-b",
          accountId: null,
          effort: null,
        },
        fallback: null,
      }),
    });
    const choice = await choices.forRun(userId, threadId, {
      agentId: "agent-1",
    });
    expect(choice).toMatchObject({ model: "gpt-b" });
  });
});
