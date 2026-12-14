import { describe, expect, test } from "bun:test";
import type { PageDocument } from "../../shared/pages";
import {
  buildTriggerCatalog,
  createAutomationEngine,
  type ProjectTaskSnapshot,
} from "../src/automations/engine";

describe("#684 Event-driven automations ('when X happens, do Y')", () => {
  test("1) Task status change recalculates Live Page data block with 0 AI calls and skips unchanged writes", async () => {
    let modelCalls = 0;
    let savedVersions = 1;
    let currentDoc: PageDocument = {
      schemaVersion: 1,
      blocks: [
        {
          id: "blk-tasks",
          component: "BarChart",
          props: { total: 0, counts: {}, series: [] },
          dataSource: { kind: "project_tasks_by_status", projectId: "proj-a" },
        },
      ],
    };
    const tasks: ProjectTaskSnapshot[] = [
      { id: "t1", title: "Fechar mês", status: "in_progress" },
      { id: "t2", title: "Revisar NF", status: "done" },
    ];

    const engine = createAutomationEngine({
      canAccessProject: (_user, pid) => pid === "proj-a",
      readPage: async () => ({ version: savedVersions, document: currentDoc }),
      listProjectTasks: () => tasks,
      savePageVersion: async (_pageId, doc) => {
        currentDoc = doc;
        savedVersions += 1;
        return savedVersions;
      },
      askAgent: async () => {
        modelCalls += 1;
        return { summary: "AI ran", tokensUsed: 500 };
      },
    });

    const auto = await engine.createAutomation("user-1", {
      name: "Atualizar painel de tarefas",
      projectId: "proj-a",
      triggerType: "task.status_changed",
      actions: [{ kind: "refresh_page_blocks", pageId: "page-1" }],
    });

    const runs1 = await engine.dispatchEvent({
      id: "ev-1",
      type: "task.status_changed",
      projectId: "proj-a",
      fromStatus: "todo",
      toStatus: "in_progress",
    });
    expect(runs1[0]?.outcome).toBe("ok");
    expect(runs1[0]?.tokensUsed).toBe(0);
    expect(modelCalls).toBe(0);
    expect(savedVersions).toBe(2);
    expect(currentDoc.blocks[0]?.props.total).toBe(2);

    // Same event twice -> idempotent, only 1 execution!
    const dup = await engine.dispatchEvent({
      id: "ev-1",
      type: "task.status_changed",
      projectId: "proj-a",
    });
    expect(dup[0]?.outcome).toBe("skipped_duplicate");
    expect(savedVersions).toBe(2);

    // New event with identical task counts -> skipped_unchanged, no redundant version
    const unchanged = await engine.dispatchEvent({
      id: "ev-2",
      type: "task.status_changed",
      projectId: "proj-a",
    });
    expect(unchanged[0]?.outcome).toBe("skipped_unchanged");
    expect(savedVersions).toBe(2);
    expect((await engine.getStatsToday(auto.id)).runsToday).toBe(1);
    expect((await engine.getStatsToday(auto.id)).runsWithAiToday).toBe(0);
  });

  test("2) ask_agent respects daily cap and project filter never leaks across projects", async () => {
    let modelCalls = 0;
    const engine = createAutomationEngine({
      canAccessProject: (_user, pid) => pid === "proj-a",
      askAgent: async () => {
        modelCalls += 1;
        return { summary: "Resumo pronto", tokensUsed: 300, costUsd: 0.01 };
      },
    });

    await engine.createAutomation("user-1", {
      name: "Resumir arquivo novo",
      projectId: "proj-a",
      triggerType: "project.file_added",
      actions: [
        {
          kind: "ask_agent",
          agentId: "agent-1",
          instruction: "Resuma o arquivo",
          maxRunsPerDay: 2,
        },
      ],
    });

    // Event in proj-b does NOT trigger proj-a automation.
    const other = await engine.dispatchEvent({
      id: "ev-b",
      type: "project.file_added",
      projectId: "proj-b",
    });
    expect(other).toHaveLength(0);
    expect(modelCalls).toBe(0);

    // 2 runs succeed, 3rd hits daily cap.
    const r1 = await engine.dispatchEvent({
      id: "ev-a1",
      type: "project.file_added",
      projectId: "proj-a",
    });
    const r2 = await engine.dispatchEvent({
      id: "ev-a2",
      type: "project.file_added",
      projectId: "proj-a",
    });
    const r3 = await engine.dispatchEvent({
      id: "ev-a3",
      type: "project.file_added",
      projectId: "proj-a",
    });
    expect(r1[0]?.outcome).toBe("ok");
    expect(r2[0]?.outcome).toBe("ok");
    expect(r3[0]?.outcome).toBe("skipped_daily_cap");
    expect(modelCalls).toBe(2);
  });

  test("3) Non-member cannot create automation on project; disabled automation skips; trigger catalog hides unconnected external", async () => {
    const engine = createAutomationEngine({
      canAccessProject: (user, pid) =>
        user === "member-1" && pid === "proj-secret",
    });

    await expect(
      engine.createAutomation("intruder", {
        name: "Invasão",
        projectId: "proj-secret",
        triggerType: "task.created",
        actions: [{ kind: "notify_person", userId: "intruder", message: "oi" }],
      }),
    ).rejects.toThrow("forbidden_project");

    const auto = await engine.createAutomation("member-1", {
      name: "Avisar",
      projectId: "proj-secret",
      triggerType: "task.created",
      actions: [{ kind: "notify_person", userId: "member-1", message: "nova" }],
    });
    await engine.updateAutomation("member-1", auto.id, { enabled: false });

    const paused = await engine.dispatchEvent({
      id: "ev-p1",
      type: "task.created",
      projectId: "proj-secret",
    });
    expect(paused[0]?.outcome).toBe("skipped_disabled");
    expect(paused[0]?.tokensUsed).toBe(0);

    const catalog = buildTriggerCatalog(new Set(["github", "webhook"]));
    expect(catalog.some((t) => t.type === "github")).toBe(true);
    expect(catalog.some((t) => t.type === "slack")).toBe(false);
    expect(catalog.some((t) => t.type === "task.status_changed")).toBe(true);
  });
});
