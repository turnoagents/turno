/**
 * Behavioral regression tests converted from Sentinel attacks for Task 62 (#684/#789).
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
      projectId?: string | null;
      actorId?: string;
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
  });
}

describe("Task 62 — automation dependency failures, scoping & stats (#684)", () => {
  test("P1-A: notify_person without notifyPerson fails instead of returning fake ok", async () => {
    const engine = engineWithoutActionDeps();
    const automation = await engine.createAutomation("owner", {
      name: "Notify",
      triggerType: "task.status_changed",
      actions: [
        { kind: "notify_person", userId: "person-1", message: "Card moved" },
      ],
    });
    const runs = await engine.dispatchEvent(event("evt-notify", "p1"));
    const run = runs.find((entry) => entry.automationId === automation.id);
    expect(run?.outcome).toBe("error");
  });

  test("P1-A: ask_agent without askAgent fails and does NOT count against daily cap", async () => {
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
    expect(run?.outcome).toBe("error");
    expect(stats.runsWithAiToday).toBe(0);
    expect(stats.totalRuns).toBe(1);
    expect(stats.lastStatus).toBe("error");
  });

  test("P1-A: refresh_page_blocks without readPage fails instead of refreshing", async () => {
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

  test("P1-D: a project member cannot retarget an automation to a project they cannot access", async () => {
    const access = (userId: string, projectId: string) =>
      projectId === "p1" && (userId === "owner" || userId === "member");
    const engine = engineWithoutActionDeps({ canAccessProject: access });
    const automation = await engine.createAutomation("owner", {
      name: "Scoped",
      projectId: "p1",
      triggerType: "task.status_changed",
      actions: [{ kind: "move_or_assign_task", toStatus: "done" }],
    });
    let rejected = false;
    try {
      await engine.updateAutomation("member", automation.id, {
        filter: { projectId: "p2" },
      });
    } catch (error) {
      rejected =
        error instanceof Error && error.message === "forbidden_project";
    }
    expect(rejected).toBe(true);
    const reloaded = await engine.getAutomation("owner", automation.id);
    expect(reloaded?.filter?.projectId).toBe("p1");
  });

  test("P1-C: project-scoped automation refuses to move a task from another project", async () => {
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
    const runs = await engine.dispatchEvent(
      event("evt-cross", "p1", { taskId: "task-of-another-project" }),
    );
    expect(moved).toEqual([]);
    expect(runs[0]?.outcome).toBe("error");
  });

  test("P2.1 & P2.2: manual step run records stats and listAutomations(ownOnly) hides other owners", async () => {
    const notified: string[] = [];
    const engine = createAutomationEngine({
      canAccessProject: async () => true,
      notifyPerson: async ({ userId }) => {
        notified.push(userId);
      },
    });
    const mine = await engine.createAutomation("owner-a", {
      name: "Mine",
      projectId: "p1",
      triggerType: "task.status_changed",
      actions: [{ kind: "notify_person", userId: "owner-a", message: "Hi" }],
    });
    await engine.createAutomation("owner-b", {
      name: "Theirs",
      projectId: "p1",
      triggerType: "task.status_changed",
      actions: [{ kind: "notify_person", userId: "owner-b", message: "Hi" }],
    });

    await engine.executeAction(
      { kind: "notify_person", userId: "owner-a", message: "Manual step" },
      event("evt-manual", "p1"),
      {
        automationId: mine.id,
        projectId: "p1",
        actorId: "owner-a",
        recordRun: true,
      },
    );

    const stats = await engine.getStatsToday(mine.id);
    expect(stats.totalRuns).toBe(1);
    expect(stats.runsToday).toBe(1);
    expect(stats.lastStatus).toBe("ok");
    expect(stats.lastRunAt).toBeTruthy();
    expect(notified).toEqual(["owner-a"]);

    const ownList = await engine.listAutomations("owner-a", { ownOnly: true });
    expect(ownList.map((a) => a.id)).toEqual([mine.id]);
  });

  test("P1-A & P1-B: index.ts wires askAgent, notifyPerson, readPage, savePageVersion, runBoardAgent and replyToMention", () => {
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
    expect(missing).toEqual([]);
    expect(boardMissing).toEqual([]);
  });
});
