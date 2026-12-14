import { createHash, randomUUID } from "node:crypto";
import {
  and,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  not,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import type { Database } from "../db/client";
import {
  memoryConsolidationRuns,
  memoryMerges,
  memorySources,
  personalMemories,
} from "../db/schema/memory";
import {
  isWithinQuietHours,
  type MemoryConsolidationConfig,
  planAgentConsolidation,
  validateConsolidationConfig,
} from "./consolidation";
import { lockDefaults, recordOptOut, sourceServerId } from "./defaults";
import type {
  IntelligenceMemory,
  IntelligenceMemoryRecord,
} from "./intelligence";
import {
  broadTsQueryText,
  findSimilarMemoryToMerge,
  strictTsQueryText,
} from "./search";
import {
  type FormedMemoryInput,
  formedMemorySchema,
  type ImportedMemory,
  MemoryNotFoundError,
  type MemoryRecord,
  MemoryRefusedError,
  MemoryUnavailableError,
  parseMemoryInput,
  parseMemoryPatch,
  parseMemorySourceInput,
} from "./types";

type MemoryExecutor =
  | Database
  | Parameters<Parameters<Database["transaction"]>[0]>[0];

/**
 * The id a memory gets in OpenBot when only Intelligence holds it. Prefixed so the routes can tell
 * it from an OpenBot row id without a lookup, and so it can never collide with one.
 */
const INTELLIGENCE_ID_PREFIX = "intelligence:";
const INTELLIGENCE_PROVENANCE = "OpenBot memory";
/**
 * What one person may keep, and what one Bot may keep for them. Near the line the screen warns;
 * nothing is ever deleted for them, and an account already above a line may keep every row it has.
 *
 * The defaults are read once, when the store is built, and `OPENBOT_MEMORY_LIMIT` /
 * `OPENBOT_MEMORY_AGENT_LIMIT` override them. Both live here so there is one place to change.
 */
export const MEMORY_LIMIT = 2000;
export const MEMORY_AGENT_LIMIT = 250;

/**
 * A positive whole number from the environment, or the default. An invalid value is logged and
 * ignored rather than turning a typo into a lockout or an unlimited store.
 */
function configuredLimit(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    console.error(
      JSON.stringify({
        type: "memory-limit-invalid",
        variable: name,
        value: raw,
        fallback,
      }),
    );
    return fallback;
  }
  return value;
}

const digestOf = (content: string) =>
  createHash("sha256").update(content).digest("hex");

/**
 * What Intelligence should hold: a live, switched-on memory the person has accepted.
 *
 * A Bot-formed or imported memory waits for the person's review before it leaves OpenBot, and a
 * paused or forgotten one is retired from Intelligence, because Intelligence has no field for
 * "paused" and anything else reading the person's Intelligence memory would otherwise see it.
 */
// Parenthesised: drizzle's `not()` does not wrap a raw fragment, so without them `not(mirrorEligible)`
// negated only its first clause.
const mirrorEligible = sql`(${personalMemories.deletedAt} IS NULL AND ${personalMemories.enabled} AND ${personalMemories.reviewState} IN ('confirmed', 'edited') AND ${personalMemories.content} <> '')`;
const contentDigest = sql`encode(sha256(convert_to(${personalMemories.content}, 'UTF8')), 'hex')`;

type MemoryRow = typeof personalMemories.$inferSelect;
const isMirrorEligible = (row: MemoryRow) =>
  row.deletedAt === null &&
  row.enabled &&
  (row.reviewState === "confirmed" || row.reviewState === "edited") &&
  row.content !== "";

