/**
 * The one-line installer, against a fake release served from this machine.
 *
 * The script reads a `latest.json`, downloads the file it names, checks the SHA-256 in that file, and
 * only then touches the machine. These tests prove the four things reading the script cannot:
 *
 *   1. the right hash installs what the feed names;
 *   2. the wrong hash stops with nothing written;
 *   3. a feed with no hash at all is refused instead of trusted;
 *   4. a machine with no build in the feed is told so.
 *
 * The Mac script runs for real (`sh`), against a real HTTP server and a temporary "Applications"
 * folder, so the code under test is the code the person runs. The PowerShell script cannot run on
 * macOS; it is proven on the Windows VM, with the same feed and the same check.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = join(import.meta.dir, "install.sh");

type Ready = { url: string; requests: string[]; stop: () => void };

/**
 * A server whose feed is written after its port is known.
 *
 * `files` is a function of the server's own URL, so a feed can name the very address it is served
 * from — which is what the script downloads from.
 */
function serve(
  build: (base: string) => Record<string, Uint8Array | string>,
): Ready {
  // A plain Node HTTP server, not `Bun.serve`: a server started from inside a bun test keeps the
  // test runner's event loop busy and the run is killed with "dangling process".
  const requests: string[] = [];
  let files: Record<string, Uint8Array | string> = {};
  const server = createServer((request, response) => {
    const path = new URL(
      request.url ?? "/",
      "http://127.0.0.1",
    ).pathname.replace(/^\//, "");
    requests.push(path);
    const body = files[path];
    if (!body) {
      response.writeHead(404);
      response.end("não encontrado");
      return;
    }
    response.writeHead(200, { "content-type": "application/octet-stream" });
    response.end(body);
  });
  server.listen(0, "127.0.0.1");
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  const base = `http://127.0.0.1:${port}`;
  files = build(base);
  return { url: base, requests, stop: () => server.close() };
}

/** A real .tar.gz holding one directory ending in .app. */
function archiveOf(name: string, contents: string): Uint8Array {
  const root = mkdtempSync(join(tmpdir(), "turno-fixture-"));
  try {
    mkdirSync(join(root, name, "Contents"), { recursive: true });
    writeFileSync(join(root, name, "Contents", "Info.plist"), contents);
    const tar = Bun.spawnSync([
      "tar",
      "-czf",
      join(root, "out.tar.gz"),
      "-C",
      root,
      name,
    ]);
    if (tar.exitCode !== 0) throw new Error(tar.stderr.toString());
    return new Uint8Array(readFileSync(join(root, "out.tar.gz")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const sha256 = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

function feedFor(platform: string, url: string, hash: string | null): string {
  const entry: Record<string, string> = { signature: "assinatura-falsa", url };
  if (hash) entry.sha256 = hash;
  return `${JSON.stringify({
    version: "1.0.1-beta.1",
    notes: "teste",
    pub_date: "2026-11-15T00:00:00Z",
    platforms: { [platform]: entry },
  })}\n`;
}

let running: Ready | null = null;
afterEach(() => {
  running?.stop();
  running = null;
});

/**
 * Runs the installer with HOME and TMPDIR inside a throwaway folder.
 *
 * ASYNC, NOT spawnSync: the feed is served from this same process, and spawnSync blocks its event
 * loop until the child exits, so the installer's curl waited on a server that could not answer and
 * bun test hung until it killed the "dangling process" (Atlas review, #96).
 */
async function install(
  served: Ready,
  home: string,
  extra: Record<string, string> = {},
) {
  const child = Bun.spawn(["sh", SCRIPT], {
    env: {
      ...process.env,
      HOME: home,
      TMPDIR: join(home, "tmp"),
      TURNO_LATEST_URL: `${served.url}/latest.json`,
      // Never the real /Applications: this is what keeps a rehearsal out of the person's Mac.
      TURNO_TEST_APPLICATIONS_DIR: join(home, "Applications"),
      ...extra,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return {
    exitCode,
    success: exitCode === 0,
    stdout: Buffer.from(stdout),
    stderr: Buffer.from(stderr),
  };
}

function homeWithApplications(): string {
  const home = mkdtempSync(join(tmpdir(), "turno-home-"));
  mkdirSync(join(home, "Applications"), { recursive: true });
  mkdirSync(join(home, "tmp"), { recursive: true });
  return home;
}

/** Every path under a folder, so "nothing was written" can be asserted exactly. */
function tree(dir: string): string[] {
  const out: string[] = [];
  const walk = (at: string, prefix: string) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      out.push(rel);
      if (entry.isDirectory()) walk(join(at, entry.name), rel);
    }
  };
  walk(dir, "");
  return out.sort();
}

describe("install.sh", () => {
  test("with the right hash it installs the app the feed names", async () => {
    const archive = archiveOf("Turno.app", "installed-by-the-right-hash");
    running = serve((base) => ({
      "latest.json": feedFor(
        "darwin-aarch64",
        `${base}/Turno.app.tar.gz`,
        sha256(archive),
      ),
      "Turno.app.tar.gz": archive,
    }));

    const home = homeWithApplications();
    try {
      const result = await install(running, home);
      expect(result.exitCode, result.stderr.toString()).toBe(0);
      const installed = join(
        home,
        "Applications",
        "Turno.app",
        "Contents",
        "Info.plist",
      );
      expect(existsSync(installed)).toBe(true);
      expect(readFileSync(installed, "utf8")).toContain(
        "installed-by-the-right-hash",
      );
      expect(running.requests).toContain("latest.json");
      expect(running.requests).toContain("Turno.app.tar.gz");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("with the wrong hash it stops before writing anything", async () => {
    const archive = archiveOf("Turno.app", "installed-by-the-wrong-hash");
    running = serve((base) => ({
      "latest.json": feedFor(
        "darwin-aarch64",
        `${base}/Turno.app.tar.gz`,
        "0".repeat(64),
      ),
      "Turno.app.tar.gz": archive,
    }));

    const home = homeWithApplications();
    try {
      const before = tree(join(home, "Applications"));
      const result = await install(running, home);
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr.toString()).toContain("SHA-256 diferente");
      expect(result.stderr.toString()).toContain("Nada foi instalado");
      expect(tree(join(home, "Applications"))).toEqual(before);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("a feed without sha256 is refused instead of trusted", async () => {
    const archive = archiveOf("Turno.app", "installed-without-a-hash");
    running = serve((base) => ({
      "latest.json": feedFor(
        "darwin-aarch64",
        `${base}/Turno.app.tar.gz`,
        null,
      ),
      "Turno.app.tar.gz": archive,
    }));

    const home = homeWithApplications();
    try {
      const result = await install(running, home);
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr.toString()).toContain("não traz o SHA-256");
      expect(existsSync(join(home, "Applications", "Turno.app"))).toBe(false);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("a machine with no build in the feed is told, not given a wrong one", async () => {
    running = serve((base) => ({
      "latest.json": feedFor("darwin-aarch64", `${base}/x`, "0".repeat(64)),
    }));
    const home = homeWithApplications();
    try {
      const result = await install(running, home, {
        TURNO_TEST_ARCH: "x86_64",
      });
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr.toString()).toMatch(/não tem build para/);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  /*
   * THE THREE CASES OF THE INSTALL BLOCK, each one a way the old script lost somebody's app.
   */

  test("a bundle that is not Turno.app is refused before anything is written", async () => {
    const archive = archiveOf("OutraCoisa.app", "not-the-product");
    running = serve((base) => ({
      "latest.json": feedFor(
        "darwin-aarch64",
        `${base}/OutraCoisa.app.tar.gz`,
        sha256(archive),
      ),
      "OutraCoisa.app.tar.gz": archive,
    }));

    const home = homeWithApplications();
    try {
      const before = tree(join(home, "Applications"));
      const result = await install(running, home);
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr.toString()).toContain("não é o Turno");
      expect(result.stderr.toString()).toContain("Nada foi instalado");
      // Nothing in the folder changed: not the bundle, and no staged copy left behind either.
      expect(tree(join(home, "Applications"))).toEqual(before);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("when the copy fails the app that was already installed stays whole", async () => {
    const archive = archiveOf("Turno.app", "the-new-version");
    running = serve((base) => ({
      "latest.json": feedFor(
        "darwin-aarch64",
        `${base}/Turno.app.tar.gz`,
        sha256(archive),
      ),
      "Turno.app.tar.gz": archive,
    }));

    const home = homeWithApplications();
    try {
      // The version the person already has, with a file of its own to prove it survived.
      const old = join(home, "Applications", "Turno.app", "Contents");
      mkdirSync(old, { recursive: true });
      writeFileSync(
        join(old, "Info.plist"),
        "the-version-that-was-already-there",
      );
      writeFileSync(join(old, "only-in-the-old-version"), "keep me");
      const before = tree(join(home, "Applications"));

      // A `ditto` that always fails, the way a full disk or a permission problem would.
      const result = await install(running, home, {
        TURNO_TEST_DITTO: "/usr/bin/false",
      });

      expect(result.exitCode).not.toBe(0);
      expect(result.stderr.toString()).toContain("Nada foi alterado");
      // The app is exactly as it was, contents and all, and no `.novo-` copy is lying around.
      expect(tree(join(home, "Applications"))).toEqual(before);
      expect(readFileSync(join(old, "Info.plist"), "utf8")).toBe(
        "the-version-that-was-already-there",
      );
      expect(readFileSync(join(old, "only-in-the-old-version"), "utf8")).toBe(
        "keep me",
      );
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("installing over an older version replaces it instead of mixing the two", async () => {
    const archive = archiveOf("Turno.app", "the-new-version");
    running = serve((base) => ({
      "latest.json": feedFor(
        "darwin-aarch64",
        `${base}/Turno.app.tar.gz`,
        sha256(archive),
      ),
      "Turno.app.tar.gz": archive,
    }));

    const home = homeWithApplications();
    try {
      // An older bundle with a file the new one does not have: `ditto` into the existing folder would
      // leave this file beside the new build, which is the mixed bundle the script must not produce.
      const old = join(home, "Applications", "Turno.app", "Contents");
      mkdirSync(old, { recursive: true });
      writeFileSync(join(old, "Info.plist"), "the-old-version");
      writeFileSync(join(old, "only-in-the-old-version"), "must not survive");

      const result = await install(running, home);
      expect(result.exitCode, result.stderr.toString()).toBe(0);

      const contents = join(home, "Applications", "Turno.app", "Contents");
      expect(readFileSync(join(contents, "Info.plist"), "utf8")).toContain(
        "the-new-version",
      );
      expect(existsSync(join(contents, "only-in-the-old-version"))).toBe(false);
      // Exactly one Turno.app, and nothing staged left behind.
      const root = readdirSync(join(home, "Applications"));
      expect(root.filter((entry) => entry === "Turno.app")).toHaveLength(1);
      expect(
        root.filter((entry) => entry.startsWith(".Turno.app.novo-")),
      ).toHaveLength(0);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
