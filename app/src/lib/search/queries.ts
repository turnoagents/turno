import { queryOptions } from "@tanstack/react-query";
import { client } from "@/lib/client";

export type GlobalSearchChannel = {
  id: string;
  name: string;
  summary: string | null;
  opening: string | null;
  agentIds: string[];
  lastMessageAt: string | null;
  createdAt: string;
};

export type GlobalSearchFile = {
  id: string;
  name: string;
  kind: string;
  mimeType: string;
  size: number;
  channelId: string;
  channelTitle: string;
  agentId: string | null;
  agentName: string | null;
  lastSeenAt: string;
};

export type GlobalSearchRoutine = {
  id: string;
  title: string | null;
  instruction: string;
  agentId: string;
  agentName: string | null;
  enabled: boolean;
  channelId: string;
  updatedAt: string;
};

export type GlobalSearchMemory = {
  id: string;
  content: string;
  agentId: string | null;
  agentName: string | null;
  provenance: string;
  enabled: boolean;
  updatedAt: string;
};

export type GlobalSearchResponse = {
  channels: GlobalSearchChannel[];
  files: GlobalSearchFile[];
  routines: GlobalSearchRoutine[];
  memories: GlobalSearchMemory[];
};

export function globalSearchQueryOptions(query: string) {
  return queryOptions({
    queryKey: ["search", "global", query] as const,
    enabled: query.trim().length > 0,
    staleTime: 15_000,
    queryFn: async (): Promise<GlobalSearchResponse> => {
      const response = await client(
        `/api/search?q=${encodeURIComponent(query.trim())}&limit=20`,
        { fallback: "Couldn't search your workspace." },
      );
      return (await response.json()) as GlobalSearchResponse;
    },
  });
}
