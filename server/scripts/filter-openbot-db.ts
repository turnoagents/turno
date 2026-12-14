#!/usr/bin/env bun
/**
 * Build the small OpenBot database the importer actually reads.
 *
 * WHY A NEW DATABASE, NOT THE ORIGINAL. The original carries orchestration events, activities and
 * tool output the importer never looks at; those tables contain pasted keys and tool output in JSON.
 * This copy keeps only the tables and the columns consumed below, and the last N days of
 * conversations, so a credential in a table the importer does not read never leaves the Mac.
 *
 * WHERE THE LIST COMES FROM (`server/scripts/import-openbot.ts`, at the time of writing):
 * - `readTable` (363-376) selects the agent, memory, selection, routine and trigger tables; the
 *   `pick` names in `readSource` (742-850) are the only columns consumed.
 * - `readConversations` (527-590) selects the thread and message columns; `conversationMessage`
 *   (413-447) reads `author`, `status`, `item_type`, `ordinal` and `message_json`.
 * - `attachmentCount` (491-510) reads `owner_kind` and `owner_id` only.
 * - `readAccounts` (605-670) reads `provider` and one label column; `readColumn` (389-403) reads
 *   `provider` from the provider-session and usage tables.
 *
 * The conversation window is the last message inside the last N days; the conversation enters
 * whole. Older conversations do not leave the Mac.
 *
 * Usage:
 *   bun server/scripts/filter-openbot-db.ts --source <openbot.db> --out <new.db> \
 *     [--history-days 90] [--now <ISO>] [--metrics <file>]
 */
import { Database } from "bun:sqlite";
import { statSync, writeFileSync } from "node:fs";

function argument(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index < 0 ? undefined : process.argv[index + 1];
}

const source = argument("--source");
const out = argument("--out");
const historyDaysRaw = argument("--history-days") ?? "90";
const nowRaw = argument("--now");
const metricsPath = argument("--metrics");
if (!source || !out) {
  console.error(
    "usage: bun server/scripts/filter-openbot-db.ts --source <openbot.db> --out <new.db> [--history-days 90] [--now ISO] [--metrics file]",
  );
  process.exit(2);
}
const historyDays = Number(historyDaysRaw);
if (!Number.isInteger(historyDays) || historyDays < 1 || historyDays > 3650) {
  console.error("--history-days must be an integer from 1 to 3650");
  process.exit(2);
}
const now = nowRaw ? new Date(nowRaw) : new Date();
if (Number.isNaN(now.getTime())) {
  console.error("--now must be an ISO date");
  process.exit(2);
}
const cutoff = new Date(now.getTime() - historyDays * 24 * 60 * 60 * 1000);
const cutoffIso = cutoff.toISOString();
const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;
const sourceBytes = statSync(source).size;

const dest = new Database(out, { create: true, readwrite: true });
dest.exec("PRAGMA journal_mode = DELETE");
dest.exec(`ATTACH DATABASE '${source.replaceAll("'", "''")}' AS src`);

function hasTable(name: string): boolean {
  return (
    dest
      .query(
        "SELECT 1 AS present FROM src.sqlite_master WHERE type = 'table' AND name = ?",
      )
      .get(name) !== null
  );
}

function columns(name: string): Set<string> {
  return new Set(
    dest
      .query(`PRAGMA src.table_info(${quote(name)})`)
      .all()
      .map((row) => (row as { name?: unknown }).name)
      .filter((name): name is string => typeof name === "string"),
  );
}

function copyTable(
  name: string,
  allowed: readonly string[],
  required: readonly string[] = [],
  requiredAny: readonly string[] = [],
): number {
  if (!hasTable(name)) return 0;
  const available = columns(name);
  if (required.some((column) => !available.has(column))) return 0;
  if (
    requiredAny.length > 0 &&
    !requiredAny.some((column) => available.has(column))
  )
    return 0;
  const selected = allowed.filter((column) => available.has(column));
  if (selected.length === 0) return 0;
  dest.exec(
    `CREATE TABLE ${quote(name)} AS SELECT ${selected
      .map(quote)
      .join(", ")} FROM src.${quote(name)}`,
  );
  return 1;
}

