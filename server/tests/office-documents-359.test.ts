import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { strToU8, zipSync } from "fflate";
import { Hono } from "hono";
import * as Y from "yjs";
import {
  columnIndexToLetters,
  columnLettersToIndex,
  evaluateSheetFormula,
  expandA1Range,
  type OfficeCell,
  type OfficeDocumentSnapshot,
  type OfficeWorkbookSnapshot,
  parseA1Cell,
  parseA1Range,
} from "../../shared/office";
import { createOfficeCollabHub } from "../src/office/collab";
import {
  exportOfficeSnapshot,
  importOfficeBuffer,
  sanitizeOfficeHtml,
} from "../src/office/convert";
import { createOfficeRoutes } from "../src/office/routes";
import {
  createOfficeStore,
  type OfficeActorContext,
} from "../src/office/store";
import { officeTools } from "../src/office/tools";

const REPO_ROOT = join(import.meta.dir, "..", "..");
const alice: OfficeActorContext = { id: "alice", name: "Alice", kind: "user" };
const bob: OfficeActorContext = { id: "bob", name: "Bob", kind: "user" };
const eve: OfficeActorContext = { id: "eve", name: "Eve", kind: "user" };
const agent: OfficeActorContext = {
  id: "agent-atlas",
  name: "Atlas",
  kind: "agent",
};

function workbook(): OfficeWorkbookSnapshot {
  return {
    kind: "xlsx",
    activeSheetId: "s1",
    sheets: [
      {
        id: "s1",
        name: "Custos",
        rowCount: 4,
        colCount: 2,
        cells: {
          A1: { value: "Item" },
          B1: { value: "Valor" },
          A2: { value: "Cloud" },
          B2: { value: 120 },
          A3: { value: "Banco" },
          B3: { value: 250 },
          A4: { value: "Total" },
          B4: { formula: "=SUM(B2:B3)", value: 370 },
        },
      },
      {
        id: "s2",
        name: "Notas",
        rowCount: 2,
        colCount: 1,
        cells: { A1: { value: "Observação" } },
      },
    ],
  };
}

function documentSnapshot(): OfficeDocumentSnapshot {
  return {
    kind: "docx",
    title: "Contrato",
    html: "<p>Olá</p>",
    blocks: [{ id: "b1", type: "paragraph", text: "Olá" }],
    wordCount: 1,
  };
}

describe("Office Documents (#359) — License guard", () => {
  test("never references paid Univer or Tiptap packages", () => {
    const files = [
      join(REPO_ROOT, "package.json"),
      join(REPO_ROOT, "server", "package.json"),
      join(REPO_ROOT, "app", "package.json"),
      join(REPO_ROOT, "bun.lock"),
    ];
    const forbidden = [
      "@univerjs-pro/",
      "@tiptap-pro/",
      "@tiptap-cloud/",
      "tiptap-pro",
      "univerjs-pro",
    ];
    for (const file of files) {
      const content = readFileSync(file, "utf8");
      for (const token of forbidden) {
        expect(content.includes(token)).toBe(false);
      }
    }
  });
});

