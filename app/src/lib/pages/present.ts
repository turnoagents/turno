/**
 * What a Live Page says to a person (Figma "Páginas" 03 to 07): the words of a version, of a
 * proposed change and of a table's cells. Pure functions, so the screen and its tests read the same.
 */
import type {
  PageBlock,
  PageVersionRecord,
  PageVersionSource,
} from "@openbot/shared/pages";

export type PageTable = { columns: string[]; rows: string[][] };

const text = (value: unknown): string =>
  value === null || value === undefined
    ? ""
    : typeof value === "object"
      ? String(
          (value as { label?: unknown; text?: unknown }).label ??
            (value as { text?: unknown }).text ??
            "",
        )
      : String(value);

/** A Table block's cells as text, whether its rows are lists or objects keyed by column. */
export function pageTable(block: PageBlock): PageTable {
  const rawColumns = Array.isArray(block.props.columns)
    ? block.props.columns
    : [];
  const rawRows = Array.isArray(block.props.rows) ? block.props.rows : [];
  const keys = rawColumns.map((column) =>
    typeof column === "string"
      ? column
      : text(
          (column as { key?: unknown })?.key ??
            (column as { id?: unknown })?.id ??
            (column as { label?: unknown })?.label,
        ),
  );
  return {
    columns: rawColumns.map((column, index) => text(column) || `${index + 1}`),
    rows: rawRows.map((row) => {
      if (Array.isArray(row)) return row.map(text);
      if (row && typeof row === "object") {
        const cells = row as Record<string, unknown>;
        return keys.length > 0
          ? keys.map((key) => text(cells[key]))
          : Object.values(cells).map(text);
      }
      return [text(row)];
    }),
  };
}

export type ProposedRow = {
  cells: string[];
  state: "same" | "removed" | "added";
};

const sameRow = (a: string[], b: string[]) =>
  a.length === b.length && a.every((cell, index) => cell === b[index]);

/**
 * The two tables as one list: the rows that stay, the ones that leave and the ones that come in,
 * each in its place (longest common subsequence, so a moved neighbour is not read as a change).
 */
export function proposedRows(
  before: PageBlock,
  after: PageBlock,
): ProposedRow[] {
  const a = pageTable(before).rows;
  const b = pageTable(after).rows;
  const size = Array.from({ length: a.length + 1 }, () =>
    new Array<number>(b.length + 1).fill(0),
  );
  for (let i = a.length - 1; i >= 0; i -= 1)
    for (let j = b.length - 1; j >= 0; j -= 1)
      size[i][j] = sameRow(a[i], b[j])
        ? size[i + 1][j + 1] + 1
        : Math.max(size[i + 1][j], size[i][j + 1]);
  const out: ProposedRow[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && sameRow(a[i], b[j])) {
      out.push({ cells: b[j], state: "same" });
      i += 1;
      j += 1;
    } else if (
      i < a.length &&
      (j >= b.length || size[i + 1][j] >= size[i][j + 1])
    ) {
      out.push({ cells: a[i], state: "removed" });
      i += 1;
    } else {
      out.push({ cells: b[j], state: "added" });
      j += 1;
    }
  }
  return out;
}

type Say = (key: string, values?: Record<string, unknown>) => string;

/** "Vega juntou 2 linhas": what the agent proposes, read from the two blocks. */
export function proposalLine(
  t: Say,
  agent: string,
  before: PageBlock,
  after: PageBlock,
): string {
  if (before.component === "Table" && after.component === "Table") {
    const rows = proposedRows(before, after);
    const removed = rows.filter((row) => row.state === "removed").length;
    const added = rows.filter((row) => row.state === "added").length;
    if (removed > 1 && added === 1)
      return t("{{agent}} merged {{count}} rows", { agent, count: removed });
    if (removed > 0 && added === 0)
      return removed === 1
        ? t("{{agent}} removed 1 row", { agent })
        : t("{{agent}} removed {{count}} rows", { agent, count: removed });
    if (added > 0 && removed === 0)
      return added === 1
        ? t("{{agent}} added 1 row", { agent })
        : t("{{agent}} added {{count}} rows", { agent, count: added });
    if (removed > 0)
      return removed === 1
        ? t("{{agent}} changed 1 row", { agent })
        : t("{{agent}} changed {{count}} rows", { agent, count: removed });
  }
  return t("{{agent}} proposes this change", { agent });
}

