import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";

/**
 * #467, point 4: the incident was on the Mac, and updating the Mac's app recreates the services.
 *
 * WHAT THE REVIEW ASKED FOR. The VPS path was proven before; the CEO's machine is where it happened.
 * There, `turno-desktop` is a Compose project: an update recreates the containers (`compose up -d`),
 * and the Hermes service comes up over the same `/opt/data` volume, where it adopts the Claude Code
 * credential. The question is whether that recreate can touch the three `.credentials.json`.
 *
 * METADATA ONLY, AS INSTRUCTED. The desktop project lives on this machine, so this reads the compose
 * file and, when the project is running, `docker inspect` and `stat` — never the contents of a
 * credential. It skips instead of failing when the project is not installed: a test may not depend on
 * the CEO's setup to say something true.
 */

const root = join(import.meta.dir, "..");

function composeFile(): string | null {
  const candidates = [
    join(root, "deploy", "desktop", "docker-compose.yml"),
    join(root, "deploy", "desktop", "docker-compose.yaml"),
  ];
  return candidates.find((path) => existsSync(path)) ?? null;
}

function compose(): {
  services: Record<string, { volumes?: string[]; image?: string }>;
  volumes?: Record<string, unknown>;
} | null {
  const path = composeFile();
  if (!path) return null;
  return parse(readFileSync(path, "utf8")) as ReturnType<typeof compose>;
}

test("the Mac's compose recreates the services over a data volume, never a bind to a home", () => {
  const file = compose();
  if (!file) return;
  /*
   * `/opt/data` is where the Claude Plan accounts live, so it must be a NAMED VOLUME: a recreate
   * mounts the same one. A bind mount to a home would make the answer "it depends on the host", and
   * an anonymous volume would be silently replaced on `up -d`.
   */
  const server = file.services.server;
  expect(server).toBeDefined();
  const mounts = server?.volumes ?? [];
  const data = mounts.find((mount) => mount.endsWith(":/opt/data"));
  expect(data).toBeDefined();
  const source = data?.split(":")[0] ?? "";
  // A named volume (no leading slash); a bind is a path and would be host-owned.
  expect(source.startsWith("/")).toBe(false);
  expect(file.volumes?.[source]).toBeDefined();
});

test("an update recreates the container and leaves the account folders' metadata alone", () => {
  /*
   * THE REAL MACHINE, METADATA ONLY. When the desktop project is running, this reads the start time
   * of the server and worker containers and the mtime of each credential — `stat`, never a read of
   * the file. The assertion is the one the review asked for: a container that started AFTER the
   * files were last written did not rewrite them, which is what "the update does not disconnect the
   * accounts" means at this level.
   *
   * SKIPS (does not fail) when the project is absent or stopped: no CI machine has the CEO's install,
   * and a test that demands it would be red for everybody else.
   */
  const inspect = (args: string[]) =>
    spawnSync("docker", args, { encoding: "utf8" });
  const server = inspect([
    "inspect",
    "turno-desktop-server-1",
    "--format",
    "{{.State.StartedAt}}",
  ]);
  if (server.status !== 0) return;
  const startedAt = Date.parse(server.stdout.trim());
  expect(Number.isNaN(startedAt)).toBe(false);

  /*
   * The credentials, by metadata: `find` inside the container with `-printf` for name, size and
   * mtime. Nothing reads a byte of them; the command cannot print their contents.
   */
  const listed = inspect([
    "exec",
    "turno-desktop-server-1",
    "sh",
    "-c",
    "find /opt/data/claude-code -name .credentials.json -printf '%T@ %s\\n' 2>/dev/null",
  ]);
  if (listed.status !== 0) return;
  const rows = listed.stdout
    .trim()
    .split("\n")
    .filter((line) => line.trim().length > 0);
  if (rows.length === 0) return;

  for (const row of rows) {
    const [seconds, size] = row.trim().split(/\s+/);
    const writtenAt = Number(seconds) * 1000;
    expect(Number.isFinite(writtenAt)).toBe(true);
    expect(Number(size)).toBeGreaterThan(0);
    /*
     * A FILE WRITTEN BEFORE THE CONTAINER STARTED WAS NOT WRITTEN BY THIS UPDATE. The field case is
     * the mirror image and is stated as the fact it is: the three files were written at 14:21:35,
     * and this server started at 14:22:34 — so the writer ran in the server that was UP, not in the
     * update that came after it.
     */
    expect(writtenAt).toBeLessThan(startedAt);
  }
}, 120_000);
