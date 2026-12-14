/**
 * Minimal client hook for Live Pages (#774 + Tarefa 50): route client, TanStack Query options,
 * and mutation helpers. Contains no UI components or styles.
 */

import type {
  PageAskResponse,
  PageCommentCreateResponse,
  PageDetail,
  PageEditAcceptResponse,
  PageEditProposalResponse,
  PageEditSelection,
  PageSaveToProjectRequest,
  PageSaveToProjectResponse,
  PageSummary,
  PageVersionRecord,
  ProjectCounts,
} from "@openbot/shared/pages";
import type { TargetedEditPreset } from "@openbot/shared/targeted-edit";
import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import { tryClient } from "@/lib/client";

export class PageRequestError extends Error {
  readonly status: number;
  readonly code: string | null;

  constructor(status: number, message: string, code: string | null = null) {
    super(message);
    this.name = "PageRequestError";
    this.status = status;
    this.code = code;
  }
}

export async function pageRequest<T>(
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
    code?: string;
  } | null;
  throw new PageRequestError(
    response.status,
    body?.error ?? "Falha ao carregar página viva.",
    body?.code ?? null,
  );
}

export const pageKeys = {
  all: ["pages"] as const,
  list: (projectId?: string) => ["pages", "list", projectId ?? "all"] as const,
  detail: (pageId: string) => ["pages", "detail", pageId] as const,
  versions: (pageId: string) => ["pages", "versions", pageId] as const,
};

function retryPage(failureCount: number, error: unknown): boolean {
  return (
    !(
      error instanceof PageRequestError &&
      error.status >= 400 &&
      error.status < 500
    ) && failureCount < 2
  );
}

export function pageListQueryOptions(projectId?: string) {
  const query = projectId ? `?projectId=${encodeURIComponent(projectId)}` : "";
  return queryOptions({
    queryKey: pageKeys.list(projectId),
    queryFn: async (): Promise<PageSummary[]> => {
      try {
        const res = await pageRequest<{ pages: PageSummary[] }>(
          `/api/pages${query}`,
        );
        return res.pages;
      } catch (error) {
        if (error instanceof PageRequestError && error.status === 404) {
          return [];
        }
        throw error;
      }
    },
    retry: retryPage,
  });
}

export function pageDetailQueryOptions(pageId: string) {
  return queryOptions({
    queryKey: pageKeys.detail(pageId),
    queryFn: async (): Promise<PageDetail> => {
      const res = await pageRequest<{ page: PageDetail }>(
        `/api/pages/${encodeURIComponent(pageId)}`,
      );
      return res.page;
    },
    retry: retryPage,
  });
}

/** The versions, newest first, a batch at a time: the server hands out 50 and says where it stopped. */
export function pageVersionsQueryOptions(pageId: string) {
  return infiniteQueryOptions({
    queryKey: pageKeys.versions(pageId),
    queryFn: ({ pageParam }) =>
      pageRequest<{
        versions: PageVersionRecord[];
        nextBefore?: number | null;
      }>(
        `/api/pages/${encodeURIComponent(pageId)}/versions${pageParam ? `?before=${pageParam}` : ""}`,
      ),
    initialPageParam: null as number | null,
    getNextPageParam: (last) => last.nextBefore ?? null,
    select: (data) => data.pages.flatMap((each) => each.versions),
    retry: retryPage,
  });
}

export async function createPage(input: {
  ownerScope: "project" | "business" | "draft";
  projectId?: string | null;
  channelId?: string | null;
  threadId?: string | null;
  title: string;
  document: import("@openbot/shared/pages").PageDocument;
  ownerAgentId?: string | null;
  reason?: string;
}): Promise<{ page: PageSummary; version: PageVersionRecord }> {
  return pageRequest<{ page: PageSummary; version: PageVersionRecord }>(
    "/api/pages",
    { method: "POST", body: input },
  );
}

export async function schedulePageRefresh(
  pageId: string,
  input: {
    cron: string;
    timezone?: string;
    agentId?: string;
    instruction?: string;
    title?: string;
  },
): Promise<{ refresh: import("@openbot/shared/pages").PageRefreshSchedule }> {
  return pageRequest<{
    refresh: import("@openbot/shared/pages").PageRefreshSchedule;
  }>(`/api/pages/${encodeURIComponent(pageId)}/schedule`, {
    method: "POST",
    body: input,
  });
}

export async function restorePageVersion(
  pageId: string,
  version: number,
): Promise<{ page: PageSummary; version: PageVersionRecord }> {
  return pageRequest<{ page: PageSummary; version: PageVersionRecord }>(
    `/api/pages/${encodeURIComponent(pageId)}/restore`,
    { method: "POST", body: { version } },
  );
}

export async function commentOnPageBlock(
  pageId: string,
  input: { blockId: string; text: string; preset?: TargetedEditPreset },
): Promise<PageCommentCreateResponse> {
  return pageRequest<PageCommentCreateResponse>(
    `/api/pages/${encodeURIComponent(pageId)}/comments`,
    { method: "POST", body: input },
  );
}

export async function askPageAgent(
  pageId: string,
  text: string,
): Promise<PageAskResponse> {
  return pageRequest<PageAskResponse>(
    `/api/pages/${encodeURIComponent(pageId)}/ask`,
    { method: "POST", body: { text } },
  );
}

/** P1: Propose a block edit preview without overwriting the page yet. */
export async function proposePageEdit(
  pageId: string,
  input: {
    blockId: string;
    instruction?: string;
    preset?: TargetedEditPreset;
    selection?: PageEditSelection;
  },
): Promise<PageEditProposalResponse> {
  return pageRequest<PageEditProposalResponse>(
    `/api/pages/${encodeURIComponent(pageId)}/edits`,
    { method: "POST", body: input },
  );
}

/** P1: Accept a pending edit proposal with optimistic concurrency (`expectedVersion`). */
export async function acceptPageEdit(
  pageId: string,
  editId: string,
  expectedVersion: number,
): Promise<PageEditAcceptResponse> {
  return pageRequest<PageEditAcceptResponse>(
    `/api/pages/${encodeURIComponent(pageId)}/edits/${encodeURIComponent(editId)}/accept`,
    { method: "POST", body: { expectedVersion } },
  );
}

/** P1: Discard a pending edit proposal. */
export async function discardPageEdit(
  pageId: string,
  editId: string,
): Promise<{ discarded: boolean }> {
  return pageRequest<{ discarded: boolean }>(
    `/api/pages/${encodeURIComponent(pageId)}/edits/${encodeURIComponent(editId)}/discard`,
    { method: "POST" },
  );
}

/** P2: Promote a draft page into a project, optionally wiring live task tracking. */
export async function saveDraftPage(
  pageId: string,
  input: PageSaveToProjectRequest,
): Promise<PageSaveToProjectResponse> {
  return pageRequest<PageSaveToProjectResponse>(
    `/api/pages/${encodeURIComponent(pageId)}/save`,
    { method: "POST", body: input },
  );
}

/** P4: Lightweight counts (`{ pages, boards }`) for a project sidebar/header. */
export function projectCountsQueryOptions(projectId: string) {
  return queryOptions({
    queryKey: ["projects", "counts", projectId] as const,
    queryFn: async (): Promise<ProjectCounts> => {
      return pageRequest<ProjectCounts>(
        `/api/projects/${encodeURIComponent(projectId)}/counts`,
      );
    },
    enabled: Boolean(projectId),
    retry: retryPage,
  });
}
