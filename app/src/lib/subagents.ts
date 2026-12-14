import type {
  SubagentResult,
  SubagentRunSummary,
} from "@openbot/shared/subagent";
import {
  mutationOptions,
  type QueryClient,
  queryOptions,
} from "@tanstack/react-query";
import { client } from "@/lib/client";

export type SubagentRun = SubagentRunSummary;

export const subagentKeys = {
  forParent: (parentThreadId: string) =>
    ["subagents", "parent", parentThreadId] as const,
};

export const subagentRunsQueryOptions = (parentThreadId: string) =>
  queryOptions({
    queryKey: subagentKeys.forParent(parentThreadId),
    queryFn: (): Promise<SubagentRun[]> =>
      client(
        `/api/subagents?parentThreadId=${encodeURIComponent(parentThreadId)}`,
        "runs",
        { fallback: "Couldn't load subagent runs" },
      ),
    enabled: Boolean(parentThreadId),
  });

export const continueSubagentRun = async (input: {
  id: string;
  parentThreadId: string;
  instruction?: string;
}): Promise<{ result: SubagentResult; run: SubagentRun | null }> =>
  (
    await client(`/api/subagents/${encodeURIComponent(input.id)}/continue`, {
      method: "POST",
      body: {
        parentThreadId: input.parentThreadId,
        ...(input.instruction ? { instruction: input.instruction } : {}),
      },
      fallback: "Couldn't continue this subagent",
    })
  ).json();

export const continueSubagentMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: continueSubagentRun,
    onSuccess: (_, input) =>
      queryClient.invalidateQueries({
        queryKey: subagentKeys.forParent(input.parentThreadId),
      }),
  });
