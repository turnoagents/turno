/**
 * #744 — Agent requests Full Access (`Acesso total`) in a conversation.
 *
 * Rules enforced here:
 * 1. The agent calls `request_full_access({ reason, blockedAction })`.
 * 2. At most ONE open (`pending`) request per conversation (`ownerUserId` + `threadId` + `botId`).
 * 3. If a request was declined (`denied`) in a conversation, another request in the same
 *    conversation is refused until the person sends a new message (`userTurns` advances or
 *    `recordPersonMessage` is called).
 * 4. Only a human browser session may decide (`allow` / `deny`) or end (`endNow`) a request:
 *    agents, bots, routines, and API / OAuth bearer tokens receive HTTP 403.
 * 5. Respects the admin's `modeCap`: if `modeCap !== "full"`, the request cannot be approved and
 *    returns `blocked_by_admin` naming the administrator who can unlock it.
 * 6. When approved, `full` access applies ONLY to that conversation and that agent (`threadId` +
 *    `botId`), never changing global or per-agent default preferences, and reverts to
 *    `previousMode` when the conversation ends, when changed in the composer, or via the
 *    "encerrar agora" route.
 * 7. Every request, decision, admin block, and end is persisted in Postgres (`approval_full_access_requests`),
 *    written to the audit trail, and emitted as a `conversation.full_access` chat event for the card.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type {
  FullAccessAdminBlocker,
  FullAccessCardEventState,
  FullAccessChatEvent,
  FullAccessMode,
  FullAccessRequestRecord,
  FullAccessRequestView,
} from "../../../shared/conversation-logic";
import type { AuditEventInput, AuditStore } from "../audit";
import {
  type ChannelEventHub,
  deliverConversationLogicEvent,
} from "../channels/events";

export class FullAccessForbiddenCallerError extends Error {
  readonly status = 403 as const;
  readonly code = "human_session_required" as const;
  override name = "FullAccessForbiddenCallerError";
  constructor(
    message = "Only a signed-in person in a human session can decide or change Full Access.",
  ) {
    super(message);
  }
}

export class FullAccessRequestRefusedError extends Error {
  readonly status: 400 | 409;
  readonly code:
    | "already_pending"
    | "declined_until_next_user_message"
    | "invalid_request"
    | "request_not_pending";
  override name = "FullAccessRequestRefusedError";
  constructor(
    message: string,
    code:
      | "already_pending"
      | "declined_until_next_user_message"
      | "invalid_request"
      | "request_not_pending" = "invalid_request",
    status: 400 | 409 = 409,
  ) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export class FullAccessRequestNotFoundError extends Error {
  readonly status = 404 as const;
  readonly code = "full_access_request_not_found" as const;
  override name = "FullAccessRequestNotFoundError";
  constructor(message = "Full Access request not found.") {
    super(message);
  }
}

export class FullAccessModeCapBlockedError extends Error {
  readonly status = 403 as const;
  readonly code = "blocked_by_admin_mode_cap" as const;
  readonly blockedByAdmin: FullAccessAdminBlocker;
  override name = "FullAccessModeCapBlockedError";
  constructor(blockedByAdmin: FullAccessAdminBlocker) {
    super(blockedByAdmin.message);
    this.blockedByAdmin = blockedByAdmin;
  }
}

export type SessionCallerIdentity = {
  userId: string;
  /** True when the request was authenticated via an `oba_` OAuth / API bearer token. */
  viaApiToken?: boolean;
  /** True when the caller is an agent, bot, or internal worker token. */
  isAgentOrBot?: boolean;
  initiatorKind?: string;
};

/**
 * Verifies that the caller is an interactive human session and not an agent, bot, or API token (#744).
 */
