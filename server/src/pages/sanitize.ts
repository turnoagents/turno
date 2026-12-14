/**
 * Server-side sanitizer and validator for Live Page documents (#774).
 *
 * Enforces:
 * - Declarative A2UI 1.0 catalog components only (plus reserved read-only `ApprovalsBlock`).
 * - Zero HTML, `<script>`, `<iframe>`, event-handler props, or `javascript:` / `data:text/html` URLs.
 * - Stable, unique block IDs across the whole document.
 * - Hard caps: <= 256 KB UTF-8 serialized JSON, <= 200 blocks.
 */

import { A2UI_CATALOG } from "@openbot/shared/a2ui-catalog";
import { validateExpandedBlockProps } from "@openbot/shared/page-blocks";
import {
  MAX_PAGE_BLOCKS,
  MAX_PAGE_DOCUMENT_BYTES,
  PAGE_BLOCK_SOURCE_KINDS,
  type PageBlock,
  type PageBlockSource,
  type PageBlockSourceKind,
  type PageDocument,
} from "@openbot/shared/pages";
import { PageValidationError } from "./errors";

/**
 * Reserved read-only block that renders the person's own pending approvals ("Precisa do seu OK").
 * The server populates its items from `approval_requests` filtered by the requesting actor.
 */
export const APPROVALS_BLOCK_COMPONENT = "ApprovalsBlock";

export const ALLOWED_PAGE_COMPONENTS: ReadonlySet<string> = new Set([
  ...Object.keys(A2UI_CATALOG.components),
  APPROVALS_BLOCK_COMPONENT,
]);

const FORBIDDEN_PROP_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "dangerouslySetInnerHTML",
  "innerHTML",
  "outerHTML",
  "srcdoc",
  "html",
  "rawHtml",
]);

const EVENT_HANDLER_KEY = /^on[a-z]/i;

/**
 * Detects raw HTML tags (`<script>`, `<iframe>`, `<div>`, `<img ...>`, `</...>`, `<!--`) and
 * dangerous URI schemes (`javascript:`, `vbscript:`, `data:text/html`), including schemes split
 * by ASCII control characters or whitespace (e.g., `java\nscript:`, `java\tscript:`).
 */
const RAW_HTML_TAG = /<\/?[a-z][a-z0-9-]*(\s[^>]*)?>|<!--|<!doctype/i;
const DANGEROUS_PROTOCOL_COMPACT =
  /^(javascript|vbscript|data:text\/html)[:;,]/i;
const DANGEROUS_INLINE_SCRIPT =
  /\b(javascript:|vbscript:|<script\b|<iframe\b|onerror\s*=|onload\s*=|onclick\s*=)/i;

const SAFE_BLOCK_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;
const ALLOWED_SOURCE_KINDS = new Set<string>(PAGE_BLOCK_SOURCE_KINDS);
const ALLOWED_DATA_SOURCE_KINDS = new Set<string>([
  "project_tasks_by_status",
  "project_tasks_table",
]);

/**
 * Neutralizes HTML tags, script blocks, inline handlers, and dangerous URI schemes from untrusted
 * dynamic text (such as task titles or assignee names) before inserting it into a PageDocument.
 */
