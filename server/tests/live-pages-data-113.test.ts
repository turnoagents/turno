/**
 * Task 113 (#774): Live Pages live data, screen-ready formats, access control,
 * event-driven refresh (created/status_changed/deleted + burst coalescing),
 * conversation drafts, additive API fields, and strict row-selection guards.
 */

import { describe, expect, it } from "bun:test";
import type { PageDocument } from "@openbot/shared/pages";
import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import type { AppVariables } from "../src/auth/guards";
import {
  createAutomationEngine,
  recalculatePageDataBlocks,
} from "../src/automations/engine";
import { createDatabase } from "../src/db/client";
import {
  agents,
  automations,
  channelMemberships,
  channels,
  pages,
  pageVersions,
  projectAgents,
  projectMembers,
  projects,
  users,
} from "../src/db/schema";
import {
  createPageEditProposalStore,
  saveDraftPageToProject,
} from "../src/pages/edits";
import { createPageRoutes } from "../src/pages/routes";
import { sanitizePageDocument } from "../src/pages/sanitize";
import { createPageStore, type PageActor } from "../src/pages/store";
import { pageTools } from "../src/pages/tools";

const DB_URL = process.env.TEST_DATABASE_URL;

describe("Task 113 — pure live data formatting, sanitization, coalescing, and row-selection guards", () => {
  it("preserves dataSource through sanitizePageDocument and strips HTML/script from task titles and assignees", () => {
    const rawDoc = {
      schemaVersion: 1,
      blocks: [
        {
          id: "tbl-tasks",
          component: "Table",
          title: "Tarefas",
          props: { columns: [], rows: [] },
          dataSource: {
            kind: "project_tasks_table",
            projectId: "proj-a",
          },
        },
        {
          id: "kpi-tasks",
          component: "KpiCard",
          title: "Total",
          props: { label: "Total", value: 0 },
          dataSource: {
            kind: "project_tasks_by_status",
            projectId: "proj-a",
          },
        },
        {
          id: "chart-tasks",
          component: "Chart",
          title: "Por status",
          props: { chartType: "bar" },
          dataSource: {
            kind: "project_tasks_by_status",
            projectId: "proj-a",
          },
        },
      ],
    };

    const sanitized = sanitizePageDocument(rawDoc);
    expect(sanitized.blocks[0]?.dataSource).toEqual({
      kind: "project_tasks_table",
      projectId: "proj-a",
    });

    const tasks = [
      {
        id: "t1",
        title: "<script>alert(1)</script>Corrigir <b>bug</b>",
        status: "in_progress",
        assigneeId: "u1",
        assigneeName: '<img src=x onerror="evil()">Ana Silva',
      },
      {
        id: "t2",
        title: "Deploy produção",
        status: "done",
        assigneeId: null,
        assigneeName: null,
      },
    ];

    const recalc = recalculatePageDataBlocks(
      sanitized,
      (pid) => (pid === "proj-a" ? tasks : []),
      undefined,
      { locale: "pt-BR" },
    );

    expect(recalc.changed).toBe(true);
    const tableBlock = recalc.document.blocks[0]!;
    expect(tableBlock.props.columns).toEqual([
      "Tarefa",
      "Responsável",
      "Status",
    ]);
    expect(tableBlock.props.rowTaskIds).toEqual(["t1", "t2"]);
    expect(tableBlock.props.rows).toEqual([
      ["Corrigir bug", "Ana Silva", "Em andamento"],
      ["Deploy produção", "—", "Concluído"],
    ]);
    expect(JSON.stringify(tableBlock.props.rows)).not.toContain("<script");
    expect(JSON.stringify(tableBlock.props.rows)).not.toContain("onerror");

    const kpiBlock = recalc.document.blocks[1]!;
    expect(kpiBlock.props.value).toBe(2);
    expect(kpiBlock.props.label).toBe("Total");
    expect("counts" in kpiBlock.props).toBe(false);
    expect("series" in kpiBlock.props).toBe(false);
    expect("data" in kpiBlock.props).toBe(false);
    expect("total" in kpiBlock.props).toBe(false);

    const chartBlock = recalc.document.blocks[2]!;
    expect(chartBlock.props.chartType).toBe("bar");
    expect(chartBlock.props.xKey).toBe("status");
    expect(chartBlock.props.series).toEqual([
      { key: "count", label: "Tarefas" },
    ]);
    expect(Array.isArray(chartBlock.props.data)).toBe(true);
    expect(chartBlock.props.data).toEqual(
      expect.arrayContaining([
        { status: "Em andamento", count: 1 },
        { status: "Concluído", count: 1 },
      ]),
    );
  });

  it("coalesces 30 rapid task events (status_changed, created, deleted) into ONE page version without losing final state", async () => {
    let pageVersion = 1;
    let savedWrites = 0;
    let pageDoc: PageDocument = {
      schemaVersion: 1,
      blocks: [
        {
          id: "tbl-1",
          component: "Table",
          title: "Tarefas",
          props: { columns: ["Tarefa", "Responsável", "Status"], rows: [] },
          dataSource: { kind: "project_tasks_table", projectId: "proj-burst" },
        },
      ],
    };
    let tasks = [
      {
        id: "t1",
        title: "Inicial",
        status: "todo",
        assigneeId: "u1",
        assigneeName: "Alice",
      },
    ];

    const engine = createAutomationEngine({
      canAccessProject: () => true,
      listProjectTasks: () => tasks,
      readPage: async () => ({
        version: pageVersion,
        document: pageDoc,
        projectId: "proj-burst",
      }),
      savePageVersion: async (_pageId, doc) => {
        savedWrites += 1;
        pageVersion += 1;
        pageDoc = doc;
        return pageVersion;
      },
      refreshCoalesceMs: 2_000,
      locale: "pt-BR",
    });

    await engine.createAutomation("u1", {
      name: "Atualizar página",
      projectId: "proj-burst",
      triggerType: "task.status_changed",
      filter: {
        projectId: "proj-burst",
        triggerTypes: ["task.status_changed", "task.created", "task.deleted"],
      },
      actions: [{ kind: "refresh_page_blocks", pageId: "p-burst" }],
      enabled: true,
    });

    for (let i = 1; i <= 30; i++) {
      tasks = [
        {
          id: "t1",
          title: `Movimento ${i}`,
          status: i === 30 ? "done" : "in_progress",
          assigneeId: "u1",
          assigneeName: "Alice",
        },
      ];
      await engine.dispatchEvent({
        id: `evt-burst-${i}`,
        type: "task.status_changed",
        projectId: "proj-burst",
      });
    }
    await engine.dispatchEvent({
      id: "evt-created",
      type: "task.created",
      projectId: "proj-burst",
    });
    await engine.dispatchEvent({
      id: "evt-deleted",
      type: "task.deleted",
      projectId: "proj-burst",
    });

    expect(savedWrites).toBe(0);
    await engine.flushPageRefreshes();
    expect(savedWrites).toBe(1);
    expect(pageVersion).toBe(2);
    expect(pageDoc.blocks[0]?.props.rows).toEqual([
      ["Movimento 30", "Alice", "Concluído"],
    ]);
  });

  it("refuses trackTasks: true on page without dataSource blocks (no_data_source_blocks)", async () => {
    await expect(
      saveDraftPageToProject({
        pageId: "p-static",
        actorId: "u1",
        title: "Estática",
        projectId: "proj-1",
        trackTasks: true,
        hasDataSource: false,
        canAccessProject: async () => true,
        movePageToProject: async () => {
          throw new Error("should not move");
        },
      }),
    ).rejects.toMatchObject({ code: "no_data_source_blocks" });
  });

  it("refuses selection.rows edit when model modifies or deletes an unselected row, and produces human-friendly summary", async () => {
    const store = createPageEditProposalStore();
    const doc: PageDocument = {
      schemaVersion: 1,
      blocks: [
        {
          id: "blk_9988_tbl",
          component: "Table",
          title: "Metas da semana",
          props: {
            columns: ["Meta", "Status"],
            rows: [
              ["Meta A", "Pendente"],
              ["Meta B", "Em andamento"],
              ["Meta C", "Concluído"],
            ],
          },
        },
      ],
    };

    // Attack 1: model modifies unselected row 1
    await expect(
      store.propose({
        pageId: "page_1",
        pageTitle: "Resumo",
        currentVersion: 1,
        document: doc,
        blockId: "blk_9988_tbl",
        actorId: "user_1",
        selection: { rows: [0] },
        instruction: "Marque Meta A como concluída",
        complete: async () =>
          JSON.stringify({
            id: "blk_9988_tbl",
            component: "Table",
            title: "Metas da semana",
            props: {
              columns: ["Meta", "Status"],
              rows: [
                ["Meta A", "Concluído"],
                ["Meta B", "HACKEADA"],
                ["Meta C", "Concluído"],
              ],
            },
          }),
      }),
    ).rejects.toMatchObject({ code: "unselected_rows_modified" });

    // Attack 2: model deletes unselected row 2
    await expect(
      store.propose({
        pageId: "page_1",
        pageTitle: "Resumo",
        currentVersion: 1,
        document: doc,
        blockId: "blk_9988_tbl",
        actorId: "user_1",
        selection: { rows: [0] },
        instruction: "Marque Meta A como concluída",
        complete: async () =>
          JSON.stringify({
            id: "blk_9988_tbl",
            component: "Table",
            title: "Metas da semana",
            props: {
              columns: ["Meta", "Status"],
              rows: [
                ["Meta A", "Concluído"],
                ["Meta B", "Em andamento"],
              ],
            },
          }),
      }),
    ).rejects.toMatchObject({ code: "unselected_rows_modified" });

    // Valid edit: only selected row 0 changes
    const proposal = await store.propose({
      pageId: "page_1",
      pageTitle: "Resumo",
      currentVersion: 1,
      document: doc,
      blockId: "blk_9988_tbl",
      actorId: "user_1",
      agentId: "agent_alpha",
      selection: { rows: [0] },
      instruction: "Marque Meta A como concluída",
      complete: async () => ({
        text: JSON.stringify({
          id: "blk_9988_tbl",
          component: "Table",
          title: "Metas da semana",
          props: {
            columns: ["Meta", "Status"],
            rows: [
              ["Meta A", "Concluído"],
              ["Meta B", "Em andamento"],
              ["Meta C", "Concluído"],
            ],
          },
        }),
        tokensUsed: 321,
      }),
    });

    expect(proposal.agentId).toBe("agent_alpha");
    expect(proposal.summary).not.toContain("blk_9988_tbl");
    expect(proposal.summary).not.toContain("rows");
    expect(proposal.summary).not.toContain("props");
    expect(proposal.summary).toContain("Metas da semana");
  });
});

