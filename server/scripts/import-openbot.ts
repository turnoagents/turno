#!/usr/bin/env bun
/**
 * Import an OpenBot installation into Turno.
 *
 * WHAT IT READS. Only the OpenBot application database (`openbot.db`, opened read-only) and the
 * agent folders beside it: `Agents/<id>/AGENTS.md`, the local skills under
 * `Agents/<id>/.agents/skills`, and `avatars/agents/<id>`. It NEVER reads `model-accounts`, the
 * vault, `model-settings.env` or any provider credential: those are the person's to reconnect here.
 *
 * WHAT IT WRITES. Every row belongs to the person who runs the command. The run is a dry run unless
 * `--apply` is given; `--apply` writes the core rows in one transaction and then asks the profile
 * store for each agent's instructions (`configuration.instructions`), so the write goes through the
 * path Pixel's 20.000-character field owns. Running it twice is safe: the agent id, the memory's
 * external id, the skill slug and the routine's `delegationKey` are the keys.
 *
 * IDS. An agent keeps its OpenBot id when it is safe as a Turno text id; that is the idempotency key
 * the approved map asks for. A source agent with an id that cannot be a Turno id is reported and
 * skipped rather than renamed silently.
 *
 * HISTORY. The second phase follows the semantics of Hermes' `import_foreign_history` (MIT): one
 * transaction, an origin key (`openbot:<thread_id>`, written into the channel id), and the source
 * order and dates kept. No Hermes code was copied.
 *
 * USAGE.
 *   bun server/scripts/import-openbot.ts --source <OpenBot data> --database <postgres url> \
 *     --owner <user id or email> [--only-agent <id>] [--apply] [--report <file>]
 */

import { Database as SqliteDatabase } from "bun:sqlite";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { CronExpressionParser } from "cron-parser";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { parse as parseYaml } from "yaml";
import {
  type AgentProfileStore,
  createAgentProfileStore,
} from "../src/agents/profile-store";
import type { AgentActor } from "../src/agents/profile-types";
import { createDatabase, type Database } from "../src/db/client";
import {
  agentAvatars,
  agentModelSettings,
  agentProfiles,
  agents,
  channelAgents,
  channelMemberships,
  channels,
  intelligenceChannelMappings,
  modelAccounts,
  personalMemories,
  routines,
  skills,
  users,
} from "../src/db/schema";
import { mapModel } from "../src/import/models";
import { LOCAL_PERSISTENCE_DDL } from "../src/persistence/schema";

type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

const IMPORTED_CONVERSATION = "Importadas do OpenBot";
const IMPORTED_CONVERSATION_DESCRIPTION =
  "Conversa criada pelo importador do OpenBot para as rotinas importadas.";
const MAX_NAME = 80;
const MAX_TITLE = 120;
const MAX_DESCRIPTION = 1_000;
const MAX_INSTRUCTIONS = 20_000;
const MAX_SUMMARY = 200;
const MAX_MEMORIES = 500;
/** The longest conversation name the roster draws, and the sentence it shows before a summary. */
const MAX_CHANNEL_TITLE = 120;
const MAX_PREVIEW = 200;
/** OpenBot item types that are not a person's or the Bot's words. See `conversationMessage`. */
const NON_MESSAGE_ITEM_TYPES = new Set([
  "attachment",
  "event",
  "file",
  "reasoning",
  "status",
  "system",
  "tool_call",
  "tool_calls",
  "tool_output",
  "tool_result",
]);
/** A row still being written, or one that never finished, is not a turn the person had. */
const UNFINISHED_STATUSES = new Set([
  "aborted",
  "cancelled",
  "error",
  "failed",
  "pending",
  "running",
  "streaming",
]);
/** How each provider is called on the screen where the person reconnects it. */
const PROVIDER_LABELS: Record<string, string> = {
  anthropic: "Claude",
  "claude-code": "Claude Code",
  openai: "OpenAI",
  "openai-codex": "ChatGPT / OpenAI",
  "opencode-go": "OpenCode Go",
  google: "Google Gemini",
  "google-gemini": "Google Gemini",
  openrouter: "OpenRouter",
  groq: "Groq",
  xai: "xAI",
};
const ACCOUNTS_LINK = "/settings/ai";

/** One name per provider: an agent's `claude-code` and a session's `anthropic` are one account. */
function canonicalProvider(provider: string): string {
  const value = provider.trim().toLowerCase();
  if (value === "anthropic" || value === "claude") return "claude-code";
  if (value === "openai-codex" || value === "codex") return "openai";
  return value;
}

/** The slice of the profile store this script needs: the path that owns instructions. */
export type ProfileWriter = {
  update: (
    ...args: Parameters<AgentProfileStore["update"]>
  ) => Promise<unknown>;
};

export type ImportOptions = {
  /** Directory containing `openbot.db` and the agent folders. */
  source: string;
  database: Database;
  actor: AgentActor;
  /** Dry run by default; only an explicit apply writes. */
  apply?: boolean;
  onlyAgent?: string;
  /** Tests inject a writer; the CLI uses the real profile store. */
  writeProfile?: ProfileWriter;
  now?: () => Date;
  /**
   * One call per imported conversation, after the transaction commits. The search backfill (#235)
   * plugs in here; until it lands the CLI leaves the call unset and the report says so.
   */
  afterConversation?: (conversation: ImportedConversation) => Promise<void>;
};

/** What one OpenBot conversation became, for the backfill hook and the report. */
export type ImportedConversation = {
  conversationId: string;
  channelId: string;
  threadId: string;
  agentId: string;
  messages: number;
};

export type SkippedItem = {
  kind:
    | "agent"
    | "memory"
    | "skill"
    | "routine"
    | "file"
    | "model"
    | "avatar"
    | "conversation"
    | "message"
    | "attachment"
    | "account";
  id: string;
  label: string;
  reason: string;
};

export type AgentPreview = {
  id: string;
  name: string;
  instructionsCharacters: number;
  instructionsTruncated: boolean;
  memories: number;
  skills: number;
  routines: number;
  avatar: boolean;
  model: string | null;
  historyConversations: number;
  historyMessages: number;
  /** The Bot runs on a provider this OpenBot used and the person has not reconnected here. */
  awaitingAccount: boolean;
};

/** One AI provider the OpenBot installation used, and where the person reconnects it. */
export type AccountPreview = {
  provider: string;
  label: string;
  /** The imported Bots whose model depends on this provider. */
  agents: string[];
  connected: boolean;
  link: string;
};

export type ImportReport = {
  dryRun: boolean;
  source: {
    agents: number;
    memories: number;
    skills: number;
    routines: number;
    conversations: number;
    messages: number;
  };
  created: {
    agents: number;
    avatars: number;
    models: number;
    memories: number;
    skills: number;
    routines: number;
    /** The routine conversation ("Importadas do OpenBot"), one per Bot with a routine. */
    conversations: number;
    /** OpenBot conversations turned into Turno conversations, and their messages. */
    historyConversations: number;
    historyMessages: number;
  };
  accounts: AccountPreview[];
  perAgent: AgentPreview[];
  skipped: SkippedItem[];
  /** Differences the approved map accepts rather than calling them losses. */
  approvedDifferences: string[];
  differential: {
    byType: Array<{
      type:
        | "agent"
        | "memory"
        | "skill"
        | "routine"
        | "conversation"
        | "message";
      source: number;
      created: number;
      skipped: number;
      approved: string[];
    }>;
  };
  errors: string[];
};