export function assertHumanSessionCaller(
  caller: SessionCallerIdentity | null | undefined,
  botId?: string,
): void {
  if (!caller || typeof caller.userId !== "string" || !caller.userId.trim()) {
    throw new FullAccessForbiddenCallerError();
  }
  if (caller.viaApiToken === true) {
    throw new FullAccessForbiddenCallerError(
      "API and OAuth tokens cannot approve or modify Full Access requests.",
    );
  }
  if (caller.isAgentOrBot === true) {
    throw new FullAccessForbiddenCallerError(
      "An agent or bot cannot approve or modify its own Full Access request.",
    );
  }
  if (
    caller.initiatorKind &&
    caller.initiatorKind !== "person" &&
    caller.initiatorKind !== "human_session"
  ) {
    throw new FullAccessForbiddenCallerError(
      "Only a direct human session can decide a Full Access request.",
    );
  }
  if (botId && caller.userId === botId) {
    throw new FullAccessForbiddenCallerError(
      "An agent cannot approve its own Full Access request.",
    );
  }
}

function conversationKey(
  ownerUserId: string,
  threadId: string,
  botId: string,
): string {
  return `${ownerUserId}::${threadId}::${botId}`;
}

function buildAdminBlocker(
  modeCap: FullAccessMode,
  admin: { name: string | null; email: string } | null | undefined,
): FullAccessAdminBlocker {
  const adminLabel = admin?.name?.trim() || admin?.email?.trim() || null;
  const message = adminLabel
    ? `O acesso total está bloqueado pelo administrador (teto atual: ${modeCap}). Apenas ${adminLabel} pode liberar Acesso total.`
    : `O acesso total está bloqueado pelo administrador (teto atual: ${modeCap}). Apenas um administrador pode liberar Acesso total.`;
  return {
    modeCap,
    adminName: admin?.name ?? null,
    adminEmail: admin?.email ?? null,
    message,
  };
}

/**
 * Durable Postgres store interface for `approval_full_access_requests` (#744).
 */
export type FullAccessRequestStore = {
  save(record: FullAccessRequestRecord): Promise<void>;
  getById(id: string): Promise<FullAccessRequestRecord | null>;
  listActive(): Promise<FullAccessRequestRecord[]>;
};

