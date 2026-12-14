import { AsyncLocalStorage } from "node:async_hooks";
import { brokeredProvenance } from "../plugins/access";

/**
 * Where a run started: from the owner (or an internal routine with no external text), or from
 * outside (an external channel binding such as WhatsApp/Telegram with `audience: "external"`, a
 * webhook/external trigger event, or a colleague/subagent spawned from an external run).
 *
 * ONE DECISION POINT (#806):
 * - External runs NEVER inherit the owner's "always allow" rules, conversation grants, or auto-allow
 *   modes. Every write/action that would ask opens a card to the owner with the external-origin
 *   reason.
 * - External runs NEVER receive shell, code-execution, computer, host, or owner-browser tools, nor
 *   the owner's board, page, project, collaborative board and office families.
 * - External runs NEVER load the owner's personal MCP servers backed by Vault credentials.
 * - Inheritance is strictly monotonic: once a run is `external`, no child (subagent, colleague
 *   handoff, or resumed turn) can ever downgrade back to `owner`.
 */
export type RunOrigin = "owner" | "external";

export type RunOriginInfo = {
  origin: RunOrigin;
  /** Human-readable channel or source label shown on approval cards (e.g., "WhatsApp", "webhook"). */
  channel?: string;
  /** Principal user who owns this run, when declared on the run boundary (#812). */
  ownerUserId?: string;
};

const OWNER_ORIGIN: RunOriginInfo = { origin: "owner" };
const originStorage = new AsyncLocalStorage<RunOriginInfo>();

/** Returns the active run's origin, defaulting to `owner` when no external boundary is active. */
export function currentRunOrigin(): RunOriginInfo {
  return originStorage.getStore() ?? OWNER_ORIGIN;
}

/**
 * Combines a parent origin with a candidate child origin.
 * Monotonic: once `external`, the result is always `external` — a child never becomes `owner`.
 */
export function inheritRunOrigin(
  parent: RunOriginInfo | RunOrigin,
  next?: RunOriginInfo | RunOrigin,
): RunOriginInfo {
  const p = normalizeOrigin(parent);
  const n = next ? normalizeOrigin(next) : undefined;
  const ownerUserId = p.ownerUserId ?? n?.ownerUserId;
  if (p.origin === "external") {
    const channel = p.channel ?? n?.channel;
    return {
      origin: "external",
      ...(channel ? { channel } : {}),
      ...(ownerUserId ? { ownerUserId } : {}),
    };
  }
  if (n?.origin === "external") {
    return {
      origin: "external",
      ...(n.channel ? { channel: n.channel } : {}),
      ...(ownerUserId ? { ownerUserId } : {}),
    };
  }
  return ownerUserId ? { origin: "owner", ownerUserId } : OWNER_ORIGIN;
}

/**
 * Runs `fn` inside an AsyncLocalStorage scope carrying `info`, monotonically inheriting any
 * enclosing `external` origin so nested calls cannot downgrade `external` to `owner`.
 */
export function withRunOrigin<T>(
  info: RunOriginInfo | RunOrigin,
  fn: () => T,
): T {
  const effective = inheritRunOrigin(currentRunOrigin(), info);
  return originStorage.run(effective, fn);
}

function normalizeOrigin(input: RunOriginInfo | RunOrigin): RunOriginInfo {
  if (typeof input === "string") {
    return input === "external" ? { origin: "external" } : OWNER_ORIGIN;
  }
  const ownerUserId = input.ownerUserId?.trim();
  if (input.origin === "external") {
    const channel = input.channel?.trim();
    return {
      origin: "external",
      ...(channel ? { channel } : {}),
      ...(ownerUserId ? { ownerUserId } : {}),
    };
  }
  return ownerUserId ? { origin: "owner", ownerUserId } : OWNER_ORIGIN;
}

/** Maps a delivery channel or trigger source id to a clean label for the approval card. */
export function channelLabelForSource(source?: string | null): string {
  const raw = source?.trim();
  if (!raw) return "external channel";
  switch (raw.toLowerCase()) {
    case "whatsapp":
    case "whatsapp_cloud":
    case "whatsapp_baileys":
      return "WhatsApp";
    case "telegram":
      return "Telegram";
    case "slack":
      return "Slack";
    case "teams":
      return "Teams";
    case "sms":
      return "SMS";
    case "email":
      return "email";
    case "webhook":
    case "connector":
      return "webhook";
    case "github":
      return "GitHub";
    case "linear":
      return "Linear";
    case "sentry":
      return "Sentry";
    case "pagerduty":
      return "PagerDuty";
    default:
      return raw;
  }
}

/** Builds the English approval reason sentence (translated in the UI via `EXTERNAL_APPROVAL_REASON_KEY`). */
export function externalApprovalReason(channel?: string): string {
  const label = channel?.trim() || "external channel";
  return `Request from outside (${label}). Check before allowing.`;
}

/**
 * Whether a responsibility event source carries untrusted external input (webhooks, external
 * platforms, emails) vs. an owner-only manual or scheduled routine with no external text.
 */
export function isExternalResponsibilitySource(source: string): boolean {
  const normalized = source.trim().toLowerCase();
  return normalized !== "manual" && normalized !== "schedule";
}

