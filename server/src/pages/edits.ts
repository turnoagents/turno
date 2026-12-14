/**
 * Live Pages P1 (selection edits with preview before saving) & P2 (draft -> save to project).
 *
 * Pure business logic with zero external runtime imports so it can be unit-tested directly
 * and wired cleanly into `server/src/pages/routes.ts` and `server/src/pages/store.ts`.
 */

import {
  PAGE_EDIT_PROPOSAL_TTL_MS,
  type PageBlock,
  type PageDocument,
  type PageEditAcceptResponse,
  type PageEditProposal,
  type PageEditProposalResponse,
  type PageEditSelection,
  type PageSummary,
} from "@openbot/shared/pages";
import {
  buildTargetedEditPrompt,
  type TargetedEditLocale,
  type TargetedEditRequest,
} from "@openbot/shared/targeted-edit";
import {
  PageNotFoundError,
  PageValidationError,
  PageVersionConflictError,
} from "./errors";

export class PageProposalConflictError extends Error {
  readonly code: string;

  constructor(message: string, code = "proposal_already_open") {
    super(message);
    this.name = "PageProposalConflictError";
    this.code = code;
  }
}

/**
 * Finds a block recursively by ID inside a list of page blocks.
 */
export function findPageBlockById(
  blocks: readonly PageBlock[],
  blockId: string,
): PageBlock | undefined {
  for (const block of blocks) {
    if (block.id === blockId) return block;
    if (block.children?.length) {
      const nested = findPageBlockById(block.children, blockId);
      if (nested) return nested;
    }
  }
  return undefined;
}

/**
 * Replaces a single block by ID while preserving every other block untouched.
 */
export function spliceSinglePageBlock(
  document: PageDocument,
  blockId: string,
  replacement: PageBlock,
): PageDocument {
  if (replacement.id !== blockId) {
    throw new PageValidationError(
      `A edição precisa preservar o ID do bloco "${blockId}".`,
      "block_id_mismatch",
    );
  }
  let replaced = false;
  function walk(blocks: readonly PageBlock[]): PageBlock[] {
    return blocks.map((block) => {
      if (block.id === blockId) {
        replaced = true;
        return replacement;
      }
      if (block.children?.length) {
        return { ...block, children: walk(block.children) };
      }
      return block;
    });
  }
  const nextBlocks = walk(document.blocks);
  if (!replaced) {
    throw new PageValidationError(
      `Bloco "${blockId}" não encontrado na página.`,
      "block_not_found",
    );
  }
  return { ...document, blocks: nextBlocks };
}

/**
 * Validates `selection` against the target block's data (P1):
 * - `selection.rows`: every row index or row id must exist in `block.props.rows`.
 * - `selection.series`: every series key/name must exist in `block.props.series` or `block.props.datasets`.
 * - `selection.start` / `selection.end`: must form a valid non-negative span.
 */
