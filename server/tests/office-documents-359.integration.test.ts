import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { inArray } from "drizzle-orm";
import * as Y from "yjs";
import { createDatabase } from "../src/db/client";
import { agents, users } from "../src/db/schema/core";
import { officeDocuments } from "../src/db/schema/office";
import { createOfficeCollabHub } from "../src/office/collab";
import {
  createOfficeStore,
  type OfficeActorContext,
} from "../src/office/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const store = createOfficeStore(database);
const suite = randomUUID().slice(0, 8);
const alice: OfficeActorContext = {
  id: `alice-office-${suite}`,
  name: "Alice",
  kind: "user",
};
const bob: OfficeActorContext = {
  id: `bob-office-${suite}`,
  name: "Bob",
  kind: "user",
};
const carol: OfficeActorContext = {
  id: `carol-office-${suite}`,
  name: "Carol",
  kind: "user",
};
const eve: OfficeActorContext = {
  id: `eve-office-${suite}`,
  name: "Eve",
  kind: "user",
};
const agent: OfficeActorContext = {
  id: `agent-office-${suite}`,
  name: "Atlas",
  kind: "agent",
};
const createdDocumentIds: string[] = [];

beforeAll(async () => {
  await database.insert(users).values([
    { id: alice.id, email: `${alice.id}@turno.test`, name: alice.name },
    { id: bob.id, email: `${bob.id}@turno.test`, name: bob.name },
    { id: carol.id, email: `${carol.id}@turno.test`, name: carol.name },
    { id: eve.id, email: `${eve.id}@turno.test`, name: eve.name },
  ]);
  await database.insert(agents).values({
    id: agent.id,
    name: agent.name,
    type: "built_in",
    configuration: {},
  });
});

function workbook(value = 120) {
  return {
    kind: "xlsx" as const,
    activeSheetId: "s1",
    sheets: [
      {
        id: "s1",
        name: "Custos",
        rowCount: 3,
        colCount: 2,
        cells: {
          A1: { value: "Item" },
          B1: { value: "Valor" },
          A2: { value: "Cloud" },
          B2: { value },
          A3: { value: "Total" },
          B3: { formula: "=SUM(B2:B2)", value },
        },
      },
    ],
  };
}

async function createDocument(fileId: string) {
  const doc = await store.openOrCreateFromFile({
    fileId,
    ownerId: alice.id,
    ownerName: alice.name,
    title: "Orçamento",
    fileName: "orcamento.xlsx",
    kind: "xlsx",
    sizeBytes: 100,
    snapshot: workbook(),
  });
  createdDocumentIds.push(doc.id);
  return doc;
}

afterAll(async () => {
  if (createdDocumentIds.length > 0) {
    await database
      .delete(officeDocuments)
      .where(inArray(officeDocuments.id, createdDocumentIds));
  }
  await database
    .delete(users)
    .where(inArray(users.id, [alice.id, bob.id, carol.id, eve.id]));
  await database.delete(agents).where(inArray(agents.id, [agent.id]));
  await database.$client.close();
});

