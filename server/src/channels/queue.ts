import type { Message } from "@ag-ui/client";
import {
  and,
  asc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  or,
  sql,
} from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import type { AuditInitiator } from "../../../toolkit/src/initiator";
import type { TurnRunner } from "../../../toolkit/src/run-turn";
import type { AgentActor } from "../agents/profile-types";
import type { AppVariables } from "../auth/guards";
import type { Database } from "../db/client";
import {
  channelQueuedMessages,
  type QueuedMessageState,
} from "../db/schema/channel-queue";
import {
  agents,
  attachments,
  channelAgents,
  channelMemberships,
  channels,
  intelligenceChannelMappings,
  users,
} from "../db/schema/core";
import { localThreadMessage } from "../db/schema/thread-messages";
import { leadingSkillCommand } from "../plugins/picked-skill";
import { CHANNEL_ACTIVITY_TOPIC, type ChannelActivityEvent } from "./events";
import { mentionedPeers } from "./group";

const MAX_QUEUED_MESSAGE_CHARS = 32_000;
const MAX_QUEUED_ATTACHMENTS = 8;
const MAX_QUEUED_COMMANDS = 10;
const MAX_QUEUED_CONNECTIONS = 10;
const MAX_QUEUED_KEY_CHARS = 100;
const MAX_DEVICE_ID_CHARS = 100;
const MAX_QUEUE_ERROR_CHARS = 2_000;
const DEFAULT_CLIENT_CLAIM_GRACE_MS = 8_000;
const DEFAULT_STALE_SENDING_MS = 2 * 60_000;
const UUID_SHAPE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type QueuedAttachmentWire = {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
};

export type QueuedMessageWire = {
  id: string;
  channelId: string;
  userId: string;
  authorName: string | null;
  content: string;
  attachmentIds: string[];
  attachments: QueuedAttachmentWire[];
  commandIds: string[];
  connectionKeys: string[];
  agentId: string | null;
  state: QueuedMessageState;
  claimedBy: string | null;
  claimedAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
};

export type ChannelQueueListResult = {
  items: QueuedMessageWire[];
  lastError: string | null;
};

export type EnqueueMessageInput = {
  id?: string;
  content?: string;
  attachmentIds?: string[];
  commandIds?: string[];
  connectionKeys?: string[];
  agentId?: string | null;
};

export type EditQueuedMessageInput = {
  content?: string;
  attachmentIds?: string[];
  commandIds?: string[];
  connectionKeys?: string[];
  agentId?: string | null;
};

export type ClaimItemResult =
  | { status: "claimed"; item: QueuedMessageWire }
  | { status: "conflict" }
  | { status: "not_found" };

export type StaleRecoveryResult = {
  recoveredToQueued: string[];
  markedSent: string[];
};

export type ChannelQueueStore = {
  list(
    actor: AgentActor,
    channelId: string,
  ): Promise<ChannelQueueListResult | null>;
  enqueue(
    actor: AgentActor,
    channelId: string,
    input: EnqueueMessageInput,
  ): Promise<QueuedMessageWire | null>;
  edit(
    actor: AgentActor,
    channelId: string,
    itemId: string,
    input: EditQueuedMessageInput,
  ): Promise<QueuedMessageWire | null>;
  cancel(
    actor: AgentActor,
    channelId: string,
    itemId: string,
  ): Promise<boolean>;
  claimItem(
    actor: AgentActor,
    channelId: string,
    itemId: string,
    claimedBy?: string,
  ): Promise<ClaimItemResult>;
  markSent(
    channelId: string,
    itemId: string,
    actor?: AgentActor,
  ): Promise<boolean>;
  releaseItem(
    channelId: string,
    itemId: string,
    error?: string | null,
    actor?: AgentActor,
  ): Promise<boolean>;
  claimNextForServer(
    channelId: string,
    claimedBy?: string,
  ): Promise<QueuedMessageWire | null>;
  recordError(
    channelId: string,
    message: string,
    itemId?: string,
  ): Promise<void>;
  clearErrors(channelId: string): Promise<boolean>;
  retry(
    actor: AgentActor,
    channelId: string,
    itemId: string,
  ): Promise<QueuedMessageWire | null>;
  isActiveMember(userId: string, channelId: string): Promise<boolean>;
  cancelRemovedAuthorItem(channelId: string, itemId: string): Promise<boolean>;
  listChannelBots(
    channelId: string,
  ): Promise<Array<{ id: string; name: string }>>;
  notifyReady(channelId: string): Promise<void>;
  hasReadyQueued(channelId: string): Promise<boolean>;
  listChannelsWithReadyQueued(): Promise<string[]>;
  listSendingClientClaims(): Promise<
    Array<{ channelId: string; claimedAt: Date }>
  >;
  recoverStaleSending(options?: {
    channelId?: string;
    maxAgeMs?: number;
    now?: Date;
    isThreadLive?: (threadId: string) => boolean;
    immediateServerClaims?: boolean;
  }): Promise<StaleRecoveryResult>;
};

class QueueValidationError extends Error {
  readonly status: 400 | 404 | 409;

  constructor(status: 400 | 404 | 409, message: string) {
    super(message);
    this.status = status;
  }
}

function containsNul(value: string): boolean {
  return value.includes("\u0000");
}

function truncateQueueError(error: string | null | undefined): string | null {
  if (typeof error !== "string") return null;
  const cleaned = error.replaceAll("\u0000", "").trim();
  if (!cleaned) return null;
  return cleaned.slice(0, MAX_QUEUE_ERROR_CHARS);
}

function parseJsonStringArray(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === "string");
  }
  if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      if (Array.isArray(parsed)) {
        return parsed.filter(
          (item): item is string => typeof item === "string",
        );
      }
    } catch {
      return [];
    }
  }
  return [];
}