const DISALLOWED_EXTERNAL_EXACT_NAMES = new Set([
  "run_code",
  "execute_code",
  "exec_code",
  "eval_code",
  "shell",
  "bash",
  "terminal",
  "exec",
  "request_full_access",
  "request_secret",
  "github",
  // Owner-scoped data and schedules: an external customer must not read the owner's other
  // conversations or personal memory, nor create or change routines/goals that later run as the
  // owner. These are built-ins offered to every Bot by `loadToolsForActor`, not support tools.
  "search_conversations",
  "recall_personal_memory",
  "remember_personal_fact",
  "save_observed_memory",
  "forget_personal_memory",
  "create_routine",
  "list_routines",
  "update_routine",
  "delete_routine",
  "create_trigger",
  "list_triggers",
  "pause_trigger",
  "resume_trigger",
  "delete_trigger",
  "create_goal",
  "list_goals",
  "update_goal",
  "run_goal",
  "pause_goal",
  "resume_goal",
  "complete_goal",
  "report_goal_progress",
  // Delivering local/workspace files into the channel is an owner capability, not a customer one.
  "share_file",
  // The owner's own follow-up inbox. Scheduling stays (the origin travels with the follow-up now),
  // but listing and cancelling what the owner asked for is not a customer's business.
  "list_follow_ups",
  "cancel_follow_up",
]);

const DISALLOWED_EXTERNAL_NAME_PREFIXES = [
  // The owner's own workspace surfaces (#806 P1). The Backlog, Live Pages, Projects, collaborative
  // whiteboards and Office documents hold the owner's plans, drafts and files, which is not what a
  // customer-support Bot answers from. The agent's knowledge base stays: it is its support material.
  "board_",
  "page_",
  "project_",
  "doc_",
  "sheet_",
  "office_",
  // Host, desktop, external server and execution surfaces.
  "computer_",
  "host_",
  "servers_",
  "browser_",
  "shell_",
  "terminal_",
  "code_exec",
];

const DISALLOWED_EXTERNAL_REF_PREFIXES = [
  // The families above, by the ref namespace each builder owns.
  "board/",
  "boards/",
  "pages/",
  "projects/",
  "office/",
  "computer/",
  "host/",
  "servers/",
  "browser/",
  "shell/",
  "terminal/",
  "code/",
  "responsibility/",
  "routines/",
];

export type OriginFilterableTool = {
  name?: string;
  ref?: string;
  definition?: { name?: string };
  personalVault?: boolean;
  ownerConnector?: boolean;
  privateServer?: boolean;
  audience?: "owner" | "customer";
};

/**
 * Whether a single tool is permitted in an external-origin run (strict default-deny allowlist #806):
 * - ONLY tools explicitly marked `audience: "customer"` are allowed. Every untagged or owner tool
 *   disappears before the model ever sees it.
 * - Defense-in-depth: even if a dangerous tool were mistakenly tagged `audience: "customer"`,
 *   personal Vault MCP tools, private ("Only me") servers (#810) and shell/code/computer/host/browser/owner-workspace families remain
 *   hard-blocked.
 */
function isAllowedExternalTool(tool: OriginFilterableTool): boolean {
  if (tool.audience !== "customer") return false;
  if (tool.personalVault === true) return false;
  if (tool.ownerConnector === true) return false;
  if (tool.privateServer === true) return false;
  const rawName = (tool.name ?? tool.definition?.name ?? "")
    .trim()
    .toLowerCase();
  if (rawName) {
    if (DISALLOWED_EXTERNAL_EXACT_NAMES.has(rawName)) return false;
    if (
      DISALLOWED_EXTERNAL_NAME_PREFIXES.some((prefix) =>
        rawName.startsWith(prefix),
      )
    ) {
      return false;
    }
  }
  const rawRef = (tool.ref ?? "").trim().toLowerCase();
  if (rawRef) {
    if (
      DISALLOWED_EXTERNAL_REF_PREFIXES.some((prefix) =>
        rawRef.startsWith(prefix),
      )
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Filters a tool list according to the run origin (engine boundary, not prompt guidance).
 * Owner runs are returned untouched; external runs apply a strict default-deny allowlist so only
 * tools explicitly tagged `audience: "customer"` (and not in a hard-blocked danger family) survive.
 */
export function toolsAllowedFor<T extends OriginFilterableTool>(
  origin: RunOrigin | RunOriginInfo,
  tools: readonly T[],
): T[] {
  const resolved = normalizeOrigin(origin);
  if (resolved.origin !== "external") return [...tools];
  return tools.filter((tool) => isAllowedExternalTool(tool));
}

/**
 * Whether an MCP server is an owner's personal MCP server holding Vault credentials (or personal
 * OAuth/Entra credentials) rather than a brokered connected app or a built-in server.
 */
export function isPersonalVaultMcpServer(
  server: {
    provenance?: string | null;
    credentialId?: string | null;
    authKind?: string | null;
  },
  hasUserCredential = false,
): boolean {
  if (server.provenance && brokeredProvenance(server.provenance)) return false;
  if (server.authKind === "builtin") return false;
  if (server.credentialId) return true;
  if (hasUserCredential) return true;
  if (
    server.authKind === "person-oauth" ||
    server.authKind === "person-entra"
  ) {
    return true;
  }
  return false;
}

/**
 * Whether an MCP server is a brokered or user-OAuth connector backed by the owner's account
 * (such as Gmail, Drive, Calendar, Slack, or Notion). An owner-account connector must NEVER be
 * exposed to external runs, regardless of its `audience` column. Unauthenticated custom public
 * MCP servers (e.g. a public FAQ endpoint) return `false`.
 */
export function isOwnerBrokeredConnector(server: {
  provenance?: string | null;
  authKind?: string | null;
  audience?: "owner" | "customer";
}): boolean {
  if (server.provenance && brokeredProvenance(server.provenance)) return true;
  if (server.authKind === "user-oauth") return true;
  return false;
}
