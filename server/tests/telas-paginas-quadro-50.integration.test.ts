/**
 * Postgres integration tests for Tarefa 50 (P1 409 conflict, P2 draft save permissions,
 * Q3 @agent idempotency via atomic DB claim, and Q5 flow counts).
 *
 * Skips gracefully when `TEST_DATABASE_URL` is not configured.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { createAutomationEngine } from "../src/automations/engine";
import {
  readBoardFlowStats,
  syncBoardFlowAutomations,
} from "../src/boards/ask-and-flow";
import { createBoardStore } from "../src/boards/store";
import { createDatabase } from "../src/db/client";
import { projects, users } from "../src/db/schema";
import { createPageEditProposalStore } from "../src/pages/edits";
import { PageVersionConflictError } from "../src/pages/errors";
import { createPageStore } from "../src/pages/store";

const HAS_TEST_DB = Boolean(process.env.TEST_DATABASE_URL);
const describeDb = HAS_TEST_DB ? describe : describe.skip;
const database = HAS_TEST_DB
  ? createDatabase(process.env.TEST_DATABASE_URL!)
  : null;

describeDb("Tarefa 50 — Integração Postgres (P1, P2, Q3, Q5)", () => {
  afterAll(async () => {
    await database?.$client.close();
  });

  test("P1: accept edit returns 409 conflict when page version moved ahead in Postgres", async () => {
    const db = database!;
    const pageStore = createPageStore(db);
    const proposalStore = createPageEditProposalStore();

    const actor = { id: "usr_int_1", role: "admin" as const };
    const created = await pageStore.createPage({
      ownerScope: "business",
      title: "Página Integração P1",
      document: {
        version: 1,
        blocks: [
          { id: "b1", component: "Markdown", props: { content: "Original" } },
        ],
      },
      createdByKind: "person",
      createdById: actor.id,
      actor,
    });

    const proposal = await proposalStore.propose({
      pageId: created.page.id,
      pageTitle: created.page.title,
      currentVersion: 1,
      document: created.version.document,
      blockId: "b1",
      actorId: actor.id,
      instruction: "Revisar",
      complete: async () =>
        JSON.stringify({
          id: "b1",
          component: "Markdown",
          props: { content: "Proposto" },
        }),
    });

    // Advance page to v2 directly in Postgres
    await pageStore.updateDocument({
      pageId: created.page.id,
      expectedVersion: 1,
      document: {
        version: 1,
        blocks: [
          {
            id: "b1",
            component: "Markdown",
            props: { content: "Editado por outra pessoa" },
          },
        ],
      },
      authorKind: "person",
      authorId: actor.id,
      source: "person",
      actor,
    });

    const latest = await pageStore.getPage(actor, created.page.id);
    await expect(
      proposalStore.accept({
        pageId: created.page.id,
        editId: proposal.editId,
        actorId: actor.id,
        expectedVersion: 1,
        currentVersion: latest.currentVersion,
        currentDocument: latest.document,
        saveVersion: async ({ expectedVersion, document, reason }) => {
          const saved = await pageStore.updateDocument({
            pageId: created.page.id,
            expectedVersion,
            document,
            authorKind: "agent",
            authorId: "page-edit",
            source: "agent",
            reason,
            actor,
          });
          return {
            page: saved.page,
            version: saved.version.version,
            document: saved.version.document,
          };
        },
      }),
    ).rejects.toThrow(PageVersionConflictError);
  });

  test("P2: saving a draft into a project rejects non-members with 404", async () => {
    const db = database!;
    const pageStore = createPageStore(db);

    const outsider = { id: "usr_outsider_50", role: "user" as const };
    const draft = await pageStore.createPage({
      // No conversation: since #774 (113) a draft tied to a conversation needs
      // its author to be in it, and this test is about saving into a project.
      ownerScope: "draft",
      title: "Rascunho de conversa",
      document: {
        version: 1,
        blocks: [
          { id: "b1", component: "Markdown", props: { content: "Notas" } },
        ],
      },
      createdByKind: "person",
      createdById: outsider.id,
      actor: outsider,
    });

    await expect(
      pageStore.saveDraftToProject({
        actor: outsider,
        pageId: draft.page.id,
        title: "Tentativa indevida",
        projectId: "prj_inexistente_ou_privado",
      }),
    ).rejects.toThrow();
  });

  test("Q3: claimCommentAgentTrigger in Postgres is atomic and idempotent", async () => {
    const db = database!;
    const boardStore = createBoardStore(db);

    const suffix = randomUUID();
    const userId = `usr_int_${suffix}`;
    const projectId = `prj_test_${suffix}`;
    await db.insert(users).values({
      id: userId,
      email: `${userId}@example.test`,
      name: "Integration",
    });
    await db
      .insert(projects)
      .values({ id: projectId, name: `Q3 ${suffix}`, ownerUserId: userId });

    const actor = { id: userId, role: "admin" as const };
    const created = await boardStore.createBoard({
      projectId,
      title: "Quadro Q3",
      document: {
        schemaVersion: 1,
        nodes: [
          {
            id: "n1",
            kind: "note",
            x: 100,
            y: 100,
            w: 220,
            h: 120,
            data: { text: "Nota Q3" },
          },
        ],
        edges: [],
      },
      createdByKind: "person",
      createdById: actor.id,
      actor,
    });

    const comment = await boardStore.createComment({
      actor,
      boardId: created.board.id,
      nodeId: "n1",
      text: "@agent revise esta nota",
    });

    const [firstClaim, secondClaim] = await Promise.all([
      boardStore.claimCommentAgentTrigger(comment.id),
      boardStore.claimCommentAgentTrigger(comment.id),
    ]);
    expect(Number(firstClaim) + Number(secondClaim)).toBe(1);
  });

  test("Q5: flow counts reflect runsToday and runsWithAiToday accurately", async () => {
    const engine = createAutomationEngine({
      canAccessProject: () => true,
      notifyPerson: async () => {},
    });

    const synced = await syncBoardFlowAutomations({
      boardId: "brd_int_q5",
      projectId: "prj_test_50",
      actorId: "usr_int_1",
      document: {
        schemaVersion: 1,
        nodes: [
          {
            id: "t1",
            kind: "trigger",
            x: 80,
            y: 80,
            w: 240,
            h: 120,
            data: { triggerType: "task.created", enabled: true },
          },
          {
            id: "a1",
            kind: "action",
            x: 400,
            y: 80,
            w: 240,
            h: 120,
            data: {
              actionKind: "notify_person",
              actionConfig: { userId: "usr_int_1", message: "Nova tarefa" },
            },
          },
        ],
        edges: [{ id: "e1", from: "t1", to: "a1" }],
      },
      engine,
    });

    await engine.dispatchEvent({
      id: "evt_int_q5_1",
      type: "task.created",
      projectId: "prj_test_50",
      payload: { taskId: "tsk_int_1" },
    });

    const stats = await readBoardFlowStats({
      actorId: "usr_int_1",
      automationId: synced.automations[0]!.id,
      engine,
    });
    expect(stats.runsToday).toBe(1);
    expect(stats.runsWithAiToday).toBe(0);
  });
});
