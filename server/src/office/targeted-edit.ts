import { randomUUID } from "node:crypto";
import {
  formatA1Cell,
  type OfficeContentSnapshot,
  type OfficeDocumentRecord,
  type OfficeEditProposalResponse,
  type OfficeEditSelection,
  type OfficeVersionRecord,
  parseA1Cell,
} from "../../../shared/office.js";
import {
  buildTargetedEditPrompt,
  type TargetedEditLocale,
  type TargetedEditPreset,
} from "../../../shared/targeted-edit.js";
import { htmlToDocBlocks, sanitizeOfficeHtml } from "./convert.js";
import { evaluateWorkbookFormulas } from "./formula-engine.js";
import {
  type OfficeActorContext,
  type OfficeStore,
  OfficeStoreError,
} from "./store.js";

export type OfficeTargetedEditCompleter = (
  prompt: string,
  context: {
    documentId: string;
    kind: OfficeDocumentRecord["kind"];
    preset?: TargetedEditPreset;
    instruction?: string;
    locale: TargetedEditLocale;
  },
) => Promise<string>;

interface PendingOfficeEdit {
  editId: string;
  documentId: string;
  actorId: string;
  baseVersion: number;
  beforeText: string;
  proposedText: string;
  summary: string;
  selection: OfficeEditSelection;
  instruction?: string;
  preset?: TargetedEditPreset;
  createdAt: number;
}

const PENDING_EDIT_TTL_MS = 30 * 60 * 1000;
const MAX_PENDING_EDITS = 500;

export class OfficeTargetedEditManager {
  private readonly pending = new Map<string, PendingOfficeEdit>();
  private readonly complete?: OfficeTargetedEditCompleter;

  constructor(complete?: OfficeTargetedEditCompleter) {
    this.complete = complete;
  }

  private pruneExpired(): void {
    const cutoff = Date.now() - PENDING_EDIT_TTL_MS;
    for (const [id, item] of this.pending.entries()) {
      if (item.createdAt < cutoff) {
        this.pending.delete(id);
      }
    }
    while (this.pending.size >= MAX_PENDING_EDITS) {
      const oldest = this.pending.keys().next().value;
      if (oldest === undefined) break;
      this.pending.delete(oldest);
    }
  }

  async propose(params: {
    store: OfficeStore;
    documentId: string;
    actor: OfficeActorContext;
    selection: OfficeEditSelection;
    instruction?: string;
    preset?: TargetedEditPreset;
    locale?: TargetedEditLocale;
  }): Promise<OfficeEditProposalResponse> {
    const { document, role } = await params.store.getDocument(
      params.documentId,
      params.actor,
    );
    if (role !== "owner" && role !== "edit") {
      throw new OfficeStoreError(
        403,
        "PERMISSION_DENIED",
        "Sem permissão para editar este arquivo.",
      );
    }
    if (document.kind === "pptx") {
      throw new OfficeStoreError(
        400,
        "UNSUPPORTED",
        "Apresentações são somente visualização e não aceitam edição dirigida.",
      );
    }
    if (!this.complete) {
      throw new OfficeStoreError(
        503,
        "AI_UNAVAILABLE",
        "O modelo de edição dirigida não está configurado agora.",
      );
    }

    const locale: TargetedEditLocale = params.locale ?? "pt-BR";
    const beforeText = extractSelectionText(
      document.snapshot,
      params.selection,
    );
    if (!beforeText.trim()) {
      throw new OfficeStoreError(
        400,
        "EMPTY_SELECTION",
        "Selecione um trecho ou célula com conteúdo antes de pedir uma edição.",
      );
    }

    const targetPath =
      params.selection.kind === "sheet_range"
        ? `${params.selection.sheetId}:${params.selection.range}`
        : "doc:selection";

    const basePrompt = buildTargetedEditPrompt(
      {
        target: {
          kind: "file",
          id: document.id,
          selection: {
            text: beforeText,
            start: 0,
            end: beforeText.length,
            path: targetPath,
          },
        },
        instruction: params.instruction,
        preset: params.preset,
      },
      { locale },
    );

    const outputConstraint =
      params.selection.kind === "sheet_range"
        ? locale === "pt-BR"
          ? "\nResponda SOMENTE com o novo valor (ou linhas separadas por quebra de linha e colunas por TAB para faixa de células), sem explicações nem blocos de código."
          : "\nRespond ONLY with the replacement value (or newline-separated rows with TAB-separated columns for a cell range), with no explanations or code fences."
        : locale === "pt-BR"
          ? "\nResponda SOMENTE com o novo trecho pronto para substituir o original, sem aspas extras, sem explicações e sem blocos de código."
          : "\nRespond ONLY with the replacement text ready to substitute the original, with no extra quotes, explanations, or code fences.";

    const rawProposal = await this.complete(
      `${basePrompt}${outputConstraint}`,
      {
        documentId: document.id,
        kind: document.kind,
        preset: params.preset,
        instruction: params.instruction,
        locale,
      },
    );

    const proposedText = cleanProposedOutput(rawProposal);
    if (!proposedText) {
      throw new OfficeStoreError(
        400,
        "EMPTY_PROPOSAL",
        "O agente não retornou uma sugestão válida.",
      );
    }

    const summary = buildProposalSummary(
      params.selection,
      params.preset,
      params.instruction,
    );

    this.pruneExpired();
    const editId = randomUUID();
    const record: PendingOfficeEdit = {
      editId,
      documentId: document.id,
      actorId: params.actor.id,
      baseVersion: document.currentVersion,
      beforeText,
      proposedText,
      summary,
      selection: params.selection,
      instruction: params.instruction,
      preset: params.preset,
      createdAt: Date.now(),
    };
    this.pending.set(editId, record);

    return {
      editId,
      documentId: document.id,
      baseVersion: document.currentVersion,
      beforeText,
      proposedText,
      summary,
      selection: params.selection,
      ...(params.instruction ? { instruction: params.instruction } : {}),
      ...(params.preset ? { preset: params.preset } : {}),
      status: "pending",
    };
  }

