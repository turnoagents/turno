import { randomUUID } from "node:crypto";
import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import { z } from "zod";
import {
  formatA1Cell,
  formatOfficeCellDisplay,
  type OfficeCell,
  type OfficeDocBlock,
  type OfficeDocumentSnapshot,
  type OfficeWorkbookSnapshot,
  officeCellFormatSchema,
  parseA1Cell,
  parseA1Range,
} from "../../../shared/office.js";
import type { OfficeCollabHub } from "./collab.js";
import {
  docBlocksToHtml,
  exportOfficeSnapshot,
  sanitizeOfficeHtml,
} from "./convert.js";
import { evaluateWorkbookFormulas } from "./formula-engine.js";
import {
  type OfficeActorContext,
  type OfficeStore,
  OfficeStoreError,
} from "./store.js";

export interface OfficeToolsOptions {
  store: OfficeStore;
  collab?: OfficeCollabHub;
  agentId: string;
  agentName?: string;
  ownerUserId?: string;
  projectIds?: string[];
  channelIds?: string[];
}

function cloneSnapshot<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function resolveSheet(
  snapshot: OfficeWorkbookSnapshot,
  sheetSelector?: string,
) {
  if (!sheetSelector) {
    return (
      snapshot.sheets.find((s) => s.id === snapshot.activeSheetId) ??
      snapshot.sheets[0]
    );
  }
  const byId = snapshot.sheets.find((s) => s.id === sheetSelector);
  if (byId) return byId;
  const lower = sheetSelector.trim().toLowerCase();
  const byName = snapshot.sheets.find((s) => s.name.toLowerCase() === lower);
  if (!byName) {
    throw new OfficeStoreError(
      404,
      "SHEET_NOT_FOUND",
      `Aba "${sheetSelector}" não encontrada na planilha.`,
    );
  }
  return byName;
}

async function recalculateWorkbook(
  snapshot: OfficeWorkbookSnapshot,
): Promise<void> {
  await evaluateWorkbookFormulas(snapshot);
}

/**
 * All 11 native agent tools for Office documents (#359):
 * 1. `office_open`
 * 2. `office_export`
 * 3. `doc_read`
 * 4. `doc_edit`
 * 5. `doc_comment`
 * 6. `sheet_read_range`
 * 7. `sheet_write_range`
 * 8. `sheet_add_sheet`
 * 9. `sheet_rename_sheet`
 * 10. `sheet_format`
 * 11. `sheet_insert_rows`
 */
