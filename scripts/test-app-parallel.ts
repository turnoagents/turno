/**
 * Parallel time-balanced runner for `app` tests.
 *
 * `bun test --isolate` runs one file at a time in a single process, which takes ~18.6 min across
 * 900+ files on a 16 GB Mac. Splitting files across up to `TEST_WORKERS` (default 4, capped at 4
 * for 16 GB RAM) concurrent Bun processes cuts wall time roughly linearly while keeping the exact
 * same assertions and isolation guarantees:
 *
 * - Files that use `mock.module`, mutate global browser/fetch/timer state, or switch i18n
 *   language run with `--isolate` inside their balanced shard.
 * - Pure files with no global state leaks run in shared-process shards (avoiding per-file VM
 *   teardown).
 *
 * Usage:
 *   bun scripts/test-app-parallel.ts
 *   TEST_WORKERS=4 bun scripts/test-app-parallel.ts
 *   bun scripts/test-app-parallel.ts app/tests/foo.test.tsx app/tests/bar.test.ts
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import {
  aggregateShardReports,
  createTestLogDir,
  parseBunTestOutput,
  printAggregatedReport,
  type ShardRunRecord,
  writeShardLog,
} from "./test-report";

const root = resolve(import.meta.dir, "..");
const appDir = join(root, "app");

export interface AppShardPlan {
  isolated: string[][];
  shared: string[][];
  totalFiles: number;
  isolatedCount: number;
  sharedCount: number;
}

function walkTestFiles(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walkTestFiles(full, out);
    } else if (/\.test\.tsx?$/.test(entry.name)) {
      out.push(relative(root, full).replaceAll("\\", "/"));
    }
  }
  return out;
}

function loadTimings(): Record<string, number> {
  const path = join(root, "scripts", "test-timings.json");
  if (!existsSync(path)) return {};
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as {
      files?: Record<string, number>;
    };
    return parsed.files ?? {};
  } catch {
    return {};
  }
}

/**
 * Conservative static check: a file needs `--isolate` if it registers module mocks, mutates
 * global browser/fetch/timer/DOM state, or calls `changeLanguage`. Everything else is safe in a
 * shared shard process.
 */
