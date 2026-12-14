import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/*
 * The wiring guard `SKILL-AUTO` needs (`SKILL-AUTO`, the brief's persistence item).
 *
 * The failure this catches is an ABSENCE: the tool writes the revision, the row is stored, and the
 * line never appears — or appears live and is gone after a reload. A unit test of the tool passes
 * either way. These are plain file reads, so they run without a database.
 */

const server = join(import.meta.dir, "..", "src");
const read = (path: string) => readFileSync(join(server, path), "utf8");

/** The whole call expression of `name(...)`, balanced, from its first occurrence. */
function callOf(source: string, name: string): string | undefined {
  const at = source.indexOf(`${name}(`);
  if (at === -1) return undefined;
  let depth = 0;
  for (let index = source.indexOf("(", at); index < source.length; index += 1) {
    const character = source[index];
    if (character === "(") depth += 1;
    else if (character === ")") {
      depth -= 1;
      if (depth === 0) return source.slice(at, index + 1);
    }
  }
  return undefined;
}

describe("both runs announce a revision they wrote", () => {
  test("every skill_propose tool is built with onRevised and the database", () => {
    /*
     * Counted rather than named, like the delivered-file guard: the catalogue's entry writes
     * nothing, so it may omit the notifier, but every run's must have both.
     */
    const index = read("index.ts");
    const built = index.match(/skillProposeTool\(\{[\s\S]*?\n\s*\}\)/g) ?? [];
    expect(built.length).toBeGreaterThan(0);
    for (const tool of built) {
      // Every one of them is handed the database the revision row lives in.
      expect(tool).toContain("database");
    }
    // The two paths that actually write: the run's own tool and the approved resume. The catalogue
    // entry writes nothing, so it carries no notifier.
    expect(built.filter((tool) => tool.includes("onRevised")).length).toBe(2);
  });

  test("the conversation's runtime is given the registry", () => {
    const index = read("index.ts");
    const mount = callOf(index, "mountCopilotRuntime");
    expect(mount).toBeDefined();
    expect(mount as string).toContain("revised: skillRevisionParts");
  });

  test("the routines' runner is given the same registry", () => {
    const index = read("index.ts");
    expect(index).toMatch(
      /new PostgresAgentRunner\([\s\S]*?revised: skillRevisionParts/,
    );
  });

  test("the journal writes the parts it recorded, and drops them", () => {
    const runner = read("persistence/postgres-runner.ts");
    expect(runner).toContain("withSkillRevisionParts");
    expect(runner).toContain("this.#revised?.of(");
    expect(runner).toContain("this.#revised?.clear(");
  });

  test("the turn the part goes on is the assistant's own", () => {
    const parts = read("plugins/skill-revision-parts.ts");
    expect(parts).toContain('lastIndexOf("assistant")');
    expect(parts).toContain('type === "skill_revised"');
  });
});

describe("the switch is the server's, and both layers read it", () => {
  test("the person's preference reaches the run", () => {
    const index = read("index.ts");
    // Read per run from what this deployment stored, never from anything the model sent.
    expect(index).toContain("skillsReviseRequiresApproval");
    expect(index).toContain("await reviseRequiresApproval(actorId)");
  });

  test("an administrator can force it on for everybody", () => {
    const controls = read("admin/controls.ts");
    expect(controls).toContain("skillsReviseRequireApprovalInSnapshot");
    const index = read("index.ts");
    // The ceiling is checked first, so a person cannot turn it off.
    expect(index).toMatch(
      /if \(skillsReviseRequireApprovalInSnapshot\(\)\) return true/,
    );
  });

  test("the settings surface accepts the preference, and only as a boolean", () => {
    const routes = read("user-preferences-routes.ts");
    expect(routes).toContain(
      "skillsReviseRequiresApproval: z.boolean().optional()",
    );
  });
});
