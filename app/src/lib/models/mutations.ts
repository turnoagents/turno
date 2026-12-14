import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import { client } from "@/lib/client";
import { type ConversationModel, modelKeys } from "./queries";

const FALLBACK = "Couldn't save the model. Try again.";

/**
 * Save the model and thinking effort one conversation runs on, or forget either with null. The
 * server refuses a model it does not offer, an effort the model does not accept, and any pick while
 * an admin has picking off.
 *
 * A plain function as well as the factory below, because starting a conversation saves its pick as
 * one step inside a larger write (`lib/channels/start.ts`), where no hook can run.
 */
export async function saveConversationModel(
  channelId: string,
  pick: ConversationModel,
): Promise<ConversationModel> {
  return (
    await client(`/api/channels/${encodeURIComponent(channelId)}/model`, {
      method: "PUT",
      body: {
        model: pick.model,
        effort: pick.effort,
        ...(pick.accountId ? { accountId: pick.accountId } : {}),
      },
      fallback: FALLBACK,
    })
  ).json();
}

/**
 * THE PICK SHOWS AT THE CLICK (#372). The picker reads this query, so the new pick goes into it before
 * the server answers. The server's own answer then replaces it, so nothing falls back to the pick saved
 * before, and a refused save puts that earlier pick back and the caller says why.
 */
export function setConversationModelMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (variables: { channelId: string; pick: ConversationModel }) =>
      saveConversationModel(variables.channelId, variables.pick),
    onMutate: async (variables: {
      channelId: string;
      pick: ConversationModel;
    }) => {
      const key = modelKeys.conversation(variables.channelId);
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<ConversationModel>(key);
      queryClient.setQueryData<ConversationModel>(key, variables.pick);
      return { key, previous };
    },
    onSuccess: (saved, variables) => {
      queryClient.setQueryData<ConversationModel>(
        modelKeys.conversation(variables.channelId),
        saved,
      );
    },
    onError: (_error, _variables, context) => {
      if (context) queryClient.setQueryData(context.key, context.previous);
    },
    onSettled: (_data, _error, variables) =>
      queryClient.invalidateQueries({
        queryKey: modelKeys.conversation(variables.channelId),
      }),
  });
}
