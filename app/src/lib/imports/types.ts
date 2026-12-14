/**
 * The shape the import screen reads, from the contract in `server/src/import/preview-routes.ts`.
 *
 * The preview is a SUMMARY: counts per type, the secrets removed and at most 200 conversations
 * left out of the 90-day window per page. There is no item per message — with 120k messages that
 * answer was ~26 MB. The bundle never comes through this route: the server stages it and the
 * screen sends only `{ source: { kind: "staged", id } }`.
 */

export type ImportCounts = {
  agents: number;
  skills: number;
  routines: number;
  memories: number;
  conversations: number;
  messages: number;
};

/** The codes the server puts in `excludedConversations[].reason`. */
export type ExclusionCode =
  | "outside_window"
  | "history_off"
  | "no_agent"
  | "group";

export type ExcludedConversation = {
  id: string;
  title: string;
  agentName: string | null;
  messages: number;
  reason: ExclusionCode;
};

export type ImportWindow = { days: number; since: string | null };

/** A model or backup the package names that this Turno cannot offer (#232m). */
export type ImportWarning = {
  key: string;
  /** The model or backup the package named. */
  label: string;
  code: "model_not_in_catalog" | "backup_model_not_in_catalog" | string;
  message: string;
};

export type ImportPreview = {
  counts: ImportCounts;
  secretsRemoved: number;
  window: ImportWindow;
  excludedConversations: ExcludedConversation[];
  excludedTotal: number;
  /** The next page's offset, or null on the last page. */
  nextAfter: number | null;
  warnings: ImportWarning[];
};

/** The apply's answer: what actually happened, not another page of the preview. */
export type ImportReport = {
  applied: true;
  counts: ImportCounts;
  created: number;
  updated: number;
  unchanged: number;
  secretsRemoved: number;
  window: ImportWindow;
};

/** The staged package the server prepared. The path never comes from the screen. */
export type ImportSourceRef = { kind: "staged"; id: string };

export type ImportSource = {
  id: string;
  name: string;
  /** False draws the card without a way in, as "coming soon". */
  available: boolean;
};

/** The error the screen shows when the route answers with a code of its own. */
export class ImportRefusedError extends Error {
  constructor(
    readonly code: string,
    message?: string,
  ) {
    super(message ?? code);
    this.name = "ImportRefusedError";
  }
}
