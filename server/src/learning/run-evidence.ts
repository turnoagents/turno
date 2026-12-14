/**
 * The one place a learning pass reads a run's events (§ LEARN-LOOP, #115).
 *
 * WHY A SINGLE READER WITH A CLOSED OUTPUT. `local_thread_run.events` holds the whole AG-UI stream of
 * a run, and parts of it are the most sensitive data this product stores: the message text, the
 * arguments a tool was called with, what the tool returned. A distillation needs none of that — it
 * needs *which tool ran, whether it answered, and whether the run failed*. So this module projects the
 * events onto {@link RunEvidence}, which has no field able to hold content, and it never returns the
 * events themselves. Every consumer goes through here, so "the distiller does not read text" is one
 * rule in one file rather than a promise repeated in each pass.
 *
 * WHAT THE PROTOCOL DOES NOT GIVE US, stated because the design depends on it: AG-UI has no per-tool
 * success field. `TOOL_CALL_RESULT` says a call was ANSWERED, and its `content` is the tool's output —
 * reading it to guess at success would mean reading content, which is exactly what this file exists to
 * avoid. So `answered` is the tool-level fact, and `failed` is the run-level one (`RUN_ERROR`). The
 * honest pair is "the tool answered" plus "the run finished", not "the tool succeeded".
 *
 * ADAPTED FROM the AG-UI event contract OpenAI/CopilotKit publish (MIT); only the field names are
 * taken from it, and the projection below is ours.
 */
import { sql } from "drizzle-orm";
import type { Database } from "../db/client";

/** How a tool name is allowed to look. Anything else is dropped, never passed through. */
const TOOL_NAME = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/;

/** One tool call in a run, with no arguments and no result. */
export type RunEvidenceTool = {
  toolCallId: string;
  /** The tool's name, or `null` when the provider never named it in an event. */
  name: string | null;
  /**
   * A result came back for this call. Not "it succeeded": see the note at the top of the file. The
   * result's content is never read.
   */
  answered: boolean;
};

/** Everything a learning pass may know about a run. No field can hold text. */
export type RunEvidence = {
  runId: string;
  threadId: string;
  agentId: string;
  createdAt: Date;
  /** The run ended in `RUN_ERROR`. */
  failed: boolean;
  /** Distinct tool names, sorted, each one matching {@link TOOL_NAME}. */
  toolNames: string[];
  tools: RunEvidenceTool[];
};

/** A run row as this module needs it: the event array and nothing else that could hold content. */
type EventRow = {
  run_id: string;
  thread_id: string;
  agent_id: string;
  created_at: Date;
  events: unknown;
};

/** The event types the projection understands. Anything else is ignored rather than inspected. */
const TOOL_START = "TOOL_CALL_START";
const TOOL_CHUNK = "TOOL_CALL_CHUNK";
const TOOL_RESULT = "TOOL_CALL_RESULT";
const RUN_ERROR = "RUN_ERROR";

/** A `toolCallName` that is a plausible tool name, or `null`. Never the raw value. */
function toolName(value: unknown): string | null {
  return typeof value === "string" && TOOL_NAME.test(value) ? value : null;
}

function toolCallId(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 && value.length <= 200
    ? value
    : null;
}

/**
 * Project one run's events onto {@link RunEvidence}.
 *
 * It reads four fields in total — `type`, `toolCallId`, `toolCallName` and `name` — and copies none
 * of the payload. A provider that puts a sentence in `toolCallName` gets `null`, not the sentence.
 */