export function validatePageEditSelection(
  block: PageBlock,
  selection?: PageEditSelection,
): void {
  if (!selection) return;

  if (selection.start !== undefined || selection.end !== undefined) {
    if (
      typeof selection.start !== "number" ||
      !Number.isInteger(selection.start) ||
      selection.start < 0 ||
      typeof selection.end !== "number" ||
      !Number.isInteger(selection.end) ||
      selection.end < selection.start
    ) {
      throw new PageValidationError(
        "Intervalo de seleção inválido: informe `start` e `end` inteiros com `end >= start`.",
        "invalid_selection_range",
      );
    }
  }

  if (selection.rows !== undefined) {
    if (!Array.isArray(selection.rows) || selection.rows.length === 0) {
      throw new PageValidationError(
        "Informe ao menos uma linha válida em `selection.rows`.",
        "invalid_selection_rows",
      );
    }
    const rawRows = Array.isArray(block.props.rows) ? block.props.rows : null;
    if (!rawRows || rawRows.length === 0) {
      throw new PageValidationError(
        `O bloco "${block.id}" não possui linhas para selecionar.`,
        "selection_rows_not_found",
      );
    }
    const rowTaskIds = Array.isArray(block.props.rowTaskIds)
      ? (block.props.rowTaskIds as unknown[])
      : null;
    const rowIds = new Set<string>();
    for (let i = 0; i < rawRows.length; i++) {
      const row = rawRows[i];
      if (row && typeof row === "object" && !Array.isArray(row)) {
        const rec = row as Record<string, unknown>;
        if (typeof rec.id === "string") rowIds.add(rec.id);
        if (typeof rec.key === "string") rowIds.add(rec.key);
      }
      const taskId = rowTaskIds?.[i];
      if (typeof taskId === "string") rowIds.add(taskId);
    }
    for (const selected of selection.rows) {
      if (typeof selected === "number") {
        if (
          !Number.isInteger(selected) ||
          selected < 0 ||
          selected >= rawRows.length
        ) {
          throw new PageValidationError(
            `Linha ${selected} não existe no bloco "${block.id}".`,
            "selection_rows_not_found",
          );
        }
      } else if (typeof selected === "string") {
        if (!rowIds.has(selected)) {
          throw new PageValidationError(
            `Linha "${selected}" não existe no bloco "${block.id}".`,
            "selection_rows_not_found",
          );
        }
      } else {
        throw new PageValidationError(
          "Cada item de `selection.rows` deve ser um índice inteiro ou ID de linha.",
          "invalid_selection_rows",
        );
      }
    }
  }

  if (selection.series !== undefined) {
    if (!Array.isArray(selection.series) || selection.series.length === 0) {
      throw new PageValidationError(
        "Informe ao menos uma série válida em `selection.series`.",
        "invalid_selection_series",
      );
    }
    const rawSeries = Array.isArray(block.props.series)
      ? block.props.series
      : Array.isArray(block.props.datasets)
        ? block.props.datasets
        : null;
    if (!rawSeries || rawSeries.length === 0) {
      throw new PageValidationError(
        `O bloco "${block.id}" não possui séries para selecionar.`,
        "selection_series_not_found",
      );
    }
    const knownSeries = new Set<string>();
    for (const item of rawSeries) {
      if (typeof item === "string") {
        knownSeries.add(item);
      } else if (item && typeof item === "object" && !Array.isArray(item)) {
        const rec = item as Record<string, unknown>;
        if (typeof rec.name === "string") knownSeries.add(rec.name);
        if (typeof rec.key === "string") knownSeries.add(rec.key);
        if (typeof rec.id === "string") knownSeries.add(rec.id);
        if (typeof rec.label === "string") knownSeries.add(rec.label);
      }
    }
    for (const seriesName of selection.series) {
      if (typeof seriesName !== "string" || !knownSeries.has(seriesName)) {
        throw new PageValidationError(
          `Série "${String(seriesName)}" não existe no bloco "${block.id}".`,
          "selection_series_not_found",
        );
      }
    }
  }
}

export function buildSelectionEditPrompt(input: {
  pageTitle: string;
  block: PageBlock;
  selection?: PageEditSelection;
  instruction: string;
  locale?: TargetedEditLocale;
}): string {
  const locale = input.locale ?? "pt-BR";
  const serializedBlock = JSON.stringify(input.block, null, 2);
  const request: TargetedEditRequest = {
    target: {
      kind: "page_block",
      id: input.block.id,
      selection: {
        text: input.selection?.text ?? serializedBlock,
        start: input.selection?.start ?? 0,
        end: input.selection?.end ?? serializedBlock.length,
        ...(input.selection?.path ? { path: input.selection.path } : {}),
      },
    },
    instruction: input.instruction,
  };
  const base = buildTargetedEditPrompt(request, {
    locale,
    targetText: serializedBlock,
  });
  const scopeHints: string[] = [];
  if (input.selection?.rows?.length) {
    scopeHints.push(`Linhas selecionadas: ${input.selection.rows.join(", ")}`);
  }
  if (input.selection?.series?.length) {
    scopeHints.push(
      `Séries selecionadas: ${input.selection.series.join(", ")}`,
    );
  }
  const extra =
    scopeHints.length > 0
      ? `\nEscopo da seleção: ${scopeHints.join(" | ")}`
      : "";
  return `${base}${extra}\n\nPágina: ${input.pageTitle}\nID obrigatório do bloco: ${input.block.id}\nResponda APENAS com um objeto JSON válido do bloco atualizado (mesmo id).`;
}

