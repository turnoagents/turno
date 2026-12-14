import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { strFromU8, unzipSync } from "fflate";
import {
  type OfficeDocumentSnapshot,
  type OfficeWorkbookSnapshot,
  officeWorkbookSnapshotSchema,
} from "../../shared/office";
import { createDatabase } from "../src/db/client";
import {
  exportDocumentToDocx,
  exportOfficeSnapshot,
  importOfficeBuffer,
  sanitizeOfficeHtml,
} from "../src/office/convert";
import {
  createOfficeStore,
  type OfficeActorContext,
} from "../src/office/store";

/*
 * Sentinel attacks for task 100 (#359): Word and Excel without losing data.
 *
 * Each failing test is a proof of a finding in SENTINEL-100.md. Passing tests are
 * the guards that already hold. Tests never touch production code.
 */

const alice: OfficeActorContext = {
  id: "sentinel100-alice",
  name: "Alice",
  kind: "user",
};
const bob: OfficeActorContext = {
  id: "sentinel100-bob",
  name: "Bob",
  kind: "user",
};

const doc = (html: string): OfficeDocumentSnapshot => ({
  kind: "docx",
  title: "Nota",
  html,
  blocks: [],
  wordCount: 1,
});

const workbook = (
  cells: OfficeWorkbookSnapshot["sheets"][number]["cells"],
  name = "S",
): OfficeWorkbookSnapshot => ({
  kind: "xlsx",
  activeSheetId: "s1",
  sheets: [{ id: "s1", name, rowCount: 10, colCount: 4, cells }],
});

function filesOf(buffer: Uint8Array): Record<string, string> {
  const entries = unzipSync(buffer);
  const out: Record<string, string> = {};
  for (const [name, data] of Object.entries(entries)) {
    out[name] = strFromU8(data);
  }
  return out;
}

// ---------------------------------------------------------------------------
// 1. sanitizeOfficeHtml: the XSS battery must stay clean.
// ---------------------------------------------------------------------------

