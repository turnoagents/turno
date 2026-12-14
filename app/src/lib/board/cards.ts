import {
  mutationOptions,
  type QueryClient,
  queryOptions,
} from "@tanstack/react-query";
import { ClientError } from "@/lib/client";
import type { TaskStatus } from "@/lib/tasks/queries";
import { taskKeys } from "@/lib/tasks/queries";
import { queryClient } from "@/query-client";
import {
  type BoardPriority,
  type BoardResponse,
  boardQueryOptions,
  boardRequest,
} from "./queries";

/*
 * The board as the CEO drew it (#229): one card, five columns, a person or an agent on it.
 *
 * The contract is the server's (`GET /api/board/cards`, `PATCH /api/board/items/:id`, `POST
 * /api/board/items/:id/move`, `GET /api/board/assignees`); see entregas/2026-11-16/229-iris/
 * contrato-servidor.md. Until those routes land the cards are built from what today's `/api/board`
 * answers, with the status read from the task and only agents as assignees, so the screen is the same
 * and the cut-over is the answer of one request. `source` says which it is.
 */

export const CARD_STATUSES = [
  "backlog",
  "todo",
  "in_progress",
  "in_review",
  "done",
] as const;
export type CardStatus = (typeof CARD_STATUSES)[number];

/** The five words the screen shows, as English keys the screen translates. */
export const STATUS_NAME: Record<CardStatus, string> = {
  backlog: "Backlog",
  todo: "To do",
  in_progress: "In progress",
  in_review: "In review",
  done: "Done",
};

export const CARD_PRIORITIES = [
  "urgente",
  "alta",
  "media",
  "baixa",
  "nenhuma",
] as const;
export type CardPriority = (typeof CARD_PRIORITIES)[number];

export const PRIORITY_NAME: Record<CardPriority, string> = {
  urgente: "Urgent",
  alta: "High priority",
  media: "Medium priority",
  baixa: "Low priority",
  nenhuma: "No priority",
};

/** Somebody a card can be given to. A person and an agent are told apart by `kind`, never by id. */
export type Assignee = {
  kind: "agent" | "person";
  id: string;
  name: string;
  imageUrl?: string | null;
  avatarSeed?: string | null;
};

export type BoardCard = {
  id: string;
  /** The readable id, `TUR-<n>`; the server calls it `code`. */
  code: string;
  /**
   * Whether everybody in the company sees it. Only `false` is a private card; the field is missing
   * until the server sends it, and missing means shared.
   */
  shared?: boolean;
  title: string;
  bodyMd: string;
  status: CardStatus;
  priority: CardPriority;
  assignee: Assignee | null;
  /** Plain words, no colour: the guide takes no new colours for them. */
  labels: string[];
  /** A day, `YYYY-MM-DD`. */
  dueOn: string | null;
  /** Points. */
  estimate: number | null;
  commentCount: number;
  projectId: string | null;
  /** The conversation this card became, once somebody started it. */
  taskId: string | null;
  /** What that conversation is doing now, for the amber or blue signal; null without one. */
  taskStatus: TaskStatus | null;
  position: number;
  createdAt: string;
  updatedAt: string;
};

export type BoardCards = {
  cards: BoardCard[];
  assignees: Assignee[];
  labels: string[];
  /** `server` is the new route; `derived` is built from today's board; `example` is test data. */
  source: "server" | "derived" | "example";
};

export const cardKeys = {
  all: ["tasks", "board", "cards"] as const,
  list: (project: string) => ["tasks", "board", "cards", project] as const,
};

/** Which status a task's own reading puts a started card in (the server does the same on its side). */
export function statusOfTask(status: TaskStatus): CardStatus {
  if (status === "resolved") return "done";
  if (status === "ready_for_review") return "in_review";
  return "in_progress";
}

/**
 * Whether the card waits on the person: the agent stopped to ask, or it finished and somebody has to
 * look. The card, the filter and its count all say the same thing (Figma 143:42587).
 */
export function waitsForYou(
  card: Pick<BoardCard, "status" | "taskStatus">,
): boolean {
  return (
    card.taskStatus === "needs_input" ||
    (card.status === "in_review" && card.taskStatus === "ready_for_review")
  );
}

const PRIORITY_FROM_OLD: Record<BoardPriority, CardPriority> = {
  alta: "alta",
  media: "media",
  baixa: "baixa",
};

export function cardsQueryOptions(
  project: string,
  agents: { id: string; name: string }[],
) {
  return queryOptions({
    queryKey: [...cardKeys.list(project), agents.length],
    queryFn: async (): Promise<BoardCards> => {
      const query =
        project === "all" ? "" : `?project=${encodeURIComponent(project)}`;
      try {
        const body = await boardRequest<{
          cards?: BoardCard[];
          example?: boolean;
        }>(`/api/board/cards${query}`, {
          fallback: "Couldn't load the board. Try again.",
        });
        if (Array.isArray(body.cards)) {
          // The people and the labels have their own routes; a failure there leaves the board up.
          const [assignees, labels] = await Promise.all([
            boardRequest<{ assignees?: Assignee[] }>("/api/board/assignees", {
              fallback: "Couldn't load the board. Try again.",
            }).catch(() => ({ assignees: [] as Assignee[] })),
            boardRequest<{ labels?: string[] }>("/api/board/labels", {
              fallback: "Couldn't load the board. Try again.",
            }).catch(() => ({ labels: [] as string[] })),
          ]);
          return {
            cards: body.cards,
            assignees: assignees.assignees ?? [],
            labels: labels.labels ?? [],
            source: body.example ? "example" : "server",
          };
        }
      } catch (error) {
        if (!(error instanceof ClientError && error.status === 404))
          throw error;
      }
      return derive(
        await queryClient.fetchQuery(boardQueryOptions(project)),
        agents,
      );
    },
  });
}

