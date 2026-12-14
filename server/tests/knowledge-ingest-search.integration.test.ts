import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { createDatabase } from "../src/db/client";
import { knowledgeBases, modelCostDaily, users } from "../src/db/schema";
import {
  createKnowledgeEmbeddings,
  type KnowledgeEmbeddings,
} from "../src/knowledge/embeddings";
import { createKnowledgeIngestion } from "../src/knowledge/ingest";
import { createKnowledgeScopeResolver } from "../src/knowledge/scope";
import { createKnowledgeSearch } from "../src/knowledge/search";
import { createKnowledgeStorage } from "../src/knowledge/storage";
import { createKnowledgeStore } from "../src/knowledge/store";
import { createUsageStore } from "../src/usage/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `knowledge-${randomUUID()}`;
const createdUsers: string[] = [];
const createdBases: string[] = [];
let storageRoot = "";

afterEach(async () => {
  for (const baseId of createdBases.splice(0)) {
    await database.delete(knowledgeBases).where(eq(knowledgeBases.id, baseId));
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

async function person() {
  const id = `${prefix}-user-${randomUUID()}`;
  await database
    .insert(users)
    .values({ id, email: `${id}@example.test`, name: "Knowledge Person" });
  createdUsers.push(id);
  return id;
}

function fakeEmbeddings(
  behaviour: "vectors" | "unavailable",
): KnowledgeEmbeddings {
  return createKnowledgeEmbeddings({
    accountsFor: async () => [
      {
        id: randomUUID(),
        provider: "openai-api",
        label: "Test",
        kind: "api_key",
        status: "ok",
      },
    ],
    proxyFor: async () => ({
      token: "test-token",
      baseUrlFor: () => "http://127.0.0.1:9/v1",
    }),
    recordUsage: async () => undefined,
    fetch: async () => {
      if (behaviour === "unavailable") {
        return new Response("{}", { status: 404 });
      }
      return Response.json({
        data: [
          {
            embedding: [1, ...Array.from({ length: 1023 }, () => 0)],
          },
        ],
        usage: { prompt_tokens: 12 },
      });
    },
  });
}

function searchFor(store: ReturnType<typeof createKnowledgeStore>) {
  return createKnowledgeSearch({
    database,
    store,
    resolveScope: createKnowledgeScopeResolver({
      isMember: (userId) => store.isMember(userId),
      personalBaseIds: (userId) => store.personalBaseIds(userId),
      companyBaseIds: () => store.companyBaseIds(),
      boundCompanyBaseIds: (agentId) => store.boundCompanyBaseIds(agentId),
    }),
    embeddings: fakeEmbeddings("unavailable"),
  });
}

/**
 * A one-page PDF with one line of text, written by hand.
 *
 * Hand-built rather than checked in as a fixture: it is 700 bytes of catalogue, page, font and
 * content objects, and a reader that breaks on it breaks on a real one too — which is exactly what
 * this file needs to prove.
 */
function onePagePdf(text: string): Uint8Array {
  const stream = `BT /F1 24 Tf 72 700 Td (${text}) Tj ET`;
  const objects = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n",
    "4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
    `5 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\n`,
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (const object of objects) {
    offsets.push(out.length);
    out += object;
  }
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets)
    out += `${String(offset).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

describe("knowledge ingestion and search", () => {
  test("a text document becomes searchable with a citation and page-free locator", async () => {
    const owner = await person();
    const store = createKnowledgeStore(database);
    const base = await store.createBase({
      ownerType: "person",
      ownerUserId: owner,
      name: "Políticas",
      createdBy: owner,
    });
    createdBases.push(base.id);
    storageRoot = await mkdtemp(join(tmpdir(), "knowledge-test-"));
    const storage = createKnowledgeStorage(storageRoot);
    const documentId = randomUUID();
    const storagePath = `${base.id}/${documentId}`;
    const text =
      "Ação de cobrança: o cliente pode pedir a devolução em até sete dias.\n\n" +
      "A política de preços é revisada todo mês pela equipe comercial.";
    await storage.write(storagePath, new TextEncoder().encode(text));
    await store.createDocument({
      id: documentId,
      baseId: base.id,
      sourceType: "upload",
      title: "política.txt",
      mimeType: "text/plain",
      sizeBytes: text.length,
      sha256: "x".repeat(64),
      storagePath,
      createdBy: owner,
    });

    const ingestion = createKnowledgeIngestion({
      store,
      storage,
      embeddings: fakeEmbeddings("unavailable"),
    });
    const result = await ingestion.processDocument(documentId);
    expect(result.ok).toBe(true);
    const document = await store.getDocument(documentId);
    expect(document?.status).toBe("ready");
    expect(await store.countChunks(documentId)).toBeGreaterThan(0);

    const search = searchFor(store);
    const found = await search.search({
      actorId: owner,
      agentId: null,
      query: "acao cobranca devolucao",
    });
    expect(found.length).toBeGreaterThan(0);
    expect(found[0]?.title).toBe("política.txt");
    expect(found[0]?.n).toBe(1);
    expect(found[0]?.snippet.toLowerCase()).toContain("devolução");
  });

  test("a document with no text fails with a stable code, not a crash", async () => {
    const owner = await person();
    const store = createKnowledgeStore(database);
    const base = await store.createBase({
      ownerType: "person",
      ownerUserId: owner,
      name: "Vazia",
      createdBy: owner,
    });
    createdBases.push(base.id);
    storageRoot = await mkdtemp(join(tmpdir(), "knowledge-test-"));
    const storage = createKnowledgeStorage(storageRoot);
    const documentId = randomUUID();
    const storagePath = `${base.id}/${documentId}`;
    await storage.write(storagePath, new Uint8Array());
    await store.createDocument({
      id: documentId,
      baseId: base.id,
      sourceType: "upload",
      title: "vazia.txt",
      mimeType: "text/plain",
      sizeBytes: 0,
      sha256: "x".repeat(64),
      storagePath,
      createdBy: owner,
    });
    const ingestion = createKnowledgeIngestion({
      store,
      storage,
      embeddings: fakeEmbeddings("unavailable"),
    });
    const result = await ingestion.processDocument(documentId);
    expect(result.ok).toBe(false);
    expect(result.code).toBe("document_empty");
    expect((await store.getDocument(documentId))?.status).toBe("failed");
  });

  test("a company base is visible to another member; a personal base is not", async () => {
    const owner = await person();
    const other = await person();
    const store = createKnowledgeStore(database);
    const personal = await store.createBase({
      ownerType: "person",
      ownerUserId: owner,
      name: "Minha",
      createdBy: owner,
    });
    const company = await store.createBase({
      ownerType: "company",
      ownerUserId: null,
      name: "Empresa",
      createdBy: owner,
    });
    createdBases.push(personal.id, company.id);

    const ownerBases = await store.listBasesForActor(owner);
    const otherBases = await store.listBasesForActor(other);
    expect(ownerBases.map((base) => base.id)).toContain(personal.id);
    expect(ownerBases.map((base) => base.id)).toContain(company.id);
    expect(otherBases.map((base) => base.id)).not.toContain(personal.id);
    expect(otherBases.map((base) => base.id)).toContain(company.id);
  });

  test("a base with embeddings answers from the vector half too", async () => {
    const owner = await person();
    const store = createKnowledgeStore(database);
    const base = await store.createBase({
      ownerType: "person",
      ownerUserId: owner,
      name: "Com vetores",
      createdBy: owner,
    });
    createdBases.push(base.id);
    storageRoot = await mkdtemp(join(tmpdir(), "knowledge-test-"));
    const storage = createKnowledgeStorage(storageRoot);
    const documentId = randomUUID();
    const storagePath = `${base.id}/${documentId}`;
    const text = "O prazo de garantia é de doze meses.";
    await storage.write(storagePath, new TextEncoder().encode(text));
    await store.createDocument({
      id: documentId,
      baseId: base.id,
      sourceType: "upload",
      title: "garantia.txt",
      mimeType: "text/plain",
      sizeBytes: text.length,
      sha256: "x".repeat(64),
      storagePath,
      createdBy: owner,
    });
    const embeddings = fakeEmbeddings("vectors");
    const ingestion = createKnowledgeIngestion({ store, storage, embeddings });
    expect((await ingestion.processDocument(documentId)).ok).toBe(true);
    const updatedBase = await store.getBase(base.id);
    expect(updatedBase?.embeddingStatus).toBe("ready");
    expect(updatedBase?.embeddingProvider).toBe("openai-api");

    const search = createKnowledgeSearch({
      database,
      store,
      resolveScope: createKnowledgeScopeResolver({
        isMember: (userId) => store.isMember(userId),
        personalBaseIds: (userId) => store.personalBaseIds(userId),
        companyBaseIds: () => store.companyBaseIds(),
        boundCompanyBaseIds: (agentId) => store.boundCompanyBaseIds(agentId),
      }),
      embeddings,
    });
    const found = await search.search({
      actorId: owner,
      query: "cobertura estendida",
    });
    expect(found.length).toBe(1);
    expect(found[0]?.title).toBe("garantia.txt");
  });

  test("embedding spend appears as Conhecimento — the base name", async () => {
    const owner = await person();
    const store = createKnowledgeStore(database);
    const base = await store.createBase({
      ownerType: "person",
      ownerUserId: owner,
      name: "Tabela de preços",
      createdBy: owner,
    });
    createdBases.push(base.id);
    await database.insert(modelCostDaily).values({
      day: "2026-11-12",
      userId: owner,
      agentId: `knowledge:${base.id}`,
      provider: "openai-api",
      model: "text-embedding-3-small",
      source: "person_key",
      calls: 1,
      inputTokens: 100,
      outputTokens: 0,
      costMicroUsd: 2,
      costBrlMicro: 11,
      fxDay: "2026-11-12",
    });
    const usage = createUsageStore({ database });
    const rows = await usage.summaryForUser(owner, "2026-11");
    expect(rows[0]?.agentName).toBe("Conhecimento — Tabela de preços");
    await database
      .delete(modelCostDaily)
      .where(eq(modelCostDaily.agentId, `knowledge:${base.id}`));
  });

  test("a cancelled lease stops before the passages are written", async () => {
    const owner = await person();
    const store = createKnowledgeStore(database);
    const base = await store.createBase({
      ownerType: "person",
      ownerUserId: owner,
      name: "Cancelada",
      createdBy: owner,
    });
    createdBases.push(base.id);
    storageRoot = await mkdtemp(join(tmpdir(), "knowledge-test-"));
    const storage = createKnowledgeStorage(storageRoot);
    const documentId = randomUUID();
    const storagePath = `${base.id}/${documentId}`;
    const text = "Este documento foi cancelado durante a ingestão.";
    await storage.write(storagePath, new TextEncoder().encode(text));
    await store.createDocument({
      id: documentId,
      baseId: base.id,
      sourceType: "upload",
      title: "cancelada.txt",
      mimeType: "text/plain",
      sizeBytes: text.length,
      sha256: "x".repeat(64),
      storagePath,
      createdBy: owner,
    });
    const ingestion = createKnowledgeIngestion({
      store,
      storage,
      embeddings: fakeEmbeddings("unavailable"),
    });
    const result = await ingestion.processDocument(documentId, {
      shouldContinue: async () => false,
    });
    expect(result).toEqual({ ok: false, code: "cancelled" });
    expect(await store.countChunks(documentId)).toBe(0);
    expect((await store.getDocument(documentId))?.status).not.toBe("ready");
  });

  test("a failed embedding falls back to lexical and says why", async () => {
    const owner = await person();
    const store = createKnowledgeStore(database);
    const base = await store.createBase({
      ownerType: "person",
      ownerUserId: owner,
      name: "Sem conta",
      createdBy: owner,
    });
    createdBases.push(base.id);
    storageRoot = await mkdtemp(join(tmpdir(), "knowledge-test-"));
    const storage = createKnowledgeStorage(storageRoot);
    const documentId = randomUUID();
    const storagePath = `${base.id}/${documentId}`;
    const text = "O prazo de garantia é de doze meses.";
    await storage.write(storagePath, new TextEncoder().encode(text));
    await store.createDocument({
      id: documentId,
      baseId: base.id,
      sourceType: "upload",
      title: "garantia.txt",
      mimeType: "text/plain",
      sizeBytes: text.length,
      sha256: "x".repeat(64),
      storagePath,
      createdBy: owner,
    });
    const ingestion = createKnowledgeIngestion({
      store,
      storage,
      embeddings: fakeEmbeddings("unavailable"),
    });
    expect((await ingestion.processDocument(documentId)).ok).toBe(true);
    const updatedBase = await store.getBase(base.id);
    expect(updatedBase?.embeddingStatus).toBe("none");
    expect(updatedBase?.embeddingError).toBe("provider_unavailable");

    const found = await searchFor(store).search({
      actorId: owner,
      query: "garantia",
    });
    expect(found.length).toBe(1);
  });

  /*
   * A PDF, THROUGH THE STORAGE THE SCREEN USES (CEO, 15/11). Every upload of a PDF failed with
   * "This document could not be read": `storage.read` returned the `Buffer` `readFile` gives, and
   * `unpdf` refuses a Buffer with "Please provide binary data as `Uint8Array`, rather than `Buffer`".
   * Nothing caught it because the only ingestion test used plain text, which never reaches that
   * library, and the extract tests fed the bytes as literals. This one writes a real PDF and reads
   * it back the way the route does.
   */
  test("a PDF read back from storage is ingested, not refused as a Buffer", async () => {
    const owner = await person();
    const store = createKnowledgeStore(database);
    const base = await store.createBase({
      ownerType: "person",
      ownerUserId: owner,
      name: "Manuais",
      createdBy: owner,
    });
    createdBases.push(base.id);
    storageRoot = await mkdtemp(join(tmpdir(), "knowledge-pdf-test-"));
    const storage = createKnowledgeStorage(storageRoot);
    const documentId = randomUUID();
    const storagePath = `${base.id}/${documentId}`;
    const bytes = onePagePdf("O prazo de garantia e de doze meses.");
    await storage.write(storagePath, bytes);
    await store.createDocument({
      id: documentId,
      baseId: base.id,
      sourceType: "upload",
      title: "manual.pdf",
      mimeType: "application/pdf",
      sizeBytes: bytes.length,
      sha256: "y".repeat(64),
      storagePath,
      createdBy: owner,
    });

    const ingestion = createKnowledgeIngestion({
      store,
      storage,
      embeddings: fakeEmbeddings("unavailable"),
    });
    const result = await ingestion.processDocument(documentId);
    expect(result).toEqual({ ok: true });
    const document = await store.getDocument(documentId);
    expect(document?.status).toBe("ready");
    expect(document?.pageCount).toBe(1);
  });
});
