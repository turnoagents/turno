import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import type { MiddlewareHandler } from "hono";
import type { AppVariables } from "../src/auth/guards";
import { createDatabase } from "../src/db/client";
import {
  agentProfiles,
  agents,
  knowledgeBases,
  knowledgeDocuments,
  users,
} from "../src/db/schema";
import type { DriveKnowledgeImport } from "../src/knowledge/drive";
import { createKnowledgeRoutes } from "../src/knowledge/routes";
import { createKnowledgeStorage } from "../src/knowledge/storage";
import { createKnowledgeStore } from "../src/knowledge/store";
import type { WorkQueue } from "../src/work/queue";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `knowledge-routes-${randomUUID()}`;
const createdUsers: string[] = [];
const createdAgents: string[] = [];
const createdBases: string[] = [];
let storageRoot = "";

afterEach(async () => {
  for (const baseId of createdBases.splice(0)) {
    await database.delete(knowledgeBases).where(eq(knowledgeBases.id, baseId));
  }
  for (const agentId of createdAgents.splice(0)) {
    await database.delete(agents).where(eq(agents.id, agentId));
  }
  for (const userId of createdUsers.splice(0)) {
    await database.delete(users).where(eq(users.id, userId));
  }
  if (storageRoot) {
    await rm(storageRoot, { recursive: true, force: true });
    storageRoot = "";
  }
});

afterAll(async () => {
  await database.$client.close();
});

async function person(role: "user" | "admin" = "user") {
  const id = `${prefix}-user-${randomUUID()}`;
  await database.insert(users).values({
    id,
    email: `${id}@example.test`,
    name: "Knowledge Route Person",
  });
  createdUsers.push(id);
  return { id, email: `${id}@example.test`, role };
}

async function bot(ownerUserId: string) {
  const id = `${prefix}-bot-${randomUUID()}`;
  await database.insert(agents).values({
    id,
    name: "Knowledge Route Bot",
    type: "built_in",
    configuration: {},
  });
  await database.insert(agentProfiles).values({
    agentId: id,
    ownerUserId,
    title: "Tester",
    roleDescription: "Tests the knowledge routes.",
    avatarSeed: id,
    visibility: "private",
  });
  createdAgents.push(id);
  return id;
}

async function harness(driveOverride?: DriveKnowledgeImport) {
  const offers: Array<{ kind: string; key: string }> = [];
  const cancels: string[] = [];
  const queue = {
    async offer(item: { kind: string; key: string }) {
      offers.push({ kind: item.kind, key: item.key });
      return "queued" as const;
    },
    async cancel(item: { key: string }) {
      cancels.push(item.key);
      return true;
    },
  } as unknown as WorkQueue;

  if (!storageRoot)
    storageRoot = await mkdtemp(join(tmpdir(), "knowledge-routes-"));
  const storage = createKnowledgeStorage(storageRoot);
  const store = createKnowledgeStore(database);
  const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
    context,
    next,
  ) => {
    const id = context.req.header("x-test-user") ?? "";
    const role =
      context.req.header("x-test-role") === "admin" ? "admin" : "user";
    context.set("actor", { id, email: `${id}@example.test`, role });
    await next();
  };
  const app = createKnowledgeRoutes({
    store,
    storage,
    queue,
    drive: driveOverride ?? ({} as DriveKnowledgeImport),
    requireUser,
  });
  return { app, store, storage, queue, offers, cancels };
}

async function createBase(
  store: ReturnType<typeof createKnowledgeStore>,
  owner: { id: string },
  scope: "person" | "company",
) {
  const base = await store.createBase({
    ownerType: scope,
    ownerUserId: scope === "person" ? owner.id : null,
    name: scope === "person" ? "Minha base" : "Base da empresa",
    createdBy: owner.id,
  });
  createdBases.push(base.id);
  return base;
}

function upload(
  app: Awaited<ReturnType<typeof harness>>["app"],
  baseId: string,
  user: string,
  text: string,
  role = "user",
) {
  const form = new FormData();
  form.set("file", new File([text], "policy.txt", { type: "text/plain" }));
  return app.request(`/bases/${baseId}/documents`, {
    method: "POST",
    headers: { "x-test-user": user, "x-test-role": role },
    body: form,
  });
}

