import { describe, expect, test } from "bun:test";
import {
  buildBoardAskPrompt,
  createBoardAskManager,
  createBoardMentionDispatcher,
} from "../src/boards/ask-and-flow";
import { sanitizeBoardDocument } from "../src/boards/sanitize";

const document = { schemaVersion: 1 as const, nodes: [], edges: [] };

describe("asking an agent on a board (#789)", () => {
  test("the request says which board and version to write to", () => {
    const prompt = buildBoardAskPrompt({
      boardTitle: "Mapa",
      document,
      instruction: "Organize",
      board: { id: "brd_1", version: 7 },
    });
    expect(prompt).toContain("boardId: brd_1 · expectedVersion: 7");
  });

  test("each write of the running agent becomes a step; another agent's does not", () => {
    const seen: number[] = [];
    const manager = createBoardAskManager({
      onStep: (event) => seen.push(event.steps.length),
    });
    const run = manager.startRun({
      boardId: "b",
      agentId: "vega",
      preRunVersion: 1,
      execute: () => new Promise(() => undefined),
    });
    manager.recordAgentEdit("b", "vega", "Separei as notas");
    manager.recordAgentEdit("b", "outro", "Nada a ver");
    manager.recordAgentEdit("c", "vega", "Outro quadro");
    expect(manager.getRun(run.runId)?.steps).toEqual([
      { id: "step_1", label: "Separei as notas", status: "done" },
    ]);
    expect(seen).toEqual([1]);
    manager.stopRun("b", run.runId);
    manager.recordAgentEdit("b", "vega", "Tarde demais");
    expect(manager.getRun(run.runId)?.steps).toHaveLength(1);
  });

  test("an agent picked by name answers without the word @agente, once", async () => {
    const dispatcher = createBoardMentionDispatcher();
    const comment = {
      id: "c1",
      boardId: "b",
      nodeId: "n",
      authorId: "u",
      parentId: null,
      resolvedAt: null,
      text: "@Vega fica para a 22?",
      status: "open" as const,
      appliedVersion: null,
      error: null,
      createdAt: "",
      updatedAt: "",
    };
    const input = {
      comment,
      node: {
        id: "n",
        kind: "note" as const,
        x: 0,
        y: 0,
        w: 1,
        h: 1,
        data: {},
      },
      threadComments: [comment],
      complete: async () => "Sim.",
      postReply: async (reply: { text: string }) => ({
        ...comment,
        text: reply.text,
      }),
    };
    expect((await dispatcher.dispatchIfMentioned(input)).triggered).toBe(false);
    const first = await dispatcher.dispatchIfMentioned({
      ...input,
      addressed: true,
    });
    expect(first.reply?.text).toBe("Sim.");
    expect(
      (await dispatcher.dispatchIfMentioned({ ...input, addressed: true }))
        .triggered,
    ).toBe(false);
  });

  test("a note keeps who wrote it and an agent step its daily limit, capped", () => {
    const saved = sanitizeBoardDocument({
      schemaVersion: 1,
      nodes: [
        {
          id: "n",
          kind: "note",
          x: 0,
          y: 0,
          w: 200,
          h: 120,
          data: { text: "a", author: "Atlas" },
        },
        {
          id: "a",
          kind: "agent",
          x: 0,
          y: 0,
          w: 200,
          h: 120,
          data: {
            ref: "vega",
            actionConfig: { maxRunsPerDay: 9999, other: "x" },
          },
        },
        {
          id: "z",
          kind: "agent",
          x: 0,
          y: 0,
          w: 200,
          h: 120,
          data: { ref: "vega", actionConfig: { maxRunsPerDay: -2 } },
        },
      ],
      edges: [],
    });
    expect(saved.nodes[0]?.data.author).toBe("Atlas");
    expect(saved.nodes[1]?.data.actionConfig).toEqual({ maxRunsPerDay: 50 });
    expect(Object.keys(saved.nodes[2]?.data ?? {})).toEqual(["ref"]);
  });
});
