import { randomUUID } from "node:crypto";
import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import type { Database } from "../db/client";
import { agents, users } from "../db/schema/core";
import { agentProfiles } from "../db/schema/coworker";
import {
  type DeliveryChallenge,
  deliveryAccounts,
  deliveryBindings,
  deliveryChallenges,
  deliveryContacts,
  deliveryInbox,
  deliveryOutbox,
  pushDevices,
  webPushSubscriptions,
} from "../db/schema/delivery";
import {
  proactiveSettings,
  proactiveSuggestions,
} from "../db/schema/proactive";
import { workItems } from "../db/schema/work";
import {
  type BindingTransport,
  type DeliveryAccount,
  type DeliveryAccountStatus,
  type DeliveryAccountTransport,
  type DeliveryAudience,
  type DeliveryBinding,
  type DeliveryContact,
  type DeliveryKind,
  DeliveryNotFoundError,
  DeliveryRefusedError,
  type DeliveryScope,
  type DeliveryState,
  type PushDevice,
  type WebPushSubscription,
} from "./types";
export function createDeliveryStore(database: Database) {
  async function enqueue(
    db: Pick<Database, "insert" | "execute">,
    kind: string,
    key: string,
    runAt?: Date,
  ) {
    await db
      .insert(workItems)
      .values({ kind, key, payload: {}, ...(runAt ? { runAt } : {}) })
      .onConflictDoNothing();
    await db.execute(sql`select pg_notify('openbot_work_offered', ${kind})`);
  }
  return {
    async account(id: string): Promise<DeliveryAccount | null> {
      return (
        (
          await database
            .select()
            .from(deliveryAccounts)
            .where(eq(deliveryAccounts.id, id))
        )[0] ?? null
      );
    },
    async accountByExternal(
      transport: DeliveryAccountTransport,
      externalId: string,
    ): Promise<DeliveryAccount | null> {
      return (
        (
          await database
            .select()
            .from(deliveryAccounts)
            .where(
              and(
                eq(deliveryAccounts.transport, transport),
                eq(deliveryAccounts.externalId, externalId),
              ),
            )
        )[0] ?? null
      );
    },
    async accountsFor(owner: string): Promise<DeliveryAccount[]> {
      return database
        .select()
        .from(deliveryAccounts)
        .where(eq(deliveryAccounts.ownerUserId, owner))
        .orderBy(desc(deliveryAccounts.createdAt));
    },
    async activeAccounts(
      transport?: DeliveryAccountTransport,
    ): Promise<DeliveryAccount[]> {
      return database
        .select()
        .from(deliveryAccounts)
        .where(
          and(
            inArray(deliveryAccounts.status, [
              "connected",
              "pairing",
              "action_required",
            ]),
            ...(transport ? [eq(deliveryAccounts.transport, transport)] : []),
          ),
        )
        .orderBy(asc(deliveryAccounts.createdAt));
    },
    async createAccount(input: {
      ownerUserId: string;
      ownerType: "person" | "company";
      agentId?: string | null;
      transport: DeliveryAccountTransport;
      mode: "personal" | "company";
      externalId: string;
      label: string;
      credentialId?: string | null;
      config?: Record<string, unknown>;
      status?: DeliveryAccountStatus;
    }): Promise<DeliveryAccount> {
      const [row] = await database
        .insert(deliveryAccounts)
        .values({
          id: `da_${randomUUID()}`,
          ownerUserId: input.ownerUserId,
          ownerType: input.ownerType,
          agentId: input.agentId ?? null,
          transport: input.transport,
          mode: input.mode,
          externalId: input.externalId,
          label: input.label,
          credentialId: input.credentialId ?? null,
          config: input.config ?? {},
          status: input.status ?? "pairing",
        })
        .returning();
      if (!row) throw new DeliveryRefusedError("Account could not be created.");
      return row;
    },
    async updateAccount(
      id: string,
      patch: Partial<
        Pick<
          DeliveryAccount,
          | "agentId"
          | "label"
          | "credentialId"
          | "config"
          | "status"
          | "lastErrorCode"
          | "lastErrorAt"
        >
      >,
    ): Promise<DeliveryAccount | null> {
      const [row] = await database
        .update(deliveryAccounts)
        .set({ ...patch, updatedAt: new Date() })
        .where(eq(deliveryAccounts.id, id))
        .returning();
      return row ?? null;
    },
    /**
     * Who answers on a connected account, changed in place.
     *
     * A personal account is one conversation, so its binding moves with it. A company account only
     * changes the Bot that takes NEW customers: each customer already has a conversation with the
     * Bot that answered them, and moving those would hand one Bot another's history.
     */
    async retargetAccount(
      account: DeliveryAccount,
      scope: DeliveryScope,
    ): Promise<void> {
      await database.transaction(async (tx) => {
        await tx
          .update(deliveryAccounts)
          .set({ agentId: scope.agentId, updatedAt: new Date() })
          .where(
            and(
              eq(deliveryAccounts.id, account.id),
              eq(deliveryAccounts.ownerUserId, scope.ownerUserId),
            ),
          );
        if (account.mode !== "personal") return;
        await tx
          .update(deliveryBindings)
          .set({
            channelId: scope.channelId,
            agentId: scope.agentId,
            threadId: scope.threadId,
          })
          .where(
            and(
              eq(deliveryBindings.accountId, account.id),
              eq(deliveryBindings.ownerUserId, scope.ownerUserId),
              eq(deliveryBindings.audience, "owner"),
              eq(deliveryBindings.enabled, true),
            ),
          );
      });
    },
    async setAccountStatus(
      id: string,
      status: DeliveryAccountStatus,
      errorCode: string | null = null,
    ): Promise<void> {
      await database
        .update(deliveryAccounts)
        .set({
          status,
          lastErrorCode: errorCode,
          lastErrorAt: errorCode ? new Date() : null,
          updatedAt: new Date(),
        })
        .where(eq(deliveryAccounts.id, id));
    },
    async contact(
      accountId: string,
      address: string,
    ): Promise<DeliveryContact | null> {
      return (
        (
          await database
            .select()
            .from(deliveryContacts)
            .where(
              and(
                eq(deliveryContacts.accountId, accountId),
                eq(deliveryContacts.address, address),
              ),
            )
        )[0] ?? null
      );
    },
    async contactById(id: string): Promise<DeliveryContact | null> {
      return (
        (
          await database
            .select()
            .from(deliveryContacts)
            .where(eq(deliveryContacts.id, id))
        )[0] ?? null
      );
    },
    /**
     * A message from outside: the first one is what lets us ever answer. The owner stays the one
     * from the insert; a later stranger cannot take a contact over by writing to it.
     */
    async upsertContactInbound(input: {
      accountId: string;
      ownerUserId: string;
      address: string;
      addressAlt?: string | null;
      displayName?: string | null;
      verified: boolean;
    }): Promise<DeliveryContact> {
      const [row] = await database
        .insert(deliveryContacts)
        .values({
          id: `dc_${randomUUID()}`,
          accountId: input.accountId,
          ownerUserId: input.ownerUserId,
          address: input.address,
          addressAlt: input.addressAlt ?? null,
          displayName: input.displayName ?? null,
          firstInboundAt: new Date(),
          lastInboundAt: new Date(),
          verifiedAt: input.verified ? new Date() : null,
          optInSource: "inbound",
        })
        .onConflictDoUpdate({
          target: [deliveryContacts.accountId, deliveryContacts.address],
          set: {
            addressAlt: input.addressAlt ?? sql`${deliveryContacts.addressAlt}`,
            displayName:
              input.displayName ?? sql`${deliveryContacts.displayName}`,
            lastInboundAt: new Date(),
            verifiedAt: input.verified
              ? sql`coalesce(${deliveryContacts.verifiedAt}, now())`
              : sql`${deliveryContacts.verifiedAt}`,
            optInSource: sql`coalesce(${deliveryContacts.optInSource}, 'inbound')`,
            updatedAt: new Date(),
          },
        })
        .returning();
      if (!row) throw new DeliveryRefusedError("Contact could not be saved.");
      return row;
    },
    async setContactOptOut(
      accountId: string,
      address: string,
      optedOut: boolean,
    ): Promise<number> {
      const rows = await database
        .update(deliveryContacts)
        .set({
          optedOutAt: optedOut ? new Date() : null,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(deliveryContacts.accountId, accountId),
            eq(deliveryContacts.address, address),
          ),
        )
        .returning({ id: deliveryContacts.id });
      return rows.length;
    },
    async recordContactText(
      contactId: string,
      hash: string,
      at: Date,
    ): Promise<void> {
      await database
        .update(deliveryContacts)
        .set({
          lastTextHash: hash,
          lastTextAt: at,
          lastOutboundAt: at,
          updatedAt: at,
        })
        .where(eq(deliveryContacts.id, contactId));
    },
    /** Provider-accepted sends of one contact since a moment, for the rate guard. */
    async countOutbound(input: {
      accountId: string;
      contactId: string;
      since: Date;
    }): Promise<number> {
      const [row] = await database
        .select({ count: sql<number>`count(*)::int` })
        .from(deliveryOutbox)
        .where(
          and(
            eq(deliveryOutbox.accountId, input.accountId),
            eq(deliveryOutbox.contactId, input.contactId),
            gte(deliveryOutbox.createdAt, input.since),
            inArray(deliveryOutbox.state, [
              "accepted",
              "sent",
              "delivered",
              "unknown",
            ]),
          ),
        );
      return row?.count ?? 0;
    },
    /** Provider-accepted sends of the whole account since a moment, for its daily ceiling. */
    async countAccountOutbound(input: {
      accountId: string;
      since: Date;
    }): Promise<number> {
      const [row] = await database
        .select({ count: sql<number>`count(*)::int` })
        .from(deliveryOutbox)
        .where(
          and(
            eq(deliveryOutbox.accountId, input.accountId),
            gte(deliveryOutbox.createdAt, input.since),
            inArray(deliveryOutbox.state, [
              "accepted",
              "sent",
              "delivered",
              "unknown",
            ]),
          ),
        );
      return row?.count ?? 0;
    },
    /** Distinct contacts that already got this exact text in the window, for the broadcast guard. */
    async countHashContacts(input: {
      accountId: string;
      textHash: string;
      since: Date;
    }): Promise<number> {
      const [row] = await database
        .select({
          count: sql<number>`count(distinct ${deliveryOutbox.contactId})::int`,
        })
        .from(deliveryOutbox)
        .where(
          and(
            eq(deliveryOutbox.accountId, input.accountId),
            eq(deliveryOutbox.textHash, input.textHash),
            gte(deliveryOutbox.createdAt, input.since),
            inArray(deliveryOutbox.state, [
              "accepted",
              "sent",
              "delivered",
              "unknown",
            ]),
          ),
        );
      return row?.count ?? 0;
    },
    /**
     * Serialize one contact's send decision and reserve its slot. The advisory lock is per
     * account and (account, contact), so account-wide limits and each contact are serialized. The reservation
     * is `guard_checked_at`: a later attempt counts it even before the provider answers, which is
     * the safe direction for a rate limit. A refused attempt is `blocked` and excluded.
     */
    async guardContext(input: {
      accountId: string;
      contactId: string;
      outboxId: string;
      textHash: string;
      now: Date;
    }) {
      return database.transaction(async (tx) => {
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtext(${`delivery-account:${input.accountId}`}))`,
        );
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtext(${`delivery-contact:${input.accountId}:${input.contactId}`}))`,
        );
        const active = notInArray(deliveryOutbox.state, ["blocked", "failed"]);
        const count = async (where: ReturnType<typeof and>) => {
          const [row] = await tx
            .select({ count: sql<number>`count(*)::int` })
            .from(deliveryOutbox)
            .where(where);
          return row?.count ?? 0;
        };
        const hour = new Date(input.now.getTime() - 60 * 60_000);
        const day = new Date(input.now.getTime() - 24 * 60 * 60_000);
        const broadcast = new Date(input.now.getTime() - 10 * 60_000);
        const sentLastHour = await count(
          and(
            eq(deliveryOutbox.accountId, input.accountId),
            eq(deliveryOutbox.contactId, input.contactId),
            gte(deliveryOutbox.guardCheckedAt, hour),
            active,
          ),
        );
        const [latest] = await tx
          .select({
            at: sql<Date | null>`max(${deliveryOutbox.guardCheckedAt})`,
          })
          .from(deliveryOutbox)
          .where(
            and(
              eq(deliveryOutbox.accountId, input.accountId),
              eq(deliveryOutbox.contactId, input.contactId),
              active,
            ),
          );
        const sentLastDay = await count(
          and(
            eq(deliveryOutbox.accountId, input.accountId),
            eq(deliveryOutbox.contactId, input.contactId),
            gte(deliveryOutbox.guardCheckedAt, day),
            active,
          ),
        );
        const accountSentLastDay = await count(
          and(
            eq(deliveryOutbox.accountId, input.accountId),
            gte(deliveryOutbox.guardCheckedAt, day),
            active,
          ),
        );
        const [broadcastRow] = await tx
          .select({
            count: sql<number>`count(distinct ${deliveryOutbox.contactId})::int`,
          })
          .from(deliveryOutbox)
          .where(
            and(
              eq(deliveryOutbox.accountId, input.accountId),
              eq(deliveryOutbox.textHash, input.textHash),
              gte(deliveryOutbox.guardCheckedAt, broadcast),
              active,
            ),
          );
        const [same] = await tx
          .select({ id: deliveryOutbox.id })
          .from(deliveryOutbox)
          .where(
            and(
              eq(deliveryOutbox.accountId, input.accountId),
              eq(deliveryOutbox.contactId, input.contactId),
              eq(deliveryOutbox.textHash, input.textHash),
              gte(deliveryOutbox.guardCheckedAt, day),
              active,
            ),
          )
          .limit(1);
        await tx
          .update(deliveryOutbox)
          .set({ guardCheckedAt: input.now })
          .where(eq(deliveryOutbox.id, input.outboxId));
        return {
          sentLastHour,
          sentLastDay,
          accountSentLastDay,
          hashContacts: broadcastRow?.count ?? 0,
          sameTextRecent: Boolean(same && same.id !== input.outboxId),
          lastReservedAt: latest?.at ?? null,
        };
      });
    },
    async listBindings(owner: string) {
      return database
        .select()
        .from(deliveryBindings)
        .where(eq(deliveryBindings.ownerUserId, owner));
    },
    async binding(id: string) {
      return (
        (
          await database
            .select()
            .from(deliveryBindings)
            .where(eq(deliveryBindings.id, id))
        )[0] ?? null
      );
    },
    async findBinding(
      transport: BindingTransport,
      realm: string,
      identity: string,
      address?: string,
    ) {
      return (
        (
          await database
            .select()
            .from(deliveryBindings)
            .where(
              and(
                eq(deliveryBindings.transport, transport),
                eq(deliveryBindings.realm, realm),
                eq(deliveryBindings.identity, identity),
                eq(deliveryBindings.enabled, true),
                ...(address ? [eq(deliveryBindings.address, address)] : []),
              ),
            )
        )[0] ?? null
      );
    },
    async bindingsFor(scope: DeliveryScope) {
      return database
        .select()
        .from(deliveryBindings)
        .where(
          and(
            eq(deliveryBindings.ownerUserId, scope.ownerUserId),
            eq(deliveryBindings.channelId, scope.channelId),
            eq(deliveryBindings.agentId, scope.agentId),
            eq(deliveryBindings.threadId, scope.threadId),
            eq(deliveryBindings.enabled, true),
          ),
        );
    },
    /**
     * The person's connected chat and SMS accounts, most recently used first: by the last message
     * they sent through one, or when it was connected if they never have. A ping goes into the first
     * one on each platform, the conversation they are most likely looking at.
     */
    async bindingsByUse(owner: string): Promise<DeliveryBinding[]> {
      const usedAt = sql`greatest(${deliveryBindings.createdAt}, (select max(${deliveryInbox.createdAt}) from ${deliveryInbox} where ${deliveryInbox.ownerUserId} = ${deliveryBindings.ownerUserId} and ${deliveryInbox.bindingId} = ${deliveryBindings.id}))`;
      return database
        .select()
        .from(deliveryBindings)
        .where(
          and(
            eq(deliveryBindings.ownerUserId, owner),
            eq(deliveryBindings.enabled, true),
          ),
        )
        .orderBy(desc(usedAt), asc(deliveryBindings.id));
    },
    /**
     * Where the items a ping carries were found: each one's check-in conversation with its Bot,
     * newest item first. A ping's push is filed under the first of these the person can still reach.
     */
    async checkInConversations(
      owner: string,
      suggestionIds: string[],
    ): Promise<{ agentId: string; channelId: string }[]> {
      if (suggestionIds.length === 0) return [];
      return database
        .select({
          agentId: proactiveSuggestions.agentId,
          channelId: proactiveSettings.channelId,
        })
        .from(proactiveSuggestions)
        .innerJoin(
          proactiveSettings,
          eq(proactiveSettings.id, proactiveSuggestions.settingId),
        )
        .where(
          and(
            eq(proactiveSuggestions.ownerUserId, owner),
            inArray(proactiveSuggestions.id, suggestionIds),
          ),
        )
        .orderBy(
          desc(proactiveSuggestions.createdAt),
          desc(proactiveSuggestions.id),
        );
    },
    async bind(input: Omit<DeliveryBinding, "id" | "enabled">) {
      return database.transaction(async (tx) => {
        const existing = (
          await tx
            .select()
            .from(deliveryBindings)
            .where(
              and(
                eq(deliveryBindings.transport, input.transport),
                eq(deliveryBindings.realm, input.realm),
                eq(deliveryBindings.identity, input.identity),
              ),
            )
            .for("update")
        )[0];
        if (existing && existing.ownerUserId !== input.ownerUserId)
          throw new DeliveryRefusedError(
            "That identity is already connected to another person.",
          );
        const row = {
          ...input,
          id: existing?.id ?? randomUUID(),
          accountId: input.accountId ?? null,
          audience: input.audience ?? ("owner" as DeliveryAudience),
          enabled: true,
        };
        const [bound] = await tx
          .insert(deliveryBindings)
          .values(row)
          .onConflictDoUpdate({
            target: [
              deliveryBindings.transport,
              deliveryBindings.realm,
              deliveryBindings.identity,
            ],
            set: {
              channelId: row.channelId,
              agentId: row.agentId,
              threadId: row.threadId,
              address: row.address,
              accountId: row.accountId,
              audience: row.audience,
              mentionId: row.mentionId ?? null,
              enabled: true,
            },
            setWhere: eq(deliveryBindings.ownerUserId, input.ownerUserId),
          })
          .returning();
        if (!bound)
          throw new DeliveryRefusedError(
            "That identity is already connected to another person.",
          );
        return bound;
      });
    },
    async removeBinding(owner: string, id: string) {
      const rows = await database
        .update(deliveryBindings)
        .set({ enabled: false })
        .where(
          and(
            eq(deliveryBindings.ownerUserId, owner),
            eq(deliveryBindings.id, id),
          ),
        )
        .returning();
      if (!rows.length)
        throw new DeliveryNotFoundError("Connection not found.");
    },
    async disableBindingsForAccount(accountId: string): Promise<number> {
      const rows = await database
        .update(deliveryBindings)
        .set({ enabled: false })
        .where(eq(deliveryBindings.accountId, accountId))
        .returning({ id: deliveryBindings.id });
      return rows.length;
    },
    async challenge(
      scope: DeliveryScope,
      transport: BindingTransport,
      address: string | null,
      accountId: string | null = null,
    ) {
      const id = randomUUID();
      await database.insert(deliveryChallenges).values({
        id,
        ...scope,
        transport,
        accountId,
        address,
        expiresAt: sql`now() + interval '10 minutes'`,
      });
      return id;
    },
    async readChallenge(
      id: string,
      owner?: string,
    ): Promise<DeliveryChallenge | null> {
      return (
        (
          await database
            .select()
            .from(deliveryChallenges)
            .where(
              and(
                eq(deliveryChallenges.id, id),
                isNull(deliveryChallenges.consumedAt),
                sql`${deliveryChallenges.expiresAt} > now()`,
                ...(owner ? [eq(deliveryChallenges.ownerUserId, owner)] : []),
              ),
            )
        )[0] ?? null
      );
    },
    async consumeChallenge(id: string, owner: string) {
      const rows = await database
        .update(deliveryChallenges)
        .set({ consumedAt: sql`now()` })
        .where(
          and(
            eq(deliveryChallenges.id, id),
            eq(deliveryChallenges.ownerUserId, owner),
            isNull(deliveryChallenges.consumedAt),
            sql`${deliveryChallenges.expiresAt} > now()`,
          ),
        )
        .returning();
      return rows.length === 1;
    },
    async registerDevice(input: Omit<PushDevice, "enabled">) {
      // A token already held by someone else moves only once its owner has signed out on that phone
      // (which disables the row). Otherwise anyone who learned a token could take over its
      // notifications, approval and sign-in links included.
      const [device] = await database
        .insert(pushDevices)
        .values({ ...input, enabled: true })
        .onConflictDoUpdate({
          target: pushDevices.token,
          set: {
            id: input.id,
            ownerUserId: input.ownerUserId,
            projectId: input.projectId,
            platform: input.platform,
            enabled: true,
          },
          setWhere: or(
            eq(pushDevices.ownerUserId, input.ownerUserId),
            eq(pushDevices.enabled, false),
          ),
        })
        .returning();
      if (!device)
        throw new DeliveryRefusedError(
          "This device is already registered to another account. Sign out of Turno on it first.",
        );
      return device;
    },
    async devices(owner: string) {
      return database
        .select()
        .from(pushDevices)
        .where(
          and(
            eq(pushDevices.ownerUserId, owner),
            eq(pushDevices.enabled, true),
          ),
        );
    },
    async device(id: string) {
      return (
        (
          await database
            .select()
            .from(pushDevices)
            .where(eq(pushDevices.id, id))
        )[0] ?? null
      );
    },
    async removeDevice(owner: string, id: string) {
      await database
        .update(pushDevices)
        .set({ enabled: false })
        .where(and(eq(pushDevices.id, id), eq(pushDevices.ownerUserId, owner)));
    },
    async registerWebSubscription(
      input: Omit<WebPushSubscription, "id" | "createdAt" | "updatedAt">,
    ): Promise<WebPushSubscription> {
      /*
       * A browser may sign in as somebody else, and then the subscription is that person's: the
       * same endpoint and the same browser keys move owner. A different key pair is a different
       * browser claiming an endpoint this person does not hold, and no transfer happens.
       */
      const [row] = await database
        .insert(webPushSubscriptions)
        .values(input)
        .onConflictDoUpdate({
          target: webPushSubscriptions.endpoint,
          set: {
            ownerUserId: input.ownerUserId,
            p256dh: input.p256dh,
            auth: input.auth,
            updatedAt: new Date(),
          },
          setWhere: and(
            eq(webPushSubscriptions.p256dh, input.p256dh),
            eq(webPushSubscriptions.auth, input.auth),
          ),
        })
        .returning();
      if (row) return row;
      const [existing] = await database
        .select({ id: webPushSubscriptions.id })
        .from(webPushSubscriptions)
        .where(eq(webPushSubscriptions.endpoint, input.endpoint))
        .limit(1);
      if (existing)
        throw new DeliveryRefusedError(
          "This browser is already registered to another account.",
          "push_endpoint_taken",
        );
      throw new DeliveryRefusedError("Push subscription was not saved.");
    },
    async webSubscriptions(owner: string) {
      return database
        .select()
        .from(webPushSubscriptions)
        .where(eq(webPushSubscriptions.ownerUserId, owner));
    },
    async webSubscription(id: string) {
      return (
        (
          await database
            .select()
            .from(webPushSubscriptions)
            .where(eq(webPushSubscriptions.id, id))
        )[0] ?? null
      );
    },
    async removeWebSubscription(owner: string, id: string) {
      await database
        .delete(webPushSubscriptions)
        .where(
          and(
            eq(webPushSubscriptions.id, id),
            eq(webPushSubscriptions.ownerUserId, owner),
          ),
        );
    },
    async removeWebSubscriptionByEndpoint(owner: string, endpoint: string) {
      await database
        .delete(webPushSubscriptions)
        .where(
          and(
            eq(webPushSubscriptions.endpoint, endpoint),
            eq(webPushSubscriptions.ownerUserId, owner),
          ),
        );
    },
    /**
     * A turn a paired chat surface is running right now, recorded for dedupe and visibility only.
     * Deliberately not enqueued: the caller runs it inline and streams the answer back, so a queued
     * copy would run the same message twice. Returns null when this provider message was seen before.
     */
    async recordInbox(
      input: DeliveryScope & {
        bindingId: string;
        accountId?: string | null;
        contactId?: string | null;
        source: BindingTransport;
        realm: string;
        externalId: string;
        text: string;
      },
    ) {
      const [row] = await database
        .insert(deliveryInbox)
        .values({
          ...input,
          accountId: input.accountId ?? null,
          contactId: input.contactId ?? null,
          id: randomUUID(),
          state: "running",
        })
        .onConflictDoNothing()
        .returning();
      return row ?? null;
    },
    /**
     * Twilio Advanced Opt-Out. The binding stays connected (START clears it); outbound sends see the
     * mark and record `opted_out`. A person who disconnects in OpenBot still disables it outright.
     */
    async setSmsOptOut(realm: string, identity: string, optedOut: boolean) {
      return database
        .update(deliveryBindings)
        .set({ optedOutAt: optedOut ? sql`now()` : null })
        .where(
          and(
            eq(deliveryBindings.transport, "sms"),
            eq(deliveryBindings.realm, realm),
            eq(deliveryBindings.identity, identity),
            eq(deliveryBindings.enabled, true),
          ),
        )
        .returning({
          id: deliveryBindings.id,
          ownerUserId: deliveryBindings.ownerUserId,
          channelId: deliveryBindings.channelId,
        });
    },
    /** The Bot's display name and avatar seed, so a chat surface can post under its identity. */
    async botIdentity(agentId: string) {
      const [row] = await database
        .select({ name: agents.name, avatarSeed: agentProfiles.avatarSeed })
        .from(agents)
        .leftJoin(agentProfiles, eq(agentProfiles.agentId, agents.id))
        .where(eq(agents.id, agentId))
        .limit(1);
      return row
        ? {
            agentId,
            name: row.name,
            ...(row.avatarSeed ? { avatarSeed: row.avatarSeed } : {}),
          }
        : null;
    },
    async inbox(id: string) {
      return (
        (
          await database
            .select()
            .from(deliveryInbox)
            .where(eq(deliveryInbox.id, id))
        )[0] ?? null
      );
    },
    async offerInbox(
      input: DeliveryScope & {
        bindingId: string | null;
        accountId?: string | null;
        contactId?: string | null;
        source: BindingTransport | "native";
        realm: string;
        externalId: string;
        text: string;
      },
    ) {
      return database.transaction(async (tx) => {
        const [row] = await tx
          .insert(deliveryInbox)
          .values({
            ...input,
            accountId: input.accountId ?? null,
            contactId: input.contactId ?? null,
            id: randomUUID(),
          })
          .onConflictDoNothing()
          .returning();
        if (!row) return { queued: false };
        await enqueue(tx, "delivery.inbound", row.id);
        return { queued: true, id: row.id };
      });
    },
    async setInbox(
      id: string,
      state: DeliveryState,
      error: string | null = null,
    ) {
      await database
        .update(deliveryInbox)
        .set({ state, error })
        .where(eq(deliveryInbox.id, id));
    },
    async outbox(id: string) {
      return (
        (
          await database
            .select()
            .from(deliveryOutbox)
            .where(eq(deliveryOutbox.id, id))
        )[0] ?? null
      );
    },
    async offerOutbox(
      input: DeliveryScope & {
        dedupeKey: string;
        bindingId: string | null;
        deviceId: string | null;
        webSubscriptionId?: string | null;
        accountId?: string | null;
        contactId?: string | null;
        transport: BindingTransport | "push";
        text: string;
        kind: DeliveryKind;
        requestId: string | null;
        textHash?: string | null;
        payload?: Record<string, unknown> | null;
      },
    ) {
      return database.transaction(async (tx) => {
        const [row] = await tx
          .insert(deliveryOutbox)
          .values({
            ...input,
            webSubscriptionId: input.webSubscriptionId ?? null,
            accountId: input.accountId ?? null,
            contactId: input.contactId ?? null,
            textHash: input.textHash ?? null,
            payload: input.payload ?? null,
            id: randomUUID(),
          })
          .onConflictDoNothing()
          .returning();
        if (row) await enqueue(tx, "delivery.outbound", row.id);
        return row ?? null;
      });
    },
    async startOutbox(id: string) {
      return (
        (
          await database
            .update(deliveryOutbox)
            .set({ state: "running" })
            .where(
              and(
                eq(deliveryOutbox.id, id),
                eq(deliveryOutbox.state, "queued"),
              ),
            )
            .returning()
        )[0] ?? null
      );
    },
    async setOutbox(
      id: string,
      state: DeliveryState,
      error: string | null = null,
      providerId?: string,
      errorCode?: string | null,
    ) {
      await database
        .update(deliveryOutbox)
        .set({
          state,
          error,
          ...(providerId ? { providerId } : {}),
          ...(errorCode !== undefined ? { errorCode } : {}),
          ...(state === "sent" || state === "accepted"
            ? { sentAt: new Date() }
            : {}),
        })
        .where(eq(deliveryOutbox.id, id));
    },
    async offerReceipt(id: string) {
      await enqueue(
        database,
        "delivery.push-receipt",
        id,
        new Date(Date.now() + 15 * 60_000),
      );
    },
    async updateSmsStatus(
      providerId: string,
      state: "delivered" | "failed" | "sent",
      error: string | null,
    ) {
      await database
        .update(deliveryOutbox)
        .set({ state, error })
        .where(
          and(
            eq(deliveryOutbox.transport, "sms"),
            eq(deliveryOutbox.providerId, providerId),
          ),
        );
    },
    /** Every company connection, the administrator's list. Newest first. */
    async companyAccounts(): Promise<DeliveryAccount[]> {
      return database
        .select()
        .from(deliveryAccounts)
        .where(eq(deliveryAccounts.mode, "company"))
        .orderBy(desc(deliveryAccounts.createdAt));
    },
    /** Names of people by id, for the screens that show who owns or accepted something. */
    async userNames(ids: string[]): Promise<Map<string, string | null>> {
      if (ids.length === 0) return new Map();
      const rows = await database
        .select({ id: users.id, name: users.name })
        .from(users)
        .where(inArray(users.id, ids));
      return new Map(rows.map((row) => [row.id, row.name]));
    },
    /** Failed and blocked sends on company connections, newest first, at most `limit`. */
    async companyFailures(limit: number) {
      return database
        .select({
          id: deliveryOutbox.id,
          transport: deliveryOutbox.transport,
          accountId: deliveryOutbox.accountId,
          accountLabel: deliveryAccounts.label,
          contactName: deliveryContacts.displayName,
          text: deliveryOutbox.text,
          errorCode: deliveryOutbox.errorCode,
          createdAt: deliveryOutbox.createdAt,
        })
        .from(deliveryOutbox)
        .innerJoin(
          deliveryAccounts,
          eq(deliveryAccounts.id, deliveryOutbox.accountId),
        )
        .leftJoin(
          deliveryContacts,
          eq(deliveryContacts.id, deliveryOutbox.contactId),
        )
        .where(
          and(
            eq(deliveryAccounts.mode, "company"),
            inArray(deliveryOutbox.state, ["failed", "blocked"]),
          ),
        )
        .orderBy(desc(deliveryOutbox.createdAt))
        .limit(limit);
    },
    /** Customers who have written on company connections, most recent first. */
    async companyClients(limit: number) {
      return database
        .select({
          id: deliveryContacts.id,
          accountId: deliveryContacts.accountId,
          transport: deliveryAccounts.transport,
          accountLabel: deliveryAccounts.label,
          contactName: deliveryContacts.displayName,
          lastInboundAt: deliveryContacts.lastInboundAt,
        })
        .from(deliveryContacts)
        .innerJoin(
          deliveryAccounts,
          eq(deliveryAccounts.id, deliveryContacts.accountId),
        )
        .where(
          and(
            eq(deliveryAccounts.mode, "company"),
            sql`${deliveryContacts.lastInboundAt} is not null`,
          ),
        )
        .orderBy(desc(deliveryContacts.lastInboundAt))
        .limit(limit);
    },
    /** The one-time code of a pairing on this connection that nobody has used yet, or null. */
    async openChallengeFor(
      accountId: string,
      transport: BindingTransport,
    ): Promise<{ id: string; expiresAt: Date } | null> {
      const [row] = await database
        .select({
          id: deliveryChallenges.id,
          expiresAt: deliveryChallenges.expiresAt,
        })
        .from(deliveryChallenges)
        .where(
          and(
            eq(deliveryChallenges.accountId, accountId),
            eq(deliveryChallenges.transport, transport),
            isNull(deliveryChallenges.consumedAt),
            sql`${deliveryChallenges.expiresAt} > now()`,
          ),
        )
        .orderBy(desc(deliveryChallenges.expiresAt))
        .limit(1);
      return row ?? null;
    },
    async history(owner: string) {
      return database
        .select()
        .from(deliveryOutbox)
        .where(eq(deliveryOutbox.ownerUserId, owner))
        .orderBy(desc(deliveryOutbox.createdAt))
        .limit(100);
    },
  };
}
export type DeliveryStore = ReturnType<typeof createDeliveryStore>;
