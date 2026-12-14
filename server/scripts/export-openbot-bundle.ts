#!/usr/bin/env bun
/**
 * Turn one OpenBot source directory into the `turno.bundle` the staged import route reads.
 *
 * WHY A SECOND FILE. `readSource` already knows every table and file the OpenBot importer reads;
 * this file only maps that source to the phase 3 bundle shape. The route never sees `openbot.db`,
 * `Agents/` or the local manifest: it gets one JSON file, by id, from the restricted staging
 * directory. `channels[].key` is the OpenBot conversation id, the value the screen sends back in
 * `apply.exclude`.
 *
 * NO PRE-REDACTION HERE. The server replaces secret-looking passages with `[removido]` and counts
 * them in `secretsRemoved`; the staged file is 0600 under the server user and is deleted after the
 * apply. The exporter must not read `model-accounts`, the vault or any credential.
 *
 * Usage:
 *   bun server/scripts/export-openbot-bundle.ts --source <dir> --out <turno.bundle> --id <id>
 */

import {
  BUNDLE_FORMAT,
  BUNDLE_VERSION,
  type BundleLeftOut,
  type ImportBundle,
  readTurnoBundle,
} from "../src/import/bundle";
import { readSource, type SkippedItem, scheduleFor } from "./import-openbot";

type Source = ReturnType<typeof readSource>["source"];

function argument(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index < 0 ? undefined : process.argv[index + 1];
}

function leftOutKind(kind: SkippedItem["kind"]): BundleLeftOut["kind"] {
  if (kind === "model") return "agent";
  if (kind === "avatar" || kind === "attachment" || kind === "account")
    return kind === "account" ? "app" : "file";
  return kind;
}

/**
 * The bundle, built from the same source the CLI importer reads. Routines that are not a five-field
 * cron are not put under `routines` (the bundle reader drops them); they go to `leftOut` with the
 * reason the source already gives.
 */
export function buildOpenBotBundle(
  source: Source,
  skipped: SkippedItem[],
  id: string,
): ImportBundle {
  const bundle: ImportBundle = {
    format: BUNDLE_FORMAT,
    version: BUNDLE_VERSION,
    source: { app: "openbot", ref: id, name: "OpenBot" },
    agents: [],
    skills: [],
    channels: [],
    accounts: source.accounts.map((account) => ({
      provider: account.provider,
      label: account.label,
    })),
    connections: [],
    leftOut: skipped.map((item) => ({
      kind: leftOutKind(item.kind),
      label: item.label,
      reason: item.reason,
      code: "openbot_skipped",
    })),
    readers: [
      {
        component: "OpenBot source exporter",
        license: "AGPL-3.0-only (this repository)",
        origin: "own",
      },
    ],
  };

  for (const agent of source.agents) {
    const skills = agent.skills.map((skill) => ({
      key: `${agent.id}:${skill.slug}`,
      slug: skill.slug,
      title: skill.title,
      summary: skill.summary,
      instructions: skill.instructions,
    }));
    const routines = agent.routines.flatMap((routine) => {
      const schedule = scheduleFor(routine.schedule);
      if (schedule.kind !== "cron" || !schedule.cron) {
        bundle.leftOut.push({
          kind: "routine",
          label: routine.name || "Rotina",
          reason: schedule.reason ?? "A agenda não é um cron de cinco campos.",
          code: "schedule_unsupported",
        });
        return [];
      }
      return [
        {
          key: routine.id,
          name: routine.name || "Rotina",
          instruction: routine.instruction,
          cron: schedule.cron,
          timezone: routine.timezone || "UTC",
          enabled: routine.active,
        },
      ];
    });
    const memories = agent.memories.map((memory) => ({
      key: memory.id,
      content: memory.content,
      createdAt: memory.createdAt,
    }));

    bundle.agents.push({
      key: agent.id,
      id: agent.id,
      name: agent.name,
      title: agent.title,
      roleDescription: agent.roleDescription,
      instructions: agent.instructions,
      model: agent.model,
      effort: agent.effort,
      skills,
      routines,
      memories,
    });

    if (agent.avatarFile) {
      bundle.leftOut.push({
        kind: "file",
        label: `Avatar de ${agent.name}`,
        reason: "O pacote da fase 3 não leva avatares.",
        code: "avatar_unsupported",
      });
    }

    for (const conversation of agent.conversations) {
      bundle.channels.push({
        key: conversation.id,
        name: agent.name,
        title: conversation.title || agent.name,
        agentKeys: [agent.id],
        messages: conversation.messages.map((message) => ({
          id: message.id,
          role: message.role,
          content: message.content,
          createdAt: message.createdAt,
        })),
      });
      if (conversation.attachments > 0) {
        bundle.leftOut.push({
          kind: "file",
          label: conversation.title || agent.name,
          reason: `${conversation.attachments} anexo(s) ficaram de fora do histórico.`,
          code: "attachments",
        });
      }
      if (conversation.toolCalls > 0) {
        bundle.leftOut.push({
          kind: "message",
          label: conversation.title || agent.name,
          reason: `${conversation.toolCalls} chamada(s) de ferramenta ficaram de fora do histórico.`,
          code: "tool_calls",
        });
      }
    }
  }

  return bundle;
}

if (import.meta.main) {
  const sourceDir = argument("--source");
  const out = argument("--out");
  const id = argument("--id");
  if (!sourceDir || !out || !id) {
    console.error(
      "usage: bun server/scripts/export-openbot-bundle.ts --source <dir> --out <turno.bundle> --id <id>",
    );
    process.exit(2);
  }
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(id)) {
    console.error("invalid bundle id");
    process.exit(2);
  }
  try {
    const { source, skipped } = readSource(sourceDir);
    const bundle = buildOpenBotBundle(source, skipped, id);
    // The route's own validator, so the file on disk is exactly the shape it accepts.
    const validated = readTurnoBundle(bundle);
    await Bun.write(out, JSON.stringify(validated));
    console.log(
      `turno-import: turno.bundle escrito: ${bundle.agents.length} agente(s), ` +
        `${bundle.channels.length} conversa(s), ${bundle.agents.reduce(
          (total, agent) => total + agent.skills.length,
          0,
        )} skill(s)`,
    );
  } catch (error) {
    console.error(
      `export-openbot-bundle: ${error instanceof Error ? error.message : "failed"}`,
    );
    process.exit(1);
  }
}
