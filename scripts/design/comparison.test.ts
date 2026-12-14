/**
 * The comparison step's promises: a failed command is a failure, and a JSON from an earlier run can
 * never pass as this run's answer. The second one is the bug this file exists for — the fixed folder
 * in `tmp` kept an old `tokens-comparison.json`, so a crash in `compare-tokens` printed `ok`.
 */

import { describe, expect, test } from "bun:test";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JSON_NAME, readComparison } from "./lib/comparison";

const valid = JSON.stringify({
  rows: [
    { token: "bg/canvas", light: { state: "igual" }, dark: { state: "igual" } },
  ],
  measures: [{ token: "radius/lg", state: "igual" }],
});

function writing(file: string, contents: string, code: number, err = "") {
  return (dir: string) => {
    writeFileSync(join(dir, file), contents);
    return { code, out: "", err };
  };
}

describe("readComparison", () => {
  test("a separate folder for every run, empty when the command starts", () => {
    const seen: string[] = [];
    const spawn = (dir: string) => {
      seen.push(dir);
      expect(readdirSync(dir)).toEqual([]);
      writeFileSync(join(dir, JSON_NAME), valid);
      return { code: 0, out: "", err: "" };
    };

    const first = readComparison({ spawn });
    const second = readComparison({ spawn });

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    expect(seen).toHaveLength(2);
    expect(seen[0]).not.toBe(seen[1]);
  });

  test("a stale JSON in the old fixed folder does not make a failed run pass", () => {
    const old = join(tmpdir(), "figma-design-check");
    mkdirSync(old, { recursive: true });
    writeFileSync(join(old, JSON_NAME), valid);

    const outcome = readComparison({
      spawn: () => ({ code: 1, out: "", err: "tokens ausentes" }),
    });

    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.failure).toContain("código 1");
  });

  test("exit code is checked before the JSON is read", () => {
    const outcome = readComparison({
      spawn: writing(JSON_NAME, valid, 1, "boom"),
    });

    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.failure).toContain("código 1");
      expect(outcome.failure).toContain("boom");
    }
  });

  test("a missing JSON after a successful exit is a failure, not a crash", () => {
    const outcome = readComparison({
      spawn: () => ({ code: 0, out: "", err: "" }),
    });

    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.failure).toContain(JSON_NAME);
  });

  test("a JSON without rows and measures is a failure", () => {
    const outcome = readComparison({
      spawn: writing(JSON_NAME, JSON.stringify({ rows: [] }), 0),
    });

    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.failure).toContain("rows");
  });

  test("the successful run's JSON is what the check reads", () => {
    const outcome = readComparison({
      spawn: writing(JSON_NAME, valid, 0),
    });

    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.comparison.rows).toHaveLength(1);
      expect(outcome.comparison.measures).toHaveLength(1);
    }
  });
});
