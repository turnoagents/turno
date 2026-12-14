/**
 * The dry run the import screen calls: one normalized package in, the plan and the 90-day
 * history window out. It writes nothing.
 *
 * WHY A SECOND BARRIER. The copy of an OpenBot installation is cut to 90 days on the person's
 * computer before it travels (the Vértice script), and this module applies the same window again
 * when the package arrives. A package read by somebody else, or an older one kept on disk, must not
 * bring a decade of conversations into Turno just because it was not cut there. The rule is the one
 * the CLI uses: a conversation enters when its LAST message is inside the window, and enters whole;
 * a conversation whose last message is older is left out whole, with its title and date in the
 * report. A conversation with no messages is not history, so the window does not remove it.
 *
 * WHAT LEAVES THE MESSAGES. Secret-looking passages are replaced by `[removido]` and counted; the
 * import never stops for one. The preview returns the sanitized bundle as well as the plan, so the
 * apply that follows writes the redacted text and not the original. Memories and skills keep the
 * stricter rule of the core: one that looks like a secret is skipped, not rewritten.
 *
 * THE AGENT IS PART OF THE DECISION. A conversation whose agent is not in the package cannot be
 * attached to "the first agent" by accident; it is listed as `no_agent`. A channel with more than
 * one agent is a group conversation, and the CLI already leaves those out, so the preview does too
 * (`group`). Every conversation that does come in keeps its own `agentKeys`, and the core writes
 * `local_thread.agent_id` from the first one.
 */

import type { AgentActor } from "../agents/profile-types";
import type { Database } from "../db/client";
import { scrubCommand } from "../telemetry/scrub";
import {
  type BundleChannel,
  type BundleMessage,
  clip,
  type ImportBundle,
  MAX_TITLE,
} from "./bundle";
import { type ImportPlan, planBundle } from "./plan";

/** The CEO's window: the last 90 days, whole conversations. */
export const DEFAULT_HISTORY_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;
const REDACTED = "[REDACTED]";
const REPLACEMENT = "[removido]";

export type HistoryExclusionCode =
  | "outside_window"
  | "history_off"
  | "no_agent"
  | "group";

export type HistoryExclusion = {
  /** The source conversation key; the apply's `exclude` takes this value. */
  id: string;
  /** Stable enough to show and to key a list; the conversation is not in the plan. */
  key: string;
  title: string;
  agentKey: string | null;
  agentName: string | null;
  lastMessageAt: string | null;
  messages: number;
  code: HistoryExclusionCode;
  reason: string;
};

export type HistoryPreview = {
  days: number;
  cutoff: string | null;
  found: { conversations: number; messages: number };
  included: { conversations: number; messages: number };
  excluded: { conversations: number; messages: number };
  /** One row per conversation left out, for the screen's "fica de fora" list. */
  excludedConversations: HistoryExclusion[];
};

/**
 * The preview contract Prisma's screen consumes. It is the existing `ImportPlan` plus the two
 * fields the history needs, so the screen keeps one shape for every source.
 */
export type ImportPreview = ImportPlan & {
  history: HistoryPreview;
  /** Secret-looking passages in message text replaced by `[removido]`. */
  secretsRemoved: number;
};

export type PreviewOptions = {
  /** Defaults to 90; `0` imports no history at all. */
  historyDays?: number;
  /** Injected by tests and by an apply that must freeze the same cutoff. */
  current?: Date;
};

export type PreviewResult = {
  plan: ImportPreview;
  /** The package after the window and the redactions; this is what an apply must write. */
  bundle: ImportBundle;
};

/** Replace every secret-looking passage in a message and count the replacements. */
export function redactMessageText(value: string): {
  text: string;
  count: number;
} {
  const scrubbed = scrubCommand(value);
  const count = (scrubbed.match(/\[REDACTED\]/g) ?? []).length;
  return { text: scrubbed.replaceAll(REDACTED, REPLACEMENT), count };
}

function messageAt(value: string | null, fallback: Date): Date {
  if (!value) return fallback;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? fallback : parsed;
}

function channelKey(bundle: ImportBundle, channel: BundleChannel): string {
  return `${bundle.source.app}:${channel.key}`;
}

function lastMessageAt(channel: BundleChannel, fallback: Date): Date | null {
  const last = channel.messages.at(-1);
  return last ? messageAt(last.createdAt, fallback) : null;
}

/**
 * Plan a package without writing it, applying the history window and redacting message text.
 *
 * The caller that applies must pass the returned `bundle` to `applyBundle`, together with the
 * returned plan. Passing the original bundle would write the conversations the plan excluded.
 */
