/**
 * The VPS housekeeping of #385: the backup retention and the stable base the fast deploy starts from.
 *
 * WHY A TEST AT ALL. Both are shell scripts that only ever run on the one server, as root, during a
 * deploy — the place where a mistake costs the backups or the rollback. The retention is tested with
 * real files in a temporary directory; the two invariants of the fast lane are checked on the source,
 * because the alternative is running a container build inside a unit test.
 */
import { afterEach, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const retention = join(root, "scripts/vps-backup-retention.sh");
const backup = join(root, "scripts/vps-backup.sh");
const fastDeploy = join(root, "deploy/vps/vps-fast-deploy.sh");
const update = join(root, "scripts/vps-update.sh");
const baseImage = join(root, "scripts/vps-base-image.sh");

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), "turno-retention-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** One backup set, named the way vps-backup.sh names it. */
function writeSet(dir: string, stamp: string): void {
  for (const name of [
    `postgres-${stamp}.dump`,
    `turno-workspace-${stamp}.tar.gz`,
    `turno-profiles-${stamp}.tar.gz`,
    `caddy-data-${stamp}.tar.gz`,
    `SHA256SUMS-${stamp}`,
  ])
    writeFileSync(join(dir, name), "x");
}

function run(dir: string, args: string[], env: Record<string, string> = {}) {
  const result = Bun.spawnSync(["bash", retention, ...args], {
    env: { ...process.env, TURNO_BACKUP_DIR: dir, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    code: result.exitCode,
    out: result.stdout.toString() + result.stderr.toString(),
  };
}

/** A day, `offset` days before the run, as the stamp vps-backup.sh writes (UTC). */
function stampDaysAgo(offset: number): string {
  const day = new Date(Date.now() - offset * 24 * 60 * 60 * 1000);
  return `${day.toISOString().slice(0, 10).replaceAll("-", "")}T030000Z`;
}

test("a dry run removes nothing and names what it would", () => {
  const dir = temp();
  for (let offset = 0; offset < 40; offset += 1)
    writeSet(dir, stampDaysAgo(offset));

  const result = run(dir, ["--dry-run"]);
  expect(result.code).toBe(0);
  expect(result.out).toContain("removeria");
  // Every set is still there.
  expect(
    readdirSync(dir).filter((name) => name.startsWith("postgres-")).length,
  ).toBe(40);
});

test("the newest sets, today's and the first of each day survive; the rest go", () => {
  const dir = temp();
  const stamps = Array.from({ length: 40 }, (_, offset) =>
    stampDaysAgo(offset),
  );
  for (const stamp of stamps) writeSet(dir, stamp);

  const result = run(dir, ["--apply"]);
  expect(result.code).toBe(0);

  const kept = new Set(
    readdirSync(dir)
      .filter((name) => name.startsWith("postgres-"))
      .map((name) => name.slice("postgres-".length, -".dump".length)),
  );
  // The newest 14 are always kept, so nothing from the last two weeks left.
  for (const stamp of stamps.slice(0, 14)) expect(kept.has(stamp)).toBe(true);
  // Today survives even if the clock put it outside the newest 14.
  expect(kept.has(stamps[0] ?? "")).toBe(true);
  // And the rule removed something, or it is not a retention.
  expect(kept.size).toBeLessThan(stamps.length);
  expect(kept.size).toBeGreaterThanOrEqual(14);
});

/** A set at a chosen hour, `offset` days ago, as vps-backup.sh writes it (UTC). */
function stampAt(offset: number, hour: number): string {
  const day = new Date(Date.now() - offset * 24 * 60 * 60 * 1000);
  return `${day.toISOString().slice(0, 10).replaceAll("-", "")}T${String(hour).padStart(2, "0")}0000Z`;
}

test("the daily window counts distinct days, not sets", () => {
  const dir = temp();
  // Three sets today, two two days ago, two five days ago, one nine days ago. A day with no
  // backup is still a day: the window advances on the calendar, not on the file count.
  const stamps = [
    stampAt(0, 10),
    stampAt(0, 9),
    stampAt(0, 8),
    stampAt(2, 10),
    stampAt(2, 9),
    stampAt(5, 10),
    stampAt(5, 9),
    stampAt(9, 10),
  ];
  for (const stamp of stamps) writeSet(dir, stamp);

  const args = ["--dry-run"];
  const dry = run(dir, args, {
    TURNO_BACKUP_KEEP: "1",
    TURNO_BACKUP_KEEP_DAILY: "2",
  });
  expect(dry.code).toBe(0);
  expect(
    readdirSync(dir).filter((name) => name.startsWith("postgres-")).length,
  ).toBe(stamps.length);

  const result = run(dir, ["--apply"], {
    TURNO_BACKUP_KEEP: "1",
    TURNO_BACKUP_KEEP_DAILY: "2",
  });
  expect(result.code).toBe(0);

  const kept = new Set(
    readdirSync(dir)
      .filter((name) => name.startsWith("postgres-"))
      .map((name) => name.slice("postgres-".length, -".dump".length)),
  );
  // Today keeps all three sets.
  for (const stamp of stamps.slice(0, 3)) expect(kept.has(stamp)).toBe(true);
  // The second distinct day keeps its first set even though today had three sets.
  expect(kept.has(stamps[3] ?? "")).toBe(true);
  // Its second set is outside the two-day window.
  expect(kept.has(stamps[4] ?? "")).toBe(false);
  // Five days ago is outside the window and not the oldest.
  expect(kept.has(stamps[5] ?? "")).toBe(false);
  expect(kept.has(stamps[6] ?? "")).toBe(false);
  // The oldest set is the floor a restore can reach.
  expect(kept.has(stamps[7] ?? "")).toBe(true);
});

/**
 * A `date` that answers the two calls the retention makes, so the week rule has a subject on
 * macOS too: GNU `date -d` does not exist there and the script treats the week as unknown. Every
 * other call goes to the real `date`.
 */
function fakeDate(dir: string, today: string): string {
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  const real = Bun.which("date") ?? "/bin/date";
  writeFileSync(
    join(bin, "date"),
    `#!/bin/sh
if [ "$1" = "-u" ] && [ "$2" = "+%Y%m%d" ]; then printf '%s\\n' '${today}'; exit 0; fi
if [ "$1" = "-u" ] && [ "$2" = "-d" ]; then
  python3 -c 'import datetime,sys; print(datetime.date.fromisoformat(sys.argv[1]).strftime("%G-%V"))' "$3"
  exit 0
fi
exec '${real}' "$@"
`,
    { mode: 0o755 },
  );
  return bin;
}

test("the first set of each week survives the daily window", () => {
  const dir = temp();
  // Four Saturdays, one per ISO week: 2026-08-15, 08-08, 08-01, 07-25.
  const bin = fakeDate(dir, "20260815");
  const stamps = [
    "20260815T030000Z",
    "20260808T030000Z",
    "20260801T030000Z",
    "20260725T030000Z",
  ];
  for (const stamp of stamps) writeSet(dir, stamp);
  const result = run(dir, ["--apply"], {
    TURNO_BACKUP_KEEP: "1",
    TURNO_BACKUP_KEEP_DAILY: "4",
    PATH: `${bin}:${process.env.PATH ?? ""}`,
  });
  expect(result.code).toBe(0);
  const kept = new Set(
    readdirSync(dir)
      .filter((name) => name.startsWith("postgres-"))
      .map((name) => name.slice("postgres-".length, -".dump".length)),
  );
  for (const stamp of stamps) expect(kept.has(stamp)).toBe(true);
});

test("a set is removed whole: no dump survives without its checksum", () => {
  const dir = temp();
  for (let offset = 0; offset < 40; offset += 1)
    writeSet(dir, stampDaysAgo(offset));
  run(dir, ["--apply"]);

  const files = readdirSync(dir);
  for (const name of files) {
    if (!name.startsWith("postgres-")) continue;
    const stamp = name.slice("postgres-".length, -".dump".length);
    for (const sibling of ["SHA256SUMS", "turno-workspace"])
      expect(files, `${name} deixou ${sibling} sem par`).toContain(
        `${sibling}-${stamp}${sibling === "SHA256SUMS" ? "" : ".tar.gz"}`,
      );
  }
});

test("an empty directory is a pass, not an error", () => {
  const dir = temp();
  const result = run(dir, ["--apply"]);
  expect(result.code).toBe(0);
  expect(result.out).toContain("nenhum conjunto");
});

test("the caddy backup leaves the beta installers out", () => {
  const source = readFileSync(backup, "utf8");
  // The installers and the update manifest were 99% of caddy-data; they are not a backup.
  expect(source).toContain(
    "backup_volume turno_caddy-data caddy-data --exclude=./turno-beta",
  );
});

test("the backup runs the retention after the age rule, and never without it", () => {
  const source = readFileSync(backup, "utf8");
  expect(source).toContain("vps-backup-retention.sh");
  expect(source).toContain("--apply");
  // The age rule stays: a stray file from a failed backup is still cleaned by it.
  expect(source).toContain('-mtime +"$DAYS"');
});

test("the fast deploy starts from the stable base and refuses an image past 120 layers", () => {
  const source = readFileSync(fastDeploy, "utf8");
  expect(source).toContain(["BASE=$", "{BASE_IMAGE:-turno:base}"].join(""));
  expect(source).toContain("TURNO_MAX_LAYERS:-120");
  expect(source).toContain("vps-base-image.sh");
  // The check happens before `--publish` reaches vps-update.sh, so a too-large image never ships.
  expect(source.indexOf("acima do limite")).toBeLessThan(
    source.indexOf('"$DIR/vps-update.sh" --local'),
  );
});

test("the cleanup keeps the base, the running image and the rollback", () => {
  const source = readFileSync(update, "utf8");
  expect(source).toContain("turno:base");
  expect(source).toContain("turno:local | turno:previous | turno:base");
});

test("flattening copies the configuration instead of trusting a scratch image", () => {
  const source = readFileSync(baseImage, "utf8");
  for (const field of ["ENV", "ENTRYPOINT", "CMD", "WORKDIR", "USER", "EXPOSE"])
    expect(source).toContain(field);
  // The comparison that makes it safe: the source and the flattened image must fingerprint equal.
  expect(source).toContain("fingerprint");
  expect(source).toContain("a configuração não sobreviveu ao achatamento");
});

/*
 * #417 — the notices and the test suite, in both lanes.
 *
 * A licence file that only the slow lane copies is one fast deploy away from being gone, and a
 * `COPY server server` that comes back is how 884 test files entered a public image. Both are
 * invariants of the artefact, so they are read from the source here and enforced in the build there.
 */
test("both build lanes carry the licence notices", () => {
  const dockerfile = readFileSync(join(root, "Dockerfile"), "utf8");
  const fast = readFileSync(fastDeploy, "utf8");
  for (const notice of [
    "LICENSE",
    "NOTICE",
    "LICENSE-MIT-COPILOTKIT",
    "THIRD_PARTY_NOTICES.md",
  ]) {
    // The final stage's COPY, to /app, where a person who pulls the image looks.
    expect(dockerfile).toContain(
      `COPY LICENSE NOTICE LICENSE-MIT-COPILOTKIT THIRD_PARTY_NOTICES.md`,
    );
    expect(fast).toContain(
      `COPY LICENSE NOTICE LICENSE-MIT-COPILOTKIT THIRD_PARTY_NOTICES.md`,
    );
    expect(dockerfile).toContain(notice);
  }
  // The fast lane checks the bundle before building, so an old bundle fails with a sentence.
  expect(fast).toContain("o bundle não tem $notice");
  // And its smoke proves the files landed in the image.
  expect(fast).toContain("test -f /app/THIRD_PARTY_NOTICES.md");
});

test("the image leaves the server's test suite behind", () => {
  const dockerfile = readFileSync(join(root, "Dockerfile"), "utf8");
  // The removal and the check are both in the final stage; one without the other is a comment.
  expect(dockerfile).toContain("rm -rf server/tests");
  expect(dockerfile).toContain("test ! -e /app/server/tests");
  // The build itself refuses a test file anywhere in the server, by kind.
  expect(dockerfile).toContain("-name '*.test.ts'");
  expect(dockerfile).toContain("test files in the image (#417)");
  // And the notices the audit asked for are in the third-party file, with their licences.
  const notices = readFileSync(join(root, "THIRD_PARTY_NOTICES.md"), "utf8");
  expect(notices).toContain("libsignal");
  expect(notices).toContain("GPL-3.0");
  expect(notices).toContain("sharp-libvips");
  expect(notices).toContain("LGPL-3.0");
});

test("the backup leaves the beta installers out of Caddy's volume and out of no other one", () => {
  const source = readFileSync(backup, "utf8");
  expect(source).toContain(
    "backup_volume turno_caddy-data caddy-data --exclude=./turno-beta\n",
  );
  expect(source).toContain(
    "backup_volume turno_turno-workspace turno-workspace\n",
  );
  expect(source).toContain(
    "backup_volume turno_turno-profiles turno-profiles\n",
  );

  // The archive command itself, run on a real tree: the installers go and the
  // certificates stay.
  const command = /-c '(file=\$1; shift; exec tar [^']+)'/.exec(source)?.[1];
  expect(command).toBeString();
  const data = temp();
  for (const file of ["turno-beta/Turno.dmg", "caddy/certificates/a.crt"]) {
    mkdirSync(join(data, file, ".."), { recursive: true });
    writeFileSync(join(data, file), "x");
  }
  const list = (args: string[]) => {
    const archive = join(temp(), "out.tar.gz");
    const made = Bun.spawnSync([
      "sh",
      "-c",
      (command as string).replace("/data", data),
      "sh",
      archive,
      ...args,
    ]);
    expect(made.exitCode).toBe(0);
    return Bun.spawnSync(["tar", "tzf", archive]).stdout.toString();
  };
  const kept = list(["--exclude=./turno-beta"]);
  expect(kept).toContain("./caddy/certificates/a.crt");
  expect(kept).not.toContain("Turno.dmg");
  expect(list([])).toContain("./turno-beta/Turno.dmg");
});
