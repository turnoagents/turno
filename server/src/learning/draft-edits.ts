import { previewSkillPrivacy } from "./privacy";

export type DraftType = "email" | "message" | "document" | "page";

export type DraftEditInput = {
  ownerUserId: string;
  agentId?: string | null;
  draftType: DraftType;
  agentDraft: string;
  humanFinal: string;
};

export type DraftEditLearnResult = {
  learned: number;
  notes: string[];
  skippedReason?:
    | "not_meaningful"
    | "rate_limited"
    | "model_unavailable"
    | "no_preferences";
};

export type DraftEditMemoryRecord = {
  id: string;
  content: string;
  provenance: string;
  enabled: boolean;
};

export type DraftEditMemoryStore = {
  list: (ownerUserId: string) => Promise<readonly DraftEditMemoryRecord[]>;
  create: (
    ownerUserId: string,
    input: {
      content: string;
      provenance: string;
      enabled?: boolean;
      essential?: boolean;
    },
  ) => Promise<unknown>;
};

export type DraftEditLearner = ReturnType<typeof createDraftEditLearner>;

const DRAFT_TYPES: readonly DraftType[] = [
  "email",
  "message",
  "document",
  "page",
];
const WRITING_PREFERENCE_PREFIX = "writing_preference:";
const MAX_DRAFT_CHARS = 4_000;
const MAX_NOTE_CHARS = 180;
const MAX_NOTES_PER_EDIT = 3;
const MAX_WRITING_PREFERENCES_CHARS = 1_200;
const MAX_DRAFT_EDIT_CALLS_PER_HOUR = 30;
const ONE_HOUR_MS = 60 * 60 * 1000;

const EMAIL_PATTERN = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const CPF_PATTERN = /\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g;
const CNPJ_PATTERN = /\b\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}\b/g;
const PHONE_PATTERN =
  /(?:\+?\d{1,3}[\s.-]?)?(?:\(?\d{2,3}\)?[\s.-]?)\d{4,5}[\s.-]?\d{4}\b/g;

export function isDraftType(value: unknown): value is DraftType {
  return typeof value === "string" && DRAFT_TYPES.includes(value as DraftType);
}

export function writingPreferenceProvenance(draftType: DraftType): string {
  return `${WRITING_PREFERENCE_PREFIX}${draftType}`;
}

export function isWritingPreferenceProvenance(provenance: string): boolean {
  return provenance.startsWith(WRITING_PREFERENCE_PREFIX);
}

