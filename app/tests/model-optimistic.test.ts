import { describe, expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import { updateAgentRoutingMutationOptions } from "../src/lib/agents/mutations";
import { type AgentProfile, agentKeys } from "../src/lib/agents/queries";
import { setConversationModelMutationOptions } from "../src/lib/models/mutations";
import { type ConversationModel, modelKeys } from "../src/lib/models/queries";

/*
 * #372: a pick shows at the click. The picker reads these caches, so the new pick is written before the
 * save answers; the server's answer replaces it, and a refused save puts the earlier pick back.
 */
function mutationContext(queryClient: QueryClient) {
  return { client: queryClient, meta: undefined };
}

describe("the conversation's pick shows at the click (#372)", () => {
  test("the new pick is in the cache before the server answers, then the server's answer", async () => {
    const queryClient = new QueryClient();
    const key = modelKeys.conversation("channel-1");
    queryClient.setQueryData<ConversationModel>(key, {
      model: null,
      effort: null,
    });
    const options = setConversationModelMutationOptions(queryClient);
    const pick = { model: "claude-opus-5-5", effort: "high" };

    const context = await options.onMutate?.(
      { channelId: "channel-1", pick },
      mutationContext(queryClient),
    );
    expect(queryClient.getQueryData<ConversationModel>(key)).toEqual(pick);

    await options.onSuccess?.(
      { model: "claude-opus-5-5", effort: "high" },
      { channelId: "channel-1", pick },
      context as never,
      mutationContext(queryClient),
    );
    expect(queryClient.getQueryData<ConversationModel>(key)).toEqual({
      model: "claude-opus-5-5",
      effort: "high",
    });
  });

  test("a refused save puts the pick saved before back", async () => {
    const queryClient = new QueryClient();
    const key = modelKeys.conversation("channel-1");
    queryClient.setQueryData<ConversationModel>(key, {
      model: "gpt-5.4",
      effort: "low",
    });
    const options = setConversationModelMutationOptions(queryClient);
    const pick = { model: "claude-opus-5-5", effort: null };

    const context = await options.onMutate?.(
      { channelId: "channel-1", pick },
      mutationContext(queryClient),
    );
    expect(queryClient.getQueryData<ConversationModel>(key)).toEqual(pick);

    await options.onError?.(
      new Error("refused"),
      { channelId: "channel-1", pick },
      context as never,
      mutationContext(queryClient),
    );
    expect(queryClient.getQueryData<ConversationModel>(key)).toEqual({
      model: "gpt-5.4",
      effort: "low",
    });
  });
});

describe("the agent's model on a Claude plan shows at the click (#372)", () => {
  const agentId = "agent-1";
  const profileWith = (model: AgentProfile["model"]) =>
    ({ id: agentId, model }) as unknown as AgentProfile;

  test("the agent record takes the new routing before the save answers, and the old one comes back if refused", async () => {
    const queryClient = new QueryClient();
    const key = agentKeys.detail(agentId);
    queryClient.setQueryData(
      key,
      profileWith({ provider: "openai", model: "gpt-5.4", effort: null }),
    );
    const options = updateAgentRoutingMutationOptions(queryClient);
    const input = {
      agentId,
      model: {
        provider: "claude-code",
        model: "claude-opus-5-5",
        effort: "max",
      },
    };

    const context = await options.onMutate?.(
      input,
      mutationContext(queryClient),
    );
    const shown = queryClient.getQueryData<AgentProfile>(key);
    expect(shown?.model?.provider).toBe("claude-code");
    expect(shown?.model?.model).toBe("claude-opus-5-5");

    await options.onError?.(
      new Error("refused"),
      input,
      context as never,
      mutationContext(queryClient),
    );
    expect(queryClient.getQueryData<AgentProfile>(key)?.model?.provider).toBe(
      "openai",
    );
  });
});
