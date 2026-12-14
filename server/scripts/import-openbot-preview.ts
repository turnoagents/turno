#!/usr/bin/env bun
/**
 * Local dry run of the OpenBot importer.
 *
 * The full importer asks the target Turno database which AI providers the person already
 * reconnected, even in a dry run. The preview deliberately hands it a database that cannot answer:
 * `runImport` catches that read, reports every account as not connected yet, and returns before any
 * write because `apply` is false. Nothing here opens a network connection.
 *
 * The wrapper `scripts/import-openbot-vps.sh` uses this so the person can read the preview without
 * sending the OpenBot database, the agent folders or anything else off the Mac.
 *
 *   bun server/scripts/import-openbot-preview.ts --source <OpenBot data> [--only-agent <id>] \
 *     [--report <file>]
 */

import type { Database } from "../src/db/client";
import { renderReport, runImport } from "./import-openbot";

function argument(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index < 0 ? undefined : process.argv[index + 1];
}

const source = argument("--source");
const reportPath = argument("--report");
const onlyAgent = argument("--only-agent");

if (!source) {
  console.error(
    "usage: bun server/scripts/import-openbot-preview.ts --source <dir> [--only-agent <id>] [--report <file>]",
  );
  process.exit(2);
}

/*
 * A database object that refuses every query. `runImport` only asks it for the providers already
 * connected; the catch in the importer turns the refusal into "not connected yet". No other call
 * reaches the database before the apply branch, which this script never takes.
 */
const database = {
  select() {
    throw new Error("local preview: the target database is not available");
  },
} as unknown as Database;

const report = await runImport({
  source,
  database,
  actor: { id: "local-preview", role: "user" },
  apply: false,
  onlyAgent,
});

report.approvedDifferences.push(
  "Prévia local: o estado de conexão das contas será conferido no servidor antes do apply.",
);

const rendered = [
  "# Prévia local do OpenBot (nenhum dado saiu deste Mac)",
  "",
  "Esta prévia lê apenas o `openbot.db` e as pastas `Agents/` e `avatars/` locais. A coluna",
  '"Reconecte estas contas" lista os provedores usados pelo OpenBot; o estado "conectado" será',
  "conferido no banco do Turno quando o importador rodar no servidor.",
  "",
  renderReport(report),
].join("\n");

if (reportPath) await Bun.write(reportPath, rendered);
console.log(rendered);

if (report.errors.length > 0) process.exitCode = 1;
