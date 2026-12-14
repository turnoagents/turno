import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const dockerfile = readFileSync(join(import.meta.dir, "../Dockerfile"), "utf8");
const compose = readFileSync(
  join(import.meta.dir, "../../docker-compose.yml"),
  "utf8",
);

describe("the computer's process table", () => {
  test("Docker starts a real init as PID 1 in the compose stack", () => {
    const service =
      compose.match(
        /\n {2}agent-computer:\n([\s\S]*?)(?=\n {2}[a-zA-Z0-9_-]+:)/,
      )?.[1] ?? "";
    expect(service).toContain("init: true");
  });

  test("readiness uses curl, not a Bun runtime every couple of seconds", () => {
    const healthcheck = dockerfile.slice(dockerfile.indexOf("HEALTHCHECK"));
    expect(healthcheck).toContain("curl -fsS http://127.0.0.1:4100/health");
    expect(healthcheck).not.toContain("bun -e");
  });
});
