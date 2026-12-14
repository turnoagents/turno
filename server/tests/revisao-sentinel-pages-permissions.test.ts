import { afterAll, describe, expect, test } from "bun:test";
import { eq, inArray } from "drizzle-orm";
import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import type { ApprovalRecord } from "../src/approvals/types";
import type { AppVariables } from "../src/auth/guards";
import { createDatabase } from "../src/db/client";
import {
  agents,
  pageComments,
  pages,
  pageVersions,
  projectAgents,
  projectMembers,
  projects,
  users,
} from "../src/db/schema";
import { createEmailRateLimiter } from "../src/email/rate-limit";
import { PageNotFoundError, PagePermissionError } from "../src/pages/errors";
import { createPageRoutes } from "../src/pages/routes";
import { createPageStore, type PageActor } from "../src/pages/store";
import { handleScheduledPageRefresh, pageTools } from "../src/pages/tools";

/**
 * Revisão Sentinel (#774/#786): permissões reais no Postgres, limite de edições e ferramentas.
 * Roda só com TEST_DATABASE_URL; os dados usam um sufixo único e são apagados no fim.
 */

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const suffix = crypto.randomUUID().slice(0, 8);
const aliceId = `u_page_alice_${suffix}`;
const bobId = `u_page_bob_${suffix}`;
const adminId = `u_page_admin_${suffix}`;
const projectId = `proj_page_${suffix}`;
const otherProjectId = `proj_page_other_${suffix}`;
const botId = `bot_page_${suffix}`;
const outBotId = `bot_page_out_${suffix}`;

const DOC = {
  schemaVersion: 1,
  blocks: [
    { id: "titulo", component: "Title", props: { text: "Vendas da semana" } },
    { id: "resumo", component: "Text", props: { text: "Receita estável." } },
    {
      id: "grafico",
      component: "Chart",
      props: {
        data: [{ dia: "seg", valor: 10 }],
        xKey: "dia",
        series: [{ key: "valor", label: "Receita" }],
      },
    },
  ],
} as const;

const alice: PageActor = { id: aliceId, role: "user" };
const bob: PageActor = { id: bobId, role: "user" };
const admin: PageActor = { id: adminId, role: "admin" };

function approval(input: {
  id: string;
  ownerUserId: string;
  botId: string;
  status?: string;
}): ApprovalRecord {
  return {
    id: input.id,
    ownerUserId: input.ownerUserId,
    status: input.status ?? "pending",
    action: {
      botId: input.botId,
      toolRef: "tool",
      effect: "write",
      scope: "x",
      threadId: "t",
      policy: { reason: "ok" },
    },
    createdAt: new Date(),
  } as unknown as ApprovalRecord;
}

function fakeRoutines(created: unknown[]) {
  return {
    async create(input: Record<string, unknown>) {
      created.push(input);
      return {
        id: `routine_${crypto.randomUUID()}`,
        ownerUserId: input.ownerUserId,
        agentId: input.agentId,
        channelId: "ch_1",
        instruction: input.instruction,
        title: input.title ?? null,
        goalId: null,
        pageId: input.pageId ?? null,
        cron: input.cron,
        timezone: (input.timezone as string) ?? "UTC",
        everyNWeeks: null,
        anchorAt: null,
        enabled: true,
        nextRunAt: new Date(Date.now() + 60_000),
        lastRunAt: null,
        createdAt: new Date(),
      };
    },
  } as never;
}

function mountRoutes(
  store: ReturnType<typeof createPageStore>,
  actor: { current: PageActor },
  options: {
    complete?: (prompt: string) => Promise<string>;
    routines?: unknown;
    limiter?: ReturnType<typeof createEmailRateLimiter>;
    openConversation?: (input: {
      actor: PageActor;
      page: unknown;
      text: string;
    }) => Promise<unknown>;
  } = {},
) {
  const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
    c,
    next,
  ) => {
    c.set("actor", {
      id: actor.current.id,
      email: `${actor.current.id}@example.com`,
      name: actor.current.id,
      role: actor.current.role,
    });
    await next();
  };
  const app = new Hono<{ Variables: AppVariables }>();
  app.route(
    "/api/pages",
    createPageRoutes({
      store,
      requireUser,
      ...(options.complete ? { complete: options.complete } : {}),
      ...(options.routines ? { routines: options.routines as never } : {}),
      ...(options.limiter ? { commentLimiter: options.limiter } : {}),
      ...(options.openConversation
        ? { openConversation: options.openConversation as never }
        : {}),
    }),
  );
  return app;
}

