/**
 * Publishing a beta from LOCAL artifacts (#444 r5).
 *
 * The Windows installer is built on an Azure VM and the Mac on this machine (the CEO's 15/11
 * decision: Actions is off by quota), so the script takes a directory and a commit SHA instead of a
 * workflow run. What it must get right is proved here against a pretend `gh`: the fixed download
 * names exist, a build of another tag is refused, a bad updater signature is refused, nothing is
 * written when a check fails, and the release only becomes Latest when it is whole.
 *
 * THE SIGNATURES ARE REAL. A minisign key pair is made once for the suite, and the `.sig` files are
 * made with it; the script verifies them with the PUBLIC key against `minisign`. Faking that would
 * test this test's own mint, not the check that stops every installed app refusing an update.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  builtCompose,
  compareTags,
  composeDrift,
  makeFeed,
  mergeFeed,
  REQUIRED_DOWNLOADS,
  releaseIsComplete,
  requireInstallerVersion,
  requireNewer,
  versionInInstallerName,
} from "./publish-release";

const dir = mkdtempSync(join(tmpdir(), "turno-publish-test-"));
afterAll(() => {
  if (!process.env.KEEP_DIR) rmSync(dir, { recursive: true, force: true });
});

/**
 * One minisign key pair for the whole suite, and the base64 of its public half.
 *
 * Tauri ships the public key base64-encoded in `plugins.updater.pubkey`; the private half never
 * appears here in any form the script reads, which is the point of checking with the public one.
 */
const keys = join(dir, "keys");
mkdirSync(keys);
beforeAll(() => {
  execFileSync("minisign", [
    "-G",
    "-p",
    join(keys, "updater.pub"),
    "-s",
    join(keys, "updater.sec"),
    "-W",
  ]);
});
const publicKeyBase64 = () =>
  readFileSync(join(keys, "updater.pub")).toString("base64");

/** Sign an existing file with the suite's real key, as Tauri leaves one. */
function signFile(file: string): string {
  execFileSync("minisign", [
    "-S",
    "-s",
    join(keys, "updater.sec"),
    "-m",
    file,
    "-x",
    `${file}.minisig`,
    "-W",
  ]);
  // Tauri base64-encodes the minisign signature into `.sig`.
  writeFileSync(
    `${file}.sig`,
    readFileSync(`${file}.minisig`).toString("base64"),
  );
  rmSync(`${file}.minisig`);
  return file;
}

/** A file with a real minisign signature beside it, as Tauri leaves one. */
function signed(name: string, contents = "fixture artifact"): string {
  const file = join(dir, name);
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, contents);
  return signFile(file);
}

/** An unsigned artifact, for the checks that run before the signature is looked at. */
function artifact(name: string, signature = "not-a-signature") {
  const file = join(dir, name);
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, "fixture artifact");
  writeFileSync(`${file}.sig`, signature);
  return file;
}

test("feed reads exact signatures and builds Tauri platform URLs", () => {
  const windows = artifact("Turno setup.exe", "win-signature\n");
  const mac = artifact("Turno.app.tar.gz", "mac-signature\n");
  expect(
    makeFeed(
      "v1.2.3",
      "Release notes",
      { "windows-x86_64": windows, "darwin-aarch64": mac },
      new Date("2026-11-14T00:00:00Z"),
    ),
  ).toEqual({
    version: "1.2.3",
    notes: "Release notes",
    pub_date: "2026-11-14T00:00:00.000Z",
    platforms: {
      "windows-x86_64": {
        signature: "win-signature",
        url: "https://github.com/turnoagents/releases/releases/download/v1.2.3/Turno%20setup.exe",
        // The file's own SHA-256, which the one-line installers check before they run anything.
        sha256:
          "70ea06053509b85e86aaa7ae9a844c489068f32741581cb6b773af42e272d088",
      },
      "darwin-aarch64": {
        signature: "mac-signature",
        url: "https://github.com/turnoagents/releases/releases/download/v1.2.3/Turno.app.tar.gz",
        sha256:
          "70ea06053509b85e86aaa7ae9a844c489068f32741581cb6b773af42e272d088",
      },
    },
  });
});

test("rejects missing signatures and invalid tags", () => {
  const file = artifact("bad.exe", "");
  expect(() =>
    makeFeed("v1.2.3", "notes", { "windows-x86_64": file }, new Date()),
  ).toThrow("Empty signature");
  expect(() =>
    makeFeed("v1.2.3/evil", "notes", { "windows-x86_64": file }, new Date()),
  ).toThrow("Invalid release tag");
});

