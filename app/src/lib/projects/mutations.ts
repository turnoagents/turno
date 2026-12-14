import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import { channelKeys } from "@/lib/channels/queries";
import {
  inBackground,
  putProjectInCache,
  removeProjectFromCache,
} from "@/lib/in-background";
import {
  type ProjectDetail,
  type ProjectIcon,
  type ProjectMember,
  type ProjectMemberList,
  projectKeys,
  projectRequest,
} from "./queries";

export type ProjectCreateInput = {
  name: string;
  icon?: ProjectIcon | null;
  description?: string;
  instructions?: string;
};

export type ProjectUpdateInput = Partial<ProjectCreateInput>;

export function createProjectMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (input: ProjectCreateInput): Promise<ProjectDetail> => {
      const body = await projectRequest<{ project: ProjectDetail }>(
        "/api/projects",
        { method: "POST", body: input },
      );
      return body.project;
    },
    onSuccess: (project) => {
      putProjectInCache(queryClient, project);
      inBackground(
        queryClient.invalidateQueries({ queryKey: projectKeys.list() }),
      );
    },
  });
}

export function updateProjectMutationOptions(
  queryClient: QueryClient,
  projectId: string,
) {
  return mutationOptions({
    mutationFn: async (input: ProjectUpdateInput): Promise<ProjectDetail> => {
      const body = await projectRequest<{ project: ProjectDetail }>(
        `/api/projects/${encodeURIComponent(projectId)}`,
        { method: "PATCH", body: input },
      );
      return body.project;
    },
    onSuccess: (project) => {
      putProjectInCache(queryClient, project);
      inBackground(
        queryClient.invalidateQueries({ queryKey: projectKeys.list() }),
      );
    },
  });
}

export function deleteProjectMutationOptions(
  queryClient: QueryClient,
  projectId: string,
) {
  return mutationOptions({
    mutationFn: () =>
      projectRequest<void>(`/api/projects/${encodeURIComponent(projectId)}`, {
        method: "DELETE",
      }),
    onSuccess: () => {
      queryClient.removeQueries({ queryKey: projectKeys.detail(projectId) });
      removeProjectFromCache(queryClient, projectId);
      inBackground(
        queryClient.invalidateQueries({ queryKey: projectKeys.list() }),
      );
    },
  });
}

export function addProjectAgentMutationOptions(
  queryClient: QueryClient,
  projectId: string,
) {
  return mutationOptions({
    mutationFn: (agentId: string) =>
      projectRequest(`/api/projects/${encodeURIComponent(projectId)}/agents`, {
        method: "POST",
        body: { agentId },
      }),
    onSuccess: () => {
      inBackground(
        queryClient.invalidateQueries({
          queryKey: projectKeys.detail(projectId),
        }),
        queryClient.invalidateQueries({ queryKey: projectKeys.list() }),
      );
    },
  });
}

export function removeProjectAgentMutationOptions(
  queryClient: QueryClient,
  projectId: string,
) {
  return mutationOptions({
    mutationFn: (agentId: string) =>
      projectRequest<void>(
        `/api/projects/${encodeURIComponent(projectId)}/agents/${encodeURIComponent(agentId)}`,
        { method: "DELETE" },
      ),
    onSuccess: () => {
      inBackground(
        queryClient.invalidateQueries({
          queryKey: projectKeys.detail(projectId),
        }),
        queryClient.invalidateQueries({ queryKey: projectKeys.list() }),
      );
    },
  });
}

export function setChannelProjectMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: {
      channelId: string;
      projectId: string | null;
    }) =>
      projectRequest(
        `/api/channels/${encodeURIComponent(variables.channelId)}/project`,
        { method: "PUT", body: { projectId: variables.projectId } },
      ),
    onSuccess: () => {
      inBackground(
        queryClient.invalidateQueries({ queryKey: projectKeys.all }),
        queryClient.invalidateQueries({ queryKey: channelKeys.all }),
      );
    },
  });
}

/**
 * A new conversation started from inside a project. One Bot, because the contract's project
 * extension of `POST /api/channels` is the private one; a group's own route does not carry a
 * project in this phase.
 */
export function createProjectChannelMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: {
      agentId: string;
      projectId: string;
    }): Promise<{ id: string }> => {
      const body = await projectRequest<{ channel: { id: string } }>(
        "/api/channels",
        {
          method: "POST",
          body: {
            agentIds: [variables.agentId],
            projectId: variables.projectId,
          },
        },
      );
      return body.channel;
    },
    onSuccess: () => {
      inBackground(
        queryClient.invalidateQueries({ queryKey: projectKeys.all }),
        queryClient.invalidateQueries({ queryKey: channelKeys.all }),
      );
    },
  });
}

export function addProjectMemberMutationOptions(
  queryClient: QueryClient,
  projectId: string,
) {
  return mutationOptions({
    mutationFn: (userId: string) =>
      projectRequest(`/api/projects/${encodeURIComponent(projectId)}/members`, {
        method: "POST",
        body: { userId },
      }),
    onSettled: () =>
      inBackground(
        queryClient.invalidateQueries({
          queryKey: projectKeys.members(projectId),
        }),
      ),
  });
}

/**
 * Removing somebody takes effect at once and the screen shows it at once; the answer to a mistake
 * is "Undo" (which adds them again), not "Are you sure?". If the server refuses, the row comes back.
 */
export function removeProjectMemberMutationOptions(
  queryClient: QueryClient,
  projectId: string,
) {
  const key = projectKeys.members(projectId);
  return mutationOptions({
    mutationFn: (userId: string) =>
      projectRequest<void>(
        `/api/projects/${encodeURIComponent(projectId)}/members/${encodeURIComponent(userId)}`,
        { method: "DELETE" },
      ),
    onMutate: async (userId: string) => {
      await queryClient.cancelQueries({ queryKey: key });
      const before = queryClient.getQueryData<ProjectMemberList>(key);
      if (before)
        queryClient.setQueryData<ProjectMemberList>(key, {
          ...before,
          members: before.members.filter(
            (member: ProjectMember) => member.userId !== userId,
          ),
        });
      return { before };
    },
    onError: (_error, _userId, context) => {
      if (context?.before) queryClient.setQueryData(key, context.before);
    },
    onSettled: () =>
      inBackground(queryClient.invalidateQueries({ queryKey: key })),
  });
}
