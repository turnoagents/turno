import { queryOptions, useQuery } from "@tanstack/react-query";
import { client } from "@/lib/client";
import { groupKeys, type SpaceWorkPanel, type SpaceWorkStep } from "./groups";

export type SpaceWorkTarget = string | { agentId: string };

function spaceWorkPath(channelId: string, target: SpaceWorkTarget): string {
  const base = `/api/groups/${encodeURIComponent(channelId)}`;
  if (typeof target === "string") {
    return `${base}/messages/${encodeURIComponent(target)}/work`;
  }
  return `${base}/agents/${encodeURIComponent(target.agentId)}/work`;
}

function spaceWorkKey(target: SpaceWorkTarget): string {
  return typeof target === "string"
    ? `msg:${target}`
    : `agent:${target.agentId}`;
}

export function spaceWorkQueryOptions(
  channelId: string,
  target: SpaceWorkTarget,
) {
  return queryOptions({
    queryKey: groupKeys.work(channelId, spaceWorkKey(target)),
    queryFn: async (): Promise<SpaceWorkPanel> => {
      const response = await client(spaceWorkPath(channelId, target), {
        fallback: "This work panel could not be loaded.",
      });
      return (await response.json()) as SpaceWorkPanel;
    },
    refetchInterval: (query) =>
      query.state.data?.status === "running" ||
      query.state.data?.status === "queued"
        ? 1_500
        : false,
  });
}

/**
 * Loads the "See the work" panel for a Bot message or an active Bot run in a Space.
 * Polls at 1.5s while the Bot is still running and stops once the turn finishes.
 */
export function useSpaceWork(
  channelId: string,
  target: SpaceWorkTarget | null,
): {
  steps: SpaceWorkStep[];
  answeredAt: string | null;
  threadLink: string | null;
  canOpenThread: boolean;
  isLoading: boolean;
  error: Error | null;
} {
  const query = useQuery<SpaceWorkPanel | null>({
    queryKey: groupKeys.work(channelId, target ? spaceWorkKey(target) : "none"),
    queryFn: async () => {
      if (!target) return null;
      const response = await client(spaceWorkPath(channelId, target), {
        fallback: "This work panel could not be loaded.",
      });
      return (await response.json()) as SpaceWorkPanel;
    },
    refetchInterval: (q) =>
      q.state.data?.status === "running" || q.state.data?.status === "queued"
        ? 1_500
        : false,
    enabled: Boolean(channelId && target),
  });
  return {
    steps: query.data?.steps ?? [],
    answeredAt: query.data?.answeredAt ?? null,
    threadLink: query.data?.threadLink ?? null,
    canOpenThread: query.data?.canOpenThread ?? false,
    isLoading: query.isLoading,
    error: query.error instanceof Error ? query.error : null,
  };
}