  async accept(params: {
    store: OfficeStore;
    documentId: string;
    editId: string;
    actor: OfficeActorContext;
  }): Promise<{
    editId: string;
    status: "accepted";
    document: OfficeDocumentRecord;
    version: OfficeVersionRecord;
  }> {
    this.pruneExpired();
    const pending = this.pending.get(params.editId);
    if (!pending || pending.documentId !== params.documentId) {
      throw new OfficeStoreError(
        404,
        "EDIT_NOT_FOUND",
        "Proposta de edição não encontrada ou expirada.",
      );
    }

    const { document, role } = await params.store.getDocument(
      params.documentId,
      params.actor,
    );
    if (role !== "owner" && role !== "edit") {
      throw new OfficeStoreError(
        403,
        "PERMISSION_DENIED",
        "Sem permissão para aplicar esta edição.",
      );
    }

    const updatedSnapshot = await applyTargetedEditToSnapshot(
      document.snapshot,
      pending.selection,
      pending.beforeText,
      pending.proposedText,
    );

    const saved = await params.store.saveSnapshot({
      documentId: document.id,
      actor: params.actor,
      snapshot: updatedSnapshot,
      expectedVersion: pending.baseVersion,
      summaryOverride: pending.summary,
    });

    this.pending.delete(params.editId);
    return {
      editId: params.editId,
      status: "accepted",
      document: saved.document,
      version: saved.version,
    };
  }

  async discard(params: {
    store: OfficeStore;
    documentId: string;
    editId: string;
    actor: OfficeActorContext;
  }): Promise<{ editId: string; status: "discarded" }> {
    // Verify the actor still has access to the document.
    await params.store.getDocument(params.documentId, params.actor);
    const pending = this.pending.get(params.editId);
    if (pending && pending.documentId === params.documentId) {
      this.pending.delete(params.editId);
    }
    return { editId: params.editId, status: "discarded" };
  }
}

function cleanProposedOutput(raw: string): string {
  const trimmed = raw.trim();
  const fenced = /^```[a-zA-Z0-9_-]*\n([\s\S]*?)\n```$/.exec(trimmed);
  return (fenced ? fenced[1] : trimmed).trim();
}

function buildProposalSummary(
  selection: OfficeEditSelection,
  preset?: TargetedEditPreset,
  instruction?: string,
): string {
  const where =
    selection.kind === "sheet_range"
      ? `faixa ${selection.range}`
      : "trecho selecionado";
  if (instruction?.trim()) {
    return `Edição do agente em ${where}: ${instruction.trim().slice(0, 120)}`;
  }
  if (preset) {
    return `Edição do agente (${preset}) em ${where}`;
  }
  return `Edição do agente em ${where}`;
}

function parseRangeBounds(range: string): {
  startRow: number;
  startCol: number;
  endRow: number;
  endCol: number;
} {
  const clean = range.replace(/\$/g, "").trim();
  const parts = clean.split(":");
  const a = parseA1Cell(parts[0]);
  const b = parts[1] ? parseA1Cell(parts[1]) : a;
  return {
    startRow: Math.min(a.row, b.row),
    startCol: Math.min(a.col, b.col),
    endRow: Math.max(a.row, b.row),
    endCol: Math.max(a.col, b.col),
  };
}