test("SemVer order and override", () => {
  expect(compareTags("v1.2.3-beta.10", "v1.2.3-beta.2")).toBe(1);
  expect(compareTags("v1.2.3-beta.99", "v1.2.3-rc.1")).toBe(-1);
  expect(compareTags("v1.2.3-rc.99", "v1.2.3")).toBe(-1);
  expect(compareTags("v1.2.3", "v1.2.3")).toBe(0);
  expect(() => requireNewer("v1.2.3", "v1.2.4", false)).toThrow();
  expect(() => requireNewer("v1.2.3", "v1.2.4", true)).not.toThrow();
  expect(() => requireNewer("v1.2.3", null, false)).not.toThrow();
});

test("unsigned Windows overlay preserves updater configuration without code signing", () => {
  const config = JSON.parse(
    readFileSync("desktop/src-tauri/tauri.windows-unsigned.conf.json", "utf8"),
  );
  const signed = JSON.parse(
    readFileSync("desktop/src-tauri/tauri.windows-signing.conf.json", "utf8"),
  );
  const base = JSON.parse(
    readFileSync("desktop/src-tauri/tauri.conf.json", "utf8"),
  );
  expect(config.bundle.targets).toEqual(["nsis"]);
  expect(config.bundle.createUpdaterArtifacts).toBe(true);
  expect(config.plugins.updater.pubkey).toEqual(signed.plugins.updater.pubkey);
  expect(config.plugins.updater.endpoints).toEqual(
    signed.plugins.updater.endpoints,
  );
  expect(config.plugins.updater.windows.installMode).toBe("passive");
  expect(config.bundle.windows?.signCommand).toBeUndefined();
  expect(base.bundle.windows?.signCommand).toBeUndefined();
  expect(
    readFileSync(".github/workflows/turno-windows-release.yml", "utf8"),
  ).toContain("tauri.windows-unsigned.conf.json");
});

/**
 * One `latest.json`, two runs (#444). The Mac signing run lists `darwin-*`, this script lists
 * `windows-x86_64` (and whichever Mac archives it was handed), and whichever publishes second used
 * to write a feed made only of its own platforms: the other platform's apps then saw no update at
 * all. The merge is the fix, and the two orders must end with the same feed.
 */
test("the second publication keeps the platforms the first one listed", () => {
  const windows = makeFeed(
    "v1.2.3",
    "notes",
    { "windows-x86_64": artifact("Turno_1.2.3_x64-setup.exe", "win") },
    new Date("2026-11-22T00:00:00Z"),
  );
  // A Mac feed is built by the Mac signing run, which is a shell script: `makeFeed` here requires
  // the Windows installer, so its shape is spelled out the way that script writes it.
  const mac = {
    version: "1.2.3",
    notes: "notes",
    pub_date: "2026-11-22T00:00:01.000Z",
    platforms: {
      "darwin-aarch64": {
        signature: "mac-arm",
        url: "https://github.com/turnoagents/releases/releases/download/v1.2.3/Turno_1.2.3_aarch64.app.tar.gz",
      },
      "darwin-x86_64": {
        signature: "mac-x64",
        url: "https://github.com/turnoagents/releases/releases/download/v1.2.3/Turno_1.2.3_x64.app.tar.gz",
      },
    },
  };
  // Windows first, then Mac: the Mac feed must still name the Windows installer.
  const afterMac = mergeFeed(mac, windows);
  expect(Object.keys(afterMac.platforms).sort()).toEqual([
    "darwin-aarch64",
    "darwin-x86_64",
    "windows-x86_64",
  ]);
  expect(afterMac.platforms["windows-x86_64"]).toEqual(
    windows.platforms["windows-x86_64"],
  );
  // Mac first, then Windows: the Windows feed must still name both Mac archives.
  const afterWindows = mergeFeed(windows, mac);
  expect(Object.keys(afterWindows.platforms).sort()).toEqual([
    "darwin-aarch64",
    "darwin-x86_64",
    "windows-x86_64",
  ]);
  expect(afterWindows.platforms["darwin-aarch64"]).toEqual(
    mac.platforms["darwin-aarch64"],
  );
  // Both orders end with the same platforms and the same entries. `pub_date` is each run's own: the
  // publication that lands last is the one that says when the feed was written.
  expect(afterMac.platforms).toEqual(afterWindows.platforms);
  expect(afterMac.version).toBe(afterWindows.version);
});