describe.skipIf(!DB_URL)(
  "Task 113 — Postgres integration & attack tests",
  () => {
    it("populates v1 immediately, blocks cross-project dataSource, rewrites on save, coalesces bursts, handles conversation drafts, and returns additive fields", async () => {
      const database = createDatabase(DB_URL!);
      try {
        const runId = crypto.randomUUID().slice(0, 8);
        const userAId = `u113_a_${runId}`;
        const userBId = `u113_b_${runId}`;
        const userCId = `u113_c_${runId}`;
        const agentId = `ag113_${runId}`;
        const projAId = `p113_a_${runId}`;
        const projBId = `p113_b_${runId}`;
        const chanId = `ch113_${runId}`;

        await database.insert(users).values([
          {
            id: userAId,
            email: `${userAId}@test.local`,
            name: "Alice Souza",
            role: "user",
          },
          {
            id: userBId,
            email: `${userBId}@test.local`,
            name: "Bruno Lima",
            role: "user",
          },
          {
            id: userCId,
            email: `${userCId}@test.local`,
            name: "Carlos Intruso",
            role: "user",
          },
        ]);
        await database.insert(agents).values({
          id: agentId,
          name: "Agente Painel",
          type: "built_in",
          configuration: {},
        });
        await database.insert(projects).values([
          { id: projAId, name: "Projeto A", ownerUserId: userAId },
          { id: projBId, name: "Projeto B", ownerUserId: userBId },
        ]);
        await database.insert(projectMembers).values([
          { projectId: projAId, userId: userAId, role: "owner" },
          { projectId: projBId, userId: userBId, role: "owner" },
        ]);
        await database
          .insert(projectAgents)
          .values([{ projectId: projAId, agentId }]);
        await database.insert(channels).values({
          id: chanId,
          name: "Conversa Teste",
          description: "",
          projectId: null,
        });
        await database.insert(channelMemberships).values([
          { channelId: chanId, userId: userAId },
          { channelId: chanId, userId: userBId },
        ]);

        const tasksByProject = new Map<
          string,
          Array<{
            id: string;
            title: string;
            status: string;
            assigneeId: string | null;
            assigneeName: string | null;
          }>
        >([
          [
            projAId,
            [
              {
                id: "ta-1",
                title: "Tarefa inicial A",
                status: "todo",
                assigneeId: userAId,
                assigneeName: "Alice Souza",
              },
            ],
          ],
          [
            projBId,
            [
              {
                id: "tb-secret",
                title: "Segredo Projeto B",
                status: "in_progress",
                assigneeId: userBId,
                assigneeName: "Bruno Lima",
              },
            ],
          ],
        ]);

        const listProjectTasks = async (projectId: string) =>
          tasksByProject.get(projectId) ?? [];

        const pageStore = createPageStore(database, {
          listProjectTasks,
          locale: "pt-BR",
          onPageArchived: async ({ automationId }) => {
            if (!automationId) return;
            await database
              .update(automations)
              .set({ enabled: false, updatedAt: new Date() })
              .where(eq(automations.id, automationId));
          },
        });

        const engine = createAutomationEngine({
          database,
          canAccessProject: async (uid, pid) =>
            pageStore.actorCanAccessProject({ id: uid, role: "user" }, pid),
          listProjectTasks,
          readPage: async (pid, opts) => {
            const actor: PageActor = {
              id: opts?.actorId ?? userAId,
              role: "user",
            };
            const detail = await pageStore
              .getPage(actor, pid)
              .catch(() => null);
            if (!detail) return null;
            return {
              version: detail.currentVersion,
              document: detail.document,
              projectId: detail.projectId,
            };
          },
          savePageVersion: async (pid, doc, meta) => {
            const actor: PageActor = {
              id: meta.actorId ?? userAId,
              role: "user",
            };
            const current = await pageStore.getPage(actor, pid);
            const updated = await pageStore.updateDocument({
              pageId: pid,
              expectedVersion: current.currentVersion,
              document: doc,
              authorKind: "person",
              authorId: actor.id,
              source: "event",
              tokensUsed: 0,
              reason: meta.reason,
              actor,
            });
            return updated.version.version;
          },
          refreshCoalesceMs: 2_000,
          locale: "pt-BR",
        });

        const actorA: PageActor = { id: userAId, role: "user" };
        const actorB: PageActor = { id: userBId, role: "user" };
        const actorC: PageActor = { id: userCId, role: "user" };

        const makeApp = (actor: PageActor) => {
          const app = new Hono<{ Variables: AppVariables }>();
          app.route(
            "/api/pages",
            createPageRoutes({
              store: pageStore,
              locale: "pt-BR",
              requireUser: async (c, next) => {
                c.set("actor", actor);
                await next();
              },
              complete: async () =>
                JSON.stringify({
                  id: "txt-1",
                  component: "Text",
                  title: "Resumo",
                  props: { content: "Texto revisado pelo agente" },
                }),
              createTaskRefreshAutomation: async ({
                pageId,
                projectId,
                title,
                actorId,
                existingAutomationId,
              }) => {
                const filter = {
                  projectId,
                  triggerTypes: [
                    "task.status_changed" as const,
                    "task.created" as const,
                    "task.deleted" as const,
                  ],
                };
                const actions = [
                  { kind: "refresh_page_blocks" as const, pageId },
                ];
                if (existingAutomationId) {
                  const [updated] = await database
                    .update(automations)
                    .set({
                      name: `Atualizar página: ${title}`,
                      projectId,
                      enabled: true,
                      triggerType: "task.status_changed",
                      filter,
                      actions,
                      updatedAt: new Date(),
                    })
                    .where(eq(automations.id, existingAutomationId))
                    .returning({ id: automations.id });
                  if (updated) return { id: updated.id };
                }
                const created = await engine.createAutomation(actorId, {
                  name: `Atualizar página: ${title}`,
                  projectId,
                  triggerType: "task.status_changed",
                  filter,
                  actions,
                  enabled: true,
                });
                return { id: created.id };
              },
            }),
          );
          return app;
        };

        const appA = makeApp(actorA);
        const appB = makeApp(actorB);
        const appC = makeApp(actorC);

        // 1. Attack: User A tries to create a page with dataSource pointing to User B's secret project -> 404
        const forbiddenRes = await appA.request("/api/pages", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            ownerScope: "project",
            projectId: projAId,
            title: "Tentativa vazamento",
            document: {
              schemaVersion: 1,
              blocks: [
                {
                  id: "tbl-leak",
                  component: "Table",
                  props: { columns: [], rows: [] },
                  dataSource: {
                    kind: "project_tasks_table",
                    projectId: projBId,
                  },
                },
              ],
            },
          }),
        });
        expect(forbiddenRes.status).toBe(404);

        // 1b. Even with access to both projects, a page in A cannot read B's tasks:
        // every member of A would see them. (Atlas review, 12/12)
        await database
          .insert(projectMembers)
          .values({ projectId: projAId, userId: userBId, role: "member" });
        const appB0 = makeApp(actorB);
        const crossRes = await appB0.request("/api/pages", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            ownerScope: "project",
            projectId: projAId,
            title: "Mistura de projetos",
            document: {
              schemaVersion: 1,
              blocks: [
                {
                  id: "tbl-cross",
                  component: "Table",
                  props: { columns: [], rows: [] },
                  dataSource: {
                    kind: "project_tasks_table",
                    projectId: projBId,
                  },
                },
              ],
            },
          }),
        });
        expect(crossRes.status).toBe(403);
        await database
          .delete(projectMembers)
          .where(
            and(
              eq(projectMembers.projectId, projAId),
              eq(projectMembers.userId, userBId),
            ),
          );

        // 2. Immediate population on createPage (v1 already populated with Proj A tasks)
        const createRes = await appA.request("/api/pages", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            ownerScope: "project",
            projectId: projAId,
            title: "Painel A",
            ownerAgentId: agentId,
            document: {
              schemaVersion: 1,
              blocks: [
                {
                  id: "txt-1",
                  component: "Text",
                  title: "Resumo",
                  props: { content: "Inicial" },
                },
                {
                  id: "tbl-1",
                  component: "Table",
                  title: "Tarefas",
                  props: { columns: [], rows: [] },
                  dataSource: {
                    kind: "project_tasks_table",
                    projectId: projAId,
                  },
                },
              ],
            },
          }),
        });
        expect(createRes.status).toBe(201);
        const createdBody = (await createRes.json()) as {
          page: { id: string };
          version: { version: number; document: PageDocument };
        };
        expect(createdBody.version.version).toBe(1);
        expect(createdBody.version.document.blocks[1]?.props.rows).toEqual([
          ["Tarefa inicial A", "Alice Souza", "A fazer"],
        ]);
        const pageId = createdBody.page.id;

        // 3. Save with trackTasks: true -> ONE automation; re-saving reuses it
        const save1 = await appA.request(`/api/pages/${pageId}/save`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            title: "Painel A",
            projectId: projAId,
            trackTasks: true,
          }),
        });
        expect(save1.status).toBe(200);
        const saved1Body = (await save1.json()) as { automationId: string };
        expect(saved1Body.automationId).toBeTruthy();

        const save2 = await appA.request(`/api/pages/${pageId}/save`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            title: "Painel A (atualizado)",
            projectId: projAId,
            trackTasks: true,
          }),
        });
        expect(save2.status).toBe(200);
        const saved2Body = (await save2.json()) as { automationId: string };
        expect(saved2Body.automationId).toBe(saved1Body.automationId);

        // 4. Burst of 30 task.status_changed events + task.created + task.deleted -> coalesced into ONE new version!
        const beforeBurst = await pageStore.getPage(actorA, pageId);
        const versionBeforeBurst = beforeBurst.currentVersion;
        for (let i = 1; i <= 30; i++) {
          tasksByProject.set(projAId, [
            {
              id: "ta-1",
              title: `Tarefa final #${i}`,
              status: i === 30 ? "done" : "in_progress",
              assigneeId: userAId,
              assigneeName: "Alice Souza",
            },
          ]);
          await engine.dispatchEvent({
            id: `evt_burst_${runId}_${i}`,
            type: "task.status_changed",
            projectId: projAId,
            payload: { taskId: "ta-1", step: i },
          });
        }
        await engine.dispatchEvent({
          id: `evt_created_${runId}`,
          type: "task.created",
          projectId: projAId,
          payload: { taskId: "ta-temp" },
        });
        await engine.dispatchEvent({
          id: `evt_deleted_${runId}`,
          type: "task.deleted",
          projectId: projAId,
          payload: { taskId: "ta-temp" },
        });

        await engine.flushPageRefreshes();

        const afterBurst = await pageStore.getPage(actorA, pageId);
        expect(afterBurst.currentVersion).toBe(versionBeforeBurst + 1);
        expect(afterBurst.document.blocks[1]?.props.rows).toEqual([
          ["Tarefa final #30", "Alice Souza", "Concluído"],
        ]);
        expect(afterBurst.lastVersion.actorName).toBe("Por evento");

        // 5. trackTasks: true on page WITHOUT dataSource -> HTTP 400 no_data_source_blocks
        const noDsCreate = await appA.request("/api/pages", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            ownerScope: "draft",
            title: "Rascunho estático",
            document: {
              schemaVersion: 1,
              blocks: [
                {
                  id: "txt-static",
                  component: "Text",
                  props: { content: "Sem dataSource" },
                },
              ],
            },
          }),
        });
        expect(noDsCreate.status).toBe(201);
        const noDsPageId = (
          (await noDsCreate.json()) as { page: { id: string } }
        ).page.id;
        const noDsSave = await appA.request(`/api/pages/${noDsPageId}/save`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            title: "Estático no projeto",
            projectId: projAId,
            trackTasks: true,
          }),
        });
        expect(noDsSave.status).toBe(400);
        expect(((await noDsSave.json()) as { code: string }).code).toBe(
          "no_data_source_blocks",
        );

        // 6. Conversation draft: participant B can read, non-participant C gets 404, non-participant cannot bind
        const toolsA = pageTools({
          store: pageStore,
          ownerUserId: userAId,
          agentId,
          channelId: chanId,
        });
        const pageCreate = toolsA.find((t) => t.name === "page_create");
        if (!pageCreate) throw new Error("page_create tool missing");
        const draftRaw = (await pageCreate.execute({
          ownerScope: "draft",
          title: "Rascunho na conversa",
          document: {
            schemaVersion: 1,
            blocks: [
              {
                id: "b1",
                component: "Text",
                props: { content: "Olá conversa" },
              },
            ],
          },
        })) as string;
        const draftToolResult = (
          JSON.parse(draftRaw) as {
            page: { id: string; ownerScope: string; channelId: string | null };
          }
        ).page;
        const draftPageId = draftToolResult.id;
        expect(draftToolResult.ownerScope).toBe("draft");
        expect(draftToolResult.channelId).toBe(chanId);

        const bReadDraft = await appB.request(`/api/pages/${draftPageId}`);
        expect(bReadDraft.status).toBe(200);
        const cReadDraft = await appC.request(`/api/pages/${draftPageId}`);
        expect(cReadDraft.status).toBe(404);

        const cBindDraft = await appC.request("/api/pages", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            ownerScope: "draft",
            channelId: chanId,
            title: "Intruso tentando vincular",
            document: {
              schemaVersion: 1,
              blocks: [{ id: "x", component: "Text", props: { content: "x" } }],
            },
          }),
        });
        expect(cBindDraft.status).toBe(404);

        // 7. Edit proposal -> accept persists tokensUsed > 0 + GET /api/pages additive fields + paginated versions with actorName
        const editRes = await appA.request(`/api/pages/${pageId}/edits`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            blockId: "txt-1",
            instruction: "Melhore o texto",
          }),
        });
        expect(editRes.status).toBe(201);
        const editBody = (await editRes.json()) as {
          editId: string;
          agentId: string;
          summary: string;
        };
        expect(editBody.agentId).toBe(agentId);
        expect(editBody.summary).not.toContain("txt-1");

        const acceptRes = await appA.request(
          `/api/pages/${pageId}/edits/${editBody.editId}/accept`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({}),
          },
        );
        expect(acceptRes.status).toBe(200);

        const listRes = await appA.request(`/api/pages?projectId=${projAId}`);
        expect(listRes.status).toBe(200);
        const listBody = (await listRes.json()) as {
          pages: Array<{
            id: string;
            refresh: unknown;
            appliedComments: number;
          }>;
        };
        const listedPage = listBody.pages.find((p) => p.id === pageId)!;
        expect(listedPage.refresh).toBeNull();
        expect(listedPage.appliedComments).toBe(0);

        const versionsPage1 = await appA.request(
          `/api/pages/${pageId}/versions?limit=2`,
        );
        expect(versionsPage1.status).toBe(200);
        const vp1 = (await versionsPage1.json()) as {
          versions: Array<{
            version: number;
            actorName: string;
            tokensUsed: number;
          }>;
          nextBefore: number | null;
          hasMore: boolean;
        };
        expect(vp1.versions.length).toBe(2);
        expect(vp1.hasMore).toBe(true);
        expect(vp1.nextBefore).toBe(vp1.versions[1]!.version);
        expect(vp1.versions[0]!.actorName).toBe("Agente Painel");
        expect(vp1.versions[0]!.tokensUsed).toBeGreaterThan(0);

        const versionsPage2 = await appA.request(
          `/api/pages/${pageId}/versions?before=${vp1.nextBefore}&limit=2`,
        );
        expect(versionsPage2.status).toBe(200);
        const vp2 = (await versionsPage2.json()) as {
          versions: Array<{ version: number; actorName: string }>;
          hasMore: boolean;
        };
        expect(vp2.versions.length).toBeGreaterThanOrEqual(1);
        expect(vp2.versions.every((v) => v.version < vp1.nextBefore!)).toBe(
          true,
        );

        // 8. Archiving page disables its linked automation
        const archiveRes = await appA.request(`/api/pages/${pageId}`, {
          method: "DELETE",
        });
        expect(archiveRes.status).toBe(200);
        const [autoRow] = await database
          .select({ enabled: automations.enabled })
          .from(automations)
          .where(eq(automations.id, saved1Body.automationId))
          .limit(1);
        expect(autoRow?.enabled).toBe(false);

        // Cleanup test records
        await database
          .delete(automations)
          .where(eq(automations.projectId, projAId));
        await database
          .delete(pageVersions)
          .where(eq(pageVersions.pageId, pageId));
        await database.delete(pages).where(eq(pages.id, pageId));
        await database.delete(pages).where(eq(pages.id, noDsPageId));
        await database.delete(pages).where(eq(pages.id, draftPageId));
        await database
          .delete(channelMemberships)
          .where(eq(channelMemberships.channelId, chanId));
        await database.delete(channels).where(eq(channels.id, chanId));
        await database
          .delete(projectAgents)
          .where(eq(projectAgents.projectId, projAId));
        await database
          .delete(projectMembers)
          .where(eq(projectMembers.projectId, projAId));
        await database
          .delete(projectMembers)
          .where(eq(projectMembers.projectId, projBId));
        await database.delete(projects).where(eq(projects.id, projAId));
        await database.delete(projects).where(eq(projects.id, projBId));
        await database.delete(agents).where(eq(agents.id, agentId));
        await database.delete(users).where(eq(users.id, userAId));
        await database.delete(users).where(eq(users.id, userBId));
        await database.delete(users).where(eq(users.id, userCId));
      } finally {
        await database.$client.close();
      }
    });
  },
);
