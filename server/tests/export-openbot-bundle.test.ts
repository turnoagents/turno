import { expect, it } from "bun:test";
import { Database as SqliteDatabase } from "bun:sqlite";
import { cpSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildOpenBotBundle } from "../scripts/export-openbot-bundle";
import { readSource } from "../scripts/import-openbot";
import { readTurnoBundle } from "../src/import/bundle";

function fixture(): string {
  const dir = mkdtempSync(join(tmpdir(), "turno-export-fixture-"));
  cpSync(join(import.meta.dir, "fixtures", "openbot"), dir, {
    recursive: true,
  });
  const sqlite = new SqliteDatabase(join(dir, "openbot.db"));
  sqlite.exec(
    readFileSync(
      join(import.meta.dir, "fixtures", "openbot", "openbot.sql"),
      "utf8",
    ),
  );
  sqlite.close();
  return dir;
}

it("maps an OpenBot source to the staged turno.bundle and keeps the conversation key", () => {
  const { source, skipped } = readSource(fixture());
  const bundle = buildOpenBotBundle(source, skipped, "bundle-12345678");

  expect(bundle.format).toBe("turno.bundle");
  expect(bundle.version).toBe(1);
  expect(bundle.source.app).toBe("openbot");
  expect(bundle.agents.map((agent) => agent.key)).toEqual([
    "agent_ana",
    "agent_bia",
    "agent_cc",
  ]);
  const ana = bundle.agents.find((agent) => agent.key === "agent_ana");
  expect(ana?.skills.map((skill) => skill.slug)).toEqual(["relatorio"]);

  const channel = bundle.channels.find(
    (candidate) => candidate.key === "thread_ana_1",
  );
  expect(channel).toBeDefined();
  expect(channel?.agentKeys).toEqual(["agent_ana"]);
  expect(channel?.messages).toHaveLength(5);

  // The route's own reader must accept the file and keep the id the apply excludes by.
  const validated = readTurnoBundle(bundle);
  expect(validated.channels.map((candidate) => candidate.key)).toContain(
    "thread_ana_1",
  );
  expect(
    validated.channels.find((candidate) => candidate.key === "thread_ana_1")
      ?.messages,
  ).toHaveLength(5);
});
