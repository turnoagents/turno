import { queryOptions } from "@tanstack/react-query";
import { ClientError, type ClientOptions, client } from "@/lib/client";
import { type BotTask, taskListQueryOptions } from "@/lib/tasks/queries";
import { queryClient } from "@/query-client";

/*
 * The task board's Backlog: what a person or a Bot wants done, before it has a conversation. Starting
 * one turns it into a task (`taskId`), and the task then reads from the task list like any other.
 *
 * The contract is the server's (`/api/board`), built with its own tests. Until that route lands the
 * board still lists its tasks, and the Backlog is empty rather than an error.
 */

export type BoardPriority = "alta" | "media" | "baixa";

export type BoardItem = {
  id: string;
  title: string;
  bodyMd: string;
  /** Null is "Sem projeto". */
  projectId: string | null;
  priority: BoardPriority;
  /** Order inside the Backlog; dragging, or the menu's arrows, only changes this. */
  position: number;
  /** Who should do it. Within the project when there is one. */
  assigneeAgentId: string | null;
  createdByKind: "person" | "agent";
  createdById: string;
  /** Set once started; the item then reads as its task. */
  taskId: string | null;
  startedAt: string | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

/** A task on the board, with the project of its conversation. */
export type BoardTask = BotTask & { projectId: string | null };

export type BoardResponse = {
  backlog: BoardItem[];
  tasks: BoardTask[];
  /**
   * False while the server has no board route: the screen then shows today's task board alone, with
   * no Backlog column and no project filter.
   */
  backlogAvailable: boolean;
};

/** The board shares the task keys, so every task change also re-reads it. */
export const boardKeys = {
  all: ["tasks", "board"] as const,
  list: (project: string) => ["tasks", "board", "list", project] as const,
};

/** A board request answers with JSON; the refusal is a `ClientError` with the server's sentence. */
export async function boardRequest<T>(
  path: string,
  options?: ClientOptions,
): Promise<T> {
  const response = await client(path, options);
  // Delete answers 204 with no body: reading it as JSON throws (Safari: "The string did not match
  // the expected pattern"), the action looked failed and the board never refreshed (CEO 14/12).
  const text = response.status === 204 ? "" : await response.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

export function boardQueryOptions(project: string) {
  return queryOptions({
    queryKey: boardKeys.list(project),
    queryFn: async (): Promise<BoardResponse> => {
      const query =
        project === "all" ? "" : `?projectId=${encodeURIComponent(project)}`;
      // Before the board route lands, a missing route (or one that answers without its tasks) is the
      // normal state: the tasks still list, and the Backlog is empty rather than an error.
      const fromTaskList = async (): Promise<BoardResponse> => {
        const tasks: BotTask[] = await queryClient.fetchQuery(
          taskListQueryOptions(),
        );
        return {
          backlog: [],
          tasks: tasks.map((task) => ({ ...task, projectId: null })),
          backlogAvailable: false,
        };
      };
      try {
        const body = await boardRequest<Partial<BoardResponse>>(
          `/api/board${query}`,
          { fallback: "Couldn't load the board. Try again." },
        );
        if (!Array.isArray(body.tasks)) return fromTaskList();
        return {
          backlog: body.backlog ?? [],
          tasks: body.tasks,
          backlogAvailable: true,
        };
      } catch (error) {
        if (error instanceof ClientError && error.status === 404)
          return fromTaskList();
        throw error;
      }
    },
  });
}