export async function previewBundle(
  database: Database,
  actor: AgentActor,
  bundle: ImportBundle,
  options: PreviewOptions = {},
): Promise<PreviewResult> {
  const current = options.current ?? new Date();
  const days = Math.max(
    0,
    Math.trunc(options.historyDays ?? DEFAULT_HISTORY_DAYS),
  );
  const cutoff = days > 0 ? new Date(current.getTime() - days * DAY_MS) : null;
  const agentsByKey = new Map(bundle.agents.map((agent) => [agent.key, agent]));
  const found = {
    conversations: bundle.channels.length,
    messages: bundle.channels.reduce(
      (total, channel) => total + channel.messages.length,
      0,
    ),
  };
  const kept: BundleChannel[] = [];
  const excludedConversations: HistoryExclusion[] = [];
  let includedMessages = 0;
  let excludedMessages = 0;
  let secretsRemoved = 0;

  for (const channel of bundle.channels) {
    const resolved = [
      ...new Set(
        channel.agentKeys
          .map((key) => agentsByKey.get(key))
          .filter((agent): agent is NonNullable<typeof agent> =>
            Boolean(agent),
          ),
      ),
    ];
    const last = channel.messages.at(-1);
    const lastAt = lastMessageAt(channel, current);
    const exclude = (
      code: HistoryExclusionCode,
      reason: string,
      agentKey: string | null,
      agentName: string | null,
    ) => {
      excludedMessages += channel.messages.length;
      excludedConversations.push({
        id: channel.key,
        key: channelKey(bundle, channel),
        title: clip(channel.title, MAX_TITLE),
        agentKey,
        agentName,
        lastMessageAt: lastAt?.toISOString() ?? null,
        messages: channel.messages.length,
        code,
        reason,
      });
    };

    if (resolved.length === 0) {
      exclude(
        "no_agent",
        "O agente desta conversa não veio no pacote.",
        channel.agentKeys[0] ?? null,
        null,
      );
      continue;
    }
    if (resolved.length > 1) {
      exclude(
        "group",
        "Conversa com mais de um agente; o histórico entra por agente.",
        resolved[0]?.key ?? null,
        resolved.map((agent) => agent.name).join(", "),
      );
      continue;
    }
    if (last && days === 0) {
      exclude(
        "history_off",
        "Histórico desligado (0 dias).",
        resolved[0].key,
        resolved[0].name,
      );
      continue;
    }
    if (last && cutoff && lastAt && lastAt.getTime() < cutoff.getTime()) {
      exclude(
        "outside_window",
        `Fora da janela de ${days} dias: a última mensagem é de ${lastAt.toISOString()}.`,
        resolved[0].key,
        resolved[0].name,
      );
      continue;
    }

    const messages: BundleMessage[] = [];
    for (const message of channel.messages) {
      const redacted = redactMessageText(message.content);
      secretsRemoved += redacted.count;
      messages.push(
        redacted.count > 0 ? { ...message, content: redacted.text } : message,
      );
    }
    kept.push({ ...channel, messages });
    includedMessages += messages.length;
  }

  const sanitized: ImportBundle = { ...bundle, channels: kept };
  const plan = await planBundle(database, actor, sanitized);
  const history: HistoryPreview = {
    days,
    cutoff: cutoff?.toISOString() ?? null,
    found,
    included: {
      conversations: kept.length,
      messages: includedMessages,
    },
    excluded: {
      conversations: excludedConversations.length,
      messages: excludedMessages,
    },
    excludedConversations,
  };

  /*
   * The skipped list is what the screen shows under "Pulados": the excluded conversations go there
   * with a stable code, exactly like a skill or a routine the plan refused. `byType` is adjusted to
   * the source's totals, so "encontrados" counts what the package had and "pulados" includes what
   * the window left out.
   */
  for (const excluded of excludedConversations)
    plan.skipped.push({
      kind: "conversation",
      key: excluded.key,
      label: excluded.title,
      code: excluded.code,
      reason: excluded.reason,
    });
  const byType = plan.byType.map((row) => {
    if (row.type === "conversation")
      return {
        ...row,
        found: history.found.conversations,
        skipped: row.skipped + history.excluded.conversations,
      };
    if (row.type === "message")
      return {
        ...row,
        found: history.found.messages,
        skipped: row.skipped + history.excluded.messages,
      };
    return row;
  });

  return {
    plan: { ...plan, byType, history, secretsRemoved },
    bundle: sanitized,
  };
}