describe("Office Documents (#359) — A1 and formulas", () => {
  test("maps A1 references and ranges", () => {
    expect(columnIndexToLetters(0)).toBe("A");
    expect(columnIndexToLetters(25)).toBe("Z");
    expect(columnIndexToLetters(26)).toBe("AA");
    expect(columnLettersToIndex("AA")).toBe(26);
    expect(parseA1Cell("B3")).toMatchObject({ row: 2, col: 1, ref: "B3" });
    const range = parseA1Range("A1:C4");
    expect(range.start).toMatchObject({ row: 0, col: 0, ref: "A1" });
    expect(range.end).toMatchObject({ row: 3, col: 2, ref: "C4" });
    expect(expandA1Range("A1:B2")).toEqual(["A1", "B1", "A2", "B2"]);
  });

  test("evaluates Portuguese and English formulas without eval", () => {
    const cells: Record<string, OfficeCell> = {
      B2: { value: 100 },
      B3: { value: 250 },
      B4: { formula: "=SOMA(B2:B3)", value: 350 },
      C2: { value: 10 },
      C3: { value: 20 },
      C4: { formula: "=SUM(C2:C3)", value: 30 },
    };
    expect(evaluateSheetFormula("=SOMA(B2:B3)", cells)).toBe(350);
    expect(evaluateSheetFormula("=SUM(B2:B3)", cells)).toBe(350);
    expect(evaluateSheetFormula("=AVERAGE(B2:B3)", cells)).toBe(175);
    expect(evaluateSheetFormula("=MÉDIA(B2:B3)", cells)).toBe(175);
    expect(evaluateSheetFormula("=MIN(B2:B3)", cells)).toBe(100);
    expect(evaluateSheetFormula("=MAX(B2:B3)", cells)).toBe(250);
    expect(evaluateSheetFormula("=COUNT(B2:B3)", cells)).toBe(2);
    expect(evaluateSheetFormula("=B2+C2", cells)).toBe(110);
    expect(evaluateSheetFormula('=HYPERLINK("https://evil","x")', cells)).toBe(
      "#NAME?",
    );
    expect(evaluateSheetFormula("=cmd|' /C calc'!A0", cells)).not.toBe("calc");
  });
});

describe("Office Documents (#359) — Conversion and security", () => {
  test("round-trips .xlsx with tabs and formulas", async () => {
    const exported = await exportOfficeSnapshot(workbook(), "xlsx");
    expect(exported.buffer.byteLength).toBeGreaterThan(100);
    const reimported = await importOfficeBuffer(
      "xlsx",
      exported.buffer,
      "orcamento",
    );
    expect(reimported.kind).toBe("xlsx");
    if (reimported.kind === "xlsx") {
      expect(reimported.sheets.map((sheet) => sheet.name)).toEqual([
        "Custos",
        "Notas",
      ]);
      expect(reimported.sheets[0]!.cells.B2?.value).toBe(120);
      expect(reimported.sheets[0]!.cells.B4?.formula).toContain("B2:B3");
    }
  });

  test("round-trips .csv with quoted commas", async () => {
    const csv = Buffer.from('Nome,Cidade\n"Silva, Ana","Porto Alegre"\n');
    const snapshot = await importOfficeBuffer("csv", csv, "clientes");
    expect(snapshot.kind).toBe("csv");
    if (snapshot.kind === "csv") {
      expect(snapshot.sheets[0]!.cells.A2?.value).toBe("Silva, Ana");
      expect(snapshot.sheets[0]!.cells.B2?.value).toBe("Porto Alegre");
      const out = await exportOfficeSnapshot(snapshot, "csv");
      expect(new TextDecoder().decode(out.buffer)).toContain('"Silva, Ana"');
    }
  });

  test("round-trips .docx and strips dangerous HTML", async () => {
    const dirty =
      '<h1>Relatório</h1><script>alert(1)</script><p onclick="evil()">Texto <a href="javascript:alert(2)">link</a></p>';
    const clean = sanitizeOfficeHtml(dirty);
    expect(clean).not.toContain("<script");
    expect(clean).not.toContain("onclick");
    expect(clean).not.toContain("javascript:");
    expect(clean).toContain("<h1>Relatório</h1>");

    const snapshot: OfficeDocumentSnapshot = {
      kind: "docx",
      title: "Relatório",
      html: clean,
      blocks: [
        { id: "b1", type: "heading", level: 1, text: "Relatório" },
        { id: "b2", type: "paragraph", text: "Texto link" },
      ],
      wordCount: 3,
    };
    const exported = await exportOfficeSnapshot(snapshot, "docx");
    expect(exported.buffer.byteLength).toBeGreaterThan(100);
    const reimported = await importOfficeBuffer(
      "docx",
      exported.buffer,
      "relatorio",
    );
    expect(reimported.kind).toBe("docx");
    if (reimported.kind === "docx") {
      expect(reimported.blocks.map((block) => block.text).join(" ")).toContain(
        "Relatório",
      );
    }
  });

  test("allows https images without event handlers and blocks file/data/http/javascript images", () => {
    const clean = sanitizeOfficeHtml(
      '<p>ok</p><img src="https://example.com/x.png" onerror="alert(1)"><img src="file:///etc/passwd"><img src="data:image/png;base64,AAAA"><img src="http://insecure.example/x.png"><img src="javascript:alert(1)">',
    );
    expect(clean).toContain("<p>ok</p>");
    expect(clean).toContain('src="https://example.com/x.png"');
    expect(clean).not.toContain("file:///etc/passwd");
    expect(clean).not.toContain("data:image/png");
    expect(clean).not.toContain("http://insecure.example");
    expect(clean).not.toContain("javascript:");
    expect(clean).not.toContain("onerror");
  });

  test("reads .pptx slides as text only", async () => {
    const slideXml =
      '<?xml version="1.0" encoding="UTF-8"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Título do Slide 1</a:t></a:r></a:p><a:p><a:r><a:t>Resumo executivo</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>';
    const zipped = zipSync({ "ppt/slides/slide1.xml": strToU8(slideXml) });
    const snapshot = await importOfficeBuffer(
      "pptx",
      Buffer.from(zipped),
      "pitch",
    );
    expect(snapshot.kind).toBe("pptx");
    if (snapshot.kind === "pptx") {
      expect(snapshot.slides.length).toBe(1);
      expect(snapshot.slides[0]!.title).toBe("Título do Slide 1");
      expect(snapshot.slides[0]!.texts.join(" ")).toContain("Resumo executivo");
    }
  });

  test("rejects an encrypted OLE compound file", async () => {
    const ole = Buffer.alloc(512);
    ole[0] = 0xd0;
    ole[1] = 0xcf;
    ole[2] = 0x11;
    ole[3] = 0xe0;
    await expect(
      importOfficeBuffer("docx", ole, "encrypted"),
    ).rejects.toMatchObject({ code: "ENCRYPTED_OR_PROTECTED" });
  });
});