/** Today's board, seen as cards: the Backlog is `backlog`, a task is placed by its own status. */
function derive(
  board: BoardResponse | undefined,
  agents: { id: string; name: string }[],
): BoardCards {
  const named = (id: string | null): Assignee | null => {
    if (!id) return null;
    const agent = agents.find((candidate) => candidate.id === id);
    return agent ? { kind: "agent", id, name: agent.name } : null;
  };
  const items = board?.backlog ?? [];
  const tasks = board?.tasks ?? [];
  const all = [
    ...items.map((item) => ({ at: item.createdAt, item, task: null })),
    ...tasks.map((task) => ({ at: task.createdAt, item: null, task })),
  ].sort((a, b) => a.at.localeCompare(b.at));
  const cards: BoardCard[] = all.map(({ item, task }, index) => {
    const code = `TUR-${index + 1}`;
    if (item)
      return {
        id: item.id,
        code,
        title: item.title,
        bodyMd: item.bodyMd,
        status: "backlog",
        priority: PRIORITY_FROM_OLD[item.priority] ?? "media",
        assignee: named(item.assigneeAgentId),
        labels: [],
        dueOn: null,
        estimate: null,
        commentCount: 0,
        projectId: item.projectId,
        taskId: null,
        taskStatus: null,
        position: item.position,
        createdAt: item.createdAt,
        updatedAt: item.updatedAt,
      };
    const started = task as NonNullable<typeof task>;
    return {
      id: started.id,
      code,
      title: started.title,
      bodyMd: started.why ?? "",
      status: statusOfTask(started.status),
      priority: "nenhuma",
      assignee: named(started.agentId),
      labels: [],
      dueOn: null,
      estimate: null,
      commentCount: 0,
      projectId: started.projectId,
      taskId: started.id,
      taskStatus: started.status,
      position: index,
      createdAt: started.createdAt,
      updatedAt: started.updatedAt,
    };
  });
  return {
    cards,
    assignees: agents.map((agent) => ({
      kind: "agent",
      id: agent.id,
      name: agent.name,
    })),
    labels: [],
    source: "derived",
  };
}

function invalidate(queryClient: QueryClient) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: cardKeys.all }),
    queryClient.invalidateQueries({ queryKey: taskKeys.all }),
  ]);
}

export type CardFields = Partial<
  Pick<
    BoardCard,
    | "title"
    | "bodyMd"
    | "status"
    | "priority"
    | "labels"
    | "dueOn"
    | "estimate"
    | "projectId"
  >
> & { assignee?: Pick<Assignee, "kind" | "id"> | null };

const itemPath = (id: string) => `/api/board/items/${encodeURIComponent(id)}`;

export const updateCardMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: ({ id, assignee, ...fields }: { id: string } & CardFields) =>
      boardRequest<BoardCard>(itemPath(id), {
        method: "PATCH",
        // The server takes the assignee as two fields, and null for both is "no one".
        body: {
          ...fields,
          ...(assignee === undefined
            ? {}
            : {
                assigneeKind: assignee ? assignee.kind : null,
                assigneeId: assignee ? assignee.id : null,
              }),
        },
        fallback: "Couldn't save this task. Try again.",
      }),
    onSuccess: () => invalidate(queryClient),
  });

/** A drag: to another column, and/or to another assignee's row, beside a neighbour. */
export const moveCardMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: ({
      id,
      ...move
    }: {
      id: string;
      status?: CardStatus;
      assignee?: Pick<Assignee, "kind" | "id"> | null;
      beforeId?: string | null;
    }) =>
      boardRequest<BoardCard>(`${itemPath(id)}/move`, {
        method: "POST",
        body: move,
        fallback: "Couldn't move this task. Try again.",
      }),
    onSuccess: () => invalidate(queryClient),
  });

export const createCardMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: (input: {
      title: string;
      status: CardStatus;
      projectId: string | null;
      assignee?: Pick<Assignee, "kind" | "id"> | null;
    }) =>
      boardRequest<BoardCard>("/api/board/items", {
        method: "POST",
        body: input,
        fallback: "Couldn't add the task. Try again.",
      }),
    onSuccess: () => invalidate(queryClient),
  });

/** Starting a card puts its assigned agent to work on it and makes the task that follows. */
export const startCardMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: (id: string) =>
      boardRequest<{ taskId?: string; channelId?: string }>(
        `${itemPath(id)}/start`,
        {
          method: "POST",
          fallback: "Couldn't start this task. Try again.",
        },
      ),
    onSuccess: () => invalidate(queryClient),
  });

export const archiveCardMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: (id: string) =>
      boardRequest<unknown>(`${itemPath(id)}/archive`, {
        method: "POST",
        fallback: "Couldn't archive this task. Try again.",
      }),
    onSuccess: () => invalidate(queryClient),
  });

export const deleteCardMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: (id: string) =>
      boardRequest<unknown>(itemPath(id), {
        method: "DELETE",
        fallback: "Couldn't delete this task. Try again.",
      }),
    onSuccess: () => invalidate(queryClient),
  });

/** A card can be started when an agent has it and no conversation has been made from it yet. */
export function canStart(card: BoardCard): boolean {
  return (
    card.assignee?.kind === "agent" &&
    card.taskId === null &&
    (card.status === "backlog" || card.status === "todo")
  );
}

export * from "./stage2";
