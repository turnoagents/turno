/**
 * Strict sanitizer for Collaborative Board JSON documents (#789).
 *
 * Enforces:
 * - Declarative schema only (`nodes` + `edges`, no HTML, no scripts, no unsafe URLs)
 * - Supports static nodes (`note`, `shape`, `text`, `drawing`, `group`), live nodes
 *   (`agent`, `task`, `page`, `routine`, `file`), and flow nodes (`trigger`, `action`).
 * - Flow action nodes only allow Task 49's 5 action kinds (rejecting "condition"/"wait").
 * - Caps: max 2,000 nodes, max 1 MB JSON, max 5,000 chars per note, simplified drawings.
 */

import {
  BOARD_NODE_KINDS,
  BOARD_SHAPE_VARIANTS,
  type BoardDocument,
  type BoardEdge,
  type BoardNode,
  type BoardNodeData,
  type BoardNodeKind,
  type BoardShapeVariant,
  type BoardStrokePoint,
  isFlowBoardNodeKind,
  isLiveBoardNodeKind,
  MAX_BOARD_AGENT_RUNS_PER_DAY,
  MAX_BOARD_DOCUMENT_BYTES,
  MAX_BOARD_DRAWING_POINTS,
  MAX_BOARD_EDGE_LABEL_CHARS,
  MAX_BOARD_EDGES,
  MAX_BOARD_NODES,
  MAX_BOARD_NOTE_CHARS,
  MAX_BOARD_TITLE_CHARS,
  simplifyStrokePoints,
} from "@openbot/shared/boards";
import { ALLOWED_FLOW_ACTION_KINDS } from "./ask-and-flow";
import { BoardValidationError } from "./errors";

const VALID_KINDS = new Set<string>(BOARD_NODE_KINDS);
const VALID_SHAPES = new Set<string>(BOARD_SHAPE_VARIANTS);
const VALID_COLORS = new Set([
  "peach",
  "amber",
  "sky",
  "mint",
  "rose",
  "slate",
  "violet",
  "neutral",
]);

const HTML_TAG_PATTERN =
  /<\s*\/?\s*(?:script|iframe|object|embed|style|svg|img|link|meta|form|input|div|span|a|p|html|body)\b[^>]*>/i;
const EVENT_HANDLER_PATTERN =
  /\bon(?:click|load|error|mouseover|focus|submit)\s*=/i;
const UNSAFE_URI_PATTERN =
  /^\s*(?:javascript|vbscript|data\s*:\s*text\/html):/i;

function assertNoHtmlOrScript(value: string, field: string): void {
  if (
    HTML_TAG_PATTERN.test(value) ||
    EVENT_HANDLER_PATTERN.test(value) ||
    UNSAFE_URI_PATTERN.test(value)
  ) {
    throw new BoardValidationError(
      `HTML ou script não é permitido no campo "${field}".`,
      "html_not_allowed",
    );
  }
}

function finiteNumber(
  value: unknown,
  fallback: number,
  min = -100_000,
  max = 100_000,
): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.round(value * 10) / 10));
}

function sanitizeOptionalText(
  value: unknown,
  field: string,
  maxChars: number,
): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") {
    throw new BoardValidationError(
      `O campo "${field}" deve ser texto.`,
      "invalid_field_type",
    );
  }
  assertNoHtmlOrScript(value, field);
  if (value.length > maxChars) {
    throw new BoardValidationError(
      `O campo "${field}" excede o limite de ${maxChars} caracteres.`,
      "text_limit_exceeded",
    );
  }
  return value;
}

function sanitizePoints(raw: unknown): BoardStrokePoint[] {
  if (!Array.isArray(raw)) {
    throw new BoardValidationError(
      'Nó do tipo "drawing" precisa de uma lista `points`.',
      "invalid_drawing_points",
    );
  }
  const points: BoardStrokePoint[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    if (
      typeof rec.x === "number" &&
      Number.isFinite(rec.x) &&
      typeof rec.y === "number" &&
      Number.isFinite(rec.y)
    ) {
      points.push({ x: rec.x, y: rec.y });
    }
  }
  if (points.length < 2) {
    throw new BoardValidationError(
      'Nó do tipo "drawing" precisa de pelo menos 2 pontos válidos.',
      "invalid_drawing_points",
    );
  }
  return simplifyStrokePoints(points, 2.0, MAX_BOARD_DRAWING_POINTS);
}