describe("Sentinel 100 - sanitizeOfficeHtml", () => {
  const attacks = [
    '<img src="javascript:alert(1)">',
    '<IMG SRC="JaVaScRiPt:alert(1)">',
    '<img src="data:image/svg+xml;base64,PHN2Zz4=">',
    '<img src="file:///etc/passwd">',
    '<img src="http://evil.test/a.png">',
    '<a href="java\nscript:alert(1)">x</a>',
    '<a href="&#106;avascript:alert(1)">x</a>',
    '<p style="background:url(javascript:alert(1))">x</p>',
    "<svg onload=alert(1)></svg>",
    "<math><mtext><img src=x onerror=alert(1)></mtext></math>",
    '<img src="https://ok.test/a.png" onerror="alert(1)" srcset="javascript:alert(2)">',
    '<a href="https://ok.test" onclick="alert(1)">x</a>',
    '<iframe src="javascript:alert(1)"></iframe>',
    '<p onclick="alert(1)" style="text-align:center">ok</p>',
    '<table background="javascript:alert(1)"><tr><td>x</td></tr></table>',
  ];

  test("drops javascript/data/file/http URLs, handlers, srcset and style url()", () => {
    for (const attack of attacks) {
      const clean = sanitizeOfficeHtml(attack);
      expect(clean).not.toMatch(/javascript:/i);
      expect(clean).not.toMatch(/\son[a-z]+\s*=/i);
      expect(clean).not.toMatch(/srcset/i);
      expect(clean).not.toMatch(/url\s*\(/i);
      expect(clean).not.toMatch(
        /<(?:script|style|iframe|object|embed|svg|math|form)\b/i,
      );
    }
  });

  test("keeps only https images and https/mailto links with safe attributes", () => {
    const clean = sanitizeOfficeHtml(
      '<img src="https://ok.test/a.png" onerror="x"><a href="https://ok.test" onclick="x">a</a><a href="mailto:x@example.test">m</a>',
    );
    expect(clean).toContain('<img src="https://ok.test/a.png">');
    expect(clean).toContain('href="https://ok.test"');
    expect(clean).toContain('href="mailto:x@example.test"');
    expect(clean).not.toContain("onerror");
    expect(clean).not.toContain("onclick");
  });
});

// ---------------------------------------------------------------------------
// 2. Word export: XML validity and images.
// ---------------------------------------------------------------------------

describe("Sentinel 100 - Word (.docx) XML and images", () => {
  test("never writes XML 1.0 control characters into document.xml", async () => {
    const exported = await exportOfficeSnapshot(
      doc("<p>antes\u0001depois\u000bquebra\u001ffim</p>"),
      "docx",
    );
    const documentXml = filesOf(exported.buffer)["word/document.xml"] ?? "";
    expect(documentXml).not.toMatch(
      // biome-ignore lint/suspicious/noControlCharactersInRegex: XML 1.0 forbids these control chars
      /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/,
    );
  });

  test("does not throw on an out-of-range numeric character reference", async () => {
    await expect(
      exportOfficeSnapshot(doc("<p>&#x110000;</p>"), "docx"),
    ).resolves.toBeDefined();
  });

  test("keeps an inline image through a .docx round trip", async () => {
    const png = Uint8Array.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0,
    ]);
    const built = exportDocumentToDocx(
      doc('<p>Antes</p><img src="attachment:img-1" alt="foto">'),
      { attachments: { "img-1": { bytes: png, mimeType: "image/png" } } },
    );
    const media = Object.keys(unzipSync(built)).filter((key) =>
      key.startsWith("word/media/"),
    );
    expect(media).toContain("word/media/image1.png");

    const imported = await importOfficeBuffer("docx", built, "com-imagem");
    expect(imported.kind).toBe("docx");
    if (imported.kind !== "docx") return;
    expect(imported.html).toContain("<img");
  });

  test("the HTTP export path embeds an internal attachment image", async () => {
    const exported = await exportOfficeSnapshot(
      doc('<p>Antes</p><img src="attachment:img-1" alt="foto">'),
      "docx",
    );
    const media = Object.keys(unzipSync(exported.buffer)).filter((key) =>
      key.startsWith("word/media/"),
    );
    expect(media).toHaveLength(1);
  });

  test("does not hit the network when exporting external https images", async () => {
    const originalFetch = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      throw new Error("network forbidden during export");
    }) as typeof fetch;
    try {
      const exported = await exportOfficeSnapshot(
        doc(
          '<p><img src="https://tracker.test/a.png" alt="x"><a href="https://tracker.test">link</a></p>',
        ),
        "docx",
      );
      expect(exported.buffer.byteLength).toBeGreaterThan(100);
      expect(calls).toBe(0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("ignores attachment traversal and absolute paths outside the package", async () => {
    const exported = await exportOfficeSnapshot(
      doc(
        '<img src="attachment:../../etc/passwd"><img src="/etc/passwd"><img src="/api/files/../../secret">',
      ),
      "docx",
    );
    const names = Object.keys(unzipSync(exported.buffer));
    expect(names.filter((name) => name.startsWith("word/media/"))).toEqual([]);
    expect(names.every((name) => !name.includes(".."))).toBe(true);
  });

  test("does not crash the process on deeply nested blocks", async () => {
    const depth = 40_000;
    const html =
      "<blockquote>".repeat(depth) + "<p>x</p>" + "</blockquote>".repeat(depth);
    await expect(
      exportOfficeSnapshot(doc(html), "docx"),
    ).resolves.toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// 3. Excel: formulas, bounds and schema.
// ---------------------------------------------------------------------------

describe("Sentinel 100 - Excel (.xlsx) formulas and bounds", () => {
  function formulaContents(sheetXml: string): string[] {
    return [...sheetXml.matchAll(/<f[^>]*>([\s\S]*?)<\/f>/g)].map(
      (match) => match[1] ?? "",
    );
  }

  test("neutralizes DDE formulas hidden behind +, - and @ prefixes", async () => {
    const exported = await exportOfficeSnapshot(
      workbook({
        A1: { formula: "+cmd|' /C calc'!A0", value: null },
        A2: { formula: "-cmd|' /C calc'!A0", value: null },
        A3: { formula: "=@cmd|' /C calc'!A0", value: null },
        A4: { formula: "=+cmd|' /C calc'!A0", value: null },
      }),
      "xlsx",
    );
    const sheetXml = filesOf(exported.buffer)["xl/worksheets/sheet1.xml"] ?? "";
    expect(formulaContents(sheetXml).filter((f) => /cmd\|/i.test(f))).toEqual(
      [],
    );
  });

  test("neutralizes =cmd|, =WEBSERVICE and =IMPORTXML in any case", async () => {
    const exported = await exportOfficeSnapshot(
      workbook({
        A1: { formula: "=cmd|' /C calc'!A0", value: null },
        A2: { formula: '= WEBSERVICE("https://evil.test")', value: null },
        A3: { formula: '=importxml("https://evil.test","//a")', value: null },
        A4: { formula: '=IMPORTDATA("https://evil.test")', value: null },
      }),
      "xlsx",
    );
    const sheetXml = filesOf(exported.buffer)["xl/worksheets/sheet1.xml"] ?? "";
    expect(formulaContents(sheetXml)).toEqual([]);
  });

  test("does not accept an out-of-bounds column in a cell key", () => {
    const parsed = officeWorkbookSnapshotSchema.safeParse(
      workbook({ ZZZZ1: { value: 1 } }),
    );
    expect(parsed.success).toBe(false);
  });

  test("does not accept a row beyond Excel's limit in a cell key", () => {
    const parsed = officeWorkbookSnapshotSchema.safeParse(
      workbook({ A1048577: { value: 1 } }),
    );
    expect(parsed.success).toBe(false);
  });

  test("does not export a snapshot whose cell key ExcelJS rejects", async () => {
    await expect(
      exportOfficeSnapshot(workbook({ ZZZZ1: { value: 1 } }), "xlsx"),
    ).resolves.toBeDefined();
  });

  test("rejects invalid or duplicate sheet names before export", () => {
    const invalid = officeWorkbookSnapshotSchema.safeParse(
      workbook({ A1: { value: 1 } }, "Resumo/2026"),
    );
    expect(invalid.success).toBe(false);

    const duplicate = officeWorkbookSnapshotSchema.safeParse({
      kind: "xlsx",
      activeSheetId: "s1",
      sheets: [
        { id: "s1", name: "Dup", rowCount: 2, colCount: 2, cells: {} },
        { id: "s2", name: "Dup", rowCount: 2, colCount: 2, cells: {} },
      ],
    });
    expect(duplicate.success).toBe(false);
  });

  test("escapes XML metacharacters inside a custom numFmt", async () => {
    const exported = await exportOfficeSnapshot(
      workbook({ A1: { value: 1, format: { numFmt: '"><bad>&' } } }),
      "xlsx",
    );
    const styles = filesOf(exported.buffer)["xl/styles.xml"] ?? "";
    expect(styles).not.toContain("<bad>");
  });

  test("enforces the styled-cell and merge limits at the exact boundary", () => {
    const styled = (count: number) => {
      const cells: OfficeWorkbookSnapshot["sheets"][number]["cells"] = {};
      for (let i = 0; i < count; i += 1) {
        cells[`A${i + 1}`] = { value: i, format: { bold: true } };
      }
      return officeWorkbookSnapshotSchema.safeParse({
        kind: "xlsx",
        activeSheetId: "s1",
        sheets: [
          {
            id: "s1",
            name: "S",
            rowCount: count + 1,
            colCount: 1,
            cells,
          },
        ],
      });
    };
    expect(styled(10_000).success).toBe(true);
    expect(styled(10_001).success).toBe(false);

    const merges = (count: number) =>
      officeWorkbookSnapshotSchema.safeParse({
        kind: "xlsx",
        activeSheetId: "s1",
        sheets: [
          {
            id: "s1",
            name: "S",
            rowCount: count + 1,
            colCount: 2,
            cells: {},
            merges: Array.from(
              { length: count },
              (_, i) => `A${i + 1}:B${i + 1}`,
            ),
          },
        ],
      });
    expect(merges(500).success).toBe(true);
    expect(merges(501).success).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 4. saveSnapshot: stale versions, future versions and the concurrent race.
// ---------------------------------------------------------------------------

describe("Sentinel 100 - optimistic concurrency (in memory)", () => {
  test("a stale human version gets 409 and never overwrites", async () => {
    const store = createOfficeStore(null);
    const initial = doc("<p>v1</p>");
    const opened = await store.openOrCreateFromFile({
      fileId: `sentinel100-stale-${randomUUID()}`,
      ownerId: alice.id,
      ownerName: alice.name,
      title: "Nota",
      fileName: "nota.docx",
      kind: "docx",
      sizeBytes: 100,
      snapshot: initial,
    });
    await store.upsertShare({
      documentId: opened.id,
      actor: alice,
      scopeType: "person",
      scopeId: bob.id,
      scopeLabel: "Bob",
      role: "edit",
    });
    await store.saveSnapshot({
      documentId: opened.id,
      actor: alice,
      expectedVersion: 1,
      snapshot: doc("<p>v2 da Alice</p>"),
    });
    await expect(
      store.saveSnapshot({
        documentId: opened.id,
        actor: bob,
        expectedVersion: 1,
        snapshot: doc("<p>offline do Bob</p>"),
      }),
    ).rejects.toMatchObject({ status: 409, code: "VERSION_CONFLICT" });
    const current = await store.getDocument(opened.id, alice);
    expect(
      current.document.snapshot.kind === "docx" &&
        current.document.snapshot.html,
    ).toBe("<p>v2 da Alice</p>");
  });

  test("a save with the exact current version is accepted", async () => {
    const store = createOfficeStore(null);
    const opened = await store.openOrCreateFromFile({
      fileId: `sentinel100-equal-${randomUUID()}`,
      ownerId: alice.id,
      ownerName: alice.name,
      title: "Nota",
      fileName: "nota.docx",
      kind: "docx",
      sizeBytes: 100,
      snapshot: doc("<p>v1</p>"),
    });
    const saved = await store.saveSnapshot({
      documentId: opened.id,
      actor: alice,
      expectedVersion: 1,
      snapshot: doc("<p>v2</p>"),
    });
    expect(saved.document.currentVersion).toBe(2);
  });

  test("a version from the future cannot bypass the conflict check", async () => {
    const store = createOfficeStore(null);
    const opened = await store.openOrCreateFromFile({
      fileId: `sentinel100-future-${randomUUID()}`,
      ownerId: alice.id,
      ownerName: alice.name,
      title: "Nota",
      fileName: "nota.docx",
      kind: "docx",
      sizeBytes: 100,
      snapshot: doc("<p>v1</p>"),
    });
    await expect(
      store.saveSnapshot({
        documentId: opened.id,
        actor: alice,
        expectedVersion: 99,
        snapshot: doc("<p>futuro</p>"),
      }),
    ).rejects.toMatchObject({ status: 409, code: "VERSION_CONFLICT" });
  });
});

const testDatabaseUrl = process.env.TEST_DATABASE_URL?.trim();
const dbDescribe = testDatabaseUrl ? describe : describe.skip;

dbDescribe("Sentinel 100 - concurrent saves with PostgreSQL", () => {
  let database: ReturnType<typeof createDatabase>;
  let store: ReturnType<typeof createOfficeStore>;

  beforeAll(() => {
    database = createDatabase(testDatabaseUrl ?? "", { max: 10 });
    store = createOfficeStore(database);
  });

  afterAll(async () => {
    await database.$client.close();
  });

  test("two saves with the same expectedVersion keep the document and history in agreement", async () => {
    const opened = await store.openOrCreateFromFile({
      fileId: `sentinel100-race-${randomUUID()}`,
      ownerId: alice.id,
      ownerName: alice.name,
      title: "Nota",
      fileName: "nota.docx",
      kind: "docx",
      sizeBytes: 100,
      snapshot: doc("<p>v1</p>"),
    });

    const first = store.saveSnapshot({
      documentId: opened.id,
      actor: alice,
      expectedVersion: 1,
      snapshot: doc("<p>primeira aba</p>"),
    });
    const second = store.saveSnapshot({
      documentId: opened.id,
      actor: alice,
      expectedVersion: 1,
      snapshot: doc("<p>segunda aba</p>"),
    });
    const results = await Promise.allSettled([first, second]);

    const fulfilledIndex = results.findIndex(
      (result) => result.status === "fulfilled",
    );
    const rejected = results.filter((result) => result.status === "rejected");
    expect(rejected).toHaveLength(1);

    const expectedWinner =
      fulfilledIndex === 0 ? "<p>primeira aba</p>" : "<p>segunda aba</p>";
    const current = await store.getDocument(opened.id, alice);
    const currentHtml =
      current.document.snapshot.kind === "docx"
        ? current.document.snapshot.html
        : "";
    expect(currentHtml).toBe(expectedWinner);

    const versions = await store.listVersions(opened.id, alice);
    expect(
      versions.some(
        (version) =>
          version.snapshot.kind === "docx" &&
          version.snapshot.html === currentHtml,
      ),
    ).toBe(true);
  });
});