export function sanitizePlainText(value: string): string {
  const cleaned = value
    .replace(/<script\b[\s\S]*?<\/script>/gi, "")
    .replace(/<style\b[\s\S]*?<\/style>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<!doctype[^>]*>/gi, "")
    .replace(/<\/?[a-z][a-z0-9-]*(?:\s[^>]*)?>/gi, "")
    .replace(/\b(?:javascript|vbscript)\s*:/gi, "")
    .replace(/data\s*:\s*text\/html\s*[;,]/gi, "")
    .replace(/\bon[a-z]+\s*=/gi, "")
    .replace(/[<>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function assertSafeString(value: string, path: string): string {
  const compact = value.replace(/[\p{Cc}\s]+/gu, "");
  if (
    RAW_HTML_TAG.test(value) ||
    DANGEROUS_PROTOCOL_COMPACT.test(compact) ||
    DANGEROUS_INLINE_SCRIPT.test(value)
  ) {
    throw new PageValidationError(
      `Conteúdo HTML ou script não é permitido em páginas vivas (${path}).`,
      "unsafe_html_content",
    );
  }
  return value;
}

function sanitizeValue(value: unknown, path: string, depth: number): unknown {
  if (depth > 12) {
    throw new PageValidationError(
      `Estrutura de propriedades profunda demais (${path}).`,
      "props_too_deep",
    );
  }
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new PageValidationError(
        `Número inválido em ${path}.`,
        "invalid_number",
      );
    }
    return value;
  }
  if (typeof value === "string") {
    return assertSafeString(value, path);
  }
  if (Array.isArray(value)) {
    return value.map((item, idx) =>
      sanitizeValue(item, `${path}[${idx}]`, depth + 1),
    );
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      if (FORBIDDEN_PROP_KEYS.has(key) || EVENT_HANDLER_KEY.test(key)) {
        throw new PageValidationError(
          `Propriedade proibida "${key}" em ${path}.`,
          "forbidden_prop",
        );
      }
      if (entry !== undefined) {
        out[key] = sanitizeValue(entry, `${path}.${key}`, depth + 1);
      }
    }
    return out;
  }
  throw new PageValidationError(
    `Valor não serializável em ${path}.`,
    "invalid_prop_value",
  );
}

function sanitizeSource(raw: unknown, path: string): PageBlockSource {
  if (!isPlainObject(raw)) {
    throw new PageValidationError(
      `Fonte inválida em ${path}.`,
      "invalid_source",
    );
  }
  const kind = raw.kind;
  if (typeof kind !== "string" || !ALLOWED_SOURCE_KINDS.has(kind)) {
    throw new PageValidationError(
      `Tipo de fonte inválido em ${path}.`,
      "invalid_source_kind",
    );
  }
  const label = typeof raw.label === "string" ? raw.label.trim() : "";
  const ref = typeof raw.ref === "string" ? raw.ref.trim() : "";
  const fetchedAt =
    typeof raw.fetchedAt === "string" ? raw.fetchedAt.trim() : "";
  if (!label || !ref || !fetchedAt) {
    throw new PageValidationError(
      `Fonte incompleta em ${path}: label, ref e fetchedAt são obrigatórios.`,
      "incomplete_source",
    );
  }
  assertSafeString(label, `${path}.label`);
  assertSafeString(ref, `${path}.ref`);
  assertSafeString(fetchedAt, `${path}.fetchedAt`);
  return {
    kind: kind as PageBlockSourceKind,
    label,
    ref,
    fetchedAt,
  };
}

type PageBlockDataSource = NonNullable<PageBlock["dataSource"]>;

function sanitizeDataSource(raw: unknown, path: string): PageBlockDataSource {
  if (!isPlainObject(raw)) {
    throw new PageValidationError(
      `Fonte de dados inválida em ${path}.`,
      "invalid_data_source",
    );
  }
  const kind = raw.kind;
  if (typeof kind !== "string" || !ALLOWED_DATA_SOURCE_KINDS.has(kind)) {
    throw new PageValidationError(
      `Tipo de fonte de dados inválido em ${path}.`,
      "invalid_data_source_kind",
    );
  }
  const projectId =
    typeof raw.projectId === "string" ? raw.projectId.trim() : "";
  if (!projectId) {
    throw new PageValidationError(
      `Fonte de dados incompleta em ${path}: projectId é obrigatório.`,
      "incomplete_data_source",
    );
  }
  assertSafeString(projectId, `${path}.projectId`);
  let status: string | undefined;
  if (raw.status !== undefined && raw.status !== null && raw.status !== "") {
    if (typeof raw.status !== "string") {
      throw new PageValidationError(
        `Status inválido na fonte de dados em ${path}.`,
        "invalid_data_source_status",
      );
    }
    status = assertSafeString(raw.status.trim(), `${path}.status`);
  }
  return {
    kind: kind as PageBlockDataSource["kind"],
    projectId,
    ...(status ? { status } : {}),
  };
}