test("a feed for another version is not merged", () => {
  const ours = makeFeed(
    "v1.2.3",
    "notes",
    { "windows-x86_64": artifact("Turno_1.2.3_x64-setup.exe", "win") },
    new Date("2026-11-22T00:00:00Z"),
  );
  const older = {
    version: "1.2.2",
    notes: "older notes",
    pub_date: "2026-11-21T00:00:00.000Z",
    platforms: {
      "darwin-aarch64": {
        signature: "old",
        url: "https://github.com/turnoagents/releases/releases/download/v1.2.2/Turno_1.2.2_aarch64.app.tar.gz",
      },
    },
  };
  // Keeping its platforms would advertise files this release does not carry.
  expect(mergeFeed(ours, older)).toEqual(ours);
});

test("an absent, empty or malformed feed leaves this run's feed whole", () => {
  const ours = makeFeed(
    "v1.2.3",
    "notes",
    { "windows-x86_64": artifact("Turno_1.2.3_x64-setup.exe", "win") },
    new Date("2026-11-22T00:00:00Z"),
  );
  for (const existing of [
    null,
    undefined,
    {},
    "not a feed",
    [],
    { platforms: 3 },
  ]) {
    expect(mergeFeed(ours, existing)).toEqual(ours);
  }
  // A platform entry with no signature is not one this script would have written.
  expect(
    mergeFeed(ours, {
      version: "1.2.3",
      platforms: { "darwin-aarch64": { url: "https://example.test/x" } },
    }),
  ).toEqual(ours);
});

/**
 * A pretend `gh`, with the destination's state in files so a second run sees the first one's work.
 *
 * `FAKE_ASSETS` is the release's asset list; `FAKE_DRAFT` says whether it is still a draft;
 * `FAKE_LATEST` is what `releases/latest` points at. Uploads append their basenames and keep the
 * bytes, so a test can assert the fixed names really got there and that the feed it wrote is the
 * feed another run reads back.
 */
function fakeGh(
  name: string,
  options: { tagSha?: string; latest?: string; compose?: string | null } = {},
) {
  const root = join(dir, `fake-${name}`);
  mkdirSync(join(root, "bin"), { recursive: true });
  mkdirSync(join(root, "state"), { recursive: true });
  mkdirSync(join(root, "files"), { recursive: true });
  const log = join(root, "calls.log");
  const state = join(root, "state");
  writeFileSync(log, "");
  writeFileSync(join(state, "assets"), "");
  writeFileSync(join(state, "draft"), "true");
  writeFileSync(join(state, "latest"), options.latest ?? "");
  writeFileSync(join(state, "tagSha"), options.tagSha ?? "a".repeat(40));
  // The Compose file the destination repository's tag serves: by default the very file this commit
  // builds, so a test that is not about drift publishes as before.
  writeFileSync(
    join(state, "compose"),
    options.compose === null
      ? ""
      : (options.compose ??
          readFileSync(
            join(
              import.meta.dir,
              "..",
              "deploy",
              "desktop",
              "docker-compose.yml",
            ),
            "utf8",
          )),
  );
  writeFileSync(
    join(state, "composeMissing"),
    options.compose === null ? "1" : "",
  );
  const gh = join(root, "bin", "gh");
  writeFileSync(
    gh,
    `#!/bin/bash
printf '%s\\n' "$*" >> "$FAKE_LOG"
case "$1 $2 $3" in
  "api repos/turnoagents/turno/commits"*)
    # The tag's commit, for --source-sha.
    cat "$FAKE_STATE/tagSha"; exit 0 ;;
esac
case "$1 $2" in
  "api repos/turnoagents/releases/contents/docker-compose.yml"*)
    if [ -s "$FAKE_STATE/composeMissing" ]; then echo 'gh: Not Found (HTTP 404)' >&2; exit 1; fi
    cat "$FAKE_STATE/compose"; exit 0 ;;
  "api repos/turnoagents/releases/releases/latest")
    latest="$(cat "$FAKE_STATE/latest")"
    if [ -z "$latest" ]; then echo '{"message":"Not Found"}'; echo 'gh: Not Found (HTTP 404)' >&2; exit 1; fi
    printf '%s\\n' "$latest"; exit 0 ;;
  "api repos/turnoagents/releases")
    printf 'turnoagents/releases\\n'; exit 0 ;;
  "release view")
    if [ ! -s "$FAKE_STATE/assets" ] && [ ! -f "$FAKE_STATE/created" ]; then
      echo 'release not found' >&2; exit 1
    fi
    draft=false; [ "$(cat "$FAKE_STATE/draft")" = true ] && draft=true
    printf '{"isDraft":%s,"assets":[' "$draft"
    first=1
    while IFS= read -r asset; do
      [ -z "$asset" ] && continue
      [ $first -eq 0 ] && printf ','
      printf '{"name":"%s"}' "$asset"
      first=0
    done < "$FAKE_STATE/assets"
    printf ']}'; exit 0 ;;
  "release create")
    touch "$FAKE_STATE/created"; exit 0 ;;
  "release edit")
    for arg in "$@"; do
      case "$arg" in
        --draft=false) printf 'false' > "$FAKE_STATE/draft" ;;
        --draft) printf 'true' > "$FAKE_STATE/draft" ;;
        --latest) printf '%s' "$FAKE_TAG" > "$FAKE_STATE/latest" ;;
      esac
    done
    exit 0 ;;
  "release upload")
    # gh release upload <tag> --repo <dest> <files...> [--clobber]: skip flag AND its value.
    shift 3
    skip=0
    for arg in "$@"; do
      if [ "$skip" = 1 ]; then skip=0; continue; fi
      case "$arg" in
        --repo|--pattern|--dir) skip=1; continue ;;
        --*) continue ;;
      esac
      base="$(basename "$arg")"
      # gh with --clobber REPLACES a name; it does not add a second row with the same name.
      grep -qxF "$base" "$FAKE_STATE/assets" || printf '%s\n' "$base" >> "$FAKE_STATE/assets"
      mkdir -p "$FAKE_STATE/files"
      cp "$arg" "$FAKE_STATE/files/$base"
    done
    exit 0 ;;
  "release download")
    while [ "$#" -gt 0 ]; do
      [ "$1" = "--pattern" ] && pattern="$2"
      [ "$1" = "--dir" ] && target="$2"
      shift
    done
    cp "$FAKE_STATE/files/$pattern" "$target/$pattern"; exit 0 ;;
esac
exit 0
`,
  );
  chmodSync(gh, 0o755);
  return {
    bin: join(root, "bin"),
    log,
    state,
    calls: () => readFileSync(log, "utf8").split("\n").filter(Boolean),
    assets: () =>
      readFileSync(join(state, "assets"), "utf8").split("\n").filter(Boolean),
    isDraft: () => readFileSync(join(state, "draft"), "utf8") === "true",
    latest: () => readFileSync(join(state, "latest"), "utf8"),
    feed: () =>
      JSON.parse(readFileSync(join(state, "files", "latest.json"), "utf8")),
    file: (name: string) => readFileSync(join(state, "files", name), "utf8"),
    seed: (asset: string, contents: string) => {
      writeFileSync(join(state, "files", asset), contents);
      writeFileSync(
        join(state, "assets"),
        `${readFileSync(join(state, "assets"), "utf8")}${asset}\n`,
      );
    },
  };
}