function normalizeWhitespace(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function normalizeForDedupe(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function isMeaningfulDraftEdit(
  agentDraft: string,
  humanFinal: string,
): boolean {
  const before = normalizeWhitespace(agentDraft);
  const after = normalizeWhitespace(humanFinal);
  if (!before || !after) return false;
  return before !== after;
}

function scrubDraftText(text: string): string {
  const fromPrivacy = previewSkillPrivacy(text).textoLimpo;
  return fromPrivacy
    .replace(EMAIL_PATTERN, "[EMAIL]")
    .replace(CNPJ_PATTERN, "[CNPJ]")
    .replace(CPF_PATTERN, "[CPF]")
    .replace(PHONE_PATTERN, "[TELEFONE]");
}

function isDuplicateNote(
  candidate: string,
  existing: readonly string[],
): boolean {
  const normalizedCandidate = normalizeForDedupe(candidate);
  if (!normalizedCandidate) return true;
  for (const current of existing) {
    const normalizedCurrent = normalizeForDedupe(current);
    if (!normalizedCurrent) continue;
    if (
      normalizedCurrent === normalizedCandidate ||
      normalizedCurrent.includes(normalizedCandidate) ||
      normalizedCandidate.includes(normalizedCurrent)
    ) {
      return true;
    }
  }
  return false;
}

function parseModelNotes(raw: string): string[] {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced?.[1]?.trim() ?? trimmed;
  let parsed: unknown;
  try {
    parsed = JSON.parse(candidate);
  } catch {
    const start = candidate.indexOf("{");
    const end = candidate.lastIndexOf("}");
    if (start < 0 || end <= start) return [];
    try {
      parsed = JSON.parse(candidate.slice(start, end + 1));
    } catch {
      return [];
    }
  }
  if (!parsed || typeof parsed !== "object") return [];
  const rawNotes = (parsed as { notes?: unknown }).notes;
  if (!Array.isArray(rawNotes)) return [];
  const notes: string[] = [];
  for (const entry of rawNotes) {
    if (typeof entry !== "string") continue;
    const cleaned = normalizeWhitespace(scrubDraftText(entry)).slice(
      0,
      MAX_NOTE_CHARS,
    );
    if (cleaned.length < 8) continue;
    if (!isDuplicateNote(cleaned, notes)) {
      notes.push(cleaned);
    }
    if (notes.length >= MAX_NOTES_PER_EDIT) break;
  }
  return notes;
}

function buildComparisonPrompt(input: {
  draftType: DraftType;
  agentDraft: string;
  humanFinal: string;
}): string {
  const before = input.agentDraft.slice(0, MAX_DRAFT_CHARS);
  const after = input.humanFinal.slice(0, MAX_DRAFT_CHARS);
  return [
    "Compare the assistant's draft with the human's edited version and extract durable writing or formatting preferences.",
    `Draft type: ${input.draftType}.`,
    'Return JSON only: {"notes": ["..."]}.',
    "Rules:",
    "- Return 0 to 3 short, reusable preference notes (max 160 chars each) describing tone, structure, length, greeting/sign-off, or formatting style.",
    "- Never include personal data (names, emails, phone numbers, CPF/CNPJ, addresses, secrets) or one-off factual edits.",
    '- If the edit only changes facts or minor typos with no reusable style preference, return {"notes": []}.',
    "",
    "<agent_draft>",
    before,
    "</agent_draft>",
    "",
    "<human_final>",
    after,
    "</human_final>",
  ].join("\n");
}

export function detectDraftTypeFromText(
  query: string | undefined,
): DraftType | null {
  if (!query || !query.trim()) return null;
  const text = query
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
  if (/\b(e-?mail|gmail|assunto|subject|destinatario|remetente)\b/.test(text)) {
    return "email";
  }
  if (
    /\b(mensagem|whatsapp|telegram|slack|dm|recado|responder no chat|message)\b/.test(
      text,
    )
  ) {
    return "message";
  }
  if (/\b(pagina|live page|painel|page)\b/.test(text)) {
    return "page";
  }
  if (
    /\b(documento|docx|word|planilha|xlsx|relatorio|proposta|contrato|document|report)\b/.test(
      text,
    )
  ) {
    return "document";
  }
  return null;
}

export function formatWritingPreferencesContext(
  draftType: DraftType,
  notes: readonly string[],
  maxChars: number = MAX_WRITING_PREFERENCES_CHARS,
): string {
  if (notes.length === 0) return "";
  const header = `Writing preferences learned from past ${draftType} edits (apply when drafting ${draftType}s):`;
  const lines: string[] = [header];
  let total = header.length;
  for (const raw of notes) {
    const clean = normalizeWhitespace(raw);
    if (!clean) continue;
    const line = `- ${clean}`;
    if (total + 1 + line.length > maxChars) break;
    lines.push(line);
    total += 1 + line.length;
  }
  return lines.length > 1 ? lines.join("\n") : "";
}

export function serializePageDocumentText(document: unknown): string {
  if (!document || typeof document !== "object") return "";
  const parts: string[] = [];
  const visit = (node: unknown) => {
    if (!node) return;
    if (typeof node === "string") {
      const trimmed = node.trim();
      if (trimmed) parts.push(trimmed);
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    if (typeof node === "object") {
      const record = node as Record<string, unknown>;
      for (const key of [
        "title",
        "subtitle",
        "text",
        "markdown",
        "label",
        "caption",
        "summary",
        "body",
        "value",
      ]) {
        if (typeof record[key] === "string") visit(record[key]);
      }
      for (const key of ["blocks", "children", "items", "rows", "columns"]) {
        if (Array.isArray(record[key])) visit(record[key]);
      }
    }
  };
  visit(document);
  return parts.join("\n").slice(0, MAX_DRAFT_CHARS);
}

export function serializeOfficeSnapshotText(snapshot: unknown): string {
  if (!snapshot || typeof snapshot !== "object") return "";
  const record = snapshot as Record<string, unknown>;
  const parts: string[] = [];
  if (typeof record.html === "string") {
    parts.push(
      record.html
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim(),
    );
  }
  if (Array.isArray(record.blocks)) {
    for (const block of record.blocks) {
      if (
        block &&
        typeof block === "object" &&
        typeof (block as { text?: unknown }).text === "string"
      ) {
        parts.push((block as { text: string }).text);
      }
    }
  }
  if (Array.isArray(record.sheets)) {
    for (const sheet of record.sheets) {
      if (!sheet || typeof sheet !== "object") continue;
      const sheetObj = sheet as {
        name?: unknown;
        cells?: Record<string, { value?: unknown }>;
      };
      if (typeof sheetObj.name === "string") parts.push(sheetObj.name);
      if (sheetObj.cells && typeof sheetObj.cells === "object") {
        for (const cell of Object.values(sheetObj.cells).slice(0, 200)) {
          if (cell && cell.value !== undefined && cell.value !== null) {
            parts.push(String(cell.value));
          }
        }
      }
    }
  }
  return parts.filter(Boolean).join("\n").slice(0, MAX_DRAFT_CHARS);
}

export function createDraftEditLearner(deps: {
  store: DraftEditMemoryStore | (() => DraftEditMemoryStore);
  complete: (prompt: string) => Promise<string>;
  redactText?: (input: {
    ownerUserId: string;
    agentId?: string | null;
    text: string;
  }) => Promise<string>;
  maxCallsPerHour?: number;
  now?: () => number;
}) {
  const maxCallsPerHour = deps.maxCallsPerHour ?? MAX_DRAFT_EDIT_CALLS_PER_HOUR;
  const now = deps.now ?? (() => Date.now());
  const callsByOwner = new Map<string, number[]>();

  const resolveStore = () =>
    typeof deps.store === "function" ? deps.store() : deps.store;

  const consumeRateSlot = (ownerUserId: string): boolean => {
    const current = now();
    const cutoff = current - ONE_HOUR_MS;
    const recent = (callsByOwner.get(ownerUserId) ?? []).filter(
      (ts) => ts > cutoff,
    );
    if (recent.length >= maxCallsPerHour) {
      callsByOwner.set(ownerUserId, recent);
      return false;
    }
    recent.push(current);
    callsByOwner.set(ownerUserId, recent);
    return true;
  };

  const cleanText = async (
    ownerUserId: string,
    agentId: string | null | undefined,
    text: string,
  ): Promise<string> => {
    const base = deps.redactText
      ? await deps.redactText({ ownerUserId, agentId, text })
      : text;
    return scrubDraftText(base);
  };

  return {
    async learnFromEdit(input: DraftEditInput): Promise<DraftEditLearnResult> {
      if (!isMeaningfulDraftEdit(input.agentDraft, input.humanFinal)) {
        return { learned: 0, notes: [], skippedReason: "not_meaningful" };
      }

      const [scrubbedDraft, scrubbedFinal] = await Promise.all([
        cleanText(input.ownerUserId, input.agentId, input.agentDraft),
        cleanText(input.ownerUserId, input.agentId, input.humanFinal),
      ]);

      if (!isMeaningfulDraftEdit(scrubbedDraft, scrubbedFinal)) {
        return { learned: 0, notes: [], skippedReason: "not_meaningful" };
      }

      if (!consumeRateSlot(input.ownerUserId)) {
        return { learned: 0, notes: [], skippedReason: "rate_limited" };
      }

      let rawAnswer: string;
      try {
        rawAnswer = await deps.complete(
          buildComparisonPrompt({
            draftType: input.draftType,
            agentDraft: scrubbedDraft,
            humanFinal: scrubbedFinal,
          }),
        );
      } catch {
        return { learned: 0, notes: [], skippedReason: "model_unavailable" };
      }

      const extracted = parseModelNotes(rawAnswer);
      if (extracted.length === 0) {
        return { learned: 0, notes: [], skippedReason: "no_preferences" };
      }

      const provenance = writingPreferenceProvenance(input.draftType);
      const store = resolveStore();
      const existing = await store.list(input.ownerUserId);
      const existingSameType = existing
        .filter((item) => item.enabled && item.provenance === provenance)
        .map((item) => item.content);

      const savedNotes: string[] = [];
      for (const note of extracted) {
        const finalNote = normalizeWhitespace(
          await cleanText(input.ownerUserId, input.agentId, note),
        ).slice(0, MAX_NOTE_CHARS);
        if (finalNote.length < 8) continue;
        if (isDuplicateNote(finalNote, [...existingSameType, ...savedNotes])) {
          continue;
        }
        await store.create(input.ownerUserId, {
          content: finalNote,
          provenance,
          enabled: true,
          essential: false,
        });
        savedNotes.push(finalNote);
      }

      return {
        learned: savedNotes.length,
        notes: savedNotes,
        ...(savedNotes.length === 0 ? { skippedReason: "no_preferences" } : {}),
      };
    },
  };
}

export {
  DRAFT_TYPES,
  isMeaningfulDraftEdit,
  MAX_DRAFT_EDIT_CALLS_PER_HOUR,
  MAX_WRITING_PREFERENCES_CHARS,
  scrubDraftText,
};
