import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/*
 * The guard that `F1c` shipped without (`F1c`, the third acceptance item).
 *
 * The hole was not a wrong line: both doors call `onDelivered`, and both were built without one, so
 * the file was stored and the card never lit up. Reading the two call sites is what catches that,
 * because the failure is an ABSENCE — a unit test of the route or the tool passes either way, and
 * the two integration suites below prove the wiring works today, not that it still will.
 *
 * Plain file reads, so it runs on any runner and cannot fail for want of a database.
 */

const server = join(import.meta.dir, "..", "src");
const read = (path: string) => readFileSync(join(server, path), "utf8");

/** The whole call expression of `name(...)`, balanced, from the first occurrence. */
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

describe("both delivery doors announce their file", () => {
  test("the Hermes route is mounted with onDelivered", () => {
    const app = read("app.ts");
    const mount = callOf(app, "createAgentFileRoutes");
    expect(mount).toBeDefined();
    /*
     * The route's notifier is what puts the part on the turn. `app.ts` wires it from
     * `deliveredParts`, spread in so the argument list stays open to a deployment without one.
     */
    expect(mount as string).toContain("onDelivered");
    expect(mount as string).toContain("deliveredParts");
  });

  test("share_file is built with onDelivered", () => {
    const index = read("index.ts");
    const build = callOf(index, "shareFileTool");
    expect(build).toBeDefined();
    expect(build as string).toContain("onDelivered");
  });

  test("both doors write to the same registry, not to two", () => {
    /*
     * One registry is what keeps a card and its attachment agreeing about which conversation they
     * belong to. Two would drift the first time either is changed.
     */
    const index = read("index.ts");
    const app = read("app.ts");
    expect(index).toContain("new DeliveredParts()");
    // `createApp` receives it from the process that owns the runs.
    expect(index).toMatch(/createApp\([\s\S]*\n\s*deliveredParts,/);
    expect(app).toContain("deliveredParts?: DeliveredParts");
  });

  test("the conversation's own runtime is given the registry", () => {
    /*
     * THE THIRD DOOR, and the one a normal chat goes through. `share_file` records the part and the
     * runtime's journal writes it, so a registry that never reaches `mountCopilotRuntime` records
     * something no run will ever write. This was live in a first draft: every other assertion here
     * passed with the conversation's runner unwired.
     */
    const index = read("index.ts");
    const mount = callOf(index, "mountCopilotRuntime");
    expect(mount).toBeDefined();
    expect(mount as string).toContain("delivered: deliveredParts");
  });

  test("every runner this process builds is given the registry", () => {
    /*
     * Counted rather than named: a runner built without it writes turns whose files are never
     * announced, and there are two (the conversation's and the routines').
     */
    const index = read("index.ts");
    const built = index.match(/new PostgresAgentRunner\(/g) ?? [];
    expect(built.length).toBeGreaterThan(0);
    for (const runner of index.match(
      /new PostgresAgentRunner\([^;]*?\n\s*\)/g,
    ) ?? []) {
      expect(runner).toContain("delivered: deliveredParts");
    }
  });

  test("the journal writes the parts it recorded", () => {
    /*
     * A part recorded and never written is the same dark card with a shorter path: the screen reads
     * the stored thread after a reload, and the runner is the only writer of it.
     */
    const runner = read("persistence/postgres-runner.ts");
    expect(runner).toContain("withDeliveredParts");
    expect(runner).toContain("this.#delivered?.of(");
    // And drops them once written, so the next turn does not inherit the card.
    expect(runner).toContain("this.#delivered?.clear(");
  });

  test("the turn the parts go on is the assistant's own", () => {
    // The contract the screen reads: a `file` part on the assistant message, never on the person's.
    const parts = read("files/parts.ts");
    expect(parts).toContain('lastIndexOf("assistant")');
    expect(parts).toContain('type: "file"');
  });
});
