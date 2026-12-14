import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { channelKeys } from "@/lib/channels/queries";
import { client } from "@/lib/client";
import { inBackground } from "@/lib/in-background";

/**
 * The project a 1:1 conversation works in (#746). The server already reads it on every turn: the
 * Bot gets the project's Instructions and the list of its files. This is the screen's side, the
 * list to choose from and the two writes, link and unlink.
 */
export type LinkableProject = {
  id: string;
  name: string;
  description: string | null;
  hasInstructions: boolean;
  fileCount: number;
};

export const conversationProjectKeys = {
  linkable: () => ["conversation-project", "linkable"] as const,
};

/** Every project this person may link, filtered on the screen: a person has a handful, not thousands. */
export function linkableProjectsOptions() {
  return queryOptions({
    queryKey: conversationProjectKeys.linkable(),
    queryFn: async (): Promise<LinkableProject[]> =>
      client<LinkableProject[]>("/api/channels/linkable-projects", "projects", {
        fallback: "Couldn't load your projects.",
      }),
    staleTime: 60_000,
  });
}

/**
 * Link (a project id) or unlink (null). The conversation's own read changes at once, so the chip
 * answers the click; the server's answer, or its refusal, settles it.
 */
export async function setConversationProject(
  queryClient: QueryClient,
  channelId: string,
  projectId: string | null,
): Promise<void> {
  const key = channelKeys.detail(channelId);
  const before = queryClient.getQueryData<{ projectId?: string | null }>(key);
  queryClient.setQueryData(key, (old: object | undefined) =>
    old ? { ...old, projectId } : old,
  );
  try {
    await client(`/api/channels/${encodeURIComponent(channelId)}/project`, {
      method: projectId ? "PUT" : "DELETE",
      ...(projectId ? { body: { projectId } } : {}),
      fallback: projectId
        ? "Couldn't link this project."
        : "Couldn't unlink this project.",
    });
  } catch (error) {
    queryClient.setQueryData(key, (old: object | undefined) =>
      old ? { ...old, projectId: before?.projectId ?? null } : old,
    );
    throw error;
  } finally {
    inBackground(queryClient.invalidateQueries({ queryKey: channelKeys.all }));
  }
}