describe("Office Documents (#359) — Store", () => {
  test("enforces owner, share and 404 for outsiders", async () => {
    const store = createOfficeStore(null);
    const doc = await store.openOrCreateFromFile({
      fileId: "file-1",
      ownerId: alice.id,
      ownerName: alice.name,
      title: "Orçamento",
      fileName: "orcamento.xlsx",
      kind: "xlsx",
      sizeBytes: 100,
      snapshot: workbook(),
    });
    expect((await store.getDocument(doc.id, alice)).role).toBe("owner");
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
        snapshot: workbook(),
      }),
    ).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });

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
      snapshot: workbook(),
      summary: "Sem mudança",
    });
    expect(saved.document.currentVersion).toBe(2);
  });

  test("expires a sheet lock after 90 seconds and accepts a turn request", async () => {
    let now = new Date("2026-01-01T00:00:00.000Z");
    const store = createOfficeStore(null, { now: () => now });
    const doc = await store.openOrCreateFromFile({
      fileId: "file-lock",
      ownerId: alice.id,
      ownerName: alice.name,
      title: "Plano",
      fileName: "plano.xlsx",
      kind: "xlsx",
      sizeBytes: 100,
      snapshot: workbook(),
    });
    await store.upsertShare({
      documentId: doc.id,
      actor: alice,
      scopeType: "person",
      scopeId: bob.id,
      scopeLabel: "Bob",
      role: "edit",
    });

    const first = await store.acquireSheetLock({
      documentId: doc.id,
      sheetId: "s1",
      actor: bob,
    });
    expect(first.acquired).toBe(true);
    expect(Date.parse(first.lock.expiresAt) - now.getTime()).toBe(90_000);

    const second = await store.acquireSheetLock({
      documentId: doc.id,
      sheetId: "s1",
      actor: alice,
    });
    expect(second.acquired).toBe(false);
    expect(second.lock.holderName).toBe("Bob");

    const requested = await store.requestSheetTurn({
      documentId: doc.id,
      sheetId: "s1",
      actor: alice,
    });
    expect(requested.requestedBy.map((entry) => entry.userId)).toContain(
      alice.id,
    );

    now = new Date(now.getTime() + 91_000);
    const after = await store.acquireSheetLock({
      documentId: doc.id,
      sheetId: "s1",
      actor: alice,
    });
    expect(after.acquired).toBe(true);
  });

  test("keeps the person's value when an agent writes from an old version", async () => {
    const store = createOfficeStore(null);
    const doc = await store.openOrCreateFromFile({
      fileId: "file-conflict",
      ownerId: alice.id,
      ownerName: alice.name,
      title: "Conflito",
      fileName: "conflito.xlsx",
      kind: "xlsx",
      sizeBytes: 100,
      snapshot: workbook(),
    });
    await store.upsertShare({
      documentId: doc.id,
      actor: alice,
      scopeType: "person",
      scopeId: agent.id,
      scopeLabel: "Atlas",
      role: "edit",
    });

    const human = workbook();
    human.sheets[0]!.cells.B2 = { value: 999 };
    await store.saveSnapshot({
      documentId: doc.id,
      actor: alice,
      snapshot: human,
      expectedVersion: 1,
    });

    const agentNext = workbook();
    agentNext.sheets[0]!.cells.B2 = { value: 120 };
    await expect(
      store.saveSnapshot({
        documentId: doc.id,
        actor: agent,
        snapshot: agentNext,
        expectedVersion: 1,
      }),
    ).rejects.toMatchObject({ status: 409, code: "AGENT_CONFLICT" });

    const after = await store.getDocument(doc.id, alice);
    const snapshot = after.document.snapshot;
    expect(snapshot.kind).toBe("xlsx");
    if (snapshot.kind === "xlsx") {
      expect(snapshot.sheets[0]!.cells.B2?.value).toBe(999);
    }
  });

  test("versions can be restored and undo is a new version", async () => {
    const store = createOfficeStore(null);
    const doc = await store.openOrCreateFromFile({
      fileId: "file-version",
      ownerId: alice.id,
      ownerName: alice.name,
      title: "Versões",
      fileName: "versoes.xlsx",
      kind: "xlsx",
      sizeBytes: 100,
      snapshot: workbook(),
    });
    const next = workbook();
    next.sheets[0]!.cells.B2 = { value: 140 };
    await store.saveSnapshot({
      documentId: doc.id,
      actor: alice,
      snapshot: next,
      expectedVersion: 1,
    });
    const restored = await store.restoreVersion({
      documentId: doc.id,
      versionNumber: 1,
      actor: alice,
    });
    expect(restored.document.currentVersion).toBe(3);
    const snapshot = restored.document.snapshot;
    if (snapshot.kind === "xlsx") {
      expect(snapshot.sheets[0]!.cells.B2?.value).toBe(120);
    }
    const versions = await store.listVersions(doc.id, alice);
    expect(versions.map((version) => version.versionNumber)).toEqual([3, 2, 1]);
  });

  test("records comments, mentions and resolution", async () => {
    const mentions: string[] = [];
    const store = createOfficeStore(null, {
      onMention: (event) => {
        mentions.push(...event.mentions);
      },
    });
    const doc = await store.openOrCreateFromFile({
      fileId: "file-comment",
      ownerId: alice.id,
      ownerName: alice.name,
      title: "Proposta",
      fileName: "proposta.docx",
      kind: "docx",
      sizeBytes: 100,
      snapshot: documentSnapshot(),
    });
    const comment = await store.addComment({
      documentId: doc.id,
      actor: alice,
      body: "Ei @atlas e @maria, revisem",
      anchor: { type: "block", blockId: "b1", quote: "Olá" },
    });
    expect(comment.mentions).toEqual(["atlas", "maria"]);
    expect(mentions).toEqual(["atlas", "maria"]);
    const resolved = await store.resolveComment({
      documentId: doc.id,
      commentId: comment.id,
      actor: alice,
      resolved: true,
    });
    expect(resolved.resolved).toBe(true);
  });
});

