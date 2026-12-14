/**
 * The single plan and the single apply for every source, plus the Turno export.
 *
 * PLAN FIRST. `planBundle` reads only and answers, per item, whether it would be created, updated,
 * unchanged or skipped, with a stable `code`. The screen and the CLI both show it; `applyBundle`
 * refuses to write anything the plan did not allow. The keys are the source's own (`source:key`),
 * so a second run finds the same rows instead of making copies.
 *
 * WHAT IS NEVER WRITTEN. A secret-looking text, a credential path, an approval rule or a permission
 * from the file. Imported agents inherit the destination's approval policy because nothing here
 * writes one.
 */

import { createHash } from "node:crypto";
import { CronExpressionParser } from "cron-parser";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import {
  type AgentProfileStore,
  createAgentProfileStore,
  instructionsOf,
} from "../agents/profile-store";
import type { AgentActor } from "../agents/profile-types";
import type { Database } from "../db/client";
import {
  agentModelSettings,
  agentProfiles,
  agents,
  channelAgents,
  channelMemberships,
  channels,
  enterpriseSettings,
  intelligenceChannelMappings,
  modelAccounts,
  personalMemories,
  pluginGrants,
  routines,
  skills,
} from "../db/schema";
import { LOCAL_PERSISTENCE_DDL } from "../persistence/schema";
import { skillsGivenSetting } from "../plugins/personal-defaults";
import {
  ACCOUNTS_PATH,
  type BundleChannel,
  type BundleMemory,
  type BundleSkill,
  clip,
  type ImportBundle,
  looksLikeSecret,
  MAX_DESCRIPTION,
  MAX_INSTRUCTIONS,
  MAX_MEMORY,
  MAX_NAME,
  MAX_TITLE,
  stableId,
} from "./bundle";
import { importedModel, mapModel } from "./models";

export { mapModel } from "./models";

export type PlanAction = "create" | "update" | "same" | "skip";

export type PlanItem = {
  kind: "agent" | "skill" | "routine" | "memory" | "conversation" | "message";
  key: string;
  label: string;
  action: PlanAction;
  code?: string;
  reason?: string;
  agentKey?: string;
};

export type PlanAgent = {
  key: string;
  id: string;
  name: string;
  action: PlanAction;
  awaitingAccount: boolean;
  items: PlanItem[];
};

export type ReconnectItem = {
  kind: "ai-account" | "connection";
  provider: string;
  label: string;
  usedBy: Array<{ type: "agent" | "routine"; id: string; name: string }>;
  settingsPath: string;
  connected: boolean;
};

export type ImportPlan = {
  source: ImportBundle["source"];
  byType: Array<{
    type: "agent" | "skill" | "routine" | "memory" | "conversation" | "message";
    found: number;
    created: number;
    updated: number;
    skipped: number;
  }>;
  agents: PlanAgent[];
  items: PlanItem[];
  skipped: Array<{
    kind: PlanItem["kind"];
    key: string;
    label: string;
    code: string;
    reason: string;
  }>;
  notIncluded: string[];
  reconnect: ReconnectItem[];
  secretsSkipped: number;
  readers: ImportBundle["readers"];
};

export type AppliedReport = ImportPlan & {
  applied: boolean;
  created: number;
  updated: number;
  unchanged: number;
};

type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

const keyOf = (prefix: string, value: string) =>
  `${prefix}_${createHash("sha256").update(value).digest("hex").slice(0, 24)}`;

type ExistingMemory = typeof personalMemories.$inferSelect;

/**
 * The memory a re-import already has, by its new key, its source id or its text (#563).
 *
 * THE OLD IMPORT LEFT `openbot:<uuid>` AS THE EXTERNAL ID; the package now names memories
 * `openbot:<agent>:memory-N`. Looking only at the new key made every re-import insert the same
 * memory again. The source id is the strongest match (it survives an edited text); a package
 * without ids still matches the old row by its text, and the apply then rewrites the old key.
 * `claimed` keeps two package entries from sharing one destination row.
 */
function matchMemory(input: {
  app: string;
  memory: BundleMemory;
  content: string;
  key: string;
  byKey: Map<string, ExistingMemory>;
  legacy: ExistingMemory[];
  claimed: Set<string>;
}): { row: ExistingMemory; rekey: boolean } | undefined {
  const exact = input.byKey.get(input.key);
  if (exact && !input.claimed.has(exact.id))
    return { row: exact, rekey: exact.externalId !== input.key };
  if (input.memory.sourceId) {
    const bySource = input.byKey.get(`${input.app}:${input.memory.sourceId}`);
    if (
      bySource &&
      !input.claimed.has(bySource.id) &&
      bySource.externalId?.startsWith(`${input.app}:`)
    )
      return { row: bySource, rekey: bySource.externalId !== input.key };
  }
  const byText = input.legacy.find(
    (row) => !input.claimed.has(row.id) && row.content === input.content,
  );
  return byText ? { row: byText, rekey: true } : undefined;
}

/** One provider spelling for the reconnect list and the Turno account match. */
function canonicalProvider(provider: string): string {
  const value = provider.trim().toLowerCase();
  if (value === "anthropic" || value === "claude") return "claude-code";
  if (value === "openai-codex" || value === "codex") return "openai";
  return value;
}

function item(
  kind: PlanItem["kind"],
  key: string,
  label: string,
  action: PlanAction,
  extra: Partial<PlanItem> = {},
): PlanItem {
  return { kind, key, label, action, ...extra };
}

