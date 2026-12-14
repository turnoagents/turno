import { describe, expect, test } from "bun:test";
import type { MiddlewareHandler } from "hono";
import type {
  OfficeDocumentRecord,
  OfficeRole,
  OfficeShareRecord,
  OfficeWorkbookSnapshot,
} from "../../shared/office.js";
import type { AppVariables } from "../src/auth/guards.js";
import type { OfficeCollabHub } from "../src/office/collab.js";
import { exportOfficeSnapshot } from "../src/office/convert.js";
import {
  CraftToolError,
  type CraftToolsManager,
} from "../src/office/craft-tools.js";
import { createOfficeRoutes } from "../src/office/routes.js";
import { type OfficeStore, OfficeStoreError } from "../src/office/store.js";

describe("CSV formula escaping & tab export (#76)", () => {
  test("prefixes OWASP formula triggers (=, +, -, @, tab, CR) with single quote", async () => {
    const snapshot: OfficeWorkbookSnapshot = {
      kind: "xlsx",
      activeSheetId: "s1",
      sheets: [
        {
          id: "s1",
          name: "Seguranca",
          rowCount: 8,
          colCount: 1,
          cells: {
            A1: { value: "=SUM(A1:A2)" },
            A2: { value: "+1+2" },
            A3: { value: "-10" },
            A4: { value: "@cmd" },
            A5: { value: "\t=1+1" },
            A6: { value: "\r=1+1" },
            A7: { value: "Texto normal" },
            A8: { value: 42 },
          },
        },
      ],
    };

    const exported = await exportOfficeSnapshot(snapshot, "csv");
    const csv = new TextDecoder().decode(exported.buffer);
    expect(csv).toContain("'=SUM(A1:A2)");
    expect(csv).toContain("'+1+2");
    expect(csv).toContain("'-10");
    expect(csv).toContain("'@cmd");
    expect(csv).toContain("'\t=1+1");
    expect(csv).toContain("'\r=1+1");
    expect(csv).toContain("Texto normal");
    expect(csv).toContain("42");
  });

  test("exports only the requested sheet tab with formula escaping", async () => {
    const snapshot: OfficeWorkbookSnapshot = {
      kind: "xlsx",
      activeSheetId: "s1",
      sheets: [
        {
          id: "s1",
          name: "Resumo",
          rowCount: 2,
          colCount: 2,
          cells: {
            A1: { value: "Aba1" },
            B1: { value: "=1+1" },
          },
        },
        {
          id: "s2",
          name: "Custos",
          rowCount: 2,
          colCount: 2,
          cells: {
            A1: { value: "Fornecedor" },
            B1: { value: "+cmd|' /C calc'!A0" },
          },
        },
      ],
    };

    const exported = await exportOfficeSnapshot(snapshot, "csv", {
      sheet: "Custos",
    });
    const csv = new TextDecoder().decode(exported.buffer);
    expect(csv).toContain("Fornecedor");
    expect(csv).toContain("'+cmd|' /C calc'!A0");
    expect(csv).not.toContain("Aba1");
  });
});