function extractSelectionText(
  snapshot: OfficeContentSnapshot,
  selection: OfficeEditSelection,
): string {
  if (selection.kind === "doc_text") {
    return selection.selectedText;
  }
  if (snapshot.kind !== "xlsx" && snapshot.kind !== "csv") {
    return selection.selectedText ?? "";
  }
  const sheet =
    snapshot.sheets.find((s) => s.id === selection.sheetId) ??
    snapshot.sheets[0];
  if (!sheet) return selection.selectedText ?? "";
  try {
    const bounds = parseRangeBounds(selection.range);
    const rows: string[] = [];
    for (let r = bounds.startRow; r <= bounds.endRow; r += 1) {
      const cols: string[] = [];
      for (let c = bounds.startCol; c <= bounds.endCol; c += 1) {
        const ref = formatA1Cell(r, c);
        const cell = sheet.cells[ref];
        if (cell?.formula) {
          cols.push(cell.formula);
        } else if (cell?.value !== null && cell?.value !== undefined) {
          cols.push(String(cell.value));
        } else {
          cols.push("");
        }
      }
      rows.push(cols.join("\t"));
    }
    const extracted = rows.join("\n");
    return extracted.trim() ? extracted : (selection.selectedText ?? "");
  } catch {
    return selection.selectedText ?? "";
  }
}

function escapeHtmlText(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

async function applyTargetedEditToSnapshot(
  snapshot: OfficeContentSnapshot,
  selection: OfficeEditSelection,
  beforeText: string,
  proposedText: string,
): Promise<OfficeContentSnapshot> {
  if (selection.kind === "doc_text" && snapshot.kind === "docx") {
    const currentHtml = snapshot.html || "";
    const escapedBefore = escapeHtmlText(beforeText);
    const escapedAfter = escapeHtmlText(proposedText);
    let nextHtml = currentHtml;
    if (currentHtml.includes(escapedBefore)) {
      nextHtml = currentHtml.replace(escapedBefore, escapedAfter);
    } else if (currentHtml.includes(beforeText)) {
      nextHtml = currentHtml.replace(beforeText, escapedAfter);
    } else {
      nextHtml = `${currentHtml}<p>${escapedAfter}</p>`;
    }
    const safeHtml = sanitizeOfficeHtml(nextHtml);
    const blocks = htmlToDocBlocks(safeHtml);
    const wordCount = blocks
      .map((b) => b.text)
      .join(" ")
      .trim()
      .split(/\s+/)
      .filter(Boolean).length;
    return {
      ...snapshot,
      html: safeHtml,
      blocks,
      wordCount,
    };
  }

  if (
    selection.kind === "sheet_range" &&
    (snapshot.kind === "xlsx" || snapshot.kind === "csv")
  ) {
    const bounds = parseRangeBounds(selection.range);
    const proposedRows = proposedText.split(/\r?\n/);
    const nextSheets = snapshot.sheets.map((sheet) => {
      if (sheet.id !== selection.sheetId) return sheet;
      const nextCells = { ...sheet.cells };
      for (let r = bounds.startRow; r <= bounds.endRow; r += 1) {
        const rowLine = proposedRows[r - bounds.startRow];
        if (rowLine === undefined) continue;
        const rowCols = rowLine.split("\t");
        for (let c = bounds.startCol; c <= bounds.endCol; c += 1) {
          const rawVal = rowCols[c - bounds.startCol];
          if (rawVal === undefined) continue;
          const ref = formatA1Cell(r, c);
          const trimmed = rawVal.trim();
          const prev = nextCells[ref];
          if (!trimmed) {
            delete nextCells[ref];
          } else if (trimmed.startsWith("=")) {
            nextCells[ref] = {
              ...(prev?.format ? { format: prev.format } : {}),
              value: null,
              formula: trimmed,
            };
          } else if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
            nextCells[ref] = {
              ...(prev?.format ? { format: prev.format } : {}),
              value: Number(trimmed),
            };
          } else {
            nextCells[ref] = {
              ...(prev?.format ? { format: prev.format } : {}),
              value: rawVal,
            };
          }
        }
      }
      return { ...sheet, cells: nextCells };
    });
    return await evaluateWorkbookFormulas({
      ...snapshot,
      sheets: nextSheets,
    });
  }

  return snapshot;
}
