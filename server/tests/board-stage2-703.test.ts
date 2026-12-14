import { describe, expect, test } from "bun:test";
import {
  extractSubtasksFromMessages,
  isTodoToolName,
  mergeTodoCalls,
} from "../../shared/agent-todos";
import {
  assertCanSeeBoardItem,
  buildDeliveryItem,
  canSeeBoardItem,
  clampActivityLimit,
  decideApprove,
  decideRequestChanges,
  decodeActivityCursor,
  deliveryUrls,
  encodeActivityCursor,
  MAX_ACTIVITY_LIMIT,
  toEventAttachment,
  validateCommentText,
} from "../src/board/stage2-rules";
import {
  BoardItemNotFoundError,
  BoardRefusedError,
  BoardStateConflictError,
  BoardWorkingError,
  MAX_BODY,
} from "../src/board/types";

describe("Tasks Stage 2 (#703) — subtasks extraction from conversation", () => {
  test("recognizes Hermes todo_list, Claude Code TodoWrite, and prefixed MCP todo_list", () => {
    expect(isTodoToolName("todo_list")).toBe(true);
    expect(isTodoToolName("TodoWrite")).toBe(true);
    expect(isTodoToolName("mcp__hermes__todo_list")).toBe(true);
    expect(isTodoToolName("search_web")).toBe(false);
    expect(isTodoToolName(null)).toBe(false);
  });

  test("extracts and merges todo_list calls across AG-UI toolCalls, OpenAI tool_calls, and Anthropic tool_use", () => {
    const messages = [
      { id: "m1", role: "user", content: "Prepare the Q3 report" },
      {
        id: "m2",
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: "tc1",
            function: {
              name: "todo_list",
              arguments: JSON.stringify({
                todos: [
                  { id: "1", content: "Gather metrics", status: "in_progress" },
                  { id: "2", content: "Draft summary", status: "pending" },
                  { id: "3", content: "Old step", status: "pending" },
                ],
                merge: false,
              }),
            },
          },
        ],
      },
      {
        id: "m3",
        role: "assistant",
        content: "",
        tool_calls: [
          {
            id: "tc2",
            function: {
              name: "TodoWrite",
              arguments: JSON.stringify({
                todos: [
                  { id: "1", status: "completed" },
                  { id: "2", status: "in_progress" },
                  { id: "3", status: "cancelled" },
                ],
                merge: true,
              }),
            },
          },
        ],
      },
      {
        id: "m4",
        role: "assistant",
        content: [
          {
            type: "tool_use",
            name: "todo_list",
            input: {
              todos: [{ id: "2", status: "completed" }],
              merge: true,
            },
          },
        ],
      },
    ];

    const { subtasks, counts } = extractSubtasksFromMessages(messages);
    expect(subtasks).toEqual([
      { id: "1", content: "Gather metrics", status: "completed" },
      { id: "2", content: "Draft summary", status: "completed" },
      { id: "3", content: "Old step", status: "cancelled" },
    ]);
    // Cancelled entries are excluded from done/total, matching #787.
    expect(counts).toEqual({
      done: 2,
      total: 2,
      hasInProgress: false,
      allDone: true,
    });
  });

  test("returns empty list when there are no todo calls or malformed arguments", () => {
    const { subtasks, counts } = extractSubtasksFromMessages([
      { id: "m1", role: "user", content: "Hello" },
      {
        id: "m2",
        role: "assistant",
        toolCalls: [
          { id: "tc1", function: { name: "todo_list", arguments: "{broken" } },
          { id: "tc2", function: { name: "other_tool", arguments: "{}" } },
        ],
      },
    ]);
    expect(subtasks).toEqual([]);
    expect(counts).toEqual({
      done: 0,
      total: 0,
      hasInProgress: false,
      allDone: false,
    });
  });

  test("mergeTodoCalls handles read-only empty call without wiping previous plan", () => {
    const merged = mergeTodoCalls([
      { todos: [{ id: "a", content: "Step A", status: "pending" }] },
      {},
      { todos: [{ id: "a", status: "completed" }], merge: true },
    ]);
    expect(merged).toEqual([
      { id: "a", content: "Step A", status: "completed" },
    ]);
  });
});