function parseProposedBlock(raw: string): PageBlock {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? (fenced[1]?.trim() ?? "") : trimmed;
  let parsed: unknown;
  try {
    parsed = JSON.parse(candidate);
  } catch {
    throw new PageValidationError(
      "O agente não retornou um bloco JSON válido para a proposta de edição.",
      "invalid_agent_block_json",
    );
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new PageValidationError(
      "A proposta de edição precisa ser um objeto de bloco válido.",
      "invalid_agent_block_json",
    );
  }
  const rec = parsed as Record<string, unknown>;
  if (
    typeof rec.id !== "string" ||
    typeof rec.component !== "string" ||
    !rec.props ||
    typeof rec.props !== "object" ||
    Array.isArray(rec.props)
  ) {
    throw new PageValidationError(
      "O bloco proposto precisa conter `id`, `component` e `props`.",
      "invalid_agent_block_json",
    );
  }
  return parsed as PageBlock;
}

/**
 * Strictly verifies that when `selection.rows` is provided, no row outside
 * the selected indices/IDs was modified, removed, or inserted.
 */
function assertSelectedRowsOnlyModified(
  before: PageBlock,
  after: PageBlock,
  selection?: PageEditSelection,
): void {
  if (!selection?.rows?.length) return;
  const beforeRows = Array.isArray(before.props.rows) ? before.props.rows : [];
  const afterRows = Array.isArray(after.props.rows) ? after.props.rows : null;
  if (!afterRows || afterRows.length !== beforeRows.length) {
    throw new PageValidationError(
      "A edição modificou ou removeu linhas fora da seleção.",
      "unselected_rows_modified",
    );
  }
  const rowTaskIds = Array.isArray(before.props.rowTaskIds)
    ? (before.props.rowTaskIds as unknown[])
    : null;
  const selectedIndices = new Set<number>();
  for (const selected of selection.rows) {
    if (typeof selected === "number") {
      selectedIndices.add(selected);
    } else if (typeof selected === "string") {
      for (let i = 0; i < beforeRows.length; i++) {
        const row = beforeRows[i];
        if (row && typeof row === "object" && !Array.isArray(row)) {
          const rec = row as Record<string, unknown>;
          if (rec.id === selected || rec.key === selected) {
            selectedIndices.add(i);
          }
        }
        if (rowTaskIds?.[i] === selected) {
          selectedIndices.add(i);
        }
      }
    }
  }
  for (let i = 0; i < beforeRows.length; i++) {
    if (selectedIndices.has(i)) continue;
    if (JSON.stringify(beforeRows[i]) !== JSON.stringify(afterRows[i])) {
      throw new PageValidationError(
        "A edição modificou linhas fora da seleção.",
        "unselected_rows_modified",
      );
    }
  }
}

function friendlyBlockLabel(
  block: PageBlock,
  locale: TargetedEditLocale,
): string {
  const title = block.title?.trim();
  if (title) return title;
  const isEn = locale === "en";
  switch (block.component) {
    case "DataTable":
      return isEn ? "the table" : "a tabela";
    case "Chart":
      return isEn ? "the chart" : "o gráfico";
    case "KpiCard":
      return isEn ? "the metric card" : "o indicador";
    case "Text":
      return isEn ? "the text section" : "o texto";
    case "List":
      return isEn ? "the list" : "a lista";
    case "Timeline":
      return isEn ? "the timeline" : "a linha do tempo";
    case "Callout":
      return isEn ? "the callout" : "o destaque";
    default:
      return isEn ? "the section" : "o bloco";
  }
}

