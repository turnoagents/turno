import { queryOptions } from "@tanstack/react-query";
import type { ChannelSummary } from "@/lib/channels/queries";
import { tryClient } from "@/lib/client";

export const PROJECT_ICONS = [
  "folder",
  "briefcase",
  "home",
  "lightbulb",
  "rocket",
  "palette",
  "flask",
  "book",
  "sprout",
  "star",
  "wrench",
] as const;

export type ProjectIcon = (typeof PROJECT_ICONS)[number];

export type ProjectOwner = {
  id: string;
  name: string;
};

export type ProjectSummary = {
  id: string;
  name: string;
  icon: ProjectIcon | null;
  description: string;
  owner: ProjectOwner | null;
  agentCount: number;
  channelCount: number;
  fileCount: number;
  lastActivityAt: string | null;
  canManage: boolean;
};

export type ProjectAgent = {
  id: string;
  name: string;
  title: string;
  avatarSeed: string;
  avatarImageUrl: string | null;
};

export type ProjectDetail = ProjectSummary & {
  instructions: string;
  agents: ProjectAgent[];
};

export type ProjectFile = {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: string;
  channelId: string;
  channelName: string;
  uploadedBy: ProjectOwner | null;
};

export type ProjectChannelPage = {
  channels: ChannelSummary[];
  nextCursor: string | null;
};

export type ProjectFilePage = {
  files: ProjectFile[];
  nextCursor: string | null;
};

export class ProjectRequestError extends Error {
  readonly status: number;
  readonly code: string | null;

  constructor(status: number, message: string, code: string | null = null) {
    super(message);
    this.name = "ProjectRequestError";
    this.status = status;
    this.code = code;
  }
}

async function projectRequest<T>(
  path: string,
  options: { method?: string; body?: unknown } = {},
): Promise<T> {
  const response = await tryClient(path, options);
  if (response.ok) {
    if (response.status === 204) return undefined as T;
    return (await response.json()) as T;
  }
  const body = (await response.json().catch(() => null)) as {
    error?: string;
  } | null;
  throw new ProjectRequestError(
    response.status,
    body?.error ?? "That request failed.",
    body?.error ?? null,
  );
}

export type ProjectMember = {
  userId: string;
  role: "owner" | "member";
  name: string;
  email: string | null;
  addedAt: string;
};

export type MemberCandidate = {
  id: string;
  name: string;
  email: string;
  image: string | null;
};

export type ProjectMemberList = {
  members: ProjectMember[];
  canManage: boolean;
};

export const projectKeys = {
  all: ["projects"] as const,
  candidates: (projectId: string, search: string) =>
    ["projects", "member-candidates", projectId, search] as const,
  members: (projectId: string) => ["projects", "members", projectId] as const,
  list: () => ["projects", "list"] as const,
  detail: (projectId: string) => ["projects", "detail", projectId] as const,
  channels: (projectId: string) => ["projects", "channels", projectId] as const,
  files: (projectId: string) => ["projects", "files", projectId] as const,
};

/** A 404/403 answer is an answer, not a transient failure, so it is not retried. */
function retryProject(failureCount: number, error: unknown): boolean {
  return (
    !(
      error instanceof ProjectRequestError &&
      error.status >= 400 &&
      error.status < 500
    ) && failureCount < 2
  );
}

export function projectListQueryOptions() {
  return queryOptions({
    queryKey: projectKeys.list(),
    queryFn: async (): Promise<ProjectSummary[]> => {
      try {
        const page = await projectRequest<{ projects: ProjectSummary[] }>(
          "/api/projects",
        );
        return page.projects;
      } catch (error) {
        // Before the server lands, a missing route is the normal state: an empty list, not an
        // error screen. A 404 from the projects route itself is indistinguishable here.
        if (error instanceof ProjectRequestError && error.status === 404)
          return [];
        throw error;
      }
    },
    retry: retryProject,
  });
}

export function projectDetailQueryOptions(projectId: string) {
  return queryOptions({
    queryKey: projectKeys.detail(projectId),
    queryFn: async (): Promise<ProjectDetail> => {
      const body = await projectRequest<{ project: ProjectDetail }>(
        `/api/projects/${encodeURIComponent(projectId)}`,
      );
      return body.project;
    },
    retry: retryProject,
  });
}

export function projectChannelsQueryOptions(projectId: string) {
  return queryOptions({
    queryKey: projectKeys.channels(projectId),
    queryFn: () =>
      projectRequest<ProjectChannelPage>(
        `/api/projects/${encodeURIComponent(projectId)}/channels?limit=50`,
      ),
    retry: retryProject,
  });
}

export function projectFilesQueryOptions(projectId: string) {
  return queryOptions({
    queryKey: projectKeys.files(projectId),
    queryFn: () =>
      projectRequest<ProjectFilePage>(
        `/api/projects/${encodeURIComponent(projectId)}/files?limit=50`,
      ),
    retry: retryProject,
  });
}

/** Who can open this project: the owner and the people the owner added. */
export function projectMembersQueryOptions(projectId: string) {
  return queryOptions({
    queryKey: projectKeys.members(projectId),
    queryFn: () =>
      projectRequest<ProjectMemberList>(
        `/api/projects/${encodeURIComponent(projectId)}/members`,
      ),
    retry: retryProject,
  });
}

/**
 * Who the owner can add: active people in the workspace who are not members yet, at most 20.
 * A route of the project, so an owner who is not an administrator can use it too.
 */
export function projectMemberCandidatesQueryOptions(
  projectId: string,
  search: string,
) {
  const query = search ? `?search=${encodeURIComponent(search)}` : "";
  return queryOptions({
    queryKey: projectKeys.candidates(projectId, search),
    queryFn: async () =>
      (
        await projectRequest<{ candidates: MemberCandidate[] }>(
          `/api/projects/${encodeURIComponent(projectId)}/member-candidates${query}`,
        )
      ).candidates,
    retry: retryProject,
  });
}

/** The person's conversations, for the "add a conversation" picker on a project. */
export function projectChannelChoicesQueryOptions() {
  return queryOptions({
    queryKey: ["projects", "channel-choices"] as const,
    queryFn: () =>
      projectRequest<{ channels: ChannelSummary[] }>("/api/channels?limit=50"),
    retry: retryProject,
  });
}

export { projectRequest };