type SourceMemory = {
  id: string;
  agentId: string | null;
  content: string;
  origin: string;
  site: string | null;
  inclusion: string | null;
  createdAt: string | null;
};

type SourceRoutine = {
  id: string;
  agentId: string | null;
  name: string | null;
  instruction: string;
  active: boolean;
  timezone: string;
  schedule: unknown;
};

type SourceSkill = {
  agentId: string;
  slug: string;
  title: string;
  summary: string;
  instructions: string;
  incomplete: boolean;
  files: string[];
};

export type SourceMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt: string | null;
  ordinal: number;
};

type SourceConversation = {
  /** The OpenBot thread id. The Turno channel id is derived from it. */
  id: string;
  agentId: string;
  title: string;
  createdAt: string | null;
  updatedAt: string | null;
  messages: SourceMessage[];
  attachments: number;
  toolCalls: number;
};

type SourceAccount = {
  provider: string;
  label: string;
};

type SourceAgent = {
  id: string;
  name: string;
  title: string;
  roleDescription: string;
  model: string | null;
  effort: string | null;
  backupModels: string[];
  avatarFile: string | null;
  instructions: string;
  skills: SourceSkill[];
  memories: SourceMemory[];
  routines: SourceRoutine[];
  conversations: SourceConversation[];
};

type Source = {
  agents: SourceAgent[];
  allMemories: SourceMemory[];
  allRoutines: SourceRoutine[];
  allSkills: SourceSkill[];
  accounts: SourceAccount[];
};

const text = (value: unknown): string =>
  typeof value === "string" ? value : "";
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

function readJson(value: unknown): Record<string, unknown> {
  if (typeof value !== "string") return record(value);
  try {
    return record(JSON.parse(value));
  } catch {
    return {};
  }
}

/** Backups the source named, as provider/model strings; objects may carry the parts. */
function backupList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (typeof entry === "string") return [entry];
    const object = record(entry);
    const model = text(object.model);
    const provider = text(object.provider);
    if (!model) return [];
    return [provider && !model.includes("/") ? `${provider}/${model}` : model];
  });
}

function clip(value: string, length: number): string {
  return Array.from(value).slice(0, length).join("");
}

function dateOr(value: string | null, fallback: Date): Date {
  if (!value) return fallback;
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? fallback : at;
}

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function tableColumns(db: SqliteDatabase, table: string): Set<string> {
  const rows = db.query(`PRAGMA table_info(${JSON.stringify(table)})`).all();
  return new Set(
    rows.map((row) => text((row as Record<string, unknown>).name)),
  );
}

function pick(row: Record<string, unknown>, names: string[]): unknown {
  for (const name of names) if (row[name] !== undefined) return row[name];
  return undefined;
}

function readTable(
  db: SqliteDatabase,
  table: string,
  columns: Set<string>,
): Record<string, unknown>[] {
  void columns;
  try {
    return db.query(`SELECT * FROM ${JSON.stringify(table)}`).all() as Record<
      string,
      unknown
    >[];
  } catch {
    return [];
  }
}

function hasTable(db: SqliteDatabase, table: string): boolean {
  return (
    db
      .query(
        "SELECT 1 AS present FROM sqlite_master WHERE type='table' AND name = ?",
      )
      .get(table) !== null
  );
}

/** One column of a source table, never `SELECT *`: an account row may hold a credential. */
function readColumn(
  db: SqliteDatabase,
  table: string,
  column: string,
): unknown[] {
  if (!hasTable(db, table)) return [];
  if (!tableColumns(db, table).has(column)) return [];
  return db
    .query(
      `SELECT ${JSON.stringify(column)} AS value FROM ${JSON.stringify(table)}`,
    )
    .all()
    .map((row) => (row as Record<string, unknown>).value);
}

/**
 * The words in one OpenBot message row, or null when the row is not a person's or the Bot's turn.
 *
 * The source stores a turn per row and marks what it is with `item_type`; a tool call, a reasoning
 * step and an attachment are rows of their own and are not conversation text. The denylist is
 * deliberate: an OpenBot release that adds a new kind of *message* should keep working, while the
 * kinds that carry no words for a transcript are named here. Exported for the property test.
 */
export function conversationMessage(
  row: Record<string, unknown>,
): SourceMessage | null {
  const author = text(row.author).toLowerCase();
  const role =
    author === "user"
      ? ("user" as const)
      : author === "assistant" || author === "agent"
        ? ("assistant" as const)
        : null;
  if (!role) return null;
  const itemType = text(row.item_type).toLowerCase();
  if (NON_MESSAGE_ITEM_TYPES.has(itemType)) return null;
  if (UNFINISHED_STATUSES.has(text(row.status).toLowerCase())) return null;
  const content = messageText(readJson(row.message_json));
  if (!content.trim()) return null;
  const ordinal = Number(row.ordinal);
  return {
    id:
      text(row.message_id) ||
      `${text(row.thread_id)}:${Number.isFinite(ordinal) ? ordinal : 0}`,
    role,
    content,
    createdAt: text(row.created_at) || null,
    ordinal: Number.isFinite(ordinal) ? ordinal : 0,
  };
}

/** The order the source wrote: its ordinal, and the date only when the ordinal ties. */
export function compareMessages(
  left: SourceMessage,
  right: SourceMessage,
): number {
  return (
    left.ordinal - right.ordinal ||
    (left.createdAt ?? "").localeCompare(right.createdAt ?? "")
  );
}

/** The readable text of a stored message, in the shapes OpenBot has written. */
export function messageText(json: Record<string, unknown>): string {
  const content = json.content;
  if (typeof content === "string") return content;
  if (content && typeof content === "object" && !Array.isArray(content))
    return text((content as Record<string, unknown>).text);
  if (Array.isArray(content)) return textParts(content);
  return (
    text(json.text) ||
    text(json.message) ||
    (Array.isArray(json.parts) ? textParts(json.parts) : "")
  );
}

function textParts(parts: unknown[]): string {
  return parts
    .map((part) => {
      if (typeof part === "string") return part;
      if (!part || typeof part !== "object") return "";
      const record = part as Record<string, unknown>;
      const type = text(record.type).toLowerCase();
      if (
        NON_MESSAGE_ITEM_TYPES.has(type) ||
        type.includes("tool") ||
        type.includes("reasoning")
      )
        return "";
      return (
        text(record.text) ||
        text(record.input_text) ||
        text(record.output_text) ||
        text(record.content)
      );
    })
    .filter(Boolean)
    .join("\n");
}

function attachmentCount(db: SqliteDatabase, threadId: string): number {
  if (!hasTable(db, "projection_attachments")) return 0;
  const columns = tableColumns(db, "projection_attachments");
  if (!columns.has("owner_kind") || !columns.has("owner_id")) return 0;
  const owned = db
    .query(
      `SELECT count(*) AS total FROM "projection_attachments" WHERE "owner_kind" = 'thread' AND "owner_id" = ?`,
    )
    .get(threadId) as { total?: number } | null;
  let total = Number(owned?.total ?? 0);
  if (hasTable(db, "projection_thread_messages"))
    total += Number(
      (
        db
          .query(
            `SELECT count(*) AS total FROM "projection_attachments" a
             JOIN "projection_thread_messages" m ON m."message_id" = a."owner_id"
             WHERE a."owner_kind" = 'message' AND m."thread_id" = ?`,
          )
          .get(threadId) as { total?: number } | null
      )?.total ?? 0,
    );
  return total;
}