const changedTitle = JSON.stringify({
  id: "titulo",
  component: "Title",
  props: { text: "Vendas da semana (revisado)" },
});

if (TEST_DATABASE_URL)
  describe("permissões de Páginas no Postgres", () => {
    const db = TEST_DATABASE_URL ? createDatabase(TEST_DATABASE_URL) : null;
    if (!db) throw new Error("TEST_DATABASE_URL ausente");
    const store = createPageStore(db, {
      listApprovals: async (ownerUserId) => [
        approval({ id: `appr_a_${suffix}`, ownerUserId: aliceId, botId }),
        approval({ id: `appr_b_${suffix}`, ownerUserId: bobId, botId }),
        approval({
          id: `appr_done_${suffix}`,
          ownerUserId: aliceId,
          botId,
          status: "completed",
        }),
        approval({
          id: `appr_out_${suffix}`,
          ownerUserId: aliceId,
          botId: outBotId,
        }),
      ],
    });
    let pageId = "";

    test("semeia usuários, projeto, agentes e a página", async () => {
      await db.insert(users).values([
        { id: aliceId, email: `${aliceId}@example.com`, name: "Alice" },
        { id: bobId, email: `${bobId}@example.com`, name: "Bob" },
        { id: adminId, email: `${adminId}@example.com`, name: "Admin" },
      ]);
      await db.insert(agents).values([
        { id: botId, name: "Bot Pages", type: "built_in", configuration: {} },
        { id: outBotId, name: "Bot Fora", type: "built_in", configuration: {} },
      ]);
      await db.insert(projects).values([
        { id: projectId, name: "Projeto Pages", ownerUserId: aliceId },
        { id: otherProjectId, name: "Projeto do Bob", ownerUserId: bobId },
      ]);
      await db
        .insert(projectMembers)
        .values({ projectId, userId: aliceId, role: "owner" });
      await db
        .insert(projectAgents)
        .values({ projectId, agentId: botId, addedByUserId: aliceId });
      const created = await store.createPage({
        ownerScope: "project",
        projectId,
        title: "Página do projeto",
        document: DOC,
        createdByKind: "person",
        createdById: aliceId,
        ownerAgentId: botId,
        actor: alice,
      });
      pageId = created.page.id;
      expect(created.page.currentVersion).toBe(1);
    });

    test("Bob (fora do projeto) recebe 404 em ler, versões, restaurar, comentar e escrever", async () => {
      await expect(store.getPage(bob, pageId)).rejects.toBeInstanceOf(
        PageNotFoundError,
      );
      await expect(store.listVersions(bob, pageId)).rejects.toBeInstanceOf(
        PageNotFoundError,
      );
      await expect(store.restoreVersion(bob, pageId, 1)).rejects.toBeInstanceOf(
        PageNotFoundError,
      );
      await expect(
        store.createComment(bob, { pageId, blockId: "titulo", text: "mude" }),
      ).rejects.toBeInstanceOf(PageNotFoundError);
      await expect(
        store.updateDocument({
          pageId,
          expectedVersion: 1,
          document: DOC,
          authorKind: "person",
          authorId: bobId,
          actor: bob,
        }),
      ).rejects.toBeInstanceOf(PageNotFoundError);
    });

    test("agente fora do projeto não lê nem atualiza; o agente do projeto lê", async () => {
      await expect(
        store.getPageForAgent(outBotId, pageId),
      ).rejects.toBeInstanceOf(PagePermissionError);
      await expect(
        store.updateDocument({
          pageId,
          expectedVersion: 1,
          document: DOC,
          authorKind: "agent",
          authorId: outBotId,
          agentId: outBotId,
        }),
      ).rejects.toBeInstanceOf(PagePermissionError);
      const read = await store.getPageForAgent(botId, pageId);
      expect(read.page.id).toBe(pageId);
    });

    test("admin lê qualquer projeto; criar em projeto alheio e agente fora são recusados", async () => {
      const seen = await store.getPage(admin, pageId);
      expect(seen.id).toBe(pageId);
      await expect(
        store.createPage({
          ownerScope: "project",
          projectId,
          title: "Invasão",
          document: DOC,
          createdByKind: "person",
          createdById: bobId,
          actor: bob,
        }),
      ).rejects.toBeInstanceOf(PageNotFoundError);
      await expect(
        store.createPage({
          ownerScope: "project",
          projectId,
          title: "Agente fora",
          document: DOC,
          createdByKind: "agent",
          createdById: outBotId,
          agentId: outBotId,
        }),
      ).rejects.toBeInstanceOf(PagePermissionError);
    });

    test("approvals do bloco são só as da pessoa e do agente do projeto", async () => {
      const view = await store.getPage(alice, pageId);
      expect(view.approvals.map((a) => a.id)).toEqual([`appr_a_${suffix}`]);
      await expect(store.getPage(bob, pageId)).rejects.toBeInstanceOf(
        PageNotFoundError,
      );
    });

    test("rotas: Bob 404 em ler, versões, restaurar e comentar", async () => {
      const actor = { current: bob };
      const app = mountRoutes(store, actor, {
        complete: async () => changedTitle,
      });
      for (const [method, path] of [
        ["GET", `/api/pages/${pageId}`],
        ["GET", `/api/pages/${pageId}/versions`],
        ["POST", `/api/pages/${pageId}/restore`],
        ["POST", `/api/pages/${pageId}/comments`],
      ] as const) {
        const res = await app.request(path, {
          method,
          headers: { "content-type": "application/json" },
          ...(method === "POST"
            ? {
                body: JSON.stringify({
                  version: 1,
                  blockId: "titulo",
                  text: "x",
                }),
              }
            : {}),
        });
        expect(res.status).toBe(404);
      }
    });

    test("comentário muda só o bloco e restaurar v1 gera v3 com o documento da v1", async () => {
      const actor = { current: alice };
      const app = mountRoutes(store, actor, {
        complete: async () => changedTitle,
      });
      const res = await app.request(`/api/pages/${pageId}/comments`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          blockId: "titulo",
          text: "Deixe o título mais direto",
        }),
      });
      expect(res.status).toBe(201);
      const body = (await res.json()) as {
        version: number;
        document: {
          blocks: Array<{ id: string; props: Record<string, unknown> }>;
        };
      };
      expect(body.version).toBe(2);
      expect(body.document.blocks[0]?.props.text).toBe(
        "Vendas da semana (revisado)",
      );
      expect(body.document.blocks[1]).toMatchObject({
        id: "resumo",
        props: { text: "Receita estável." },
      });
      expect(body.document.blocks[2]).toMatchObject({ id: "grafico" });

      const restored = await app.request(`/api/pages/${pageId}/restore`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ version: 1 }),
      });
      expect(restored.status).toBe(200);
      const restoredBody = (await restored.json()) as {
        version: { version: number };
        page: { currentVersion: number };
      };
      expect(restoredBody.version.version).toBe(3);
      expect(restoredBody.page.currentVersion).toBe(3);
      const current = await store.getPage(alice, pageId);
      expect(current.document.blocks[0]?.props.text).toBe("Vendas da semana");
    });

    test("agendar para agente fora do projeto é recusado com 403", async () => {
      const created: unknown[] = [];
      const actor = { current: alice };
      const app = mountRoutes(store, actor, {
        routines: fakeRoutines(created),
      });
      const res = await app.request(`/api/pages/${pageId}/schedule`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ cron: "0 9 * * *", agentId: outBotId }),
      });
      expect(res.status).toBe(403);
      expect(created).toHaveLength(0);
      await expect(
        handleScheduledPageRefresh({
          store,
          pageId,
          agentId: outBotId,
          replyText: JSON.stringify(DOC),
        }),
      ).rejects.toBeInstanceOf(PagePermissionError);
    });

    test("criar pela rota com ownerAgentId de fora do projeto é recusado com 403", async () => {
      const actor = { current: alice };
      const app = mountRoutes(store, actor);
      const res = await app.request("/api/pages", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ownerScope: "project",
          projectId,
          title: "Página com agente de fora",
          document: DOC,
          ownerAgentId: outBotId,
        }),
      });
      expect(res.status).toBe(403);
    });

    test("Pergunte sobre esta página devolve a conversa e o pageId certos", async () => {
      const actor = { current: alice };
      const seen: unknown[] = [];
      const app = mountRoutes(store, actor, {
        openConversation: async (input) => {
          seen.push(input.page);
          return {
            channelId: "ch_page",
            threadId: "th_page",
            agentId: botId,
            pageId,
          };
        },
      });
      const res = await app.request(`/api/pages/${pageId}/ask`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: "O que mudou?" }),
      });
      expect(res.status).toBe(201);
      expect((await res.json()).pageId).toBe(pageId);
      expect((seen[0] as { id: string }).id).toBe(pageId);
    });

    test("limite: falha do modelo não consome cota; rajada de 25 com limite 20 barra 5 com 429", async () => {
      const actor = { current: alice };
      const limiter = createEmailRateLimiter({ max: 2, windowMs: 60 * 60_000 });
      let failModel = true;
      const app = mountRoutes(store, actor, {
        limiter,
        complete: async () => {
          if (failModel) throw new Error("model down");
          return changedTitle;
        },
      });
      const call = () =>
        app.request(`/api/pages/${pageId}/comments`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ blockId: "titulo", text: "falhe" }),
        });
      expect((await call()).status).toBe(500);
      expect((await call()).status).toBe(500);
      // Com limite 2, duas falhas do modelo não consomem a cota: a terceira passa após recuperação.
      failModel = false;
      const recovered = await call();
      expect(recovered.status).toBe(201);

      // Rajada: check+record sem await entre eles, então 20 passam e 5 batem no 429.
      const burstLimiter = createEmailRateLimiter({
        max: 20,
        windowMs: 60 * 60_000,
      });
      const burst = mountRoutes(store, actor, {
        limiter: burstLimiter,
        complete: async () => changedTitle,
      });
      const results = await Promise.all(
        Array.from({ length: 25 }, () =>
          burst.request(`/api/pages/${pageId}/comments`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ blockId: "titulo", text: "rajada" }),
          }),
        ),
      );
      expect(results.filter((r) => r.status === 429)).toHaveLength(5);
      expect(results.filter((r) => r.status !== 429)).toHaveLength(20);
    }, 60_000);

    test("ferramentas page_*: página apagada, sem permissão e agente fora são Refused", async () => {
      const tools = pageTools({
        store,
        routines: fakeRoutines([]),
        ownerUserId: aliceId,
        agentId: botId,
      });
      const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
      const missing = `page_${suffix}_missing`;
      expect(await byName.page_read!.execute({ pageId: missing })).toContain(
        "Refused.",
      );
      expect(
        await byName.page_update_blocks!.execute({
          pageId: missing,
          expectedVersion: 1,
          document: DOC,
        }),
      ).toContain("Refused.");
      expect(
        await byName.page_schedule_refresh!.execute({
          pageId: missing,
          cron: "0 9 * * *",
        }),
      ).toContain("Refused.");

      const outside = pageTools({
        store,
        routines: fakeRoutines([]),
        ownerUserId: aliceId,
        agentId: outBotId,
      });
      const outsideByName = Object.fromEntries(outside.map((t) => [t.name, t]));
      expect(
        await outsideByName.page_schedule_refresh!.execute({
          pageId,
          cron: "0 9 * * *",
        }),
      ).toContain("Refused.");
      expect(
        await outsideByName.page_update_blocks!.execute({
          pageId,
          expectedVersion: 1,
          document: DOC,
        }),
      ).toContain("Refused.");
    });

    afterAll(async () => {
      await db
        .delete(pageComments)
        .where(eq(pageComments.pageId, pageId))
        .catch(() => undefined);
      await db
        .delete(pageVersions)
        .where(eq(pageVersions.pageId, pageId))
        .catch(() => undefined);
      await db
        .delete(pages)
        .where(inArray(pages.projectId, [projectId, otherProjectId]))
        .catch(() => undefined);
      await db
        .delete(projectAgents)
        .where(eq(projectAgents.projectId, projectId))
        .catch(() => undefined);
      await db
        .delete(projectMembers)
        .where(eq(projectMembers.projectId, projectId))
        .catch(() => undefined);
      await db
        .delete(projects)
        .where(inArray(projects.id, [projectId, otherProjectId]))
        .catch(() => undefined);
      await db
        .delete(agents)
        .where(inArray(agents.id, [botId, outBotId]))
        .catch(() => undefined);
      await db
        .delete(users)
        .where(inArray(users.id, [aliceId, bobId, adminId]))
        .catch(() => undefined);
      await db.$client.close();
    });
  });