/** The text fields a source may carry; a secret in any of them skips that item, never the whole run. */
function secretIn(values: string[]): boolean {
  return values.some((value) =>
    looksLikeSecret(
      value.replaceAll("[removido]", "").replaceAll("[REDACTED]", ""),
    ),
  );
}

type ExistingAgent = {
  ownerUserId: string | null;
  name: string;
  title: string;
  roleDescription: string;
  instructions: string | null;
  configuration: unknown;
};

/**
 * The providers this person (or the company) has an account for (#544).
 *
 * Read by the plan, which says which imported Bots are waiting for an account, and by the apply,
 * which must not save a model for one of them: a model is a promise that a run can start, and only
 * a connected account keeps that promise.
 */
async function connectedProvidersFor(
  database: Database,
  actor: AgentActor,
): Promise<Set<string>> {
  const connected = new Set<string>();
  try {
    const rows = await database
      .select({ provider: modelAccounts.provider })
      .from(modelAccounts)
      .where(
        or(
          eq(modelAccounts.ownerUserId, actor.id),
          eq(modelAccounts.ownerType, "company"),
        ),
      );
    for (const row of rows) connected.add(canonicalProvider(row.provider));
  } catch {
    // A database still migrating: everything is "not connected" rather than failing the plan.
  }
  return connected;
}