/**
 * The conversations of one Bot, with the person's and the Bot's turns in their original order.
 *
 * A row whose `item_type` is a tool call, a reasoning step or an attachment is counted and left
 * out: a Turno transcript has words, and the report says what did not come. Attachments are counted
 * from their own table, including the ones owned by a message.
 */
function readConversations(
  db: SqliteDatabase,
  agentId: string,
  skipped: SkippedItem[],
): SourceConversation[] {
  if (!hasTable(db, "projection_threads")) return [];
  const threadColumns = tableColumns(db, "projection_threads");
  if (!threadColumns.has("thread_id") || !threadColumns.has("agent_id"))
    return [];
  const threads = db
    .query(
      `SELECT "thread_id", "title", "created_at", "updated_at" FROM "projection_threads" WHERE "agent_id" = ?`,
    )
    .all(agentId) as Record<string, unknown>[];
  const messageColumns = hasTable(db, "projection_thread_messages")
    ? tableColumns(db, "projection_thread_messages")
    : new Set<string>();
  const conversations: SourceConversation[] = [];
  for (const thread of threads) {
    const id = text(thread.thread_id);
    if (!id) continue;
    const label = text(thread.title) || id;
    const rows =
      messageColumns.has("thread_id") && messageColumns.has("message_json")
        ? (db
            .query(
              `SELECT "message_id", "thread_id", "author", "status", "item_type", "created_at", "ordinal", "message_json"
               FROM "projection_thread_messages" WHERE "thread_id" = ?
               ORDER BY "ordinal" ASC, "created_at" ASC`,
            )
            .all(id) as Record<string, unknown>[])
        : [];
    const messages: SourceMessage[] = [];
    let toolCalls = 0;
    for (const row of rows) {
      const parsed = conversationMessage(row);
      if (parsed) {
        messages.push(parsed);
        const json = readJson(row.message_json);
        if (Array.isArray(json.toolCalls)) toolCalls += json.toolCalls.length;
        continue;
      }
      const type = text(row.item_type).toLowerCase();
      if (type.includes("tool")) toolCalls += 1;
    }
    if (messages.length === 0) {
      skipped.push({
        kind: "conversation",
        id,
        label,
        reason: "A conversa não tem mensagens de pessoa ou de assistente.",
      });
      continue;
    }
    messages.sort(compareMessages);
    const attachments = attachmentCount(db, id);
    if (attachments > 0)
      skipped.push({
        kind: "attachment",
        id,
        label,
        reason: `${attachments} anexo(s) ficaram de fora do histórico importado.`,
      });
    if (toolCalls > 0)
      skipped.push({
        kind: "message",
        id,
        label,
        reason: `${toolCalls} chamada(s) de ferramenta ficaram de fora do histórico importado.`,
      });
    conversations.push({
      id,
      agentId,
      title: clip(label, MAX_CHANNEL_TITLE),
      createdAt: text(thread.created_at) || null,
      updatedAt: text(thread.updated_at) || null,
      messages,
      attachments,
      toolCalls,
    });
  }
  return conversations;
}

/**
 * The providers the OpenBot installation used, never their credentials.
 *
 * The source keeps the account label beside the credential, and this importer does not open that
 * directory. When the database carries a label table (`projection_model_accounts` and the spellings
 * around it), only `provider` and the label column are selected; otherwise the provider name speaks
 * for itself. A row's `secret`, `token` or `key` column is never named in a SELECT.
 */
function readAccounts(
  db: SqliteDatabase,
  agents: SourceAgent[],
): SourceAccount[] {
  const labels = new Map<string, string>();
  for (const table of [
    "projection_model_accounts",
    "model_accounts",
    "projection_accounts",
  ]) {
    if (!hasTable(db, table)) continue;
    const columns = tableColumns(db, table);
    if (!columns.has("provider")) continue;
    const labelColumn = ["label", "name", "title"].find((name) =>
      columns.has(name),
    );
    const rows = db
      .query(
        `SELECT "provider" AS provider${labelColumn ? `, ${JSON.stringify(labelColumn)} AS label` : ""} FROM ${JSON.stringify(table)}`,
      )
      .all() as Record<string, unknown>[];
    for (const row of rows) {
      const provider = canonicalProvider(text(row.provider));
      if (!provider) continue;
      const label = text(row.label);
      labels.set(provider, label || labels.get(provider) || provider);
    }
  }
  const providers = new Set<string>();
  for (const agent of agents) {
    const mapped = mapModel(agent.model, agent.effort);
    const raw = agent.model?.split("/")[0]?.trim().toLowerCase();
    if (mapped) providers.add(mapped.provider);
    else if (raw) providers.add(canonicalProvider(raw));
  }
  for (const table of ["projection_provider_sessions", "agent_usage_records"]) {
    for (const value of readColumn(db, table, "provider")) {
      const provider = canonicalProvider(text(value));
      if (provider) providers.add(provider);
    }
  }
  return [...providers].sort().map((provider) => ({
    provider,
    label: labels.get(provider) ?? PROVIDER_LABELS[provider] ?? provider,
  }));
}

function sourceRoot(source: string): string {
  return existsSync(join(source, "openbot.db"))
    ? source
    : join(source, "OpenBot");
}

