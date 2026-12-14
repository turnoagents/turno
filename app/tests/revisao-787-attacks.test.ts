/**
 * Sentinel review of #787 (task 29): the Hermes `todo_list` card.
 *
 * The delivery test covers the happy path. Hermes also allows a read call with no arguments,
 * normalises duplicate ids and status case, and keeps a `parent` for nested subtasks; these tests
 * check that the card follows the same rules.
 */
import { describe, expect, test } from "bun:test";
import {
  coalesceTodoListCalls,
  mergeTodoCalls,
  todoCounts,
} from "../src/lib/copilot/todo-list";

type Item = {
  id: string;
  kind: string;
  toolCall?: { function: { name: string; arguments: string } };
};

function todoCall(id: string, payload: unknown): Item {
  return {
    id,
    kind: "tool",
    toolCall: {
      function: { name: "todo_list", arguments: JSON.stringify(payload) },
    },
  };
}

function lastPayload(items: Item[]): { todos?: unknown[]; merge?: boolean } {
  const call = items[items.length - 1]?.toolCall;
  if (!call) throw new Error("no last tool call");
  return JSON.parse(call.function.arguments) as {
    todos?: unknown[];
    merge?: boolean;
  };
}

describe("#787 attacks", () => {
  test("a read call with no arguments (Hermes: 'call with no parameters to read') keeps the list", () => {
    const items = [
      todoCall("write", {
        todos: [
          { id: "1", content: "Passo 1", status: "completed" },
          { id: "2", content: "Passo 2", status: "in_progress" },
        ],
      }),
      todoCall("read", {}),
    ];
    const out = coalesceTodoListCalls(items);
    expect(lastPayload(out).todos).toHaveLength(2);
  });

  test("a last call whose arguments are still streaming does not wipe the list", () => {
    const write = todoCall("write", {
      todos: [
        { id: "1", content: "Passo 1", status: "completed" },
        { id: "2", content: "Passo 2", status: "pending" },
      ],
    });
    const partial = {
      id: "streaming",
      kind: "tool",
      toolCall: {
        function: {
          name: "todo_list",
          arguments: '{"todos":[{"id":"1","content":"Passo 1"',
        },
      },
    } satisfies Item;
    const out = coalesceTodoListCalls([write, partial]);
    expect(lastPayload(out).todos).toHaveLength(2);
  });

  test("duplicate ids in a replace call keep one entry, as Hermes does", () => {
    const merged = mergeTodoCalls([
      {
        merge: false,
        todos: [
          { id: "1", content: "Primeira", status: "pending" },
          { id: "1", content: "Segunda", status: "pending" },
        ],
      },
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0]?.content).toBe("Segunda");
  });

  test("status is case-insensitive, as Hermes normalises it", () => {
    const merged = mergeTodoCalls([
      {
        merge: false,
        todos: [
          { id: "1", content: "A", status: "Completed" as never },
          { id: "2", content: "B", status: "IN_PROGRESS" as never },
        ],
      },
    ]);
    expect(merged[0]?.status).toBe("completed");
    expect(merged[1]?.status).toBe("in_progress");
  });

  test("a nested subtask keeps its parent through a merge", () => {
    const merged = mergeTodoCalls([
      {
        merge: false,
        todos: [
          { id: "1", content: "Fase", status: "in_progress" },
          {
            id: "1.1",
            content: "Detalhe",
            status: "pending",
            parent: "1",
          } as never,
        ],
      },
    ]);
    expect((merged[1] as { parent?: string }).parent).toBe("1");
  });

  test("merge with an unknown id appends it, and merge with a known id updates in place", () => {
    const merged = mergeTodoCalls([
      {
        merge: false,
        todos: [{ id: "1", content: "A", status: "pending" }],
      },
      {
        merge: true,
        todos: [
          { id: "1", status: "completed" },
          { id: "2", content: "B", status: "pending" },
        ],
      },
    ]);
    expect(merged).toEqual([
      { id: "1", content: "A", status: "completed" },
      { id: "2", content: "B", status: "pending" },
    ]);
  });

  test("a list at Hermes' 256-item ceiling is counted correctly", () => {
    const todos = Array.from({ length: 256 }, (_, index) => ({
      id: String(index),
      content: `Passo ${index}`,
      status: index % 2 === 0 ? ("completed" as const) : ("pending" as const),
    }));
    expect(todoCounts(todos)).toEqual({
      done: 128,
      total: 256,
      hasInProgress: false,
      allDone: false,
    });
  });
});
