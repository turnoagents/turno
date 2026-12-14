/**
 * Sentinel attacks for delivery 57, #684 automations, kept as a regression suite: the engine with
 * the dependencies the production wiring provides, plus the cross-project filter and task paths
 * that task 62 fixed.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  createAutomationEngine,
  type AutomationEvent,
} from "../src/automations/engine";

const event = (
  id: string,
  projectId: string,
  payload: Record<string, unknown> = {},
): AutomationEvent => ({
  id,
  type: "task.status_changed",
  projectId,
  payload,
});

function engineWithoutActionDeps(
  overrides: {
    moveOrAssignTask?: (input: {
      taskId: string;
      toStatus?: string;
      assigneeId?: string | null;
    }) => Promise<void>;
    callWebhook?: (input: {
      url: string;
      headers?: Record<string, string>;
      payload: unknown;
    }) => Promise<void>;
    canAccessProject?: (
      userId: string,
      projectId: string,
    ) => Promise<boolean> | boolean;
  } = {},
) {
  return createAutomationEngine({
    canAccessProject: overrides.canAccessProject ?? (async () => true),
    moveOrAssignTask: overrides.moveOrAssignTask ?? (async () => undefined),
    callWebhook: overrides.callWebhook ?? (async () => undefined),
    // Deliberately absent: askAgent, notifyPerson, readPage, savePageVersion. This is the set
    // `server/src/index.ts` builds the production engine with.
  });
}

describe("automation actions the production wiring cannot run", () => {
  test("P1: notify_person without notifyPerson reports ok but notifies nobody", async () => {
    const engine = engineWithoutActionDeps();
    const automation = await engine.createAutomation("owner", {
      name: "Notify",
      triggerType: "task.status_changed",
      actions: [
        { kind: "notify_person", userId: "person-1", message: "Card moved" },
      ],
    });
    const runs = await engine.dispatchEvent(event("evt-notify", "p1"));
    console.info(
      JSON.stringify({
        type: "ataque-57-notify",
        runs: runs.map((run) => ({
          outcome: run.outcome,
          summary: run.summary,
        })),
      }),
    );
    const run = runs.find((entry) => entry.automationId === automation.id);
    // Safe expectation: without the dependency the run cannot claim success.
    expect(run?.outcome).not.toBe("ok");
  });

  test("P1: ask_agent without askAgent reports a successful run and spends no AI", async () => {
    const engine = engineWithoutActionDeps();
    const automation = await engine.createAutomation("owner", {
      name: "Ask",
      triggerType: "task.status_changed",
      actions: [
        { kind: "ask_agent", agentId: "agent-1", instruction: "Summarise" },
      ],
    });
    const runs = await engine.dispatchEvent(event("evt-ask", "p1"));
    const run = runs.find((entry) => entry.automationId === automation.id);
    const stats = await engine.getStatsToday(automation.id);
    console.info(
      JSON.stringify({
        type: "ataque-57-ask",
        run: run && { outcome: run.outcome, summary: run.summary },
        stats,
      }),
    );
    // Safe expectation: a run labelled ok with zero tokens must have reached the agent.
    expect(run?.outcome).not.toBe("ok");
  });

  test("P1: refresh_page_blocks without readPage fails instead of refreshing", async () => {
    const engine = engineWithoutActionDeps();
    const automation = await engine.createAutomation("owner", {
      name: "Refresh",
      triggerType: "task.status_changed",
      actions: [{ kind: "refresh_page_blocks", pageId: "page-1" }],
    });
    const runs = await engine.dispatchEvent(event("evt-refresh", "p1"));
    const run = runs.find((entry) => entry.automationId === automation.id);
    expect(run?.outcome).toBe("error");
  });

  test("move_or_assign_task and call_webhook do reach their dependencies", async () => {
    const moved: string[] = [];
    const webhooks: string[] = [];
    const engine = engineWithoutActionDeps({
      moveOrAssignTask: async ({ taskId }) => {
        moved.push(taskId);
      },
      callWebhook: async ({ url }) => {
        webhooks.push(url);
      },
    });
    await engine.createAutomation("owner", {
      name: "Work",
      triggerType: "task.status_changed",
      actions: [
        { kind: "move_or_assign_task", toStatus: "done" },
        { kind: "call_webhook", url: "https://example.test/hook" },
      ],
    });
    await engine.dispatchEvent(event("evt-work", "p1", { taskId: "task-1" }));
    expect(moved).toEqual(["task-1"]);
    expect(webhooks).toEqual(["https://example.test/hook"]);
  });
});

describe("automation isolation and idempotency that do hold", () => {
  test("a personal automation belongs only to its owner", async () => {
    const engine = engineWithoutActionDeps();
    const automation = await engine.createAutomation("owner", {
      name: "Personal",
      triggerType: "task.status_changed",
      actions: [{ kind: "move_or_assign_task", toStatus: "done" }],
    });
    expect(await engine.listAutomations("other")).toEqual([]);
    expect(await engine.getAutomation("other", automation.id)).toBeNull();
    expect(
      await engine.updateAutomation("other", automation.id, { name: "x" }),
    ).toBeNull();
    expect(await engine.deleteAutomation("other", automation.id)).toBe(false);
  });

  test("the same event id runs the action once", async () => {
    const moved: string[] = [];
    const engine = engineWithoutActionDeps({
      moveOrAssignTask: async ({ taskId }) => {
        moved.push(taskId);
      },
    });
    await engine.createAutomation("owner", {
      name: "Once",
      triggerType: "task.status_changed",
      actions: [{ kind: "move_or_assign_task", toStatus: "done" }],
    });
    const first = await engine.dispatchEvent(
      event("same-event", "p1", { taskId: "task-1" }),
    );
    const second = await engine.dispatchEvent(
      event("same-event", "p1", { taskId: "task-1" }),
    );
    expect(first[0]?.outcome).toBe("ok");
    expect(second[0]?.outcome).toBe("skipped_duplicate");
    expect(moved).toEqual(["task-1"]);
  });
});

describe("automation isolation across projects", () => {
  test("P1: a project member cannot retarget an automation to another project", async () => {
    const access = (userId: string, projectId: string) =>
      projectId === "p1" && (userId === "owner" || userId === "member");
    const engine = engineWithoutActionDeps({ canAccessProject: access });
    const automation = await engine.createAutomation("owner", {
      name: "Scoped",
      projectId: "p1",
      triggerType: "task.status_changed",
      actions: [{ kind: "move_or_assign_task", toStatus: "done" }],
    });
    let refused = false;
    try {
      await engine.updateAutomation("member", automation.id, {
        filter: { projectId: "p2" },
      });
    } catch (error) {
      refused = error instanceof Error && error.message === "forbidden_project";
    }
    const [after] = await engine.listAutomations("owner");
    console.info(
      JSON.stringify({
        type: "ataque-57-retarget",
        refused,
        updatedFilter: after?.filter,
      }),
    );
    // Safe expectation: the member has p1, not p2, so the retarget is refused and nothing changes.
    expect(refused).toBe(true);
    expect(after?.filter?.projectId).toBe("p1");
  });

  test("P1: an event from the automation's project can move a task by arbitrary id", async () => {
    const moved: string[] = [];
    const engine = engineWithoutActionDeps({
      moveOrAssignTask: async ({ taskId }) => {
        moved.push(taskId);
      },
    });
    await engine.createAutomation("owner", {
      name: "Mover",
      projectId: "p1",
      triggerType: "task.status_changed",
      actions: [{ kind: "move_or_assign_task", toStatus: "done" }],
    });
    await engine.dispatchEvent(
      event("evt-cross", "p1", { taskId: "task-of-another-project" }),
    );
    console.info(JSON.stringify({ type: "ataque-57-task", moved }));
    // Safe expectation: the action is scoped to the automation's project, not an arbitrary id.
    expect(moved).toEqual([]);
  });
});

describe("the production wiring itself", () => {
  test("P1: index.ts does not provide the dependencies the engine needs", () => {
    const source = readFileSync(
      join(import.meta.dir, "../src/index.ts"),
      "utf8",
    );
    const start = source.indexOf(
      "const automationEngine = createAutomationEngine({",
    );
    expect(start).toBeGreaterThan(0);
    const end = source.indexOf("\n});", start);
    const block = source.slice(start, end);
    const missing = [
      "askAgent",
      "notifyPerson",
      "readPage",
      "savePageVersion",
    ].filter((name) => !block.includes(`${name}:`));
    const boardsStart = source.indexOf(
      "boards: {\n      store: collaborativeBoardStore",
    );
    const boardsEnd = source.indexOf("\n    },", boardsStart);
    const boardsBlock =
      boardsStart >= 0 ? source.slice(boardsStart, boardsEnd) : "";
    const boardMissing = ["runBoardAgent", "replyToMention"].filter(
      (name) => !boardsBlock.includes(`${name}:`),
    );
    console.info(
      JSON.stringify({
        type: "ataque-57-fiacao",
        missing,
        boardMissing,
      }),
    );
    expect(missing).toEqual([]);
    expect(boardMissing).toEqual([]);
  });
});
