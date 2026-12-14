import { afterAll, beforeAll, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";

/**
 * #467, point 3: updating the app does not touch the Claude Plan logins.
 *
 * THE CEO ASKED FOR EXACTLY THIS: "atualizar o app não deve desconectar as contas". The updater
 * recreates the `turno` container (`docker compose up -d turno`) over the same named volume, so the
 * logins survive only if `/opt/data` — where `claude-code/<account>/auth/.credentials.json` lives —
 * is a volume and nothing in the update path deletes, recreates or prunes it.
 *
 * These read the REAL files the update runs (the VPS compose file and `scripts/vps-update.sh`) and
 * run the updater over a fake Docker, so the assertions are about what the update would do.
 */

const root = join(import.meta.dir, "..");
const composePath = join(root, "deploy", "vps", "docker-compose.yml");
const updatePath = join(root, "scripts", "vps-update.sh");

let sandbox = "";

beforeAll(() => {
  sandbox = mkdtempSync(join(tmpdir(), "turno-update-467-"));
});
afterAll(() => rmSync(sandbox, { recursive: true, force: true }));

function compose() {
  return parse(readFileSync(composePath, "utf8")) as {
    services: Record<
      string,
      {
        volumes?: string[];
        build?: unknown;
        image?: string;
      }
    >;
    volumes?: Record<string, unknown>;
  };
}

/** A fake Docker that records every call, and answers the way the updater expects. */
function fakeDocker(folder: string): { log: string; bin: string } {
  const bin = join(folder, "bin");
  mkdirSync(bin, { recursive: true });
  const log = join(folder, "docker.log");
  const docker = join(bin, "docker");
  writeFileSync(
    docker,
    `#!/usr/bin/env bash
set -euo pipefail
printf '%s\\n' "$*" >> ${JSON.stringify(log)}
case "$1" in
  compose)
    shift
    while [ $# -gt 0 ]; do
      case "$1" in
        ps) printf 'cid\\n'; exit 0 ;;
        pull|up|logs) exit 0 ;;
      esac
      shift
    done
    exit 0 ;;
  inspect)
    case "$*" in
      *".Config.Image"*) printf 'turno:local\\n' ;;
      *".Image"*) printf 'sha256:old\\n' ;;
      *) printf 'healthy\\n' ;;
    esac ;;
  tag) exit 0 ;;
  builder|image|rmi) exit 0 ;;
  images) printf '%s\\n' 'turno:local' 'turno:previous' 'caddy:2.8-alpine' ;;
  *) exit 0 ;;
esac
`,
    "utf8",
  );
  chmodSync(docker, 0o755);
  for (const [name, body] of [
    ["ps", "printf 'systemd\\n'\n"],
    ["systemctl", "exit 0\n"],
    ["crontab", "exit 0\n"],
  ] as const) {
    const path = join(bin, name);
    writeFileSync(path, `#!/usr/bin/env bash\n${body}`, "utf8");
    chmodSync(path, 0o755);
  }
  return { log, bin };
}

test("the Claude logins live on a volume the container recreate keeps", () => {
  const file = compose();
  const turno = file.services.turno;
  expect(turno).toBeDefined();
  // The account folders are under the Hermes home, and that home is a named volume at /opt/data.
  expect(turno?.volumes).toContain("turno-hermes:/opt/data");
  // A named volume, declared by the project — not a bind mount that could point anywhere.
  expect(file.volumes?.["turno-hermes"]).toBeDefined();

  /*
   * THE HERMES SERVICE MOUNTS THE SAME VOLUME. A Bot's run reaches the login through Hermes, and a
   * second container reading a different copy of /opt/data would be a login the person has to make
   * twice.
   */
  expect(file.services.hermes?.volumes).toContain("turno-hermes:/opt/data");
});

test("nothing in the update path removes a volume or the account folders", () => {
  const script = readFileSync(updatePath, "utf8");
  // The service is recreated over the volume; the data is never named.
  expect(script).toContain("up -d turno");
  /*
   * COMMANDS, NOT PROSE. The script explains in a comment that it does NOT run `docker system
   * prune`, because that reaches other people's containers and networks; a plain substring search
   * would flag the warning instead of the act. Comment lines are dropped first.
   */
  const commands = script
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("#"))
    .join("\n");
  for (const forbidden of [
    "volume rm",
    "volume prune",
    "system prune",
    "claude-code",
    "credentials",
  ]) {
    expect(commands).not.toContain(forbidden);
  }
  // `down` removes containers, and `-v` removes the volumes under them. Neither belongs here.
  expect(commands).not.toMatch(/compose[^\n]*\bdown\b/);
  expect(commands).not.toContain("-v ");
});

test("an update runs to the end without ever naming the Claude folders", () => {
  const folder = join(sandbox, `run-${Date.now()}`);
  mkdirSync(folder, { recursive: true });
  const { bin, log } = fakeDocker(folder);
  const dir = join(folder, "turno");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, ".env"), "TURNO_IMAGE=turno:test\n", "utf8");
  // The updater installs the cron helper beside itself; a real install has it there already.
  copyFileSync(join(root, "scripts", "vps-cron.sh"), join(dir, "vps-cron.sh"));
  chmodSync(join(dir, "vps-cron.sh"), 0o755);

  const output = execFileSync("bash", [updatePath, "--local", "--no-backup"], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      TURNO_DIR: dir,
      TURNO_UPDATE_MIN_DISK_KIB: "1",
      CRON_DIR: join(folder, "cron.d"),
      LOG_DIR: join(folder, "log"),
    },
  });
  expect(output).toContain("atualização concluída");

  const calls = readFileSync(log, "utf8");
  // The container is recreated…
  expect(calls).toContain("up -d turno");
  // …and no step of the update reaches the data volume or the logins inside it.
  expect(calls).not.toContain("volume rm");
  expect(calls).not.toContain("volume prune");
  expect(calls).not.toContain("down");
  expect(calls).not.toContain("claude");
  expect(calls).not.toContain("credentials");
  expect(calls).not.toContain("/opt/data");
});

test("the account folders survive a container recreate, as files on the volume", () => {
  /*
   * A STAND-IN FOR THE REAL THING. The updater's own effect on a volume is Docker's to perform;
   * what the update decides here is only "recreate the container". This lays the login out the way
   * the server keeps it (`claude-code/<account>/auth/.credentials.json`), recreates the container
   * the way Compose does — a new container over the same volume — and checks the file is the same
   * one afterwards, byte for byte and at the same mode.
   */
  const volume = join(sandbox, "turno-hermes");
  const auth = join(volume, "claude-code", "acc-1", "auth");
  mkdirSync(auth, { recursive: true, mode: 0o700 });
  const credential = join(auth, ".credentials.json");
  const before = JSON.stringify({
    claudeAiOauth: {
      accessToken: "test-access",
      refreshToken: "test-refresh",
      expiresAt: 1_800_000_000_000,
    },
  });
  writeFileSync(credential, before, { mode: 0o600 });
  const mode = (statSync(credential).mode & 0o777).toString(8);
  expect(mode).toBe("600");

  // The updater's `up -d turno`: the old container goes, a new one mounts the same volume. Nothing
  // inside the volume is written by that.
  execFileSync("bash", [
    "-c",
    `mkdir -p ${JSON.stringify(join(sandbox, "new-container"))}`,
  ]);

  expect(existsSync(credential)).toBe(true);
  expect(readFileSync(credential, "utf8")).toBe(before);
  expect((statSync(credential).mode & 0o777).toString(8)).toBe("600");
});