describe("Office Documents (#359) — Agent tools", () => {
  test("all 11 tools work, with versions and undo", async () => {
    const store = createOfficeStore(null);
    const doc = await store.openOrCreateFromFile({
      fileId: "file-tools",
      ownerId: alice.id,
      ownerName: alice.name,
      title: "Financeiro",
      fileName: "financeiro.xlsx",
      kind: "xlsx",
      sizeBytes: 100,
      snapshot: workbook(),
    });
    const tools = officeTools({
      store,
      ownerUserId: alice.id,
      agentId: "agent-atlas",
      agentName: "Atlas",
    });
    const byName = new Map(tools.map((tool) => [tool.name, tool]));
    expect(byName.size).toBe(11);

    const opened = JSON.parse(
      String(await byName.get("office_open")!.execute({ documentId: doc.id })),
    );
    expect(opened.currentVersion).toBe(1);

    const written = JSON.parse(
      String(
        await byName.get("sheet_write_range")!.execute({
          documentId: doc.id,
          sheet: "Custos",
          startCell: "C4",
          values: [["Imposto", 30]],
        }),
      ),
    );
    expect(written.versionNumber).toBe(2);

    const read = JSON.parse(
      String(
        await byName.get("sheet_read_range")!.execute({
          documentId: doc.id,
          sheet: "Custos",
          range: "C4:D4",
        }),
      ),
    );
    expect(read.rows[0][0].value).toBe("Imposto");
    expect(read.rows[0][1].value).toBe(30);

    // A formula written by the agent is calculated on the server before the new version is saved.
    await byName.get("sheet_write_range")!.execute({
      documentId: doc.id,
      sheet: "Custos",
      startCell: "C5",
      values: [["=SUM(B2:B3)"]],
    });
    const formulaRead = JSON.parse(
      String(
        await byName.get("sheet_read_range")!.execute({
          documentId: doc.id,
          sheet: "Custos",
          range: "C5:C5",
        }),
      ),
    );
    expect(formulaRead.rows[0][0].formula).toBe("=SUM(B2:B3)");
    expect(formulaRead.rows[0][0].value).toBe(370);

    const added = JSON.parse(
      String(
        await byName.get("sheet_add_sheet")!.execute({
          documentId: doc.id,
          name: "Resumo",
        }),
      ),
    );
    expect(added.versionNumber).toBe(4);
    await byName.get("sheet_rename_sheet")!.execute({
      documentId: doc.id,
      sheet: "Resumo",
      newName: "Custos 2",
    });
    await byName.get("sheet_format")!.execute({
      documentId: doc.id,
      sheet: "Custos",
      range: "A1:B1",
      format: { bold: true },
    });
    await byName.get("sheet_insert_rows")!.execute({
      documentId: doc.id,
      sheet: "Custos",
      atRow: 3,
      rows: [["Total", "=SUM(B2:B2)"]],
    });

    const exported = JSON.parse(
      String(
        await byName.get("office_export")!.execute({
          documentId: doc.id,
        }),
      ),
    );
    expect(exported.sizeBytes).toBeGreaterThan(100);

    const docCreated = await store.openOrCreateFromFile({
      fileId: "file-tools-doc",
      ownerId: alice.id,
      ownerName: alice.name,
      title: "Contrato",
      fileName: "contrato.docx",
      kind: "docx",
      sizeBytes: 100,
      snapshot: documentSnapshot(),
    });
    const edited = JSON.parse(
      String(
        await byName.get("doc_edit")!.execute({
          documentId: docCreated.id,
          operation: "append_block",
          blockType: "paragraph",
          text: "Cláusula 1: entrega em 30 dias.",
        }),
      ),
    );
    expect(edited.versionNumber).toBe(2);
    const docRead = JSON.parse(
      String(
        await byName.get("doc_read")!.execute({
          documentId: docCreated.id,
        }),
      ),
    );
    expect(
      docRead.blocks.map((block: { text: string }) => block.text).join(" "),
    ).toContain("Cláusula 1");
    const commented = JSON.parse(
      String(
        await byName.get("doc_comment")!.execute({
          documentId: docCreated.id,
          body: "Revisar prazo",
          quote: "30 dias",
        }),
      ),
    );
    expect(commented.comment.id).toBeTruthy();

    const versions = await store.listVersions(doc.id, alice);
    expect(versions.length).toBeGreaterThan(3);
    const undone = await store.restoreVersion({
      documentId: doc.id,
      versionNumber: 1,
      actor: alice,
    });
    expect(undone.version.versionNumber).toBe(versions[0]!.versionNumber + 1);
  });
});