/** The name a person would call a block by: its title, its label, or the start of its words. */
export function blockName(block: PageBlock): string | undefined {
  for (const value of [
    block.title,
    block.props.label,
    block.props.title,
    block.props.text,
    block.props.content,
  ]) {
    if (typeof value !== "string" || !value.trim()) continue;
    const line = value
      .trim()
      .split("\n")[0]
      .replace(/^#+\s*/, "");
    return line.length > 40 ? `${line.slice(0, 39).trimEnd()}…` : line;
  }
  return undefined;
}

/** What a version changed, from the documents themselves and never from the stored reason. */
export function versionTitle(
  t: Say,
  version: PageVersionRecord,
  previous: PageVersionRecord | undefined,
): string {
  const restored = version.reason?.match(/^restaurada da versão v(\d+)$/);
  if (restored) return t("Went back to v{{n}}", { n: restored[1] });
  if (version.version === 1) return t("Page created");
  if (version.source === "event") return t("The project's tasks changed");
  if (version.source === "schedule") return t("Scheduled update");
  if (!previous) return t("Page edited");
  const was = new Map(
    previous.document.blocks.map((block) => [block.id, JSON.stringify(block)]),
  );
  const now = new Set(version.document.blocks.map((block) => block.id));
  const changed = version.document.blocks.filter(
    (block) => was.get(block.id) !== JSON.stringify(block),
  );
  const removed = previous.document.blocks.filter(
    (block) => !now.has(block.id),
  );
  const touched = [...changed, ...removed];
  if (touched.length === 1) {
    const name = blockName(touched[0]);
    const values = { name };
    if (!name) return t("Changed one block");
    if (removed.length === 1) return t("Removed the block “{{name}}”", values);
    return was.has(touched[0].id)
      ? t("Changed the block “{{name}}”", values)
      : t("Added the block “{{name}}”", values);
  }
  return touched.length > 1
    ? t("Changed {{count}} blocks", { count: touched.length })
    : t("Page edited");
}

/** Who made a version: the event, the clock, "You", or the agent by name. */
export function versionAuthor(
  t: Say,
  version: { source: PageVersionSource; actorId: string; actorName?: string },
  names: { me?: string; agents: ReadonlyMap<string, string> },
): string {
  // The server answers with the id itself when it no longer knows the name.
  const named =
    version.actorName && version.actorName !== version.actorId
      ? version.actorName
      : undefined;
  if (version.source === "event") return t("By event");
  if (version.source === "schedule") return t("By schedule");
  if (version.source === "agent")
    return names.agents.get(version.actorId) ?? named ?? t("An agent");
  if (version.actorId === names.me) return t("You");
  return named ?? t("Someone on the project");
}

/** The tint a status cell takes, or null for a cell that is ordinary text. */
export function statusTone(
  cell: string,
): "info" | "muted" | "success" | "warning" | "danger" | null {
  switch (cell.trim().toLowerCase()) {
    case "em andamento":
    case "in progress":
      return "info";
    case "a fazer":
    case "to do":
    case "pendência":
    case "backlog":
      return "muted";
    case "concluído":
    case "concluída":
    case "done":
      return "success";
    case "em revisão":
    case "in review":
      return "warning";
    case "bloqueado":
    case "bloqueada":
    case "blocked":
      return "danger";
    default:
      return null;
  }
}

type BoardVersion = {
  version: number;
  reason: string | null;
  document: { nodes: readonly { id: string }[]; edges: readonly unknown[] };
};

/** What a board's version changed, counted from the boards themselves. */
export function boardVersionTitle(
  t: Say,
  version: BoardVersion,
  previous: BoardVersion | undefined,
): string {
  const restored = version.reason?.match(/vers(?:ão|ion) v?(\d+)/i);
  if (restored) return t("Went back to v{{n}}", { n: restored[1] });
  if (version.version === 1) return t("Board created");
  if (!previous) return t("Board edited");
  const was = new Map(
    previous.document.nodes.map((node) => [node.id, JSON.stringify(node)]),
  );
  const now = new Set(version.document.nodes.map((node) => node.id));
  const added = version.document.nodes.filter((node) => !was.has(node.id));
  const removed = [...was.keys()].filter((id) => !now.has(id));
  const changed = version.document.nodes.filter(
    (node) => was.has(node.id) && was.get(node.id) !== JSON.stringify(node),
  );
  const say = (what: string, count: number) =>
    count === 1 ? t(`${what} 1 item`) : t(`${what} {{count}} items`, { count });
  if (added.length > 0 && removed.length === 0)
    return say("Added", added.length);
  if (removed.length > 0 && added.length === 0)
    return say("Removed", removed.length);
  if (changed.length > 0 && added.length === 0)
    return say("Changed", changed.length);
  return version.document.edges.length !== previous.document.edges.length &&
    added.length === 0
    ? t("Changed the connections")
    : t("Board edited");
}
