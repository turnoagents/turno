#!/usr/bin/env bun
/**
 * Import a package from another app into Turno, and export Turno's own workspace.
 *
 * THE PACKAGE IS READ ON THIS COMPUTER. The CLI turns a file into a `turno.bundle` (the same shape
 * the screen will send) before it touches the database; the server-side core then plans and applies
 * it. The three sources of this phase are OpenBot's transfer/import JSON, a Grok Bot reply (our
 * prompt or the formats the Grok ecosystem already uses), and Turno's own export.
 *
 * USAGE.
 *   bun server/scripts/import-turno.ts --from grok-bot --source reply.txt \
 *     --database <url> --owner <id|email> [--apply] [--report plan.json] [--exclude key,key]
 *   bun server/scripts/import-turno.ts --export turno.json --database <url> --owner <id|email> \
 *     [--with-history]
 *   bun server/scripts/import-turno.ts --print-grok-prompt
 *
 * `--from auto` detects a `.zip` OpenBot transfer, a Turno package, a Grok reply or a pasted JSON.
 * A dry run is the default; `--apply` writes the plan. A second apply updates the rows the first
 * made and never duplicates them.
 */

import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { createDatabase } from "../src/db/client";
import { users } from "../src/db/schema";
import {
  BundleError,
  GROK_EXPORT_PROMPT,
  type ImportBundle,
  readAgenteschat,
  readGrok,
  readOpenBotFile,
  readTurnoBundle,
} from "../src/import/bundle";
import {
  applyBundle,
  exportTurno,
  type ImportPlan,
  planBundle,
} from "../src/import/plan";

function argument(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index < 0 ? undefined : process.argv[index + 1];
}

function has(name: string): boolean {
  return process.argv.includes(name);
}

function readBundle(path: string, from: string): ImportBundle {
  const bytes = readFileSync(path);
  if (from === "openbot-transfer" || (from === "auto" && path.endsWith(".zip")))
    return readOpenBotFile(path);
  const text = new TextDecoder().decode(bytes).replace(/^\uFEFF/, "");
  if (from === "grok-bot" || from === "grok") return readGrok(text);
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    if (from === "turno")
      throw new BundleError("invalid", "The Turno package is not valid JSON.");
    return readGrok(text);
  }
  if (
    json &&
    typeof json === "object" &&
    "format" in json &&
    (json as { format?: unknown }).format === "turno.bundle"
  )
    return readTurnoBundle(json);
  if (
    json &&
    typeof json === "object" &&
    "format" in json &&
    (json as { format?: unknown }).format === "agenteschat.bundle"
  )
    return readAgenteschat(json);
  if (
    json &&
    typeof json === "object" &&
    "format" in json &&
    String((json as { format?: unknown }).format).startsWith("openbot-")
  )
    return readOpenBotFile(path);
  if (from === "turno")
    throw new BundleError("unrecognized", "This is not a Turno package.");
  return readGrok(text);
}

function renderPlan(plan: ImportPlan): string {
  const lines = [
    `# Importação para o Turno`,
    "",
    `Fonte: **${plan.source.name}** (${plan.source.app})`,
    "",
    "## Leitores",
    "",
    ...plan.readers.map(
      (reader) => `- ${reader.component}: ${reader.license} — ${reader.origin}`,
    ),
    "",
    "## Por tipo",
    "",
    "| Tipo | Encontrados | Novos | Atualizam | Pulados |",
    "| --- | ---: | ---: | ---: | ---: |",
    ...plan.byType.map(
      (row) =>
        `| ${row.type} | ${row.found} | ${row.created} | ${row.updated} | ${row.skipped} |`,
    ),
    "",
    "## Agentes",
    "",
    ...plan.agents.map(
      (agent) =>
        `- **${agent.name}** (\`${agent.id}\`): ${agent.action}${
          agent.awaitingAccount ? " · aguardando conta" : ""
        }`,
    ),
    "",
    "## Reconecte",
    "",
    ...(plan.reconnect.length
      ? plan.reconnect.map(
          (item) =>
            `- **${item.label}** (${item.provider}) — ${
              item.connected ? "conectada" : "reconectar"
            } em ${item.settingsPath}`,
        )
      : ["- nada a reconectar."]),
    "",
    "## Pulados",
    "",
    ...(plan.skipped.length
      ? plan.skipped.map(
          (item) =>
            `- **${item.kind}** \`${item.key}\` (${item.label}): ${item.code} — ${item.reason}`,
        )
      : ["- nenhum."]),
    "",
    "## O que não vem",
    "",
    ...(plan.notIncluded.length
      ? plan.notIncluded.map((line) => `- ${line}`)
      : ["- nada."]),
    "",
    `Segredos deixados de fora: **${plan.secretsSkipped}**.`,
    "",
  ];
  return lines.join("\n");
}

if (import.meta.main) {
  if (has("--print-grok-prompt")) {
    console.log(GROK_EXPORT_PROMPT);
    process.exit(0);
  }
  const databaseUrl = argument("--database") ?? process.env.DATABASE_URL;
  const owner = argument("--owner");
  if (!databaseUrl || !owner) {
    console.error(
      "usage: bun server/scripts/import-turno.ts (--from <source> --source <file> | --export <file>) --database <url> --owner <id|email> [--apply] [--with-history] [--report <file>] [--exclude <key,key>] [--print-grok-prompt]",
    );
    process.exit(2);
  }
  const database = createDatabase(databaseUrl, { timeouts: false });
  try {
    const [user] = await database
      .select({ id: users.id })
      .from(users)
      .where(
        owner.includes("@")
          ? eq(users.email, owner.trim().toLowerCase())
          : eq(users.id, owner),
      )
      .limit(1);
    if (!user) throw new Error(`owner not found: ${owner}`);
    const actor = { id: user.id, role: "admin" as const };
    const exportPath = argument("--export");
    if (exportPath) {
      const bundle = await exportTurno(database, actor, {
        withHistory: has("--with-history"),
      });
      await Bun.write(exportPath, `${JSON.stringify(bundle, null, 2)}\n`);
      console.log(
        JSON.stringify({
          exported: exportPath,
          agents: bundle.agents.length,
          skills: bundle.skills.length,
          channels: bundle.channels.length,
        }),
      );
      process.exit(0);
    }
    const source = argument("--source");
    if (!source) {
      console.error("--source is required unless --export is used");
      process.exit(2);
    }
    const from = argument("--from") ?? "auto";
    const bundle = readBundle(source, from);
    const plan = await planBundle(database, actor, bundle);
    const excluded = new Set(
      (argument("--exclude") ?? "")
        .split(",")
        .map((value) => value.trim())
        .filter(Boolean),
    );
    const report = has("--apply")
      ? await applyBundle(database, actor, bundle, plan, { exclude: excluded })
      : plan;
    const rendered = renderPlan(report);
    const reportPath = argument("--report");
    if (reportPath)
      await Bun.write(reportPath, `${JSON.stringify(report, null, 2)}\n`);
    console.log(rendered);
    if (!has("--apply"))
      console.log(
        "Dry run: nothing was written. Run again with --apply to import.",
      );
  } finally {
    await database.$client.close();
  }
}