function agentFolder(root: string, id: string): string | null {
  for (const name of ["Agents", "agents"]) {
    const candidate = join(root, name, id);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function firstAvatar(root: string, id: string): string | null {
  for (const name of ["avatars/agents", "Avatars/agents", "avatars"]) {
    const directory = join(root, name, id);
    if (!existsSync(directory) || !statSync(directory).isDirectory()) continue;
    const file = readdirSync(directory)
      .filter((entry) => /\.(webp|png|jpe?g)$/i.test(entry))
      .sort()[0];
    if (file) return join(directory, file);
  }
  return null;
}

function frontmatter(markdown: string): {
  fields: Record<string, unknown>;
  body: string;
} {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(markdown);
  if (!match) return { fields: {}, body: markdown.trim() };
  try {
    return {
      fields: record(parseYaml(match[1] ?? "")),
      body: markdown.slice(match[0].length).trim(),
    };
  } catch {
    return { fields: {}, body: markdown.trim() };
  }
}

function localSkills(
  root: string,
  agentId: string,
): {
  skills: SourceSkill[];
  skipped: SkippedItem[];
} {
  const folder = agentFolder(root, agentId);
  if (!folder) return { skills: [], skipped: [] };
  const base = join(folder, ".agents", "skills");
  if (!existsSync(base)) return { skills: [], skipped: [] };
  const skills: SourceSkill[] = [];
  const skipped: SkippedItem[] = [];
  for (const slug of readdirSync(base).sort()) {
    const directory = join(base, slug);
    if (!statSync(directory).isDirectory()) continue;
    const file = join(directory, "SKILL.md");
    if (!existsSync(file)) continue;
    const parsed = frontmatter(readFileSync(file, "utf8"));
    const extras = readdirSync(directory).filter(
      (entry) => entry !== "SKILL.md",
    );
    skills.push({
      agentId,
      slug,
      title: clip(text(parsed.fields.name) || slug, MAX_TITLE),
      summary: clip(
        text(parsed.fields.description) || "Importada do OpenBot.",
        MAX_SUMMARY,
      ),
      instructions: parsed.body,
      incomplete: extras.length > 0,
      files: extras,
    });
  }
  return { skills, skipped };
}

/** Read the OpenBot database and the folders beside it. */
export function readSource(
  input: string,
  onlyAgent?: string,
): {
  source: Source;
  skipped: SkippedItem[];
} {
  const root = sourceRoot(input);
  const dbPath = join(root, "openbot.db");
  if (!existsSync(dbPath))
    throw new Error(`openbot.db not found under ${input}`);
  const db = new SqliteDatabase(dbPath, { readonly: true });
  try {
    const skipped: SkippedItem[] = [];
    const agentsRows = readTable(
      db,
      "projection_agents",
      tableColumns(db, "projection_agents"),
    );
    const memoryRows = readTable(
      db,
      "projection_agent_memories",
      tableColumns(db, "projection_agent_memories"),
    );
    const selectionRows = readTable(
      db,
      "agent_memory_selections",
      tableColumns(db, "agent_memory_selections"),
    );
    const routineRows = readTable(
      db,
      "projection_agent_routines",
      tableColumns(db, "projection_agent_routines"),
    );
    const triggerRows = readTable(
      db,
      "projection_routine_triggers",
      tableColumns(db, "projection_routine_triggers"),
    );

    const inclusions = new Map<string, string>();
    for (const row of selectionRows) {
      const id = text(pick(row, ["memory_id", "memoryId"]));
      const inclusion = text(pick(row, ["inclusion", "selection"]));
      if (id && inclusion) inclusions.set(id, inclusion);
    }

    const memories: SourceMemory[] = memoryRows.map((row) => {
      const id = text(pick(row, ["id", "memory_id", "memoryId"]));
      return {
        id,
        agentId: text(pick(row, ["agent_id", "agentId"])) || null,
        content: text(pick(row, ["text", "content"])),
        origin: text(pick(row, ["origin"])) || "automatic",
        site: text(pick(row, ["site", "source"])) || null,
        inclusion: inclusions.get(id) ?? null,
        createdAt: text(pick(row, ["created_at", "createdAt"])) || null,
      };
    });

    const triggers = new Map<string, unknown>();
    for (const row of triggerRows) {
      const id = text(pick(row, ["routine_id", "routineId"]));
      if (id) triggers.set(id, pick(row, ["schedule_json", "schedule"]));
    }
    const routineList: SourceRoutine[] = routineRows.map((row) => {
      const id = text(pick(row, ["id", "routine_id", "routineId"]));
      return {
        id,
        agentId: text(pick(row, ["agent_id", "agentId"])) || null,
        name: text(pick(row, ["name", "title"])) || null,
        instruction: text(pick(row, ["instruction", "prompt"])),
        active: pick(row, ["active", "enabled"]) !== 0,
        timezone: text(pick(row, ["timezone"])) || "UTC",
        schedule: triggers.get(id) ?? pick(row, ["schedule", "schedule_json"]),
      };
    });

    const allSkills: SourceSkill[] = [];
    const sourceAgents: SourceAgent[] = [];
    for (const row of agentsRows) {
      const json = readJson(pick(row, ["agent_json", "agentJson", "json"]));
      const id =
        text(json.id) || text(pick(row, ["id", "agent_id", "agentId"]));
      if (!id || (onlyAgent && id !== onlyAgent)) continue;
      if (!/^[A-Za-z0-9_-]{1,200}$/.test(id)) {
        skipped.push({
          kind: "agent",
          id,
          label: text(json.name) || id,
          reason: "O id do OpenBot não é um id de agente válido no Turno.",
        });
        continue;
      }
      const folder = agentFolder(root, id);
      const instructionsFile = folder ? join(folder, "AGENTS.md") : null;
      const instructions =
        instructionsFile && existsSync(instructionsFile)
          ? readFileSync(instructionsFile, "utf8").trim()
          : "";
      const local = localSkills(root, id);
      allSkills.push(...local.skills);
      skipped.push(...local.skipped);
      const agent: SourceAgent = {
        id,
        name: clip(text(json.name) || id, MAX_NAME),
        title: clip(text(json.title) || "Importado do OpenBot", MAX_TITLE),
        roleDescription: clip(
          text(json.description) || text(json.title) || "",
          MAX_DESCRIPTION,
        ),
        model: (() => {
          const model = text(json.model);
          const provider = text(json.provider);
          return model && provider && !model.startsWith(`${provider}/`)
            ? `${provider}/${model}`
            : model || null;
        })(),
        effort:
          text(json.reasoningEffort) || text(json.reasoning_effort) || null,
        backupModels: backupList(json.backupModels ?? json.backup_models),
        avatarFile: firstAvatar(root, id),
        instructions,
        skills: local.skills,
        memories: memories.filter((memory) => memory.agentId === id),
        routines: routineList.filter((routine) => routine.agentId === id),
        conversations: readConversations(db, id, skipped),
      };
      sourceAgents.push(agent);
    }

    return {
      source: {
        agents: sourceAgents,
        allMemories: memories,
        allRoutines: routineList,
        allSkills,
        accounts: readAccounts(db, sourceAgents),
      },
      skipped,
    };
  } finally {
    db.close();
  }
}

function parseTime(value: unknown): { hour: number; minute: number } | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(text(value).trim());
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return null;
  return { hour, minute };
}

function weekday(value: unknown): number | null {
  if (typeof value === "number" && value >= 0 && value <= 6) return value;
  const names = [
    "sunday",
    "monday",
    "tuesday",
    "wednesday",
    "thursday",
    "friday",
    "saturday",
  ];
  const index = names.indexOf(text(value).toLowerCase());
  return index < 0 ? null : index;
}

/** A Turno five-field cron, or the once date, from OpenBot's schedule JSON. */
export function scheduleFor(raw: unknown): {
  kind: "cron" | "once" | "unknown";
  cron?: string;
  at?: Date;
  reason?: string;
} {
  const schedule = readJson(raw);
  const kind =
    text(schedule.kind) ||
    text(schedule.type) ||
    text(schedule.frequency) ||
    text(schedule.cadence);
  if (text(schedule.cron) || text(schedule.expression)) {
    const cron = text(schedule.cron) || text(schedule.expression);
    return cron.trim().split(/\s+/).length === 5
      ? { kind: "cron", cron: cron.trim() }
      : { kind: "unknown", reason: "A agenda não é um cron de cinco campos." };
  }
  if (kind === "once" || text(schedule.once)) {
    const iso =
      text(schedule.at) ||
      text(schedule.date) ||
      text(schedule.once) ||
      [text(schedule.date), text(schedule.time)].filter(Boolean).join("T");
    const at = new Date(iso);
    return Number.isNaN(at.getTime())
      ? { kind: "unknown", reason: "A data da rotina once não foi lida." }
      : { kind: "once", at };
  }
  const time =
    parseTime(schedule.time) ||
    parseTime(schedule.atTime) ||
    parseTime(schedule.at);
  if (!time) return { kind: "unknown", reason: "A agenda não tem um horário." };
  if (kind === "weekly") {
    const day = weekday(schedule.weekday ?? schedule.dayOfWeek ?? schedule.day);
    if (day === null)
      return { kind: "unknown", reason: "O dia da semana não foi lido." };
    return {
      kind: "cron",
      cron: `${time.minute} ${time.hour} * * ${day}`,
    };
  }
  if (kind === "weekdays")
    return {
      kind: "cron",
      cron: `${time.minute} ${time.hour} * * 1-5`,
    };
  if (kind === "daily" || kind === "every-day")
    return {
      kind: "cron",
      cron: `${time.minute} ${time.hour} * * *`,
    };
  if (kind === "monthly") {
    const day = Number(schedule.day ?? schedule.dayOfMonth);
    if (!Number.isInteger(day) || day < 1 || day > 31)
      return { kind: "unknown", reason: "O dia do mês não foi lido." };
    return {
      kind: "cron",
      cron: `${time.minute} ${time.hour} ${day} * *`,
    };
  }
  if (kind === "custom") {
    const cron = text(schedule.expression) || text(schedule.cron);
    return cron.trim().split(/\s+/).length === 5
      ? { kind: "cron", cron: cron.trim() }
      : { kind: "unknown", reason: "O cron customizado não tem cinco campos." };
  }
  return {
    kind: "unknown",
    reason: `Agenda "${kind || "sem tipo"}" não suportada.`,
  };
}

function nextRun(cron: string, timezone: string, now: Date): Date {
  try {
    return CronExpressionParser.parse(cron, {
      currentDate: now,
      tz: timezone,
    })
      .next()
      .toDate();
  } catch {
    return new Date(now.getTime() + 60_000);
  }
}

/** The history tables live outside Drizzle; the server creates them at boot, a CLI may run first. */
async function ensureHistoryTables(database: Database): Promise<void> {
  await database.$client.unsafe(LOCAL_PERSISTENCE_DDL);
}

/**
 * One OpenBot conversation as a Turno conversation.
 *
 * THE ORIGIN IS THE CHANNEL ID. `openbot:<thread_id>` is the idempotency key the approved map names;
 * it is written as `channel_openbot_<thread_id>` (hashed only when the source id is not a safe text
 * id), so a second apply finds the same channel without a provenance column. The thread id is the
 * Turno one from `intelligence_channel_mappings`, and the whole transcript is one finished run in
 * `local_thread_run.messages` — the reader the app uses for a conversation it reopens.
 */
async function writeConversation(
  tx: Transaction,
  actor: AgentActor,
  agent: SourceAgent,
  conversation: SourceConversation,
  current: Date,
): Promise<ImportedConversation> {
  const safe = /^[A-Za-z0-9_-]{1,100}$/.test(conversation.id)
    ? conversation.id
    : digest(conversation.id).slice(0, 32);
  const channelId = `channel_openbot_${safe}`;
  const runId = `run_openbot_${safe}`;
  const dates = conversation.messages.map((message) =>
    dateOr(message.createdAt, current),
  );
  const firstAt = dateOr(conversation.createdAt, dates[0] ?? current);
  const lastAt = dates.at(-1) ?? dateOr(conversation.updatedAt, firstAt);
  const last = conversation.messages.at(-1);
  const firstFromPerson = conversation.messages.find(
    (message) => message.role === "user",
  );
  const opening = clip(
    (firstFromPerson?.content ?? last?.content ?? "")
      .replace(/\s+/g, " ")
      .trim(),
    MAX_CHANNEL_TITLE,
  );
  const lastMessage = clip(
    (last?.content ?? "").replace(/\s+/g, " ").trim(),
    MAX_PREVIEW,
  );
  const title = conversation.title || agent.name;
  const lastSpeaker = last?.role === "assistant" ? agent.id : null;
  await tx
    .insert(channels)
    .values({
      id: channelId,
      name: agent.name,
      description: "Conversa importada do OpenBot.",
      title,
      opening: opening || null,
      lastMessage: lastMessage || null,
      lastMessageAt: lastAt,
      lastMessageAgentId: lastSpeaker,
      createdAt: firstAt,
      updatedAt: lastAt,
    })
    .onConflictDoUpdate({
      target: channels.id,
      set: {
        name: agent.name,
        title,
        opening: opening || null,
        lastMessage: lastMessage || null,
        lastMessageAt: lastAt,
        lastMessageAgentId: lastSpeaker,
        updatedAt: lastAt,
      },
    });
  await tx
    .insert(channelMemberships)
    .values({ channelId, userId: actor.id })
    .onConflictDoNothing();
  await tx
    .insert(channelAgents)
    .values({ channelId, agentId: agent.id })
    .onConflictDoNothing();
  const [mapping] = await tx
    .select({ threadId: intelligenceChannelMappings.threadId })
    .from(intelligenceChannelMappings)
    .where(
      and(
        eq(intelligenceChannelMappings.userId, actor.id),
        eq(intelligenceChannelMappings.channelId, channelId),
      ),
    )
    .limit(1);
  const threadId = mapping?.threadId ?? randomUUID();
  if (!mapping)
    await tx
      .insert(intelligenceChannelMappings)
      .values({ userId: actor.id, channelId, threadId })
      .onConflictDoNothing();
  await tx.execute(sql`
    INSERT INTO local_thread (id, user_id, agent_id, name, archived, created_at, updated_at, last_run_at)
    VALUES (${threadId}, ${actor.id}, ${agent.id}, ${title}, false, ${firstAt}, ${lastAt}, ${lastAt})
    ON CONFLICT (id) DO NOTHING
  `);
  const messages = conversation.messages.map((message) => ({
    id: message.id,
    role: message.role,
    content: message.content,
    ...(message.createdAt ? { createdAt: message.createdAt } : {}),
  }));
  await tx.execute(sql`
    INSERT INTO local_thread_run (run_id, thread_id, agent_id, status, events, messages, created_at)
    VALUES (${runId}, ${threadId}, ${agent.id}, 'done', '[]'::jsonb, ${JSON.stringify(messages)}::text::jsonb, ${lastAt})
    ON CONFLICT (run_id) DO UPDATE
      SET messages = EXCLUDED.messages, created_at = EXCLUDED.created_at, status = 'done'
  `);
  return {
    conversationId: conversation.id,
    channelId,
    threadId,
    agentId: agent.id,
    messages: messages.length,
  };
}

/**
 * Import one OpenBot installation. A dry run reports what it would do; `apply` writes the core rows
 * and then the instructions through the profile store.
 */
export async function runImport(options: ImportOptions): Promise<ImportReport> {
  const now = options.now ?? (() => new Date());
  const current = now();
  const read = readSource(options.source, options.onlyAgent);
  const source = read.source;
  const skipped: SkippedItem[] = [...read.skipped];
  const approvedDifferences = [
    "Skills curadas do catálogo do Turno não são copiadas; só as locais viram skill.",
    "Arquivos de references/ e outros arquivos das skills ficam no relatório, não no texto.",
    "Rotinas once passadas são puladas; once futura e ativa é destacada para recriar à mão.",
    "Anexos e chamadas de ferramenta ficam de fora do histórico e entram na lista de pulados.",
    "Conversas diretas entre pessoas e canais de grupo do OpenBot não viram conversa de um agente.",
    "O rótulo da conta só é lido de uma tabela de rótulos; a pasta de credenciais nunca é aberta.",
    "O backfill da busca fica pendente até a #235; o importador entrega o gancho por conversa.",
    "Segredos do OpenBot, cofres e model-accounts nunca são lidos nem migrados.",
    "O avatarSeed do OpenBot não migra; o Turno gera um seed estável.",
    "Modelo fora do catálogo do Turno deixa o agente com o modelo padrão.",
    "Diferenças aprovadas no mapa #232 são registradas aqui, nunca silenciadas.",
  ];
  /*
   * What the person already reconnected here. A dry run reads it too: the preview says which
   * imported Bot will wait for an account before it is written.
   */
  const connectedProviders = new Set<string>();
  try {
    const rows = await options.database
      .select({ provider: modelAccounts.provider })
      .from(modelAccounts)
      .where(
        or(
          eq(modelAccounts.ownerUserId, options.actor.id),
          eq(modelAccounts.ownerType, "company"),
        ),
      );
    for (const row of rows) connectedProviders.add(row.provider.toLowerCase());
  } catch {
    // A database still being migrated: the preview says "not connected" rather than failing.
  }
  const providerAliases = (provider: string): string[] => {
    if (provider === "claude-code" || provider === "anthropic")
      return ["claude-code", "anthropic"];
    if (provider === "openai" || provider === "openai-codex")
      return ["openai", "openai-codex"];
    return [provider];
  };
  const isConnected = (provider: string) =>
    providerAliases(provider).some((alias) => connectedProviders.has(alias));
  const accounts: AccountPreview[] = source.accounts.map((account) => ({
    provider: account.provider,
    label: account.label,
    agents: source.agents
      .filter((agent) => {
        const mapped = mapModel(agent.model, agent.effort);
        const raw = agent.model?.split("/")[0]?.trim().toLowerCase();
        return (
          mapped?.provider === account.provider || raw === account.provider
        );
      })
      .map((agent) => agent.name),
    connected: isConnected(account.provider),
    link: ACCOUNTS_LINK,
  }));
  const preview: AgentPreview[] = [];
  const pendingProfiles: Array<{
    id: string;
    name: string;
    title: string;
    roleDescription: string;
    instructions: string;
  }> = [];
  const planned = {
    agents: 0,
    avatars: 0,
    models: 0,
    memories: 0,
    skills: 0,
    routines: 0,
    conversations: 0,
    historyConversations: 0,
    historyMessages: 0,
  };
  for (const agent of source.agents) {
    const mapped = mapModel(agent.model, agent.effort);
    const instructionsText = clip(agent.instructions, MAX_INSTRUCTIONS);
    preview.push({
      id: agent.id,
      name: agent.name,
      instructionsCharacters: agent.instructions.length,
      instructionsTruncated: agent.instructions.length > MAX_INSTRUCTIONS,
      memories: agent.memories.length,
      skills: agent.skills.length,
      routines: agent.routines.length,
      avatar: agent.avatarFile !== null,
      model: mapped ? `${mapped.provider}/${mapped.model}` : agent.model,
      historyConversations: agent.conversations.length,
      historyMessages: agent.conversations.reduce(
        (sum, conversation) => sum + conversation.messages.length,
        0,
      ),
      awaitingAccount:
        mapped !== null &&
        accounts.some((account) => account.provider === mapped.provider) &&
        !isConnected(mapped.provider),
    });
    planned.agents += 1;
    if (agent.avatarFile) planned.avatars += 1;
    if (mapped) planned.models += 1;
    else if (agent.model)
      skipped.push({
        kind: "model",
        id: agent.id,
        label: agent.model,
        reason:
          "O modelo não está no catálogo do Turno; o agente fica no padrão.",
      });
    planned.memories += Math.min(agent.memories.length, MAX_MEMORIES);
    planned.skills += agent.skills.length;
    planned.historyConversations += agent.conversations.length;
    planned.historyMessages += agent.conversations.reduce(
      (sum, conversation) => sum + conversation.messages.length,
      0,
    );
    for (const skill of agent.skills)
      if (skill.incomplete)
        skipped.push({
          kind: "file",
          id: `${agent.id}:${skill.slug}`,
          label: skill.slug,
          reason:
            "A skill foi importada incompleta: references/ e outros arquivos extras ficaram de fora.",
        });
    let hasCron = false;
    for (const routine of agent.routines) {
      const schedule = scheduleFor(routine.schedule);
      if (schedule.kind === "cron") {
        planned.routines += 1;
        hasCron = true;
      }
      if (options.apply !== true) {
        if (schedule.kind === "once") {
          const label = routine.name || routine.instruction.slice(0, 40);
          skipped.push({
            kind: "routine",
            id: routine.id,
            label,
            reason: !routine.active
              ? "Rotina once inativa: não é recriada."
              : schedule.at && schedule.at.getTime() <= current.getTime()
                ? "Rotina once já passou: não é recriada."
                : "Rotina once futura e ativa: recriar à mão, com destaque.",
          });
        } else if (schedule.kind !== "cron") {
          skipped.push({
            kind: "routine",
            id: routine.id,
            label: routine.name || routine.instruction.slice(0, 40),
            reason: schedule.reason || "Agenda não suportada.",
          });
        }
      }
    }
    if (hasCron) planned.conversations += 1;
    pendingProfiles.push({
      id: agent.id,
      name: agent.name,
      title: agent.title,
      roleDescription: agent.roleDescription,
      instructions: instructionsText,
    });
  }
  const report: ImportReport = {
    dryRun: options.apply !== true,
    source: {
      agents: source.agents.length,
      memories: source.agents.reduce(
        (sum, agent) => sum + agent.memories.length,
        0,
      ),
      skills: source.agents.reduce(
        (sum, agent) => sum + agent.skills.length,
        0,
      ),
      routines: source.agents.reduce(
        (sum, agent) => sum + agent.routines.length,
        0,
      ),
      conversations: source.agents.reduce(
        (sum, agent) => sum + agent.conversations.length,
        0,
      ),
      messages: source.agents.reduce(
        (sum, agent) =>
          sum +
          agent.conversations.reduce(
            (count, conversation) => count + conversation.messages.length,
            0,
          ),
        0,
      ),
    },
    created: { ...planned },
    accounts,
    perAgent: preview,
    skipped,
    approvedDifferences,
    differential: {
      byType: [
        { type: "agent", source: 0, created: 0, skipped: 0, approved: [] },
        { type: "memory", source: 0, created: 0, skipped: 0, approved: [] },
        { type: "skill", source: 0, created: 0, skipped: 0, approved: [] },
        { type: "routine", source: 0, created: 0, skipped: 0, approved: [] },
        {
          type: "conversation",
          source: 0,
          created: 0,
          skipped: 0,
          approved: [],
        },
        { type: "message", source: 0, created: 0, skipped: 0, approved: [] },
      ],
    },
    errors: [],
  };
  const differentialFor = (written: {
    agents: number;
    memories: number;
    skills: number;
    routines: number;
    historyConversations: number;
    historyMessages: number;
  }) => [
    {
      type: "agent" as const,
      source: report.source.agents,
      created: written.agents,
      skipped: skipped.filter((item) => item.kind === "agent").length,
      approved: [] as string[],
    },
    {
      type: "memory" as const,
      source: report.source.memories,
      created: written.memories,
      skipped: skipped.filter((item) => item.kind === "memory").length,
      approved: [] as string[],
    },
    {
      type: "skill" as const,
      source: report.source.skills,
      created: written.skills,
      skipped: skipped.filter((item) => item.kind === "skill").length,
      approved: [] as string[],
    },
    {
      type: "routine" as const,
      source: report.source.routines,
      created: written.routines,
      skipped: skipped.filter((item) => item.kind === "routine").length,
      approved: approvedDifferences.filter((line) => line.includes("once")),
    },
    {
      type: "conversation" as const,
      source: report.source.conversations,
      created: written.historyConversations,
      skipped: skipped.filter((item) => item.kind === "conversation").length,
      approved: approvedDifferences.filter((line) =>
        line.includes("Conversas"),
      ),
    },
    {
      type: "message" as const,
      source: report.source.messages,
      created: written.historyMessages,
      skipped: skipped.filter((item) => item.kind === "message").length,
      approved: approvedDifferences.filter((line) =>
        line.includes("chamadas de ferramenta"),
      ),
    },
  ];
  report.differential.byType = differentialFor(planned);
  if (options.apply !== true) return report;

  const writer =
    options.writeProfile ??
    createAgentProfileStore(options.database, undefined, undefined, {});
  const database = options.database;
  const created = {
    agents: 0,
    avatars: 0,
    models: 0,
    memories: 0,
    skills: 0,
    routines: 0,
    conversations: 0,
    historyConversations: 0,
    historyMessages: 0,
  };
  const conversations = new Map<string, string>();
  const importedIds = new Set<string>();
  const importedHistory: ImportedConversation[] = [];
  await ensureHistoryTables(database);
  await database.transaction(async (tx) => {
    for (const agent of source.agents) {
      const [heldBy] = await tx
        .select({ ownerUserId: agentProfiles.ownerUserId })
        .from(agentProfiles)
        .where(eq(agentProfiles.agentId, agent.id))
        .limit(1);
      if (
        heldBy &&
        (heldBy.ownerUserId === null || heldBy.ownerUserId !== options.actor.id)
      ) {
        skipped.push({
          kind: "agent",
          id: agent.id,
          label: agent.name,
          reason:
            "Já existe um agente com este id que pertence a outra pessoa ou à instalação.",
        });
        continue;
      }
      importedIds.add(agent.id);
      const mapped = mapModel(agent.model, agent.effort);
      const previous = await tx
        .select({ configuration: agents.configuration })
        .from(agents)
        .where(eq(agents.id, agent.id))
        .limit(1);
      const configuration = {
        ...record(previous[0]?.configuration),
        systemPrompt:
          text(record(previous[0]?.configuration).systemPrompt) ||
          agent.roleDescription ||
          agent.title,
        openbotAgentId: agent.id,
      };
      await tx
        .insert(agents)
        .values({
          id: agent.id,
          name: agent.name,
          type: "built_in",
          configuration,
        })
        .onConflictDoUpdate({
          target: agents.id,
          set: { name: agent.name, configuration },
        });
      await tx
        .insert(agentProfiles)
        .values({
          agentId: agent.id,
          ownerUserId: options.actor.id,
          title: agent.title,
          roleDescription: agent.roleDescription,
          avatarSeed: agent.id,
          visibility: "private",
        })
        .onConflictDoUpdate({
          target: agentProfiles.agentId,
          set: {
            ownerUserId: options.actor.id,
            title: agent.title,
            roleDescription: agent.roleDescription,
            visibility: "private",
          },
        });
      created.agents += 1;
      if (agent.avatarFile) {
        const extension = agent.avatarFile.split(".").pop()?.toLowerCase();
        const mimeType =
          extension === "png"
            ? "image/png"
            : extension === "jpg" || extension === "jpeg"
              ? "image/jpeg"
              : "image/webp";
        await tx
          .insert(agentAvatars)
          .values({
            agentId: agent.id,
            mimeType,
            bytes: readFileSync(agent.avatarFile),
          })
          .onConflictDoUpdate({
            target: agentAvatars.agentId,
            set: { mimeType, bytes: readFileSync(agent.avatarFile) },
          });
        created.avatars += 1;
      }
      const fallbacks = agent.backupModels.flatMap((raw) => {
        const backup = mapModel(raw, null);
        return backup
          ? [
              {
                provider: backup.provider,
                model: backup.model,
                ...(backup.effort ? { reasoningEffort: backup.effort } : {}),
              },
            ]
          : [];
      });
      if (mapped) {
        await tx
          .insert(agentModelSettings)
          .values({
            agentId: agent.id,
            model: mapped,
            ...(fallbacks.length > 0
              ? { fallback: { policy: "auto" as const, order: fallbacks } }
              : {}),
            updatedBy: options.actor.id,
          })
          .onConflictDoUpdate({
            target: agentModelSettings.agentId,
            set: {
              model: mapped,
              ...(fallbacks.length > 0
                ? { fallback: { policy: "auto" as const, order: fallbacks } }
                : {}),
              updatedBy: options.actor.id,
            },
          });
        created.models += 1;
      } else if (agent.model) {
        skipped.push({
          kind: "model",
          id: agent.id,
          label: agent.model,
          reason:
            "O modelo não está no catálogo do Turno; o agente fica no padrão.",
        });
      }
      for (const memory of agent.memories.slice(0, MAX_MEMORIES)) {
        const content = memory.content.trim();
        if (!content) continue;
        const importDigest = digest(content);
        const existing = await tx
          .select({ id: personalMemories.id })
          .from(personalMemories)
          .where(
            and(
              eq(personalMemories.ownerUserId, options.actor.id),
              eq(personalMemories.formedByAgentId, agent.id),
              eq(personalMemories.externalId, memory.id),
            ),
          )
          .limit(1);
        if (existing[0]) {
          await tx
            .update(personalMemories)
            .set({ content, importDigest, updatedAt: current })
            .where(eq(personalMemories.id, existing[0].id));
        } else {
          try {
            await tx.insert(personalMemories).values({
              id: randomUUID(),
              ownerUserId: options.actor.id,
              content,
              provenance: memory.site || "OpenBot memory",
              enabled: true,
              reviewState: "confirmed",
              formedBy: "bot",
              formedByAgentId: agent.id,
              externalId: memory.id,
              importDigest,
              sourceApp: "OpenBot",
              observedAt: dateOr(memory.createdAt, current),
              createdAt: dateOr(memory.createdAt, current),
              updatedAt: current,
            });
          } catch {
            skipped.push({
              kind: "memory",
              id: memory.id,
              label: content.slice(0, 60),
              reason: "A memória já existe com o mesmo texto para este agente.",
            });
            continue;
          }
        }
        created.memories += 1;
      }
      for (const skill of agent.skills) {
        const existing = await tx
          .select({
            id: skills.id,
            ownerUserId: skills.ownerUserId,
          })
          .from(skills)
          .where(eq(skills.slug, skill.slug))
          .limit(1);
        if (existing[0]) {
          if (existing[0].ownerUserId !== options.actor.id) {
            skipped.push({
              kind: "skill",
              id: skill.slug,
              label: skill.title,
              reason:
                "Já existe uma skill com este slug que não é desta pessoa.",
            });
            continue;
          }
          await tx
            .update(skills)
            .set({
              title: skill.title,
              summary: skill.summary,
              instructions: skill.instructions,
              updatedAt: current,
            })
            .where(eq(skills.id, existing[0].id));
        } else {
          await tx.insert(skills).values({
            id: randomUUID(),
            ownerUserId: options.actor.id,
            slug: skill.slug,
            title: skill.title,
            summary: skill.summary,
            instructions: skill.instructions,
            origin: "yours",
            status: "active",
          });
        }
        created.skills += 1;
      }
      let channelId: string | null = null;
      for (const routine of agent.routines) {
        const schedule = scheduleFor(routine.schedule);
        if (schedule.kind === "once") {
          if (!routine.active)
            skipped.push({
              kind: "routine",
              id: routine.id,
              label: routine.name || routine.instruction.slice(0, 40),
              reason: "Rotina once inativa: não é recriada.",
            });
          else if (schedule.at && schedule.at.getTime() <= current.getTime())
            skipped.push({
              kind: "routine",
              id: routine.id,
              label: routine.name || routine.instruction.slice(0, 40),
              reason: "Rotina once já passou: não é recriada.",
            });
          else
            skipped.push({
              kind: "routine",
              id: routine.id,
              label: routine.name || routine.instruction.slice(0, 40),
              reason:
                "Rotina once futura e ativa: recriar à mão, com destaque.",
            });
          continue;
        }
        if (schedule.kind !== "cron" || !schedule.cron) {
          skipped.push({
            kind: "routine",
            id: routine.id,
            label: routine.name || routine.instruction.slice(0, 40),
            reason: schedule.reason || "Agenda não suportada.",
          });
          continue;
        }
        if (!channelId) {
          const found = await tx
            .select({ id: channels.id })
            .from(channels)
            .innerJoin(
              channelMemberships,
              eq(channelMemberships.channelId, channels.id),
            )
            .innerJoin(channelAgents, eq(channelAgents.channelId, channels.id))
            .where(
              and(
                eq(channels.name, IMPORTED_CONVERSATION),
                eq(channelMemberships.userId, options.actor.id),
                eq(channelAgents.agentId, agent.id),
                isNull(channels.deletedAt),
              ),
            )
            .limit(1);
          channelId = found[0]?.id ?? randomUUID();
          if (!found[0]) {
            await tx.insert(channels).values({
              id: channelId,
              name: IMPORTED_CONVERSATION,
              description: IMPORTED_CONVERSATION_DESCRIPTION,
            });
            await tx
              .insert(channelMemberships)
              .values({ channelId, userId: options.actor.id })
              .onConflictDoNothing();
            await tx
              .insert(channelAgents)
              .values({ channelId, agentId: agent.id })
              .onConflictDoNothing();
            created.conversations += 1;
          }
          conversations.set(agent.id, channelId);
        }
        const delegationKey = `openbot:${routine.id}`;
        const existing = await tx
          .select({ id: routines.id })
          .from(routines)
          .where(
            and(
              eq(routines.ownerUserId, options.actor.id),
              eq(routines.delegationKey, delegationKey),
            ),
          )
          .limit(1);
        const values = {
          ownerUserId: options.actor.id,
          agentId: agent.id,
          channelId,
          instruction: routine.instruction,
          title: routine.name,
          cron: schedule.cron,
          timezone: routine.timezone,
          enabled: routine.active,
          nextRunAt: nextRun(schedule.cron, routine.timezone, current),
          delegationKey,
        };
        if (existing[0]) {
          await tx
            .update(routines)
            .set(values)
            .where(eq(routines.id, existing[0].id));
        } else {
          await tx.insert(routines).values({
            id: randomUUID(),
            ...values,
          });
        }
        created.routines += 1;
      }
      for (const conversation of agent.conversations) {
        const imported = await writeConversation(
          tx,
          options.actor,
          agent,
          conversation,
          current,
        );
        importedHistory.push(imported);
        created.historyConversations += 1;
        created.historyMessages += imported.messages;
      }
    }
  });
  for (const conversation of importedHistory) {
    if (!options.afterConversation) break;
    try {
      await options.afterConversation(conversation);
    } catch (error) {
      report.errors.push(
        `backfill ${conversation.conversationId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
  for (const profile of pendingProfiles) {
    if (!importedIds.has(profile.id)) continue;
    try {
      await writer.update(options.actor, profile.id, {
        name: profile.name,
        title: profile.title,
        roleDescription: profile.roleDescription,
        visibility: "private",
        instructions: profile.instructions,
      });
    } catch (error) {
      report.errors.push(
        `instructions ${profile.id}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
  report.created = created;
  report.differential.byType = differentialFor(created);
  return report;
}

export function renderReport(report: ImportReport): string {
  const lines = [
    `# Importação OpenBot → Turno`,
    "",
    `Modo: **${report.dryRun ? "dry-run" : "apply"}**`,
    "",
    "## Prévia por agente",
    "",
    "| Agente | Instruções | Memórias | Skills | Rotinas | Conversas | Mensagens | Avatar | Modelo | Conta |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- | --- |",
    ...report.perAgent.map(
      (agent) =>
        `| ${agent.name} (\`${agent.id}\`) | ${agent.instructionsCharacters}${
          agent.instructionsTruncated ? " (cortado)" : ""
        } | ${agent.memories} | ${agent.skills} | ${agent.routines} | ${
          agent.historyConversations
        } | ${agent.historyMessages} | ${agent.avatar ? "sim" : "não"} | ${
          agent.model ?? "—"
        } | ${agent.awaitingAccount ? "aguardando conta" : "ok"} |`,
    ),
    "",
    "## Reconecte estas contas no Turno",
    "",
    ...(report.accounts.length
      ? [
          "| Provedor | Rótulo | Situação | Agentes |",
          "| --- | --- | --- | --- |",
          ...report.accounts.map(
            (account) =>
              `| ${account.provider} | ${account.label} | ${
                account.connected ? "conectada" : "reconectar"
              } | ${account.agents.join(", ") || "—"} |`,
          ),
          "",
          `- [Abrir Contas de IA](${report.accounts[0]?.link ?? ACCOUNTS_LINK})`,
        ]
      : ["- nenhuma conta de IA encontrada no OpenBot."]),
    "",
    "## Diferencial",
    "",
    "| Tipo | OpenBot | Turno | Pulado |",
    "| --- | ---: | ---: | ---: |",
    ...report.differential.byType.map(
      (row) =>
        `| ${row.type} | ${row.source} | ${row.created} | ${row.skipped} |`,
    ),
    "",
    "## Diferenças aprovadas",
    "",
    ...report.approvedDifferences.map((line) => `- ${line}`),
    "",
    "## Pulados",
    "",
    ...(report.skipped.length
      ? report.skipped.map(
          (item) =>
            `- **${item.kind}** \`${item.id}\` (${item.label}): ${item.reason}`,
        )
      : ["- nenhum"]),
    ...(report.errors.length
      ? ["", "## Erros", "", ...report.errors.map((error) => `- ${error}`)]
      : []),
    "",
  ];
  return lines.join("\n");
}

function argument(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index < 0 ? undefined : process.argv[index + 1];
}

if (import.meta.main) {
  const source = argument("--source");
  const databaseUrl = argument("--database") ?? process.env.DATABASE_URL;
  const owner = argument("--owner");
  if (!source || !databaseUrl || !owner) {
    console.error(
      "usage: bun server/scripts/import-openbot.ts --source <dir> --database <url> --owner <id|email> [--only-agent <id>] [--apply] [--report <file>]",
    );
    process.exit(2);
  }
  const database = createDatabase(databaseUrl, { timeouts: false });
  try {
    const [user] = await database
      .select({ id: users.id, email: users.email })
      .from(users)
      .where(
        owner.includes("@")
          ? eq(users.email, owner.trim().toLowerCase())
          : eq(users.id, owner),
      )
      .limit(1);
    if (!user) throw new Error(`owner not found: ${owner}`);
    const report = await runImport({
      source,
      database,
      actor: { id: user.id, role: "admin" },
      apply: process.argv.includes("--apply"),
      onlyAgent: argument("--only-agent"),
    });
    const rendered = renderReport(report);
    const reportPath = argument("--report");
    if (reportPath) await Bun.write(reportPath, rendered);
    console.log(rendered);
    if (report.errors.length > 0) process.exitCode = 1;
  } finally {
    await database.$client.close();
  }
}