export function sanitizePageBlock(
  raw: unknown,
  state: { seenIds: Set<string>; count: number },
  path = "block",
): PageBlock {
  if (!isPlainObject(raw)) {
    throw new PageValidationError(
      `Bloco inválido em ${path}.`,
      "invalid_block",
    );
  }

  state.count += 1;
  if (state.count > MAX_PAGE_BLOCKS) {
    throw new PageValidationError(
      `A página excede o limite de ${MAX_PAGE_BLOCKS} blocos.`,
      "too_many_blocks",
    );
  }

  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  if (!id || !SAFE_BLOCK_ID.test(id)) {
    throw new PageValidationError(
      `ID de bloco inválido em ${path}: use um identificador estável.`,
      "invalid_block_id",
    );
  }
  if (state.seenIds.has(id)) {
    throw new PageValidationError(
      `ID de bloco duplicado: "${id}".`,
      "duplicate_block_id",
    );
  }
  state.seenIds.add(id);

  const component =
    typeof raw.component === "string" ? raw.component.trim() : "";
  if (!component || !ALLOWED_PAGE_COMPONENTS.has(component)) {
    throw new PageValidationError(
      `Componente fora do catálogo A2UI: "${component || "(vazio)"}".`,
      "unknown_component",
    );
  }

  const rawProps = raw.props ?? {};
  if (!isPlainObject(rawProps)) {
    throw new PageValidationError(
      `Propriedades inválidas no bloco "${id}".`,
      "invalid_props",
    );
  }
  const props = sanitizeValue(rawProps, `${path}.props`, 0) as Record<
    string,
    unknown
  >;

  const expandedError = validateExpandedBlockProps(
    component,
    props,
    `${path}.props`,
  );
  if (expandedError) {
    throw new PageValidationError(expandedError, "invalid_block_props");
  }

  let title: string | undefined;
  if (raw.title !== undefined) {
    if (typeof raw.title !== "string") {
      throw new PageValidationError(
        `Título inválido no bloco "${id}".`,
        "invalid_block_title",
      );
    }
    title = assertSafeString(raw.title.trim(), `${path}.title`);
  }

  let sources: PageBlockSource[] | undefined;
  if (raw.sources !== undefined) {
    if (!Array.isArray(raw.sources)) {
      throw new PageValidationError(
        `Lista de fontes inválida no bloco "${id}".`,
        "invalid_sources",
      );
    }
    sources = raw.sources.map((src, idx) =>
      sanitizeSource(src, `${path}.sources[${idx}]`),
    );
  }

  let dataSource: PageBlockDataSource | undefined;
  if (raw.dataSource !== undefined && raw.dataSource !== null) {
    dataSource = sanitizeDataSource(raw.dataSource, `${path}.dataSource`);
  }

  let children: PageBlock[] | undefined;
  if (raw.children !== undefined) {
    if (!Array.isArray(raw.children)) {
      throw new PageValidationError(
        `Filhos inválidos no bloco "${id}".`,
        "invalid_children",
      );
    }
    children = raw.children.map((child, idx) =>
      sanitizePageBlock(child, state, `${path}.children[${idx}]`),
    );
  }

  return {
    id,
    component,
    props,
    ...(title !== undefined && title !== "" ? { title } : {}),
    ...(sources && sources.length > 0 ? { sources } : {}),
    ...(dataSource ? { dataSource } : {}),
    ...(children && children.length > 0 ? { children } : {}),
  };
}

