/**
 * Pure state-merging, counting, and transcript-extraction helpers for Hermes `todo_list` and
 * Claude Code `TodoWrite` (#787, #703).
 *
 * Schema reference: NousResearch/hermes-agent `tools/todo_tool.py` (MIT):
 *   `todos: [{ id, content, status: "pending" | "in_progress" | "completed" | "cancelled", parent? }]`
 *   `merge: boolean` (true = update only the sent ids; false/omitted = replace the whole list).
 */

export type TodoStatus = "pending" | "in_progress" | "completed" | "cancelled";

export type TodoEntry = {
  id?: string;
  content?: string;
  status?: TodoStatus;
  activeForm?: string;
  parent?: string;
};

export type TodoCallPayload = {
  todos?: readonly TodoEntry[];
  merge?: boolean;
};

const VALID_STATUSES = new Set<string>([
  "pending",
  "in_progress",
  "completed",
  "cancelled",
]);

export function normalizeTodoStatus(status: unknown): TodoStatus {
  if (typeof status !== "string") return "pending";
  const normalized = status.trim().toLowerCase();
  return VALID_STATUSES.has(normalized)
    ? (normalized as TodoStatus)
    : "pending";
}

function normalizeTodoEntry(
  item: TodoEntry,
  defaultStatus: boolean,
): TodoEntry {
  return {
    ...(item.id !== undefined ? { id: item.id } : {}),
    ...(item.content !== undefined ? { content: item.content } : {}),
    ...(item.activeForm !== undefined ? { activeForm: item.activeForm } : {}),
    ...(item.parent !== undefined ? { parent: item.parent } : {}),
    ...(item.status !== undefined
      ? { status: normalizeTodoStatus(item.status) }
      : defaultStatus
        ? { status: "pending" as const }
        : {}),
  };
}

/**
 * Merges a sequence of `todo_list` / `TodoWrite` calls from the same conversation into one current
 * list.
 * - Calls without a `todos` array (Hermes read-only `todo_list({})` or incomplete streaming args)
 *   leave the current list unchanged.
 * - `merge: true` updates matching entries by `id` in place and appends unseen entries.
 * - `merge: false` (or omitted) replaces the list, deduplicating duplicate `id`s by keeping the
 *   last occurrence (matching Hermes `_dedupe_by_id`).
 */
export function mergeTodoCalls(calls: readonly TodoCallPayload[]): TodoEntry[] {
  let current: TodoEntry[] = [];
  for (const call of calls) {
    if (!Array.isArray(call.todos)) continue;
    const incoming = call.todos;
    if (call.merge === true) {
      const next = current.map((item) => ({ ...item }));
      const indexById = new Map<string, number>();
      next.forEach((item, index) => {
        if (typeof item.id === "string" && item.id.trim()) {
          indexById.set(item.id, index);
        }
      });
      for (const patch of incoming) {
        if (!patch || typeof patch !== "object") continue;
        const normalized = normalizeTodoEntry(patch, false);
        const existingIndex =
          typeof patch.id === "string" && patch.id.trim()
            ? indexById.get(patch.id)
            : undefined;
        if (existingIndex !== undefined) {
          next[existingIndex] = {
            ...next[existingIndex],
            ...normalized,
          };
        } else {
          if (typeof patch.id === "string" && patch.id.trim()) {
            indexById.set(patch.id, next.length);
          }
          next.push({
            ...normalized,
            status: normalizeTodoStatus(patch.status),
          });
        }
      }
      current = next;
    } else {
      const next: TodoEntry[] = [];
      const indexById = new Map<string, number>();
      for (const item of incoming) {
        if (!item || typeof item !== "object") continue;
        const normalized = normalizeTodoEntry(item, true);
        const idKey =
          typeof normalized.id === "string" && normalized.id.trim()
            ? normalized.id
            : undefined;
        if (idKey !== undefined && indexById.has(idKey)) {
          next[indexById.get(idKey)!] = normalized;
        } else {
          if (idKey !== undefined) indexById.set(idKey, next.length);
          next.push(normalized);
        }
      }
      current = next;
    }
  }
  return current;
}

/**
 * Computes progress counts for `TodoCard` and board subtasks.
 * Entries with `status === "cancelled"` are rendered struck-through and excluded from both `done`
 * and `total`.
 */