/** The three artifacts a beta.8-shaped build has, signed with the suite's real key. */
function betaArtifacts(tag: string, pinnedVersion?: string) {
  const version = tag.slice(1);
  const windowsDir = join(dir, `windows-${version}`);
  mkdirSync(windowsDir, { recursive: true });
  const exe = signed(`win-${version}/Turno_${version}_x64-setup.exe`);
  copyFileSync(exe, join(windowsDir, `Turno_${version}_x64-setup.exe`));
  copyFileSync(
    `${exe}.sig`,
    join(windowsDir, `Turno_${version}_x64-setup.exe.sig`),
  );
  /*
   * A real `.app.tar.gz`, because the publication reads the app inside it: a pinned build carries
   * its deployment's `container-images.json` in the binary, and that is what an installation
   * follows.
   */
  const appTar = join(
    dir,
    `mac-${version}/Turno_${version}_aarch64.app.tar.gz`,
  );
  const payload = join(dir, `mac-${version}/payload`);
  mkdirSync(join(payload, "Turno.app", "Contents", "MacOS"), {
    recursive: true,
  });
  writeFileSync(
    join(payload, "Turno.app", "Contents", "MacOS", "Turno"),
    pinnedVersion ? `{"version": "${pinnedVersion}"}` : "unpinned fixture app",
  );
  mkdirSync(join(appTar, ".."), { recursive: true });
  execFileSync("tar", ["-czf", appTar, "-C", payload, "Turno.app"]);
  signFile(appTar);
  const dmg = join(dir, `mac-${version}/Turno_${version}_aarch64.dmg`);
  writeFileSync(dmg, "fixture dmg");
  return { windowsDir, appTar, dmg };
}