function summarizeBlockDiff(
  before: PageBlock,
  after: PageBlock,
  _instruction: string,
  locale: TargetedEditLocale = "pt-BR",
): string {
  const isEn = locale === "en";
  const label = friendlyBlockLabel(after, locale);
  const titleChanged = before.title !== after.title;
  const rowsChanged =
    JSON.stringify(before.props.rows) !== JSON.stringify(after.props.rows);
  const dataChanged =
    JSON.stringify(before.props.data) !== JSON.stringify(after.props.data) ||
    JSON.stringify(before.props.series) !==
      JSON.stringify(after.props.series) ||
    JSON.stringify(before.props.value) !== JSON.stringify(after.props.value);
  const textChanged =
    JSON.stringify(before.props.content) !==
      JSON.stringify(after.props.content) ||
    JSON.stringify(before.props.text) !== JSON.stringify(after.props.text) ||
    JSON.stringify(before.props.body) !== JSON.stringify(after.props.body) ||
    JSON.stringify(before.props.items) !== JSON.stringify(after.props.items);

  if (rowsChanged) {
    return isEn
      ? `Updates selected entries in ${label}.`
      : `Atualiza itens selecionados em ${label}.`;
  }
  if (dataChanged) {
    return isEn
      ? `Updates figures in ${label}.`
      : `Atualiza os números em ${label}.`;
  }
  if (textChanged) {
    return isEn
      ? `Updates wording in ${label}.`
      : `Atualiza o texto em ${label}.`;
  }
  if (titleChanged && after.title?.trim()) {
    return isEn
      ? `Renames section to "${after.title.trim()}".`
      : `Renomeia a seção para "${after.title.trim()}".`;
  }
  return isEn
    ? `Updates ${label} as requested.`
    : `Atualiza ${label} conforme solicitado.`;
}

export type PageEditProposalStore = ReturnType<
  typeof createPageEditProposalStore
>;

/**
 * Manages P1 preview-before-save proposals:
 * - 30-minute TTL (`PAGE_EDIT_PROPOSAL_TTL_MS`).
 * - At most 1 open proposal per `(pageId, blockId, actorId)`.
 * - Does NOT create a page version until `accept()` is called.
 * - `accept()` checks `expectedVersion` and fails with `PageVersionConflictError` (409) on drift.
 */