export function officeTools(options: OfficeToolsOptions): GrantedTool[] {
  const { store, collab, agentId } = options;
  const agentName = options.agentName ?? "Agente";

  const actor: OfficeActorContext = {
    id: options.ownerUserId ?? agentId,
    name: agentName,
    kind: "agent",
    projectIds: options.projectIds,
    channelIds: options.channelIds,
  };

  function tool<T>(
    name: string,
    description: string,
    parameters: z.ZodType<T>,
    execute: (value: T) => Promise<unknown>,
    reads?: boolean,
  ): GrantedTool {
    return {
      name,
      ref: `office/${name}`,
      description,
      parameters,
      ...(reads ? { reads: true } : {}),
      async execute(args: unknown) {
        const parsed = parameters.safeParse(args);
        if (!parsed.success) {
          return `Refused. ${parsed.error.issues[0]?.message ?? "Invalid arguments."}`;
        }
        try {
          return JSON.stringify(await execute(parsed.data));
        } catch (error) {
          if (error instanceof OfficeStoreError) {
            if (error.conflict && collab) {
              collab.broadcast(error.conflict.documentId, {
                type: "agent_conflict",
                documentId: error.conflict.documentId,
                conflict: error.conflict,
              });
            }
            return `Refused. ${error.message}`;
          }
          throw error;
        }
      },
    } as GrantedTool;
  }

  async function broadcastSave(
    documentId: string,
    versionNumber: number,
    summary: string,
    diff: { summary: string; cellChanges: any[]; docChanges: any[] },
  ) {
    collab?.broadcast(documentId, {
      type: "version_saved",
      documentId,
      versionNumber,
      actorId: agentId,
      actorName: agentName,
      actorKind: "agent",
      summary,
      diff,
    });
  }

  return [
    tool(
      "office_open",
      "Open an Office document (.xlsx, .csv, .docx, .pptx) by documentId or fileId and return its metadata, structure, and current version.",
      z
        .object({
          documentId: z.string().trim().min(1).optional(),
          fileId: z.string().trim().min(1).optional(),
        })
        .strict(),
      async (input) => {
        if (!input.documentId && !input.fileId) {
          throw new OfficeStoreError(
            400,
            "MISSING_ID",
            "Informe documentId ou fileId.",
          );
        }
        const docId = input.documentId
          ? input.documentId
          : (await store.getDocumentByFileId(input.fileId!, actor))?.document
              .id;
        if (!docId) {
          throw new OfficeStoreError(
            404,
            "NOT_FOUND",
            "Documento não encontrado.",
          );
        }
        const { document, role, locks } = await store.getDocument(docId, actor);
        return {
          documentId: document.id,
          fileId: document.fileId,
          title: document.title,
          fileName: document.fileName,
          kind: document.kind,
          readOnly: document.readOnly,
          role,
          currentVersion: document.currentVersion,
          locks,
          sheets:
            document.snapshot.kind === "xlsx" ||
            document.snapshot.kind === "csv"
              ? document.snapshot.sheets.map((s) => ({
                  id: s.id,
                  name: s.name,
                  rowCount: s.rowCount,
                  colCount: s.colCount,
                }))
              : undefined,
          slideCount:
            document.snapshot.kind === "pptx"
              ? document.snapshot.slides.length
              : undefined,
          wordCount:
            document.snapshot.kind === "docx"
              ? document.snapshot.wordCount
              : undefined,
        };
      },
      true,
    ),

    tool(
      "office_export",
      "Export an Office document to its native binary format (.xlsx, .csv, or .docx) and return size, MIME type, and base64 payload.",
      z
        .object({
          documentId: z.string().trim().min(1),
          format: z.enum(["xlsx", "csv", "docx"]).optional(),
        })
        .strict(),
      async (input) => {
        const { document } = await store.getDocument(input.documentId, actor);
        const exported = await exportOfficeSnapshot(
          document.snapshot,
          input.format,
        );
        return {
          documentId: document.id,
          fileName: `${document.title}.${exported.extension}`,
          mimeType: exported.mimeType,
          sizeBytes: exported.buffer.byteLength,
          base64: Buffer.from(exported.buffer).toString("base64"),
        };
      },
      true,
    ),

    tool(
      "doc_read",
      "Read the structured blocks, HTML, and word count of a Word (.docx) document.",
      z
        .object({
          documentId: z.string().trim().min(1),
        })
        .strict(),
      async (input) => {
        const { document } = await store.getDocument(input.documentId, actor);
        if (document.snapshot.kind !== "docx") {
          throw new OfficeStoreError(
            400,
            "WRONG_KIND",
            "doc_read só funciona em documentos Word (.docx).",
          );
        }
        return {
          documentId: document.id,
          currentVersion: document.currentVersion,
          title: document.snapshot.title,
          wordCount: document.snapshot.wordCount,
          blocks: document.snapshot.blocks,
        };
      },
      true,
    ),

    tool(
      "doc_edit",
      "Edit a Word (.docx) document by replacing a block, appending a block, or deleting a block. Creates an undoable version and refuses to overwrite a newer human edit.",
      z
        .object({
          documentId: z.string().trim().min(1),
          expectedVersion: z.number().int().min(1).optional(),
          operation: z.enum(["replace_block", "append_block", "delete_block"]),
          blockId: z.string().trim().min(1).optional(),
          blockType: z
            .enum([
              "heading",
              "paragraph",
              "bullet_list",
              "ordered_list",
              "blockquote",
              "code",
            ])
            .optional(),
          level: z.number().int().min(1).max(6).optional(),
          text: z.string().optional(),
          items: z.array(z.string()).optional(),
          summary: z.string().trim().max(240).optional(),
        })
        .strict(),
      async (input) => {
        const { document } = await store.getDocument(input.documentId, actor);
        if (document.snapshot.kind !== "docx") {
          throw new OfficeStoreError(
            400,
            "WRONG_KIND",
            "doc_edit só funciona em documentos Word (.docx).",
          );
        }

        collab?.setAgentPresence(
          document.id,
          {
            actorId: agentId,
            actorName: agentName,
            actorKind: "agent",
            blockId: input.blockId,
            statusText: "editando documento",
          },
          agentId,
        );

        try {
          const next = cloneSnapshot<OfficeDocumentSnapshot>(document.snapshot);
          if (input.operation === "replace_block") {
            const idx = next.blocks.findIndex((b) => b.id === input.blockId);
            if (idx < 0) {
              throw new OfficeStoreError(
                404,
                "BLOCK_NOT_FOUND",
                `Bloco "${input.blockId ?? ""}" não encontrado.`,
              );
            }
            const existing = next.blocks[idx];
            const nextText = input.text ?? existing.text;
            next.blocks[idx] = {
              ...existing,
              ...(input.blockType ? { type: input.blockType } : {}),
              ...(input.level ? { level: input.level } : {}),
              ...(input.items ? { items: input.items } : {}),
              text: nextText,
              html: undefined,
            };
          } else if (input.operation === "append_block") {
            const newBlock: OfficeDocBlock = {
              id: input.blockId ?? `b-${randomUUID().slice(0, 8)}`,
              type: input.blockType ?? "paragraph",
              ...(input.level ? { level: input.level } : {}),
              text: input.text ?? (input.items ?? []).join("\n"),
              ...(input.items ? { items: input.items } : {}),
            };
            next.blocks.push(newBlock);
          } else if (input.operation === "delete_block") {
            next.blocks = next.blocks.filter((b) => b.id !== input.blockId);
          }

          next.html = sanitizeOfficeHtml(docBlocksToHtml(next.blocks));
          const joined = next.blocks
            .map((b) => b.text)
            .join(" ")
            .trim();
          next.wordCount = joined
            ? joined.split(/\s+/).filter(Boolean).length
            : 0;

          const saved = await store.saveSnapshot({
            documentId: document.id,
            actor,
            snapshot: next,
            expectedVersion: input.expectedVersion ?? document.currentVersion,
            summaryOverride: input.summary,
          });

          await collab?.publishAgentYjsMutation({
            documentId: document.id,
            actor,
            mutate(ydoc) {
              const meta = ydoc.getMap<unknown>("doc_meta");
              meta.set("html", next.html);
              meta.set("plainText", joined);
              meta.set("version", saved.version.versionNumber);
              meta.set("actorId", agentId);
              meta.set("ts", Date.now());
            },
          });

          await broadcastSave(
            document.id,
            saved.version.versionNumber,
            saved.version.summary,
            saved.version.diff,
          );

          return {
            documentId: document.id,
            versionNumber: saved.version.versionNumber,
            summary: saved.version.summary,
            wordCount: next.wordCount,
          };
        } finally {
          collab?.setAgentPresence(document.id, null, agentId);
        }
      },
    ),

    tool(
      "doc_comment",
      "Add a comment anchored to a block, cell, or selection on an Office document.",
      z
        .object({
          documentId: z.string().trim().min(1),
          body: z.string().trim().min(1).max(4000),
          parentId: z.string().trim().min(1).optional(),
          blockId: z.string().trim().min(1).optional(),
          sheetId: z.string().trim().min(1).optional(),
          cellRef: z.string().trim().min(1).optional(),
          quote: z.string().trim().max(500).optional(),
        })
        .strict(),
      async (input) => {
        const anchor = input.cellRef
          ? {
              type: "cell" as const,
              sheetId: input.sheetId,
              ref: input.cellRef,
              quote: input.quote,
            }
          : input.blockId
            ? {
                type: "block" as const,
                blockId: input.blockId,
                quote: input.quote,
              }
            : null;
        const comment = await store.addComment({
          documentId: input.documentId,
          actor,
          body: input.body,
          parentId: input.parentId ?? null,
          anchor,
        });
        return { comment };
      },
    ),

    tool(
      "sheet_read_range",
      "Read a rectangular A1 range (e.g. 'A1:D10') from a spreadsheet (.xlsx or .csv).",
      z
        .object({
          documentId: z.string().trim().min(1),
          sheet: z.string().trim().min(1).optional(),
          range: z.string().trim().min(1),
        })
        .strict(),
      async (input) => {
        const { document } = await store.getDocument(input.documentId, actor);
        if (
          document.snapshot.kind !== "xlsx" &&
          document.snapshot.kind !== "csv"
        ) {
          throw new OfficeStoreError(
            400,
            "WRONG_KIND",
            "sheet_read_range só funciona em planilhas (.xlsx ou .csv).",
          );
        }
        const sheet = resolveSheet(document.snapshot, input.sheet);
        const { start, end } = parseA1Range(input.range);
        const rows: Array<
          Array<{
            ref: string;
            value: unknown;
            formula?: string;
            formatted: string;
          }>
        > = [];

        for (let r = start.row; r <= end.row; r += 1) {
          const rowOut = [];
          for (let c = start.col; c <= end.col; c += 1) {
            const ref = formatA1Cell(r, c);
            const cell = sheet.cells[ref];
            rowOut.push({
              ref,
              value: cell?.value ?? null,
              ...(cell?.formula ? { formula: cell.formula } : {}),
              formatted: formatOfficeCellDisplay(cell, sheet.cells),
            });
          }
          rows.push(rowOut);
        }

        return {
          documentId: document.id,
          currentVersion: document.currentVersion,
          sheetId: sheet.id,
          sheetName: sheet.name,
          range: input.range,
          rows,
        };
      },
      true,
    ),

    tool(
      "sheet_write_range",
      "Write a 2D matrix of values or formulas starting at a top-left A1 cell (e.g. 'B2'). Creates an undoable version and broadcasts live updates.",
      z
        .object({
          documentId: z.string().trim().min(1),
          sheet: z.string().trim().min(1).optional(),
          startCell: z.string().trim().min(1),
          values: z
            .array(
              z.array(z.union([z.string(), z.number(), z.boolean(), z.null()])),
            )
            .min(1),
          expectedVersion: z.number().int().min(1).optional(),
          summary: z.string().trim().max(240).optional(),
        })
        .strict(),
      async (input) => {
        const { document } = await store.getDocument(input.documentId, actor);
        if (
          document.snapshot.kind !== "xlsx" &&
          document.snapshot.kind !== "csv"
        ) {
          throw new OfficeStoreError(
            400,
            "WRONG_KIND",
            "sheet_write_range só funciona em planilhas (.xlsx ou .csv).",
          );
        }

        const next = cloneSnapshot<OfficeWorkbookSnapshot>(document.snapshot);
        const sheet = resolveSheet(next, input.sheet);
        const origin = parseA1Cell(input.startCell);

        collab?.setAgentPresence(
          document.id,
          {
            actorId: agentId,
            actorName: agentName,
            actorKind: "agent",
            sheetId: sheet.id,
            cellRef: origin.ref,
            statusText: `escrevendo em ${sheet.name}`,
          },
          agentId,
        );

        try {
          for (let r = 0; r < input.values.length; r += 1) {
            const row = input.values[r];
            for (let c = 0; c < row.length; c += 1) {
              const ref = formatA1Cell(origin.row + r, origin.col + c);
              const val = row[c];
              const existingFormat = sheet.cells[ref]?.format;
              if (typeof val === "string" && val.trim().startsWith("=")) {
                sheet.cells[ref] = {
                  value: null,
                  formula: val.trim(),
                  ...(existingFormat ? { format: existingFormat } : {}),
                };
              } else {
                sheet.cells[ref] = {
                  value: val,
                  ...(existingFormat ? { format: existingFormat } : {}),
                };
              }
            }
            if (origin.row + r + 1 > sheet.rowCount) {
              sheet.rowCount = origin.row + r + 1;
            }
            if (origin.col + row.length > sheet.colCount) {
              sheet.colCount = origin.col + row.length;
            }
          }

          await recalculateWorkbook(next);

          const saved = await store.saveSnapshot({
            documentId: document.id,
            actor,
            snapshot: next,
            expectedVersion: input.expectedVersion ?? document.currentVersion,
            summaryOverride: input.summary,
          });

          await collab?.publishAgentYjsMutation({
            documentId: document.id,
            actor,
            mutate(ydoc) {
              const cellsMap = ydoc.getMap<unknown>("sheet_cells");
              const ts = Date.now();
              for (let r = 0; r < input.values.length; r += 1) {
                const rowVals = input.values[r] ?? [];
                for (let c = 0; c < rowVals.length; c += 1) {
                  const rowIdx = origin.row + r;
                  const colIdx = origin.col + c;
                  const ref = formatA1Cell(rowIdx, colIdx);
                  const cell = sheet.cells[ref];
                  cellsMap.set(`${sheet.name}!R${rowIdx}C${colIdx}`, {
                    sheetName: sheet.name,
                    row: rowIdx,
                    col: colIdx,
                    value: cell?.value ?? null,
                    ...(cell?.formula ? { formula: cell.formula } : {}),
                    ...(cell?.format ? { format: cell.format } : {}),
                    actorId: agentId,
                    ts,
                  });
                }
              }
            },
          });

          await broadcastSave(
            document.id,
            saved.version.versionNumber,
            saved.version.summary,
            saved.version.diff,
          );

          return {
            documentId: document.id,
            sheetId: sheet.id,
            versionNumber: saved.version.versionNumber,
            summary: saved.version.summary,
            cellChanges: saved.version.diff.cellChanges,
          };
        } finally {
          collab?.setAgentPresence(document.id, null, agentId);
        }
      },
    ),

    tool(
      "sheet_add_sheet",
      "Add a new tab (worksheet) to an .xlsx workbook.",
      z
        .object({
          documentId: z.string().trim().min(1),
          name: z.string().trim().min(1).max(60),
          expectedVersion: z.number().int().min(1).optional(),
        })
        .strict(),
      async (input) => {
        const { document } = await store.getDocument(input.documentId, actor);
        if (document.snapshot.kind !== "xlsx") {
          throw new OfficeStoreError(
            400,
            "WRONG_KIND",
            "sheet_add_sheet só funciona em planilhas .xlsx.",
          );
        }
        const next = cloneSnapshot<OfficeWorkbookSnapshot>(document.snapshot);
        const newId = `sheet-${next.sheets.length + 1}-${randomUUID().slice(0, 4)}`;
        next.sheets.push({
          id: newId,
          name: input.name,
          rowCount: 20,
          colCount: 8,
          cells: {},
        });
        next.activeSheetId = newId;

        const saved = await store.saveSnapshot({
          documentId: document.id,
          actor,
          snapshot: next,
          expectedVersion: input.expectedVersion ?? document.currentVersion,
          summaryOverride: `Adicionou aba "${input.name}"`,
        });

        await collab?.publishAgentYjsMutation({
          documentId: document.id,
          actor,
          mutate(ydoc) {
            ydoc.getArray<unknown>("sheet_ops").push([
              {
                action: "add_sheet",
                sheetId: newId,
                sheetName: input.name,
                actorId: agentId,
                ts: Date.now(),
              },
            ]);
          },
        });

        await broadcastSave(
          document.id,
          saved.version.versionNumber,
          saved.version.summary,
          saved.version.diff,
        );

        return {
          documentId: document.id,
          sheetId: newId,
          name: input.name,
          versionNumber: saved.version.versionNumber,
        };
      },
    ),

    tool(
      "sheet_rename_sheet",
      "Rename an existing tab (worksheet) in a spreadsheet.",
      z
        .object({
          documentId: z.string().trim().min(1),
          sheet: z.string().trim().min(1),
          newName: z.string().trim().min(1).max(60),
          expectedVersion: z.number().int().min(1).optional(),
        })
        .strict(),
      async (input) => {
        const { document } = await store.getDocument(input.documentId, actor);
        if (
          document.snapshot.kind !== "xlsx" &&
          document.snapshot.kind !== "csv"
        ) {
          throw new OfficeStoreError(
            400,
            "WRONG_KIND",
            "sheet_rename_sheet só funciona em planilhas.",
          );
        }
        const next = cloneSnapshot<OfficeWorkbookSnapshot>(document.snapshot);
        const sheet = resolveSheet(next, input.sheet);
        const oldName = sheet.name;
        sheet.name = input.newName;
        await recalculateWorkbook(next);

        const saved = await store.saveSnapshot({
          documentId: document.id,
          actor,
          snapshot: next,
          expectedVersion: input.expectedVersion ?? document.currentVersion,
          summaryOverride: `Renomeou aba "${oldName}" para "${input.newName}"`,
        });

        await collab?.publishAgentYjsMutation({
          documentId: document.id,
          actor,
          mutate(ydoc) {
            ydoc.getArray<unknown>("sheet_ops").push([
              {
                action: "rename_sheet",
                sheetId: sheet.id,
                sheetName: oldName,
                newName: input.newName,
                actorId: agentId,
                ts: Date.now(),
              },
            ]);
          },
        });

        await broadcastSave(
          document.id,
          saved.version.versionNumber,
          saved.version.summary,
          saved.version.diff,
        );

        return {
          documentId: document.id,
          sheetId: sheet.id,
          oldName,
          newName: input.newName,
          versionNumber: saved.version.versionNumber,
        };
      },
    ),

    tool(
      "sheet_format",
      "Apply visual or numeric formatting (bold, italic, alignment, currency, percent) to a cell range.",
      z
        .object({
          documentId: z.string().trim().min(1),
          sheet: z.string().trim().min(1).optional(),
          range: z.string().trim().min(1),
          format: officeCellFormatSchema,
          expectedVersion: z.number().int().min(1).optional(),
        })
        .strict(),
      async (input) => {
        const { document } = await store.getDocument(input.documentId, actor);
        if (
          document.snapshot.kind !== "xlsx" &&
          document.snapshot.kind !== "csv"
        ) {
          throw new OfficeStoreError(
            400,
            "WRONG_KIND",
            "sheet_format só funciona em planilhas.",
          );
        }
        const next = cloneSnapshot<OfficeWorkbookSnapshot>(document.snapshot);
        const sheet = resolveSheet(next, input.sheet);
        const { start, end } = parseA1Range(input.range);

        for (let r = start.row; r <= end.row; r += 1) {
          for (let c = start.col; c <= end.col; c += 1) {
            const ref = formatA1Cell(r, c);
            const existing = sheet.cells[ref] ?? { value: null };
            sheet.cells[ref] = {
              ...existing,
              format: { ...existing.format, ...input.format },
            };
          }
        }
        await recalculateWorkbook(next);

        const saved = await store.saveSnapshot({
          documentId: document.id,
          actor,
          snapshot: next,
          expectedVersion: input.expectedVersion ?? document.currentVersion,
          summaryOverride: `Formatou ${input.range} em ${sheet.name}`,
        });

        await collab?.publishAgentYjsMutation({
          documentId: document.id,
          actor,
          mutate(ydoc) {
            const cellsMap = ydoc.getMap<unknown>("sheet_cells");
            const ts = Date.now();
            for (let r = start.row; r <= end.row; r += 1) {
              for (let c = start.col; c <= end.col; c += 1) {
                const ref = formatA1Cell(r, c);
                const cell = sheet.cells[ref];
                cellsMap.set(`${sheet.name}!R${r}C${c}`, {
                  sheetName: sheet.name,
                  row: r,
                  col: c,
                  value: cell?.value ?? null,
                  ...(cell?.formula ? { formula: cell.formula } : {}),
                  ...(cell?.format ? { format: cell.format } : {}),
                  actorId: agentId,
                  ts,
                });
              }
            }
          },
        });

        await broadcastSave(
          document.id,
          saved.version.versionNumber,
          saved.version.summary,
          saved.version.diff,
        );

        return {
          documentId: document.id,
          sheetId: sheet.id,
          range: input.range,
          versionNumber: saved.version.versionNumber,
        };
      },
    ),

    tool(
      "sheet_insert_rows",
      "Insert one or more rows at a 1-based row index in a spreadsheet, shifting existing rows down.",
      z
        .object({
          documentId: z.string().trim().min(1),
          sheet: z.string().trim().min(1).optional(),
          atRow: z.number().int().min(1),
          rows: z
            .array(
              z.array(z.union([z.string(), z.number(), z.boolean(), z.null()])),
            )
            .min(1),
          expectedVersion: z.number().int().min(1).optional(),
        })
        .strict(),
      async (input) => {
        const { document } = await store.getDocument(input.documentId, actor);
        if (
          document.snapshot.kind !== "xlsx" &&
          document.snapshot.kind !== "csv"
        ) {
          throw new OfficeStoreError(
            400,
            "WRONG_KIND",
            "sheet_insert_rows só funciona em planilhas.",
          );
        }
        const next = cloneSnapshot<OfficeWorkbookSnapshot>(document.snapshot);
        const sheet = resolveSheet(next, input.sheet);
        const insertIndex = input.atRow - 1;
        const shiftBy = input.rows.length;

        const shifted: Record<string, OfficeCell> = {};
        for (const [ref, cell] of Object.entries(sheet.cells)) {
          const parsed = parseA1Cell(ref);
          const targetRow =
            parsed.row >= insertIndex ? parsed.row + shiftBy : parsed.row;
          shifted[formatA1Cell(targetRow, parsed.col)] = cell;
        }

        input.rows.forEach((rowVals, offset) => {
          rowVals.forEach((val, colIdx) => {
            const ref = formatA1Cell(insertIndex + offset, colIdx);
            if (typeof val === "string" && val.trim().startsWith("=")) {
              shifted[ref] = { value: null, formula: val.trim() };
            } else {
              shifted[ref] = { value: val };
            }
          });
        });

        sheet.cells = shifted;
        sheet.rowCount += shiftBy;
        await recalculateWorkbook(next);

        const saved = await store.saveSnapshot({
          documentId: document.id,
          actor,
          snapshot: next,
          expectedVersion: input.expectedVersion ?? document.currentVersion,
          summaryOverride: `Inseriu ${shiftBy} linha(s) em ${sheet.name}`,
        });

        await collab?.publishAgentYjsMutation({
          documentId: document.id,
          actor,
          mutate(ydoc) {
            ydoc.getArray<unknown>("sheet_ops").push([
              {
                action: "insert_rows",
                sheetId: sheet.id,
                sheetName: sheet.name,
                atRow: input.atRow,
                count: shiftBy,
                rows: input.rows,
                actorId: agentId,
                ts: Date.now(),
              },
            ]);
          },
        });

        await broadcastSave(
          document.id,
          saved.version.versionNumber,
          saved.version.summary,
          saved.version.diff,
        );

        return {
          documentId: document.id,
          sheetId: sheet.id,
          insertedRows: shiftBy,
          versionNumber: saved.version.versionNumber,
        };
      },
    ),
  ];
}
