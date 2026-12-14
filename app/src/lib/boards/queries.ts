import type {
  BoardAskRequest,
  BoardAskRun,
  BoardCommentRecord,
  BoardDetail,
  BoardDocument,
  BoardFlowStats,
  BoardSummary,
  BoardTemplateId,
  BoardVersionRecord,
} from "@openbot/shared/boards";
import type {
  TargetedEditPreset,
  TargetedEditRequest,
} from "@openbot/shared/targeted-edit";
import {
  type MutationOptions,
  type QueryClient,
  queryOptions,
} from "@tanstack/react-query";
import { tryClient } from "@/lib/client";

export class BoardApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly currentVersion?: number;

  constructor(
    message: string,
    status: number,
    code?: string,
    currentVersion?: number,
  ) {
    super(message);
    this.name = "BoardApiError";
    this.status = status;
    this.code = code;
    this.currentVersion = currentVersion;
  }
}

async function readBoardJson<T>(response: Response): Promise<T> {
  const payload = (await response.json().catch(() => null)) as {
    error?: string;
    code?: string;
    currentVersion?: number;
  } | null;
  if (!response.ok) {
    throw new BoardApiError(
      payload?.error ?? `Request failed (${response.status}).`,
      response.status,
      payload?.code,
      payload?.currentVersion,
    );
  }
  return payload as T;
}

export function boardListQueryOptions(projectId: string) {
  return queryOptions({
    queryKey: ["boards", "list", projectId] as const,
    queryFn: async () => {
      const response = await tryClient(
        `/api/boards?projectId=${encodeURIComponent(projectId)}`,
        { fallback: "Couldn't load this project's boards." },
      );
      const data = await readBoardJson<{ boards: BoardSummary[] }>(response);
      return data.boards;
    },
    enabled: Boolean(projectId),
  });
}

export function boardDetailQueryOptions(boardId: string) {
  return queryOptions({
    queryKey: ["boards", "detail", boardId] as const,
    queryFn: async () => {
      const response = await tryClient(
        `/api/boards/${encodeURIComponent(boardId)}`,
        { fallback: "Couldn't load this board." },
      );
      const data = await readBoardJson<{ board: BoardDetail }>(response);
      return data.board;
    },
    enabled: Boolean(boardId),
  });
}

export function boardVersionsQueryOptions(boardId: string) {
  return queryOptions({
    queryKey: ["boards", "versions", boardId] as const,
    queryFn: async () => {
      const response = await tryClient(
        `/api/boards/${encodeURIComponent(boardId)}/versions`,
        { fallback: "Couldn't load this board's versions." },
      );
      const data = await readBoardJson<{ versions: BoardVersionRecord[] }>(
        response,
      );
      return data.versions;
    },
    enabled: Boolean(boardId),
  });
}

export function createBoardMutationOptions(queryClient: QueryClient) {
  return {
    mutationFn: async (input: {
      projectId: string;
      title: string;
      templateId?: BoardTemplateId;
      locale?: "pt-BR" | "en";
      document?: BoardDocument;
    }) => {
      const response = await tryClient("/api/boards", {
        method: "POST",
        body: input,
      });
      return readBoardJson<{ board: BoardDetail; version: BoardVersionRecord }>(
        response,
      );
    },
    onSuccess: (data, variables) => {
      void queryClient.invalidateQueries({
        queryKey: ["boards", "list", variables.projectId],
      });
      queryClient.setQueryData(["boards", "detail", data.board.id], data.board);
    },
  } satisfies MutationOptions<
    { board: BoardDetail; version: BoardVersionRecord },
    BoardApiError,
    {
      projectId: string;
      title: string;
      templateId?: BoardTemplateId;
      locale?: "pt-BR" | "en";
      document?: BoardDocument;
    }
  >;
}

export function saveBoardMutationOptions(
  queryClient: QueryClient,
  boardId: string,
) {
  return {
    mutationFn: async (input: {
      expectedVersion: number;
      document: BoardDocument;
      title?: string;
      reason?: string;
    }) => {
      const response = await tryClient(
        `/api/boards/${encodeURIComponent(boardId)}`,
        { method: "PUT", body: input },
      );
      return readBoardJson<{ board: BoardDetail; version: BoardVersionRecord }>(
        response,
      );
    },
    onSuccess: (data) => {
      queryClient.setQueryData(["boards", "detail", boardId], data.board);
      void queryClient.invalidateQueries({
        queryKey: ["boards", "versions", boardId],
      });
    },
  } satisfies MutationOptions<
    { board: BoardDetail; version: BoardVersionRecord },
    BoardApiError,
    {
      expectedVersion: number;
      document: BoardDocument;
      title?: string;
      reason?: string;
    }
  >;
}