/** Run the script as the operator does, against one pretend repository. */
function publish(
  fake: ReturnType<typeof fakeGh>,
  args: string[],
  extraEnv: Record<string, string> = {},
) {
  return Bun.spawnSync(["bun", "scripts/publish-release.ts", ...args], {
    cwd: join(import.meta.dir, ".."),
    env: {
      ...process.env,
      PATH: `${fake.bin}:${process.env.PATH}`,
      FAKE_LOG: fake.log,
      FAKE_STATE: fake.state,
      FAKE_TAG: args[args.indexOf("--tag") + 1] ?? "",
      // The suite's own key pair: a REAL signature, checked by the same minisign call.
      OPENBOT_UPDATER_PUBKEY: publicKeyBase64(),
      ...extraEnv,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
}

const NOTES = join(dir, "notes.md");
writeFileSync(NOTES, "Beta notes");
const SHA = "b".repeat(40);

test("local artifacts publish the two fixed names and the feed, and the release becomes Latest", () => {
  const tag = "v1.1.0-beta.8";
  const fake = fakeGh("happy", { tagSha: SHA });
  const { windowsDir, appTar, dmg } = betaArtifacts(tag);
  const result = publish(fake, [
    "--tag",
    tag,
    "--notes",
    NOTES,
    "--windows-dir",
    windowsDir,
    "--source-sha",
    SHA,
    "--mac-arm64",
    appTar,
    "--dmg-arm64",
    dmg,
  ]);
  expect(result.exitCode).toBe(0);

  const assets = fake.assets();
  // The names the site links to (#444 r5, point 1).
  expect(assets).toContain("Turno-mac-arm64.dmg");
  expect(assets).toContain("Turno-windows-x64-setup.exe");
  // The versioned names and their signatures are there too, so the feed's URLs resolve.
  expect(assets).toContain(`Turno_1.1.0-beta.8_x64-setup.exe`);
  expect(assets).toContain(`Turno_1.1.0-beta.8_x64-setup.exe.sig`);
  expect(assets).toContain("latest.json");

  // Both platforms in the feed, and the fixed copy is byte-identical to the versioned one.
  const feed = fake.feed();
  expect(Object.keys(feed.platforms).sort()).toEqual([
    "darwin-aarch64",
    "windows-x86_64",
  ]);
  expect(fake.file("Turno-windows-x64-setup.exe")).toBe(
    fake.file("Turno_1.1.0-beta.8_x64-setup.exe"),
  );
  // Whole, so it is Latest and no longer a draft.
  expect(fake.isDraft()).toBe(false);
  expect(fake.latest()).toBe(tag);
}, 60_000);

test("the dry-run lists every final asset, fixed names included, and writes nothing", () => {
  const tag = "v1.1.0-beta.8";
  const fake = fakeGh("dry", { tagSha: SHA });
  const { windowsDir, appTar, dmg } = betaArtifacts(tag);
  const result = publish(fake, [
    "--tag",
    tag,
    "--notes",
    NOTES,
    "--windows-dir",
    windowsDir,
    "--source-sha",
    SHA,
    "--mac-arm64",
    appTar,
    "--dmg-arm64",
    dmg,
    "--dry-run",
  ]);
  expect(result.exitCode).toBe(0);
  const out = result.stdout.toString();
  for (const name of [
    "Turno-mac-arm64.dmg",
    "Turno-windows-x64-setup.exe",
    "latest.json",
  ])
    expect(out).toContain(name);
  // A dry run makes no publishing call at all: no create, no upload, no edit.
  expect(fake.calls().filter((line) => line.startsWith("release "))).toEqual(
    [],
  );
}, 60_000);

test("a diverging source sha writes nothing", () => {
  const tag = "v1.1.0-beta.8";
  const fake = fakeGh("badsha", { tagSha: "c".repeat(40) });
  const { windowsDir, appTar } = betaArtifacts(tag);
  const result = publish(fake, [
    "--tag",
    tag,
    "--notes",
    NOTES,
    "--windows-dir",
    windowsDir,
    "--source-sha",
    SHA,
    "--mac-arm64",
    appTar,
  ]);
  expect(result.exitCode).not.toBe(0);
  expect(result.stderr.toString()).toContain("points at");
  expect(fake.calls().some((line) => line.startsWith("release "))).toBe(false);
}, 60_000);

test("an installer of another version writes nothing", () => {
  const tag = "v1.1.0-beta.8";
  const fake = fakeGh("badversion", { tagSha: SHA });
  const windowsDir = join(dir, "windows-wrong");
  mkdirSync(windowsDir, { recursive: true });
  const exe = artifact("wrong/Turno_1.1.0-beta.7_x64-setup.exe");
  copyFileSync(exe, join(windowsDir, "Turno_1.1.0-beta.7_x64-setup.exe"));
  copyFileSync(
    `${exe}.sig`,
    join(windowsDir, "Turno_1.1.0-beta.7_x64-setup.exe.sig"),
  );
  const result = publish(fake, [
    "--tag",
    tag,
    "--notes",
    NOTES,
    "--windows-dir",
    windowsDir,
    "--source-sha",
    SHA,
  ]);
  expect(result.exitCode).not.toBe(0);
  expect(result.stderr.toString()).toContain("not 1.1.0-beta.8");
  expect(fake.calls().some((line) => line.startsWith("release "))).toBe(false);
}, 60_000);

test("an updater signature the app's key refuses writes nothing", () => {
  const tag = "v1.1.0-beta.8";
  const fake = fakeGh("badsig", { tagSha: SHA });
  const windowsDir = join(dir, "windows-badsig");
  mkdirSync(windowsDir, { recursive: true });
  // Right version in the name, a signature made by another key.
  const exe = artifact("badsig/Turno_1.1.0-beta.8_x64-setup.exe");
  execFileSync("minisign", [
    "-G",
    "-p",
    join(dir, "other.pub"),
    "-s",
    join(dir, "other.sec"),
    "-W",
  ]);
  execFileSync("minisign", [
    "-S",
    "-s",
    join(dir, "other.sec"),
    "-m",
    exe,
    "-x",
    `${exe}.minisig`,
    "-W",
  ]);
  writeFileSync(
    `${exe}.sig`,
    readFileSync(`${exe}.minisig`).toString("base64"),
  );
  copyFileSync(exe, join(windowsDir, "Turno_1.1.0-beta.8_x64-setup.exe"));
  copyFileSync(
    `${exe}.sig`,
    join(windowsDir, "Turno_1.1.0-beta.8_x64-setup.exe.sig"),
  );

  const result = publish(fake, [
    "--tag",
    tag,
    "--notes",
    NOTES,
    "--windows-dir",
    windowsDir,
    "--source-sha",
    SHA,
  ]);
  expect(result.exitCode).not.toBe(0);
  expect(result.stderr.toString()).toContain("does not verify");
  expect(fake.calls().some((line) => line.startsWith("release "))).toBe(false);
}, 60_000);

test("a missing artifact (no .sig) writes nothing", () => {
  const tag = "v1.1.0-beta.8";
  const fake = fakeGh("missing", { tagSha: SHA });
  const windowsDir = join(dir, "windows-nosig");
  mkdirSync(windowsDir, { recursive: true });
  writeFileSync(
    join(windowsDir, "Turno_1.1.0-beta.8_x64-setup.exe"),
    "unsigned installer",
  );
  const result = publish(fake, [
    "--tag",
    tag,
    "--notes",
    NOTES,
    "--windows-dir",
    windowsDir,
    "--source-sha",
    SHA,
  ]);
  expect(result.exitCode).not.toBe(0);
  expect(fake.calls().some((line) => line.startsWith("release "))).toBe(false);
}, 60_000);

test("either order ends in the same release: Windows first, then Mac only, and back", () => {
  /*
   * THE TWO ORDERS HAVE TO AGREE (#444 r5). One run brings the Windows installer, the other brings
   * ONLY the Mac — the real shape, since each is built on a different machine. Neither may leave the
   * release Latest until the other has landed, and both orders must end with the same assets and the
   * same two platforms.
   */
  const tag = "v1.1.0-beta.8";
  const half = (name: string, which: "windows" | "mac") => {
    const fake = fakeGh(name, { tagSha: SHA });
    const { windowsDir, appTar, dmg } = betaArtifacts(tag);
    const windowsRun = [
      "--tag",
      tag,
      "--notes",
      NOTES,
      "--windows-dir",
      windowsDir,
      "--source-sha",
      SHA,
    ];
    const macOnly = [
      "--tag",
      tag,
      "--notes",
      NOTES,
      "--source-sha",
      SHA,
      "--mac-arm64",
      appTar,
      "--dmg-arm64",
      dmg,
    ];
    const first = which === "windows" ? windowsRun : macOnly;
    const second = which === "windows" ? macOnly : windowsRun;
    expect(publish(fake, first).exitCode).toBe(0);
    const afterFirst = {
      latest: fake.latest(),
      draft: fake.isDraft(),
    };
    // The fake gh prints its 404s on a first publication; that is the pretend repo, not a failure.
    expect(publish(fake, second).exitCode).toBe(0);
    return {
      afterFirst,
      latest: fake.latest(),
      draft: fake.isDraft(),
      assets: fake.assets().slice().sort(),
      platforms: Object.keys(fake.feed().platforms).sort(),
    };
  };

  const windowsFirst = half("order-windows", "windows");
  const macFirst = half("order-mac", "mac");

  // Whichever half landed first, it was not enough: not Latest, still a draft.
  for (const result of [windowsFirst, macFirst]) {
    expect(result.afterFirst.latest).not.toBe(tag);
    expect(result.afterFirst.draft).toBe(true);
  }
  // Both orders end identically.
  for (const result of [windowsFirst, macFirst]) {
    expect(result.latest).toBe(tag);
    expect(result.draft).toBe(false);
    expect(result.platforms).toEqual(["darwin-aarch64", "windows-x86_64"]);
  }
  expect(windowsFirst.assets).toEqual(macFirst.assets);
  expect(windowsFirst.assets).toContain("Turno-windows-x64-setup.exe");
  expect(windowsFirst.assets).toContain("Turno-mac-arm64.dmg");
}, 120_000);

test("publishing the same artifacts twice changes nothing and stays green", () => {
  const tag = "v1.1.0-beta.8";
  const fake = fakeGh("idempotent", { tagSha: SHA });
  const { windowsDir, appTar, dmg } = betaArtifacts(tag);
  const args = [
    "--tag",
    tag,
    "--notes",
    NOTES,
    "--windows-dir",
    windowsDir,
    "--source-sha",
    SHA,
    "--mac-arm64",
    appTar,
    "--dmg-arm64",
    dmg,
  ];
  expect(publish(fake, args).exitCode).toBe(0);
  const afterFirst = fake.assets().slice().sort();
  const latestAfterFirst = fake.latest();

  const second = publish(fake, args);
  expect(second.stderr.toString(), second.stdout.toString()).toBe("");
  // The same names, no duplicates and no new ones.
  expect(fake.assets().slice().sort()).toEqual(afterFirst);
  expect(new Set(fake.assets()).size).toBe(fake.assets().length);
  expect(fake.latest()).toBe(latestAfterFirst);
}, 90_000);

test("the release is complete only with both platforms and both fixed names", () => {
  const feed = (platforms: string[]) => ({
    version: "1.1.0-beta.8",
    platforms: Object.fromEntries(
      platforms.map((platform) => [
        platform,
        { url: `https://example.test/${platform}`, signature: "s" },
      ]),
    ),
  });
  const both = releaseIsComplete({
    assets: [...REQUIRED_DOWNLOADS],
    feed: feed(["windows-x86_64", "darwin-aarch64"]),
  });
  expect(both).toEqual({ complete: true, missing: [] });

  const withoutMac = releaseIsComplete({
    assets: ["Turno-windows-x64-setup.exe"],
    feed: feed(["windows-x86_64"]),
  });
  expect(withoutMac.complete).toBe(false);
  expect(withoutMac.missing).toContain("Turno-mac-arm64.dmg");
  expect(withoutMac.missing).toContain("darwin-aarch64 in latest.json");
});

test("an installer's own name says which version it is", () => {
  expect(versionInInstallerName("Turno_1.1.0-beta.8_x64-setup.exe")).toBe(
    "1.1.0-beta.8",
  );
  expect(versionInInstallerName("OpenBot_0.3.0_aarch64.dmg")).toBe("0.3.0");
  expect(versionInInstallerName("setup.exe")).toBeNull();

  expect(() =>
    requireInstallerVersion(
      "v1.1.0-beta.8",
      "Turno_1.1.0-beta.8_x64-setup.exe",
    ),
  ).not.toThrow();
  expect(() =>
    requireInstallerVersion(
      "v1.1.0-beta.8",
      "Turno_1.1.0-beta.7_x64-setup.exe",
    ),
  ).toThrow("not 1.1.0-beta.8");
});

test("the Mac updater archive carries its version as the real beta.7 named it", () => {
  const name = "Turno-1.1.0-beta.7.app.tar.gz";
  expect(() => requireInstallerVersion("v1.1.0-beta.7", name)).not.toThrow();
  expect(() => requireInstallerVersion("v1.1.0-beta.8", name)).toThrow();
});

/*
 * THE COMPOSE THE TAG SERVES (#425, P0 do dogfood #188, 28/11).
 *
 * The app lays its deployment out from `turnoagents/releases`' tarball at the release tag, and that
 * repository's tags are made by hand. Beta.9 and beta.10 were both published while the tag still
 * pointed at beta.8's commit, so every update fetched the file that predates the install secret and
 * the server answered 403 to the person who had just updated. These prove the publication refuses
 * that file instead of shipping it again.
 */
test("a tag whose compose lacks the install secret is refused before anything is written", () => {
  const tag = "v1.1.0-beta.10";
  const stale = readFileSync(
    join(import.meta.dir, "..", "deploy", "desktop", "docker-compose.yml"),
    "utf8",
  )
    .split("\n")
    .filter(
      (line) =>
        !line.includes("OPENBOT_INSTALL_TOKEN") &&
        !line.includes("/opt/turno-install") &&
        !line.includes("install-secret:"),
    )
    .join("\n");
  expect(stale).not.toBe("");
  const fake = fakeGh("stale-compose", { tagSha: SHA, compose: stale });
  const { windowsDir, appTar, dmg } = betaArtifacts(tag);
  const result = publish(fake, [
    "--tag",
    tag,
    "--windows-dir",
    windowsDir,
    "--source-sha",
    SHA,
    "--notes",
    NOTES,
    "--mac-arm64",
    appTar,
    "--dmg-arm64",
    dmg,
  ]);

  expect(result.exitCode).not.toBe(0);
  expect(result.stderr.toString()).toContain("no OPENBOT_INSTALL_TOKEN");
  expect(fake.calls().some((line) => line.startsWith("release "))).toBe(false);
});

test("a tag with no compose at all is refused: the tarball would run nothing", () => {
  const tag = "v1.1.0-beta.10";
  const fake = fakeGh("missing-compose", { tagSha: SHA, compose: null });
  const { windowsDir, appTar, dmg } = betaArtifacts(tag);
  const result = publish(fake, [
    "--tag",
    tag,
    "--windows-dir",
    windowsDir,
    "--source-sha",
    SHA,
    "--notes",
    NOTES,
    "--mac-arm64",
    appTar,
    "--dmg-arm64",
    dmg,
  ]);

  expect(result.exitCode).not.toBe(0);
  expect(result.stderr.toString()).toContain("no docker-compose.yml");
  expect(fake.calls().some((line) => line.startsWith("release "))).toBe(false);
});

test("the compose comparison ignores trailing whitespace and a trailing newline only", () => {
  const ours = "services:\n  server: {}\n";
  expect(composeDrift(ours, ours)).toBeNull();
  expect(composeDrift(`${ours}\n\n`, ours)).toBeNull();
  expect(composeDrift("services:\n  server: {}  \n", ours)).toBeNull();
  expect(composeDrift("services:\n  worker: {}\n", ours)).toBe(
    "the tag's docker-compose.yml is not the one this commit's build runs",
  );
});

/*
 * THE DEVELOPMENT COMPOSE IS NEVER A RELEASE (Atlas, 28/11). The first correction of the beta.10
 * release published the repository root's file: it builds its images and names one `:local`, so an
 * installation fetched it and pulled nothing. The lock refuses it by name, and refuses the build's
 * own file too when it is that one.
 */
test("a tag that serves the development compose is refused, :local named", () => {
  const tag = "v1.1.0-beta.10";
  const dev = `services:\n  server:\n    image: turno-server:local\n    volumes:\n      - install-secret:/opt/turno-install\n`;
  const fake = fakeGh("dev-compose", { tagSha: SHA, compose: dev });
  const { windowsDir, appTar, dmg } = betaArtifacts(tag);
  const result = publish(fake, [
    "--tag",
    tag,
    "--windows-dir",
    windowsDir,
    "--source-sha",
    SHA,
    "--notes",
    NOTES,
    "--mac-arm64",
    appTar,
    "--dmg-arm64",
    dmg,
  ]);

  expect(result.exitCode).not.toBe(0);
  expect(result.stderr.toString()).toContain("development file");
  expect(result.stderr.toString()).toContain(":local");
  expect(fake.calls().some((line) => line.startsWith("release "))).toBe(false);
});

test("composeDrift names a :local image and a build key without a diff", () => {
  const expected = builtCompose();
  expect(
    composeDrift(
      `${expected}\n  local:\n    image: turno-hermes:local\n`,
      expected,
    ),
  ).toContain("development file");
  expect(
    composeDrift(`${expected}\n  dev:\n    build: .\n`, expected),
  ).toContain("development file");
});

test("the build's own compose must not be the repository root's", () => {
  expect(builtCompose()).toContain("install-secret:");
  expect(() =>
    builtCompose(join(import.meta.dir, "..", "docker-compose.yml")),
  ).toThrow("development Compose file");
});

test("an app pinned to another release is refused before anything is written", () => {
  const tag = "v1.1.0-beta.10";
  const fake = fakeGh("pinned-app", { tagSha: SHA });
  const { windowsDir, appTar, dmg } = betaArtifacts(tag, "v1.1.0-beta.7");
  const result = publish(fake, [
    "--tag",
    tag,
    "--windows-dir",
    windowsDir,
    "--source-sha",
    SHA,
    "--notes",
    NOTES,
    "--mac-arm64",
    appTar,
    "--dmg-arm64",
    dmg,
  ]);

  expect(result.exitCode).not.toBe(0);
  expect(result.stderr.toString()).toContain(
    "carries the pinned deployment v1.1.0-beta.7",
  );
  expect(fake.calls().some((line) => line.startsWith("release "))).toBe(false);
});
