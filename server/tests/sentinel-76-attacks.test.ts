import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zipSync } from "fflate";
import type { MiddlewareHandler } from "hono";
import type { OfficeWorkbookSnapshot } from "../../shared/office.js";
import type { AppVariables } from "../src/auth/guards.js";
import {
  exportDocumentToDocx,
  exportOfficeSnapshot,
  importOfficeBuffer,
} from "../src/office/convert.js";
import {
  type CraftBinarySpec,
  type CraftPlatformKey,
  type CraftToolName,
  createCraftToolsManager,
} from "../src/office/craft-tools.js";
import { evaluateWorkbookFormulas } from "../src/office/formula-engine.js";
import { createOfficeRoutes } from "../src/office/routes.js";
import {
  createOfficeStore,
  type OfficeActorContext,
} from "../src/office/store.js";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }
});

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function makeRoutes(
  store = createOfficeStore(null),
  actor: OfficeActorContext = {
    id: "user-alice",
    name: "Alice",
    kind: "user",
    projectIds: ["proj-own"],
    channelIds: ["chan-own"],
    workspaceMemberIds: ["user-bob"],
  },
) {
  const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
    c,
    next,
  ) => {
    c.set("actor", {
      id: actor.id,
      name: actor.name,
      email: `${actor.id}@turno.test`,
      projectIds: actor.projectIds,
      channelIds: actor.channelIds,
    } as unknown as AppVariables["actor"]);
    await next();
  };
  return createOfficeRoutes({ store, requireUser });
}