export async function planBundle(
  database: Database,
  actor: AgentActor,
  bundle: ImportBundle,
): Promise<ImportPlan> {
  const connectedProviders = await connectedProvidersFor(database, actor);
  const existingAgents = new Map<string, ExistingAgent>();
  for (const row of await database
    .select({
      id: agents.id,
      type: agents.type,
      configuration: agents.configuration,
      ownerUserId: agentProfiles.ownerUserId,
      name: agents.name,
      title: agentProfiles.title,
      roleDescription: agentProfiles.roleDescription,
    })
    .from(agents)
    .innerJoin(agentProfiles, eq(agentProfiles.agentId, agents.id))
    .where(isNull(agentProfiles.deletedAt))) {
    existingAgents.set(row.id, {
      ownerUserId: row.ownerUserId,
      name: row.name,
      title: row.title,
      roleDescription: row.roleDescription,
      instructions: instructionsOf({
        type: row.type,
        configuration: row.configuration,
      }),
      configuration: row.configuration,
    });
  }
  const existingSkills = new Map(
    (await database.select().from(skills)).map((row) => [row.slug, row]),
  );
  const existingRoutines = new Map(
    (await database.select().from(routines)).map((row) => [
      row.delegationKey ?? "",
      row,
    ]),
  );
  const existingMemoryRows = await database
    .select()
    .from(personalMemories)
    .where(eq(personalMemories.ownerUserId, actor.id));
  const memoriesByAgent = new Map<string, ExistingMemory[]>();
  for (const row of existingMemoryRows) {
    if (!row.formedByAgentId) continue;
    const rows = memoriesByAgent.get(row.formedByAgentId) ?? [];
    rows.push(row);
    memoriesByAgent.set(row.formedByAgentId, rows);
  }
  const existingChannels = new Map(
    (await database.select().from(channels)).map((row) => [row.id, row]),
  );
  const skipped: ImportPlan["skipped"] = [];
  const items: PlanItem[] = [];
  const agentsPlan: PlanAgent[] = [];
  const accounts = new Map<
    string,
    {
      provider: string;
      label: string;
      agents: Map<string, string>;
      connected: boolean;
    }
  >();
  for (const account of bundle.accounts) {
    const provider = canonicalProvider(account.provider);
    const current = accounts.get(provider) ?? {
      provider,
      label: account.label,
      agents: new Map<string, string>(),
      connected: connectedProviders.has(provider),
    };
    accounts.set(provider, current);
  }
  let secretsSkipped = 0;
  const skip = (
    kind: PlanItem["kind"],
    key: string,
    label: string,
    code: string,
    reason: string,
    agentKey?: string,
    addToItems = true,
  ) => {
    skipped.push({ kind, key, label, code, reason });
    if (addToItems)
      items.push(item(kind, key, label, "skip", { code, reason, agentKey }));
  };

  const addSkill = (skill: BundleSkill, agentKey?: string) => {
    const key = agentKey ? `${agentKey}:${skill.slug}` : skill.slug;
    if (secretIn([skill.title, skill.summary, skill.instructions])) {
      secretsSkipped += 1;
      skip(
        "skill",
        key,
        "conteúdo com possível chave",
        "secret_like",
        "Parece conter uma chave; não foi lida.",
        agentKey,
      );
      return;
    }
    const existing = existingSkills.get(skill.slug);
    if (existing && existing.ownerUserId !== actor.id) {
      skip(
        "skill",
        key,
        skill.title,
        "not_yours",
        "Já existe uma skill com este nome que não é sua.",
        agentKey,
      );
      return;
    }
    const action: PlanAction = !existing
      ? "create"
      : existing.title === skill.title &&
          existing.summary === skill.summary &&
          existing.instructions === skill.instructions
        ? "same"
        : "update";
    items.push(item("skill", key, skill.title, action, { agentKey }));
  };

  for (const agent of bundle.agents) {
    const existing = existingAgents.get(agent.id);
    const agentKey = agent.id;
    if (existing && existing.ownerUserId !== actor.id) {
      skip(
        "agent",
        agentKey,
        agent.name,
        "not_yours",
        "Já existe um agente com este id que não é seu.",
      );
      continue;
    }
    if (
      secretIn([
        agent.name,
        agent.title,
        agent.roleDescription,
        agent.instructions,
      ])
    ) {
      secretsSkipped += 1;
      skip(
        "agent",
        agentKey,
        "conteúdo com possível chave",
        "secret_like",
        "Parece conter uma chave; não foi lido.",
      );
      continue;
    }
    const mapped = mapModel(agent.model, agent.effort);
    if (mapped) {
      const provider = canonicalProvider(mapped.provider);
      if (accounts.has(provider))
        accounts.get(provider)?.agents.set(agent.id, agent.name);
    }
    const action: PlanAction = !existing
      ? "create"
      : existing.name === clip(agent.name, MAX_NAME) &&
          existing.title === clip(agent.title, MAX_TITLE) &&
          existing.roleDescription ===
            clip(agent.roleDescription, MAX_DESCRIPTION) &&
          (existing.instructions ?? "") ===
            clip(agent.instructions, MAX_INSTRUCTIONS)
        ? "same"
        : "update";
    const agentItems: PlanItem[] = [];
    const push = (value: PlanItem) => {
      agentItems.push(value);
      items.push(value);
    };
    push(item("agent", agentKey, agent.name, action));
    for (const skill of agent.skills) addSkill(skill, agentKey);
    for (const skill of agent.skills) {
      const planItem = items.find(
        (candidate) =>
          candidate.kind === "skill" &&
          candidate.key === `${agentKey}:${skill.slug}`,
      );
      if (planItem) agentItems.push(planItem);
    }
    if (agent.model && !mapped) {
      skip(
        "agent",
        `${agentKey}:model`,
        agent.model,
        "model_not_in_catalog",
        "O modelo não está no catálogo do Turno; o agente fica no padrão.",
        agentKey,
      );
    }
    for (const backup of agent.backupModels ?? []) {
      if (mapModel(backup, null)) continue;
      skip(
        "agent",
        `${agentKey}:backup:${backup}`,
        backup,
        "backup_model_not_in_catalog",
        "A reserva não está no catálogo do Turno; escolha outra.",
        agentKey,
      );
    }
    for (const routine of agent.routines) {
      const key = `${bundle.source.app}:${routine.key}`;
      const label = routine.name || "Rotina";
      if (secretIn([routine.name, routine.instruction])) {
        secretsSkipped += 1;
        skip(
          "routine",
          key,
          "conteúdo com possível chave",
          "secret_like",
          "Parece conter uma chave; não foi lida.",
          agentKey,
        );
        continue;
      }
      if (!routine.cron) {
        skip(
          "routine",
          key,
          label,
          "schedule_unsupported",
          "A rotina não tem um cron de cinco campos.",
          agentKey,
        );
        continue;
      }
      const existingRoutine = existingRoutines.get(key);
      const routineAction: PlanAction = !existingRoutine
        ? "create"
        : existingRoutine.instruction === routine.instruction &&
            existingRoutine.cron === routine.cron &&
            existingRoutine.timezone === routine.timezone
          ? "same"
          : "update";
      const planItem = item("routine", key, label, routineAction, { agentKey });
      push(planItem);
    }
    /*
     * THE OLD KEYS ARE THE ONES ALREADY IN THE DESTINATION (#563). A re-import must recognise
     * `openbot:<uuid>` as the row the first import made, even when the package now calls it
     * `openbot:<agent>:memory-N`. The rewrite itself is the apply's job; here it decides same/
     * update instead of create.
     */
    const agentMemories = memoriesByAgent.get(agent.id) ?? [];
    const memoryByKey = new Map(
      agentMemories.map((row) => [row.externalId ?? row.id, row]),
    );
    const newKeys = new Set(
      agent.memories.map((memory) => `${bundle.source.app}:${memory.key}`),
    );
    const legacy = agentMemories.filter(
      (row) =>
        row.externalId?.startsWith(`${bundle.source.app}:`) === true &&
        !newKeys.has(row.externalId),
    );
    const claimed = new Set<string>();
    for (const memory of agent.memories) {
      const key = `${bundle.source.app}:${memory.key}`;
      const content = clip(memory.content, MAX_MEMORY);
      if (secretIn([content])) {
        secretsSkipped += 1;
        skip(
          "memory",
          key,
          "conteúdo com possível chave",
          "secret_like",
          "Parece conter uma chave; não foi lida.",
          agentKey,
        );
        continue;
      }
      const matched = matchMemory({
        app: bundle.source.app,
        memory,
        content,
        key,
        byKey: memoryByKey,
        legacy,
        claimed,
      });
      if (matched) claimed.add(matched.row.id);
      const memoryAction: PlanAction = !matched
        ? "create"
        : matched.row.content === content
          ? "same"
          : "update";
      push(
        item("memory", key, content.slice(0, 60), memoryAction, { agentKey }),
      );
    }
    agentsPlan.push({
      key: agentKey,
      id: agent.id,
      name: agent.name,
      action,
      /*
       * THE PROVIDER'S ACCOUNT IS WHAT MAKES THE MODEL REAL (#544). A Bot imported naming a
       * provider nobody connected here is saved WITHOUT a model, so it runs on the catalogue's
       * default instead of failing its first message. The plan says so, and the preview's
       * reconnect list names the account.
       */
      awaitingAccount:
        mapped !== null &&
        !connectedProviders.has(canonicalProvider(mapped.provider)),
      items: agentItems,
    });
  }
  for (const skill of bundle.skills) addSkill(skill);

  for (const channel of bundle.channels) {
    const id = keyOf(`channel_import_${bundle.source.app}`, channel.key);
    const existing = existingChannels.get(id);
    if (
      secretIn([
        channel.name,
        channel.title,
        ...channel.messages.map((message) => message.content),
      ])
    ) {
      secretsSkipped += 1;
      skip(
        "conversation",
        id,
        "conteúdo com possível chave",
        "secret_like",
        "Parece conter uma chave; não foi lida.",
      );
      continue;
    }
    const action: PlanAction = existing ? "update" : "create";
    items.push(item("conversation", id, channel.title, action));
    for (const message of channel.messages)
      items.push(
        item(
          "message",
          `${id}:${message.id}`,
          message.content.slice(0, 60),
          action,
        ),
      );
  }

  const byType = (
    ["agent", "skill", "routine", "memory", "conversation", "message"] as const
  ).map((type) => {
    const found = items.filter((candidate) => candidate.kind === type);
    return {
      type,
      found: type === "agent" ? bundle.agents.length : found.length,
      created: found.filter((candidate) => candidate.action === "create")
        .length,
      updated: found.filter((candidate) => candidate.action === "update")
        .length,
      skipped: skipped.filter((candidate) => candidate.kind === type).length,
    };
  });

  return {
    source: bundle.source,
    byType,
    agents: agentsPlan,
    items,
    skipped,
    notIncluded: bundle.leftOut.map(
      (entry) => `${entry.label}: ${entry.reason}`,
    ),
    readers: bundle.readers,
    reconnect: [
      ...[...accounts.values()].map((account) => ({
        kind: "ai-account" as const,
        provider: account.provider,
        label: account.label,
        usedBy: [...account.agents].map(([id, name]) => ({
          type: "agent" as const,
          id,
          name,
        })),
        settingsPath: ACCOUNTS_PATH,
        connected: account.connected,
      })),
      ...bundle.connections.map((connection) => ({
        kind: "connection" as const,
        provider: connection,
        label: connection,
        usedBy: [],
        settingsPath: "/settings/connected-accounts",
        connected: false,
      })),
    ],
    secretsSkipped,
  };
}

