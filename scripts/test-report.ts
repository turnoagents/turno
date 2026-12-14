/**
 * Shared test output parser, per-shard log writer, and aggregate failure/count reporter
 * used by `test-app-parallel.ts`, `test-server-parallel.ts`, and `verificar.ts`.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface FailedTestEntry {
  file: string;
  name: string;
}

export interface ParsedBunTestOutput {
  pass: number;
  skip: number;
  fail: number;
  todo: number;
  errors: number;
  ranTests: number;
  ranFiles: number;
  failures: FailedTestEntry[];
}

export interface ShardRunRecord {
  label: string;
  files: string[];
  exitCode: number;
  ms: number;
  output: string;
  logPath: string;
  parsed: ParsedBunTestOutput;
}

export interface AggregatedTestReport {
  pass: number;
  skip: number;
  fail: number;
  todo: number;
  errors: number;
  totalTests: number;
  ranTests: number;
  ranFiles: number;
  plannedFiles: number;
  expectedFiles: number;
  missingFiles: string[];
  duplicateFiles: string[];
  failedShards: ShardRunRecord[];
  failures: Array<FailedTestEntry & { shard: string; logPath: string }>;
}

const ANSI_REGEX = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");
const FILE_HEADER_REGEX = /^([^\s].*\.(?:test|spec)\.[cm]?[jt]sx?):$/;
const FAIL_LINE_REGEX = /^\(fail\)\s+(.+?)(?:\s+\[\d+(?:\.\d+)?m?s\])?$/;
const FAILED_SUMMARY_HEADER_REGEX = /^\d+\s+tests?\s+failed:$/;
const RAN_LINE_REGEX = /^Ran\s+(\d+)\s+tests?\s+across\s+(\d+)\s+files?\./;

function stripAnsi(text: string): string {
  return text.replace(ANSI_REGEX, "");
}

function parseBunTestOutput(rawOutput: string): ParsedBunTestOutput {
  const clean = stripAnsi(rawOutput);
  const lines = clean.split(/\r?\n/);

  let currentFile: string | null = null;
  const failures: FailedTestEntry[] = [];
  const seenUnhandled = new Set<string>();

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();

    // Bun repeats all `(fail)` lines after `N tests failed:` without file headers;
    // stop collecting per-file failures once the summary block begins.
    if (FAILED_SUMMARY_HEADER_REGEX.test(trimmed)) {
      break;
    }

    const fileMatch = FILE_HEADER_REGEX.exec(trimmed);
    if (fileMatch) {
      currentFile = fileMatch[1];
      continue;
    }

    const failMatch = FAIL_LINE_REGEX.exec(trimmed);
    if (failMatch) {
      failures.push({
        file: currentFile ?? "(unknown file)",
        name: failMatch[1].trim(),
      });
      continue;
    }

    if (trimmed === "# Unhandled error between tests") {
      // Find first error summary line in the next ~20 lines.
      let detail = "Unhandled error between tests";
      for (let j = i + 1; j < Math.min(lines.length, i + 25); j++) {
        const candidate = (lines[j] ?? "").trim();
        if (
          /^(?:[A-Z][A-Za-z0-9]*Error|error):/.test(candidate) ||
          candidate.startsWith("error: ")
        ) {
          detail = candidate.slice(0, 160);
          break;
        }
      }
      const file = currentFile ?? "(unknown file)";
      const key = `${file}::${detail}`;
      if (!seenUnhandled.has(key)) {
        seenUnhandled.add(key);
        failures.push({ file, name: `[unhandled] ${detail}` });
      }
    }
  }

  let pass = 0;
  let skip = 0;
  let fail = 0;
  let todo = 0;
  let errors = 0;
  let ranTests = 0;
  let ranFiles = 0;

  // Locate the final `Ran N tests across M files.` block and read the counts right above it.
  let ranLineIdx = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = RAN_LINE_REGEX.exec((lines[i] ?? "").trim());
    if (m) {
      ranTests = Number(m[1]);
      ranFiles = Number(m[2]);
      ranLineIdx = i;
      break;
    }
  }

  const scanStart =
    ranLineIdx >= 0
      ? Math.max(0, ranLineIdx - 10)
      : Math.max(0, lines.length - 12);
  const scanEnd = ranLineIdx >= 0 ? ranLineIdx : lines.length;
  for (let i = scanStart; i < scanEnd; i++) {
    const trimmed = (lines[i] ?? "").trim();
    const passM = /^(\d+)\s+pass\b/.exec(trimmed);
    if (passM) pass = Number(passM[1]);
    const skipM = /^(\d+)\s+skip\b/.exec(trimmed);
    if (skipM) skip = Number(skipM[1]);
    const failM = /^(\d+)\s+fail\b/.exec(trimmed);
    if (failM) fail = Number(failM[1]);
    const todoM = /^(\d+)\s+todo\b/.exec(trimmed);
    if (todoM) todo = Number(todoM[1]);
    const errM = /^(\d+)\s+errors?\b/.exec(trimmed);
    if (errM) errors = Number(errM[1]);
  }

  return { pass, skip, fail, todo, errors, ranTests, ranFiles, failures };
}

function createTestLogDir(suite: string): string {
  const custom = process.env.TEST_LOG_DIR?.trim();
  const safeSuite = suite.replace(/[^a-zA-Z0-9._-]+/g, "-");
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const dir = custom
    ? join(custom, safeSuite)
    : join(tmpdir(), "turno-test-logs", `${safeSuite}-${stamp}-${process.pid}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

function writeShardLog(logDir: string, label: string, output: string): string {
  mkdirSync(logDir, { recursive: true });
  const safeLabel = label
    .replaceAll("/", "-of-")
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const logPath = join(logDir, `${safeLabel || "shard"}.log`);
  writeFileSync(logPath, `${output}\n`, "utf8");
  return logPath;
}

function aggregateShardReports(
  shards: ShardRunRecord[],
  expectedFileList: string[],
): AggregatedTestReport {
  let pass = 0;
  let skip = 0;
  let fail = 0;
  let todo = 0;
  let errors = 0;
  let ranTests = 0;
  let ranFiles = 0;

  const seenCounts = new Map<string, number>();
  const failedShards: ShardRunRecord[] = [];
  const failures: Array<FailedTestEntry & { shard: string; logPath: string }> =
    [];

  for (const shard of shards) {
    pass += shard.parsed.pass;
    skip += shard.parsed.skip;
    fail += shard.parsed.fail;
    todo += shard.parsed.todo;
    errors += shard.parsed.errors;
    ranTests += shard.parsed.ranTests;
    ranFiles += shard.parsed.ranFiles;

    for (const file of shard.files) {
      seenCounts.set(file, (seenCounts.get(file) ?? 0) + 1);
    }

    if (
      shard.exitCode !== 0 ||
      shard.parsed.fail > 0 ||
      shard.parsed.errors > 0
    ) {
      failedShards.push(shard);
    }

    for (const entry of shard.parsed.failures) {
      failures.push({
        shard: shard.label,
        file: entry.file,
        name: entry.name,
        logPath: shard.logPath,
      });
    }
  }

  const missingFiles = expectedFileList.filter((f) => !seenCounts.has(f));
  const duplicateFiles = [...seenCounts.entries()]
    .filter(([, count]) => count > 1)
    .map(([file]) => file);

  return {
    pass,
    skip,
    fail,
    todo,
    errors,
    totalTests: pass + skip + fail + todo,
    ranTests,
    ranFiles,
    plannedFiles: seenCounts.size,
    expectedFiles: expectedFileList.length,
    missingFiles,
    duplicateFiles,
    failedShards,
    failures,
  };
}

function printAggregatedReport(
  suite: string,
  report: AggregatedTestReport,
  logDir: string,
  totalMs: number,
): void {
  const totalSecs = (totalMs / 1000).toFixed(1);

  if (report.missingFiles.length > 0) {
    console.error(
      `\nERROR: ${report.missingFiles.length} test file(s) omitted from shards:`,
    );
    for (const f of report.missingFiles) {
      console.error(`  - ${f}`);
    }
  }
  if (report.duplicateFiles.length > 0) {
    console.error(
      `\nERROR: ${report.duplicateFiles.length} test file(s) scheduled more than once:`,
    );
    for (const f of report.duplicateFiles) {
      console.error(`  - ${f}`);
    }
  }

  if (report.failedShards.length > 0 || report.failures.length > 0) {
    console.error(`\n=== FAILED TESTS (${report.failures.length}) ===`);
    for (const f of report.failures) {
      console.error(`  - [${f.shard}] ${f.file} :: ${f.name}`);
    }
    const shardsWithoutParsedFailures = report.failedShards.filter(
      (s) => s.parsed.failures.length === 0,
    );
    for (const s of shardsWithoutParsedFailures) {
      console.error(
        `  - [${s.label}] exited with code ${s.exitCode} (no parsed test line; see log)`,
      );
    }
    console.error("\nFailed shard logs:");
    for (const s of report.failedShards) {
      console.error(`  - ${s.label}: ${s.logPath}`);
    }
  }

  const errSuffix = report.errors > 0 ? `, ${report.errors} error(s)` : "";
  const todoSuffix = report.todo > 0 ? `, ${report.todo} todo` : "";
  console.log(
    `\n${suite} total: ${report.totalTests} tests (${report.pass} pass, ${report.skip} skip, ${report.fail} fail${todoSuffix}${errSuffix}) across ${report.ranFiles}/${report.expectedFiles} files in ${totalSecs}s (${report.failedShards.length} failed shard(s))`,
  );
  console.log(`Shard logs: ${logDir}`);
}

export {
  aggregateShardReports,
  createTestLogDir,
  parseBunTestOutput,
  printAggregatedReport,
  stripAnsi,
  writeShardLog,
};
