/**
 * Postgres integration tests for Event-Driven Automations (#684 — Task 57):
 * 1. Persistence across engine restart: create automation -> instantiate a brand-new engine
 *    against the same Postgres database -> automation still exists and fires.
 * 2. DB-level idempotency (`ON CONFLICT DO NOTHING` on `(automation_id, event_id, action_kind)`):
 *    dispatching the same event twice (even across two separate engine instances) executes once.
 * 3. Privacy & authorization: person B cannot list, edit, delete, or read runs of A's automation
 *    (receives 404 on HTTP routes), and `GET /api/automations/triggers` only returns the requesting
 *    actor's connected external integrations.
 * 4. `ask_agent` daily cap survives engine restart (counted in `automation_runs` in Postgres).
 */

import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import type { AppVariables } from "../src/auth/guards";
import { createAutomationEngine } from "../src/automations/engine";
import { createAutomationRoutes } from "../src/automations/routes";
import { createDatabase } from "../src/db/client";
import { automationRuns, automations } from "../src/db/schema/automations";

const DATABASE_URL = process.env.TEST_DATABASE_URL?.trim();
const describeDb = DATABASE_URL ? describe : describe.skip;

describeDb(
  "#684 Automations Postgres persistence, idempotency & privacy",
  () => {
    const database = DATABASE_URL
      ? createDatabase(DATABASE_URL)
      : (null as never);
    const createdAutomationIds: string[] = [];

    afterAll(async () => {
      if (!database || createdAutomationIds.length === 0) return;
      await database
        .delete(automationRuns)
        .where(inArray(automationRuns.automationId, createdAutomationIds));
      await database
        .delete(automations)
        .where(inArray(automations.id, createdAutomationIds));
      // The pool this file opens is the file's to close; the suite checks every integration file.
      await database.$client.end({ timeout: 5 }).catch(() => {});
    });

    function buildHttpApp(
      engine: ReturnType<typeof createAutomationEngine>,
      externalByActor: Record<string, Set<string>>,
    ) {
      const app = new Hono<{ Variables: AppVariables }>();
      const requireUser: MiddlewareHandler<{
        Variables: AppVariables;
      }> = async (c, next) => {
        const userId = c.req.header("x-test-user") ?? "user-a";
        c.set("actor", {
          id: userId,
          email: `${userId}@example.test`,
          name: userId,
          role: "member",
        } as AppVariables["actor"]);
        await next();
      };
      app.route(
        "/api/automations",
        createAutomationRoutes({
          engine,
          requireUser,
          connectedExternalTriggers: (actorId) =>
            externalByActor[actorId] ?? new Set(["webhook"]),
        }),
      );
      return app;
    }

    test("1) Automation persists across engine restart and fires on the new instance", async () => {
      const projectId = `proj_${randomUUID()}`;
      const userA = `user_a_${randomUUID()}`;
      const notified: string[] = [];

      const engine1 = createAutomationEngine({
        database,
        canAccessProject: (uid, pid) => uid === userA && pid === projectId,
      });

      const created = await engine1.createAutomation(userA, {
        name: "Avisar quando tarefa mudar",
        projectId,
        triggerType: "task.status_changed",
        actions: [
          {
            kind: "notify_person",
            userId: userA,
            message: "Tarefa atualizada",
          },
        ],
      });
      createdAutomationIds.push(created.id);

      // Simulate process restart: brand-new engine instance sharing only Postgres.
      const engine2 = createAutomationEngine({
        database,
        canAccessProject: (uid, pid) => uid === userA && pid === projectId,
        notifyPerson: async ({ userId, message }) => {
          notified.push(`${userId}:${message}`);
        },
      });

      const listedAfterRestart = await engine2.listAutomations(userA);
      expect(listedAfterRestart.some((a) => a.id === created.id)).toBe(true);

      const runs = await engine2.dispatchEvent({
        id: `evt_restart_${randomUUID()}`,
        type: "task.status_changed",
        projectId,
        fromStatus: "todo",
        toStatus: "done",
      });
      expect(runs).toHaveLength(1);
      expect(runs[0]?.outcome).toBe("ok");
      expect(notified).toEqual([`${userA}:Tarefa atualizada`]);
    });

    test("2) Duplicate event executes exactly once across two engine instances (DB unique constraint)", async () => {
      const projectId = `proj_${randomUUID()}`;
      const userA = `user_a_${randomUUID()}`;
      let executions = 0;

      const makeEngine = () =>
        createAutomationEngine({
          database,
          canAccessProject: (uid, pid) => uid === userA && pid === projectId,
          notifyPerson: async () => {
            executions += 1;
          },
        });

      const engine1 = makeEngine();
      const auto = await engine1.createAutomation(userA, {
        name: "Idempotência DB",
        projectId,
        triggerType: "task.created",
        actions: [{ kind: "notify_person", userId: userA, message: "Criada" }],
      });
      createdAutomationIds.push(auto.id);

      const sharedEventId = `evt_dup_${randomUUID()}`;
      const first = await engine1.dispatchEvent({
        id: sharedEventId,
        type: "task.created",
        projectId,
      });
      expect(first[0]?.outcome).toBe("ok");
      expect(executions).toBe(1);

      // Second replica / restarted engine receives the exact same event ID.
      const engine2 = makeEngine();
      const second = await engine2.dispatchEvent({
        id: sharedEventId,
        type: "task.created",
        projectId,
      });
      expect(second[0]?.outcome).toBe("skipped_duplicate");
      expect(executions).toBe(1);

      const dbRuns = await database
        .select()
        .from(automationRuns)
        .where(eq(automationRuns.automationId, auto.id));
      expect(dbRuns).toHaveLength(1);
    });

    test("3) Person B cannot view, edit, delete, or read runs of A's automation (404), and /triggers is per-actor", async () => {
      const projectA = `proj_${randomUUID()}`;
      const userA = `user_a_${randomUUID()}`;
      const userB = `user_b_${randomUUID()}`;

      const engine = createAutomationEngine({
        database,
        canAccessProject: (uid, pid) => uid === userA && pid === projectA,
      });

      const autoA = await engine.createAutomation(userA, {
        name: "Privada de A",
        projectId: projectA,
        triggerType: "task.created",
        actions: [{ kind: "notify_person", userId: userA, message: "oi" }],
      });
      createdAutomationIds.push(autoA.id);

      const app = buildHttpApp(engine, {
        [userA]: new Set(["webhook", "github", "slack"]),
        [userB]: new Set(["webhook"]),
      });

      // Person B lists -> does NOT see A's automation
      const listB = await app.request("/api/automations", {
        headers: { "x-test-user": userB },
      });
      expect(listB.status).toBe(200);
      const listBJson = (await listB.json()) as {
        automations: Array<{ id: string }>;
      };
      expect(listBJson.automations.some((a) => a.id === autoA.id)).toBe(false);

      // Person B tries PATCH, DELETE, GET /:id/runs -> all 404
      const patchB = await app.request(`/api/automations/${autoA.id}`, {
        method: "PATCH",
        headers: { "x-test-user": userB, "content-type": "application/json" },
        body: JSON.stringify({ name: "Sequestrada" }),
      });
      expect(patchB.status).toBe(404);

      const runsB = await app.request(`/api/automations/${autoA.id}/runs`, {
        headers: { "x-test-user": userB },
      });
      expect(runsB.status).toBe(404);

      const deleteB = await app.request(`/api/automations/${autoA.id}`, {
        method: "DELETE",
        headers: { "x-test-user": userB },
      });
      expect(deleteB.status).toBe(404);

      // GET /triggers: A sees github & slack; B does NOT see A's github or slack
      const triggersA = (await (
        await app.request("/api/automations/triggers", {
          headers: { "x-test-user": userA },
        })
      ).json()) as { triggers: Array<{ type: string }> };
      expect(triggersA.triggers.some((t) => t.type === "github")).toBe(true);
      expect(triggersA.triggers.some((t) => t.type === "slack")).toBe(true);

      const triggersB = (await (
        await app.request("/api/automations/triggers", {
          headers: { "x-test-user": userB },
        })
      ).json()) as { triggers: Array<{ type: string }> };
      expect(triggersB.triggers.some((t) => t.type === "github")).toBe(false);
      expect(triggersB.triggers.some((t) => t.type === "slack")).toBe(false);
    });

    test("4) ask_agent daily cap is enforced in Postgres even after engine restart", async () => {
      const projectId = `proj_${randomUUID()}`;
      const userA = `user_a_${randomUUID()}`;
      const fixedNow = () => new Date("2026-12-08T15:00:00.000Z");
      let aiCalls = 0;

      const makeEngine = () =>
        createAutomationEngine({
          database,
          now: fixedNow,
          canAccessProject: (uid, pid) => uid === userA && pid === projectId,
          askAgent: async () => {
            aiCalls += 1;
            return {
              summary: `Resumo #${aiCalls}`,
              tokensUsed: 150,
              costUsd: 0.002,
            };
          },
        });

      const engine1 = makeEngine();
      const auto = await engine1.createAutomation(userA, {
        name: "Teto diário IA",
        projectId,
        triggerType: "project.file_added",
        actions: [
          {
            kind: "ask_agent",
            agentId: "bot-1",
            instruction: "Resumir arquivo",
            maxRunsPerDay: 2,
          },
        ],
      });
      createdAutomationIds.push(auto.id);

      const r1 = await engine1.dispatchEvent({
        id: `evt_ai_1_${randomUUID()}`,
        type: "project.file_added",
        projectId,
      });
      const r2 = await engine1.dispatchEvent({
        id: `evt_ai_2_${randomUUID()}`,
        type: "project.file_added",
        projectId,
      });
      expect(r1[0]?.outcome).toBe("ok");
      expect(r2[0]?.outcome).toBe("ok");
      expect(aiCalls).toBe(2);

      // Restart engine (new instance) -> 3rd call on the same day must hit daily cap!
      const engine2 = makeEngine();
      const r3 = await engine2.dispatchEvent({
        id: `evt_ai_3_${randomUUID()}`,
        type: "project.file_added",
        projectId,
      });
      expect(r3[0]?.outcome).toBe("skipped_daily_cap");
      expect(aiCalls).toBe(2);

      const stats = await engine2.getStatsToday(auto.id);
      expect(stats.runsToday).toBe(2);
      expect(stats.runsWithAiToday).toBe(2);
    });
  },
);