function needsIsolation(relPath: string): boolean {
  const full = join(root, relPath);
  if (!existsSync(full)) return true;
  const content = readFileSync(full, "utf8");
  return (
    /\bmock\.module\s*\(/.test(content) ||
    /\b(globalThis|global|window|document)\.(fetch|location|window|document|addEventListener|removeEventListener|localStorage|sessionStorage|navigator|history|matchMedia|ResizeObserver|IntersectionObserver|WebSocket|EventSource)\s*=/.test(
      content,
    ) ||
    /\(\s*(?:globalThis|global|window|document)\s+as\s+[^)]+\)\.\w+\s*=/.test(
      content,
    ) ||
    /Object\.defineProperty\s*\(\s*(globalThis|global|window|document|navigator)\b/.test(
      content,
    ) ||
    /Reflect\.(set|deleteProperty)\s*\(\s*(globalThis|global|window|document)\b/.test(
      content,
    ) ||
    /\bdelete\s+\(?[^\n;]*(globalThis|global|window)\b/.test(content) ||
    /\bspyOn\s*\(\s*(globalThis|global|window|document)\b/.test(content) ||
    /\b(setSystemTime|useFakeTimers)\s*\(/.test(content) ||
    /\bhistory\.(pushState|replaceState)\s*\(/.test(content) ||
    (content.includes("GlobalRegistrator.register") &&
      !content.includes("GlobalRegistrator.unregister")) ||
    /\bchangeLanguage\s*\(/.test(content) ||
    /\bprocess\.env\./.test(content)
  );
}

/** Longest-processing-time-first greedy bin packing into `buckets` shards. */
function balanceShards(
  files: string[],
  timings: Record<string, number>,
  buckets: number,
): string[][] {
  if (files.length === 0) return [];
  const count = Math.max(1, Math.min(buckets, files.length));
  const shards: { files: string[]; load: number }[] = Array.from(
    { length: count },
    () => ({ files: [], load: 0 }),
  );
  const sorted = [...files].sort(
    (a, b) => (timings[b] ?? 150) - (timings[a] ?? 150),
  );
  for (const file of sorted) {
    let lightest = shards[0];
    for (const shard of shards) {
      if (shard.load < lightest.load) lightest = shard;
    }
    lightest.files.push(file);
    lightest.load += timings[file] ?? 150;
  }
  return shards.map((s) => s.files).filter((s) => s.length > 0);
}

function planAppShards(
  files: string[],
  workers: number,
  timings: Record<string, number> = loadTimings(),
): AppShardPlan {
  const isolatedFiles: string[] = [];
  const sharedFiles: string[] = [];
  for (const file of files) {
    if (needsIsolation(file)) isolatedFiles.push(file);
    else sharedFiles.push(file);
  }
  return {
    isolated: balanceShards(isolatedFiles, timings, workers),
    shared: balanceShards(sharedFiles, timings, workers),
    totalFiles: files.length,
    isolatedCount: isolatedFiles.length,
    sharedCount: sharedFiles.length,
  };
}

async function runShard(
  label: string,
  files: string[],
  isolate: boolean,
  logDir: string,
): Promise<ShardRunRecord> {
  const started = Date.now();
  const relToApp = files.map((f) =>
    f.startsWith("app/") ? f.slice("app/".length) : f,
  );
  const cmd = [
    "bun",
    "test",
    ...(isolate ? ["--isolate"] : []),
    "--timeout",
    "15000",
    ...relToApp,
  ];
  const proc = Bun.spawn({
    cmd,
    cwd: appDir,
    env: process.env,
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
  const parsed = parseBunTestOutput(output);
  return {
    label,
    files,
    exitCode,
    ms: Date.now() - started,
    output,
    logPath,
    parsed,
  };
}

async function runPool<T>(
  tasks: (() => Promise<T>)[],
  concurrency: number,
): Promise<T[]> {
  const results: T[] = new Array(tasks.length);
  let next = 0;
  const runners = Array.from(
    { length: Math.min(concurrency, tasks.length) },
    async () => {
      while (next < tasks.length) {
        const idx = next++;
        results[idx] = await tasks[idx]();
      }
    },
  );
  await Promise.all(runners);
  return results;
}

if (import.meta.main) {
  const requestedWorkers = Number(process.env.TEST_WORKERS ?? "4");
  const workers = Math.max(
    1,
    Math.min(4, Number.isFinite(requestedWorkers) ? requestedWorkers : 4),
  );
  const forceIsolate = process.argv.includes("--isolate");
  const explicitFiles = process.argv.slice(2).filter((a) => !a.startsWith("-"));
  const files =
    explicitFiles.length > 0 ? explicitFiles : walkTestFiles(appDir).sort();

  const gen = Bun.spawnSync({
    cmd: ["bun", "run", "generate:app-config"],
    cwd: root,
    stdout: "inherit",
    stderr: "inherit",
  });
  if (gen.exitCode !== 0) process.exit(gen.exitCode ?? 1);

  const plan = forceIsolate
    ? {
        isolated: balanceShards(files, loadTimings(), workers),
        shared: [] as string[][],
        totalFiles: files.length,
        isolatedCount: files.length,
        sharedCount: 0,
      }
    : planAppShards(files, workers);

  const logDir = createTestLogDir("test-app-parallel");
  console.log(
    `test-app-parallel: ${plan.totalFiles} files (${plan.sharedCount} shared, ${plan.isolatedCount} isolated) across ${workers} workers`,
  );

  const started = Date.now();
  const jobs: (() => Promise<ShardRunRecord>)[] = [];

  plan.shared.forEach((shard, idx) => {
    jobs.push(() =>
      runShard(`shared-${idx + 1}/${plan.shared.length}`, shard, false, logDir),
    );
  });
  plan.isolated.forEach((shard, idx) => {
    jobs.push(() =>
      runShard(
        `isolated-${idx + 1}/${plan.isolated.length}`,
        shard,
        true,
        logDir,
      ),
    );
  });

  const results = await runPool(jobs, workers);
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
    "test-app-parallel",
    aggregated,
    logDir,
    Date.now() - started,
  );

  const hasCoverageError =
    aggregated.missingFiles.length > 0 || aggregated.duplicateFiles.length > 0;
  process.exit(aggregated.failedShards.length > 0 || hasCoverageError ? 1 : 0);
}

export { balanceShards, loadTimings, needsIsolation, planAppShards };
