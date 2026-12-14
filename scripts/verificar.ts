/**
 * Unified verification entrypoint with three tiers:
 *
 *   bun run verificar rapido     # diff-only: impacted typecheck + biome + related tests (< 2 min)
 *   bun run verificar completo   # pre-commit sweep: all types + biome + parallel app/server/toolkit tests
 *   bun run verificar beta       # completo + full e2e + desktop build
 *
 * Set `VERIFICAR_FILES="path1 path2"` to override git diff detection (e.g. from kit/verificar.sh).
 */

import { existsSync, readdirSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import {
  createTestLogDir,
  type FailedTestEntry,
  parseBunTestOutput,
  writeShardLog,
} from "./test-report";

const root = resolve(import.meta.dir, "..");

export type VerificarTier = "rapido" | "completo" | "beta";

export interface RapidoPlan {
  typecheckTargets: string[];
  lintFiles: string[];
  testFiles: string[];
}

function parseTier(arg: string | undefined): VerificarTier {
  if (!arg || arg === "rapido") return "rapido";
  if (arg === "completo" || arg === "beta") return arg;
  throw new Error(
    `Unknown tier "${arg}". Expected one of: rapido, completo, beta.`,
  );
}

function inferTypecheckTargets(changedFiles: string[]): string[] {
  const targets = new Set<string>();
  for (const file of changedFiles) {
    if (file.startsWith("app/")) targets.add("app");
    else if (file.startsWith("server/")) targets.add("server");
    else if (file.startsWith("worker/")) targets.add("worker");
    else if (file.startsWith("extension/")) targets.add("extension");
    else if (file.startsWith("shared/")) {
      targets.add("shared");
      targets.add("app");
      targets.add("server");
    } else if (file.startsWith("toolkit/")) {
      targets.add("toolkit");
      targets.add("server");
    } else if (file.startsWith("central/")) targets.add("central");
  }
  return [...targets];
}

function findRelatedTests(
  changedFiles: string[],
  repoRoot: string = root,
): string[] {
  const tests = new Set<string>();
  for (const file of changedFiles) {
    if (/\.test\.tsx?$/.test(file) && !file.startsWith("e2e/")) {
      if (existsSync(join(repoRoot, file))) tests.add(file);
      continue;
    }
    const stem = basename(file).replace(/\.(ts|tsx|js|jsx)$/, "");
    if (!stem || stem === "index") continue;
    const candidateDirs = file.startsWith("app/")
      ? ["app/tests"]
      : file.startsWith("server/")
        ? ["server/tests"]
        : file.startsWith("toolkit/")
          ? ["toolkit/tests"]
          : file.startsWith("scripts/")
            ? ["scripts"]
            : [];
    for (const dir of candidateDirs) {
      const fullDir = join(repoRoot, dir);
      if (!existsSync(fullDir)) continue;
      for (const entry of readdirSync(fullDir)) {
        if (
          /\.test\.tsx?$/.test(entry) &&
          (entry.startsWith(`${stem}.`) || entry.startsWith(`${stem}-`))
        ) {
          tests.add(`${dir}/${entry}`);
        }
      }
    }
  }
  return [...tests].sort();
}

function buildRapidoPlan(
  changedFiles: string[],
  repoRoot: string = root,
): RapidoPlan {
  const lintFiles = changedFiles.filter(
    (f) => /\.(ts|tsx|js|json|css)$/.test(f) && existsSync(join(repoRoot, f)),
  );
  return {
    typecheckTargets: inferTypecheckTargets(changedFiles),
    lintFiles,
    testFiles: findRelatedTests(changedFiles, repoRoot),
  };
}

function detectChangedFiles(): string[] {
  const explicit = process.env.VERIFICAR_FILES?.trim();
  if (explicit) {
    return explicit.split(/\s+/).filter(Boolean);
  }
  const diff = Bun.spawnSync({
    cmd: ["git", "status", "--porcelain"],
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (diff.exitCode !== 0) return [];
  return diff.stdout
    .toString()
    .split("\n")
    .map((line) => line.slice(3).trim())
    .filter(Boolean);
}

/**
 * Extracts failed test entries emitted either directly by `bun test` or by
 * `test-app-parallel` / `test-server-parallel` summary lines (`- [shard] file :: test`).
 */
function extractVerificarFailures(output: string): FailedTestEntry[] {
  const parsed = parseBunTestOutput(output).failures;
  const seen = new Set(parsed.map((f) => `${f.file}::${f.name}`));
  for (const line of output.split(/\r?\n/)) {
    const m = /^\s*-\s+\[[^\]]+\]\s+(.+?)\s+::\s+(.+)$/.exec(line);
    if (m) {
      const file = m[1].trim();
      const name = m[2].trim();
      const key = `${file}::${name}`;
      if (!seen.has(key)) {
        seen.add(key);
        parsed.push({ file, name });
      }
    }
  }
  return parsed;
}

function runStep(
  label: string,
  cmd: string[],
  logDir: string,
  env = process.env,
): void {
  const started = Date.now();
  console.log(`\n==> ${label}`);
  const res = Bun.spawnSync({
    cmd,
    cwd: root,
    env: { ...env, TEST_LOG_DIR: logDir },
    stdout: "pipe",
    stderr: "pipe",
  });
  const stdout = res.stdout ? res.stdout.toString() : "";
  const stderr = res.stderr ? res.stderr.toString() : "";
  if (stdout) process.stdout.write(stdout);
  if (stderr) process.stderr.write(stderr);

  const combined = `${stdout}\n${stderr}`.trim();
  const logPath = writeShardLog(logDir, label, combined);
  const secs = ((Date.now() - started) / 1000).toFixed(1);

  if (res.exitCode !== 0) {
    const failures = extractVerificarFailures(combined);
    console.error(`\nFAIL: ${label} (${secs}s, exit ${res.exitCode})`);
    if (failures.length > 0) {
      console.error(`Failed tests in "${label}" (${failures.length}):`);
      for (const f of failures) {
        console.error(`  - ${f.file} :: ${f.name}`);
      }
    }
    console.error(`Full step log: ${logPath}`);
    process.exit(res.exitCode ?? 1);
  }
  console.log(`OK: ${label} (${secs}s) [log: ${logPath}]`);
}

if (import.meta.main) {
  const tier = parseTier(process.argv[2]);
  const started = Date.now();
  const logDir = createTestLogDir(`verificar-${tier}`);

  if (tier === "rapido") {
    const changed = detectChangedFiles();
    const plan = buildRapidoPlan(changed);
    console.log(
      `verificar rapido: ${changed.length} changed file(s), ${plan.typecheckTargets.length} typecheck target(s), ${plan.testFiles.length} related test(s)`,
    );
    if (plan.lintFiles.length > 0) {
      runStep(
        "biome check (changed files)",
        ["bunx", "biome", "check", ...plan.lintFiles],
        logDir,
      );
    }
    if (plan.typecheckTargets.length > 0) {
      runStep(
        "typecheck (impacted workspaces)",
        ["bun", "scripts/typecheck-parallel.ts", ...plan.typecheckTargets],
        logDir,
      );
    }
    if (plan.testFiles.length > 0) {
      runStep("related tests", ["bun", "test", ...plan.testFiles], logDir);
    }
  } else if (tier === "completo") {
    runStep("biome format & lint", ["bunx", "biome", "check"], logDir);
    runStep(
      "typecheck (parallel incremental)",
      ["bun", "scripts/typecheck-parallel.ts"],
      logDir,
    );
    runStep(
      "toolkit + shared + worker tests",
      ["bun", "test", "toolkit/tests", "shared", "worker/tests"],
      logDir,
    );
    runStep(
      "app tests (parallel shards)",
      ["bun", "scripts/test-app-parallel.ts"],
      logDir,
    );
    runStep(
      "server unit tests (parallel shards)",
      ["bun", "scripts/test-server-parallel.ts"],
      logDir,
    );
    runStep(
      "server integration tests (parallel shards)",
      ["bun", "scripts/test-server-parallel.ts", "--integration"],
      logDir,
    );
    runStep(
      "app local build check",
      ["bun", "run", "--cwd", "app", "build"],
      logDir,
      {
        ...process.env,
        VITE_LOCAL_CHECK: "1",
      },
    );
  } else {
    runStep(
      "verificar completo",
      ["bun", "scripts/verificar.ts", "completo"],
      logDir,
    );
    runStep("e2e full suite", ["bun", "e2e/run.ts"], logDir);
    runStep(
      "desktop build",
      ["bun", "run", "--cwd", "desktop", "build"],
      logDir,
    );
  }

  console.log(
    `\nverificar ${tier}: PASS (${((Date.now() - started) / 1000).toFixed(1)}s) [logs: ${logDir}]`,
  );
}

export {
  buildRapidoPlan,
  extractVerificarFailures,
  findRelatedTests,
  inferTypecheckTargets,
  parseTier,
};
