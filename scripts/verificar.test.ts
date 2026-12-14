import { describe, expect, test } from "bun:test";
import { balanceShards, needsIsolation } from "./test-app-parallel";
import { aggregateShardReports, parseBunTestOutput } from "./test-report";
import { selectTargets } from "./typecheck-parallel";
import {
  buildRapidoPlan,
  extractVerificarFailures,
  inferTypecheckTargets,
  parseTier,
} from "./verificar";

describe("verificar CLI tiers and selection", () => {
  test("parses rapido, completo, beta and defaults to rapido", () => {
    expect(parseTier(undefined)).toBe("rapido");
    expect(parseTier("rapido")).toBe("rapido");
    expect(parseTier("completo")).toBe("completo");
    expect(parseTier("beta")).toBe("beta");
    expect(() => parseTier("unknown")).toThrow();
  });

  test("infers impacted workspaces from changed paths", () => {
    expect(inferTypecheckTargets(["app/src/foo.ts"])).toEqual(["app"]);
    expect(inferTypecheckTargets(["shared/bar.ts"]).sort()).toEqual([
      "app",
      "server",
      "shared",
    ]);
    expect(inferTypecheckTargets(["toolkit/src/lease.ts"]).sort()).toEqual([
      "server",
      "toolkit",
    ]);
  });

  test("buildRapidoPlan selects lintable files and related tests", () => {
    const plan = buildRapidoPlan(["scripts/verificar.ts"]);
    expect(plan.lintFiles).toContain("scripts/verificar.ts");
    expect(plan.testFiles).toContain("scripts/verificar.test.ts");
  });

  test("balanceShards distributes heavy files evenly across workers", () => {
    const shards = balanceShards(
      ["a.test.ts", "b.test.ts", "c.test.ts", "d.test.ts"],
      {
        "a.test.ts": 1000,
        "b.test.ts": 900,
        "c.test.ts": 100,
        "d.test.ts": 50,
      },
      2,
    );
    expect(shards).toHaveLength(2);
    expect(shards[0]).toContain("a.test.ts");
    expect(shards[1]).toContain("b.test.ts");
  });

  test("selectTargets filters typecheck workspaces", () => {
    expect(selectTargets(["app", "server"]).map((t) => t.name)).toEqual([
      "app",
      "server",
    ]);
  });

  test("needsIsolation catches global window casts and unclosed GlobalRegistrator", () => {
    expect(needsIsolation("app/tests/auth-client.test.ts")).toBe(true);
    expect(needsIsolation("app/tests/earlier-messages-81.test.tsx")).toBe(true);
    expect(needsIsolation("app/tests/this-computer-back-end.test.tsx")).toBe(
      true,
    );
  });

  test("parseBunTestOutput lists every failure with its file and ignores repeated summary lines", () => {
    const sample = [
      "tests/alpha.test.tsx:",
      "(pass) renders cleanly [1.20ms]",
      "(fail) keeps focus on submit [3.40ms]",
      "",
      "tests/beta.test.ts:",
      "(pass) formats currency [0.50ms]",
      "",
      "1 tests failed:",
      "(fail) keeps focus on submit [3.40ms]",
      "",
      " 2 pass",
      " 1 skip",
      " 1 fail",
      "Ran 4 tests across 2 files. [12.00ms]",
    ].join("\n");

    const parsed = parseBunTestOutput(sample);
    expect(parsed.pass).toBe(2);
    expect(parsed.skip).toBe(1);
    expect(parsed.fail).toBe(1);
    expect(parsed.ranTests).toBe(4);
    expect(parsed.ranFiles).toBe(2);
    expect(parsed.failures).toEqual([
      { file: "tests/alpha.test.tsx", name: "keeps focus on submit" },
    ]);
  });

  test("aggregateShardReports sums totals and detects missing files", () => {
    const parsed1 = parseBunTestOutput(
      " 10 pass\n 2 skip\n 0 fail\nRan 12 tests across 2 files. [1.0s]\n",
    );
    const parsed2 = parseBunTestOutput(
      "tests/c.test.ts:\n(fail) boom [1.0ms]\n 4 pass\n 1 fail\nRan 5 tests across 1 files. [1.0s]\n",
    );
    const agg = aggregateShardReports(
      [
        {
          label: "shared-1/2",
          files: ["tests/a.test.ts", "tests/b.test.ts"],
          exitCode: 0,
          ms: 1000,
          output: "",
          logPath: "/tmp/s1.log",
          parsed: parsed1,
        },
        {
          label: "shared-2/2",
          files: ["tests/c.test.ts"],
          exitCode: 1,
          ms: 1000,
          output: "",
          logPath: "/tmp/s2.log",
          parsed: parsed2,
        },
      ],
      [
        "tests/a.test.ts",
        "tests/b.test.ts",
        "tests/c.test.ts",
        "tests/d.test.ts",
      ],
    );
    expect(agg.totalTests).toBe(17);
    expect(agg.pass).toBe(14);
    expect(agg.skip).toBe(2);
    expect(agg.fail).toBe(1);
    expect(agg.missingFiles).toEqual(["tests/d.test.ts"]);
    expect(agg.failures).toEqual([
      {
        shard: "shared-2/2",
        file: "tests/c.test.ts",
        name: "boom",
        logPath: "/tmp/s2.log",
      },
    ]);
  });

  test("extractVerificarFailures parses parallel runner failure summary lines", () => {
    const out = [
      "=== FAILED TESTS (1) ===",
      "  - [shared-2/4] tests/foo.test.tsx :: renders modal",
    ].join("\n");
    expect(extractVerificarFailures(out)).toEqual([
      { file: "tests/foo.test.tsx", name: "renders modal" },
    ]);
  });
});
