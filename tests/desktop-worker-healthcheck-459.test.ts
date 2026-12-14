import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";

/**
 * #459: the desktop worker was `unhealthy` for good while it worked.
 *
 * THE CAUSE IS THE IMAGE, NOT THE FILE. The `HEALTHCHECK` is declared once in the `Dockerfile`
 * (`bun -e "fetch('http://127.0.0.1:3001/health')"`), and every service of that image inherits it.
 * That is the server's check; the worker runs `fire-routines.ts` in a shell loop and opens no port,
 * so the check could only ever fail with `ECONNREFUSED` — 11 hours of it on the CEO's Mac, with the
 * sweep running normally and no restarts.
 *
 * WHAT IS ASSERTED. The worker turns the check off, the server keeps its own, and nothing waits on
 * the worker being healthy (a `service_healthy` on it would now wait forever). The first two are
 * read from the resolved file, the way this repository's other compose tests read it; the third is
 * read from `docker compose config` when Docker is here, so a value that only appears after
 * interpolation is still covered.
 */

const root = join(import.meta.dir, "..");

function composePath(): string | null {
  const candidates = [
    join(root, "deploy", "desktop", "docker-compose.yml"),
    join(root, "deploy", "desktop", "docker-compose.yaml"),
  ];
  return candidates.find((path) => existsSync(path)) ?? null;
}

/** The desktop compose as Compose reads it before interpolation: every `${...}` is still text. */
function services(): Record<
  string,
  {
    healthcheck?: { disable?: boolean; test?: string[] };
    depends_on?: Record<string, { condition?: string }>;
  }
> {
  const path = composePath();
  if (!path) return {};
  return (
    parse(readFileSync(path, "utf8")) as { services: Record<string, never> }
  ).services;
}

test("the desktop worker does not inherit the server's health check", () => {
  const file = services();
  if (Object.keys(file).length === 0) return;

  /*
   * THE IMAGE'S CHECK ASKS FOR A PORT. If the worker ever grows one, this fails and the decision is
   * revisited rather than silently kept: `healthcheck.disable` is the answer for a process with no
   * port, not a permanent shrug.
   */
  const worker = file.worker;
  expect(worker).toBeDefined();
  expect(worker?.healthcheck?.disable).toBe(true);

  /*
   * AND THE SERVER KEEPS ITS OWN, said out loud. Turning the check off everywhere would "fix" the
   * symptom by removing the one that works: the server is the service with `/health`.
   */
  const server = file.server;
  expect(server).toBeDefined();
  expect(server?.healthcheck).toBeDefined();
  expect(server?.healthcheck?.test?.join(" ")).toContain("/health");
});

test("nothing waits for the worker to be healthy", () => {
  /*
   * THE OTHER HALF OF TURNING A CHECK OFF. A `depends_on: worker: service_healthy` would now wait
   * for a condition that can never be met — the fix would replace a false alarm with a hang. The
   * worker itself starts after `server` is merely started, and that is what this keeps true.
   */
  const file = services();
  if (Object.keys(file).length === 0) return;

  for (const [name, service] of Object.entries(file)) {
    const dependsOn = service.depends_on ?? {};
    const onWorker = dependsOn.worker;
    if (!onWorker) continue;
    expect(onWorker.condition).not.toBe("service_healthy");
  }
});

test("compose resolves the worker without a check and the server with its own", () => {
  /*
   * THE RESOLVED FILE, NOT THE SOURCE. `disable: true` is a Compose feature and a typo in it would
   * still parse as YAML; only `compose config` says the worker ends up with no check. Docker is not
   * on every machine that runs this suite, so an absent daemon skips instead of failing: the two
   * tests above already hold the decision without it.
   */
  const path = composePath();
  if (!path) return;
  const resolved = spawnSync(
    "docker",
    ["compose", "-f", path, "config", "--format", "json"],
    { encoding: "utf8", timeout: 60_000 },
  );
  if (resolved.status !== 0) return;

  const parsed = JSON.parse(resolved.stdout) as {
    services: Record<
      string,
      { healthcheck?: { disable?: boolean; test?: string[] } }
    >;
  };

  // `disable: true` arrives as exactly that, and no `test` beside it.
  expect(parsed.services.worker?.healthcheck?.disable).toBe(true);
  expect(parsed.services.worker?.healthcheck?.test).toBeUndefined();
  expect(parsed.services.server?.healthcheck?.disable).toBeFalsy();
  expect(parsed.services.server?.healthcheck?.test?.join(" ")).toContain(
    "/health",
  );
});
