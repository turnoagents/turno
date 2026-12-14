/**
 * The Compose-name smoke test, held to the defect it exists for (#444).
 *
 * The #443 P0 was `compose exec -T hermes` in a release whose Compose file has no `hermes`, and
 * nothing in CI compared the two. A check that only reads one line at a time misses it the moment
 * `rustfmt` breaks the call over several lines, which is exactly how the next one will be written.
 * So the negative here is the defect in that shape, and it must fail.
 *
 * `bun test desktop/scripts/compose-service-names-444.test.ts`
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  declaredServices,
  namesAskedFor,
  problemsIn,
  serviceOf,
} from "./compose-service-names-444";

const root = join(import.meta.dir, "..", "..");
const compose = readFileSync(
  join(root, "deploy", "desktop", "docker-compose.yml"),
  "utf8",
);
const declared = new Set(declaredServices(compose));

/** A Compose call as `rustfmt` writes it when the line is long: one element per line. */
function multiline(elements: string[]): string {
  return [
    "fn run(engine: &Address) {",
    "    compose_command(engine, root, &Secrets::new())",
    "        .args([",
    ...elements.map((element) => `            ${element},`),
    "        ])",
    "        .output();",
    "}",
  ].join("\n");
}

test("the release's Compose file declares the services the app raises", () => {
  expect([...declared].sort()).toEqual([
    "migrate",
    "postgres",
    "server",
    "worker",
  ]);
});

test("the #443 defect in multi-line arguments fails the check", () => {
  const problems = problemsIn(
    multiline(['"exec"', '"-T"', '"hermes"', '"/bin/sh"', '"-s"']),
    declared,
    "stack.rs",
  );
  expect(problems).toHaveLength(1);
  expect(problems[0]).toContain('does compose exec on "hermes"');
  // The call's own line, so the report points at what a person opens.
  expect(problems[0]).toStartWith("stack.rs:3 ");
});

test("the same defect on one line fails too", () => {
  const source = [
    "fn run(engine: &Address) {",
    '    compose_command(engine, root, &Secrets::new()).args(["exec", "-T", "hermes", "/bin/sh"])',
    "}",
  ].join("\n");
  const problems = problemsIn(source, declared, "stack.rs");
  expect(problems).toHaveLength(1);
  expect(problems[0]).toStartWith("stack.rs:2 ");
});

test("a service the file declares passes in any shape", () => {
  for (const name of ["postgres", "server"]) {
    expect(
      problemsIn(
        multiline(['"exec"', '"-T"', `"${name}"`, '"true"']),
        declared,
        "stack.rs",
      ),
    ).toEqual([]);
  }
});

test("a comment naming a service is not a call", () => {
  const source = [
    "fn run(engine: &Address) {",
    '    // .args(["exec", "-T", "hermes"]) was the bug.',
    '    /* .args([\n        "exec", "-T", "hermes"\n    ]) */',
    "    compose_command(engine, root, &Secrets::new())",
    '        .args(["exec", "-T", "server", "true"])',
    "        .output();",
    "}",
  ].join("\n");
  expect(namesAskedFor(source).map((found) => found.name)).toEqual(["server"]);
});

test("the engine's own exec into a node is not a Compose service", () => {
  // `local_images` and `local_update` run `docker exec k3d-…-server-0 kubectl …`: a container in a
  // cluster, not a service of the desktop's Compose file.
  const source = [
    "fn jobs(mut engine: Command, stack: &str) -> Option<String> {",
    "    engine.args([",
    '        "exec",',
    '        &format!("k3d-{stack}-server-0"),',
    '        "kubectl",',
    '        "get",',
    "    ]);",
    "    None",
    "}",
  ].join("\n");
  expect(namesAskedFor(source)).toEqual([]);
});

test("ps names a service only after its flags", () => {
  expect(serviceOf('"ps", "--all", "--quiet", "agent-computer"')).toEqual({
    name: "agent-computer",
    call: "ps",
  });
  // The format string is a flag's value, not a service.
  expect(serviceOf('"ps", "--format", "{{.Service}}"')).toBeNull();
  // `-f` takes a file, and the service is the first operand after `stop`.
  expect(serviceOf('"-f", "docker-compose.yml", "stop", "supervisor"')).toEqual(
    {
      name: "supervisor",
      call: "stop",
    },
  );
});

test("an exempt name is exempt for the call it was decided for, not for every call", () => {
  // `stop supervisor` only happens in multi-Bot deployments, where the service exists.
  expect(
    problemsIn(multiline(['"stop"', '"supervisor"']), declared, "stack.rs"),
  ).toEqual([]);
  // `exec supervisor` was never decided on and must fail.
  expect(
    problemsIn(
      multiline(['"exec"', '"-T"', '"supervisor"', '"true"']),
      declared,
      "stack.rs",
    ),
  ).toHaveLength(1);
});

test("restart is read the way stop is", () => {
  const source = multiline([
    '"--profile"',
    '"openbot"',
    '"restart"',
    '"server"',
  ]);
  expect(namesAskedFor(source).map((found) => found.call)).toEqual(["restart"]);
});

/**
 * The tree itself: everything it asks Compose for is declared, or the only complaint is the #443
 * defect itself.
 *
 * #443 is a separate delivery and lands first; this branch may be read before it is merged, and on
 * that tree the smoke test is SUPPOSED to be red on exactly one name. What must never happen is a
 * second, new name: that is what this holds. On the tree with #443 applied it passes outright.
 */
test("the tree has no undeclared name except the #443 defect until that lands", () => {
  const result = Bun.spawnSync(
    ["bun", join(import.meta.dir, "compose-service-names-444.ts")],
    { stdout: "pipe", stderr: "pipe" },
  );
  const complaints = result.stderr
    .toString()
    .split("\n")
    .filter((line) => line.includes("does compose"));
  if (result.exitCode === 0) {
    expect(complaints).toEqual([]);
    return;
  }
  // Every complaint has to be the #443 one (`exec` on `hermes`), at whichever line it is written.
  expect(complaints.length).toBeGreaterThan(0);
  for (const complaint of complaints)
    expect(complaint).toMatch(/stack\.rs:\d+ does compose exec on "hermes"/);
});

test("CI runs it on every push and pull request", () => {
  const ci = Bun.YAML.parse(
    readFileSync(join(root, ".github/workflows/ci.yml"), "utf8"),
  ) as {
    jobs: Record<string, { steps?: Array<{ name?: string; run?: string }> }>;
  };
  const step = (ci.jobs.static?.steps ?? []).find((candidate) =>
    candidate.run?.includes("compose-service-names-444.ts"),
  );
  // A test file is not enough: the tree has to run the check, or the defect ships again.
  expect(step?.name).toBe("Compose service names");
  expect(step?.run).toContain(
    "bun desktop/scripts/compose-service-names-444.ts",
  );
});
