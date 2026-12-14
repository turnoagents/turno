import type {
  AddBoardCommentResponse,
  ApproveBoardItemResponse,
  BoardDeliveriesResponse,
  BoardDeliveryItem,
  BoardEventAttachment,
  BoardFailureMessage,
  BoardFailureReason,
  BoardItemActivityPage,
  BoardItemEvent,
  BoardItemEventKind,
  BoardSubtask,
  BoardSubtasksResponse,
  RequestBoardChangesResponse,
  UploadBoardAttachmentResponse,
} from "@openbot/shared/board-stage2";
import {
  mutationOptions,
  type QueryClient,
  queryOptions,
} from "@tanstack/react-query";
import { taskKeys } from "@/lib/tasks/queries";
import { type BoardCard, cardKeys } from "./cards";
import { boardRequest } from "./queries";

export type {
  AddBoardCommentResponse,
  ApproveBoardItemResponse,
  BoardDeliveriesResponse,
  BoardDeliveryItem,
  BoardEventAttachment,
  BoardFailureMessage,
  BoardFailureReason,
  BoardItemActivityPage,
  BoardItemEvent,
  BoardItemEventKind,
  BoardSubtask,
  BoardSubtasksResponse,
  RequestBoardChangesResponse,
  UploadBoardAttachmentResponse,
};

export const boardStage2Keys = {
  activity: (id: string, cursor?: string | null) =>
    ["tasks", "board", "item", id, "activity", cursor ?? null] as const,
  activityAll: (id: string) =>
    ["tasks", "board", "item", id, "activity"] as const,
  subtasks: (id: string) => ["tasks", "board", "item", id, "subtasks"] as const,
  deliveries: (id: string) =>
    ["tasks", "board", "item", id, "deliveries"] as const,
};

const itemPath = (id: string) => `/api/board/items/${encodeURIComponent(id)}`;

export function boardActivityQueryOptions(
  id: string,
  options: { cursor?: string | null; limit?: number } = {},
) {
  const params = new URLSearchParams();
  if (options.cursor) params.set("cursor", options.cursor);
  if (options.limit !== undefined) params.set("limit", String(options.limit));
  const qs = params.toString();
  return queryOptions({
    queryKey: boardStage2Keys.activity(id, options.cursor),
    queryFn: () =>
      boardRequest<BoardItemActivityPage>(
        `${itemPath(id)}/activity${qs ? `?${qs}` : ""}`,
        { fallback: "Couldn't load the task activity. Try again." },
      ),
  });
}

/** The pages a panel reads at most: a thousand lines is past what anybody scrolls in a column. */
const MAX_TIMELINE_PAGES = 10;

/** The whole timeline, oldest first: the panel ends at the latest line, so it needs every page. */
export function boardTimelineQueryOptions(id: string) {
  return queryOptions({
    queryKey: boardStage2Keys.activityAll(id),
    queryFn: async () => {
      const events: BoardItemEvent[] = [];
      let cursor: string | null = null;
      let canAskAgent = false;
      for (let page = 0; page < MAX_TIMELINE_PAGES; page += 1) {
        const query = new URLSearchParams({ limit: "100" });
        if (cursor) query.set("cursor", cursor);
        const answered: BoardItemActivityPage = await boardRequest(
          `${itemPath(id)}/activity?${query}`,
          { fallback: "Couldn't load the task activity. Try again." },
        );
        events.push(...answered.events);
        canAskAgent = answered.canAskAgent;
        cursor = answered.nextCursor;
        if (!answered.hasMore || !cursor) break;
      }
      return { events, canAskAgent };
    },
  });
}

export function boardSubtasksQueryOptions(id: string) {
  return queryOptions({
    queryKey: boardStage2Keys.subtasks(id),
    queryFn: () =>
      boardRequest<BoardSubtasksResponse>(`${itemPath(id)}/subtasks`, {
        fallback: "Couldn't load the task plan. Try again.",
      }),
  });
}

export function boardDeliveriesQueryOptions(id: string) {
  return queryOptions({
    queryKey: boardStage2Keys.deliveries(id),
    queryFn: () =>
      boardRequest<BoardDeliveriesResponse>(`${itemPath(id)}/deliveries`, {
        fallback: "Couldn't load the delivered files. Try again.",
      }),
  });
}

function invalidateStage2(queryClient: QueryClient, id: string) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: cardKeys.all }),
    queryClient.invalidateQueries({ queryKey: taskKeys.all }),
    queryClient.invalidateQueries({
      queryKey: boardStage2Keys.activityAll(id),
    }),
    queryClient.invalidateQueries({ queryKey: boardStage2Keys.subtasks(id) }),
    queryClient.invalidateQueries({ queryKey: boardStage2Keys.deliveries(id) }),
  ]);
}

/** Uploads a file to attach to a board task comment or change request. */
async function uploadBoardAttachment(
  id: string,
  file: File,
): Promise<BoardEventAttachment> {
  const form = new FormData();
  form.set("file", file);
  const response = await fetch(`${itemPath(id)}/attachments`, {
    method: "POST",
    credentials: "include",
    body: form,
  });
  const payload = (await response.json().catch(() => null)) as
    | (UploadBoardAttachmentResponse & { error?: string })
    | { error?: string }
    | null;
  if (!response.ok || !payload || !("attachment" in payload)) {
    throw new Error(payload?.error ?? "Couldn't upload that file. Try again.");
  }
  return payload.attachment;
}

async function resolveCommentAttachmentIds(
  id: string,
  attachmentIds?: string[],
  files?: File[],
): Promise<string[]> {
  const ids = [...(attachmentIds ?? [])];
  if (files && files.length > 0) {
    for (const file of files) {
      const uploaded = await uploadBoardAttachment(id, file);
      ids.push(uploaded.id);
    }
  }
  return ids;
}

export const addBoardCommentMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: async ({
      id,
      bodyMd,
      attachmentIds,
      files,
    }: {
      id: string;
      bodyMd: string;
      attachmentIds?: string[];
      files?: File[];
    }) => {
      const ids = await resolveCommentAttachmentIds(id, attachmentIds, files);
      return boardRequest<AddBoardCommentResponse<BoardCard>>(
        `${itemPath(id)}/comments`,
        {
          method: "POST",
          body: {
            bodyMd,
            ...(ids.length > 0 ? { attachmentIds: ids } : {}),
          },
          fallback: "Couldn't post your comment. Try again.",
        },
      );
    },
    onSuccess: (_data, variables) =>
      invalidateStage2(queryClient, variables.id),
  });

export const approveBoardItemMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: (id: string) =>
      boardRequest<ApproveBoardItemResponse<BoardCard>>(
        `${itemPath(id)}/approve`,
        {
          method: "POST",
          fallback: "Couldn't approve this task. Try again.",
        },
      ),
    onSuccess: (_data, id) => invalidateStage2(queryClient, id),
  });

export const requestBoardChangesMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: async ({
      id,
      text,
      attachmentIds,
      files,
    }: {
      id: string;
      text: string;
      attachmentIds?: string[];
      files?: File[];
    }) => {
      const ids = await resolveCommentAttachmentIds(id, attachmentIds, files);
      return boardRequest<RequestBoardChangesResponse<BoardCard>>(
        `${itemPath(id)}/request-changes`,
        {
          method: "POST",
          body: {
            text,
            ...(ids.length > 0 ? { attachmentIds: ids } : {}),
          },
          fallback: "Couldn't request changes. Try again.",
        },
      );
    },
    onSuccess: (_data, variables) =>
      invalidateStage2(queryClient, variables.id),
  });