export function createPostgresFullAccessRequestStore(database: {
  // biome-ignore lint/suspicious/noExplicitAny: works with Drizzle database or any SQL executor
  execute: (query: any) => Promise<any>;
}): FullAccessRequestStore {
  function rowToRecord(row: Record<string, unknown>): FullAccessRequestRecord {
    const parseIso = (val: unknown): string | null => {
      if (!val) return null;
      if (val instanceof Date) return val.toISOString();
      return String(val);
    };
    const parseNum = (val: unknown): number | null => {
      if (val === null || val === undefined) return null;
      const n = Number(val);
      return Number.isFinite(n) ? n : null;
    };
    let blocker: FullAccessAdminBlocker | null = null;
    if (row.blocked_by_admin && typeof row.blocked_by_admin === "object") {
      blocker = row.blocked_by_admin as FullAccessAdminBlocker;
    } else if (typeof row.blocked_by_admin === "string") {
      try {
        blocker = JSON.parse(row.blocked_by_admin) as FullAccessAdminBlocker;
      } catch {
        blocker = null;
      }
    }
    return {
      id: String(row.id),
      ownerUserId: String(row.owner_user_id),
      threadId: String(row.thread_id),
      channelId: row.channel_id ? String(row.channel_id) : null,
      botId: String(row.bot_id),
      reason: String(row.reason),
      blockedAction: String(row.blocked_action),
      status: String(row.status) as FullAccessRequestRecord["status"],
      previousMode: String(row.previous_mode) as FullAccessMode,
      effectiveMode: String(row.effective_mode) as FullAccessMode,
      decidedByUserId: row.decided_by_user_id
        ? String(row.decided_by_user_id)
        : null,
      decidedAt: parseIso(row.decided_at),
      endedAt: parseIso(row.ended_at),
      endedReason:
        (row.ended_reason as FullAccessRequestRecord["endedReason"]) ?? null,
      blockedByAdmin: blocker,
      userTurnsAtRequest: parseNum(row.user_turns_at_request) ?? 0,
      userTurnsAtDecision: parseNum(row.user_turns_at_decision),
      createdAt: parseIso(row.created_at) ?? new Date().toISOString(),
    };
  }

  return {
    async save(record) {
      const blockedJson = record.blockedByAdmin
        ? JSON.stringify(record.blockedByAdmin)
        : null;
      await database.execute({
        text: `
          INSERT INTO approval_full_access_requests (
            id, owner_user_id, thread_id, channel_id, bot_id, reason, blocked_action,
            status, previous_mode, effective_mode, decided_by_user_id, decided_at,
            ended_at, ended_reason, blocked_by_admin, user_turns_at_request,
            user_turns_at_decision, created_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,$16,$17,$18)
          ON CONFLICT (id) DO UPDATE SET
            status = EXCLUDED.status,
            effective_mode = EXCLUDED.effective_mode,
            decided_by_user_id = EXCLUDED.decided_by_user_id,
            decided_at = EXCLUDED.decided_at,
            ended_at = EXCLUDED.ended_at,
            ended_reason = EXCLUDED.ended_reason,
            blocked_by_admin = EXCLUDED.blocked_by_admin,
            user_turns_at_decision = EXCLUDED.user_turns_at_decision
        `,
        values: [
          record.id,
          record.ownerUserId,
          record.threadId,
          record.channelId,
          record.botId,
          record.reason,
          record.blockedAction,
          record.status,
          record.previousMode,
          record.effectiveMode,
          record.decidedByUserId,
          record.decidedAt,
          record.endedAt,
          record.endedReason,
          blockedJson,
          String(record.userTurnsAtRequest),
          record.userTurnsAtDecision !== null
            ? String(record.userTurnsAtDecision)
            : null,
          record.createdAt,
        ],
      });
    },

    async getById(id) {
      try {
        const rows = (await database.execute({
          text: `SELECT * FROM approval_full_access_requests WHERE id = $1 LIMIT 1`,
          values: [id],
        })) as Array<Record<string, unknown>>;
        return rows[0] ? rowToRecord(rows[0]) : null;
      } catch {
        return null;
      }
    },

    async listActive() {
      try {
        const rows = (await database.execute({
          text: `SELECT * FROM approval_full_access_requests ORDER BY created_at ASC`,
          values: [],
        })) as Array<Record<string, unknown>>;
        return Array.isArray(rows) ? rows.map(rowToRecord) : [];
      } catch {
        return [];
      }
    },
  };
}