export function sanitizeBoardTitle(raw: unknown): string {
  if (typeof raw !== "string") {
    throw new BoardValidationError(
      "Informe o título do quadro.",
      "missing_title",
    );
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new BoardValidationError(
      "O título do quadro não pode ficar vazio.",
      "missing_title",
    );
  }
  assertNoHtmlOrScript(trimmed, "title");
  if (trimmed.length > MAX_BOARD_TITLE_CHARS) {
    throw new BoardValidationError(
      `O título excede o limite de ${MAX_BOARD_TITLE_CHARS} caracteres.`,
      "title_too_long",
    );
  }
  return trimmed;
}

export function sanitizeBoardNode(raw: unknown, index: number): BoardNode {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new BoardValidationError(`Nó #${index} inválido.`, "invalid_node");
  }
  const rec = raw as Record<string, unknown>;
  const id = typeof rec.id === "string" ? rec.id.trim() : "";
  if (!id || id.length > 120) {
    throw new BoardValidationError(
      `Nó #${index} precisa de um \`id\` válido (1-120 caracteres).`,
      "invalid_node_id",
    );
  }
  assertNoHtmlOrScript(id, `nodes[${index}].id`);

  const kindRaw = typeof rec.kind === "string" ? rec.kind.trim() : "";
  if (!VALID_KINDS.has(kindRaw)) {
    throw new BoardValidationError(
      `Tipo de nó não suportado: "${kindRaw}".`,
      "invalid_node_kind",
    );
  }
  const kind = kindRaw as BoardNodeKind;

  const x = finiteNumber(rec.x, 0);
  const y = finiteNumber(rec.y, 0);
  const defaultW =
    kind === "note"
      ? 220
      : kind === "text"
        ? 240
        : kind === "group"
          ? 360
          : 260;
  const defaultH =
    kind === "note" ? 120 : kind === "text" ? 48 : kind === "group" ? 240 : 140;
  const w = finiteNumber(rec.w, defaultW, 32, 4_000);
  const h = finiteNumber(rec.h, defaultH, 24, 4_000);

  const rawData =
    rec.data && typeof rec.data === "object" && !Array.isArray(rec.data)
      ? (rec.data as Record<string, unknown>)
      : {};

  const data: BoardNodeData = {};

  if (isLiveBoardNodeKind(kind)) {
    const ref = typeof rawData.ref === "string" ? rawData.ref.trim() : "";
    if (!ref || ref.length > 160) {
      throw new BoardValidationError(
        `Nó vivo "${kind}" (${id}) precisa de \`data.ref\` válido.`,
        "missing_live_ref",
      );
    }
    assertNoHtmlOrScript(ref, `nodes[${index}].data.ref`);
    // Live nodes persist only their reference id (live state is loaded dynamically by the app).
    data.ref = ref;
    // Allow optional instruction text on agent nodes used inside flows (Q5).
    if (kind === "agent" && rawData.text !== undefined) {
      const text = sanitizeOptionalText(
        rawData.text,
        `nodes[${index}].data.text`,
        MAX_BOARD_NOTE_CHARS,
      );
      if (text !== undefined) data.text = text;
    }
    // "Limite por dia" of an agent step.
    if (kind === "agent") {
      const cap = Number(
        (rawData.actionConfig as Record<string, unknown> | undefined)
          ?.maxRunsPerDay,
      );
      if (Number.isInteger(cap) && cap > 0)
        data.actionConfig = {
          maxRunsPerDay: Math.min(cap, MAX_BOARD_AGENT_RUNS_PER_DAY),
        };
    }
  } else if (isFlowBoardNodeKind(kind)) {
    const title = sanitizeOptionalText(
      rawData.title,
      `nodes[${index}].data.title`,
      MAX_BOARD_TITLE_CHARS,
    );
    if (title !== undefined) data.title = title;
    const text = sanitizeOptionalText(
      rawData.text,
      `nodes[${index}].data.text`,
      MAX_BOARD_NOTE_CHARS,
    );
    if (text !== undefined) data.text = text;

    if (kind === "trigger") {
      if (rawData.triggerType === null || rawData.triggerType === undefined) {
        data.triggerType = null;
      } else if (typeof rawData.triggerType === "string") {
        assertNoHtmlOrScript(
          rawData.triggerType,
          `nodes[${index}].data.triggerType`,
        );
        data.triggerType = rawData.triggerType.trim() || null;
      } else {
        throw new BoardValidationError(
          `triggerType inválido no nó "${id}".`,
          "invalid_trigger_type",
        );
      }
      data.enabled = rawData.enabled !== false;
      if (Array.isArray(rawData.filters)) {
        data.filters = rawData.filters
          .filter(
            (f): f is { field: string; op: string; value: string | string[] } =>
              Boolean(f && typeof f === "object" && !Array.isArray(f)),
          )
          .slice(0, 20);
      }
      if (
        typeof rawData.automationId === "string" &&
        rawData.automationId.trim()
      ) {
        assertNoHtmlOrScript(
          rawData.automationId,
          `nodes[${index}].data.automationId`,
        );
        data.automationId = rawData.automationId.trim();
      } else if (rawData.automationId === null) {
        data.automationId = null;
      }
    } else if (kind === "action") {
      const actionKind =
        typeof rawData.actionKind === "string" ? rawData.actionKind.trim() : "";
      if (!ALLOWED_FLOW_ACTION_KINDS.has(actionKind)) {
        throw new BoardValidationError(
          `Ação de fluxo não suportada: "${actionKind}". Use apenas as 5 ações de automação disponíveis.`,
          "unsupported_flow_step",
        );
      }
      data.actionKind = actionKind;
      if (
        rawData.actionConfig &&
        typeof rawData.actionConfig === "object" &&
        !Array.isArray(rawData.actionConfig)
      ) {
        data.actionConfig = rawData.actionConfig as Record<string, unknown>;
      }
    }
  } else if (kind === "drawing") {
    data.points = sanitizePoints(rawData.points);
    if (
      typeof rawData.strokeWidth === "number" &&
      Number.isFinite(rawData.strokeWidth)
    ) {
      data.strokeWidth = Math.max(
        1,
        Math.min(24, Math.round(rawData.strokeWidth)),
      );
    }
    if (typeof rawData.color === "string" && VALID_COLORS.has(rawData.color)) {
      data.color = rawData.color;
    }
  } else if (kind === "group") {
    const label = sanitizeOptionalText(
      rawData.label ?? rawData.title,
      `nodes[${index}].data.label`,
      MAX_BOARD_TITLE_CHARS,
    );
    if (label !== undefined) {
      data.label = label;
      data.title = label;
    }
    if (typeof rawData.color === "string" && VALID_COLORS.has(rawData.color)) {
      data.color = rawData.color;
    }
    if (Array.isArray(rawData.childIds)) {
      data.childIds = rawData.childIds
        .filter(
          (cid): cid is string =>
            typeof cid === "string" && cid.trim().length > 0,
        )
        .map((cid) => cid.trim())
        .slice(0, 500);
    }
  } else {
    const text = sanitizeOptionalText(
      rawData.text,
      `nodes[${index}].data.text`,
      MAX_BOARD_NOTE_CHARS,
    );
    if (text !== undefined) data.text = text;

    const title = sanitizeOptionalText(
      rawData.title,
      `nodes[${index}].data.title`,
      MAX_BOARD_TITLE_CHARS,
    );
    if (title !== undefined) data.title = title;

    if (kind === "note") {
      const author = sanitizeOptionalText(
        rawData.author,
        `nodes[${index}].data.author`,
        MAX_BOARD_TITLE_CHARS,
      );
      if (author) data.author = author;
    }

    if (typeof rawData.color === "string" && VALID_COLORS.has(rawData.color)) {
      data.color = rawData.color;
    }

    if (kind === "shape") {
      const shapeRaw =
        typeof rawData.shape === "string" ? rawData.shape.trim() : "rectangle";
      if (!VALID_SHAPES.has(shapeRaw)) {
        throw new BoardValidationError(
          `Forma inválida: "${shapeRaw}". Use rectangle, ellipse ou diamond.`,
          "invalid_shape",
        );
      }
      data.shape = shapeRaw as BoardShapeVariant;
    }
  }

  return { id, kind, x, y, w, h, data };
}