describe("Office Documents (#359) — HTTP routes and WebSocket", () => {
  test("returns 404 to outsiders and 403 to a viewer who tries to save", async () => {
    const store = createOfficeStore(null);
    const collab = createOfficeCollabHub(store);
    let currentUser = "alice";
    const app = new Hono();
    app.route(
      "/api/office",
      createOfficeRoutes({
        store,
        collab,
        requireUser: async (c, next) => {
          c.set("actor", {
            id: currentUser,
            name: currentUser,
            role: "user",
          } as never);
          await next();
        },
      }),
    );

    const opened = await app.request("/api/office/open", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        fileId: "route-file",
        fileName: "Teste.xlsx",
        snapshot: workbook(),
      }),
    });
    expect(opened.status).toBe(201);
    const created = (await opened.json()) as {
      document: { id: string };
      permission: string;
    };
    expect(created.permission).toBe("owner");

    const ownerRead = await app.request(`/api/office/${created.document.id}`);
    expect(ownerRead.status).toBe(200);

    currentUser = "eve";
    const outsiderRead = await app.request(
      `/api/office/${created.document.id}`,
    );
    expect(outsiderRead.status).toBe(404);
    const outsiderSave = await app.request(
      `/api/office/${created.document.id}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ snapshot: workbook() }),
      },
    );
    expect(outsiderSave.status).toBe(404);

    currentUser = "alice";
    await store.upsertShare({
      documentId: created.document.id,
      actor: alice,
      scopeType: "person",
      scopeId: "viewer",
      scopeLabel: "Viewer",
      role: "view",
    });
    currentUser = "viewer";
    const viewerSave = await app.request(`/api/office/${created.document.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ snapshot: workbook() }),
    });
    expect(viewerSave.status).toBe(403);
  });

  test("closes an unauthorized WebSocket room with 4404", async () => {
    const store = createOfficeStore(null);
    const doc = await store.openOrCreateFromFile({
      fileId: "ws-file",
      ownerId: alice.id,
      ownerName: alice.name,
      title: "WS",
      fileName: "ws.xlsx",
      kind: "xlsx",
      sizeBytes: 100,
      snapshot: workbook(),
    });
    const hub = createOfficeCollabHub(store);
    let closeCode: number | undefined;
    const refused = await hub.join({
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
    expect(refused).toEqual({ ok: false, closeCode: 4404 });
    expect(closeCode).toBe(4404);

    const first = await hub.join({
      documentId: doc.id,
      peerId: "alice-peer",
      actor: alice,
      socket: { send() {}, close() {} },
    });
    expect(first.ok).toBe(true);
    if (first.ok) expect(first.presence).toHaveLength(1);
    const second = await hub.join({
      documentId: doc.id,
      peerId: "bob-peer",
      actor: bob,
      socket: { send() {}, close() {} },
    });
    expect(second.ok).toBe(false);
  });

  test("two people joining an empty document at once: exactly one writes its first body", async () => {
    const store = createOfficeStore(null);
    const doc = await store.openOrCreateFromFile({
      fileId: "seed-file",
      ownerId: alice.id,
      ownerName: alice.name,
      title: "Seed",
      fileName: "seed.docx",
      kind: "docx",
      sizeBytes: 100,
      snapshot: documentSnapshot(),
    });
    await store.upsertShare({
      documentId: doc.id,
      actor: alice,
      scopeType: "person",
      scopeId: bob.id,
      scopeLabel: "Bob",
      role: "edit",
    });
    const hub = createOfficeCollabHub(store);
    const seedOf = (frames: string[]) =>
      frames
        .map((f) => JSON.parse(f) as { type: string; seed?: boolean })
        .find((f) => f.type === "synced")?.seed;
    const a: string[] = [];
    const b: string[] = [];
    await Promise.all([
      hub.join({
        documentId: doc.id,
        peerId: "seed-a",
        actor: alice,
        socket: { send: (d) => a.push(d), close() {} },
      }),
      hub.join({
        documentId: doc.id,
        peerId: "seed-b",
        actor: bob,
        socket: { send: (d) => b.push(d), close() {} },
      }),
    ]);
    expect([seedOf(a), seedOf(b)].sort()).toEqual([false, true]);

    // The chosen peer leaves before writing: the next one to join is chosen.
    const chosen = seedOf(a) ? "seed-a" : "seed-b";
    hub.leave(doc.id, chosen);
    const c: string[] = [];
    await hub.join({
      documentId: doc.id,
      peerId: "seed-c",
      actor: alice,
      socket: { send: (d) => c.push(d), close() {} },
    });
    expect(seedOf(c)).toBe(true);

    // Once the body exists, nobody else is asked to write it.
    const body = new Y.Doc();
    const paragraph = new Y.XmlElement("paragraph");
    paragraph.insert(0, [new Y.XmlText("Olá")]);
    body.getXmlFragment("default").insert(0, [paragraph]);
    await hub.applyYjsUpdate({
      documentId: doc.id,
      actor: alice,
      updateBase64: Buffer.from(Y.encodeStateAsUpdate(body)).toString("base64"),
    });
    const d: string[] = [];
    await hub.join({
      documentId: doc.id,
      peerId: "seed-d",
      actor: bob,
      socket: { send: (f) => d.push(f), close() {} },
    });
    expect(seedOf(d)).toBe(false);
  });

  test("Yjs updates stay bounded and are replayed to a second connection", async () => {
    const store = createOfficeStore(null);
    const doc = await store.openOrCreateFromFile({
      fileId: "yjs-file",
      ownerId: alice.id,
      ownerName: alice.name,
      title: "Yjs",
      fileName: "yjs.docx",
      kind: "docx",
      sizeBytes: 100,
      snapshot: documentSnapshot(),
    });
    await store.upsertShare({
      documentId: doc.id,
      actor: alice,
      scopeType: "person",
      scopeId: bob.id,
      scopeLabel: "Bob",
      role: "edit",
    });
    const hub = createOfficeCollabHub(store);
    const receivedByBob: string[] = [];
    await hub.join({
      documentId: doc.id,
      peerId: "peer-a",
      actor: alice,
      socket: { send: () => {}, close() {} },
    });
    await hub.join({
      documentId: doc.id,
      peerId: "peer-b",
      actor: bob,
      socket: {
        send: (data) => receivedByBob.push(data),
        close() {},
      },
    });
    const source = new Y.Doc();
    source.getText("content").insert(0, "hello yjs");
    const update = Buffer.from(Y.encodeStateAsUpdate(source)).toString(
      "base64",
    );
    const applied = await hub.applyYjsUpdate({
      documentId: doc.id,
      actor: alice,
      updateBase64: update,
    });
    expect(applied).toEqual({ ok: true, seq: 1 });
    expect(hub.getRoomUpdates(doc.id)).toEqual([update]);
    expect(receivedByBob.some((frame) => frame.includes("yjs_update"))).toBe(
      true,
    );
    const stored = await store.loadYjsState(doc.id, alice);
    expect(stored).toBeTruthy();
    const decoded = new Y.Doc();
    Y.applyUpdate(decoded, Buffer.from(stored!, "base64"));
    expect(decoded.getText("content").toString()).toBe("hello yjs");
  });
});