describe("Tasks Stage 2 (#703) — Approve & Request Changes state machine", () => {
  test("approve transitions in_review -> done", () => {
    expect(
      decideApprove({ status: "in_review", taskStatus: "ready_for_review" }),
    ).toEqual({
      kind: "approve",
      fromStatus: "in_review",
      toStatus: "done",
    });
  });

  test("two consecutive approvals are idempotent (done -> noop)", () => {
    expect(decideApprove({ status: "done", taskStatus: "resolved" })).toEqual({
      kind: "noop_already_done",
    });
  });

  test("approve refuses backlog, todo, and in_progress with 409 BoardStateConflictError", () => {
    for (const status of ["backlog", "todo", "in_progress"] as const) {
      expect(() => decideApprove({ status })).toThrow(BoardStateConflictError);
    }
  });

  test("approve refuses when linked agent task is still working or needs_input", () => {
    expect(() =>
      decideApprove({ status: "in_review", taskStatus: "working" }),
    ).toThrow(BoardWorkingError);
    expect(() =>
      decideApprove({ status: "in_review", taskStatus: "needs_input" }),
    ).toThrow(BoardWorkingError);
  });

  test("request-changes moves in_review -> in_progress and trims text", () => {
    expect(
      decideRequestChanges({
        status: "in_review",
        taskId: "task-1",
        taskStatus: "ready_for_review",
        text: "  Please include Q3 numbers.  ",
      }),
    ).toEqual({
      fromStatus: "in_review",
      toStatus: "in_progress",
      reopenTask: false,
      taskId: "task-1",
      text: "Please include Q3 numbers.",
    });
  });

  test("request-changes from done reopens the task and moves to in_progress", () => {
    expect(
      decideRequestChanges({
        status: "done",
        taskId: "task-2",
        taskStatus: "resolved",
        text: "Fix typo on page 2",
      }),
    ).toEqual({
      fromStatus: "done",
      toStatus: "in_progress",
      reopenTask: true,
      taskId: "task-2",
      text: "Fix typo on page 2",
    });
  });

  test("request-changes requires non-empty text (400 BoardRefusedError)", () => {
    for (const bad of ["", "   ", null, undefined, 123]) {
      expect(() =>
        decideRequestChanges({
          status: "in_review",
          taskId: "task-1",
          text: bad,
        }),
      ).toThrow(BoardRefusedError);
    }
  });

  test("request-changes refuses backlog/todo/in_progress and cards without taskId (409)", () => {
    for (const status of ["backlog", "todo", "in_progress"] as const) {
      expect(() =>
        decideRequestChanges({
          status,
          taskId: "task-1",
          text: "Adjust it",
        }),
      ).toThrow(BoardStateConflictError);
    }
    expect(() =>
      decideRequestChanges({
        status: "in_review",
        taskId: null,
        text: "Adjust it",
      }),
    ).toThrow(BoardStateConflictError);
  });

  test("request-changes refuses when agent is working (409 BoardWorkingError)", () => {
    expect(() =>
      decideRequestChanges({
        status: "in_review",
        taskId: "task-1",
        taskStatus: "working",
        text: "Change title",
      }),
    ).toThrow(BoardWorkingError);
  });
});

describe("Tasks Stage 2 (#703) — permissions, comments, cursor & deliveries", () => {
  test("visibility enforces Solo isolation and Company shared access (404 on invisible)", () => {
    const privateItem = { ownerUserId: "alice", shared: false };
    const sharedItem = { ownerUserId: "alice", shared: true };

    expect(canSeeBoardItem(privateItem, "alice", false)).toBe(true);
    expect(canSeeBoardItem(privateItem, "bob", false)).toBe(false);
    expect(canSeeBoardItem(privateItem, "bob", true)).toBe(false);
    expect(canSeeBoardItem(sharedItem, "bob", false)).toBe(false);
    expect(canSeeBoardItem(sharedItem, "bob", true)).toBe(true);

    expect(() => assertCanSeeBoardItem(privateItem, "bob", true)).toThrow(
      BoardItemNotFoundError,
    );
    expect(() => assertCanSeeBoardItem(null, "alice", false)).toThrow(
      BoardItemNotFoundError,
    );
  });

  test("comment validation rejects empty or oversized bodies", () => {
    expect(validateCommentText("  Looks good  ")).toBe("Looks good");
    expect(() => validateCommentText("   ")).toThrow(BoardRefusedError);
    expect(() => validateCommentText("x".repeat(MAX_BODY + 1))).toThrow(
      BoardRefusedError,
    );
  });

  test("activity cursor round-trips and rejects malformed values", () => {
    const at = new Date("2026-12-08T15:30:00.123Z");
    const encoded = encodeActivityCursor(at, "evt-42");
    const decoded = decodeActivityCursor(encoded);
    expect(decoded?.id).toBe("evt-42");
    expect(decoded?.createdAt.toISOString()).toBe(at.toISOString());

    expect(decodeActivityCursor(null)).toBeNull();
    expect(() => decodeActivityCursor("not-a-cursor")).toThrow(
      BoardRefusedError,
    );
    expect(() => decodeActivityCursor("bad-date|evt-1")).toThrow(
      BoardRefusedError,
    );
  });

  test("activity limit clamps to MAX_ACTIVITY_LIMIT and rejects invalid numbers", () => {
    expect(clampActivityLimit(undefined)).toBe(50);
    expect(clampActivityLimit("25")).toBe(25);
    expect(clampActivityLimit("500")).toBe(MAX_ACTIVITY_LIMIT);
    expect(() => clampActivityLimit("0")).toThrow(BoardRefusedError);
    expect(() => clampActivityLimit("abc")).toThrow(BoardRefusedError);
  });

  test("deliveries point to existing channel file download/preview routes without copying bytes", () => {
    const deliveredAt = new Date("2026-12-08T16:00:00.000Z");
    const item = buildDeliveryItem({
      id: "file-uuid-1",
      channelId: "ch/123",
      name: "report.pdf",
      mimeType: "application/pdf",
      kind: "pdf",
      sizeBytes: 4096,
      deliveredAt,
      agentId: "bot-1",
      agentName: "Analyst",
    });
    expect(item.downloadUrl).toBe("/api/channels/ch%2F123/files/file-uuid-1");
    expect(item.previewUrl).toBe(
      "/api/channels/ch%2F123/files/file-uuid-1/preview",
    );
    expect(item.deliveredAt).toBe("2026-12-08T16:00:00.000Z");
    expect(deliveryUrls("ch-1", "f-1").downloadUrl).toBe(
      "/api/channels/ch-1/files/f-1",
    );

    const att = toEventAttachment({
      id: "file-uuid-1",
      channelId: "ch-1",
      name: "report.pdf",
      mimeType: "application/pdf",
      kind: "pdf",
      sizeBytes: 4096,
    });
    expect(att.downloadUrl).toBe("/api/channels/ch-1/files/file-uuid-1");
  });
});
