import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray } from "drizzle-orm";
import type { Database } from "../db/client";
import { users, verticalFollowups } from "../db/schema";
import type {
  VerticalFollowupInput,
  VerticalFollowupRecord,
  VerticalFollowupStore,
} from "./types";

function rowRecord(row: {
  id: string;
  verticalId: string;
  leadId: string;
  leadName: string;
  vehicle: string;
  message: string;
  status: string;
  approvedBy: string | null;
  approvedAt: Date;
  threadId: string | null;
  runId: string | null;
  toolCallId: string | null;
  approvedByName: string | null;
  approvedByEmail: string | null;
}): VerticalFollowupRecord {
  return {
    id: row.id,
    verticalId: row.verticalId,
    leadId: row.leadId,
    leadName: row.leadName,
    vehicle: row.vehicle,
    message: row.message,
    status: row.status,
    approvedBy: row.approvedBy,
    approvedByName: row.approvedByName ?? row.approvedByEmail ?? null,
    approvedAt: row.approvedAt.toISOString(),
    threadId: row.threadId,
    runId: row.runId,
    toolCallId: row.toolCallId,
  };
}

/**
 * The durable side of an approved follow-up. It records only after the approval service carried out
 * the action, and it reads for the leads screen; it has no write path of its own.
 */
export function createVerticalFollowupStore(
  database: Database,
): VerticalFollowupStore {
  return {
    async record(input: VerticalFollowupInput): Promise<void> {
      await database.insert(verticalFollowups).values({
        id: randomUUID(),
        verticalId: input.verticalId,
        leadId: input.leadId,
        leadName: input.leadName,
        vehicle: input.vehicle,
        message: input.message,
        status: input.status,
        approvedBy: input.approvedBy,
        ...(input.threadId ? { threadId: input.threadId } : {}),
        ...(input.runId ? { runId: input.runId } : {}),
        ...(input.toolCallId ? { toolCallId: input.toolCallId } : {}),
      });
    },

    async lastFor(
      verticalId: string,
      leadIds: readonly string[],
    ): Promise<Map<string, VerticalFollowupRecord>> {
      if (leadIds.length === 0) return new Map();
      const rows = await database
        .select({
          id: verticalFollowups.id,
          verticalId: verticalFollowups.verticalId,
          leadId: verticalFollowups.leadId,
          leadName: verticalFollowups.leadName,
          vehicle: verticalFollowups.vehicle,
          message: verticalFollowups.message,
          status: verticalFollowups.status,
          approvedBy: verticalFollowups.approvedBy,
          approvedAt: verticalFollowups.approvedAt,
          threadId: verticalFollowups.threadId,
          runId: verticalFollowups.runId,
          toolCallId: verticalFollowups.toolCallId,
          approvedByName: users.name,
          approvedByEmail: users.email,
        })
        .from(verticalFollowups)
        .leftJoin(users, eq(users.id, verticalFollowups.approvedBy))
        .where(
          and(
            eq(verticalFollowups.verticalId, verticalId),
            inArray(verticalFollowups.leadId, [...leadIds]),
          ),
        )
        .orderBy(desc(verticalFollowups.approvedAt));
      const newest = new Map<string, VerticalFollowupRecord>();
      for (const row of rows)
        if (!newest.has(row.leadId)) newest.set(row.leadId, rowRecord(row));
      return newest;
    },

    async list(verticalId: string): Promise<VerticalFollowupRecord[]> {
      const rows = await database
        .select({
          id: verticalFollowups.id,
          verticalId: verticalFollowups.verticalId,
          leadId: verticalFollowups.leadId,
          leadName: verticalFollowups.leadName,
          vehicle: verticalFollowups.vehicle,
          message: verticalFollowups.message,
          status: verticalFollowups.status,
          approvedBy: verticalFollowups.approvedBy,
          approvedAt: verticalFollowups.approvedAt,
          threadId: verticalFollowups.threadId,
          runId: verticalFollowups.runId,
          toolCallId: verticalFollowups.toolCallId,
          approvedByName: users.name,
          approvedByEmail: users.email,
        })
        .from(verticalFollowups)
        .leftJoin(users, eq(users.id, verticalFollowups.approvedBy))
        .where(eq(verticalFollowups.verticalId, verticalId))
        .orderBy(desc(verticalFollowups.approvedAt));
      return rows.map(rowRecord);
    },
  };
}