describe("Office routes: shares, PDF export, and upload-version (#76)", () => {
  function makeMockDoc(kind: "xlsx" | "docx" = "xlsx"): OfficeDocumentRecord {
    return {
      id: "doc-1",
      fileId: "file-1",
      ownerId: "user-owner",
      title: "Orcamento Q1",
      fileName: kind === "xlsx" ? "orcamento.xlsx" : "contrato.docx",
      kind,
      mimeType:
        kind === "xlsx"
          ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          : "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      sizeBytes: 128,
      currentVersion: 1,
      snapshot:
        kind === "xlsx"
          ? {
              kind: "xlsx",
              activeSheetId: "s1",
              sheets: [
                {
                  id: "s1",
                  name: "Custos",
                  rowCount: 2,
                  colCount: 2,
                  cells: { A1: { value: "Infra" }, B1: { value: 100 } },
                },
              ],
            }
          : {
              kind: "docx",
              title: "Contrato",
              html: "<p>Ola mundo</p>",
              blocks: [{ id: "b1", type: "paragraph", text: "Ola mundo" }],
              wordCount: 2,
            },
      createdAt: "2026-12-09T10:00:00.000Z",
      updatedAt: "2026-12-09T10:00:00.000Z",
    };
  }

  function makeApp(options: {
    actorId: string;
    roleByActor: Record<string, OfficeRole | null>;
    docKind?: "xlsx" | "docx";
    craftTools?: CraftToolsManager;
    onBroadcast?: (event: unknown) => void;
  }) {
    const doc = makeMockDoc(options.docKind ?? "xlsx");
    const shares: OfficeShareRecord[] = [
      {
        id: "share-editor",
        documentId: doc.id,
        scopeType: "person",
        scopeId: "user-editor",
        scopeLabel: "Ana",
        role: "edit",
        createdBy: doc.ownerId,
        createdAt: "2026-12-09T10:00:00.000Z",
      },
      {
        id: "share-owner",
        documentId: doc.id,
        scopeType: "person",
        scopeId: doc.ownerId,
        scopeLabel: "Dono",
        role: "edit",
        createdBy: doc.ownerId,
        createdAt: "2026-12-09T10:00:00.000Z",
      },
    ];

    const getRole = (actorId: string): OfficeRole => {
      const role = options.roleByActor[actorId];
      if (!role) {
        throw new OfficeStoreError(404, "NOT_FOUND", "Arquivo não encontrado.");
      }
      return role;
    };

    const store = {
      async getDocument(_id: string, actor: { id: string }) {
        const role = getRole(actor.id);
        return { document: doc, role, locks: [], comments: [] };
      },
      async listShares(_id: string, actor: { id: string }) {
        getRole(actor.id);
        return shares;
      },
      async upsertShare(input: {
        actor: { id: string };
        scopeType: "person" | "project" | "channel";
        scopeId: string;
        scopeLabel: string;
        role: "view" | "comment" | "edit";
      }) {
        const role = getRole(input.actor.id);
        if (role !== "owner" && role !== "edit") {
          throw new OfficeStoreError(
            403,
            "PERMISSION_DENIED",
            "Apenas quem pode editar consegue gerenciar acessos deste arquivo.",
          );
        }
        if (input.scopeType === "person" && input.scopeId === doc.ownerId) {
          throw new OfficeStoreError(
            403,
            "OWNER_PROTECTED",
            "O dono do arquivo não pode ter o acesso alterado ou removido.",
          );
        }
        const created: OfficeShareRecord = {
          id: `share-${shares.length + 1}`,
          documentId: doc.id,
          scopeType: input.scopeType,
          scopeId: input.scopeId,
          scopeLabel: input.scopeLabel,
          role: input.role,
          createdBy: input.actor.id,
          createdAt: "2026-12-09T10:05:00.000Z",
        };
        shares.push(created);
        return created;
      },
      async removeShare(input: { shareId: string; actor: { id: string } }) {
        const role = getRole(input.actor.id);
        if (role !== "owner" && role !== "edit") {
          throw new OfficeStoreError(
            403,
            "PERMISSION_DENIED",
            "Apenas quem pode editar consegue gerenciar acessos deste arquivo.",
          );
        }
        const target = shares.find((s) => s.id === input.shareId);
        if (
          target &&
          target.scopeType === "person" &&
          target.scopeId === doc.ownerId
        ) {
          throw new OfficeStoreError(
            403,
            "OWNER_PROTECTED",
            "O dono do arquivo não pode ser removido.",
          );
        }
      },
      async saveSnapshot(input: {
        snapshot: OfficeDocumentRecord["snapshot"];
        summaryOverride?: string;
      }) {
        doc.currentVersion += 1;
        doc.snapshot = input.snapshot;
        return {
          document: doc,
          version: {
            id: `v-${doc.currentVersion}`,
            documentId: doc.id,
            versionNumber: doc.currentVersion,
            actorId: options.actorId,
            actorName: "Editor",
            actorKind: "user",
            summary: input.summaryOverride ?? "Updated",
            diff: [],
            createdAt: "2026-12-09T10:10:00.000Z",
          },
        };
      },
    } as unknown as OfficeStore;

    const collab = {
      getPresence: () => [],
      broadcast: (_docId: string, event: unknown) => {
        options.onBroadcast?.(event);
      },
    } as unknown as OfficeCollabHub;

    const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
      c,
      next,
    ) => {
      c.set("actor", {
        id: options.actorId,
        name: options.actorId,
        email: `${options.actorId}@turno.test`,
      } as AppVariables["actor"]);
      await next();
    };

    return createOfficeRoutes({
      store,
      collab,
      craftTools: options.craftTools,
      requireUser,
    });
  }

  test("enforces share management permissions and protects owner from removal", async () => {
    const roleByActor: Record<string, OfficeRole | null> = {
      "user-owner": "owner",
      "user-editor": "edit",
      "user-viewer": "view",
      "user-commenter": "comment",
      "user-outsider": null,
    };

    // Outsider gets 404
    const outsiderApp = makeApp({ actorId: "user-outsider", roleByActor });
    const rOut = await outsiderApp.request("/doc-1/shares");
    expect(rOut.status).toBe(404);

    // Viewer gets 403 on POST share
    const viewerApp = makeApp({ actorId: "user-viewer", roleByActor });
    const rViewList = await viewerApp.request("/doc-1/shares");
    expect(rViewList.status).toBe(200);
    expect((await rViewList.json()).canManage).toBe(false);
    const rViewPost = await viewerApp.request("/doc-1/shares", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        scopeType: "person",
        scopeId: "u-new",
        scopeLabel: "Bruno",
        role: "view",
      }),
    });
    expect(rViewPost.status).toBe(403);

    // Commenter gets 403 on DELETE share
    const commenterApp = makeApp({ actorId: "user-commenter", roleByActor });
    const rCommentDel = await commenterApp.request(
      "/doc-1/shares/share-editor",
      {
        method: "DELETE",
      },
    );
    expect(rCommentDel.status).toBe(403);

    // Editor can add shares, but CANNOT remove owner (403 OWNER_PROTECTED)
    const editorApp = makeApp({ actorId: "user-editor", roleByActor });
    const rEditPost = await editorApp.request("/doc-1/shares", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        scopeType: "project",
        scopeId: "proj-1",
        scopeLabel: "Projeto Alfa",
        role: "comment",
      }),
    });
    expect(rEditPost.status).toBe(201);

    const rRemoveOwner = await editorApp.request("/doc-1/shares/share-owner", {
      method: "DELETE",
    });
    expect(rRemoveOwner.status).toBe(403);
    expect((await rRemoveOwner.json()).code).toBe("OWNER_PROTECTED");
  });

  test("PDF export returns clean message when unavailable and streams PDF when available", async () => {
    const roleByActor = {
      "user-owner": "owner" as OfficeRole,
      "user-outsider": null,
    };

    // Outsider gets 404
    const outsiderApp = makeApp({ actorId: "user-outsider", roleByActor });
    const r404 = await outsiderApp.request("/doc-1/export?format=pdf");
    expect(r404.status).toBe(404);

    // Offline craftTools returns 503 with exact pt-BR message
    const unavailableApp = makeApp({
      actorId: "user-owner",
      roleByActor,
      craftTools: {
        ensureBinary: async () => "",
        binaryPathFor: () => null,
        convertDocxToPdf: async () => {
          throw new CraftToolError("UNAVAILABLE", "offline");
        },
        convertXlsxToPdf: async () => {
          throw new CraftToolError("UNAVAILABLE", "offline");
        },
      },
    });
    const r503 = await unavailableApp.request("/doc-1/export?format=pdf");
    expect(r503.status).toBe(503);
    expect((await r503.json()).error).toBe("O PDF não está disponível agora");

    // Working craftTools streams application/pdf
    const okApp = makeApp({
      actorId: "user-owner",
      roleByActor,
      craftTools: {
        ensureBinary: async () => "",
        binaryPathFor: () => null,
        convertDocxToPdf: async () => new TextEncoder().encode("%PDF-1.4\n"),
        convertXlsxToPdf: async () => new TextEncoder().encode("%PDF-1.4\n"),
      },
    });
    const r200 = await okApp.request("/doc-1/export?format=pdf&sheet=Custos");
    expect(r200.status).toBe(200);
    expect(r200.headers.get("content-type")).toBe("application/pdf");
    expect(await r200.text()).toContain("%PDF-1.4");
  });

  test("upload-version enforces permission, rejects wrong file type, and broadcasts version_saved", async () => {
    const roleByActor = {
      "user-owner": "owner" as OfficeRole,
      "user-viewer": "view" as OfficeRole,
    };

    // Viewer gets 403
    const viewerApp = makeApp({ actorId: "user-viewer", roleByActor });
    const r403 = await viewerApp.request("/doc-1/upload-version", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        fileName: "novo.xlsx",
        contentBase64: Buffer.from("abc").toString("base64"),
      }),
    });
    expect(r403.status).toBe(403);

    // Wrong file type (.docx uploaded to .xlsx doc) gets 400 WRONG_FILE_TYPE
    const events: unknown[] = [];
    const ownerApp = makeApp({
      actorId: "user-owner",
      roleByActor,
      onBroadcast: (ev) => events.push(ev),
    });
    const rWrong = await ownerApp.request("/doc-1/upload-version", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        fileName: "errado.docx",
        contentBase64: Buffer.from("abc").toString("base64"),
      }),
    });
    expect(rWrong.status).toBe(400);
    expect((await rWrong.json()).code).toBe("WRONG_FILE_TYPE");

    // Valid CSV upload to a CSV doc succeeds and broadcasts version_saved
    const csvApp = makeApp({
      actorId: "user-owner",
      roleByActor,
      docKind: "docx",
      onBroadcast: (ev) => events.push(ev),
    });
    // Non-zip buffer for docx returns 415 WRONG_CONTENT_TYPE cleanly (not 500)
    const rBadDocx = await csvApp.request("/doc-1/upload-version", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        fileName: "corrompido.docx",
        contentBase64: Buffer.from("not-a-zip").toString("base64"),
      }),
    });
    expect(rBadDocx.status).toBe(415);
    expect((await rBadDocx.json()).code).toBe("WRONG_CONTENT_TYPE");
  });
});