export function projectRun(input: {
  runId: string;
  threadId: string;
  agentId: string;
  createdAt: Date;
  events: unknown[];
}): RunEvidence {
  const order: string[] = [];
  const calls = new Map<string, RunEvidenceTool>();
  const answered = new Set<string>();
  let failed = false;

  const open = (id: string, name: string | null): void => {
    const existing = calls.get(id);
    // A chunk may open the call and a later START name it; the name, once known, is kept.
    if (existing) {
      if (existing.name === null && name !== null) existing.name = name;
      return;
    }
    calls.set(id, { toolCallId: id, name, answered: false });
    order.push(id);
  };

  for (const event of input.events) {
    if (!event || typeof event !== "object") continue;
    const record = event as Record<string, unknown>;
    const type = record.type;
    if (type === RUN_ERROR) {
      failed = true;
      continue;
    }
    if (type === TOOL_START || type === TOOL_CHUNK) {
      const id = toolCallId(record.toolCallId);
      // A CHUNK may continue an open call without an id; that continuation names nothing new.
      if (id) open(id, toolName(record.toolCallName));
      continue;
    }
    if (type === TOOL_RESULT) {
      const id = toolCallId(record.toolCallId);
      // `content` and `messageId` are deliberately not read: the fact is that a result exists.
      if (id) answered.add(id);
    }
  }

  const tools = order.map((id) => {
    const call = calls.get(id) as RunEvidenceTool;
    return { ...call, answered: answered.has(id) || call.answered };
  });
  const names = [
    ...new Set(
      tools.map((tool) => tool.name).filter((n): n is string => n !== null),
    ),
  ].sort();

  return {
    runId: input.runId,
    threadId: input.threadId,
    agentId: input.agentId,
    createdAt: input.createdAt,
    failed,
    toolNames: names,
    tools,
  };
}

/**
 * The most recent finished run of a conversation, or `null`.
 *
 * WHY THIS EXISTS. An approval row carries its run; a skill revision and a routine carry only the
 * conversation. A signal must point at the events that show what the Bot did, so the two gestures
 * that lack a run resolve it here — from the journal the runner already writes — and a gesture with
 * no run at all is not recorded, because a row pointing at nothing teaches nothing.
 *
 * `status <> 'running'` because a turn in flight has no finished events to teach from yet.
 */
export async function latestRunOf(
  database: Database,
  threadId: string,
): Promise<string | null> {
  if (!threadId) return null;
  const rows = await database.execute(sql`
    SELECT run_id FROM local_thread_run
    WHERE thread_id = ${threadId} AND status <> 'running'
    ORDER BY created_at DESC
    LIMIT 1
  `);
  const list = (rows as unknown as Array<{ run_id: string }>) ?? [];
  return list[0]?.run_id ?? null;
}

/**
 * Runs of one Bot for one person since a moment, already projected.
 *
 * Scoped by the conversation's owner, not by the caller's claim: `local_thread.user_id` is the person
 * the runner wrote, and `local_thread_run.agent_id` is the Bot. A deleted conversation is skipped, so
 * what a person deleted is not read back by a later pass.
 */
export async function readRunEvidence(
  database: Database,
  input: {
    ownerUserId: string;
    agentId: string;
    since: Date | null;
    limit?: number;
  },
): Promise<RunEvidence[]> {
  const rows = await database.execute(sql`
    SELECT r.run_id, r.thread_id, r.agent_id, r.created_at, r.events
    FROM local_thread_run r
    JOIN local_thread t ON t.id = r.thread_id
    WHERE t.user_id = ${input.ownerUserId}
      AND r.agent_id = ${input.agentId}
      AND t.deleted_at IS NULL
      AND r.status <> 'running'
      ${input.since ? sql`AND r.created_at > ${input.since.toISOString()}` : sql``}
    ORDER BY r.created_at ASC
    LIMIT ${Math.min(Math.max(input.limit ?? 500, 1), 2000)}
  `);
  const list = (rows as unknown as EventRow[]) ?? [];
  return list.map((row) =>
    projectRun({
      runId: row.run_id,
      threadId: row.thread_id,
      agentId: row.agent_id,
      createdAt: new Date(row.created_at),
      // The driver hands `jsonb` back as an array; anything else is treated as no events.
      events: Array.isArray(row.events) ? row.events : [],
    }),
  );
}