export function restoreBoardVersionMutationOptions(
  queryClient: QueryClient,
  boardId: string,
) {
  return {
    mutationFn: async (version: number) => {
      const response = await tryClient(
        `/api/boards/${encodeURIComponent(boardId)}/restore`,
        { method: "POST", body: { version } },
      );
      return readBoardJson<{ board: BoardDetail; version: BoardVersionRecord }>(
        response,
      );
    },
    onSuccess: (data) => {
      queryClient.setQueryData(["boards", "detail", boardId], data.board);
      void queryClient.invalidateQueries({
        queryKey: ["boards", "versions", boardId],
      });
    },
  } satisfies MutationOptions<
    { board: BoardDetail; version: BoardVersionRecord },
    BoardApiError,
    number
  >;
}

export function addBoardCommentMutationOptions(
  queryClient: QueryClient,
  boardId: string,
) {
  return {
    mutationFn: async (input: {
      nodeId: string;
      text: string;
      preset?: TargetedEditPreset;
      parentId?: string | null;
      /** The agent called by name in the text, who answers in the same conversation. */
      agentId?: string;
    }) => {
      const response = await tryClient(
        `/api/boards/${encodeURIComponent(boardId)}/comments`,
        { method: "POST", body: input },
      );
      return readBoardJson<{
        comment: BoardCommentRecord;
        agentReply?: BoardCommentRecord;
        /** The comment was saved, but the agent could not answer. */
        agentFailed?: boolean;
        targetedEdit: TargetedEditRequest;
        prompt: string;
      }>(response);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["boards", "detail", boardId],
      });
    },
  };
}

/** Q3: Resolve or reopen a comment thread on a board node. */
export function resolveBoardCommentMutationOptions(
  queryClient: QueryClient,
  boardId: string,
) {
  return {
    mutationFn: async (input: { commentId: string; resolved: boolean }) => {
      const response = await tryClient(
        `/api/boards/${encodeURIComponent(boardId)}/comments/${encodeURIComponent(input.commentId)}`,
        { method: "PATCH", body: { resolved: input.resolved } },
      );
      return readBoardJson<{ comment: BoardCommentRecord }>(response);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["boards", "detail", boardId],
      });
    },
  };
}

/** Q1 + Q6: Ask an agent to act on the board or on selected nodes. */
export async function askBoardAgent(
  boardId: string,
  input: BoardAskRequest,
): Promise<{ run: BoardAskRun; prompt: string }> {
  const response = await tryClient(
    `/api/boards/${encodeURIComponent(boardId)}/ask`,
    { method: "POST", body: input },
  );
  return readBoardJson<{ run: BoardAskRun; prompt: string }>(response);
}

/** Q1: Stop an active agent run on the board. */
export async function stopBoardAgentRun(
  boardId: string,
  runId: string,
): Promise<{ run: BoardAskRun }> {
  const response = await tryClient(
    `/api/boards/${encodeURIComponent(boardId)}/runs/${encodeURIComponent(runId)}/stop`,
    { method: "POST" },
  );
  return readBoardJson<{ run: BoardAskRun }>(response);
}

/** Q5: Query flow automation stats (runsToday, runsWithAiToday, lastRun) for a board. */
export function boardFlowStatsQueryOptions(boardId: string) {
  return queryOptions({
    queryKey: ["boards", "flow", boardId] as const,
    queryFn: async () => {
      const response = await tryClient(
        `/api/boards/${encodeURIComponent(boardId)}/flow`,
        { fallback: "Não foi possível carregar o status do fluxo." },
      );
      const data = await readBoardJson<{ flow: BoardFlowStats }>(response);
      return data.flow;
    },
    enabled: Boolean(boardId),
  });
}

/** Q5: "Executar etapa" — run only the selected single flow node. */
export async function runBoardFlowStep(
  boardId: string,
  nodeId: string,
): Promise<{
  result: {
    nodeId: string;
    actionKind: string;
    summary: string;
    tokensUsed: number;
  };
}> {
  const response = await tryClient(
    `/api/boards/${encodeURIComponent(boardId)}/flow/nodes/${encodeURIComponent(nodeId)}/run`,
    { method: "POST", body: {} },
  );
  return readBoardJson(response);
}