async function ensureHistoryTables(database: Database): Promise<void> {
  await database.$client.unsafe(LOCAL_PERSISTENCE_DDL);
}

async function writeConversation(
  tx: Transaction,
  actor: AgentActor,
  bundle: ImportBundle,
  channel: BundleChannel,
  agentId: string,
  current: Date,
): Promise<void> {
  const channelId = keyOf(`channel_import_${bundle.source.app}`, channel.key);
  const runId = `run_import_${keyOf(bundle.source.app, channel.key)}`;
  const dates = channel.messages.map((message) => {
    const at = message.createdAt ? new Date(message.createdAt) : current;
    return Number.isNaN(at.getTime()) ? current : at;
  });
  const firstAt = dates[0] ?? current;
  const lastAt = dates.at(-1) ?? current;
  const last = channel.messages.at(-1);
  const firstFromPerson = channel.messages.find(
    (message) => message.role === "user",
  );
  const opening = clip(
    (firstFromPerson?.content ?? last?.content ?? "")
      .replace(/\s+/g, " ")
      .trim(),
    MAX_TITLE,
  );
  const lastMessage = clip(
    (last?.content ?? "").replace(/\s+/g, " ").trim(),
    200,
  );
  const lastSpeaker = last?.role === "assistant" ? agentId : null;
  await tx
    .insert(channels)
    .values({
      id: channelId,
      name: clip(channel.name, MAX_NAME),
      description: "Conversa importada de outro app.",
      title: clip(channel.title, MAX_TITLE),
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
        name: clip(channel.name, MAX_NAME),
        title: clip(channel.title, MAX_TITLE),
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
  for (const member of new Set([
    agentId,
    ...channel.agentKeys.map((key) => key),
  ])) {
    const id = member === agentId ? agentId : member;
    if (!/^[A-Za-z0-9_-]{1,200}$/.test(id)) continue;
    await tx
      .insert(channelAgents)
      .values({ channelId, agentId: id })
      .onConflictDoNothing();
  }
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
  const threadId = mapping?.threadId ?? crypto.randomUUID();
  if (!mapping)
    await tx
      .insert(intelligenceChannelMappings)
      .values({ userId: actor.id, channelId, threadId })
      .onConflictDoNothing();
  await tx.execute(sql`
    INSERT INTO local_thread (id, user_id, agent_id, name, archived, created_at, updated_at, last_run_at)
    VALUES (${threadId}, ${actor.id}, ${agentId}, ${channel.title}, false, ${firstAt}, ${lastAt}, ${lastAt})
    ON CONFLICT (id) DO NOTHING
  `);
  const messages = channel.messages.map((message) => ({
    id: message.id,
    role: message.role,
    content: message.content,
    ...(message.createdAt ? { createdAt: message.createdAt } : {}),
  }));
  await tx.execute(sql`
    INSERT INTO local_thread_run (run_id, thread_id, agent_id, status, events, messages, created_at)
    VALUES (${runId}, ${threadId}, ${agentId}, 'done', '[]'::jsonb, ${JSON.stringify(messages)}::text::jsonb, ${lastAt})
    ON CONFLICT (run_id) DO UPDATE
      SET messages = EXCLUDED.messages, created_at = EXCLUDED.created_at, status = 'done'
  `);
  /*
   * The append-only store is the read source (#249), but the import also keeps the one-run snapshot
   * it always wrote. This release deletes no old conversation data: a re-import or a rollback still
   * finds the same snapshot the previous version would have shown.
   */
  if (messages.length > 0) {
    const appendOnlyPayload = messages.map((message, ordinal) => ({
      message_id: message.id,
      ordinal,
      role: message.role,
      payload: message,
      created_at:
        typeof message.createdAt === "string" &&
        !Number.isNaN(Date.parse(message.createdAt))
          ? new Date(message.createdAt).toISOString()
          : lastAt.toISOString(),
    }));
    await tx.execute(sql`
      INSERT INTO local_thread_message
        (thread_id, message_id, ordinal, run_id, user_id, agent_id, role, payload, created_at)
      SELECT ${threadId}, row.message_id, row.ordinal, ${runId}, ${actor.id}, ${agentId},
             row.role, row.payload, row.created_at
      FROM jsonb_to_recordset(${JSON.stringify(appendOnlyPayload)}::text::jsonb)
        AS row(message_id text, ordinal integer, role text, payload jsonb, created_at timestamptz)
      ON CONFLICT (thread_id, message_id) DO UPDATE
        SET ordinal = EXCLUDED.ordinal,
            role = EXCLUDED.role,
            payload = EXCLUDED.payload
    `);
  }
  /*
   * The bundle's own `createdAt` is the only message clock a file can carry (#490). Keep it in the
   * sidecar, once-only, so a later run cannot stamp a time on an imported message.
   */
  const timed = messages.filter(
    (message): message is typeof message & { createdAt: string } =>
      typeof message.createdAt === "string" &&
      // A hand-edited bundle must not fail the whole import on one unparseable clock; the message
      // stays in the journal exactly as the file wrote it, without a sidecar time.
      !Number.isNaN(Date.parse(message.createdAt)),
  );
  if (timed.length > 0)
    await tx.execute(sql`
      INSERT INTO thread_message_time (thread_id, message_id, at, source)
      SELECT ${threadId}, row.message_id, row.at::timestamptz, 'import'
      FROM jsonb_to_recordset(${JSON.stringify(
        timed.map((message) => ({
          message_id: message.id,
          at: message.createdAt,
        })),
      )}::text::jsonb) AS row(message_id text, at text)
      ON CONFLICT (thread_id, message_id) DO NOTHING
    `);
}

function nextRun(cron: string, timezone: string, current: Date): Date {
  try {
    return CronExpressionParser.parse(cron, {
      currentDate: current,
      tz: timezone,
    })
      .next()
      .toDate();
  } catch {
    return new Date(current.getTime() + 60_000);
  }
}

export async function applyBundle(
  database: Database,
  actor: AgentActor,
  bundle: ImportBundle,
  plan: ImportPlan,
  options: { exclude?: ReadonlySet<string>; current?: Date } = {},
): Promise<AppliedReport> {
  const current = options.current ?? new Date();
  const excluded = options.exclude ?? new Set<string>();
  const writer: Pick<AgentProfileStore, "update"> = createAgentProfileStore(
    database,
    undefined,
    undefined,
    {},
  );
  const pending: Array<{
    id: string;
    name: string;
    title: string;
    roleDescription: string;
    instructions: string;
  }> = [];
  let created = 0;
  let updated = 0;
  let unchanged = 0;
  const appliedItems = new Set(
    plan.items
      .filter((entry) => entry.action !== "skip" && !excluded.has(entry.key))
      .map((entry) => entry.key),
  );
  const agentById = new Map(bundle.agents.map((agent) => [agent.id, agent]));
  const connectedProviders = await connectedProvidersFor(database, actor);
  await ensureHistoryTables(database);
  await database.transaction(async (tx) => {
    for (const agentPlan of plan.agents) {
      const agent = agentById.get(agentPlan.id);
      if (!agent || !appliedItems.has(agent.id)) continue;
      const [existing] = await tx
        .select({
          configuration: agents.configuration,
          ownerUserId: agentProfiles.ownerUserId,
        })
        .from(agents)
        .innerJoin(agentProfiles, eq(agentProfiles.agentId, agents.id))
        .where(eq(agents.id, agent.id))
        .limit(1);
      if (existing && existing.ownerUserId !== actor.id) continue;
      const roleDescription = clip(agent.roleDescription, MAX_DESCRIPTION);
      const configuration = {
        ...(existing?.configuration as Record<string, unknown> | undefined),
        systemPrompt: roleDescription || agent.title,
        importedFrom: {
          app: bundle.source.app,
          ref: bundle.source.ref,
          key: agent.key,
        },
      };
      await tx
        .insert(agents)
        .values({
          id: agent.id,
          name: clip(agent.name, MAX_NAME),
          type: "built_in",
          configuration,
        })
        .onConflictDoUpdate({
          target: agents.id,
          set: { name: clip(agent.name, MAX_NAME), configuration },
        });
      await tx
        .insert(agentProfiles)
        .values({
          agentId: agent.id,
          ownerUserId: actor.id,
          title: clip(agent.title, MAX_TITLE),
          roleDescription,
          avatarSeed: agent.id,
          visibility: "private",
        })
        .onConflictDoUpdate({
          target: agentProfiles.agentId,
          set: {
            ownerUserId: actor.id,
            title: clip(agent.title, MAX_TITLE),
            roleDescription,
            visibility: "private",
          },
        });
      /*
       * Only a model whose provider has an account here is written (#544). `agentPlan` is the
       * plan this apply came from; a Bot awaiting an account keeps none, and the run's default —
       * reachable by construction — answers the first message.
       */
      const model = agentPlan.awaitingAccount
        ? null
        : importedModel(mapModel(agent.model, agent.effort), (provider) =>
            connectedProviders.has(canonicalProvider(provider)),
          );
      const fallbacks = (agent.backupModels ?? []).flatMap((raw) => {
        // A reservation on a provider nobody connected here would only fail later (#544).
        const mapped = importedModel(mapModel(raw, null), (provider) =>
          connectedProviders.has(canonicalProvider(provider)),
        );
        return mapped
          ? [
              {
                provider: mapped.provider,
                model: mapped.model,
                ...(mapped.effort ? { reasoningEffort: mapped.effort } : {}),
              },
            ]
          : [];
      });
      if (model)
        await tx
          .insert(agentModelSettings)
          .values({
            agentId: agent.id,
            model,
            ...(fallbacks.length > 0
              ? { fallback: { policy: "auto" as const, order: fallbacks } }
              : {}),
            updatedBy: actor.id,
          })
          .onConflictDoUpdate({
            target: agentModelSettings.agentId,
            set: {
              model,
              ...(fallbacks.length > 0
                ? { fallback: { policy: "auto" as const, order: fallbacks } }
                : {}),
              updatedBy: actor.id,
            },
          });
      pending.push({
        id: agent.id,
        name: clip(agent.name, MAX_NAME),
        title: clip(agent.title, MAX_TITLE),
        roleDescription,
        instructions: clip(agent.instructions, MAX_INSTRUCTIONS),
      });
      for (const skill of agent.skills) {
        if (!appliedItems.has(`${agent.id}:${skill.slug}`)) continue;
        const [existingSkill] = await tx
          .select()
          .from(skills)
          .where(eq(skills.slug, skill.slug))
          .limit(1);
        if (existingSkill && existingSkill.ownerUserId !== actor.id) continue;
        if (existingSkill)
          await tx
            .update(skills)
            .set({
              title: clip(skill.title, MAX_TITLE),
              summary: clip(skill.summary, 200),
              instructions: skill.instructions,
              updatedAt: current,
            })
            .where(eq(skills.id, existingSkill.id));
        else
          await tx.insert(skills).values({
            id: crypto.randomUUID(),
            ownerUserId: actor.id,
            slug: skill.slug,
            title: clip(skill.title, MAX_TITLE),
            summary: clip(skill.summary, 200),
            instructions: skill.instructions,
            origin: "yours",
            status: "active",
          });
        /*
         * A SKILL IS THE BOT'S ONLY WHEN IT IS GRANTED (#441). The runtime offers a Bot what
         * `plugin_grants` says, so an imported skill with no grant reached nobody. Only on the first
         * arrival of the Bot or of the skill: a later import must not give back one the person took
         * away.
         */
        if (!existing || !existingSkill)
          await tx
            .insert(pluginGrants)
            .values({
              kind: "skill",
              ref: skill.slug,
              agentId: agent.id,
              grantedBy: actor.id,
              grantedAs: "owner",
            })
            .onConflictDoNothing();
      }
      /*
       * Its skills are the ones it came with. Without this row the personal edition gives every
       * skill of the installation once to a Bot it has never seen, which on an import means every
       * other Bot's skills too.
       */
      if (!existing && agent.skills.length > 0)
        await tx
          .insert(enterpriseSettings)
          .values({
            key: skillsGivenSetting(agent.id),
            value: { value: true },
            updatedBy: "openbot:personal-defaults",
          })
          .onConflictDoNothing();
      let routineChannel: string | null = null;
      for (const routine of agent.routines) {
        if (!routine.cron) continue;
        if (!appliedItems.has(`${bundle.source.app}:${routine.key}`)) continue;
        const delegationKey = `${bundle.source.app}:${routine.key}`;
        if (!routineChannel) {
          const [found] = await tx
            .select({ id: channels.id })
            .from(channels)
            .innerJoin(
              channelMemberships,
              eq(channelMemberships.channelId, channels.id),
            )
            .innerJoin(channelAgents, eq(channelAgents.channelId, channels.id))
            .where(
              and(
                eq(channels.name, `Importadas de ${bundle.source.name}`),
                eq(channelMemberships.userId, actor.id),
                eq(channelAgents.agentId, agent.id),
                isNull(channels.deletedAt),
              ),
            )
            .limit(1);
          routineChannel = found?.id ?? crypto.randomUUID();
          if (!found) {
            await tx.insert(channels).values({
              id: routineChannel,
              name: clip(`Importadas de ${bundle.source.name}`, MAX_NAME),
              description: "Conversa das rotinas importadas.",
            });
            await tx
              .insert(channelMemberships)
              .values({ channelId: routineChannel, userId: actor.id })
              .onConflictDoNothing();
            await tx
              .insert(channelAgents)
              .values({ channelId: routineChannel, agentId: agent.id })
              .onConflictDoNothing();
          }
        }
        const [existingRoutine] = await tx
          .select({ id: routines.id })
          .from(routines)
          .where(
            and(
              eq(routines.ownerUserId, actor.id),
              eq(routines.delegationKey, delegationKey),
            ),
          )
          .limit(1);
        const values = {
          ownerUserId: actor.id,
          agentId: agent.id,
          channelId: routineChannel,
          instruction: routine.instruction,
          title: routine.name,
          cron: routine.cron,
          timezone: routine.timezone,
          nextRunAt: nextRun(routine.cron, routine.timezone, current),
          delegationKey,
        };
        // An imported routine is born off: OpenBot keeps running its own copy, so a routine that
        // starts on here would run twice. The on/off switch is the person's, so no import
        // changes it, neither the first one nor a later one.
        if (existingRoutine)
          await tx
            .update(routines)
            .set(values)
            .where(eq(routines.id, existingRoutine.id));
        else
          await tx
            .insert(routines)
            .values({ id: crypto.randomUUID(), ...values, enabled: false });
      }
      /*
       * A RE-IMPORT MUST NOT COPY THE OLD MEMORIES AGAIN (#563). The row the first import made
       * carries `openbot:<uuid>`; the package's new key is `openbot:<agent>:memory-N`. Match by
       * exact key, then by the source id the package carries, then by the text; rewriting the old
       * external id here is the one-time, idempotent migration. The next apply finds the new key
       * and does nothing.
       */
      const memoryRows = await tx
        .select()
        .from(personalMemories)
        .where(
          and(
            eq(personalMemories.ownerUserId, actor.id),
            eq(personalMemories.formedByAgentId, agent.id),
          ),
        );
      const memoryByKey = new Map(
        memoryRows.map((row) => [row.externalId ?? row.id, row]),
      );
      const newMemoryKeys = new Set(
        agent.memories.map((memory) => `${bundle.source.app}:${memory.key}`),
      );
      const legacyMemories = memoryRows.filter(
        (row) =>
          row.externalId?.startsWith(`${bundle.source.app}:`) === true &&
          !newMemoryKeys.has(row.externalId),
      );
      const claimedMemories = new Set<string>();
      for (const memory of agent.memories) {
        const externalId = `${bundle.source.app}:${memory.key}`;
        if (!appliedItems.has(externalId)) continue;
        const content = clip(memory.content, MAX_MEMORY);
        const matched = matchMemory({
          app: bundle.source.app,
          memory,
          content,
          key: externalId,
          byKey: memoryByKey,
          legacy: legacyMemories,
          claimed: claimedMemories,
        });
        if (matched) {
          claimedMemories.add(matched.row.id);
          if (
            matched.row.externalId !== externalId ||
            matched.row.content !== content
          )
            await tx
              .update(personalMemories)
              .set({ content, externalId, updatedAt: current })
              .where(eq(personalMemories.id, matched.row.id));
          continue;
        }
        await tx.insert(personalMemories).values({
          id: crypto.randomUUID(),
          ownerUserId: actor.id,
          content,
          provenance: bundle.source.name,
          enabled: true,
          reviewState: "confirmed",
          formedBy: "bot",
          formedByAgentId: agent.id,
          externalId,
          sourceApp: bundle.source.app,
          observedAt: current,
          createdAt: current,
          updatedAt: current,
        });
      }
    }
    for (const skill of bundle.skills) {
      if (!appliedItems.has(skill.slug)) continue;
      const [existingSkill] = await tx
        .select()
        .from(skills)
        .where(eq(skills.slug, skill.slug))
        .limit(1);
      if (existingSkill && existingSkill.ownerUserId !== actor.id) continue;
      if (existingSkill)
        await tx
          .update(skills)
          .set({
            title: clip(skill.title, MAX_TITLE),
            summary: clip(skill.summary, 200),
            instructions: skill.instructions,
            updatedAt: current,
          })
          .where(eq(skills.id, existingSkill.id));
      else
        await tx.insert(skills).values({
          id: crypto.randomUUID(),
          ownerUserId: actor.id,
          slug: skill.slug,
          title: clip(skill.title, MAX_TITLE),
          summary: clip(skill.summary, 200),
          instructions: skill.instructions,
          origin: "yours",
          status: "active",
        });
    }
    const agentIdByKey = new Map(
      bundle.agents.map((agent) => [agent.key, agent.id]),
    );
    for (const channel of bundle.channels) {
      if (
        !appliedItems.has(
          keyOf(`channel_import_${bundle.source.app}`, channel.key),
        )
      )
        continue;
      const mappedChannel = {
        ...channel,
        agentKeys: channel.agentKeys.map((key) => agentIdByKey.get(key) ?? key),
      };
      const agentKey = mappedChannel.agentKeys[0] ?? plan.agents[0]?.id;
      if (!agentKey) continue;
      await writeConversation(
        tx,
        actor,
        bundle,
        mappedChannel,
        agentKey,
        current,
      );
    }
  });
  for (const profile of pending) {
    try {
      await writer.update(actor, profile.id, {
        name: profile.name,
        title: profile.title,
        roleDescription: profile.roleDescription,
        visibility: "private",
        instructions: profile.instructions,
      });
    } catch {
      // The row exists; the report still says what was written. The next run retries the text.
    }
  }
  for (const entry of plan.items) {
    if (entry.action === "create") created += 1;
    else if (entry.action === "update") updated += 1;
    else if (entry.action === "same") unchanged += 1;
  }
  return { ...plan, applied: true, created, updated, unchanged };
}

/** The owner's own workspace as a bundle, for moving an installation. */
export async function exportTurno(
  database: Database,
  actor: AgentActor,
  options: { withHistory?: boolean } = {},
): Promise<ImportBundle> {
  const bundle: ImportBundle = {
    format: "turno.bundle",
    version: 1,
    source: { app: "turno", ref: "turno", name: "Turno" },
    agents: [],
    skills: [],
    channels: [],
    accounts: [],
    connections: [],
    leftOut: [
      {
        kind: "file",
        label: "Credenciais e conexões",
        reason: "Chaves, cofres, conexões e contas de IA nunca vão no pacote.",
        code: "never",
      },
    ],
    readers: [
      {
        component: "Turno export",
        license: "AGPL-3.0-only (this repository)",
        origin: "own",
      },
    ],
  };
  const profiles = await database
    .select({
      id: agents.id,
      name: agents.name,
      type: agents.type,
      configuration: agents.configuration,
      title: agentProfiles.title,
      roleDescription: agentProfiles.roleDescription,
    })
    .from(agents)
    .innerJoin(agentProfiles, eq(agentProfiles.agentId, agents.id))
    .where(
      and(
        eq(agentProfiles.ownerUserId, actor.id),
        isNull(agentProfiles.deletedAt),
      ),
    );
  const skillsRows = await database
    .select()
    .from(skills)
    .where(eq(skills.ownerUserId, actor.id));
  for (const skill of skillsRows)
    bundle.skills.push({
      key: skill.slug,
      slug: skill.slug,
      title: skill.title,
      summary: skill.summary,
      instructions: skill.instructions,
    });
  const routineRows = await database
    .select()
    .from(routines)
    .where(eq(routines.ownerUserId, actor.id));
  const memoryRows = await database
    .select()
    .from(personalMemories)
    .where(eq(personalMemories.ownerUserId, actor.id));
  const modelRows = profiles.length
    ? await database
        .select()
        .from(agentModelSettings)
        .where(
          inArray(
            agentModelSettings.agentId,
            profiles.map((profile) => profile.id),
          ),
        )
    : [];
  const models = new Map(modelRows.map((row) => [row.agentId, row.model]));
  for (const profile of profiles) {
    const model = models.get(profile.id);
    bundle.agents.push({
      key: profile.id,
      id: profile.id,
      name: profile.name,
      title: profile.title,
      roleDescription: profile.roleDescription,
      instructions:
        instructionsOf({
          type: profile.type,
          configuration: profile.configuration,
        }) ?? "",
      model:
        model && typeof model === "object" && "provider" in model
          ? `${String(model.provider)}/${String(model.model ?? "")}`
          : null,
      effort: null,
      skills: [],
      routines: routineRows
        .filter((routine) => routine.agentId === profile.id)
        .map((routine) => ({
          key: routine.delegationKey ?? routine.id,
          name: routine.title ?? "Rotina",
          instruction: routine.instruction,
          cron: routine.cron,
          timezone: routine.timezone,
          enabled: routine.enabled,
        })),
      memories: memoryRows
        .filter((memory) => memory.formedByAgentId === profile.id)
        .map((memory) => ({
          key: memory.externalId ?? memory.id,
          content: memory.content,
          createdAt: memory.createdAt?.toISOString() ?? null,
        })),
    });
  }
  if (options.withHistory) {
    const owned = new Set(profiles.map((profile) => profile.id));
    const rows = await database
      .select({
        channelId: channels.id,
        title: channels.title,
        name: channels.name,
        threadId: intelligenceChannelMappings.threadId,
        agentId: channelAgents.agentId,
      })
      .from(channels)
      .innerJoin(
        channelMemberships,
        eq(channelMemberships.channelId, channels.id),
      )
      .innerJoin(
        intelligenceChannelMappings,
        eq(intelligenceChannelMappings.channelId, channels.id),
      )
      .innerJoin(channelAgents, eq(channelAgents.channelId, channels.id))
      .where(
        and(
          eq(channelMemberships.userId, actor.id),
          eq(intelligenceChannelMappings.userId, actor.id),
          isNull(channels.deletedAt),
        ),
      );
    for (const row of rows) {
      if (!owned.has(row.agentId)) continue;
      const appendOnlyRows = (await database.execute(sql`
        SELECT payload FROM local_thread_message
        WHERE thread_id = ${row.threadId}
        ORDER BY ordinal ASC
      `)) as unknown as Array<{
        payload: {
          id?: string;
          role?: string;
          content?: unknown;
          createdAt?: string;
        };
      }>;
      let rawMessages = appendOnlyRows.map((entry) => entry.payload);
      if (rawMessages.length === 0) {
        const [run] = (await database.execute(sql`
          SELECT messages FROM local_thread_run
          WHERE thread_id = ${row.threadId} AND jsonb_array_length(messages) > 0
          ORDER BY seq DESC LIMIT 1
        `)) as Array<{
          messages: Array<{
            id?: string;
            role?: string;
            content?: unknown;
            createdAt?: string;
          }>;
        }>;
        rawMessages = run?.messages ?? [];
      }
      const timeRows = (await database.execute(sql`
        SELECT message_id, at FROM thread_message_time
        WHERE thread_id = ${row.threadId}
      `)) as unknown as { message_id: string; at: Date }[];
      const messageTimes = new Map(
        timeRows.map((time) => [
          time.message_id,
          new Date(time.at).toISOString(),
        ]),
      );
      const messages = rawMessages.flatMap((message) => {
        if (message.role !== "user" && message.role !== "assistant") return [];
        const content =
          typeof message.content === "string" ? message.content : "";
        return content
          ? [
              {
                id: message.id ?? stableId("m", row.channelId, content),
                role: message.role as "user" | "assistant",
                content,
                createdAt:
                  message.createdAt ??
                  (message.id ? messageTimes.get(message.id) : undefined) ??
                  null,
              },
            ]
          : [];
      });
      bundle.channels.push({
        key: row.channelId,
        name: row.name,
        title: row.title ?? row.name,
        agentKeys: [row.agentId],
        messages,
      });
    }
  }
  return bundle;
}
