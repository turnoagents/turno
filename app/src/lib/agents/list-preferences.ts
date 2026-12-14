import type {
  AgentListPreferences,
  AgentListSave,
  AgentListWorkspace,
} from "@openbot/shared/agent-list-preferences";
import {
  mutationOptions,
  type QueryClient,
  queryOptions,
} from "@tanstack/react-query";
import { client } from "@/lib/client";

/**
 * The agent column's saved arrangement (#295), per workspace.
 *
 * Its own key, apart from the menu's sidebar preferences: dragging a Bot must not refetch, or
 * overwrite, the order of the menu.
 */
export const agentListKeys = {
  all: ["agent-list"] as const,
  preferences: (workspace: AgentListWorkspace) =>
    [...agentListKeys.all, workspace] as const,
};

export function agentListPreferencesQueryOptions(
  workspace: AgentListWorkspace,
) {
  return queryOptions({
    queryKey: agentListKeys.preferences(workspace),
    queryFn: ({ signal }): Promise<AgentListPreferences> =>
      client(`/api/me/agent-list?workspace=${workspace}`, "preferences", {
        signal,
        fallback: "Couldn't load the order of your agents.",
      }),
  });
}

/**
 * Save the whole arrangement after a drag, a section change or a fold.
 *
 * Patched into the cache before the request, because the row has already moved under the pointer;
 * a save that fails puts the previous arrangement back, which is the only way the row can "go back"
 * without the person having to drag it twice.
 */
export function saveAgentListPreferencesMutationOptions(
  queryClient: QueryClient,
  workspace: AgentListWorkspace,
) {
  const queryKey = agentListKeys.preferences(workspace);
  return mutationOptions({
    mutationFn: (input: AgentListSave): Promise<AgentListPreferences> =>
      client("/api/me/agent-list", "preferences", {
        method: "PUT",
        body: input,
        fallback: "Couldn't save the order of your agents.",
      }),
    onMutate: async (input) => {
      await queryClient.cancelQueries({ queryKey });
      const previous = queryClient.getQueryData<AgentListPreferences>(queryKey);
      if (previous) {
        queryClient.setQueryData<AgentListPreferences>(queryKey, {
          ...previous,
          ...input,
          workspace,
          isDefault: false,
        });
      }
      return { previous };
    },
    onError: (_error, _input, context) => {
      if (context?.previous)
        queryClient.setQueryData(queryKey, context.previous);
    },
    onSuccess: (preferences) => queryClient.setQueryData(queryKey, preferences),
  });
}
