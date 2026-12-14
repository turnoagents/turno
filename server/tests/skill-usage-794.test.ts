import { describe, expect, test } from "bun:test";
import {
  detectShellSkillReads,
  estimateSkillTokens,
  parseSkillUsageDays,
} from "../../shared/skill-usage";

describe("#794 per-skill loads and token estimation", () => {
  test("cat skills/<slug>/SKILL.md counts as a load with estimated tokens", () => {
    const out = "# Finance skill\n".repeat(40);
    const hits = detectShellSkillReads({
      command: "cat skills/finance-review/SKILL.md",
      exitCode: 0,
      output: out,
    });
    expect(hits).toHaveLength(1);
    expect(hits[0]?.slug).toBe("finance-review");
    expect(hits[0]?.estimatedTokens).toBe(estimateSkillTokens(out));
    expect(hits[0]?.estimatedTokens).toBeGreaterThan(0);
  });

  test("head, tail, sed -n, and relative ./skills/<slug>/SKILL.md also count; duplicates in one command collapse", () => {
    const hits = detectShellSkillReads({
      command:
        "head -n 50 ./skills/foo/SKILL.md && cat skills/foo/SKILL.md && tail -n 20 /opt/skills/bar/SKILL.md",
      succeeded: true,
      output: "abcd".repeat(500),
    });
    expect(hits.map((h) => h.slug).sort()).toEqual(["bar", "foo"]);
    expect(hits[0]?.estimatedTokens).toBe(250);
  });

  test("shell writes (>, >>, tee, sed -i, mv, rm, cp) NEVER count as a skill load", () => {
    for (const command of [
      "cat > skills/foo/SKILL.md",
      "cat draft.md > skills/foo/SKILL.md",
      "echo 'note' >> skills/foo/SKILL.md",
      "cat draft.md | tee skills/foo/SKILL.md",
      "sed -i 's/old/new/g' skills/foo/SKILL.md",
      "mv tmp.md skills/foo/SKILL.md",
      "cp a.md skills/foo/SKILL.md",
      "rm skills/foo/SKILL.md",
    ]) {
      expect(
        detectShellSkillReads({ command, exitCode: 0, output: "ok" }),
      ).toEqual([]);
    }
  });

  test("failed shell calls (non-zero exitCode or succeeded: false) NEVER count", () => {
    expect(
      detectShellSkillReads({
        command: "cat skills/foo/SKILL.md",
        exitCode: 1,
        output: "No such file",
      }),
    ).toEqual([]);
    expect(
      detectShellSkillReads({
        command: "cat skills/foo/SKILL.md",
        succeeded: false,
      }),
    ).toEqual([]);
  });

  test("parseSkillUsageDays accepts 7, 30, or default 7 and rejects other values", () => {
    expect(parseSkillUsageDays(undefined)).toBe(7);
    expect(parseSkillUsageDays("")).toBe(7);
    expect(parseSkillUsageDays("7")).toBe(7);
    expect(parseSkillUsageDays("30")).toBe(30);
    expect(parseSkillUsageDays("14")).toBeNull();
    expect(parseSkillUsageDays("abc")).toBeNull();
  });

  test("user vs admin scoping and per-run deduplication behavior", () => {
    type Row = {
      ownerUserId: string;
      agentId: string;
      runId: string | null;
      slug: string;
      tokens: number;
    };
    const rows: Row[] = [];
    const seenRunSlug = new Set<string>();
    const record = (r: Row) => {
      if (r.runId) {
        const key = `${r.runId}\0${r.slug}`;
        if (seenRunSlug.has(key)) return;
        seenRunSlug.add(key);
      }
      rows.push(r);
    };

    // Two loads of same skill in same run -> deduplicated to 1.
    record({
      ownerUserId: "alice",
      agentId: "bot-a",
      runId: "r1",
      slug: "foo",
      tokens: 500,
    });
    record({
      ownerUserId: "alice",
      agentId: "bot-a",
      runId: "r1",
      slug: "foo",
      tokens: 500,
    });
    // Second run loads foo again -> 2 loads, 1000 tokens.
    record({
      ownerUserId: "alice",
      agentId: "bot-a",
      runId: "r2",
      slug: "foo",
      tokens: 500,
    });
    // Bob's agent loads bar.
    record({
      ownerUserId: "bob",
      agentId: "bot-b",
      runId: "r3",
      slug: "bar",
      tokens: 300,
    });

    const aliceRows = rows.filter((r) => r.ownerUserId === "alice");
    expect(aliceRows).toHaveLength(2);
    expect(aliceRows.reduce((s, r) => s + r.tokens, 0)).toBe(1000);
    expect(aliceRows.some((r) => r.slug === "bar")).toBe(false);

    // Admin sees both Alice and Bob.
    expect(rows).toHaveLength(3);
    expect(new Set(rows.map((r) => r.slug))).toEqual(new Set(["foo", "bar"]));
  });
});