export function sanitizePageDocument(raw: unknown): PageDocument {
  if (!isPlainObject(raw)) {
    throw new PageValidationError(
      "Documento da página deve ser um objeto JSON.",
      "invalid_document",
    );
  }
  if (raw.schemaVersion !== undefined && raw.schemaVersion !== 1) {
    throw new PageValidationError(
      "Versão de schema não suportada; esperado schemaVersion: 1.",
      "unsupported_schema_version",
    );
  }
  if (
    raw.layout !== undefined &&
    raw.layout !== "stack" &&
    raw.layout !== "grid"
  ) {
    throw new PageValidationError(
      'Layout inválido; use "stack" ou "grid".',
      "invalid_layout",
    );
  }
  if (!Array.isArray(raw.blocks)) {
    throw new PageValidationError(
      "Documento da página deve conter um array de blocks.",
      "missing_blocks",
    );
  }

  const state = { seenIds: new Set<string>(), count: 0 };
  const blocks = raw.blocks.map((block, idx) =>
    sanitizePageBlock(block, state, `blocks[${idx}]`),
  );

  const sanitized: PageDocument = {
    schemaVersion: 1,
    ...(raw.layout ? { layout: raw.layout } : {}),
    blocks,
  };

  const bytes = Buffer.byteLength(JSON.stringify(sanitized), "utf8");
  if (bytes > MAX_PAGE_DOCUMENT_BYTES) {
    throw new PageValidationError(
      `Documento excede o limite de ${MAX_PAGE_DOCUMENT_BYTES / 1024} KB (${bytes} bytes).`,
      "document_too_large",
    );
  }

  return sanitized;
}

export function findBlockById(
  blocks: readonly PageBlock[],
  blockId: string,
): PageBlock | null {
  for (const block of blocks) {
    if (block.id === blockId) return block;
    if (block.children) {
      const nested = findBlockById(block.children, blockId);
      if (nested) return nested;
    }
  }
  return null;
}

/**
 * Returns a new document where ONLY the block matching `blockId` is replaced with `replacement`,
 * leaving every other block byte-for-byte identical.
 */
export function replaceSingleBlock(
  document: PageDocument,
  blockId: string,
  replacement: PageBlock,
): PageDocument {
  if (replacement.id !== blockId) {
    throw new PageValidationError(
      `A edição dirigida deve manter o ID estável do bloco ("${blockId}").`,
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
      if (block.children) {
        const nextChildren = walk(block.children);
        if (nextChildren !== block.children) {
          return { ...block, children: nextChildren };
        }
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
  return sanitizePageDocument({
    ...document,
    blocks: nextBlocks,
  });
}

export function collectDocumentSources(doc: PageDocument): PageBlockSource[] {
  const seen = new Set<string>();
  const collected: PageBlockSource[] = [];
  function walk(blocks: readonly PageBlock[]) {
    for (const block of blocks) {
      if (block.sources) {
        for (const source of block.sources) {
          const key = `${source.kind}|${source.ref}|${source.fetchedAt}`;
          if (!seen.has(key)) {
            seen.add(key);
            collected.push(source);
          }
        }
      }
      if (block.children) walk(block.children);
    }
  }
  walk(doc.blocks);
  return collected;
}

export function collectDataSourceProjectIds(doc: PageDocument): string[] {
  const seen = new Set<string>();
  function walk(blocks: readonly PageBlock[]) {
    for (const block of blocks) {
      if (block.dataSource?.projectId) {
        seen.add(block.dataSource.projectId);
      }
      if (block.children) walk(block.children);
    }
  }
  walk(doc.blocks);
  return [...seen];
}

export function hasDataSourceBlocks(doc: PageDocument): boolean {
  return collectDataSourceProjectIds(doc).length > 0;
}

export function rewriteDataSourceProjectId(
  doc: PageDocument,
  targetProjectId: string,
): PageDocument {
  function walk(blocks: readonly PageBlock[]): PageBlock[] {
    return blocks.map((block) => ({
      ...block,
      ...(block.dataSource
        ? { dataSource: { ...block.dataSource, projectId: targetProjectId } }
        : {}),
      ...(block.children ? { children: walk(block.children) } : {}),
    }));
  }
  return { ...doc, blocks: walk(doc.blocks) };
}
