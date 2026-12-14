import { randomUUID } from "node:crypto";
import {
  detectShellSkillReads,
  type SkillLoadSource,
  type SkillUsageDays,
  type SkillUsageResponse,
  type SkillUsageRow,
} from "@openbot/shared/skill-usage";
import { and, count, desc, eq, gt, max, sql, sum } from "drizzle-orm";
import type { Database } from "../db/client";
import { skillUsageLoads } from "../db/schema/costs";

export type RecordSkillLoadInput = {
  ownerUserId: string;
  agentId: string;
  threadId?: string | null;
  runId?: string | null;
  slug: string;
  source: SkillLoadSource;
  estimatedTokens: number;
  loadedAt?: Date;
};

export type SkillUsageStore = {
  recordLoad(input: RecordSkillLoadInput): Promise<void>;
  recordFromShellCommand(input: {
    ownerUserId: string;
    agentId: string;
    threadId?: string | null;
    runId?: string | null;
    command: string;
    exitCode?: number | null;
    succeeded?: boolean;
    output?: string;
  }): Promise<number>;
  summaryForUser(
    ownerUserId: string,
    query: { days: SkillUsageDays; agentId?: string | null },
  ): Promise<SkillUsageResponse>;
  summaryForAdmin(query: {
    days: SkillUsageDays;
    agentId?: string | null;
  }): Promise<SkillUsageResponse>;
};

export function createSkillUsageStore(database: Database): SkillUsageStore {
  async function recordLoad(input: RecordSkillLoadInput): Promise<void> {
    const slug = input.slug.trim();
    if (!slug) return;
    await database
      .insert(skillUsageLoads)
      .values({
        id: randomUUID(),
        ownerUserId: input.ownerUserId,
        agentId: input.agentId,
        threadId: input.threadId ?? null,
        runId: input.runId ?? null,
        slug,
        source: input.source,
        estimatedTokens: Math.max(0, Math.round(input.estimatedTokens)),
        ...(input.loadedAt ? { loadedAt: input.loadedAt } : {}),
      })
      .onConflictDoNothing();
  }

  async function summarize(
    ownerUserId: string | null,
    query: { days: SkillUsageDays; agentId?: string | null },
  ): Promise<SkillUsageResponse> {
    const since = sql`now() - make_interval(days => ${query.days})`;
    const conditions = [gt(skillUsageLoads.loadedAt, since)];
    if (ownerUserId !== null) {
      conditions.push(eq(skillUsageLoads.ownerUserId, ownerUserId));
    }
    const agentId = query.agentId?.trim() || null;
    if (agentId) {
      conditions.push(eq(skillUsageLoads.agentId, agentId));
    }

    const rows = await database
      .select({
        slug: skillUsageLoads.slug,
        loads: count(),
        estimatedTokens: sum(skillUsageLoads.estimatedTokens),
        lastUsedAt: max(skillUsageLoads.loadedAt),
        agentIds: sql<string[]>`array_agg(distinct ${skillUsageLoads.agentId})`,
      })
      .from(skillUsageLoads)
      .where(and(...conditions))
      .groupBy(skillUsageLoads.slug)
      .orderBy(desc(count()), desc(max(skillUsageLoads.loadedAt)));

    const skills: SkillUsageRow[] = rows.map((row) => ({
      slug: row.slug,
      loads: Number(row.loads ?? 0),
      estimatedTokens: Number(row.estimatedTokens ?? 0),
      lastUsedAt:
        row.lastUsedAt instanceof Date
          ? row.lastUsedAt.toISOString()
          : String(row.lastUsedAt ?? new Date(0).toISOString()),
      agentIds: Array.isArray(row.agentIds) ? row.agentIds.map(String) : [],
      estimated: true,
    }));

    return {
      days: query.days,
      agentId,
      skills,
      totalLoads: skills.reduce((acc, s) => acc + s.loads, 0),
      totalEstimatedTokens: skills.reduce(
        (acc, s) => acc + s.estimatedTokens,
        0,
      ),
      estimated: true,
    };
  }

  return {
    recordLoad,
    async recordFromShellCommand(input) {
      const detected = detectShellSkillReads({
        command: input.command,
        exitCode: input.exitCode,
        succeeded: input.succeeded,
        output: input.output,
      });
      for (const item of detected) {
        await recordLoad({
          ownerUserId: input.ownerUserId,
          agentId: input.agentId,
          threadId: input.threadId,
          runId: input.runId,
          slug: item.slug,
          source: "shell",
          estimatedTokens: item.estimatedTokens,
        });
      }
      return detected.length;
    },
    summaryForUser: (ownerUserId, query) => summarize(ownerUserId, query),
    summaryForAdmin: (query) => summarize(null, query),
  };
}
