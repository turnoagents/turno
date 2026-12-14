import { describe, expect, test } from "bun:test";
import type { MiddlewareHandler } from "hono";
import type { AppVariables } from "../src/auth/guards";
import { createPageRoutes } from "../src/pages/routes";
import {
  replaceSingleBlock,
  sanitizePageDocument,
} from "../src/pages/sanitize";
import type { PageStore } from "../src/pages/store";

function createInMemoryPageStore(): PageStore {
  const pages = new Map<string, any>();
  const versions = new Map<string, any[]>();
  const comments = new Map<string, any[]>();

  return {
    actorCanAccessProject: async () => true,
    agentCanAccessProject: async () => true,
    listPages: async () => [...pages.values()],
    createPage: async (input) => {
      const doc = sanitizePageDocument(input.document);
      const id = `page_${pages.size + 1}`;
      const now = new Date().toISOString();
      const page = {
        id,
        ownerScope: input.ownerScope,
        projectId: input.projectId ?? null,
        title: input.title,
        currentVersion: 1,
        createdByKind: input.createdByKind,
        createdById: input.createdById,
        ownerAgentId: input.ownerAgentId ?? null,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
      };
      const ver = {
        id: `${id}_v1`,
        pageId: id,
        version: 1,
        document: doc,
        authorKind: input.createdByKind,
        authorId: input.createdById,
        reason: input.reason ?? "criação inicial",
        createdAt: now,
      };
      pages.set(id, page);
      versions.set(id, [ver]);
      comments.set(id, []);
      return { page, version: ver };
    },
    getPage: async (_actor, pageId) => {
      const page = pages.get(pageId);
      const list = versions.get(pageId) ?? [];
      const latest = list[list.length - 1];
      return {
        ...page,
        document: latest.document,
        sources: [],
        refresh: null,
        approvals: [],
        comments: comments.get(pageId) ?? [],
      };
    },
    getPageForAgent: async (_agentId, pageId) => {
      const page = pages.get(pageId);
      const list = versions.get(pageId) ?? [];
      return { page, document: list[list.length - 1].document };
    },
    updateDocument: async (input) => {
      const page = pages.get(input.pageId);
      const doc = sanitizePageDocument(input.document);
      const nextVer = page.currentVersion + 1;
      const now = new Date().toISOString();
      page.currentVersion = nextVer;
      page.updatedAt = now;
      const ver = {
        id: `${page.id}_v${nextVer}`,
        pageId: page.id,
        version: nextVer,
        document: doc,
        authorKind: input.authorKind,
        authorId: input.authorId,
        reason: input.reason ?? null,
        createdAt: now,
      };
      versions.get(page.id)!.push(ver);
      return { page: { ...page }, version: ver };
    },
    listVersions: async (_actor, pageId) =>
      [...(versions.get(pageId) ?? [])].reverse(),
    restoreVersion: async (actor, pageId, targetVersion) => {
      const page = pages.get(pageId);
      const target = versions
        .get(pageId)!
        .find((v) => v.version === targetVersion);
      const nextVer = page.currentVersion + 1;
      const now = new Date().toISOString();
      page.currentVersion = nextVer;
      page.updatedAt = now;
      const ver = {
        id: `${page.id}_v${nextVer}`,
        pageId: page.id,
        version: nextVer,
        document: target.document,
        authorKind: "person",
        authorId: actor.id,
        reason: `restaurada da versão v${targetVersion}`,
        createdAt: now,
      };
      versions.get(page.id)!.push(ver);
      return { page: { ...page }, version: ver };
    },
    createComment: async (actor, input) => {
      const page = pages.get(input.pageId);
      const list = versions.get(input.pageId)!;
      const now = new Date().toISOString();
      const comment = {
        id: `c_${(comments.get(input.pageId) ?? []).length + 1}`,
        pageId: input.pageId,
        blockId: input.blockId,
        authorId: actor.id,
        text: input.text,
        status: "applying",
        appliedVersion: null,
        error: null,
        createdAt: now,
        updatedAt: now,
      };
      comments.get(input.pageId)!.push(comment);
      return {
        comment,
        page: { ...page },
        document: list[list.length - 1].document,
      };
    },
    finishComment: async (commentId, update) => {
      for (const list of comments.values()) {
        const found = list.find((c) => c.id === commentId);
        if (found) {
          found.status = update.status;
          found.appliedVersion = update.appliedVersion ?? null;
          found.error = update.error ?? null;
          return found;
        }
      }
      throw new Error("comment not found");
    },
  } as unknown as PageStore;
}

describe("Canvas → Save to project (v1) → Comment block (v2) → Restore (v3)", () => {
  test("full lifecycle preserves untouched blocks and appends restore as v3", async () => {
    const store = createInMemoryPageStore();
    const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
      c,
      next,
    ) => {
      c.set("actor", {
        id: "user_1",
        role: "user",
        email: "a@b.com",
        name: "Ana",
      } as any);
      await next();
    };
    const app = createPageRoutes({
      store,
      requireUser,
      complete: async () =>
        JSON.stringify({
          id: "blk-1",
          component: "Text",
          props: { text: "Resumo revisado" },
        }),
    });

    // 1. Save canvas to project -> v1
    const createRes = await app.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ownerScope: "project",
        projectId: "proj_1",
        title: "Painel Q4",
        document: {
          schemaVersion: 1,
          blocks: [
            {
              id: "blk-1",
              component: "Text",
              props: { text: "Resumo original" },
            },
            {
              id: "blk-2",
              component: "Text",
              props: { text: "Bloco intacto" },
            },
          ],
        },
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as any;
    expect(created.page.currentVersion).toBe(1);

    // 2. Comment on blk-1 -> v2 changing only blk-1
    const commentRes = await app.request(`/${created.page.id}/comments`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ blockId: "blk-1", text: "Deixe mais direto" }),
    });
    expect(commentRes.status).toBe(201);
    const commented = (await commentRes.json()) as any;
    expect(commented.version).toBe(2);
    expect(commented.document.blocks[0].props.text).toBe("Resumo revisado");
    expect(commented.document.blocks[1].props.text).toBe("Bloco intacto");

    // 3. Restore v1 -> v3 with v1's document
    const restoreRes = await app.request(`/${created.page.id}/restore`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ version: 1 }),
    });
    expect(restoreRes.status).toBe(200);
    const restored = (await restoreRes.json()) as any;
    expect(restored.page.currentVersion).toBe(3);
    expect(restored.version.document.blocks[0].props.text).toBe(
      "Resumo original",
    );
    expect(restored.version.document.blocks[1].props.text).toBe(
      "Bloco intacto",
    );

    // Sanity check on replaceSingleBlock
    const replaced = replaceSingleBlock(created.version.document, "blk-1", {
      id: "blk-1",
      component: "Text",
      props: { text: "Alterado" },
    });
    expect(replaced.blocks[1]).toEqual(created.version.document.blocks[1]);
  });
});