describe("Sentinel 76 security fixes (#94)", () => {
  test("P1: upsertShare rejects projects, channels, and users outside actor access with 404", async () => {
    const store = createOfficeStore(null);
    const alice: OfficeActorContext = {
      id: "alice",
      name: "Alice",
      kind: "user",
      projectIds: ["proj-a"],
      channelIds: ["chan-a"],
      workspaceMemberIds: ["alice", "bob"],
    };

    const doc = await store.openOrCreateFromFile({
      fileId: "file-p1",
      ownerId: alice.id,
      ownerName: alice.name,
      title: "Plano",
      fileName: "plano.docx",
      kind: "docx",
      sizeBytes: 100,
      snapshot: {
        kind: "docx",
        title: "Plano",
        html: "<p>Secreto</p>",
        blocks: [{ id: "b1", type: "paragraph", text: "Secreto" }],
        wordCount: 1,
      },
    });

    await expect(
      store.upsertShare({
        documentId: doc.id,
        actor: alice,
        scopeType: "project",
        scopeId: "proj-other-workspace",
        scopeLabel: "Outro Projeto",
        role: "view",
      }),
    ).rejects.toMatchObject({ status: 404, code: "NOT_FOUND" });

    await expect(
      store.upsertShare({
        documentId: doc.id,
        actor: alice,
        scopeType: "channel",
        scopeId: "chan-other-workspace",
        scopeLabel: "Outro Canal",
        role: "view",
      }),
    ).rejects.toMatchObject({ status: 404, code: "NOT_FOUND" });

    await expect(
      store.upsertShare({
        documentId: doc.id,
        actor: alice,
        scopeType: "person",
        scopeId: "stranger-other-workspace",
        scopeLabel: "Estranho",
        role: "view",
      }),
    ).rejects.toMatchObject({ status: 404, code: "NOT_FOUND" });

    const okProject = await store.upsertShare({
      documentId: doc.id,
      actor: alice,
      scopeType: "project",
      scopeId: "proj-a",
      scopeLabel: "Projeto A",
      role: "comment",
    });
    expect(okProject.scopeId).toBe("proj-a");

    const okChannel = await store.upsertShare({
      documentId: doc.id,
      actor: alice,
      scopeType: "channel",
      scopeId: "chan-a",
      scopeLabel: "Canal A",
      role: "view",
    });
    expect(okChannel.scopeId).toBe("chan-a");
  });

  test("P2.1: rejects spoofed xlsx/docx uploads with 415 and never persists an empty workbook", async () => {
    const store = createOfficeStore(null);
    const alice: OfficeActorContext = {
      id: "user-alice",
      name: "Alice",
      kind: "user",
    };
    const app = makeRoutes(store, alice);

    const realDocx = exportDocumentToDocx({
      kind: "docx",
      title: "Fake",
      html: "<p>Nao sou planilha</p>",
      blocks: [{ id: "b1", type: "paragraph", text: "Nao sou planilha" }],
      wordCount: 3,
    });

    const resOpenSpoofXlsx = await app.request("/open", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        fileId: "spoof-xlsx-1",
        fileName: "orcamento.xlsx",
        contentBase64: Buffer.from(realDocx).toString("base64"),
      }),
    });
    expect(resOpenSpoofXlsx.status).toBe(415);
    const body1 = (await resOpenSpoofXlsx.json()) as {
      error: string;
      code: string;
    };
    expect(body1.code).toBe("WRONG_CONTENT_TYPE");
    expect(body1.error).toBe("Este arquivo não é uma planilha.");
    expect(await store.getDocumentByFileId("spoof-xlsx-1", alice)).toBeNull();

    const fakePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]);
    const resOpenSpoofDocx = await app.request("/open", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        fileId: "spoof-docx-1",
        fileName: "contrato.docx",
        contentBase64: Buffer.from(fakePng).toString("base64"),
      }),
    });
    expect(resOpenSpoofDocx.status).toBe(415);
    const body2 = (await resOpenSpoofDocx.json()) as {
      error: string;
      code: string;
    };
    expect(body2.code).toBe("WRONG_CONTENT_TYPE");
    expect(body2.error).toBe("Este arquivo não é um documento.");
    expect(await store.getDocumentByFileId("spoof-docx-1", alice)).toBeNull();

    const validWorkbook: OfficeWorkbookSnapshot = {
      kind: "xlsx",
      activeSheetId: "s1",
      sheets: [
        {
          id: "s1",
          name: "Dados",
          rowCount: 2,
          colCount: 2,
          cells: { A1: { value: "Original" } },
        },
      ],
    };
    const validXlsx = await exportOfficeSnapshot(validWorkbook, "xlsx");
    const openOk = await app.request("/open", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        fileId: "real-xlsx-1",
        fileName: "dados.xlsx",
        contentBase64: Buffer.from(validXlsx.buffer).toString("base64"),
      }),
    });
    expect(openOk.status).toBe(201);
    const { document } = (await openOk.json()) as {
      document: { id: string; currentVersion: number };
    };

    const uploadSpoof = await app.request(`/${document.id}/upload-version`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        fileName: "dados.xlsx",
        contentBase64: Buffer.from(realDocx).toString("base64"),
      }),
    });
    expect(uploadSpoof.status).toBe(415);
    const after = await store.getDocument(document.id, alice);
    expect(after.document.currentVersion).toBe(1);
    if (after.document.snapshot.kind === "xlsx") {
      expect(after.document.snapshot.sheets[0]?.cells.A1?.value).toBe(
        "Original",
      );
    }
  });

  test("P2.2: =IMAGE(...) and network formulas never trigger unhandledRejection in headless Univer", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    try {
      const snapshot: OfficeWorkbookSnapshot = {
        kind: "xlsx",
        activeSheetId: "s1",
        sheets: [
          {
            id: "s1",
            name: "Sheet1",
            rowCount: 5,
            colCount: 2,
            cells: {
              A1: { value: 10 },
              A2: { value: 20 },
              A3: { value: null, formula: "=SUM(A1:A2)" },
              B1: {
                value: null,
                formula: '=IMAGE("https://example.invalid/sample.png")',
              },
              B2: {
                value: null,
                formula: '=WEBSERVICE("https://example.invalid/data")',
              },
            },
          },
        ],
      };

      const exported = await exportOfficeSnapshot(snapshot, "xlsx");
      const imported = await importOfficeBuffer(
        "xlsx",
        exported.buffer,
        "image-test",
      );
      await evaluateWorkbookFormulas(imported as OfficeWorkbookSnapshot);
      await new Promise((r) => setTimeout(r, 50));

      expect(unhandled).toEqual([]);
      const sheet = (imported as OfficeWorkbookSnapshot).sheets[0];
      expect(sheet?.cells.A3?.value).toBe(30);
      expect(sheet?.cells.B1?.value).toBe("#N/A");
      // Written as plain text on export: the words survive, and nothing is left to evaluate.
      expect([sheet?.cells.B2?.value, sheet?.cells.B2?.formula]).toEqual([
        '=WEBSERVICE("https://example.invalid/data")',
        undefined,
      ]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  test("P2.3: bodyLimit rejects oversized JSON payloads on /open and /upload-version with 413", async () => {
    const app = makeRoutes();
    const oversizedHeader = String(40 * 1024 * 1024);

    const resOpen = await app.request("/open", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "content-length": oversizedHeader,
      },
      body: JSON.stringify({ fileId: "x", fileName: "a.xlsx" }),
    });
    expect(resOpen.status).toBe(413);
    expect((await resOpen.json()).code).toBe("TOO_LARGE");

    const resUpload = await app.request("/doc-1/upload-version", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "content-length": oversizedHeader,
      },
      body: JSON.stringify({ contentBase64: "AA==" }),
    });
    expect(resUpload.status).toBe(413);
    expect((await resUpload.json()).code).toBe("TOO_LARGE");
  });

  test("P3.1 & P3.2: CSV escapes whitespace/NBSP formula triggers while keeping numeric negatives unquoted", async () => {
    const snapshot: OfficeWorkbookSnapshot = {
      kind: "xlsx",
      activeSheetId: "s1",
      sheets: [
        {
          id: "s1",
          name: "CSV",
          rowCount: 10,
          colCount: 1,
          cells: {
            A1: { value: " =1+1" },
            A2: { value: "\u00A0+1+2" },
            A3: { value: "  -2+3" },
            A4: { value: "\u00A0@SUM(1,1)" },
            A5: { value: -42 },
            A6: { value: -10.5 },
            A7: { value: "-10" },
            A8: { formula: "=1-5", value: -4 },
          },
        },
      ],
    };

    const exported = await exportOfficeSnapshot(snapshot, "csv");
    const lines = new TextDecoder().decode(exported.buffer).split("\r\n");

    expect(lines[0]).toBe("' =1+1");
    expect(lines[1]).toBe("'\u00A0+1+2");
    expect(lines[2]).toBe("'  -2+3");
    expect(lines[3]).toBe('"\'\u00A0@SUM(1,1)"');
    expect(lines[4]).toBe("-42");
    expect(lines[5]).toBe("-10.5");
    expect(lines[6]).toBe("'-10");
    expect(lines[7]).toBe("-4");
  });

  test("P3.3: ensureBinary verifies SHA-256 of cached binary and re-downloads if tampered", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "turno-sentinel-cache-"));
    tempDirs.push(dataDir);

    const goodBin = new TextEncoder().encode("#!/bin/sh\necho good\n");
    const archive = zipSync({
      "wordcraft/wordcraft-cli": goodBin,
    });
    const spec: CraftBinarySpec = {
      tool: "wordcraft-cli",
      repo: "storytold/wordcraft",
      tag: "v0.21.0",
      archiveName: "wordcraft.zip",
      sha256: sha256(archive),
      binaryEntry: "wordcraft/wordcraft-cli",
    };

    let fetchCount = 0;
    const manifest: Record<
      CraftToolName,
      Record<CraftPlatformKey, CraftBinarySpec>
    > = {
      "wordcraft-cli": {
        darwin: spec,
        "linux-x64": spec,
        "linux-arm64": spec,
        "win32-x64": spec,
      },
      "gridcraft-cli": {
        darwin: spec,
        "linux-x64": spec,
        "linux-arm64": spec,
        "win32-x64": spec,
      },
    };

    const mgr = createCraftToolsManager({
      dataDir,
      manifest,
      fetchImpl: async () => {
        fetchCount += 1;
        return new Response(archive as unknown as BodyInit, { status: 200 });
      },
    });

    const binPath = await mgr.ensureBinary("wordcraft-cli");
    expect(fetchCount).toBe(1);

    await mgr.ensureBinary("wordcraft-cli");
    expect(fetchCount).toBe(1);

    await writeFile(binPath, "#!/bin/sh\necho modified\n", "utf8");
    const repairedPath = await mgr.ensureBinary("wordcraft-cli");
    expect(fetchCount).toBe(2);
    expect(await readFile(repairedPath, "utf8")).toBe("#!/bin/sh\necho good\n");
  });

  test("P3.4: timeout on win32 invokes taskkill /T /F /PID", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "turno-sentinel-win-"));
    tempDirs.push(dataDir);

    const fakeBin = new TextEncoder().encode("MZ");
    const archive = zipSync({ "w/wordcraft-cli.exe": fakeBin });
    const spec: CraftBinarySpec = {
      tool: "wordcraft-cli",
      repo: "storytold/wordcraft",
      tag: "v0.21.0",
      archiveName: "wordcraft-win.zip",
      sha256: sha256(archive),
      binaryEntry: "w/wordcraft-cli.exe",
    };
    const manifest: Record<
      CraftToolName,
      Record<CraftPlatformKey, CraftBinarySpec>
    > = {
      "wordcraft-cli": {
        darwin: spec,
        "linux-x64": spec,
        "linux-arm64": spec,
        "win32-x64": spec,
      },
      "gridcraft-cli": {
        darwin: spec,
        "linux-x64": spec,
        "linux-arm64": spec,
        "win32-x64": spec,
      },
    };

    const taskkillCalls: Array<{ cmd: string; args: string[] }> = [];
    const fakeSpawn = ((cmd: string, args: string[]) => {
      if (cmd === "taskkill") {
        taskkillCalls.push({ cmd, args });
        return { unref() {} };
      }
      const child = new EventEmitter() as EventEmitter & {
        pid: number;
        stdout: EventEmitter;
        stderr: EventEmitter;
        kill: () => void;
      };
      child.pid = 4321;
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.kill = () => {};
      return child;
    }) as unknown as typeof import("node:child_process").spawn;

    const mgr = createCraftToolsManager({
      dataDir,
      platform: "win32",
      arch: "x64",
      timeoutMs: 60,
      manifest,
      fetchImpl: async () =>
        new Response(archive as unknown as BodyInit, { status: 200 }),
      spawnImpl: fakeSpawn,
    });

    await expect(
      mgr.convertDocxToPdf(new Uint8Array([1, 2, 3])),
    ).rejects.toMatchObject({ code: "TIMEOUT" });
    expect(taskkillCalls).toEqual([
      { cmd: "taskkill", args: ["/T", "/F", "/PID", "4321"] },
    ]);
  });
});