export function todoCounts(todos: readonly TodoEntry[]): {
  done: number;
  total: number;
  hasInProgress: boolean;
  allDone: boolean;
} {
  let done = 0;
  let total = 0;
  let hasInProgress = false;
  for (const todo of todos) {
    const status = normalizeTodoStatus(todo.status);
    if (status === "cancelled") continue;
    total += 1;
    if (status === "completed") done += 1;
    if (status === "in_progress") hasInProgress = true;
  }
  return {
    done,
    total,
    hasInProgress,
    allDone: total > 0 && done === total,
  };
}

/**
 * Default expanded/collapsed state of `TodoCard`:
 * open while any step is in progress (or not yet finished), collapsed once everything is done.
 */
export function todoCardDefaultOpen(todos: readonly TodoEntry[]): boolean {
  const { hasInProgress, allDone } = todoCounts(todos);
  if (hasInProgress) return true;
  if (allDone) return false;
  return true;
}

export const TODO_LIST_TOOL = "todo_list";
export const TODO_WRITE_TOOL = "TodoWrite";

export function isTodoToolName(name: unknown): boolean {
  if (typeof name !== "string") return false;
  return (
    name === TODO_LIST_TOOL ||
    name === TODO_WRITE_TOOL ||
    name.endsWith(`__${TODO_LIST_TOOL}`)
  );
}

function parseTodoArguments(raw: unknown): TodoCallPayload {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as TodoCallPayload;
  }
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as TodoCallPayload;
      }
    } catch {
      return {};
    }
  }
  return {};
}

/**
 * Extracts the latest merged agent plan (`todo_list` / `TodoWrite`) from a conversation's message
 * list. Supports AG-UI `toolCalls`, OpenAI `tool_calls`, and Anthropic `tool_use` content blocks.
 */
export function extractSubtasksFromMessages(messages: readonly unknown[]): {
  subtasks: TodoEntry[];
  counts: ReturnType<typeof todoCounts>;
} {
  const payloads: TodoCallPayload[] = [];
  for (const entry of messages) {
    if (!entry || typeof entry !== "object") continue;
    const message = entry as {
      role?: unknown;
      toolCalls?: unknown;
      tool_calls?: unknown;
      content?: unknown;
    };
    if (message.role !== "assistant") continue;

    const toolCalls = Array.isArray(message.toolCalls)
      ? message.toolCalls
      : Array.isArray(message.tool_calls)
        ? message.tool_calls
        : [];
    for (const call of toolCalls) {
      if (!call || typeof call !== "object") continue;
      const fn = (
        call as { function?: { name?: unknown; arguments?: unknown } }
      ).function;
      if (fn && isTodoToolName(fn.name)) {
        payloads.push(parseTodoArguments(fn.arguments));
      }
    }

    if (Array.isArray(message.content)) {
      for (const part of message.content) {
        if (!part || typeof part !== "object") continue;
        const block = part as {
          type?: unknown;
          name?: unknown;
          input?: unknown;
        };
        if (block.type === "tool_use" && isTodoToolName(block.name)) {
          payloads.push(parseTodoArguments(block.input));
        }
      }
    }
  }
  const subtasks = mergeTodoCalls(payloads);
  return { subtasks, counts: todoCounts(subtasks) };
}

type ToolLikeItem = {
  kind: string;
  toolCall?: {
    function: {
      name: string;
      arguments: string;
    };
  };
};

/**
 * Coalesces all `todo_list` tool calls within a single turn into one call positioned at the last
 * `todo_list` call, carrying the merged `todos` list (`merge: false`).
 */
export function coalesceTodoListCalls<T extends ToolLikeItem>(
  items: readonly T[],
): T[] {
  const todoIndices: number[] = [];
  const payloads: TodoCallPayload[] = [];
  items.forEach((item, index) => {
    if (item.kind === "tool" && isTodoToolName(item.toolCall?.function.name)) {
      todoIndices.push(index);
      payloads.push(parseTodoArguments(item.toolCall?.function.arguments));
    }
  });
  if (todoIndices.length <= 1) return [...items];

  const lastIndex = todoIndices[todoIndices.length - 1]!;
  const earlierIndices = new Set(todoIndices.slice(0, -1));
  const mergedTodos = mergeTodoCalls(payloads);

  const out: T[] = [];
  items.forEach((item, index) => {
    if (earlierIndices.has(index)) return;
    if (index === lastIndex && item.toolCall) {
      out.push({
        ...item,
        toolCall: {
          ...item.toolCall,
          function: {
            ...item.toolCall.function,
            arguments: JSON.stringify({ todos: mergedTodos, merge: false }),
          },
        },
      });
      return;
    }
    out.push(item);
  });
  return out;
}