export function createFullAccessRequestService(options?: {
  store?: FullAccessRequestStore;
  auditStore?: AuditStore;
  channelEvents?: ChannelEventHub;
  onChatEvent?: (event: FullAccessChatEvent) => void;
  onApproved?: (request: FullAccessRequestRecord) => Promise<void> | void;
  getModeCap?: () => Promise<FullAccessMode> | FullAccessMode;
  getBaseMode?: (
    ownerUserId: string,
    botId: string,
  ) => Promise<FullAccessMode> | FullAccessMode;
  getActiveAdmin?: () =>
    | Promise<{ name: string | null; email: string } | null>
    | { name: string | null; email: string }
    | null;
  now?: () => Date;
}) {
  const clock = options?.now ?? (() => new Date());
  const requestsById = new Map<string, FullAccessRequestRecord>();
  const latestByConversation = new Map<string, FullAccessRequestRecord>();
  const activeGrantByConversation = new Map<string, FullAccessRequestRecord>();
  const humanTurnCounter = new Map<string, number>();
  const inflightRequests = new Map<string, Promise<unknown>>();
  const emittedEvents: FullAccessChatEvent[] = [];

  async function persistRecord(record: FullAccessRequestRecord): Promise<void> {
    if (!options?.store) return;
    try {
      await options.store.save(record);
    } catch (error) {
      // The database is the source after a restart: a decision that was not written must fail the
      // route instead of leaving an in-memory grant the process will forget.
      const pgCode =
        error && typeof error === "object" && "code" in error
          ? String((error as { code?: unknown }).code)
          : "";
      if (pgCode === "23505") {
        throw new FullAccessRequestRefusedError(
          "There is already an open Full Access request waiting for the person in this conversation.",
          "already_pending",
          409,
        );
      }
      console.error(
        JSON.stringify({
          type: "full_access_persist_failed",
          requestId: record.id,
          state: record.status,
          error: error instanceof Error ? error.name : "unknown",
        }),
      );
      throw new Error("Could not save the Full Access request.");
    }
  }

  async function recordAudit(input: {
    action:
      | "full_access.requested"
      | "full_access.approved"
      | "full_access.denied"
      | "full_access.blocked_by_admin"
      | "full_access.ended";
    request: FullAccessRequestRecord;
    actorUserId?: string;
    extra?: Record<string, unknown>;
  }): Promise<void> {
    if (!options?.auditStore) return;
    const eventType: AuditEventInput["eventType"] =
      input.action === "full_access.approved" ||
      input.action === "full_access.denied"
        ? "approval.person_decided"
        : input.action === "full_access.ended"
          ? "approval.withdrawn"
          : "approval.evaluated";
    await options.auditStore.insert({
      eventType,
      targetType: "full_access_request",
      targetId: input.request.id,
      ...(input.actorUserId ? { actorUserId: input.actorUserId } : {}),
      payload: {
        kind: input.action,
        requestId: input.request.id,
        threadId: input.request.threadId,
        ...(input.request.channelId
          ? { channelId: input.request.channelId }
          : {}),
        bot: input.request.botId,
        ownerUserId: input.request.ownerUserId,
        reason: input.request.reason,
        blockedAction: input.request.blockedAction,
        previousMode: input.request.previousMode,
        effectiveMode: input.request.effectiveMode,
        status: input.request.status,
        ...(input.request.decidedByUserId
          ? { decidedBy: input.request.decidedByUserId }
          : {}),
        ...(input.request.blockedByAdmin
          ? { blockedByAdmin: input.request.blockedByAdmin }
          : {}),
        ...(input.extra ?? {}),
      },
    });
  }

  function emitCardEvent(
    state: FullAccessCardEventState,
    request: FullAccessRequestRecord,
  ): FullAccessChatEvent {
    const event: FullAccessChatEvent = {
      type: "conversation.full_access",
      state,
      threadId: request.threadId,
      botId: request.botId,
      request: { ...request },
    };
    emittedEvents.push(event);
    options?.onChatEvent?.(event);
    deliverConversationLogicEvent(options?.channelEvents, {
      channelId: request.channelId || request.threadId,
      threadId: request.threadId,
      memberIds: [request.ownerUserId],
      fullAccess: event,
    });
    return event;
  }

  return {
    events: () => [...emittedEvents],

    async hydrate(): Promise<void> {
      if (!options?.store) return;
      const rows = await options.store.listActive();
      for (const record of rows) {
        const key = conversationKey(
          record.ownerUserId,
          record.threadId,
          record.botId,
        );
        requestsById.set(record.id, record);
        latestByConversation.set(key, record);
        const restoredTurns = Math.max(
          humanTurnCounter.get(key) ?? 0,
          record.userTurnsAtDecision ?? 0,
          record.userTurnsAtRequest ?? 0,
        );
        humanTurnCounter.set(key, restoredTurns);
        if (record.status === "approved") {
          activeGrantByConversation.set(key, record);
        } else {
          activeGrantByConversation.delete(key);
        }
      }
    },

    recordPersonMessage(input: {
      ownerUserId: string;
      threadId: string;
      botId: string;
    }): number {
      const key = conversationKey(
        input.ownerUserId,
        input.threadId,
        input.botId,
      );
      const next = (humanTurnCounter.get(key) ?? 0) + 1;
      humanTurnCounter.set(key, next);
      return next;
    },

    async requestFullAccess(input: {
      ownerUserId: string;
      threadId: string;
      channelId?: string | null;
      botId: string;
      reason: string;
      blockedAction: string;
      previousMode?: FullAccessMode;
      modeCap?: FullAccessMode;
      userTurns?: number;
    }): Promise<{
      request: FullAccessRequestView;
      event: FullAccessChatEvent | null;
    }> {
      const reason =
        typeof input.reason === "string" ? input.reason.trim() : "";
      const blockedAction =
        typeof input.blockedAction === "string"
          ? input.blockedAction.trim()
          : "";
      if (!reason || !blockedAction) {
        throw new FullAccessRequestRefusedError(
          "Both a short reason and the blockedAction are required to request Full Access.",
          "invalid_request",
          400,
        );
      }

      const key = conversationKey(
        input.ownerUserId,
        input.threadId,
        input.botId,
      );
      const currentTurns =
        input.userTurns !== undefined
          ? input.userTurns
          : (humanTurnCounter.get(key) ?? 0);
      humanTurnCounter.set(
        key,
        Math.max(humanTurnCounter.get(key) ?? 0, currentTurns),
      );

      // P2-3: if an active grant already exists for this (owner, thread, bot), return already_full
      // without opening a new pending card or overwriting the active grant.
      const activeGrant = activeGrantByConversation.get(key);
      if (activeGrant && activeGrant.status === "approved") {
        return {
          request: { ...activeGrant, status: "already_full" as const },
          event: null,
        };
      }

      // P2-1: atomic single-flight guard before any await so concurrent requests cannot both open pending cards.
      if (inflightRequests.has(key)) {
        throw new FullAccessRequestRefusedError(
          "There is already an open Full Access request waiting for the person in this conversation.",
          "already_pending",
          409,
        );
      }

      const existing = latestByConversation.get(key);
      if (existing) {
        if (existing.status === "pending") {
          throw new FullAccessRequestRefusedError(
            "There is already an open Full Access request waiting for the person in this conversation.",
            "already_pending",
            409,
          );
        }
        if (
          existing.status === "denied" &&
          existing.userTurnsAtDecision !== null &&
          currentTurns <= existing.userTurnsAtDecision
        ) {
          throw new FullAccessRequestRefusedError(
            "The person already declined Full Access in this conversation. Do not ask again until the person sends a new message.",
            "declined_until_next_user_message",
            409,
          );
        }
      }

      let releaseInflight!: () => void;
      const inflight = new Promise<void>((resolve) => {
        releaseInflight = resolve;
      });
      inflightRequests.set(key, inflight);
      try {
        const previousMode =
          input.previousMode ??
          (await options?.getBaseMode?.(input.ownerUserId, input.botId)) ??
          "auto";
        const modeCap =
          input.modeCap ?? (await options?.getModeCap?.()) ?? "full";
        const nowIso = clock().toISOString();

        if (modeCap !== "full") {
          const admin = await options?.getActiveAdmin?.();
          const blocker = buildAdminBlocker(modeCap, admin);
          const blockedRecord: FullAccessRequestRecord = {
            id: `far_${randomUUID()}`,
            ownerUserId: input.ownerUserId,
            threadId: input.threadId,
            channelId: input.channelId ?? null,
            botId: input.botId,
            reason: reason.slice(0, 280),
            blockedAction: blockedAction.slice(0, 280),
            status: "blocked_by_admin",
            previousMode,
            effectiveMode: previousMode,
            decidedByUserId: null,
            decidedAt: nowIso,
            endedAt: null,
            endedReason: null,
            blockedByAdmin: blocker,
            userTurnsAtRequest: currentTurns,
            userTurnsAtDecision: currentTurns,
            createdAt: nowIso,
          };
          requestsById.set(blockedRecord.id, blockedRecord);
          latestByConversation.set(key, blockedRecord);
          await persistRecord(blockedRecord);
          await recordAudit({
            action: "full_access.blocked_by_admin",
            request: blockedRecord,
          });
          const event = emitCardEvent("blocked_by_admin", blockedRecord);
          return { request: blockedRecord, event };
        }

        const record: FullAccessRequestRecord = {
          id: `far_${randomUUID()}`,
          ownerUserId: input.ownerUserId,
          threadId: input.threadId,
          channelId: input.channelId ?? null,
          botId: input.botId,
          reason: reason.slice(0, 280),
          blockedAction: blockedAction.slice(0, 280),
          status: "pending",
          previousMode,
          effectiveMode: previousMode,
          decidedByUserId: null,
          decidedAt: null,
          endedAt: null,
          endedReason: null,
          blockedByAdmin: null,
          userTurnsAtRequest: currentTurns,
          userTurnsAtDecision: null,
          createdAt: nowIso,
        };
        requestsById.set(record.id, record);
        latestByConversation.set(key, record);
        await persistRecord(record);
        await recordAudit({
          action: "full_access.requested",
          request: record,
        });
        const event = emitCardEvent("requested", record);
        return { request: record, event };
      } finally {
        inflightRequests.delete(key);
        releaseInflight();
      }
    },

    async decide(input: {
      requestId: string;
      decision: "allow" | "deny";
      caller: SessionCallerIdentity;
      modeCap?: FullAccessMode;
      userTurns?: number;
    }): Promise<{
      request: FullAccessRequestRecord;
      event: FullAccessChatEvent | null;
    }> {
      let record = requestsById.get(input.requestId);
      if (!record && options?.store) {
        const loaded = await options.store.getById(input.requestId);
        if (loaded) {
          record = loaded;
          requestsById.set(loaded.id, loaded);
        }
      }
      assertHumanSessionCaller(input.caller, record?.botId);
      if (!record || record.ownerUserId !== input.caller.userId) {
        throw new FullAccessRequestNotFoundError();
      }
      if (record.status !== "pending") {
        throw new FullAccessRequestRefusedError(
          "This Full Access request has already been decided.",
          "request_not_pending",
          409,
        );
      }

      const key = conversationKey(
        record.ownerUserId,
        record.threadId,
        record.botId,
      );
      const currentTurns =
        input.userTurns !== undefined
          ? input.userTurns
          : (humanTurnCounter.get(key) ?? record.userTurnsAtRequest);
      const nowIso = clock().toISOString();

      if (input.decision === "allow") {
        const modeCap =
          input.modeCap ?? (await options?.getModeCap?.()) ?? "full";
        if (modeCap !== "full") {
          const admin = await options?.getActiveAdmin?.();
          const blocker = buildAdminBlocker(modeCap, admin);
          record.status = "blocked_by_admin";
          record.effectiveMode = record.previousMode;
          record.decidedByUserId = input.caller.userId;
          record.decidedAt = nowIso;
          record.userTurnsAtDecision = currentTurns;
          record.blockedByAdmin = blocker;
          await persistRecord(record);
          await recordAudit({
            action: "full_access.blocked_by_admin",
            request: record,
            actorUserId: input.caller.userId,
          });
          emitCardEvent("blocked_by_admin", record);
          throw new FullAccessModeCapBlockedError(blocker);
        }

        record.status = "approved";
        record.effectiveMode = "full";
        record.decidedByUserId = input.caller.userId;
        record.decidedAt = nowIso;
        record.userTurnsAtDecision = currentTurns;
        activeGrantByConversation.set(key, record);
        await persistRecord(record);
        // P2-2: if the conversation ended while persistRecord was awaiting, end wins. The
        // comparison is widened because `endForConversation` mutates the same record object during
        // the await; TypeScript still sees the "approved" assignment above.
        const endedWhilePersisting =
          (record.status as FullAccessRequestRecord["status"]) === "ended" ||
          latestByConversation.get(key)?.status === "ended" ||
          activeGrantByConversation.get(key)?.id !== record.id;
        if (endedWhilePersisting) {
          return { request: { ...record }, event: null };
        }
        await recordAudit({
          action: "full_access.approved",
          request: record,
          actorUserId: input.caller.userId,
        });
        await options?.onApproved?.(record);
        const event = emitCardEvent("approved", record);
        return { request: { ...record }, event };
      }

      // decision === "deny" ("Agora não")
      record.status = "denied";
      record.effectiveMode = record.previousMode;
      record.decidedByUserId = input.caller.userId;
      record.decidedAt = nowIso;
      record.userTurnsAtDecision = currentTurns;
      activeGrantByConversation.delete(key);
      await persistRecord(record);
      await recordAudit({
        action: "full_access.denied",
        request: record,
        actorUserId: input.caller.userId,
      });
      const event = emitCardEvent("denied", record);
      return { request: { ...record }, event };
    },

    isConversationFullAccessActive(input: {
      ownerUserId: string;
      threadId?: string | null;
      botId: string;
      modeCap?: FullAccessMode;
    }): boolean {
      if (!input.threadId) return false;
      if (input.modeCap && input.modeCap !== "full") return false;
      const key = conversationKey(
        input.ownerUserId,
        input.threadId,
        input.botId,
      );
      const active = activeGrantByConversation.get(key);
      return Boolean(active && active.status === "approved");
    },

    effectiveModeFor(input: {
      ownerUserId: string;
      threadId?: string | null;
      botId: string;
      baseMode: FullAccessMode;
      modeCap?: FullAccessMode;
    }): FullAccessMode {
      if (
        this.isConversationFullAccessActive({
          ownerUserId: input.ownerUserId,
          threadId: input.threadId,
          botId: input.botId,
          modeCap: input.modeCap,
        })
      ) {
        return "full";
      }
      return input.baseMode;
    },

    async stateForConversation(input: {
      ownerUserId: string;
      threadId: string;
      botId: string;
      /** The person's normal mode; read from the approval preferences when omitted. */
      baseMode?: FullAccessMode;
    }): Promise<{
      active: boolean;
      effectiveMode: FullAccessMode;
      previousMode: FullAccessMode;
      request: FullAccessRequestRecord | null;
    }> {
      const key = conversationKey(
        input.ownerUserId,
        input.threadId,
        input.botId,
      );
      const active = activeGrantByConversation.get(key);
      const latest = latestByConversation.get(key) ?? null;
      const baseMode =
        input.baseMode ??
        (await options?.getBaseMode?.(input.ownerUserId, input.botId)) ??
        "auto";
      if (active && active.status === "approved") {
        return {
          active: true,
          effectiveMode: "full",
          previousMode: active.previousMode,
          request: { ...active },
        };
      }
      return {
        active: false,
        // After "Encerrar agora"/denial the record names the mode the person returned to.
        effectiveMode: latest?.effectiveMode ?? baseMode,
        previousMode: latest?.previousMode ?? baseMode,
        request: latest ? { ...latest } : null,
      };
    },

    async endForConversation(input: {
      ownerUserId: string;
      threadId: string;
      botId?: string;
      reason: "person_ended" | "composer_mode_changed" | "conversation_ended";
      caller?: SessionCallerIdentity;
      nextMode?: FullAccessMode;
    }): Promise<{
      ended: boolean;
      restoredMode: FullAccessMode;
      request: FullAccessRequestRecord | null;
      event: FullAccessChatEvent | null;
    }> {
      if (input.reason === "person_ended" || input.caller) {
        assertHumanSessionCaller(input.caller, input.botId);
        if (input.caller && input.caller.userId !== input.ownerUserId) {
          throw new FullAccessRequestNotFoundError();
        }
      }

      const matching: Array<[string, FullAccessRequestRecord]> = [];
      const seenIds = new Set<string>();
      for (const [key, grant] of activeGrantByConversation.entries()) {
        if (
          grant.ownerUserId === input.ownerUserId &&
          grant.threadId === input.threadId &&
          (!input.botId || grant.botId === input.botId)
        ) {
          matching.push([key, grant]);
          seenIds.add(grant.id);
        }
      }
      // P3-3: also close any still-pending request for this conversation so it cannot be decided later.
      for (const [key, rec] of latestByConversation.entries()) {
        if (
          rec.status === "pending" &&
          !seenIds.has(rec.id) &&
          rec.ownerUserId === input.ownerUserId &&
          rec.threadId === input.threadId &&
          (!input.botId || rec.botId === input.botId)
        ) {
          matching.push([key, rec]);
          seenIds.add(rec.id);
        }
      }

      if (matching.length === 0) {
        const fallbackMode = input.nextMode ?? "auto";
        return {
          ended: false,
          restoredMode: fallbackMode,
          request: null,
          event: null,
        };
      }

      let lastRecord: FullAccessRequestRecord | null = null;
      let lastEvent: FullAccessChatEvent | null = null;
      const nowIso = clock().toISOString();

      for (const [key, grant] of matching) {
        activeGrantByConversation.delete(key);
        const restored = input.nextMode ?? grant.previousMode;
        grant.status = "ended";
        grant.effectiveMode = restored;
        grant.endedAt = nowIso;
        grant.endedReason = input.reason;
        await persistRecord(grant);
        await recordAudit({
          action: "full_access.ended",
          request: grant,
          ...(input.caller?.userId ? { actorUserId: input.caller.userId } : {}),
          extra: {
            endedReason: input.reason,
            restoredMode: restored,
          },
        });
        lastEvent = emitCardEvent("ended", grant);
        lastRecord = { ...grant };
      }

      return {
        ended: true,
        restoredMode: lastRecord?.effectiveMode ?? input.nextMode ?? "auto",
        request: lastRecord,
        event: lastEvent,
      };
    },
  };
}

