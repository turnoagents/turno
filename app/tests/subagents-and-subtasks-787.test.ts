/**
 * #787 — Subagents and Subtasks (`todo_list`) in chat.
 * Tests merge=true, merge=false, cancelled exclusion, counts, default open/collapsed state,
 * single-card coalescing at last call position, and pt-BR / en translations.
 */

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  coalesceTodoListCalls,
  mergeTodoCalls,
  todoCardDefaultOpen,
  todoCounts,
} from "../src/lib/copilot/todo-list";

const ptBR = JSON.parse(
  readFileSync(join(import.meta.dir, "../src/i18n/locales/pt-BR.json"), "utf8"),
) as Record<string, string>;

describe("#787 Subagents and Subtasks (todo_list)", () => {
  test("merges calls with merge: true by id and replaces when merge is false", () => {
    const merged = mergeTodoCalls([
      {
        merge: false,
        todos: [
          { id: "1", content: "Coletar dados", status: "in_progress" },
          { id: "2", content: "Gerar relatório", status: "pending" },
        ],
      },
      {
        merge: true,
        todos: [
          { id: "1", status: "completed" },
          { id: "2", status: "in_progress" },
          { id: "3", content: "Revisar números", status: "pending" },
        ],
      },
    ]);

    expect(merged).toEqual([
      { id: "1", content: "Coletar dados", status: "completed" },
      { id: "2", content: "Gerar relatório", status: "in_progress" },
      { id: "3", content: "Revisar números", status: "pending" },
    ]);

    const replaced = mergeTodoCalls([
      { merge: false, todos: merged },
      {
        merge: false,
        todos: [{ id: "a", content: "Plano novo", status: "pending" }],
      },
    ]);
    expect(replaced).toEqual([
      { id: "a", content: "Plano novo", status: "pending" },
    ]);
  });

  test("excludes cancelled entries from done/total counts and controls default open state", () => {
    const inProgress = [
      { id: "1", content: "Etapa 1", status: "completed" as const },
      { id: "2", content: "Etapa 2", status: "in_progress" as const },
      { id: "3", content: "Descartada", status: "cancelled" as const },
    ];
    expect(todoCounts(inProgress)).toEqual({
      done: 1,
      total: 2,
      hasInProgress: true,
      allDone: false,
    });
    expect(todoCardDefaultOpen(inProgress)).toBe(true);

    const finished = [
      { id: "1", content: "Etapa 1", status: "completed" as const },
      { id: "2", content: "Etapa 2", status: "completed" as const },
      { id: "3", content: "Descartada", status: "cancelled" as const },
    ];
    expect(todoCounts(finished)).toEqual({
      done: 2,
      total: 2,
      hasInProgress: false,
      allDone: true,
    });
    expect(todoCardDefaultOpen(finished)).toBe(false);
  });

  test("coalesces multiple todo_list calls in one run into one card at the last call position", () => {
    const items = [
      { kind: "text", id: "u1" },
      {
        kind: "tool",
        id: "t1",
        toolCall: {
          function: {
            name: "todo_list",
            arguments: JSON.stringify({
              merge: false,
              todos: [
                { id: "1", content: "Passo 1", status: "in_progress" },
                { id: "2", content: "Passo 2", status: "pending" },
              ],
            }),
          },
        },
      },
      {
        kind: "tool",
        id: "other",
        toolCall: { function: { name: "search", arguments: "{}" } },
      },
      {
        kind: "tool",
        id: "t2",
        toolCall: {
          function: {
            name: "todo_list",
            arguments: JSON.stringify({
              merge: true,
              todos: [{ id: "1", status: "completed" }],
            }),
          },
        },
      },
    ];

    const out = coalesceTodoListCalls(items);
    expect(out.map((i) => i.id)).toEqual(["u1", "other", "t2"]);
    const lastPayload = JSON.parse(out[2]!.toolCall!.function.arguments) as {
      todos: Array<{ id: string; content: string; status: string }>;
    };
    expect(lastPayload.todos).toEqual([
      { id: "1", content: "Passo 1", status: "completed" },
      { id: "2", content: "Passo 2", status: "pending" },
    ]);
  });

  test("subagent and subtask labels exist in pt-BR and EN", () => {
    expect(ptBR["Subagent"]).toBe("Subagente");
    expect(ptBR["Working with a subagent…"]).toBe(
      "Trabalhando com um subagente…",
    );
    expect(ptBR["Working with {{count}} subagents…"]).toBe(
      "Trabalhando com {{count}} subagentes…",
    );
    expect(ptBR["Ran a subagent"]).toBe("Executou um subagente");
    expect(ptBR["ran {{count}} subagent_one"]).toBe(
      "executou {{count}} subagente",
    );
    expect(ptBR["ran {{count}} subagent_other"]).toBe(
      "executou {{count}} subagentes",
    );
    expect(ptBR["Subtasks {{done}}/{{total}}"]).toBe(
      "Subtarefas {{done}}/{{total}}",
    );
    expect(ptBR["Cancelled"]).toBe("Cancelado");
  });
});