export function sanitizeBoardDocument(raw: unknown): BoardDocument {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new BoardValidationError(
      "Documento do quadro deve ser um objeto JSON.",
      "invalid_document",
    );
  }
  const rec = raw as Record<string, unknown>;
  const rawNodes = Array.isArray(rec.nodes) ? rec.nodes : [];
  const rawEdges = Array.isArray(rec.edges) ? rec.edges : [];

  if (rawNodes.length > MAX_BOARD_NODES) {
    throw new BoardValidationError(
      `O quadro excede o limite máximo de ${MAX_BOARD_NODES} nós.`,
      "max_nodes_exceeded",
    );
  }
  if (rawEdges.length > MAX_BOARD_EDGES) {
    throw new BoardValidationError(
      `O quadro excede o limite máximo de ${MAX_BOARD_EDGES} conexões.`,
      "max_edges_exceeded",
    );
  }

  const seenNodeIds = new Set<string>();
  const nodes: BoardNode[] = [];
  for (let i = 0; i < rawNodes.length; i++) {
    const node = sanitizeBoardNode(rawNodes[i], i);
    if (seenNodeIds.has(node.id)) {
      throw new BoardValidationError(
        `ID de nó duplicado: "${node.id}".`,
        "duplicate_node_id",
      );
    }
    seenNodeIds.add(node.id);
    nodes.push(node);
  }

  const seenEdgeIds = new Set<string>();
  const edges: BoardEdge[] = [];
  for (let i = 0; i < rawEdges.length; i++) {
    const item = rawEdges[i];
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new BoardValidationError(`Conexão #${i} inválida.`, "invalid_edge");
    }
    const edgeRec = item as Record<string, unknown>;
    const id = typeof edgeRec.id === "string" ? edgeRec.id.trim() : "";
    const from = typeof edgeRec.from === "string" ? edgeRec.from.trim() : "";
    const to = typeof edgeRec.to === "string" ? edgeRec.to.trim() : "";
    if (!id || !from || !to) {
      throw new BoardValidationError(
        `Conexão #${i} precisa de \`id\`, \`from\` e \`to\`.`,
        "invalid_edge",
      );
    }
    if (seenEdgeIds.has(id)) {
      throw new BoardValidationError(
        `ID de conexão duplicado: "${id}".`,
        "duplicate_edge_id",
      );
    }
    if (!seenNodeIds.has(from) || !seenNodeIds.has(to)) {
      throw new BoardValidationError(
        `Conexão "${id}" aponta para um nó inexistente (${from} -> ${to}).`,
        "dangling_edge",
      );
    }
    const label = sanitizeOptionalText(
      edgeRec.label,
      `edges[${i}].label`,
      MAX_BOARD_EDGE_LABEL_CHARS,
    );
    seenEdgeIds.add(id);
    edges.push(label ? { id, from, to, label } : { id, from, to });
  }

  const sanitized: BoardDocument = {
    schemaVersion: 1,
    nodes,
    edges,
  };

  const bytes = new TextEncoder().encode(JSON.stringify(sanitized)).byteLength;
  if (bytes > MAX_BOARD_DOCUMENT_BYTES) {
    throw new BoardValidationError(
      `O documento excede o limite máximo de ${Math.round(MAX_BOARD_DOCUMENT_BYTES / (1024 * 1024))} MB.`,
      "document_too_large",
    );
  }

  return sanitized;
}
