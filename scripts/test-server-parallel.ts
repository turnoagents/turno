/**
 * Parallel sharded runner for `server` unit and integration suites.
 *
 * Each shard gets its own disposable PostgreSQL database cloned in ~0.2s from either:
 *   1. `PG_TESTE_SCRIPT` (or `~/OpenBot/Shared/team/scripts/pg-teste.sh` when present), or
 *   2. `CREATE DATABASE ... WITH TEMPLATE` cloned from `TEST_DATABASE_URL`,
 * never starting Docker.
 *
 * Usage:
 *   bun scripts/test-server-parallel.ts                  # default (non-integration, non-external)
 *   bun scripts/test-server-parallel.ts --integration    # *.integration.test.ts
 *   TEST_WORKERS=4 bun scripts/test-server-parallel.ts --integration
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative, resolve } from "node:path";
import { balanceShards, loadTimings } from "./test-app-parallel";
import {
  aggregateShardReports,
  createTestLogDir,
  parseBunTestOutput,
  printAggregatedReport,
  type ShardRunRecord,
  writeShardLog,
} from "./test-report";

const root = resolve(import.meta.dir, "..");

function walkServerTests(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkServerTests(full, out);
    else if (/\.test\.tsx?$/.test(entry.name)) {
      out.push(relative(root, full).replaceAll("\\", "/"));
    }
  }
  return out;
}

function selectServerTestFiles(mode: "default" | "integration"): string[] {
  const externalPath = join(root, "server", "tests", "external-suite.txt");
  const external = new Set(
    existsSync(externalPath)
      ? readFileSync(externalPath, "utf8")
          .split("\n")
          .map((l) => l.split("|")[0]?.trim())
          .filter(Boolean)
      : [],
  );
  const all = walkServerTests(join(root, "server", "tests")).sort();
  return all.filter((f) => {
    if (external.has(f)) return false;
    const isIntegration = f.endsWith(".integration.test.ts");
    return mode === "integration" ? isIntegration : !isIntegration;
  });
}

function findPgTesteScript(): string | null {
  const explicit = process.env.PG_TESTE_SCRIPT?.trim();
  if (explicit && existsSync(explicit)) return explicit;
  const defaultPath = join(
    homedir(),
    "OpenBot",
    "Shared",
    "team",
    "scripts",
    "pg-teste.sh",
  );
  return existsSync(defaultPath) ? defaultPath : null;
}

interface ClonedDb {
  url: string;
  cleanup: () => void;
}

function cloneDatabaseForShard(
  shardIndex: number,
  baseUrl: string | undefined,
): ClonedDb | null {
  const pgTeste = findPgTesteScript();
  if (pgTeste) {
    const name = `shard_${process.pid}_${shardIndex}`;
    const res = Bun.spawnSync({
      cmd: ["bash", pgTeste, "novo", name, process.cwd()],
      stdout: "pipe",
      stderr: "pipe",
    });
    if (res.exitCode === 0) {
      const url = res.stdout.toString().trim().split("\n").pop()?.trim();
      if (url?.startsWith("postgres")) {
        return {
          url,
          cleanup: () => {
            Bun.spawnSync({
              cmd: ["bash", pgTeste, "apagar", name],
              stdout: "ignore",
              stderr: "ignore",
            });
          },
        };
      }
    }
  }

  if (!baseUrl) return null;
  // Clone from TEST_DATABASE_URL using psql WITH TEMPLATE if psql is available.
  const parsed = new URL(baseUrl);
  const templateDb = parsed.pathname.replace(/^\//, "");
  const cloneDb = `${templateDb}_s${process.pid}_${shardIndex}`;
  const adminUrl = new URL(baseUrl);
  adminUrl.pathname = "/postgres";

  const create = Bun.spawnSync({
    cmd: [
      "psql",
      adminUrl.toString(),
      "-v",
      "ON_ERROR_STOP=1",
      "-c",
      `CREATE DATABASE "${cloneDb}" WITH TEMPLATE "${templateDb}"`,
    ],
    stdout: "pipe",
    stderr: "pipe",
  });
  if (create.exitCode !== 0) {
    // Fallback: share baseUrl if template clone is unavailable (e.g., active connections).
    return { url: baseUrl, cleanup: () => {} };
  }
  const shardUrl = new URL(baseUrl);
  shardUrl.pathname = `/${cloneDb}`;
  return {
    url: shardUrl.toString(),
    cleanup: () => {
      Bun.spawnSync({
        cmd: [
          "psql",
          adminUrl.toString(),
          "-c",
          `DROP DATABASE IF EXISTS "${cloneDb}" WITH (FORCE)`,
        ],
        stdout: "ignore",
        stderr: "ignore",
      });
    },
  };
}

if (import.meta.main) {
  const isIntegration = process.argv.includes("--integration");
  const mode = isIntegration ? "integration" : "default";
  const requestedWorkers = Number(process.env.TEST_WORKERS ?? "4");
  const workers = Math.max(
    1,
    Math.min(4, Number.isFinite(requestedWorkers) ? requestedWorkers : 4),
  );

  const baseUrl = process.env.TEST_DATABASE_URL?.trim();
  const pgTeste = findPgTesteScript();
  if (!baseUrl && !pgTeste) {
    console.error(
      "test-server-parallel: set TEST_DATABASE_URL or ensure Shared/team/scripts/pg-teste.sh is available (Docker is disabled).",
    );
    process.exit(1);
  }

  Bun.spawnSync({
    cmd: ["bun", "run", "generate:app-config"],
    cwd: root,
    stdout: "inherit",
    stderr: "inherit",
  });

  if (baseUrl) {
    const mig = Bun.spawnSync({
      cmd: ["bun", "server/scripts/migrate.ts"],
      cwd: root,
      env: {
        ...process.env,
        DATABASE_URL: baseUrl,
        TEST_DATABASE_URL: baseUrl,
      },
      stdout: "inherit",
      stderr: "inherit",
    });
    if (mig.exitCode !== 0) process.exit(mig.exitCode ?? 1);
  }

  const files = selectServerTestFiles(mode);
  const shards = balanceShards(files, loadTimings(), workers);
  const suiteName = `test-server-parallel-${mode}`;
  const logDir = createTestLogDir(suiteName);
  console.log(
    `test-server-parallel (${mode}): ${files.length} files across ${shards.length} parallel shards`,
  );

  const started = Date.now();
  const results: ShardRunRecord[] = await Promise.all(
    shards.map(async (shardFiles, idx) => {
      const label = `server-${mode}-${idx + 1}/${shards.length}`;
      const db = cloneDatabaseForShard(idx + 1, baseUrl);
      if (!db) {
        const output = "Failed to provision shard database";
        const logPath = writeShardLog(logDir, label, output);
        return {
          label,
          files: shardFiles,
          exitCode: 1,
          ms: 0,
          output,
          logPath,
          parsed: parseBunTestOutput(output),
        };
      }
      const shardStart = Date.now();
      try {
        const proc = Bun.spawn({
          cmd: ["bun", "test", ...shardFiles],
          cwd: root,
          env: {
            ...process.env,
            DATABASE_URL: db.url,
            TEST_DATABASE_URL: db.url,
          },
          stdout: "pipe",
          stderr: "pipe",
        });
        const [stdout, stderr, exitCode] = await Promise.all([
          new Response(proc.stdout).text(),
          new Response(proc.stderr).text(),
          proc.exited,
        ]);
        const output = `${stdout}\n${stderr}`.trim();
        const logPath = writeShardLog(logDir, label, output);
        return {
          label,
          files: shardFiles,
          exitCode,
          ms: Date.now() - shardStart,
          output,
          logPath,
          parsed: parseBunTestOutput(output),
        };
      } finally {
        db.cleanup();
      }
    }),
  );

  for (const res of results) {
    const secs = (res.ms / 1000).toFixed(1);
    const { pass, skip, fail, ranFiles } = res.parsed;
    const status = res.exitCode === 0 ? "ok" : "FAIL";
    console.log(
      `  ${status} ${res.label} (${secs}s) ${pass} pass, ${skip} skip, ${fail} fail across ${ranFiles}/${res.files.length} files`,
    );
  }

  const aggregated = aggregateShardReports(results, files);
  printAggregatedReport(
    `test-server-parallel (${mode})`,
    aggregated,
    logDir,
    Date.now() - started,
  );

  const hasCoverageError =
    aggregated.missingFiles.length > 0 || aggregated.duplicateFiles.length > 0;
  process.exit(aggregated.failedShards.length > 0 || hasCoverageError ? 1 : 0);
}

export { selectServerTestFiles };
