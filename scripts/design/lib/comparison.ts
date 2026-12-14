/**
 * The comparison step of `check.ts`, kept apart so a test can make it fail without the real Figma
 * export.
 *
 * Two promises:
 * - the command's exit code is checked first — a failed run never counts as "no divergence";
 * - each run writes to a folder nobody used before, so a JSON left by an earlier run is never read
 *   as if it were this run's answer.
 */

import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export type Row = {
  token: string;
  light: { state: string };
  dark: { state: string };
};
export type Measure = { token: string; state: string };
export type Comparison = { rows: Row[]; measures: Measure[] };

export type Run = { code: number; out: string; err: string };
export type Outcome =
  | { ok: true; comparison: Comparison; dir: string }
  | { ok: false; failure: string; dir: string };

export const JSON_NAME = "tokens-comparison.json";

function detail(run: Run): string {
  return run.err.trim() || run.out.trim();
}

function isComparison(value: unknown): value is Comparison {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as { rows?: unknown; measures?: unknown };
  return Array.isArray(candidate.rows) && Array.isArray(candidate.measures);
}

export function readComparison(options: {
  spawn: (dir: string) => Run;
  prefix?: string;
  read?: (path: string) => unknown;
}): Outcome {
  const dir = mkdtempSync(
    join(tmpdir(), options.prefix ?? "figma-design-check-"),
  );
  const run = options.spawn(dir);

  if (run.code !== 0) {
    const why = detail(run);
    return {
      ok: false,
      dir,
      failure: `compare-tokens saiu com código ${run.code}${why ? `: ${why}` : ""}`,
    };
  }

  const file = join(dir, JSON_NAME);
  const read =
    options.read ?? ((path: string) => JSON.parse(readFileSync(path, "utf8")));
  let parsed: unknown;
  try {
    parsed = read(file);
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      dir,
      failure: `compare-tokens não deixou ${JSON_NAME} legível em ${dir}: ${why}`,
    };
  }

  if (!isComparison(parsed)) {
    return {
      ok: false,
      dir,
      failure: `${JSON_NAME} não tem rows e measures em ${dir}`,
    };
  }

  return { ok: true, comparison: parsed, dir };
}