/**
 * `projection_agents` is the one table whose key has three spellings across OpenBot releases.
 * Normalize it to `id`, which is what the wrapper lists and what the importer picks first.
 */
function copyAgents(): number {
  if (!hasTable("projection_agents")) return 0;
  const available = columns("projection_agents");
  const key = ["id", "agent_id", "agentId"].find((column) =>
    available.has(column),
  );
  const json = ["agent_json", "agentJson", "json"].find((column) =>
    available.has(column),
  );
  if (!key || !json) return 0;
  dest.exec(
    `CREATE TABLE "projection_agents" AS SELECT ${quote(key)} AS "id", ${quote(json)} AS "agent_json" FROM src."projection_agents"`,
  );
  return 1;
}

const tables: Array<{
  name: string;
  columns: readonly string[];
  required?: readonly string[];
  requiredAny?: readonly string[];
}> = [
  {
    name: "projection_agent_memories",
    columns: [
      "id",
      "memory_id",
      "memoryId",
      "agent_id",
      "agentId",
      "text",
      "content",
      "origin",
      "site",
      "source",
      "created_at",
      "createdAt",
    ],
    requiredAny: ["id", "memory_id", "memoryId"],
  },
  {
    name: "agent_memory_selections",
    columns: ["memory_id", "memoryId", "inclusion", "selection"],
    requiredAny: ["memory_id", "memoryId"],
  },
  {
    name: "projection_agent_routines",
    columns: [
      "id",
      "routine_id",
      "routineId",
      "agent_id",
      "agentId",
      "name",
      "title",
      "instruction",
      "prompt",
      "active",
      "enabled",
      "timezone",
      "schedule",
      "schedule_json",
    ],
    requiredAny: ["id", "routine_id", "routineId"],
  },
  {
    name: "projection_routine_triggers",
    columns: ["routine_id", "routineId", "schedule_json", "schedule"],
    requiredAny: ["routine_id", "routineId"],
  },
  {
    name: "projection_model_accounts",
    columns: ["provider", "label", "name", "title"],
    required: ["provider"],
  },
  {
    name: "model_accounts",
    columns: ["provider", "label", "name", "title"],
    required: ["provider"],
  },
  {
    name: "projection_accounts",
    columns: ["provider", "label", "name", "title"],
    required: ["provider"],
  },
  {
    name: "projection_provider_sessions",
    columns: ["provider"],
    required: ["provider"],
  },
  {
    name: "agent_usage_records",
    columns: ["provider"],
    required: ["provider"],
  },
  {
    name: "projection_attachments",
    columns: ["owner_kind", "owner_id"],
    required: ["owner_kind", "owner_id"],
  },
];
copyAgents();
for (const table of tables)
  copyTable(
    table.name,
    table.columns,
    table.required ?? [],
    table.requiredAny ?? [],
  );