function fromIntelligence(
  ownerUserId: string,
  memory: IntelligenceMemoryRecord,
): MemoryRecord {
  const now = new Date();
  return {
    id: `${INTELLIGENCE_ID_PREFIX}${memory.id}`,
    ownerUserId,
    content: memory.content,
    provenance: INTELLIGENCE_PROVENANCE,
    essential: false,
    enabled: true,
    reviewState: "confirmed",
    formedBy: "intelligence",
    formedByAgentId: null,
    sourceId: null,
    externalId: null,
    importDigest: null,
    sourceApp: INTELLIGENCE_PROVENANCE,
    sourceRef: null,
    sourceLink: null,
    observedAt: null,
    deletedAt: null,
    intelligenceMemoryId: memory.id,
    intelligenceDigest: null,
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * A person's memory: CopilotKit Intelligence when this deployment is entitled to it, OpenBot's own
 * tables when it is not.
 *
 * When Intelligence memory is available, it holds the content and does the recall, and every memory
 * the person has accepted is mirrored there. The OpenBot row stays as the record of what Intelligence
 * has no field for: where a memory came from, whether it is reviewed or paused, which Bot formed it
 * and which source it was imported from. Those decide which Bot may see a memory, so every rule a
 * Bot's recall obeys is still applied here, over the rows, before anything Intelligence returns
 * reaches a Bot. Memories Intelligence holds for the person that no row describes (formed by another
 * app on the project, or by Intelligence) are read back as the person's own, the way a memory the
 * person wrote is.
 *
 * Without Intelligence memory, nothing here calls the platform, and the store behaves exactly as it
 * did before: the tables are the whole store. Losing Intelligence mid-flight (a lapsed licence, an
 * outage) falls back to the tables rather than failing; a memory that lives only in Intelligence is
 * the one thing the tables cannot stand in for, and editing or forgetting one then answers 503.
 */
export function createMemoryStore(
  database: Database,
  options: {
    intelligence?: IntelligenceMemory;
    /**
     * Whether an observed memory waits for review. Read per write, so an administrator's change
     * applies to the next one without a restart. Off (the default) writes at once, as the products
     * people already use do; the person can undo it from the conversation and review it later.
     */
    requiresApproval?: () => boolean;
    /** Read once at construction; a test lowers them rather than creating thousands of rows. */
    limit?: number;
    agentLimit?: number;
    /**
     * Masks a saved secret before it becomes a second copy in memory (#725). The Bot that formed a
     * memory is passed when it is known; a person-authored memory sees only person-wide values.
     */
    redactText?: (input: {
      ownerUserId: string;
      agentId: string | null;
      text: string;
    }) => Promise<string>;
  } = {},
) {
  const { intelligence } = options;
  const redactText = options.redactText ?? (async (input) => input.text);
  const limit =
    options.limit ?? configuredLimit("OPENBOT_MEMORY_LIMIT", MEMORY_LIMIT);
  const agentLimit =
    options.agentLimit ??
    configuredLimit("OPENBOT_MEMORY_AGENT_LIMIT", MEMORY_AGENT_LIMIT);
  /** One mirror pass per person at a time in this process, so two writes cannot both create. */
  const mirroring = new Map<string, Promise<unknown>>();

  const getSource = async (ownerUserId: string, id: string) => {
    const [row] = await database
      .select()
      .from(memorySources)
      .where(
        and(
          eq(memorySources.id, id),
          eq(memorySources.ownerUserId, ownerUserId),
        ),
      );
    if (!row) throw new MemoryNotFoundError();
    return row;
  };

  /** Whether another live row of this person's points at the same Intelligence memory. */
  async function linkIsShared(row: MemoryRow): Promise<boolean> {
    if (!row.intelligenceMemoryId) return false;
    const [other] = await database
      .select({ id: personalMemories.id })
      .from(personalMemories)
      .where(
        and(
          eq(personalMemories.ownerUserId, row.ownerUserId),
          eq(personalMemories.intelligenceMemoryId, row.intelligenceMemoryId),
          ne(personalMemories.id, row.id),
          isNull(personalMemories.deletedAt),
        ),
      )
      .limit(1);
    return other !== undefined;
  }

  /** Bring one row's Intelligence copy in line with it. Leaves the row as it was on any failure. */
  async function mirrorRow(memory: IntelligenceMemory, row: MemoryRow) {
    const owner = row.ownerUserId;
    if (isMirrorEligible(row)) {
      const digest = digestOf(row.content);
      let id: string | undefined;
      if (!row.intelligenceMemoryId) {
        id = await memory.create(owner, row.content);
      } else if (await linkIsShared(row)) {
        // Intelligence merged two of this person's memories into one. Superseding it would retire
        // the other row's copy too, so this row gets a memory of its own instead.
        id = await memory.create(owner, row.content);
      } else {
        const result = await memory.supersede(
          owner,
          row.intelligenceMemoryId,
          row.content,
        );
        id =
          result === "gone" ? await memory.create(owner, row.content) : result;
      }
      if (!id) return;
      await database
        .update(personalMemories)
        .set({ intelligenceMemoryId: id, intelligenceDigest: digest })
        .where(eq(personalMemories.id, row.id));
      return;
    }
    if (!row.intelligenceMemoryId) return;
    const retired =
      (await linkIsShared(row)) ||
      (await memory.remove(owner, row.intelligenceMemoryId));
    if (!retired) return;
    await database
      .update(personalMemories)
      .set({ intelligenceMemoryId: null, intelligenceDigest: null })
      .where(eq(personalMemories.id, row.id));
  }

  /** Rows whose Intelligence copy is missing, stale, or should no longer exist. */
  const outOfStep = or(
    and(
      mirrorEligible,
      or(
        isNull(personalMemories.intelligenceMemoryId),
        sql`${personalMemories.intelligenceDigest} IS DISTINCT FROM ${contentDigest}`,
      ),
    ),
    and(not(mirrorEligible), isNotNull(personalMemories.intelligenceMemoryId)),
  ) as SQL;

  /**
   * Mirror this person's out-of-step rows (or only `rowId`). Serialised per person in this process;
   * across replicas, a race creates at most a near-duplicate, which Intelligence absorbs into the
   * existing memory and answers with its id. Never throws: a failure leaves the row out of step, and
   * the next pass picks it up.
   */
  async function mirror(ownerUserId: string, rowId?: string, limit = 50) {
    if (!intelligence) return 0;
    const memory = intelligence;
    const previous = mirroring.get(ownerUserId) ?? Promise.resolve();
    const run = previous
      .catch(() => {})
      .then(async () => {
        if (!(await memory.available())) return 0;
        const rows = await database
          .select()
          .from(personalMemories)
          .where(
            and(
              eq(personalMemories.ownerUserId, ownerUserId),
              rowId ? eq(personalMemories.id, rowId) : undefined,
              outOfStep,
            ),
          )
          .limit(limit);
        for (const row of rows) {
          try {
            await mirrorRow(memory, row);
          } catch (error) {
            console.error(
              JSON.stringify({
                type: "memory-mirror-error",
                error: error instanceof Error ? error.name : "UnknownError",
                context: { memoryId: row.id },
                timestamp: new Date().toISOString(),
              }),
            );
          }
        }
        return rows.length;
      });
    mirroring.set(ownerUserId, run);
    try {
      return await run;
    } finally {
      if (mirroring.get(ownerUserId) === run) mirroring.delete(ownerUserId);
    }
  }

  /** Every Intelligence id this person's rows point at, forgotten rows included. */
  async function linkedIds(ownerUserId: string) {
    const rows = await database
      .select({
        id: personalMemories.id,
        intelligenceMemoryId: personalMemories.intelligenceMemoryId,
      })
      .from(personalMemories)
      .where(
        and(
          eq(personalMemories.ownerUserId, ownerUserId),
          isNotNull(personalMemories.intelligenceMemoryId),
        ),
      );
    return new Set(rows.map((row) => row.intelligenceMemoryId as string));
  }

  /** The person's Intelligence memories that no OpenBot row describes. */
  async function intelligenceOnly(
    ownerUserId: string,
    memories: IntelligenceMemoryRecord[],
  ): Promise<MemoryRecord[]> {
    if (!memories.length) return [];
    const linked = await linkedIds(ownerUserId);
    return memories
      .filter((memory) => !linked.has(memory.id))
      .map((memory) => fromIntelligence(ownerUserId, memory));
  }

  /**
   * The rows a Bot may recall, every filter in the query. Bot-formed memories go only to the Bot that
   * formed them, and only while it still holds their source app; imported ones only through a source
   * this Bot may use; the person's own to every Bot of theirs.
   */
  function eligibleRows(
    ownerUserId: string,
    eligibleSourceIds: string[],
    formed: { botId: string; heldServerIds: ReadonlySet<string> } | undefined,
    narrow: {
      term?: string;
      substringFallback?: boolean;
      intelligenceIds?: string[];
      essential?: boolean;
      limit?: number;
    },
  ) {
    const held = [...(formed?.heldServerIds ?? [])];
    const formedByThisBot = formed
      ? and(
          eq(personalMemories.formedBy, "bot"),
          eq(personalMemories.formedByAgentId, formed.botId),
          or(
            isNull(personalMemories.sourceRef),
            held.length > 0
              ? inArray(
                  sql<string>`split_part(${personalMemories.sourceRef}, '/', 1)`,
                  held,
                )
              : sql`false`,
          ),
        )
      : undefined;
    const personOrSource = and(
      sql`${personalMemories.formedBy} <> 'bot'`,
      or(
        isNull(personalMemories.sourceId),
        eligibleSourceIds.length > 0
          ? inArray(personalMemories.sourceId, eligibleSourceIds)
          : sql`false`,
      ),
    );
    const rawTerm = (narrow.term ?? "").replaceAll("\u0000", " ").trim();
    const useSubstring = Boolean(rawTerm && narrow.substringFallback);
    const term = rawTerm && !useSubstring ? strictTsQueryText(rawTerm) : "";
    const broadTerm = rawTerm && !useSubstring ? broadTsQueryText(rawTerm) : "";
    const strictQuery = term
      ? sql`(
          websearch_to_tsquery('portuguese'::regconfig, openbot_unaccent(${term})) ||
          websearch_to_tsquery('english'::regconfig, openbot_unaccent(${term}))
        )`
      : undefined;
    const broadQuery = broadTerm
      ? sql`(
          websearch_to_tsquery('portuguese'::regconfig, openbot_unaccent(${broadTerm})) ||
          websearch_to_tsquery('english'::regconfig, openbot_unaccent(${broadTerm}))
        )`
      : undefined;
    const matchQuery =
      strictQuery && broadQuery
        ? sql`(${strictQuery} || ${broadQuery})`
        : undefined;
    const rankExpr =
      strictQuery && broadQuery
        ? sql`(
            coalesce(ts_rank_cd(${personalMemories.tsv}, ${strictQuery}), 0) * 2 +
            coalesce(ts_rank_cd(${personalMemories.tsv}, ${broadQuery}), 0)
          )`
        : undefined;
    const rowLimit = narrow.limit ?? (narrow.essential ? 250 : 40);
    return database
      .select()
      .from(personalMemories)
      .where(
        and(
          eq(personalMemories.ownerUserId, ownerUserId),
          eq(personalMemories.enabled, true),
          isNull(personalMemories.deletedAt),
          isNull(personalMemories.supersededAt),
          formedByThisBot
            ? or(formedByThisBot, personOrSource)
            : personOrSource,
          narrow.essential !== undefined
            ? eq(personalMemories.essential, narrow.essential)
            : undefined,
          useSubstring
            ? sql`strpos(lower(openbot_unaccent(${personalMemories.content})), lower(openbot_unaccent(${rawTerm}))) > 0`
            : matchQuery
              ? sql`${personalMemories.tsv} @@ ${matchQuery}`
              : undefined,
          narrow.intelligenceIds
            ? narrow.intelligenceIds.length > 0
              ? inArray(
                  personalMemories.intelligenceMemoryId,
                  narrow.intelligenceIds,
                )
              : sql`false`
            : undefined,
        ),
      )
      .orderBy(
        ...(rankExpr ? [sql`${rankExpr} desc`] : []),
        desc(personalMemories.updatedAt),
      )
      .limit(rowLimit);
  }

  async function liveCount(
    ownerUserId: string,
    executor: MemoryExecutor = database,
  ): Promise<number> {
    const [row] = await executor
      .select({ count: sql<number>`count(*)::int` })
      .from(personalMemories)
      .where(
        and(
          eq(personalMemories.ownerUserId, ownerUserId),
          isNull(personalMemories.deletedAt),
          isNull(personalMemories.supersededAt),
        ),
      );
    return row?.count ?? 0;
  }

  /** What one Bot formed for this person. A person's own memory has no agent and counts only above. */
  async function agentLiveCount(
    ownerUserId: string,
    agentId: string,
    executor: MemoryExecutor = database,
  ): Promise<number> {
    const [row] = await executor
      .select({ count: sql<number>`count(*)::int` })
      .from(personalMemories)
      .where(
        and(
          eq(personalMemories.ownerUserId, ownerUserId),
          eq(personalMemories.formedBy, "bot"),
          eq(personalMemories.formedByAgentId, agentId),
          isNull(personalMemories.deletedAt),
          isNull(personalMemories.supersededAt),
        ),
      );
    return row?.count ?? 0;
  }

  async function refuseWhenFull(ownerUserId: string, agentId?: string) {
    if ((await liveCount(ownerUserId)) >= limit)
      throw new MemoryRefusedError(
        `Memory is full (${limit}). Delete a memory to make room; nothing was removed for you.`,
      );
    if (agentId && (await agentLiveCount(ownerUserId, agentId)) >= agentLimit)
      throw new MemoryRefusedError(
        `This Bot's memory is full (${agentLimit}). Nothing was deleted; review or forget one of its memories.`,
      );
  }

  return {
    async list(ownerUserId: string): Promise<MemoryRecord[]> {
      /*
       * The person's WHOLE live set, up to the same ceiling that refuses the next write. This was a
       * fixed 500, so an account with 542 imported memories saw 500 and no screen said the rest
       * existed (#326). The limit is the configured memory cap (2,000 by default), not a second
       * number that can drift from it.
       */
      const rows = await database
        .select()
        .from(personalMemories)
        .where(
          and(
            eq(personalMemories.ownerUserId, ownerUserId),
            isNull(personalMemories.deletedAt),
            isNull(personalMemories.supersededAt),
          ),
        )
        .orderBy(desc(personalMemories.updatedAt))
        .limit(limit);
      if (!intelligence) return rows;
      const remote = await intelligence.list(ownerUserId);
      if (!remote) return rows;
      return [...rows, ...(await intelligenceOnly(ownerUserId, remote))];
    },
    async create(ownerUserId: string, input: unknown) {
      const parsed = parseMemoryInput(input);
      parsed.content = await redactText({
        ownerUserId,
        agentId: null,
        text: parsed.content,
      });
      const row = await database.transaction(async (tx) => {
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${`memory-owner:${ownerUserId}`}, 0))`,
        );
        if ((await liveCount(ownerUserId, tx)) >= limit) {
          throw new MemoryRefusedError(
            `Memory is full (${limit}). Delete a memory to make room; nothing was removed for you.`,
          );
        }
        const [inserted] = await tx
          .insert(personalMemories)
          .values({
            id: randomUUID(),
            ownerUserId,
            ...parsed,
            reviewState: "confirmed",
          })
          .returning();
        if (!inserted) throw new Error("Memory insert returned no row.");
        return inserted;
      });
      await mirror(ownerUserId, row.id);
      return row;
    },
    /**
     * A memory a Bot formed from something it observed, awaiting the person's review.
     *
     * Deduplicated on content per Bot, since each Bot is given only the memories it formed itself:
     * a second Bot forming the same fact keeps its own row. Forgetting is the person's, so a fact
     * they forgot from any Bot stays forgotten, even when a Bot reads the same record again
     * tomorrow. It reaches Intelligence only once the person accepts it.
     */
    async formMemory(ownerUserId: string, input: FormedMemoryInput) {
      const parsed = formedMemorySchema.safeParse({
        content: input.content,
        sourceApp: input.sourceApp,
        ...(input.sourceLink ? { sourceLink: input.sourceLink } : {}),
        ...(input.observedAt ? { observedAt: input.observedAt } : {}),
        ...(input.essential !== undefined
          ? { essential: input.essential }
          : {}),
      });
      if (!parsed.success)
        throw new MemoryRefusedError(
          parsed.error.issues[0]?.message ?? "Invalid memory.",
        );
      parsed.data.content = await redactText({
        ownerUserId,
        agentId: input.agentId,
        text: parsed.data.content,
      });
      const digest = createHash("sha256")
        .update(parsed.data.content.toLocaleLowerCase())
        .digest("hex");
      const [existing] = await database
        .select({
          id: personalMemories.id,
          deletedAt: personalMemories.deletedAt,
          reviewState: personalMemories.reviewState,
        })
        .from(personalMemories)
        .where(
          and(
            eq(personalMemories.ownerUserId, ownerUserId),
            eq(personalMemories.formedBy, "bot"),
            eq(personalMemories.importDigest, digest),
            or(
              eq(personalMemories.formedByAgentId, input.agentId),
              isNotNull(personalMemories.deletedAt),
            ),
          ),
        )
        // A forgotten row first, so another Bot's tombstone wins over this Bot's live row.
        .orderBy(sql`${personalMemories.deletedAt} IS NULL`)
        .limit(1);
      if (existing)
        return {
          id: existing.id,
          duplicate: true,
          forgotten: !!existing.deletedAt,
          reviewState: existing.reviewState,
        };
      const observedAt = parsed.data.observedAt ?? new Date();
      const provenance =
        `${parsed.data.sourceApp}${parsed.data.sourceLink ? ` (${parsed.data.sourceLink})` : ""}, observed ${observedAt.toISOString()}`.slice(
          0,
          500,
        );
      const requiresApproval = Boolean(options.requiresApproval?.());
      const reviewState = requiresApproval ? "unreviewed" : "confirmed";

      type FormedOutcome =
        | { kind: "full" }
        | { kind: "global_full" }
        | {
            kind: "saved";
            result: {
              id: string;
              duplicate: boolean;
              forgotten: boolean;
              reviewState: "unreviewed" | "confirmed" | "edited";
              mergeId?: string;
              canUndo?: boolean;
              merged?: boolean;
            };
            mergedTargetId?: string;
          };

      /**
       * The write itself, inside the transaction that serializes this person and Bot's writes.
       * At the agent ceiling it merges a similar memory and keeps the snapshot — unless approval
       * is required and the target is already confirmed/edited, in which case it refuses without
       * touching the target (#747 P1). Below the ceiling it inserts.
       */
      const writeOn = async (
        executor: MemoryExecutor,
      ): Promise<FormedOutcome> => {
        if ((await liveCount(ownerUserId, executor)) >= limit) {
          return { kind: "global_full" };
        }
        if (
          (await agentLiveCount(ownerUserId, input.agentId, executor)) >=
          agentLimit
        ) {
          const candidates = await executor
            .select({
              id: personalMemories.id,
              content: personalMemories.content,
              provenance: personalMemories.provenance,
              essential: personalMemories.essential,
              reviewState: personalMemories.reviewState,
              updatedAt: personalMemories.updatedAt,
            })
            .from(personalMemories)
            .where(
              and(
                eq(personalMemories.ownerUserId, ownerUserId),
                eq(personalMemories.formedBy, "bot"),
                eq(personalMemories.formedByAgentId, input.agentId),
                eq(personalMemories.enabled, true),
                isNull(personalMemories.deletedAt),
                isNull(personalMemories.supersededAt),
              ),
            )
            .orderBy(desc(personalMemories.updatedAt));
          const resolution = findSimilarMemoryToMerge(
            candidates,
            parsed.data.content,
            provenance,
          );
          if (!resolution) return { kind: "full" };
          // Unreviewed content must never enter a confirmed/edited memory when approval is required (#747).
          if (
            requiresApproval &&
            (resolution.target.reviewState === "confirmed" ||
              resolution.target.reviewState === "edited")
          ) {
            return { kind: "full" };
          }
          const mergedAt = new Date();
          let mergeId: string | undefined;
          if (!resolution.alreadyContained) {
            mergeId = randomUUID();
            await executor.insert(memoryMerges).values({
              id: mergeId,
              ownerUserId,
              agentId: input.agentId,
              targetMemoryId: resolution.target.id,
              originalContent: resolution.target.content,
              originalProvenance: resolution.target.provenance,
              originalEssential: resolution.target.essential,
              incomingContent: parsed.data.content,
              incomingProvenance: provenance,
              mergedContent: resolution.mergedContent,
              mergedProvenance: resolution.mergedProvenance,
              status: "applied",
              createdAt: mergedAt,
            });
          }
          const [mergedRow] = await executor
            .update(personalMemories)
            .set({
              content: resolution.mergedContent,
              provenance: resolution.mergedProvenance,
              observedAt,
              ...(parsed.data.essential ? { essential: true } : {}),
              updatedAt: mergedAt,
            })
            .where(eq(personalMemories.id, resolution.target.id))
            .returning({
              id: personalMemories.id,
              reviewState: personalMemories.reviewState,
            });
          const finalReviewState =
            mergedRow?.reviewState ?? resolution.target.reviewState;
          return {
            kind: "saved",
            ...(finalReviewState !== "unreviewed"
              ? { mergedTargetId: resolution.target.id }
              : {}),
            result: {
              id: mergedRow?.id ?? resolution.target.id,
              ...(mergeId ? { mergeId, canUndo: true } : {}),
              duplicate: resolution.alreadyContained,
              merged: true,
              forgotten: false,
              reviewState: finalReviewState,
            },
          };
        }

        const [row] = await executor
          .insert(personalMemories)
          .values({
            id: randomUUID(),
            ownerUserId,
            content: parsed.data.content,
            provenance,
            essential: parsed.data.essential ?? false,
            reviewState,
            formedBy: "bot",
            formedByAgentId: input.agentId,
            sourceApp: parsed.data.sourceApp,
            sourceRef: input.sourceRef ?? null,
            sourceLink: parsed.data.sourceLink ?? null,
            observedAt,
            importDigest: digest,
          })
          .onConflictDoNothing({
            target: [
              personalMemories.ownerUserId,
              personalMemories.formedByAgentId,
              personalMemories.importDigest,
            ],
            where: sql`${personalMemories.formedBy} = 'bot'`,
          })
          .returning({ id: personalMemories.id });
        if (row)
          return {
            kind: "saved",
            result: {
              id: row.id,
              duplicate: false,
              forgotten: false,
              reviewState,
            },
          };
        // Formed by a concurrent run between the check above and this insert.
        const [raced] = await executor
          .select({
            id: personalMemories.id,
            deletedAt: personalMemories.deletedAt,
            reviewState: personalMemories.reviewState,
          })
          .from(personalMemories)
          .where(
            and(
              eq(personalMemories.ownerUserId, ownerUserId),
              eq(personalMemories.formedBy, "bot"),
              eq(personalMemories.formedByAgentId, input.agentId),
              eq(personalMemories.importDigest, digest),
            ),
          )
          .limit(1);
        if (!raced) throw new Error("Memory insert returned no row.");
        return {
          kind: "saved",
          result: {
            id: raced.id,
            duplicate: true,
            forgotten: !!raced.deletedAt,
            reviewState: raced.reviewState,
          },
        };
      };

      /*
       * Every write for one (person, Bot) is serialized in a transaction. Concurrent writes could
       * all read a count one below the ceiling and insert, leaving the Bot over it, or all merge
       * into the same row from the same stale snapshot. The advisory lock ends with the transaction
       * (#251).
       */
      const outcome = await database.transaction(async (tx) => {
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${`memory-owner:${ownerUserId}`}, 0))`,
        );
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${`memory-slot:${ownerUserId}:${input.agentId}`}, 0))`,
        );
        return writeOn(tx);
      });

      if (outcome.kind === "global_full") {
        throw new MemoryRefusedError(
          `Memory is full (${limit}). Delete a memory to make room; nothing was removed for you.`,
        );
      }
      if (outcome.kind === "full") {
        await refuseWhenFull(ownerUserId, input.agentId);
        throw new MemoryRefusedError(
          `This Bot's memory is full (${agentLimit}). Nothing was deleted; review or forget one of its memories.`,
        );
      }
      if (
        outcome.mergedTargetId &&
        outcome.result.reviewState !== "unreviewed"
      ) {
        await mirror(ownerUserId, outcome.mergedTargetId);
      }
      return outcome.result;
    },
    async update(
      ownerUserId: string,
      id: string,
      input: unknown,
    ): Promise<MemoryRecord> {
      const patch = parseMemoryPatch(input);
      if (id.startsWith(INTELLIGENCE_ID_PREFIX)) {
        // Intelligence keeps the content and nothing else, so there is nothing to pause or review.
        if (patch.enabled !== undefined)
          throw new MemoryRefusedError(
            "A memory kept in the back end can be edited or forgotten, not paused.",
          );
        if (patch.content)
          patch.content = await redactText({
            ownerUserId,
            agentId: null,
            text: patch.content,
          });
        const remoteId = id.slice(INTELLIGENCE_ID_PREFIX.length);
        if (!patch.content) {
          const current = (await intelligence?.list(ownerUserId))?.find(
            (memory) => memory.id === remoteId,
          );
          if (!current) throw new MemoryNotFoundError();
          return fromIntelligence(ownerUserId, current);
        }
        if (!intelligence || !(await intelligence.available()))
          throw new MemoryUnavailableError();
        const result = await intelligence.supersede(
          ownerUserId,
          remoteId,
          patch.content,
        );
        if (result === "gone") throw new MemoryNotFoundError();
        if (!result) throw new MemoryUnavailableError();
        return fromIntelligence(ownerUserId, {
          id: result,
          content: patch.content,
        });
      }
      if (patch.content) {
        const [existing] = await database
          .select({ agentId: personalMemories.formedByAgentId })
          .from(personalMemories)
          .where(
            and(
              eq(personalMemories.id, id),
              eq(personalMemories.ownerUserId, ownerUserId),
              isNull(personalMemories.deletedAt),
            ),
          )
          .limit(1);
        patch.content = await redactText({
          ownerUserId,
          agentId: existing?.agentId ?? null,
          text: patch.content,
        });
      }
      const [row] = await database
        .update(personalMemories)
        .set({
          ...patch,
          ...(patch.content ? { reviewState: "edited" as const } : {}),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(personalMemories.id, id),
            eq(personalMemories.ownerUserId, ownerUserId),
            isNull(personalMemories.deletedAt),
          ),
        )
        .returning();
      if (!row) throw new MemoryNotFoundError();
      await mirror(ownerUserId, row.id);
      return row;
    },
    async remove(ownerUserId: string, id: string) {
      if (id.startsWith(INTELLIGENCE_ID_PREFIX)) {
        if (!intelligence || !(await intelligence.available()))
          throw new MemoryUnavailableError();
        const remoteId = id.slice(INTELLIGENCE_ID_PREFIX.length);
        // Only a memory of this person's that no row describes is forgotten by this id. A linked one
        // is forgotten through its row, so its provenance and tombstone go with it.
        if ((await linkedIds(ownerUserId)).has(remoteId))
          throw new MemoryNotFoundError();
        if (!(await intelligence.remove(ownerUserId, remoteId)))
          throw new MemoryUnavailableError();
        return;
      }
      // Imported tombstones prevent the next sync from resurrecting a fact the person deleted.
      const [row] = await database
        .update(personalMemories)
        .set({
          deletedAt: new Date(),
          enabled: false,
          content: "",
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(personalMemories.id, id),
            eq(personalMemories.ownerUserId, ownerUserId),
            isNull(personalMemories.deletedAt),
          ),
        )
        .returning({ id: personalMemories.id });
      if (!row) throw new MemoryNotFoundError();
      await mirror(ownerUserId, row.id);
    },
    /**
     * Mirror out-of-step memories to Intelligence, oldest owners first: the backfill on the first
     * pass after a deployment becomes entitled, and afterwards anything a failure left behind.
     * Idempotent: a row is out of step until its Intelligence id and digest match its content.
     */
    async mirrorPending(limitPeople = 20) {
      if (!intelligence || !(await intelligence.available())) return 0;
      const owners = await database
        .selectDistinct({ ownerUserId: personalMemories.ownerUserId })
        .from(personalMemories)
        .where(outOfStep)
        .limit(limitPeople);
      let mirrored = 0;
      for (const { ownerUserId } of owners)
        mirrored += await mirror(ownerUserId);
      return mirrored;
    },
    /** How close the person (and each Bot) is to the line, for the list and "N de 250" counter (#747). */
    async usage(ownerUserId: string) {
      const [count, perAgentRows] = await Promise.all([
        liveCount(ownerUserId),
        database
          .select({
            agentId: personalMemories.formedByAgentId,
            count: sql<number>`count(*)::int`,
          })
          .from(personalMemories)
          .where(
            and(
              eq(personalMemories.ownerUserId, ownerUserId),
              eq(personalMemories.formedBy, "bot"),
              isNotNull(personalMemories.formedByAgentId),
              isNull(personalMemories.deletedAt),
              isNull(personalMemories.supersededAt),
            ),
          )
          .groupBy(personalMemories.formedByAgentId),
      ]);
      const byAgent = perAgentRows
        .filter((r): r is { agentId: string; count: number } =>
          Boolean(r.agentId),
        )
        .map((r) => ({
          agentId: r.agentId,
          count: r.count,
          limit: agentLimit,
          nearLimit: r.count >= Math.max(1, Math.floor(agentLimit * 0.9)),
          label: `${r.count} de ${agentLimit}`,
        }));
      return {
        count,
        limit,
        agentLimit,
        nearLimit: count >= Math.max(1, Math.floor(limit * 0.9)),
        byAgent,
      };
    },
    /** Per-agent memory usage ("N de 250") for Knowledge > Memories (#747). */
    async agentUsage(ownerUserId: string, agentId: string) {
      const count = await agentLiveCount(ownerUserId, agentId);
      return {
        agentId,
        count,
        limit: agentLimit,
        nearLimit: count >= Math.max(1, Math.floor(agentLimit * 0.9)),
        label: `${count} de ${agentLimit}`,
      };
    },
    /** History of near-limit consolidations so the person can inspect what changed and undo (#251). */
    async listMerges(ownerUserId: string, agentId?: string) {
      return database
        .select()
        .from(memoryMerges)
        .where(
          and(
            eq(memoryMerges.ownerUserId, ownerUserId),
            agentId ? eq(memoryMerges.agentId, agentId) : undefined,
          ),
        )
        .orderBy(desc(memoryMerges.createdAt))
        .limit(100);
    },
    /**
     * Restore a merged memory to its original content/provenance without losing the audit trail (#251).
     * Refuses with `{ kind: "conflict" }` if a newer applied merge exists on the same memory (out-of-order
     * undo) or if the memory was edited after the merge (#747).
     */
    async undoMerge(ownerUserId: string, mergeId: string) {
      const [initial] = await database
        .select()
        .from(memoryMerges)
        .where(
          and(
            eq(memoryMerges.id, mergeId),
            eq(memoryMerges.ownerUserId, ownerUserId),
          ),
        )
        .limit(1);
      if (!initial) throw new MemoryNotFoundError();
      if (initial.status === "undone") {
        return {
          mergeId: initial.id,
          memoryId: initial.targetMemoryId,
          restoredContent: initial.originalContent,
          status: "undone" as const,
        };
      }
      const txResult = await database.transaction(async (tx) => {
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${`memory-slot:${ownerUserId}:${initial.agentId}`}, 0))`,
        );
        const [merge] = await tx
          .select()
          .from(memoryMerges)
          .where(
            and(
              eq(memoryMerges.id, mergeId),
              eq(memoryMerges.ownerUserId, ownerUserId),
            ),
          )
          .limit(1);
        if (!merge) throw new MemoryNotFoundError();
        if (merge.status === "undone") {
          return {
            kind: "undone" as const,
            mergeId: merge.id,
            memoryId: merge.targetMemoryId,
            restoredContent: merge.originalContent,
            status: "undone" as const,
          };
        }
        const [newerMerge] = await tx
          .select({ id: memoryMerges.id })
          .from(memoryMerges)
          .where(
            and(
              eq(memoryMerges.ownerUserId, ownerUserId),
              or(
                eq(memoryMerges.targetMemoryId, merge.targetMemoryId),
                eq(memoryMerges.sourceMemoryId, merge.targetMemoryId),
              ),
              eq(memoryMerges.status, "applied"),
              ne(memoryMerges.id, merge.id),
              or(
                gt(memoryMerges.createdAt, merge.createdAt),
                and(
                  eq(memoryMerges.createdAt, merge.createdAt),
                  or(
                    eq(memoryMerges.originalContent, merge.mergedContent),
                    eq(memoryMerges.sourceMemoryId, merge.targetMemoryId),
                  ),
                ),
              ),
            ),
          )
          .limit(1);
        if (newerMerge) {
          return {
            kind: "conflict" as const,
            reason: "newer_merge_exists" as const,
            error:
              "A newer merge exists on this memory. Undo the latest merge first.",
          };
        }
        const [target] = await tx
          .select({
            id: personalMemories.id,
            content: personalMemories.content,
            provenance: personalMemories.provenance,
            essential: personalMemories.essential,
            updatedAt: personalMemories.updatedAt,
            deletedAt: personalMemories.deletedAt,
            supersededAt: personalMemories.supersededAt,
          })
          .from(personalMemories)
          .where(
            and(
              eq(personalMemories.id, merge.targetMemoryId),
              eq(personalMemories.ownerUserId, ownerUserId),
            ),
          )
          .limit(1);
        if (!target || target.deletedAt !== null) {
          return {
            kind: "conflict" as const,
            reason: "already_forgotten" as const,
            error:
              "This memory was already forgotten and cannot have its merge undone.",
          };
        }
        if (
          (merge.kind !== "limit" && target.supersededAt !== null) ||
          target.content !== merge.mergedContent ||
          target.provenance !== merge.mergedProvenance
        ) {
          return {
            kind: "conflict" as const,
            reason: "memory_modified" as const,
            error:
              "This memory was edited after the merge and cannot be undone automatically.",
          };
        }
        // Preserve the person's essential mark (e.g., marked essential after the merge) (#747).
        await tx
          .update(personalMemories)
          .set({
            content: merge.originalContent,
            provenance: merge.originalProvenance,
            ...(merge.kind === "limit"
              ? {
                  supersededAt: null,
                  supersededById: null,
                  supersededReason: null,
                }
              : {}),
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(personalMemories.id, merge.targetMemoryId),
              eq(personalMemories.ownerUserId, ownerUserId),
              isNull(personalMemories.deletedAt),
            ),
          );
        // Restore the soft-superseded source memory when this consolidation merged or superseded it (#251).
        if (
          merge.sourceMemoryId &&
          merge.sourceMemoryId !== merge.targetMemoryId
        ) {
          await tx
            .update(personalMemories)
            .set({
              supersededAt: null,
              supersededById: null,
              supersededReason: null,
              updatedAt: new Date(),
            })
            .where(
              and(
                eq(personalMemories.id, merge.sourceMemoryId),
                eq(personalMemories.ownerUserId, ownerUserId),
                isNull(personalMemories.deletedAt),
              ),
            );
        }
        await tx
          .update(memoryMerges)
          .set({ status: "undone", undoneAt: new Date() })
          .where(eq(memoryMerges.id, merge.id));
        return {
          kind: "undone" as const,
          mergeId: merge.id,
          memoryId: merge.targetMemoryId,
          restoredContent: merge.originalContent,
          status: "undone" as const,
        };
      });
      if (txResult.kind === "conflict") {
        return txResult;
      }
      await mirror(ownerUserId, txResult.memoryId);
      return {
        mergeId: txResult.mergeId,
        memoryId: txResult.memoryId,
        restoredContent: txResult.restoredContent,
        status: "undone" as const,
      };
    },
    /**
     * Runs one periodic consolidation pass for `(ownerUserId, agentId)` (#251).
     * Validates config BEFORE touching any DB row (Mem0 #8273), records provenance for undo, and
     * logs usage/cost ceiling in `memory_consolidation_runs`.
     */
    async consolidateAgent(
      ownerUserId: string,
      agentId: string,
      rawConfig?: Partial<MemoryConsolidationConfig>,
    ) {
      const config = validateConsolidationConfig(rawConfig);
      const startedAt = new Date();
      const runId = randomUUID();
      return database.transaction(async (tx) => {
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${`memory-slot:${ownerUserId}:${agentId}`}, 0))`,
        );
        const [rows, undoneRows] = await Promise.all([
          tx
            .select()
            .from(personalMemories)
            .where(
              and(
                eq(personalMemories.ownerUserId, ownerUserId),
                eq(personalMemories.formedBy, "bot"),
                eq(personalMemories.formedByAgentId, agentId),
                eq(personalMemories.enabled, true),
                isNull(personalMemories.deletedAt),
                isNull(personalMemories.supersededAt),
              ),
            ),
          tx
            .select({
              targetMemoryId: memoryMerges.targetMemoryId,
              sourceMemoryId: memoryMerges.sourceMemoryId,
            })
            .from(memoryMerges)
            .where(
              and(
                eq(memoryMerges.ownerUserId, ownerUserId),
                eq(memoryMerges.agentId, agentId),
                eq(memoryMerges.status, "undone"),
              ),
            ),
        ]);
        const plan = planAgentConsolidation(
          rows.map((row) => ({
            id: row.id,
            ownerUserId: row.ownerUserId,
            agentId: row.formedByAgentId ?? agentId,
            content: row.content,
            provenance: row.provenance,
            essential: row.essential,
            enabled: row.enabled,
            deletedAt: row.deletedAt,
            supersededAt: row.supersededAt,
            supersededById: row.supersededById,
            supersededReason: row.supersededReason,
            updatedAt: row.updatedAt,
          })),
          ownerUserId,
          agentId,
          config,
          undoneRows,
        );
        const now = new Date();
        const mergeIds: string[] = [];
        for (const op of plan.operations) {
          if (
            op.kind === "merge" &&
            (op.mergedContent !== op.originalContent ||
              op.mergedProvenance !== op.originalProvenance)
          ) {
            await tx
              .update(personalMemories)
              .set({
                content: op.mergedContent,
                provenance: op.mergedProvenance,
                updatedAt: now,
              })
              .where(
                and(
                  eq(personalMemories.id, op.targetMemoryId),
                  eq(personalMemories.ownerUserId, ownerUserId),
                  isNull(personalMemories.deletedAt),
                ),
              );
          }
          await tx
            .update(personalMemories)
            .set({
              supersededAt: now,
              supersededById: op.kind === "limit" ? null : op.targetMemoryId,
              supersededReason: op.reason,
              updatedAt: now,
            })
            .where(
              and(
                eq(personalMemories.id, op.sourceMemoryId),
                eq(personalMemories.ownerUserId, ownerUserId),
                isNull(personalMemories.deletedAt),
              ),
            );
          const mergeId = randomUUID();
          mergeIds.push(mergeId);
          await tx.insert(memoryMerges).values({
            id: mergeId,
            ownerUserId,
            agentId,
            targetMemoryId: op.targetMemoryId,
            sourceMemoryId: op.sourceMemoryId,
            kind: op.kind,
            originalContent: op.originalContent,
            originalProvenance: op.originalProvenance,
            originalEssential: op.originalEssential,
            incomingContent: op.incomingContent,
            incomingProvenance: op.incomingProvenance,
            mergedContent: op.mergedContent,
            mergedProvenance: op.mergedProvenance,
            status: "applied",
          });
        }
        await tx.insert(memoryConsolidationRuns).values({
          id: runId,
          ownerUserId,
          agentId,
          startedAt,
          finishedAt: new Date(),
          status: plan.budgetExhausted ? "budget_exhausted" : "completed",
          scannedCount: plan.scannedCount,
          mergedCount: plan.mergedCount,
          supersededCount: plan.supersededCount,
          trimmedCount: plan.trimmedCount,
          costUnits: plan.costUnits,
          costCeiling: plan.costCeiling,
        });
        return { runId, ...plan, mergeIds };
      });
    },
    /**
     * Periodic off-peak sweep across all `(ownerUserId, agentId)` pairs due for consolidation (#251).
     */
    async consolidateDueAgents(
      rawConfig?: Partial<MemoryConsolidationConfig>,
      now = new Date(),
    ) {
      const config = validateConsolidationConfig(rawConfig);
      const cutoff = new Date(now.getTime() - 12 * 60 * 60 * 1000);
      const pairs = (await database.execute(sql`
        SELECT DISTINCT
          pm.owner_user_id,
          pm.formed_by_agent_id AS agent_id,
          COALESCE(u.preferences->>'timezone', u.preferences->>'timeZone') AS user_timezone
        FROM personal_memories pm
        LEFT JOIN users u ON u.id = pm.owner_user_id
        WHERE pm.formed_by = 'bot'
          AND pm.formed_by_agent_id IS NOT NULL
          AND pm.enabled = true
          AND pm.deleted_at IS NULL
          AND pm.superseded_at IS NULL
          AND NOT EXISTS (
            SELECT 1 FROM memory_consolidation_runs r
            WHERE r.owner_user_id = pm.owner_user_id
              AND r.agent_id = pm.formed_by_agent_id
              AND r.started_at >= ${cutoff}
          )
        LIMIT 50`)) as unknown as {
        owner_user_id: string;
        agent_id: string;
        user_timezone: string | null;
      }[];
      const duePairs = pairs.filter((pair) =>
        isWithinQuietHours(now, config, pair.user_timezone),
      );
      if (duePairs.length === 0 && !isWithinQuietHours(now, config)) {
        return {
          skipped: true as const,
          reason: "outside_quiet_hours",
          runs: [],
        };
      }
      const runs = [];
      for (const pair of duePairs) {
        try {
          runs.push(
            await this.consolidateAgent(pair.owner_user_id, pair.agent_id, {
              ...config,
              force: true,
            }),
          );
        } catch (err) {
          const errorMessage = (
            err instanceof Error ? err.message : String(err)
          ).slice(0, 500);
          await database
            .insert(memoryConsolidationRuns)
            .values({
              id: randomUUID(),
              ownerUserId: pair.owner_user_id,
              agentId: pair.agent_id,
              startedAt: now,
              finishedAt: new Date(),
              status: "error",
              costCeiling: config.costCeilingPerRound,
              error: errorMessage,
            })
            .catch(() => {});
        }
      }
      return { skipped: false as const, runs };
    },
    /** History of periodic consolidation rounds and cost usage (#251). */
    async listConsolidationRuns(ownerUserId: string, agentId?: string) {
      return database
        .select()
        .from(memoryConsolidationRuns)
        .where(
          and(
            eq(memoryConsolidationRuns.ownerUserId, ownerUserId),
            agentId ? eq(memoryConsolidationRuns.agentId, agentId) : undefined,
          ),
        )
        .orderBy(desc(memoryConsolidationRuns.startedAt))
        .limit(50);
    },
    async sources(ownerUserId: string) {
      return database
        .select()
        .from(memorySources)
        .where(eq(memorySources.ownerUserId, ownerUserId))
        .orderBy(desc(memorySources.createdAt));
    },
    getSource,
    async createSource(ownerUserId: string, input: unknown) {
      const [row] = await database
        .insert(memorySources)
        .values({
          id: randomUUID(),
          ownerUserId,
          ...parseMemorySourceInput(input),
        })
        .returning();
      if (!row) throw new Error("Memory source insert returned no row.");
      return row;
    },
    async setSourceEnabled(ownerUserId: string, id: string, enabled: boolean) {
      const [row] = await database
        .update(memorySources)
        .set({ enabled, nextSyncAt: new Date(), updatedAt: new Date() })
        .where(
          and(
            eq(memorySources.id, id),
            eq(memorySources.ownerUserId, ownerUserId),
          ),
        )
        .returning();
      if (!row) throw new MemoryNotFoundError();
      return row;
    },
    async removeSource(ownerUserId: string, id: string) {
      // The source's memories cascade with it; retire their Intelligence copies first.
      if (intelligence && (await intelligence.available())) {
        const linked = await database
          .select()
          .from(personalMemories)
          .where(
            and(
              eq(personalMemories.ownerUserId, ownerUserId),
              eq(personalMemories.sourceId, id),
              isNotNull(personalMemories.intelligenceMemoryId),
            ),
          );
        for (const row of linked)
          await mirrorRow(intelligence, {
            ...row,
            deletedAt: new Date(),
            enabled: false,
          }).catch(() => {});
      }
      const [source] = await database
        .select({ agentId: memorySources.agentId })
        .from(memorySources)
        .where(
          and(
            eq(memorySources.id, id),
            eq(memorySources.ownerUserId, ownerUserId),
          ),
        )
        .limit(1);
      if (!source) throw new MemoryNotFoundError();
      // Removing a source is turning that app down for this Bot: OpenBot never adds it back.
      await database.transaction(async (transaction) => {
        await lockDefaults(transaction, ownerUserId, source.agentId);
        const [row] = await transaction
          .delete(memorySources)
          .where(
            and(
              eq(memorySources.id, id),
              eq(memorySources.ownerUserId, ownerUserId),
            ),
          )
          .returning({ toolRef: memorySources.toolRef });
        if (!row) throw new MemoryNotFoundError();
        await recordOptOut(transaction, {
          ownerUserId,
          agentId: source.agentId,
          feature: "memory_source",
          scope: sourceServerId(row.toolRef),
        });
      });
    },
    async dueSources(limit = 5) {
      return database
        .select()
        .from(memorySources)
        .where(
          and(
            eq(memorySources.enabled, true),
            lte(memorySources.nextSyncAt, new Date()),
          ),
        )
        .limit(Math.min(limit, 10));
    },
    async claimSync(ownerUserId: string, id: string) {
      const now = new Date();
      const [row] = await database
        .update(memorySources)
        .set({
          syncStatus: "running",
          nextSyncAt: new Date(now.getTime() + 120_000),
          updatedAt: now,
        })
        .where(
          and(
            eq(memorySources.id, id),
            eq(memorySources.ownerUserId, ownerUserId),
            eq(memorySources.enabled, true),
            or(
              sql`${memorySources.syncStatus} <> 'running'`,
              lte(memorySources.nextSyncAt, now),
            ),
          ),
        )
        .returning();
      return row ?? null;
    },
    async failSync(ownerUserId: string, id: string, error: string) {
      await database
        .update(memorySources)
        .set({
          syncStatus: "error",
          syncError: error.slice(0, 500),
          nextSyncAt: new Date(Date.now() + 900_000),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(memorySources.id, id),
            eq(memorySources.ownerUserId, ownerUserId),
          ),
        );
    },
    async completeSync(
      ownerUserId: string,
      sourceId: string,
      records: ImportedMemory[],
    ) {
      await database.transaction(async (transaction) => {
        const [source] = await transaction
          .select()
          .from(memorySources)
          .where(
            and(
              eq(memorySources.id, sourceId),
              eq(memorySources.ownerUserId, ownerUserId),
              eq(memorySources.enabled, true),
            ),
          )
          .for("update");
        if (!source) throw new MemoryNotFoundError();
        for (const record of records) {
          const content = await redactText({
            ownerUserId,
            agentId: null,
            text: record.content,
          });
          await transaction
            .insert(personalMemories)
            .values({
              id: randomUUID(),
              ownerUserId,
              sourceId,
              externalId: record.externalId,
              importDigest: record.digest,
              content,
              provenance: `${source.title}: ${record.provenance}`,
              formedBy: "import",
              sourceApp: source.title,
              sourceRef: source.toolRef,
              observedAt: new Date(),
            })
            .onConflictDoUpdate({
              target: [personalMemories.sourceId, personalMemories.externalId],
              set: {
                content: sql`CASE WHEN ${personalMemories.reviewState} = 'edited' OR ${personalMemories.deletedAt} IS NOT NULL THEN ${personalMemories.content} ELSE ${content} END`,
                provenance: `${source.title}: ${record.provenance}`,
                importDigest: record.digest,
                updatedAt: new Date(),
              },
              setWhere: sql`${personalMemories.importDigest} IS DISTINCT FROM ${record.digest}`,
            });
        }
        await transaction
          .update(memorySources)
          .set({
            syncStatus: "succeeded",
            syncError: null,
            lastSyncAt: new Date(),
            nextSyncAt: new Date(Date.now() + 900_000),
            updatedAt: new Date(),
          })
          .where(eq(memorySources.id, sourceId));
      });
      // A confirmed import whose content changed upstream is out of step now; mirror it.
      await mirror(ownerUserId);
    },
    async retrieve(
      ownerUserId: string,
      eligibleSourceIds: string[],
      search = "",
      /**
       * The Bot asking and the app servers it currently holds. Bot-formed memories are returned
       * only to the Bot that formed them, and only while it still holds their source app; without
       * this argument none are returned.
       */
      formed?: { botId: string; heldServerIds: ReadonlySet<string> },
      retrieveOptions?: { essential?: boolean; limit?: number },
    ): Promise<MemoryRecord[]> {
      const term = search.replaceAll("\u0000", " ").trim();
      const rowLimit =
        retrieveOptions?.limit ?? (retrieveOptions?.essential ? 250 : 40);
      let local = await eligibleRows(ownerUserId, eligibleSourceIds, formed, {
        term,
        essential: retrieveOptions?.essential,
        limit: rowLimit,
      });
      // When bilingual full-text search finds nothing, fall back to substring match (#747).
      if (term && local.length === 0) {
        local = await eligibleRows(ownerUserId, eligibleSourceIds, formed, {
          term,
          substringFallback: true,
          essential: retrieveOptions?.essential,
          limit: rowLimit,
        });
      }
      if (!intelligence || retrieveOptions?.essential === true) return local;
      if (term) {
        /*
         * Ranked by Intelligence, filtered by the rows. A recalled memory a row describes reaches
         * this Bot only if that row is one this Bot may recall; one no row describes is the
         * person's own. The full-text matches from the rows follow, for anything recall missed.
         */
        const recalled = await intelligence.recall(ownerUserId, term, 20);
        if (!recalled) return local;
        const allowed = await eligibleRows(
          ownerUserId,
          eligibleSourceIds,
          formed,
          {
            intelligenceIds: recalled.map((memory) => memory.id),
            essential: retrieveOptions?.essential,
          },
        );
        const byRemote = new Map(
          allowed.map((row) => [row.intelligenceMemoryId, row]),
        );
        const unlinked = new Set(
          (await intelligenceOnly(ownerUserId, recalled)).map(
            (memory) => memory.intelligenceMemoryId,
          ),
        );
        const ranked: MemoryRecord[] = recalled.flatMap((memory) => {
          const row = byRemote.get(memory.id);
          if (row) return [row];
          return unlinked.has(memory.id)
            ? [fromIntelligence(ownerUserId, memory)]
            : [];
        });
        const seen = new Set(ranked.map((memory) => memory.id));
        return [
          ...ranked,
          ...local.filter((memory) => !seen.has(memory.id)),
        ].slice(0, rowLimit);
      }
      const remote = await intelligence.list(ownerUserId);
      if (!remote) return local;
      return [
        ...local,
        ...(await intelligenceOnly(ownerUserId, remote)).slice(0, 20),
      ].slice(0, rowLimit);
    },
  };
}
export type MemoryStore = ReturnType<typeof createMemoryStore>;