export type FullAccessRequestService = ReturnType<
  typeof createFullAccessRequestService
>;

/**
 * Headless/agent tool definition for `request_full_access({ reason, blockedAction })` (#744).
 * Compatible with `GrantedTool` in `server/src/copilot.ts` and direct tool invocations.
 */
export function createRequestFullAccessTool(options: {
  service: FullAccessRequestService;
  ownerUserId: string;
  threadId: string;
  channelId?: string | null;
  /** Resolves the current channel at call time; used when the card is emitted from a tool. */
  resolveChannelId?: () => Promise<string | null> | string | null;
  botId: string;
  previousMode?: FullAccessMode;
  modeCap?: FullAccessMode;
  getUserTurns?: () => number;
}) {
  return {
    ref: "request_full_access",
    name: "request_full_access",
    description:
      "Ask the person in this conversation to temporarily grant Full Access (Acesso total) for this conversation when your current approval mode (Manual or Auto) blocks a required action. Provide a short one-sentence reason and the blockedAction. At most one request may be open at a time, and if declined you must not ask again until the person sends a new message.",
    parameters: z.object({
      reason: z
        .string()
        .describe(
          "Short one-sentence explanation of why Full Access is needed.",
        ),
      blockedAction: z
        .string()
        .describe("The specific action or command that required Full Access."),
    }),
    execute: async (rawArgs: unknown) => {
      const args = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as {
        reason?: string;
        blockedAction?: string;
      };
      const resolvedChannelId =
        options.channelId ??
        (options.resolveChannelId
          ? await Promise.resolve(options.resolveChannelId()).catch(() => null)
          : null);
      const { request } = await options.service.requestFullAccess({
        ownerUserId: options.ownerUserId,
        threadId: options.threadId,
        channelId: resolvedChannelId,
        botId: options.botId,
        reason: args.reason ?? "",
        blockedAction: args.blockedAction ?? "",
        ...(options.previousMode ? { previousMode: options.previousMode } : {}),
        ...(options.modeCap ? { modeCap: options.modeCap } : {}),
        ...(options.getUserTurns ? { userTurns: options.getUserTurns() } : {}),
      });
      if (request.status === "already_full") {
        return JSON.stringify({
          ok: true,
          status: "already_full",
          requestId: request.id,
          message: "Full Access is already active for this conversation.",
        });
      }
      if (request.status === "blocked_by_admin") {
        return JSON.stringify({
          ok: false,
          status: "blocked_by_admin",
          requestId: request.id,
          blockedByAdmin: request.blockedByAdmin,
          message:
            request.blockedByAdmin?.message ??
            "Full Access is blocked by the administrator's mode cap.",
        });
      }
      return JSON.stringify({
        ok: true,
        status: "pending",
        requestId: request.id,
        message:
          "Full Access request sent to the person in this conversation. Wait for their decision on the card.",
      });
    },
  };
}