export function createPageEditProposalStore(
  options: {
    ttlMs?: number;
    now?: () => number;
    sanitizeBlock?: (
      document: PageDocument,
      blockId: string,
      candidate: PageBlock,
    ) => PageDocument;
  } = {},
) {
  const ttlMs = options.ttlMs ?? PAGE_EDIT_PROPOSAL_TTL_MS;
  const now = options.now ?? (() => Date.now());
  const sanitizeBlock = options.sanitizeBlock ?? spliceSinglePageBlock;
  const proposals = new Map<string, PageEditProposal>();

  function sweepExpired(ts: number): void {
    for (const proposal of proposals.values()) {
      if (proposal.status === "open" && Date.parse(proposal.expiresAt) <= ts) {
        proposal.status = "expired";
      }
    }
  }

  function findOpenFor(
    pageId: string,
    blockId: string,
    actorId: string,
    ts: number,
  ): PageEditProposal | undefined {
    sweepExpired(ts);
    for (const proposal of proposals.values()) {
      if (
        proposal.status === "open" &&
        proposal.pageId === pageId &&
        proposal.blockId === blockId &&
        proposal.actorId === actorId
      ) {
        return proposal;
      }
    }
    return undefined;
  }

  return {
    async propose(input: {
      pageId: string;
      pageTitle: string;
      currentVersion: number;
      document: PageDocument;
      blockId: string;
      actorId: string;
      agentId?: string | null;
      selection?: PageEditSelection;
      instruction: string;
      complete: (
        prompt: string,
      ) => Promise<string | { text: string; tokensUsed?: number }>;
      locale?: TargetedEditLocale;
    }): Promise<PageEditProposalResponse> {
      const instruction = input.instruction.trim();
      if (!instruction) {
        throw new PageValidationError(
          "Informe a instrução de edição em `instruction`.",
          "empty_instruction",
        );
      }

      const ts = now();
      const existingOpen = findOpenFor(
        input.pageId,
        input.blockId,
        input.actorId,
        ts,
      );
      if (existingOpen) {
        throw new PageProposalConflictError(
          "Já existe uma proposta aberta para este bloco. Aceite ou descarte antes de pedir outra.",
          "proposal_already_open",
        );
      }

      const before = findPageBlockById(input.document.blocks, input.blockId);
      if (!before) {
        throw new PageValidationError(
          `Bloco "${input.blockId}" não encontrado na página.`,
          "block_not_found",
        );
      }

      validatePageEditSelection(before, input.selection);

      const prompt = buildSelectionEditPrompt({
        pageTitle: input.pageTitle,
        block: before,
        selection: input.selection,
        instruction,
        locale: input.locale,
      });

      const completion = await input.complete(prompt);
      const rawReply =
        typeof completion === "string" ? completion : completion.text;
      const tokensUsed =
        typeof completion === "object" &&
        typeof completion.tokensUsed === "number" &&
        completion.tokensUsed >= 0
          ? Math.round(completion.tokensUsed)
          : Math.max(1, Math.ceil((prompt.length + rawReply.length) / 4));
      const parsedAfter = parseProposedBlock(rawReply);

      // Validate that splicing the proposed block produces a valid document without saving yet.
      const previewDoc = sanitizeBlock(
        input.document,
        input.blockId,
        parsedAfter,
      );
      const sanitizedAfter = findPageBlockById(
        previewDoc.blocks,
        input.blockId,
      );
      if (!sanitizedAfter) {
        throw new PageValidationError(
          `Bloco "${input.blockId}" ausente após sanitização.`,
          "block_not_found",
        );
      }

      assertSelectedRowsOnlyModified(before, sanitizedAfter, input.selection);

      const editId = `edit_${crypto.randomUUID()}`;
      const createdAt = new Date(ts).toISOString();
      const expiresAt = new Date(ts + ttlMs).toISOString();
      const summary = summarizeBlockDiff(
        before,
        sanitizedAfter,
        instruction,
        input.locale ?? "pt-BR",
      );

      const proposal: PageEditProposal = {
        editId,
        pageId: input.pageId,
        blockId: input.blockId,
        actorId: input.actorId,
        ...(input.agentId !== undefined ? { agentId: input.agentId } : {}),
        tokensUsed,
        baseVersion: input.currentVersion,
        ...(input.selection ? { selection: input.selection } : {}),
        instruction,
        before: structuredClone(before),
        after: structuredClone(sanitizedAfter),
        summary,
        status: "open",
        createdAt,
        expiresAt,
      };
      proposals.set(editId, proposal);

      return {
        editId,
        blockId: proposal.blockId,
        baseVersion: proposal.baseVersion,
        before: proposal.before,
        after: proposal.after,
        summary: proposal.summary,
        ...(proposal.agentId !== undefined
          ? { agentId: proposal.agentId }
          : {}),
        expiresAt: proposal.expiresAt,
      };
    },

    get(editId: string): PageEditProposal | undefined {
      sweepExpired(now());
      return proposals.get(editId);
    },

    async accept(input: {
      pageId: string;
      editId: string;
      actorId: string;
      expectedVersion?: number;
      currentDocument: PageDocument;
      currentVersion: number;
      saveVersion: (args: {
        expectedVersion: number;
        document: PageDocument;
        reason: string;
        tokensUsed: number;
        agentId?: string | null;
      }) => Promise<{
        page: PageSummary;
        version: number;
        document: PageDocument;
      }>;
    }): Promise<PageEditAcceptResponse> {
      const ts = now();
      sweepExpired(ts);
      const proposal = proposals.get(input.editId);
      if (
        !proposal ||
        proposal.pageId !== input.pageId ||
        proposal.actorId !== input.actorId
      ) {
        throw new PageNotFoundError("Proposta de edição não encontrada.");
      }
      if (proposal.status === "expired") {
        throw new PageValidationError(
          "Esta proposta expirou (limite de 30 minutos). Peça uma nova edição.",
          "proposal_expired",
        );
      }
      if (proposal.status !== "open") {
        throw new PageValidationError(
          "Esta proposta já foi encerrada e não pode ser aceita.",
          "proposal_closed",
        );
      }

      const expected = input.expectedVersion ?? proposal.baseVersion;
      if (expected !== input.currentVersion) {
        throw new PageVersionConflictError(expected, input.currentVersion);
      }

      const currentBefore = findPageBlockById(
        input.currentDocument.blocks,
        proposal.blockId,
      );
      if (currentBefore) {
        assertSelectedRowsOnlyModified(
          currentBefore,
          proposal.after,
          proposal.selection,
        );
      }

      const nextDoc = sanitizeBlock(
        input.currentDocument,
        proposal.blockId,
        proposal.after,
      );
      const saved = await input.saveVersion({
        expectedVersion: expected,
        document: nextDoc,
        reason: `Edição aceita: ${proposal.summary}`,
        tokensUsed: proposal.tokensUsed ?? 0,
        ...(proposal.agentId !== undefined
          ? { agentId: proposal.agentId }
          : {}),
      });
      proposal.status = "accepted";

      return {
        editId: proposal.editId,
        version: saved.version,
        page: saved.page,
        document: saved.document,
      };
    },

    discard(input: { pageId: string; editId: string; actorId: string }): {
      editId: string;
      discarded: true;
    } {
      const ts = now();
      sweepExpired(ts);
      const proposal = proposals.get(input.editId);
      if (
        !proposal ||
        proposal.pageId !== input.pageId ||
        proposal.actorId !== input.actorId
      ) {
        throw new PageNotFoundError("Proposta de edição não encontrada.");
      }
      if (proposal.status === "open") {
        proposal.status = "discarded";
      }
      return { editId: proposal.editId, discarded: true };
    },
  };
}