describe("knowledge routes", () => {
  test("a person creates a base, uploads, lists and deletes the document", async () => {
    const owner = await person();
    const { app, store, offers, cancels } = await harness();
    const create = await app.request("/bases", {
      method: "POST",
      headers: { "x-test-user": owner.id, "content-type": "application/json" },
      body: JSON.stringify({ name: "Políticas", scope: "person" }),
    });
    expect(create.status).toBe(201);
    const created = (await create.json()) as { base: { id: string } };
    createdBases.push(created.base.id);

    const list = await app.request("/bases", {
      headers: { "x-test-user": owner.id },
    });
    expect(list.status).toBe(200);
    const listed = (await list.json()) as {
      bases: Array<{ id: string; role: string }>;
    };
    expect(listed.bases.find((base) => base.id === created.base.id)?.role).toBe(
      "owner",
    );

    const uploaded = await upload(
      app,
      created.base.id,
      owner.id,
      "Ação de cobrança em sete dias.",
    );
    expect(uploaded.status).toBe(201);
    const document = (await uploaded.json()) as { document: { id: string } };
    expect(offers).toHaveLength(1);
    expect(offers[0]?.key).toBe(document.document.id);

    const documents = await app.request(`/bases/${created.base.id}/documents`, {
      headers: { "x-test-user": owner.id },
    });
    expect(documents.status).toBe(200);
    const page = (await documents.json()) as {
      documents: Array<{ id: string; status: string }>;
    };
    expect(page.documents[0]?.id).toBe(document.document.id);
    expect(page.documents[0]?.status).toBe("queued");

    const removed = await app.request(`/documents/${document.document.id}`, {
      method: "DELETE",
      headers: { "x-test-user": owner.id },
    });
    expect(removed.status).toBe(204);
    expect(cancels).toContain(document.document.id);
    expect(await store.getDocument(document.document.id)).toBeNull();
    const files = await readdir(join(storageRoot, created.base.id)).catch(
      () => [],
    );
    expect(files).toEqual([]);
  });

  test("another person cannot see or open a personal base", async () => {
    const owner = await person();
    const other = await person();
    const { app, store } = await harness();
    const base = await createBase(store, owner, "person");
    const list = await app.request("/bases", {
      headers: { "x-test-user": other.id },
    });
    const listed = (await list.json()) as { bases: Array<{ id: string }> };
    expect(listed.bases.map((item) => item.id)).not.toContain(base.id);

    const read = await app.request(`/bases/${base.id}`, {
      headers: { "x-test-user": other.id },
    });
    expect(read.status).toBe(404);
    const uploadAttempt = await upload(app, base.id, other.id, "não deveria");
    expect(uploadAttempt.status).toBe(404);
  });

  test("a company base is read by a member but changed only by an admin", async () => {
    const admin = await person("admin");
    const member = await person();
    const { app, store } = await harness();
    const base = await createBase(store, admin, "company");

    const memberList = await app.request("/bases", {
      headers: { "x-test-user": member.id, "x-test-role": "user" },
    });
    const listed = (await memberList.json()) as {
      bases: Array<{ id: string; role: string }>;
    };
    expect(listed.bases.find((item) => item.id === base.id)?.role).toBe(
      "member",
    );

    const memberUpload = await upload(app, base.id, member.id, "sem permissão");
    expect(memberUpload.status).toBe(403);

    const adminUpload = await upload(
      app,
      base.id,
      admin.id,
      "permitido",
      "admin",
    );
    expect(adminUpload.status).toBe(201);

    const memberCreate = await app.request("/bases", {
      method: "POST",
      headers: { "x-test-user": member.id, "content-type": "application/json" },
      body: JSON.stringify({ name: "Outra empresa", scope: "company" }),
    });
    expect(memberCreate.status).toBe(403);
  });

  test("a Bot binding accepts company bases only and only from an administrator", async () => {
    const owner = await person();
    const admin = await person("admin");
    const { app, store } = await harness();
    const company = await createBase(store, admin, "company");
    const personal = await createBase(store, admin, "person");
    const agentId = await bot(owner.id);

    // The Bot's own owner is not enough: a bound base reaches visitors with no account.
    const byOwner = await app.request(`/agents/${agentId}/bases`, {
      method: "PUT",
      headers: { "x-test-user": owner.id, "content-type": "application/json" },
      body: JSON.stringify({ baseIds: [company.id] }),
    });
    expect(byOwner.status).toBe(403);

    const personalAttempt = await app.request(`/agents/${agentId}/bases`, {
      method: "PUT",
      headers: {
        "x-test-user": admin.id,
        "x-test-role": "admin",
        "content-type": "application/json",
      },
      body: JSON.stringify({ baseIds: [personal.id] }),
    });
    expect(personalAttempt.status).toBe(422);

    const accepted = await app.request(`/agents/${agentId}/bases`, {
      method: "PUT",
      headers: {
        "x-test-user": admin.id,
        "x-test-role": "admin",
        "content-type": "application/json",
      },
      body: JSON.stringify({ baseIds: [company.id] }),
    });
    expect(accepted.status).toBe(200);
    const body = (await accepted.json()) as { baseIds: string[] };
    expect(body.baseIds).toEqual([company.id]);

    // The owner can still read what the administrator bound to their Bot.
    const read = await app.request(`/agents/${agentId}/bases`, {
      headers: { "x-test-user": owner.id },
    });
    expect(read.status).toBe(200);
  });

  test("the Drive route hands the folder or the file list to the importer", async () => {
    const admin = await person("admin");
    const { app, store } = await harness({
      importFolder: async () => ({
        imported: 2,
        duplicates: 0,
        skipped: [],
        truncated: false,
      }),
      importFiles: async () => ({
        imported: 1,
        duplicates: 0,
        skipped: [],
        truncated: false,
      }),
      previewFolder: async () => ({
        files: [
          {
            id: "folder-2",
            name: "Contratos",
            mimeType: "application/vnd.google-apps.folder",
            webViewLink: null,
            sizeBytes: null,
            kind: "folder",
            supported: false,
          },
        ],
        bytes: 0,
        truncated: false,
      }),
    } as unknown as DriveKnowledgeImport);
    const base = await createBase(store, admin, "company");

    const preview = await app.request(`/bases/${base.id}/drive/preview`, {
      method: "POST",
      headers: {
        "x-test-user": admin.id,
        "x-test-role": "admin",
        "content-type": "application/json",
      },
      body: JSON.stringify({ folderId: "folder-1" }),
    });
    expect(preview.status).toBe(200);
    expect((await preview.json()) as { bytes: number }).toEqual({
      files: [
        {
          id: "folder-2",
          name: "Contratos",
          mimeType: "application/vnd.google-apps.folder",
          webViewLink: null,
          sizeBytes: null,
          kind: "folder",
          supported: false,
        },
      ],
      bytes: 0,
      truncated: false,
    });

    const member = await person();
    const denied = await app.request(`/bases/${base.id}/drive/preview`, {
      method: "POST",
      headers: {
        "x-test-user": member.id,
        "content-type": "application/json",
      },
      body: JSON.stringify({ folderId: "folder-1" }),
    });
    expect(denied.status).toBe(403);

    const folder = await app.request(`/bases/${base.id}/drive`, {
      method: "POST",
      headers: {
        "x-test-user": admin.id,
        "x-test-role": "admin",
        "content-type": "application/json",
      },
      body: JSON.stringify({ folderId: "folder-1" }),
    });
    expect(folder.status).toBe(200);
    expect((await folder.json()) as { imported: number }).toEqual({
      imported: 2,
      duplicates: 0,
      skipped: [],
      truncated: false,
    });

    const files = await app.request(`/bases/${base.id}/drive`, {
      method: "POST",
      headers: {
        "x-test-user": admin.id,
        "x-test-role": "admin",
        "content-type": "application/json",
      },
      body: JSON.stringify({ fileIds: ["file-1"] }),
    });
    expect(files.status).toBe(200);
    expect((await files.json()) as { imported: number }).toEqual({
      imported: 1,
      duplicates: 0,
      skipped: [],
      truncated: false,
    });
  });

  test("reindex cancels the current work and queues every document again", async () => {
    const owner = await person();
    const { app, store, offers, cancels } = await harness();
    const base = await createBase(store, owner, "person");
    const uploaded = await upload(
      app,
      base.id,
      owner.id,
      "Conteúdo para reindexar.",
    );
    const document = (await uploaded.json()) as { document: { id: string } };
    offers.length = 0;

    const reindex = await app.request(`/bases/${base.id}/reindex`, {
      method: "POST",
      headers: { "x-test-user": owner.id, "content-type": "application/json" },
      body: JSON.stringify({
        provider: "openai-api",
        model: "text-embedding-3-small",
      }),
    });
    expect(reindex.status).toBe(200);
    expect(cancels).toContain(document.document.id);
    expect(offers).toHaveLength(1);
    expect((await store.getDocument(document.document.id))?.status).toBe(
      "queued",
    );
    expect((await store.getBase(base.id))?.embeddingProvider).toBe(
      "openai-api",
    );
  });

  test("deleting a base cancels its documents and removes the directory", async () => {
    const owner = await person();
    const { app, store, cancels } = await harness();
    const base = await createBase(store, owner, "person");
    const uploaded = await upload(app, base.id, owner.id, "Some com a base.");
    const document = (await uploaded.json()) as { document: { id: string } };

    const removed = await app.request(`/bases/${base.id}`, {
      method: "DELETE",
      headers: { "x-test-user": owner.id },
    });
    expect(removed.status).toBe(204);
    expect(cancels).toContain(document.document.id);
    expect(
      await database
        .select({ id: knowledgeDocuments.id })
        .from(knowledgeDocuments)
        .where(eq(knowledgeDocuments.id, document.document.id)),
    ).toEqual([]);
    expect(await readdir(join(storageRoot, base.id)).catch(() => [])).toEqual(
      [],
    );
  });
});
