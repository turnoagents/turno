import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { strToU8, zipSync } from "fflate";
import * as Y from "yjs";
import { createOfficeCollabHub } from "../src/office/collab.js";
import {
  createMinimalPptxBuffer,
  exportDocumentToDocx,
  importOfficeBuffer,
  OfficeConversionError,
} from "../src/office/convert.js";
import type { OfficeActorContext, OfficeStore } from "../src/office/store.js";

describe("Office zip-bomb & decompressed size bounds (#75)", () => {
  test("rejects a high-ratio zip-bomb disguised as .xlsx with TOO_LARGE", async () => {
    // 10 MB of zeros compresses to ~10 KB (>1000:1 ratio, exceeding 100:1 limit)
    const bombPayload = new Uint8Array(10 * 1024 * 1024);
    const zipped = zipSync({ "xl/worksheets/sheet1.xml": bombPayload });
    expect(zipped.byteLength).toBeLessThan(100 * 1024);

    let caught: unknown = null;
    try {
      await importOfficeBuffer("xlsx", zipped, "bomb.xlsx");
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(OfficeConversionError);
    expect((caught as OfficeConversionError).code).toBe("TOO_LARGE");
    expect((caught as OfficeConversionError).message).toMatch(
      /zip-bomb|limite|compactado/i,
    );
  });

  test("rejects a .docx zip with too many internal entries (>2000)", async () => {
    const entries: Record<string, Uint8Array> = {};
    const tiny = strToU8("x");
    for (let i = 0; i < 2005; i += 1) {
      entries[`word/f${i}.xml`] = tiny;
    }
    const zipped = zipSync(entries, { level: 0 });

    let caught: unknown = null;
    try {
      await importOfficeBuffer("docx", zipped, "many-entries.docx");
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(OfficeConversionError);
    expect((caught as OfficeConversionError).code).toBe("TOO_LARGE");
  });

  test("accepts legitimate .docx and .pptx archives", async () => {
    const docx = exportDocumentToDocx({
      kind: "docx",
      title: "Proposta",
      html: "<h1>Proposta</h1><p>Conteúdo normal.</p>",
      blocks: [
        { id: "b-1", type: "heading", level: 1, text: "Proposta" },
        { id: "b-2", type: "paragraph", text: "Conteúdo normal." },
      ],
      wordCount: 3,
    });
    const parsedDoc = await importOfficeBuffer("docx", docx, "Proposta.docx");
    expect(parsedDoc.kind).toBe("docx");

    const pptx = createMinimalPptxBuffer([
      { title: "Capa", bullets: ["Resumo executivo"] },
    ]);
    const parsedPptx = await importOfficeBuffer("pptx", pptx, "Deck.pptx");
    expect(parsedPptx.kind).toBe("pptx");
  });

  test("agent Yjs mutation broadcasts live yjs_update to connected room peers", async () => {
    const savedStates = new Map<string, string>();
    const fakeStore = {
      async resolveAccess() {
        return "owner" as const;
      },
      async loadYjsState(docId: string) {
        return savedStates.get(docId) ?? null;
      },
      async saveYjsState(input: { documentId: string; stateBase64: string }) {
        savedStates.set(input.documentId, input.stateBase64);
      },
    } as unknown as OfficeStore;

    const collab = createOfficeCollabHub(fakeStore);
    const received: string[] = [];
    const actor: OfficeActorContext = {
      id: "user-1",
      name: "Ana",
      kind: "user",
    };

    await collab.join({
      documentId: "doc-live-1",
      peerId: "peer-1",
      actor,
      socket: {
        send: (data) => received.push(data),
        close: () => {},
      },
    });

    await collab.publishAgentYjsMutation({
      documentId: "doc-live-1",
      actor: { id: "agent-1", name: "Atlas", kind: "agent" },
      mutate(ydoc) {
        ydoc.getMap("sheet_cells").set("Custos!R0C0", {
          sheetName: "Custos",
          row: 0,
          col: 0,
          value: 1500,
          actorId: "agent-1",
          ts: Date.now(),
        });
      },
    });

    const yjsFrames = received
      .map((raw) => JSON.parse(raw) as { type: string; updateBase64?: string })
      .filter((msg) => msg.type === "yjs_update");
    expect(yjsFrames.length).toBeGreaterThanOrEqual(1);

    const clientDoc = new Y.Doc();
    Y.applyUpdate(
      clientDoc,
      Buffer.from(yjsFrames[yjsFrames.length - 1]!.updateBase64!, "base64"),
    );
    expect(
      (
        clientDoc.getMap("sheet_cells").get("Custos!R0C0") as {
          value: number;
        }
      )?.value,
    ).toBe(1500);
  });

  test("app/package.json contains zero pro/cloud/preset editor packages", () => {
    const pkgPath = path.resolve(import.meta.dir, "../../app/package.json");
    const pkgRaw = readFileSync(pkgPath, "utf8");
    expect(pkgRaw).not.toContain("@univerjs-pro/");
    expect(pkgRaw).not.toContain("@tiptap-pro/");
    expect(pkgRaw).not.toContain("@tiptap-cloud/");
    expect(pkgRaw).not.toContain("@univerjs/presets");
    expect(pkgRaw).not.toContain("@univerjs/preset-sheets-core");
  });
});