/**
 * Saves a draft page into a project (P2).
 * - Verifies caller is a member of `projectId` (404 if not).
 * - When `trackTasks === true`, wires a deterministic Task 49 event automation
 *   (`task.status_changed` -> `refresh_page_blocks`) with 0 schedules and 0 LLM calls.
 */
export async function saveDraftPageToProject(input: {
  pageId: string;
  actorId: string;
  title: string;
  projectId: string;
  trackTasks: boolean;
  hasDataSource?: boolean;
  existingAutomationId?: string | null;
  canAccessProject: (projectId: string) => Promise<boolean>;
  movePageToProject: (args: {
    pageId: string;
    title: string;
    projectId: string;
    automationId: string | null;
  }) => Promise<PageSummary>;
  createTaskRefreshAutomation?: (args: {
    pageId: string;
    projectId: string;
    title: string;
    actorId: string;
    existingAutomationId?: string | null;
  }) => Promise<{ id: string }>;
}): Promise<{ page: PageSummary; automationId: string | null }> {
  const title = input.title.trim();
  if (!title) {
    throw new PageValidationError(
      "Informe o título da página.",
      "missing_title",
    );
  }
  const projectId = input.projectId.trim();
  if (!projectId) {
    throw new PageValidationError(
      "Informe o projeto de destino em `projectId`.",
      "missing_project_id",
    );
  }
  const allowed = await input.canAccessProject(projectId);
  if (!allowed) {
    throw new PageNotFoundError("Projeto não encontrado.");
  }

  if (input.trackTasks && input.hasDataSource === false) {
    throw new PageValidationError(
      "Esta página não possui blocos conectados a dados de tarefas para acompanhar automaticamente.",
      "no_data_source_blocks",
    );
  }

  let automationId: string | null = null;
  if (input.trackTasks && input.createTaskRefreshAutomation) {
    const automation = await input.createTaskRefreshAutomation({
      pageId: input.pageId,
      projectId,
      title,
      actorId: input.actorId,
      existingAutomationId: input.existingAutomationId ?? null,
    });
    automationId = automation.id;
  }

  const page = await input.movePageToProject({
    pageId: input.pageId,
    title,
    projectId,
    automationId,
  });

  return { page, automationId };
}