const threadColumns = [
  "thread_id",
  "agent_id",
  "title",
  "created_at",
  "updated_at",
];
const messageColumns = [
  "message_id",
  "thread_id",
  "author",
  "status",
  "item_type",
  "created_at",
  "ordinal",
  "message_json",
];
let conversationsIncluded = 0;
let conversationsExcluded = 0;
let messagesIncluded = 0;
let messagesExcluded = 0;
if (hasTable("projection_threads")) {
  const threadsAvailable = columns("projection_threads");
  const messagesAvailable = hasTable("projection_thread_messages")
    ? columns("projection_thread_messages")
    : new Set<string>();
  const threadsOk = threadColumns
    .slice(0, 2)
    .every((column) => threadsAvailable.has(column));
  const messagesOk =
    messagesAvailable.has("thread_id") &&
    messagesAvailable.has("created_at") &&
    messagesAvailable.has("message_id");
  if (threadsOk) {
    if (messagesOk) {
      dest.exec(
        `CREATE TEMP TABLE eligible_threads AS
         SELECT t.thread_id AS thread_id
         FROM src."projection_threads" t
         JOIN (
           SELECT "thread_id", max(datetime("created_at")) AS last_at
           FROM src."projection_thread_messages"
           GROUP BY "thread_id"
         ) m ON m."thread_id" = t."thread_id"
         WHERE m.last_at IS NOT NULL AND m.last_at >= datetime('${cutoffIso}')`,
      );
    } else {
      dest.exec("CREATE TEMP TABLE eligible_threads (thread_id TEXT)");
    }
    const selectedThreads = threadColumns.filter((column) =>
      threadsAvailable.has(column),
    );
    dest.exec(
      `CREATE TABLE "projection_threads" AS
       SELECT ${selectedThreads.map(quote).join(", ")}
       FROM src."projection_threads"
       WHERE "thread_id" IN (SELECT thread_id FROM eligible_threads)`,
    );
    if (messagesOk) {
      const selectedMessages = messageColumns.filter((column) =>
        messagesAvailable.has(column),
      );
      dest.exec(
        `CREATE TABLE "projection_thread_messages" AS
         SELECT ${selectedMessages.map(quote).join(", ")}
         FROM src."projection_thread_messages"
         WHERE "thread_id" IN (SELECT thread_id FROM eligible_threads)`,
      );
    }
    const sourceConversations =
      messagesOk && hasTable("projection_thread_messages")
        ? Number(
            (
              dest
                .query(
                  `SELECT count(*) AS n FROM src."projection_threads" t
                   WHERE EXISTS (
                     SELECT 1 FROM src."projection_thread_messages" m
                     WHERE m."thread_id" = t."thread_id"
                   )`,
                )
                .get() as { n?: number } | null
            )?.n ?? 0,
          )
        : 0;
    const includedConversations =
      messagesOk && hasTable("projection_thread_messages")
        ? Number(
            (
              dest
                .query(
                  `SELECT count(*) AS n FROM "projection_threads" t
                   WHERE EXISTS (
                     SELECT 1 FROM "projection_thread_messages" m
                     WHERE m."thread_id" = t."thread_id"
                   )`,
                )
                .get() as { n?: number } | null
            )?.n ?? 0,
          )
        : 0;
    const sourceMessages =
      messagesOk && hasTable("projection_thread_messages")
        ? Number(
            (
              dest
                .query(
                  `SELECT count(*) AS n FROM src."projection_thread_messages"`,
                )
                .get() as { n?: number } | null
            )?.n ?? 0,
          )
        : 0;
    messagesIncluded = messagesOk
      ? Number(
          (
            dest
              .query(`SELECT count(*) AS n FROM "projection_thread_messages"`)
              .get() as { n?: number } | null
          )?.n ?? 0,
        )
      : 0;
    conversationsIncluded = includedConversations;
    conversationsExcluded = Math.max(
      0,
      sourceConversations - includedConversations,
    );
    messagesExcluded = Math.max(0, sourceMessages - messagesIncluded);
  }
}

dest.exec("VACUUM");
dest.exec("DETACH DATABASE src");
dest.close();

const filteredBytes = statSync(out).size;
const metrics = [
  `history_days=${historyDays}`,
  `cutoff=${cutoffIso}`,
  `source_bytes=${sourceBytes}`,
  `filtered_bytes=${filteredBytes}`,
];
const reopened = new Database(out, { readonly: true });
const tableCount = (table: string) => {
  if (
    reopened
      .query(
        "SELECT 1 AS present FROM sqlite_master WHERE type='table' AND name = ?",
      )
      .get(table) === null
  )
    return 0;
  return Number(
    (
      reopened.query(`SELECT count(*) AS n FROM ${quote(table)}`).get() as {
        n?: number;
      } | null
    )?.n ?? 0,
  );
};
metrics.push(`agents=${tableCount("projection_agents")}`);
metrics.push(`memories=${tableCount("projection_agent_memories")}`);
metrics.push(`routines=${tableCount("projection_agent_routines")}`);
metrics.push(`conversations_included=${conversationsIncluded}`);
metrics.push(`conversations_excluded=${conversationsExcluded}`);
metrics.push(`messages_included=${messagesIncluded}`);
metrics.push(`messages_excluded=${messagesExcluded}`);
reopened.close();
if (metricsPath) writeFileSync(metricsPath, `${metrics.join("\n")}\n`);
console.log(metrics.join("\n"));