describe("Office Documents (#359) — PostgreSQL integration", () => {
  test("persists the document, shares, versions, comments and locks", async () => {
    const doc = await createDocument(`f1-${suite}`);
    const owner = await store.getDocument(doc.id, alice);
    expect(owner.role).toBe("owner");
    await expect(store.getDocument(doc.id, eve)).rejects.toMatchObject({
      status: 404,
    });

    await store.upsertShare({
      documentId: doc.id,
      actor: alice,
      scopeType: "person",
      scopeId: bob.id,
      scopeLabel: "Bob",
      role: "view",
    });
    expect((await store.getDocument(doc.id, bob)).role).toBe("view");
    await expect(
      store.saveSnapshot({
        documentId: doc.id,
        actor: bob,
        snapshot: workbook(140),
      }),
    ).rejects.toMatchObject({ status: 403 });

    await store.upsertShare({
      documentId: doc.id,
      actor: alice,
      scopeType: "person",
      scopeId: bob.id,
      scopeLabel: "Bob",
      role: "edit",
    });
    const saved = await store.saveSnapshot({
      documentId: doc.id,
      actor: bob,
      snapshot: workbook(140),
      expectedVersion: 1,
    });
    expect(saved.document.currentVersion).toBe(2);
    expect(saved.version.actorName).toBe("Bob");

    const comment = await store.addComment({
      documentId: doc.id,
      actor: bob,
      body: "Ei @atlas, revise B2",
      anchor: { type: "cell", sheetId: "s1", ref: "B2" },
    });
    expect(comment.mentions).toEqual(["atlas"]);

    const lock = await store.acquireSheetLock({
      documentId: doc.id,
      sheetId: "s1",
      actor: bob,
    });
    expect(lock.acquired).toBe(true);
    const denied = await store.acquireSheetLock({
      documentId: doc.id,
      sheetId: "s1",
      actor: alice,
    });
    expect(denied.acquired).toBe(false);

    const restored = await store.restoreVersion({
      documentId: doc.id,
      versionNumber: 1,
      actor: alice,
    });
    expect(restored.document.currentVersion).toBe(3);
    const restoredSnapshot = restored.document.snapshot;
    if (restoredSnapshot.kind === "xlsx") {
      expect(restoredSnapshot.sheets[0]!.cells.B2?.value).toBe(120);
    }
  });

  test("keeps the person's value when an agent writes from an old version", async () => {
    const doc = await createDocument(`f2-${suite}`);
    await store.upsertShare({
      documentId: doc.id,
      actor: alice,
      scopeType: "person",
      scopeId: agent.id,
      scopeLabel: "Atlas",
      role: "edit",
    });
    await store.saveSnapshot({
      documentId: doc.id,
      actor: alice,
      snapshot: workbook(999),
      expectedVersion: 1,
    });
    await expect(
      store.saveSnapshot({
        documentId: doc.id,
        actor: agent,
        snapshot: workbook(120),
        expectedVersion: 1,
      }),
    ).rejects.toMatchObject({ status: 409, code: "AGENT_CONFLICT" });
    const after = await store.getDocument(doc.id, alice);
    const snapshot = after.document.snapshot;
    if (snapshot.kind === "xlsx") {
      expect(snapshot.sheets[0]!.cells.B2?.value).toBe(999);
    }
  });

  test("two Yjs connections converge through the hub and PostgreSQL", async () => {
    const doc = await store.openOrCreateFromFile({
      fileId: `f3-${suite}`,
      ownerId: alice.id,
      ownerName: alice.name,
      title: "Especificação",
      fileName: "especificacao.docx",
      kind: "docx",
      sizeBytes: 100,
      snapshot: {
        kind: "docx",
        title: "Especificação",
        html: "<p></p>",
        blocks: [],
        wordCount: 0,
      },
    });
    createdDocumentIds.push(doc.id);

    await store.upsertShare({
      documentId: doc.id,
      actor: alice,
      scopeType: "person",
      scopeId: bob.id,
      scopeLabel: "Bob",
      role: "edit",
    });
    const hub = createOfficeCollabHub(store);
    await hub.join({
      documentId: doc.id,
      peerId: "alice-peer",
      actor: alice,
      socket: { send() {}, close() {} },
    });
    await hub.join({
      documentId: doc.id,
      peerId: "bob-peer",
      actor: bob,
      socket: { send() {}, close() {} },
    });

    const aliceDoc = new Y.Doc();
    const bobDoc = new Y.Doc();
    aliceDoc.getText("content").insert(0, "Olá do lado A. ");
    bobDoc.getText("content").insert(0, "Olá do lado B. ");

    await hub.applyYjsUpdate({
      documentId: doc.id,
      actor: alice,
      updateBase64: Buffer.from(Y.encodeStateAsUpdate(aliceDoc)).toString(
        "base64",
      ),
    });
    await hub.applyYjsUpdate({
      documentId: doc.id,
      actor: bob,
      updateBase64: Buffer.from(Y.encodeStateAsUpdate(bobDoc)).toString(
        "base64",
      ),
    });

    const merged = hub.getMergedYjsState(doc.id);
    expect(merged).toBeTruthy();
    const fresh = new Y.Doc();
    Y.applyUpdate(fresh, Buffer.from(merged!, "base64"));
    const text = fresh.getText("content").toString();
    expect(text).toContain("Olá do lado A.");
    expect(text).toContain("Olá do lado B.");

    const stored = await store.loadYjsState(doc.id, alice);
    expect(stored).toBeTruthy();
    const storedDoc = new Y.Doc();
    Y.applyUpdate(storedDoc, Buffer.from(stored!, "base64"));
    expect(storedDoc.getText("content").toString()).toBe(text);
  });

  test("lets an editor manage shares but never the owner's own access (#76)", async () => {
    const doc = await createDocument(`f5-${suite}`);
    await store.upsertShare({
      documentId: doc.id,
      actor: alice,
      scopeType: "person",
      scopeId: bob.id,
      scopeLabel: "Bob",
      role: "edit",
    });

    // An editor (not the owner) can now manage access.
    await store.upsertShare({
      documentId: doc.id,
      actor: bob,
      scopeType: "person",
      scopeId: carol.id,
      scopeLabel: "Carol",
      role: "view",
    });
    expect((await store.getDocument(doc.id, carol)).role).toBe("view");

    // View-only and outsiders cannot change access.
    await expect(
      store.upsertShare({
        documentId: doc.id,
        actor: carol,
        scopeType: "person",
        scopeId: eve.id,
        scopeLabel: "Eve",
        role: "view",
      }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      store.upsertShare({
        documentId: doc.id,
        actor: eve,
        scopeType: "person",
        scopeId: carol.id,
        scopeLabel: "Carol",
        role: "edit",
      }),
    ).rejects.toMatchObject({ status: 404 });

    // The owner's own access is protected from edits and removal.
    await expect(
      store.upsertShare({
        documentId: doc.id,
        actor: bob,
        scopeType: "person",
        scopeId: alice.id,
        scopeLabel: "Alice",
        role: "view",
      }),
    ).rejects.toMatchObject({ status: 403, code: "OWNER_PROTECTED" });
    await expect(
      store.removeShare({
        documentId: doc.id,
        actor: bob,
        shareId: `share-missing-${suite}`,
      }),
    ).resolves.toBeUndefined();

    // The owner can remove the editor, and access disappears at once.
    const shares = await store.listShares(doc.id, alice);
    const bobShare = shares.find(
      (share) => share.scopeType === "person" && share.scopeId === bob.id,
    );
    expect(bobShare).toBeTruthy();
    await store.removeShare({
      documentId: doc.id,
      actor: alice,
      shareId: bobShare!.id,
    });
    await expect(store.getDocument(doc.id, bob)).rejects.toMatchObject({
      status: 404,
    });
  });

  test("closes an unauthorized room with 4404", async () => {
    const doc = await createDocument(`f4-${suite}`);
    const hub = createOfficeCollabHub(store);
    let closeCode: number | undefined;
    const result = await hub.join({
      documentId: doc.id,
      peerId: "eve-peer",
      actor: eve,
      socket: {
        send() {},
        close(code) {
          closeCode = code;
        },
      },
    });
    expect(result).toEqual({ ok: false, closeCode: 4404 });
    expect(closeCode).toBe(4404);
  });
});
