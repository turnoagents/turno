import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ANTIGRAVITY_LOCK,
  type AntigravityLock,
  antigravityDownloadAllowed,
  installAntigravity,
  sha256File,
  verifyInstalledAntigravity,
} from "../src/agents/antigravity-install";

/**
 * The download is the one place where a third-party binary enters somebody's Mac. These tests pin
 * the two properties the issue asks for: only Google's own host and prefix, and only the exact
 * bytes the lock names — before extraction and again after it.
 */

let base = "";
let archive = "";
let lock: AntigravityLock;

beforeAll(async () => {
  base = mkdtempSync(join(tmpdir(), "openbot-antigravity-install-"));
  const source = join(base, "source");
  Bun.spawnSync(["mkdir", "-p", source]);
  const binary = join(source, "antigravity");
  writeFileSync(binary, "#!/bin/sh\nprintf '1.5.24\\n'\n", { mode: 0o755 });
  chmodSync(binary, 0o755);
  archive = join(base, "cli.tar.gz");
  const tar = Bun.spawnSync([
    "tar",
    "-czf",
    archive,
    "-C",
    source,
    "antigravity",
  ]);
  expect(tar.exitCode).toBe(0);
  lock = {
    ...ANTIGRAVITY_LOCK,
    version: "test-1",
    url: "https://storage.googleapis.com/antigravity-public/antigravity-cli/test/darwin-arm/cli.tar.gz",
    size: statSync(archive).size,
    archiveSha256: await sha256File(archive),
    binarySha256: await sha256File(binary),
  };
});

afterAll(() => rmSync(base, { recursive: true, force: true }));

test("an official archive is verified before and after extraction", async () => {
  const home = join(base, "home-ok");
  const bytes = readFileSync(archive);
  const installed = await installAntigravity({
    home,
    lock,
    fetch: (async () =>
      new Response(bytes, {
        headers: { "content-length": String(bytes.length) },
      })) as unknown as typeof fetch,
  });
  expect(installed.endsWith("/antigravity")).toBeTrue();
  expect(await verifyInstalledAntigravity(installed, lock)).toBeTrue();
  expect(statSync(installed).mode & 0o111).toBeGreaterThan(0);
  expect(statSync(installed).size).toBe(
    statSync(join(base, "source", "antigravity")).size,
  );
});

test("the host and the path prefix are the only ones accepted", () => {
  expect(
    antigravityDownloadAllowed(
      "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.24-1/darwin-arm/cli.tar.gz",
    ),
  ).toBeTrue();
  expect(
    antigravityDownloadAllowed(
      "https://storage.googleapis.com.evil.test/antigravity-public/antigravity-cli/x.tar.gz",
    ),
  ).toBeFalse();
  expect(
    antigravityDownloadAllowed(
      "https://dl.google.com/antigravity-public/antigravity-cli/x.tar.gz",
    ),
  ).toBeFalse();
  expect(
    antigravityDownloadAllowed(
      "https://storage.googleapis.com/other/antigravity-cli/x.tar.gz",
    ),
  ).toBeFalse();
  expect(
    antigravityDownloadAllowed(
      "http://storage.googleapis.com/antigravity-public/antigravity-cli/x.tar.gz",
    ),
  ).toBeFalse();
  expect(
    antigravityDownloadAllowed(
      "https://user:pass@storage.googleapis.com/antigravity-public/antigravity-cli/x.tar.gz",
    ),
  ).toBeFalse();
});

test("a refused host never reaches the network", async () => {
  let fetched = false;
  await expect(
    installAntigravity({
      home: join(base, "home-host"),
      lock: {
        ...lock,
        url: "https://evil.example/antigravity-public/antigravity-cli/x.tar.gz",
      },
      fetch: (async () => {
        fetched = true;
        return new Response("no");
      }) as unknown as typeof fetch,
    }),
  ).rejects.toThrow("antigravity_download_host_refused");
  expect(fetched).toBeFalse();
});

test("a wrong archive hash is refused before extraction", async () => {
  const bytes = readFileSync(archive);
  await expect(
    installAntigravity({
      home: join(base, "home-archive"),
      lock: { ...lock, archiveSha256: "0".repeat(64) },
      fetch: (async () => new Response(bytes)) as unknown as typeof fetch,
    }),
  ).rejects.toThrow("antigravity_archive_hash_mismatch");
});

test("a wrong binary hash is refused after extraction", async () => {
  const bytes = readFileSync(archive);
  await expect(
    installAntigravity({
      home: join(base, "home-binary"),
      lock: { ...lock, binarySha256: "0".repeat(64) },
      fetch: (async () => new Response(bytes)) as unknown as typeof fetch,
    }),
  ).rejects.toThrow("antigravity_binary_hash_mismatch");
});

test("a verified install is reused instead of downloaded again", async () => {
  const home = join(base, "home-reuse");
  const bytes = readFileSync(archive);
  let calls = 0;
  const fetchOnce = (async () => {
    calls += 1;
    return new Response(bytes);
  }) as unknown as typeof fetch;
  await installAntigravity({ home, lock, fetch: fetchOnce });
  await installAntigravity({ home, lock, fetch: fetchOnce });
  expect(calls).toBe(1);
});

describe("one build per machine (CEO, 13/12)", () => {
  test("the Turno machine (Linux) gets the Linux build, the Mac keeps the Mac one", async () => {
    const { antigravityLockFor } = await import(
      "../src/agents/antigravity-install"
    );
    expect(antigravityLockFor("linux", "arm64").platform).toBe("linux-arm64");
    expect(antigravityLockFor("linux", "arm64").url).toContain(
      "/linux-arm/cli_linux_arm64.tar.gz",
    );
    expect(antigravityLockFor("linux", "x64").platform).toBe("linux-x64");
    expect(antigravityLockFor("darwin", "arm64").platform).toBe("darwin-arm64");
    for (const platform of ["linux", "darwin"])
      for (const arch of ["arm64", "x64"])
        expect(
          antigravityLockFor(platform, arch).url.startsWith(
            "https://storage.googleapis.com/antigravity-public/antigravity-cli/",
          ),
        ).toBe(true);
  });
});