function normalizeBoundedStringList(
  values: unknown,
  options: { maxItems: number; maxItemChars?: number; label: string },
): string[] {
  if (values === undefined || values === null) return [];
  if (!Array.isArray(values)) {
    throw new QueueValidationError(400, `Invalid ${options.label}`);
  }
  if (values.length > options.maxItems) {
    throw new QueueValidationError(
      400,
      `${options.label} exceeds maximum of ${options.maxItems} items`,
    );
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    if (typeof raw !== "string") continue;
    if (containsNul(raw)) {
      throw new QueueValidationError(
        400,
        `${options.label} contains invalid NUL character`,
      );
    }
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (options.maxItemChars && trimmed.length > options.maxItemChars) {
      throw new QueueValidationError(
        400,
        `${options.label} item exceeds ${options.maxItemChars} characters`,
      );
    }
    if (seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function validateContentAndLists(input: {
  content?: unknown;
  attachmentIds?: unknown;
  commandIds?: unknown;
  connectionKeys?: unknown;
}): {
  content: string;
  attachmentIds: string[];
  commandIds: string[];
  connectionKeys: string[];
} {
  const content = typeof input.content === "string" ? input.content : "";
  if (containsNul(content)) {
    throw new QueueValidationError(
      400,
      "Queued message contains invalid NUL character",
    );
  }
  if (content.length > MAX_QUEUED_MESSAGE_CHARS) {
    throw new QueueValidationError(
      400,
      `Queued message exceeds ${MAX_QUEUED_MESSAGE_CHARS} characters`,
    );
  }
  const attachmentIds = normalizeBoundedStringList(input.attachmentIds, {
    maxItems: MAX_QUEUED_ATTACHMENTS,
    label: "attachmentIds",
  });
  for (const id of attachmentIds) {
    if (!UUID_SHAPE.test(id)) {
      throw new QueueValidationError(400, "Invalid attachment id");
    }
  }
  const commandIds = normalizeBoundedStringList(input.commandIds, {
    maxItems: MAX_QUEUED_COMMANDS,
    maxItemChars: MAX_QUEUED_KEY_CHARS,
    label: "commandIds",
  });
  const connectionKeys = normalizeBoundedStringList(input.connectionKeys, {
    maxItems: MAX_QUEUED_CONNECTIONS,
    maxItemChars: MAX_QUEUED_KEY_CHARS,
    label: "connectionKeys",
  });
  if (!content.trim() && attachmentIds.length === 0) {
    throw new QueueValidationError(
      400,
      "Queued message requires text or at least one attachment",
    );
  }
  return { content, attachmentIds, commandIds, connectionKeys };
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

function toNullableIso(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  return toIso(value);
}

/**
 * Postgres-backed per-channel message queue.
 *
 * Uses explicit `queued -> sending -> sent` transitions so a crash or failed turn never drops
 * a message, orders deterministically by `(created_at, id)`, and broadcasts every change over
 * `CHANNEL_ACTIVITY_TOPIC`.
 */
export function createChannelQueueStore(database: Database): ChannelQueueStore {
  async function loadAuthorName(userId: string): Promise<string | null> {
    const [row] = await database
      .select({ name: users.name, email: users.email })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    return row?.name?.trim() || row?.email?.trim() || null;
  }

  async function memberIdsForChannel(channelId: string): Promise<string[]> {
    const rows = await database
      .select({ userId: channelMemberships.userId })
      .from(channelMemberships)
      .where(eq(channelMemberships.channelId, channelId));
    return rows.map((row) => row.userId);
  }

  async function assertActiveMember(
    actor: AgentActor,
    channelId: string,
  ): Promise<string[] | null> {
    const [row] = await database
      .select({ id: channels.id })
      .from(channels)
      .innerJoin(
        channelMemberships,
        and(
          eq(channelMemberships.channelId, channels.id),
          eq(channelMemberships.userId, actor.id),
        ),
      )
      .where(and(eq(channels.id, channelId), isNull(channels.deletedAt)))
      .limit(1);
    if (!row) return null;
    return memberIdsForChannel(channelId);
  }

  async function notifyQueueChanged(
    channelId: string,
    memberIds: string[],
    queueError?: string | null,
  ): Promise<void> {
    if (memberIds.length === 0) return;
    const event: ChannelActivityEvent = {
      channelId,
      memberIds,
      lastMessage: null,
      lastMessageAt: null,
      lastMessageAgentId: null,
      queueUpdated: true,
      ...(queueError !== undefined ? { queueError } : {}),
    };
    await database.execute(
      sql`select pg_notify(${CHANNEL_ACTIVITY_TOPIC}, ${JSON.stringify(event)})`,
    );
  }

  async function loadAttachmentMap(
    channelId: string,
    ids: string[],
  ): Promise<Map<string, QueuedAttachmentWire>> {
    const map = new Map<string, QueuedAttachmentWire>();
    const validIds = ids.filter((id) => UUID_SHAPE.test(id));
    if (validIds.length === 0) return map;
    const rows = await database
      .select({
        id: attachments.id,
        name: attachments.name,
        mimeType: attachments.mimeType,
        sizeBytes: attachments.sizeBytes,
      })
      .from(attachments)
      .where(
        and(
          eq(attachments.channelId, channelId),
          inArray(attachments.id, validIds),
        ),
      );
    for (const row of rows) {
      map.set(row.id, {
        id: row.id,
        name: row.name,
        mimeType: row.mimeType,
        sizeBytes: row.sizeBytes,
      });
    }
    return map;
  }

  async function loadAuthorNames(
    userIds: string[],
  ): Promise<Map<string, string | null>> {
    const map = new Map<string, string | null>();
    const unique = [...new Set(userIds.filter(Boolean))];
    if (unique.length === 0) return map;
    const rows = await database
      .select({
        id: users.id,
        name: users.name,
        email: users.email,
      })
      .from(users)
      .where(inArray(users.id, unique));
    for (const row of rows) {
      map.set(row.id, row.name?.trim() || row.email?.trim() || null);
    }
    return map;
  }

  async function verifyAttachmentsBelongToChannel(
    channelId: string,
    attachmentIds: string[],
  ): Promise<Map<string, QueuedAttachmentWire>> {
    if (attachmentIds.length === 0) return new Map();
    const map = await loadAttachmentMap(channelId, attachmentIds);
    for (const id of attachmentIds) {
      if (!map.has(id)) {
        throw new QueueValidationError(
          404,
          "Attachment not found in this channel",
        );
      }
    }
    return map;
  }

  async function verifyAgentInChannel(
    channelId: string,
    agentId: unknown,
  ): Promise<string | null> {
    if (agentId === undefined || agentId === null) return null;
    if (typeof agentId !== "string") {
      throw new QueueValidationError(400, "Invalid agentId");
    }
    if (containsNul(agentId)) {
      throw new QueueValidationError(
        400,
        "agentId contains invalid NUL character",
      );
    }
    const trimmed = agentId.trim();
    if (!trimmed) return null;
    if (trimmed.length > MAX_QUEUED_KEY_CHARS) {
      throw new QueueValidationError(
        400,
        `agentId exceeds ${MAX_QUEUED_KEY_CHARS} characters`,
      );
    }
    const [row] = await database
      .select({ agentId: channelAgents.agentId })
      .from(channelAgents)
      .where(
        and(
          eq(channelAgents.channelId, channelId),
          eq(channelAgents.agentId, trimmed),
        ),
      )
      .limit(1);
    if (!row) {
      throw new QueueValidationError(
        400,
        "Agent does not belong to this channel",
      );
    }
    return trimmed;
  }

  function toWire(
    row: {
      id: string;
      channelId: string;
      userId: string;
      content: string;
      attachmentIds: unknown;
      commandIds: unknown;
      connectionKeys: unknown;
      agentId?: string | null;
      state: QueuedMessageState;
      claimedBy: string | null;
      claimedAt: Date | string | null;
      lastError: string | null;
      createdAt: Date | string;
      updatedAt: Date | string;
    },
    attachmentMap: Map<string, QueuedAttachmentWire>,
    authorName: string | null,
  ): QueuedMessageWire {
    const attachmentIds = parseJsonStringArray(row.attachmentIds);
    return {
      id: row.id,
      channelId: row.channelId,
      userId: row.userId,
      authorName,
      content: row.content,
      attachmentIds,
      attachments: attachmentIds
        .map((id) => attachmentMap.get(id))
        .filter((item): item is QueuedAttachmentWire => Boolean(item)),
      commandIds: parseJsonStringArray(row.commandIds),
      connectionKeys: parseJsonStringArray(row.connectionKeys),
      agentId: row.agentId ?? null,
      state: row.state,
      claimedBy: row.claimedBy ?? null,
      claimedAt: toNullableIso(row.claimedAt),
      lastError: row.lastError ?? null,
      createdAt: toIso(row.createdAt),
      updatedAt: toIso(row.updatedAt),
    };
  }

  return {
    async list(actor, channelId) {
      const members = await assertActiveMember(actor, channelId);
      if (!members) return null;
      const rows = await database
        .select()
        .from(channelQueuedMessages)
        .where(
          and(
            eq(channelQueuedMessages.channelId, channelId),
            inArray(channelQueuedMessages.state, ["queued", "sending"]),
          ),
        )
        .orderBy(
          asc(channelQueuedMessages.createdAt),
          asc(channelQueuedMessages.id),
        );
      const allAttachmentIds = rows.flatMap((row) => row.attachmentIds ?? []);
      const [attachmentMap, authorMap] = await Promise.all([
        loadAttachmentMap(channelId, allAttachmentIds),
        loadAuthorNames(rows.map((row) => row.userId)),
      ]);
      const items = rows.map((row) =>
        toWire(row, attachmentMap, authorMap.get(row.userId) ?? null),
      );
      const lastError = items.find((item) => item.lastError)?.lastError ?? null;
      return { items, lastError };
    },

    async enqueue(actor, channelId, input) {
      const members = await assertActiveMember(actor, channelId);
      if (!members) return null;
      let clientId: string | undefined;
      if (input.id !== undefined && input.id !== null) {
        if (typeof input.id !== "string" || !UUID_SHAPE.test(input.id.trim())) {
          throw new QueueValidationError(400, "Invalid message id");
        }
        clientId = input.id.trim().toLowerCase();
      }
      const validated = validateContentAndLists(input);
      const agentId = await verifyAgentInChannel(channelId, input.agentId);
      const attachmentMap = await verifyAttachmentsBelongToChannel(
        channelId,
        validated.attachmentIds,
      );
      const insertValues = {
        ...(clientId ? { id: clientId } : {}),
        channelId,
        userId: actor.id,
        content: validated.content,
        attachmentIds: validated.attachmentIds,
        commandIds: validated.commandIds,
        connectionKeys: validated.connectionKeys,
        agentId,
        state: "queued" as const,
      };
      const query = database.insert(channelQueuedMessages).values(insertValues);
      const [inserted] = clientId
        ? await query
            .onConflictDoNothing({ target: channelQueuedMessages.id })
            .returning()
        : await query.returning();
      if (!inserted) {
        if (clientId) {
          const [existing] = await database
            .select()
            .from(channelQueuedMessages)
            .where(eq(channelQueuedMessages.id, clientId))
            .limit(1);
          if (
            existing &&
            existing.channelId === channelId &&
            existing.userId === actor.id
          ) {
            const existingAttachments = await loadAttachmentMap(
              channelId,
              parseJsonStringArray(existing.attachmentIds),
            );
            return toWire(
              existing,
              existingAttachments,
              await loadAuthorName(actor.id),
            );
          }
          throw new QueueValidationError(409, "Message id already exists");
        }
        return null;
      }
      await notifyQueueChanged(channelId, members);
      return toWire(inserted, attachmentMap, await loadAuthorName(actor.id));
    },

    async edit(actor, channelId, itemId, input) {
      if (!UUID_SHAPE.test(itemId)) return null;
      const members = await assertActiveMember(actor, channelId);
      if (!members) return null;
      const [existing] = await database
        .select()
        .from(channelQueuedMessages)
        .where(
          and(
            eq(channelQueuedMessages.id, itemId),
            eq(channelQueuedMessages.channelId, channelId),
            eq(channelQueuedMessages.userId, actor.id),
            eq(channelQueuedMessages.state, "queued"),
          ),
        )
        .limit(1);
      if (!existing) return null;

      const validated = validateContentAndLists({
        content: input.content !== undefined ? input.content : existing.content,
        attachmentIds:
          input.attachmentIds !== undefined
            ? input.attachmentIds
            : existing.attachmentIds,
        commandIds:
          input.commandIds !== undefined
            ? input.commandIds
            : existing.commandIds,
        connectionKeys:
          input.connectionKeys !== undefined
            ? input.connectionKeys
            : existing.connectionKeys,
      });
      const agentId =
        input.agentId !== undefined
          ? await verifyAgentInChannel(channelId, input.agentId)
          : existing.agentId;
      const attachmentMap = await verifyAttachmentsBelongToChannel(
        channelId,
        validated.attachmentIds,
      );

      const [updated] = await database
        .update(channelQueuedMessages)
        .set({
          content: validated.content,
          attachmentIds: validated.attachmentIds,
          commandIds: validated.commandIds,
          connectionKeys: validated.connectionKeys,
          agentId,
          lastError: null,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(channelQueuedMessages.id, itemId),
            eq(channelQueuedMessages.channelId, channelId),
            eq(channelQueuedMessages.userId, actor.id),
            eq(channelQueuedMessages.state, "queued"),
          ),
        )
        .returning();
      if (!updated) return null;
      await notifyQueueChanged(channelId, members, null);
      return toWire(updated, attachmentMap, await loadAuthorName(actor.id));
    },

    async cancel(actor, channelId, itemId) {
      if (!UUID_SHAPE.test(itemId)) return false;
      const members = await assertActiveMember(actor, channelId);
      if (!members) return false;
      const [updated] = await database
        .update(channelQueuedMessages)
        .set({
          state: "cancelled",
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(channelQueuedMessages.id, itemId),
            eq(channelQueuedMessages.channelId, channelId),
            eq(channelQueuedMessages.userId, actor.id),
            eq(channelQueuedMessages.state, "queued"),
          ),
        )
        .returning({ id: channelQueuedMessages.id });
      if (!updated) return false;
      await notifyQueueChanged(channelId, members);
      return true;
    },

    async claimItem(actor, channelId, itemId, claimedBy) {
      if (!UUID_SHAPE.test(itemId)) return { status: "not_found" };
      const members = await assertActiveMember(actor, channelId);
      if (!members) return { status: "not_found" };
      const [owned] = await database
        .select({
          id: channelQueuedMessages.id,
          state: channelQueuedMessages.state,
        })
        .from(channelQueuedMessages)
        .where(
          and(
            eq(channelQueuedMessages.id, itemId),
            eq(channelQueuedMessages.channelId, channelId),
            eq(channelQueuedMessages.userId, actor.id),
          ),
        )
        .limit(1);
      if (!owned) return { status: "not_found" };
      if (owned.state !== "queued") return { status: "conflict" };

      const claimTag = claimedBy?.trim() || `client:${actor.id}`;
      const now = new Date();
      const [claimed] = await database
        .update(channelQueuedMessages)
        .set({
          state: "sending",
          claimedBy: claimTag,
          claimedAt: now,
          lastError: null,
          updatedAt: now,
        })
        .where(
          and(
            eq(channelQueuedMessages.id, itemId),
            eq(channelQueuedMessages.channelId, channelId),
            eq(channelQueuedMessages.userId, actor.id),
            eq(channelQueuedMessages.state, "queued"),
          ),
        )
        .returning();
      if (!claimed) return { status: "conflict" };
      const attachmentMap = await loadAttachmentMap(
        channelId,
        Array.isArray(claimed.attachmentIds) ? claimed.attachmentIds : [],
      );
      await notifyQueueChanged(channelId, members, null);
      return {
        status: "claimed",
        item: toWire(claimed, attachmentMap, await loadAuthorName(actor.id)),
      };
    },

    async markSent(channelId, itemId, actor) {
      if (!UUID_SHAPE.test(itemId)) return false;
      let members: string[];
      if (actor) {
        const checked = await assertActiveMember(actor, channelId);
        if (!checked) return false;
        members = checked;
      } else {
        members = await memberIdsForChannel(channelId);
      }
      const conditions = [
        eq(channelQueuedMessages.id, itemId),
        eq(channelQueuedMessages.channelId, channelId),
        inArray(channelQueuedMessages.state, ["sending", "queued"]),
      ];
      if (actor) {
        conditions.push(eq(channelQueuedMessages.userId, actor.id));
      }
      const [updated] = await database
        .update(channelQueuedMessages)
        .set({
          state: "sent",
          lastError: null,
          updatedAt: new Date(),
        })
        .where(and(...conditions))
        .returning({ id: channelQueuedMessages.id });
      if (!updated) return false;
      await notifyQueueChanged(channelId, members, null);
      return true;
    },

    async releaseItem(channelId, itemId, error, actor) {
      if (!UUID_SHAPE.test(itemId)) return false;
      let members: string[];
      if (actor) {
        const checked = await assertActiveMember(actor, channelId);
        if (!checked) return false;
        members = checked;
      } else {
        members = await memberIdsForChannel(channelId);
      }
      const conditions = [
        eq(channelQueuedMessages.id, itemId),
        eq(channelQueuedMessages.channelId, channelId),
        eq(channelQueuedMessages.state, "sending"),
      ];
      if (actor) {
        conditions.push(eq(channelQueuedMessages.userId, actor.id));
      }
      const message = truncateQueueError(error);
      const [updated] = await database
        .update(channelQueuedMessages)
        .set({
          state: "queued",
          claimedBy: null,
          claimedAt: null,
          lastError: message,
          updatedAt: new Date(),
        })
        .where(and(...conditions))
        .returning({ id: channelQueuedMessages.id });
      if (!updated) return false;
      await notifyQueueChanged(channelId, members, message);
      return true;
    },

    async claimNextForServer(channelId, claimedBy = "server") {
      const row = await database.transaction(async (tx) => {
        // Serialize concurrent server claims per channel so SKIP LOCKED never hands two
        // different items to two racing drainers in the same channel.
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtext(${`channel-queue:${channelId}`}))`,
        );

        // Never start a second item while one is already sending in this channel.
        const [inFlight] = await tx
          .select({ id: channelQueuedMessages.id })
          .from(channelQueuedMessages)
          .where(
            and(
              eq(channelQueuedMessages.channelId, channelId),
              eq(channelQueuedMessages.state, "sending"),
            ),
          )
          .limit(1);
        if (inFlight) return null;

        // If the head of the queue is paused with an error, stop draining until cleared.
        const [head] = await tx
          .select({
            id: channelQueuedMessages.id,
            lastError: channelQueuedMessages.lastError,
          })
          .from(channelQueuedMessages)
          .where(
            and(
              eq(channelQueuedMessages.channelId, channelId),
              eq(channelQueuedMessages.state, "queued"),
            ),
          )
          .orderBy(
            asc(channelQueuedMessages.createdAt),
            asc(channelQueuedMessages.id),
          )
          .limit(1);
        if (!head || head.lastError !== null) return null;

        const result = await tx.execute(sql`
          UPDATE channel_queued_messages
          SET state = 'sending',
              claimed_by = ${claimedBy},
              claimed_at = now(),
              last_error = NULL,
              updated_at = now()
          WHERE id = ${head.id}
            AND state = 'queued'
          RETURNING
            id,
            channel_id AS "channelId",
            user_id AS "userId",
            content,
            attachment_ids AS "attachmentIds",
            command_ids AS "commandIds",
            connection_keys AS "connectionKeys",
            agent_id AS "agentId",
            state,
            claimed_by AS "claimedBy",
            claimed_at AS "claimedAt",
            last_error AS "lastError",
            created_at AS "createdAt",
            updated_at AS "updatedAt"
        `);
        const rows = Array.isArray(result)
          ? result
          : ((result as { rows?: unknown[] }).rows ?? []);
        return (rows[0] ?? null) as {
          id: string;
          channelId: string;
          userId: string;
          content: string;
          attachmentIds: unknown;
          commandIds: unknown;
          connectionKeys: unknown;
          agentId: string | null;
          state: QueuedMessageState;
          claimedBy: string | null;
          claimedAt: Date | string | null;
          lastError: string | null;
          createdAt: Date | string;
          updatedAt: Date | string;
        } | null;
      });
      if (!row) return null;
      const parsedAttachmentIds = parseJsonStringArray(row.attachmentIds);
      const [attachmentMap, authorMap, members] = await Promise.all([
        loadAttachmentMap(channelId, parsedAttachmentIds),
        loadAuthorNames([row.userId]),
        memberIdsForChannel(channelId),
      ]);
      await notifyQueueChanged(channelId, members, null);
      return toWire(row, attachmentMap, authorMap.get(row.userId) ?? null);
    },

    async recordError(channelId, rawMessage, itemId) {
      const message =
        truncateQueueError(rawMessage) ?? "Failed to send queued message.";
      if (itemId && UUID_SHAPE.test(itemId)) {
        await database
          .update(channelQueuedMessages)
          .set({
            state: "queued",
            claimedBy: null,
            claimedAt: null,
            lastError: message,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(channelQueuedMessages.id, itemId),
              eq(channelQueuedMessages.channelId, channelId),
            ),
          );
      } else {
        const [oldest] = await database
          .select({ id: channelQueuedMessages.id })
          .from(channelQueuedMessages)
          .where(
            and(
              eq(channelQueuedMessages.channelId, channelId),
              eq(channelQueuedMessages.state, "queued"),
            ),
          )
          .orderBy(
            asc(channelQueuedMessages.createdAt),
            asc(channelQueuedMessages.id),
          )
          .limit(1);
        if (oldest) {
          await database
            .update(channelQueuedMessages)
            .set({ lastError: message, updatedAt: new Date() })
            .where(eq(channelQueuedMessages.id, oldest.id));
        }
      }
      const members = await memberIdsForChannel(channelId);
      await notifyQueueChanged(channelId, members, message);
    },

    async clearErrors(channelId) {
      const updated = await database
        .update(channelQueuedMessages)
        .set({ lastError: null, updatedAt: new Date() })
        .where(
          and(
            eq(channelQueuedMessages.channelId, channelId),
            eq(channelQueuedMessages.state, "queued"),
            isNotNull(channelQueuedMessages.lastError),
          ),
        )
        .returning({ id: channelQueuedMessages.id });
      if (updated.length === 0) return false;
      const members = await memberIdsForChannel(channelId);
      await notifyQueueChanged(channelId, members, null);
      return true;
    },

    async retry(actor, channelId, itemId) {
      if (!UUID_SHAPE.test(itemId)) return null;
      const members = await assertActiveMember(actor, channelId);
      if (!members) return null;
      const [updated] = await database
        .update(channelQueuedMessages)
        .set({ lastError: null, updatedAt: new Date() })
        .where(
          and(
            eq(channelQueuedMessages.id, itemId),
            eq(channelQueuedMessages.channelId, channelId),
            eq(channelQueuedMessages.userId, actor.id),
            eq(channelQueuedMessages.state, "queued"),
          ),
        )
        .returning();
      if (!updated) return null;
      const attachmentMap = await loadAttachmentMap(
        channelId,
        parseJsonStringArray(updated.attachmentIds),
      );
      await notifyQueueChanged(channelId, members, null);
      return toWire(updated, attachmentMap, await loadAuthorName(actor.id));
    },

    async isActiveMember(userId, channelId) {
      const [row] = await database
        .select({ id: channels.id })
        .from(channels)
        .innerJoin(
          channelMemberships,
          and(
            eq(channelMemberships.channelId, channels.id),
            eq(channelMemberships.userId, userId),
          ),
        )
        .where(and(eq(channels.id, channelId), isNull(channels.deletedAt)))
        .limit(1);
      return Boolean(row);
    },

    async cancelRemovedAuthorItem(channelId, itemId) {
      if (!UUID_SHAPE.test(itemId)) return false;
      const [updated] = await database
        .update(channelQueuedMessages)
        .set({
          state: "cancelled",
          claimedBy: null,
          claimedAt: null,
          lastError: null,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(channelQueuedMessages.id, itemId),
            eq(channelQueuedMessages.channelId, channelId),
            inArray(channelQueuedMessages.state, ["queued", "sending"]),
          ),
        )
        .returning({ id: channelQueuedMessages.id });
      if (!updated) return false;
      const members = await memberIdsForChannel(channelId);
      await notifyQueueChanged(channelId, members, null);
      return true;
    },

    async listChannelBots(channelId) {
      return database
        .select({ id: agents.id, name: agents.name })
        .from(channelAgents)
        .innerJoin(agents, eq(agents.id, channelAgents.agentId))
        .where(eq(channelAgents.channelId, channelId));
    },

    async notifyReady(channelId) {
      const members = await memberIdsForChannel(channelId);
      await notifyQueueChanged(channelId, members);
    },

    async hasReadyQueued(channelId) {
      const [inFlight] = await database
        .select({ id: channelQueuedMessages.id })
        .from(channelQueuedMessages)
        .where(
          and(
            eq(channelQueuedMessages.channelId, channelId),
            eq(channelQueuedMessages.state, "sending"),
          ),
        )
        .limit(1);
      if (inFlight) return false;
      const [head] = await database
        .select({
          id: channelQueuedMessages.id,
          lastError: channelQueuedMessages.lastError,
        })
        .from(channelQueuedMessages)
        .where(
          and(
            eq(channelQueuedMessages.channelId, channelId),
            eq(channelQueuedMessages.state, "queued"),
          ),
        )
        .orderBy(
          asc(channelQueuedMessages.createdAt),
          asc(channelQueuedMessages.id),
        )
        .limit(1);
      return Boolean(head && head.lastError === null);
    },

    async listChannelsWithReadyQueued() {
      const rows = await database
        .select({
          channelId: channelQueuedMessages.channelId,
          lastError: channelQueuedMessages.lastError,
          state: channelQueuedMessages.state,
        })
        .from(channelQueuedMessages)
        .where(inArray(channelQueuedMessages.state, ["queued", "sending"]))
        .orderBy(
          asc(channelQueuedMessages.createdAt),
          asc(channelQueuedMessages.id),
        );
      const blocked = new Set<string>();
      const ready = new Set<string>();
      for (const row of rows) {
        if (row.state === "sending") {
          blocked.add(row.channelId);
          ready.delete(row.channelId);
          continue;
        }
        if (blocked.has(row.channelId) || ready.has(row.channelId)) continue;
        if (row.lastError !== null) {
          blocked.add(row.channelId);
        } else {
          ready.add(row.channelId);
        }
      }
      return [...ready];
    },

    async listSendingClientClaims() {
      const rows = await database
        .select({
          channelId: channelQueuedMessages.channelId,
          claimedAt: channelQueuedMessages.claimedAt,
        })
        .from(channelQueuedMessages)
        .where(
          and(
            eq(channelQueuedMessages.state, "sending"),
            ne(channelQueuedMessages.claimedBy, "server"),
            isNotNull(channelQueuedMessages.claimedAt),
          ),
        );
      return rows
        .filter(
          (row): row is { channelId: string; claimedAt: Date } =>
            row.claimedAt !== null,
        )
        .map((row) => ({
          channelId: row.channelId,
          claimedAt:
            row.claimedAt instanceof Date
              ? row.claimedAt
              : new Date(row.claimedAt),
        }));
    },

    async recoverStaleSending(options = {}) {
      const maxAgeMs = options.maxAgeMs ?? DEFAULT_STALE_SENDING_MS;
      const now = options.now ?? new Date();
      const cutoff = new Date(now.getTime() - maxAgeMs);
      const staleCondition = options.immediateServerClaims
        ? or(
            eq(channelQueuedMessages.claimedBy, "server"),
            lt(channelQueuedMessages.claimedAt, cutoff),
          )
        : lt(channelQueuedMessages.claimedAt, cutoff);
      const conditions = [
        eq(channelQueuedMessages.state, "sending"),
        staleCondition,
      ];
      if (options.channelId) {
        conditions.push(eq(channelQueuedMessages.channelId, options.channelId));
      }
      const staleRows = await database
        .select({
          id: channelQueuedMessages.id,
          channelId: channelQueuedMessages.channelId,
          userId: channelQueuedMessages.userId,
        })
        .from(channelQueuedMessages)
        .where(and(...conditions));

      const recoveredToQueued: string[] = [];
      const markedSent: string[] = [];
      const touchedChannels = new Set<string>();

      for (const row of staleRows) {
        const [mapping] = await database
          .select({ threadId: intelligenceChannelMappings.threadId })
          .from(intelligenceChannelMappings)
          .where(
            and(
              eq(intelligenceChannelMappings.channelId, row.channelId),
              eq(intelligenceChannelMappings.userId, row.userId),
            ),
          )
          .limit(1);
        const threadId = mapping?.threadId;
        if (threadId && options.isThreadLive?.(threadId)) {
          continue;
        }
        let alreadyPersisted = false;
        if (threadId) {
          const [persisted] = await database
            .select({ messageId: localThreadMessage.messageId })
            .from(localThreadMessage)
            .where(
              and(
                eq(localThreadMessage.threadId, threadId),
                eq(localThreadMessage.messageId, row.id),
              ),
            )
            .limit(1);
          alreadyPersisted = Boolean(persisted);
        }
        if (alreadyPersisted) {
          await database
            .update(channelQueuedMessages)
            .set({ state: "sent", lastError: null, updatedAt: now })
            .where(
              and(
                eq(channelQueuedMessages.id, row.id),
                eq(channelQueuedMessages.state, "sending"),
              ),
            );
          markedSent.push(row.id);
        } else {
          await database
            .update(channelQueuedMessages)
            .set({
              state: "queued",
              claimedBy: null,
              claimedAt: null,
              updatedAt: now,
            })
            .where(
              and(
                eq(channelQueuedMessages.id, row.id),
                eq(channelQueuedMessages.state, "sending"),
              ),
            );
          recoveredToQueued.push(row.id);
        }
        touchedChannels.add(row.channelId);
      }

      for (const channelId of touchedChannels) {
        const members = await memberIdsForChannel(channelId);
        await notifyQueueChanged(channelId, members);
      }

      return { recoveredToQueued, markedSent };
    },
  };
}

export type ChannelQueueRouteHooks = {
  onEnqueued?: (channelId: string) => void | Promise<void>;
  onClientClaimed?: (channelId: string) => void;
  onClientSent?: (channelId: string) => void | Promise<void>;
};

/**
 * HTTP routes for the per-channel server queue, mounted under `/api/channels`.
 */
export function createChannelQueueRoutes(
  store: ChannelQueueStore,
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
  hooks?: ChannelQueueRouteHooks,
) {
  const routes = new Hono<{ Variables: AppVariables }>();

  routes.get("/:channelId/queue", requireUser, async (c) => {
    const actor = c.get("actor");
    const channelId = c.req.param("channelId");
    const list = await store.list(actor, channelId);
    if (!list) return c.json({ error: "Channel not found" }, 404);
    return c.json(list);
  });

  routes.post("/:channelId/queue", requireUser, async (c) => {
    const actor = c.get("actor");
    const channelId = c.req.param("channelId");
    const body = await c.req.json<EnqueueMessageInput>().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return c.json({ error: "Invalid request body" }, 400);
    }
    try {
      const created = await store.enqueue(actor, channelId, body);
      if (!created) return c.json({ error: "Channel not found" }, 404);
      if (hooks?.onEnqueued) {
        void Promise.resolve(hooks.onEnqueued(channelId)).catch(() => {});
      }
      return c.json(created, 201);
    } catch (error) {
      if (error instanceof QueueValidationError) {
        return c.json({ error: error.message }, error.status);
      }
      throw error;
    }
  });

  routes.patch("/:channelId/queue/:itemId", requireUser, async (c) => {
    const actor = c.get("actor");
    const channelId = c.req.param("channelId");
    const itemId = c.req.param("itemId");
    const body = await c.req.json<EditQueuedMessageInput>().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return c.json({ error: "Invalid request body" }, 400);
    }
    try {
      const updated = await store.edit(actor, channelId, itemId, body);
      if (!updated) return c.json({ error: "Queued message not found" }, 404);
      return c.json(updated);
    } catch (error) {
      if (error instanceof QueueValidationError) {
        return c.json({ error: error.message }, error.status);
      }
      throw error;
    }
  });

  routes.delete("/:channelId/queue/:itemId", requireUser, async (c) => {
    const actor = c.get("actor");
    const channelId = c.req.param("channelId");
    const itemId = c.req.param("itemId");
    const ok = await store.cancel(actor, channelId, itemId);
    if (!ok) return c.json({ error: "Queued message not found" }, 404);
    return c.json({ ok: true });
  });

  routes.post("/:channelId/queue/:itemId/claim", requireUser, async (c) => {
    const actor = c.get("actor");
    const channelId = c.req.param("channelId");
    const itemId = c.req.param("itemId");
    const body = await c.req
      .json<{ deviceId?: unknown }>()
      .catch(() => undefined);
    if (
      body !== undefined &&
      (body === null || typeof body !== "object" || Array.isArray(body))
    ) {
      return c.json({ error: "Invalid request body" }, 400);
    }
    let deviceId: string | null = null;
    if (body?.deviceId !== undefined && body.deviceId !== null) {
      if (typeof body.deviceId !== "string" || containsNul(body.deviceId)) {
        return c.json({ error: "Invalid deviceId" }, 400);
      }
      const trimmed = body.deviceId.trim();
      if (trimmed.length > MAX_DEVICE_ID_CHARS) {
        return c.json(
          { error: `deviceId exceeds ${MAX_DEVICE_ID_CHARS} characters` },
          400,
        );
      }
      deviceId = trimmed || null;
    }
    const claimedBy = deviceId
      ? `client:${actor.id}:${deviceId}`
      : `client:${actor.id}`;
    const result = await store.claimItem(actor, channelId, itemId, claimedBy);
    if (result.status === "not_found") {
      return c.json({ error: "Queued message not found" }, 404);
    }
    if (result.status === "conflict") {
      return c.json({ error: "Queued message already claimed" }, 409);
    }
    hooks?.onClientClaimed?.(channelId);
    return c.json(result.item);
  });

  routes.post("/:channelId/queue/:itemId/sent", requireUser, async (c) => {
    const actor = c.get("actor");
    const channelId = c.req.param("channelId");
    const itemId = c.req.param("itemId");
    const ok = await store.markSent(channelId, itemId, actor);
    if (!ok) return c.json({ error: "Queued message not found" }, 404);
    if (hooks?.onClientSent) {
      void Promise.resolve(hooks.onClientSent(channelId)).catch(() => {});
    }
    return c.json({ ok: true });
  });

  routes.post("/:channelId/queue/:itemId/release", requireUser, async (c) => {
    const actor = c.get("actor");
    const channelId = c.req.param("channelId");
    const itemId = c.req.param("itemId");
    const body = await c.req
      .json<{ error?: string | null }>()
      .catch(() => undefined);
    if (
      body !== undefined &&
      (body === null || typeof body !== "object" || Array.isArray(body))
    ) {
      return c.json({ error: "Invalid request body" }, 400);
    }
    const errorMessage =
      typeof body?.error === "string" ? body.error : undefined;
    const ok = await store.releaseItem(channelId, itemId, errorMessage, actor);
    if (!ok) return c.json({ error: "Queued message not found" }, 404);
    return c.json({ ok: true });
  });

  routes.post("/:channelId/queue/:itemId/retry", requireUser, async (c) => {
    const actor = c.get("actor");
    const channelId = c.req.param("channelId");
    const itemId = c.req.param("itemId");
    const retried = await store.retry(actor, channelId, itemId);
    if (!retried) return c.json({ error: "Queued message not found" }, 404);
    if (hooks?.onEnqueued) {
      void Promise.resolve(hooks.onEnqueued(channelId)).catch(() => {});
    }
    return c.json(retried);
  });

  return routes;
}

export type ChannelQueueDrainer = {
  onTurnFinished(input: {
    actorId: string;
    agentId: string;
    threadId: string;
    outcome: "ok" | "error";
  }): Promise<void>;
  onChannelBecameFree(
    channelId: string,
    fallbackAgentId?: string,
  ): Promise<void>;
  onEnqueued(channelId: string): Promise<void>;
  onClientClaimed(channelId: string): void;
  onClientSent(channelId: string): Promise<void>;
  recoverAndResumeOnStartup(): Promise<StaleRecoveryResult>;
  drainChannelNow(channelId: string, fallbackAgentId?: string): Promise<void>;
};

function formatQueuedContent(item: QueuedMessageWire): {
  text: string;
  skill?: string;
} {
  let body = item.content.trim();
  const connectionPrefixes: string[] = [];
  for (const key of item.connectionKeys) {
    const normalized = key.trim();
    if (!normalized) continue;
    const sentence = `Use the ${normalized} app.`;
    if (!body.toLowerCase().includes(normalized.toLowerCase())) {
      connectionPrefixes.push(sentence);
    }
  }
  const primaryCommand = item.commandIds[0]?.trim() || undefined;
  const existingCommand = leadingSkillCommand(body);
  const skill = primaryCommand ?? existingCommand;
  if (primaryCommand && existingCommand !== primaryCommand) {
    body = body ? `/${primaryCommand} ${body}` : `/${primaryCommand}`;
  }
  const combined = [...connectionPrefixes, body].filter(Boolean).join(" ");
  return { text: combined, ...(skill ? { skill } : {}) };
}

function buildQueuedUserMessage(item: QueuedMessageWire): {
  instruction: string;
  userMessage: Message;
  summaryText: string;
  skill?: string;
} {
  const { text: formatted, skill } = formatQueuedContent(item);
  const attachmentNames = item.attachments.map((att) => att.name);
  const summaryText =
    formatted ||
    (attachmentNames.length > 0 ? attachmentNames.join(", ") : "(attachment)");
  const instruction =
    formatted ||
    (attachmentNames.length > 0
      ? `Attached: ${attachmentNames.join(", ")}`
      : "");

  const parts: Array<
    | { type: "text"; text: string }
    | {
        type: "image" | "document";
        source: { type: "url"; value: string; mimeType?: string };
      }
  > = [];
  if (formatted) {
    parts.push({ type: "text", text: formatted });
  }
  for (const att of item.attachments) {
    parts.push({
      type: att.mimeType.startsWith("image/") ? "image" : "document",
      source: {
        type: "url",
        value: `/api/attachments/${att.id}`,
        mimeType: att.mimeType,
      },
    });
  }

  // Message id equals the queued item id so stale-sending recovery can verify whether
  // this exact item was already persisted in `local_thread_message`.
  const userMessage: Message = {
    id: item.id,
    role: "user",
    content:
      parts.length > 1 || item.attachments.length > 0 ? parts : formatted,
  };

  return {
    instruction,
    userMessage,
    summaryText,
    ...(skill ? { skill } : {}),
  };
}

/**
 * Coordinates open-app claims and server-side fallback draining for queued messages.
 *
 * When a channel becomes free, the drainer notifies open devices (`queueUpdated: true`) and
 * waits `clientClaimGraceMs` (8s by default) so an open app can claim the item and run it with
 * its frontend tools. If no device claims it within the grace window (e.g. phone closed), the
 * server claims it (`queued -> sending`), runs the turn, and marks it `sent` only on success.
 */
export function createChannelQueueDrainer(deps: {
  store: ChannelQueueStore;
  channelIdForThread: (
    threadId: string,
    actorId?: string,
  ) => Promise<string | null>;
  actorFor: (userId: string) => Promise<AgentActor>;
  channelOf: (
    actor: AgentActor,
    channelId: string,
  ) => Promise<{ threadId: string; agentIds: string[] } | null>;
  recordActivity: (
    actor: AgentActor,
    channelId: string,
    activity: { text: string; agentId: string | null; at: Date },
    source: { id: string },
  ) => Promise<unknown>;
  runTurn: TurnRunner;
  initiator: AuditInitiator;
  isChannelBusy?: (channelId: string) => Promise<boolean> | boolean;
  isThreadLive?: (threadId: string) => boolean;
  clientClaimGraceMs?: number;
  staleSendingMs?: number;
  now?: () => Date;
  schedule?: (fn: () => void, ms: number) => unknown;
  cancelSchedule?: (handle: unknown) => void;
}): ChannelQueueDrainer {
  const draining = new Set<string>();
  const pendingTimers = new Map<string, unknown>();
  const staleRecoveryTimers = new Map<string, unknown>();
  const graceMs = deps.clientClaimGraceMs ?? DEFAULT_CLIENT_CLAIM_GRACE_MS;
  const staleMs = deps.staleSendingMs ?? DEFAULT_STALE_SENDING_MS;
  const nowFn = deps.now ?? (() => new Date());
  const scheduleFn =
    deps.schedule ??
    ((fn: () => void, ms: number) => setTimeout(fn, ms) as unknown);
  const cancelScheduleFn =
    deps.cancelSchedule ??
    ((handle: unknown) =>
      clearTimeout(handle as ReturnType<typeof setTimeout>));

  function clearTimer(channelId: string) {
    const existing = pendingTimers.get(channelId);
    if (existing !== undefined) {
      cancelScheduleFn(existing);
      pendingTimers.delete(channelId);
    }
  }

  function clearStaleRecoveryTimer(channelId: string) {
    const existing = staleRecoveryTimers.get(channelId);
    if (existing !== undefined) {
      cancelScheduleFn(existing);
      staleRecoveryTimers.delete(channelId);
    }
  }

  function scheduleStaleRecovery(channelId: string, delayMs: number) {
    clearStaleRecoveryTimer(channelId);
    const handle = scheduleFn(
      () => {
        staleRecoveryTimers.delete(channelId);
        void onChannelBecameFree(channelId).catch((error) =>
          console.error(
            JSON.stringify({
              type: "channel-queue-stale-recovery-failed",
              channelId,
              error: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      },
      Math.max(0, delayMs),
    );
    staleRecoveryTimers.set(channelId, handle);
  }

  async function drainChannelNow(
    channelId: string,
    fallbackAgentId?: string,
  ): Promise<void> {
    clearTimer(channelId);
    clearStaleRecoveryTimer(channelId);
    if (draining.has(channelId)) return;
    draining.add(channelId);
    try {
      while (true) {
        await deps.store.recoverStaleSending({
          channelId,
          maxAgeMs: staleMs,
          now: nowFn(),
          isThreadLive: deps.isThreadLive,
        });
        if (deps.isChannelBusy && (await deps.isChannelBusy(channelId))) {
          break;
        }
        const claimed = await deps.store.claimNextForServer(
          channelId,
          "server",
        );
        if (!claimed) break;

        const actor = await deps.actorFor(claimed.userId);
        const channel = await deps.channelOf(actor, channelId);
        if (!channel) {
          const stillMember = await deps.store.isActiveMember(
            claimed.userId,
            channelId,
          );
          if (!stillMember) {
            await deps.store.cancelRemovedAuthorItem(channelId, claimed.id);
            continue;
          }
          await deps.store.recordError(
            channelId,
            "Could not resolve channel or agent for queued message.",
            claimed.id,
          );
          break;
        }
        let agentId: string | undefined;
        if (claimed.agentId && channel.agentIds.includes(claimed.agentId)) {
          agentId = claimed.agentId;
        } else if (channel.agentIds.length > 1) {
          const allowed = new Set(channel.agentIds);
          const bots = (await deps.store.listChannelBots(channelId)).filter(
            (bot) => allowed.has(bot.id),
          );
          agentId = mentionedPeers(claimed.content, bots, "")[0]?.id;
        }
        agentId = agentId ?? channel.agentIds[0] ?? fallbackAgentId;
        if (!agentId) {
          await deps.store.recordError(
            channelId,
            "Could not resolve channel or agent for queued message.",
            claimed.id,
          );
          break;
        }

        const { instruction, userMessage, summaryText, skill } =
          buildQueuedUserMessage(claimed);
        await deps.recordActivity(
          actor,
          channelId,
          { text: summaryText, agentId: null, at: nowFn() },
          { id: `channel-queue:${claimed.id}:user` },
        );

        try {
          const reply = await deps.runTurn({
            ownerUserId: actor.id,
            routineId: `channel-queue:${channelId}`,
            runId: `channel-queue:${claimed.id}`,
            agentId,
            threadId: channel.threadId,
            instruction,
            userMessage,
            ...(skill ? { skill } : {}),
            initiator: deps.initiator,
            telemetry: { trigger: "human" },
          });
          await deps.store.markSent(channelId, claimed.id);
          if (reply.replyText) {
            await deps.recordActivity(
              actor,
              channelId,
              { text: reply.replyText, agentId, at: nowFn() },
              { id: `channel-queue:${claimed.id}:assistant` },
            );
          }
        } catch (error) {
          const message =
            error instanceof Error && error.message
              ? error.message
              : "Failed to send queued message.";
          await deps.store.recordError(channelId, message, claimed.id);
          break;
        }
      }
    } finally {
      draining.delete(channelId);
    }
  }

  async function onChannelBecameFree(
    channelId: string,
    fallbackAgentId?: string,
  ): Promise<void> {
    await deps.store.recoverStaleSending({
      channelId,
      maxAgeMs: staleMs,
      now: nowFn(),
      isThreadLive: deps.isThreadLive,
    });
    if (deps.isChannelBusy && (await deps.isChannelBusy(channelId))) {
      return;
    }
    const ready = await deps.store.hasReadyQueued(channelId);
    if (!ready) return;

    await deps.store.notifyReady(channelId);
    if (graceMs <= 0) {
      await drainChannelNow(channelId, fallbackAgentId);
      return;
    }
    if (pendingTimers.has(channelId) || draining.has(channelId)) return;
    const handle = scheduleFn(() => {
      pendingTimers.delete(channelId);
      void drainChannelNow(channelId, fallbackAgentId).catch((error) =>
        console.error(
          JSON.stringify({
            type: "channel-queue-fallback-drain-failed",
            channelId,
            error: error instanceof Error ? error.message : String(error),
          }),
        ),
      );
    }, graceMs);
    pendingTimers.set(channelId, handle);
  }

  return {
    drainChannelNow,
    onChannelBecameFree,
    onClientClaimed(channelId) {
      clearTimer(channelId);
      scheduleStaleRecovery(channelId, staleMs);
    },
    async onClientSent(channelId) {
      clearStaleRecoveryTimer(channelId);
      await onChannelBecameFree(channelId);
    },
    async onEnqueued(channelId) {
      await onChannelBecameFree(channelId);
    },
    async onTurnFinished({ actorId, agentId, threadId, outcome }) {
      const channelId = await deps.channelIdForThread(threadId, actorId);
      if (!channelId) return;
      if (outcome === "error") {
        clearTimer(channelId);
        await deps.store.recordError(
          channelId,
          "The previous turn ended with an error. Queued messages were paused.",
        );
        return;
      }
      await deps.store.clearErrors(channelId);
      await onChannelBecameFree(channelId, agentId);
    },
    async recoverAndResumeOnStartup() {
      const now = nowFn();
      const recovery = await deps.store.recoverStaleSending({
        maxAgeMs: staleMs,
        now,
        isThreadLive: deps.isThreadLive,
        immediateServerClaims: true,
      });
      const clientClaims = await deps.store.listSendingClientClaims();
      const earliestByChannel = new Map<string, number>();
      for (const claim of clientClaims) {
        const at = claim.claimedAt.getTime();
        const prev = earliestByChannel.get(claim.channelId);
        if (prev === undefined || at < prev) {
          earliestByChannel.set(claim.channelId, at);
        }
      }
      for (const [channelId, claimedAtMs] of earliestByChannel) {
        const remainingMs = Math.max(0, claimedAtMs + staleMs - now.getTime());
        scheduleStaleRecovery(channelId, remainingMs);
      }
      const channelsToResume = await deps.store.listChannelsWithReadyQueued();
      for (const channelId of channelsToResume) {
        await onChannelBecameFree(channelId);
      }
      return recovery;
    },
  };
}
