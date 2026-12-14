#!/usr/bin/env bun
/**
 * Publish a beta from LOCAL build artifacts (#444, r5).
 *
 * THE BUILD NO LONGER COMES FROM GITHUB ACTIONS. The CEO's decision of 15/11 (RELEASE-ORDEM) turned
 * Actions off for quota: the Windows installer is built on an Azure VM and the Mac on the machine
 * this runs on, and both are handed here as directories. So `--windows-dir` is a real publication
 * input, not a dry-run convenience, and the source of the Windows build is a commit SHA this script
 * checks against the tag instead of a workflow run id.
 *
 * WHAT IT MUST GET RIGHT, and each is one thing a release has already gotten wrong:
 *  - the fixed download names exist, because the site links to them (`Turno-mac-arm64.dmg`,
 *    `Turno-windows-x64-setup.exe`);
 *  - the tag on the source repository points at the SHA the artifacts were built from;
 *  - both updater signatures verify against the app's PUBLIC key before anything is uploaded;
 *  - the release only becomes Latest when the feed lists both platforms and both fixed names are
 *    attached, so `releases/latest/download/...` never serves half a release;
 *  - publishing Windows first or Mac first ends in the same release.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";

const SOURCE = "turnoagents/turno";
const DESTINATION = "turnoagents/releases";
const TAG =
  /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(?:rc|beta)\.[1-9]\d*)?$/;

/** The script that owns the fixed download names. One list, read from one place. */
const DOWNLOAD_NAMES = resolve(import.meta.dir, "release-download-names.sh");

/**
 * The Compose file a release runs: `deploy/desktop/docker-compose.yml` from the commit being
 * published. Never the repository root's: that one is the development stack, it builds images and
 * names one `:local`, and an installation laid out from it pulls nothing and starts nothing.
 */
const DEPLOYMENT_COMPOSE = resolve(
  import.meta.dir,
  "..",
  "deploy",
  "desktop",
  "docker-compose.yml",
);

/** The first line that makes a Compose file a development one, or null. */
function developmentComposeLine(text: string): string | null {
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.startsWith("build:")) return trimmed;
    if (/^image:.*:local\b/.test(trimmed)) return trimmed;
  }
  return null;
}

/**
 * The Compose file this build runs, read from `deploy/desktop`, and refused when it is the
 * development one. The first correction of the beta.10 release published the root file; the app
 * fetched it, pulled nothing, and every `/api` answered 403. This is the check that would have
 * stopped that.
 */
export function builtCompose(path = DEPLOYMENT_COMPOSE): string {
  const text = readFileSync(path, "utf8");
  const development = developmentComposeLine(text);
  if (development)
    throw new Error(
      `${path} is the development Compose file (${development}); a release runs deploy/desktop/docker-compose.yml`,
    );
  if (!text.includes("install-secret:"))
    throw new Error(
      `${path} has no install-secret, so the server it starts refuses every /api call`,
    );
  return text;
}

/**
 * The fixed name each platform's installer is attached under, and what a release needs.
 *
 * `required` is what "the release is complete" means for this beta. Only arm64 exists on the Mac
 * today, so x64 is accepted when present and never demanded (#444 r5).
 */
export type Platform = "windows-x86_64" | "darwin-aarch64" | "darwin-x86_64";

const PLATFORM_DOWNLOAD: Record<Platform, string> = {
  "windows-x86_64": "Turno-windows-x64-setup.exe",
  "darwin-aarch64": "Turno-mac-arm64.dmg",
  "darwin-x86_64": "Turno-mac-x64.dmg",
};

/** What a beta.8-shaped release must carry before it can be Latest. */
export const REQUIRED_PLATFORMS: Platform[] = [
  "windows-x86_64",
  "darwin-aarch64",
];
export const REQUIRED_DOWNLOADS = REQUIRED_PLATFORMS.map(
  (platform) => PLATFORM_DOWNLOAD[platform],
);

/** Compare valid release tags using SemVer precedence, including beta < rc < final. */
export function compareTags(a: string, b: string): number {
  if (!TAG.test(a) || !TAG.test(b))
    throw new Error("Latest or requested tag is not a supported version");
  const parse = (tag: string) => {
    const [core, pre] = tag.slice(1).split("-");
    const [major, minor, patch] = core.split(".").map(BigInt);
    const [label, ordinal] = pre ? pre.split(".") : ["", "0"];
    return {
      major,
      minor,
      patch,
      rank: label === "beta" ? 0 : label === "rc" ? 1 : 2,
      ordinal: BigInt(ordinal),
    };
  };
  const left = parse(a),
    right = parse(b);
  for (const key of ["major", "minor", "patch", "rank", "ordinal"] as const) {
    if (left[key] < right[key]) return -1;
    if (left[key] > right[key]) return 1;
  }
  return 0;
}

/**
 * Whether this publication may go ahead, given what the release repository calls Latest.
 *
 * THE REAL ORDER OF A RELEASE IS MAC FIRST (#444). The Mac signing run publishes the tag before the
 * Windows one — it attaches `container-images.json` and the release becomes Latest — so by the time
 * this script runs, `latest` IS this tag. Refusing that demanded `--force` for the ordinary case,
 * and forcing is worse: it would let an older tag take Latest back.
 *
 * So the same tag is allowed when this run ADDS a platform the feed does not have yet: that is a
 * platform arriving late, never a version going backwards. The same tag with nothing new to list,
 * and any tag older than Latest, stay refused unless forced. `addsPlatform` is decided by the
 * caller from the feed it actually read, so a run that cannot read the feed does not get here.
 */
export function requireNewer(
  tag: string,
  latest: string | null,
  force: boolean,
  addsPlatform = false,
): void {
  if (latest === null) return;
  const order = compareTags(tag, latest);
  if (order > 0) return;
  if (order === 0 && addsPlatform) return;
  if (force) return;
  throw new Error(
    order === 0
      ? `${tag} is already latest and this run lists no platform it does not have; use --force to override`
      : `${tag} is not newer than latest ${latest}; use --force to override`,
  );
}

type Artifacts = Partial<Record<Platform, string>>;

export type FeedEntry = { signature: string; url: string; sha256?: string };
export type Feed = {
  version: string;
  notes: string;
  pub_date: string;
  platforms: Record<string, FeedEntry>;
};

/**
 * This run's feed, with the platforms another run already listed for the same version kept.
 *
 * TWO RUNS WRITE ONE `latest.json` (#444). The Mac signing run lists `darwin-*` and this script
 * lists `windows-x86_64` (plus whichever Mac archives it was handed), and the app reads the whole
 * file before it looks for its own platform: a feed that lost `darwin-*` offers no update to a Mac,
 * and one that lost `windows-x86_64` offers none to Windows. So the file on the release is read
 * first, its entries for every platform this run does not describe are kept, and only this run's
 * platforms are written over. A feed describing another version is ignored whole: keeping its
 * entries would advertise files that are not in this release.
 *
 * Exported because it is the half of the fix a test can hold without a GitHub API: the publication
 * path calls it with whatever it downloaded, and both orders must end with the same feed.
 */
export function mergeFeed(ours: Feed, existing: unknown): Feed {
  if (
    typeof existing !== "object" ||
    existing === null ||
    (existing as { version?: unknown }).version !== ours.version
  )
    return ours;
  const platforms = (existing as { platforms?: unknown }).platforms;
  if (typeof platforms !== "object" || platforms === null) return ours;
  const kept: Record<string, FeedEntry> = {};
  for (const [platform, entry] of Object.entries(
    platforms as Record<string, unknown>,
  )) {
    if (!keptPlatform(entry)) continue;
    kept[platform] = entry;
  }
  return { ...ours, platforms: { ...kept, ...ours.platforms } };
}

/** Whether `existing` lists `platform` with a URL and a signature. */
export function hasPlatform(existing: unknown, platform: string): boolean {
  if (typeof existing !== "object" || existing === null) return false;
  const platforms = (existing as { platforms?: unknown }).platforms;
  if (typeof platforms !== "object" || platforms === null) return false;
  return keptPlatform((platforms as Record<string, unknown>)[platform]);
}

/** Whether a feed entry is one this script would have written: a URL and a signature. */
function keptPlatform(entry: unknown): entry is FeedEntry {
  if (typeof entry !== "object" || entry === null) return false;
  const { url, signature } = entry as { url?: unknown; signature?: unknown };
  return (
    typeof url === "string" &&
    url.length > 0 &&
    typeof signature === "string" &&
    signature.length > 0
  );
}

/**
 * Whether a release is complete enough to be Latest.
 *
 * THE RULE THAT KEEPS `releases/latest/download` WHOLE (#444 r5). Latest is a single release, and a
 * page links to fixed names inside it: making it Latest while one platform's installer or feed entry
 * is missing sends somebody to a 404 from a link that looks live. This answers from the release's
 * own asset list and its feed, not from what this run uploaded, so a Mac run and a Windows run reach
 * the same verdict about the same release.
 */
export function releaseIsComplete(input: {
  assets: readonly string[];
  feed: unknown;
}): { complete: boolean; missing: string[] } {
  const missing: string[] = [];
  for (const name of REQUIRED_DOWNLOADS)
    if (!input.assets.includes(name)) missing.push(name);
  for (const platform of REQUIRED_PLATFORMS)
    if (!hasPlatform(input.feed, platform))
      missing.push(`${platform} in latest.json`);
  return { complete: missing.length === 0, missing };
}

/**
 * The version an installer's own name carries, so a build of the wrong tag is refused before upload.
 *
 * Tauri names a Windows installer `Turno_<version>_x64-setup.exe` and a Mac image
 * `Turno_<version>_aarch64.dmg` (`OpenBot_` before the rename). The version is the middle field.
 */
export function versionInInstallerName(name: string): string | null {
  const installer = /^(?:Turno|OpenBot)_([^_]+)_/.exec(name);
  if (installer) return installer[1] ?? null;
  // The Mac's updater archive, as every beta so far was named: `Turno-1.1.0-beta.7.app.tar.gz`.
  const archive =
    /^(?:Turno|OpenBot)-(\d+\.\d+\.\d+(?:-(?:rc|beta)\.\d+)?)\.app\.tar\.gz$/.exec(
      name,
    );
  return archive?.[1] ?? null;
}

/** Refuse an installer whose own name says it is not this release. */
export function requireInstallerVersion(tag: string, file: string): void {
  const version = versionInInstallerName(basename(file));
  if (version !== tag.slice(1))
    throw new Error(
      `${basename(file)} is version ${version ?? "(unreadable)"}, not ${tag.slice(1)}: refusing to publish a build of another tag`,
    );
}

export function makeFeed(
  tag: string,
  notes: string,
  artifacts: Artifacts,
  date: Date,
  options: { requireWindows?: boolean } = {},
) {
  if (!TAG.test(tag)) throw new Error("Invalid release tag");
  if (!notes.trim()) throw new Error("Release notes are empty");
  /*
   * WINDOWS IS REQUIRED OF THE RUN THAT HAS IT, NOT OF EVERY RUN (#444 r5). The Mac is built on this
   * machine and the Windows installer on the VM, so a Mac-only publication is a real shape: it makes
   * a draft that the Windows run completes. The CI path still requires Windows, because there the
   * artifact IS the Windows build.
   */
  if (options.requireWindows !== false && !artifacts["windows-x86_64"])
    throw new Error("Windows updater is required");
  const platforms: Record<string, FeedEntry> = {};
  const names = new Set<string>();
  for (const [platform, path] of Object.entries(artifacts)) {
    if (!path) continue;
    const name = basename(path);
    if (names.has(name)) throw new Error(`Duplicate asset name: ${name}`);
    names.add(name);
    if (!statSync(path).isFile() || statSync(path).size === 0)
      throw new Error(`Empty artifact: ${path}`);
    const signature = readFileSync(`${path}.sig`, "utf8").trim();
    if (!signature) throw new Error(`Empty signature: ${path}.sig`);
    platforms[platform] = {
      signature,
      url: `https://github.com/${DESTINATION}/releases/download/${tag}/${encodeURIComponent(name)}`,
      /*
       * The SHA-256 of the file itself, so an installer script can refuse a download that arrived
       * damaged or was replaced between the release and the person's machine, before it runs or
       * drops anything in place. Tauri's own updater ignores this field and verifies the minisign
       * signature instead; the scripts in `scripts/install/` read it, and a release that predates
       * it has no `sha256` for them to check, which is why they refuse rather than guess.
       */
      sha256: createHash("sha256").update(readFileSync(path)).digest("hex"),
    };
  }
  return {
    version: tag.slice(1),
    notes,
    pub_date: date.toISOString(),
    platforms,
  };
}

function option(
  args: string[],
  key: string,
  required = false,
): string | undefined {
  const indexes = args.flatMap((value, i) => (value === `--${key}` ? [i] : []));
  if (
    indexes.length > 1 ||
    (indexes.length &&
      (!args[indexes[0] + 1] || args[indexes[0] + 1].startsWith("--")))
  )
    throw new Error(`Invalid --${key}`);
  const value = indexes.length ? args[indexes[0] + 1] : undefined;
  if (required && !value) throw new Error(`Missing --${key}`);
  return value;
}
const gh = (...args: string[]) =>
  execFileSync("gh", args, { encoding: "utf8" });

/** An `execFileSync` failure, as much of it as tells a 404 from a network error. */
function stderrOf(error: unknown): string {
  return (error as { stderr?: string | Buffer }).stderr?.toString() ?? "";
}

/**
 * The app's update public key, read from the Tauri config that ships it.
 *
 * READ, NEVER DERIVED FROM A SECRET. It is the same value compiled into every installer, and the
 * point of checking with it is that a signature made by the wrong key — or a file that changed after
 * signing — is caught here rather than by every installed app refusing the update.
 */
export function updaterPublicKey(configPath: string): string {
  const config = JSON.parse(readFileSync(configPath, "utf8")) as {
    plugins?: { updater?: { pubkey?: unknown } };
  };
  const key = config.plugins?.updater?.pubkey;
  if (typeof key !== "string" || key.length === 0)
    throw new Error(`${configPath} carries no plugins.updater.pubkey`);
  return key;
}

/**
 * Verify one artifact's updater signature against the app's public key.
 *
 * `minisign` is the reference implementation, and it is what the Windows signing script already
 * uses; the `.sig` file is the base64 of the minisign signature, as Tauri writes it. Anything that
 * fails here would be refused by every installed app, so it is refused before the upload instead.
 */
export function verifyUpdaterSignature(input: {
  artifact: string;
  publicKeyBase64: string;
  dir: string;
}): void {
  const work = mkdtempSync(join(input.dir, "verify-"));
  try {
    const publicKey = join(work, "updater.pub");
    const signature = join(work, "artifact.minisig");
    writeFileSync(publicKey, Buffer.from(input.publicKeyBase64, "base64"));
    writeFileSync(
      signature,
      Buffer.from(
        readFileSync(`${input.artifact}.sig`, "utf8").trim(),
        "base64",
      ),
    );
    try {
      execFileSync(
        "minisign",
        ["-V", "-q", "-p", publicKey, "-m", input.artifact, "-x", signature],
        { encoding: "utf8", stdio: "pipe" },
      );
    } catch (error) {
      throw new Error(
        `The updater signature of ${basename(input.artifact)} does not verify against the app's public key: ${stderrOf(error).trim() || "minisign refused it"}. Every installed app would refuse this update.`,
      );
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/**
 * The fixed name an installer is also attached under, from the one script that owns the list.
 *
 * SHELLED OUT RATHER THAN COPIED (#444 r5). The names are a public address with a `docs/` page and a
 * site that links to them; a second copy here is a second place to forget when one changes.
 */
export function fixedNameFor(installer: string): string {
  return execFileSync("bash", [DOWNLOAD_NAMES, installer], {
    encoding: "utf8",
    stdio: "pipe",
  }).trim();
}

/**
 * The latest.json already on the release.
 *
 * A FAILED READ IS NOT AN ABSENT FEED (#444). Swallowing the error made a network failure or a
 * corrupt file look like "this release has no feed": the run then uploaded a `latest.json` holding
 * only its own platforms, with `--clobber`, and every other platform's apps stopped being offered
 * updates. The caller only asks for this when the release's asset list says `latest.json` is there,
 * so anything that goes wrong here throws, before a single byte is written.
 */
function existingFeed(tag: string, dir: string): unknown {
  let text: string;
  try {
    gh(
      "release",
      "download",
      tag,
      "--repo",
      DESTINATION,
      "--pattern",
      "latest.json",
      "--dir",
      dir,
      "--clobber",
    );
    text = readFileSync(join(dir, "latest.json"), "utf8");
  } catch (error) {
    throw new Error(
      `Could not read the latest.json on ${tag} (${stderrOf(error).trim() || String(error)}). Nothing was written: publishing now would drop the platforms it lists.`,
    );
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(
      `The latest.json on ${tag} is not JSON. Nothing was written: publishing over it would drop the platforms it lists.`,
    );
  }
}

export type ReleaseState =
  | { state: "absent"; assets: string[] }
  | { state: "draft" | "published"; assets: string[] };

/**
 * Whether the destination release exists, whether it is a draft, and what it carries.
 *
 * A second publication for one tag, such as a Mac build arriving after the Windows one, cannot
 * `release create` again: the tag already has a release. It edits that one and keeps the platforms
 * the feed already lists (see `mergeFeed`).
 *
 * ONLY A CONFIRMED 404 IS `absent` (#444). Every other failure throws: treating a network error as
 * "no release" would `create` on top of one, and treat a published release as a fresh draft.
 */
export function releaseState(tag: string): ReleaseState {
  let info: { isDraft?: boolean; assets?: Array<{ name?: string }> };
  try {
    info = JSON.parse(
      gh(
        "release",
        "view",
        tag,
        "--repo",
        DESTINATION,
        "--json",
        "isDraft,assets",
      ),
    ) as typeof info;
  } catch (error) {
    /*
     * THE REAL `gh` SAYS "release not found", NOT "HTTP 404" (#444). Checked against the actual
     * command: `gh release view <tag> --json isDraft,assets` on a tag with no release prints
     * `release not found ...` and exits 1, with no HTTP status anywhere. Looking only for the 404
     * text made every FIRST publication look like a failure — the release it was about to create is
     * exactly the one that is missing. Both spellings are accepted, and nothing else is: a network
     * error reaching the API is still not an absent release.
     */
    const said = stderrOf(error);
    if (!/\brelease not found\b|HTTP 404/.test(said)) throw error;
    return { state: "absent", assets: [] };
  }
  return {
    state: info.isDraft === true ? "draft" : "published",
    assets: (info.assets ?? [])
      .map((asset) => asset.name)
      .filter((name): name is string => typeof name === "string"),
  };
}

function latestTag(): string | null {
  try {
    return gh(
      "api",
      `repos/${DESTINATION}/releases/latest`,
      "--jq",
      ".tag_name",
    ).trim();
  } catch (error) {
    const stderr =
      (error as { stderr?: string | Buffer }).stderr?.toString() ?? "";
    if (!stderr.includes("HTTP 404")) throw error;
    // Only a confirmed accessible repository makes a 404 mean it has no latest release.
    if (
      gh("api", `repos/${DESTINATION}`, "--jq", ".full_name")
        .trim()
        .toLowerCase() !== DESTINATION
    )
      throw error;
    return null;
  }
}

/** The commit the source repository's tag points at, so artifacts name the build they came from. */
export function tagCommit(tag: string): string {
  return gh("api", `repos/${SOURCE}/commits/${tag}`, "--jq", ".sha").trim();
}

/**
 * THE COMPOSE A TAG SERVES IS PART OF THE RELEASE, AND NOTHING WAS CHECKING IT.
 *
 * The app does not run the Compose file in this repository. `deployment::fetch` lays the deployment
 * out from the tarball at `github.com/turnoagents/releases/archive/refs/tags/<tag>.tar.gz`, and that
 * repository's tags are made by hand, separately from this build. The beta.9 and beta.10 tags were
 * never given a new commit: both point at beta.8's, whose `docker-compose.yml` predates the install
 * secret (#425). So `needs_fetch` did its job — the version differed, the tarball was fetched again —
 * and what arrived still had no `install-secret`, no `OPENBOT_INSTALL_TOKEN`, and the server refused
 * every `/api` call with 403 for the person who had just updated.
 *
 * A version bump cannot catch that: the stamp, the image list and the fetch all agree. Only the
 * published file disagrees, so this compares it with the one this commit's build would run, and
 * refuses before anything is uploaded.
 */
export function composeDrift(
  published: string,
  expected: string,
): string | null {
  const normalise = (text: string) =>
    text
      .split("\n")
      .map((line) => line.trimEnd())
      .join("\n")
      .replace(/\n+$/, "");
  const ours = normalise(expected);
  const theirs = normalise(published);
  if (ours === theirs) return null;
  /*
   * A DEVELOPMENT FILE ON THE TAG IS NEVER A VERSION OF THE RELEASE. The root Compose file builds
   * its images and names one `:local`; an installation that fetches it has no image to pull and no
   * server to start. Said by name, before the generic "not the one this commit's build runs".
   */
  const development = developmentComposeLine(theirs);
  if (development)
    return `the tag's docker-compose.yml is the development file (${development}), not the one a release runs`;
  const has = (text: string, marker: string) => text.includes(marker);
  for (const marker of [
    "OPENBOT_INSTALL_TOKEN",
    "/opt/turno-install",
    "install-secret:",
  ]) {
    if (has(ours, marker) && !has(theirs, marker))
      return `the tag's docker-compose.yml has no ${marker}, which this build needs`;
  }
  return "the tag's docker-compose.yml is not the one this commit's build runs";
}

/**
 * THE PIN INSIDE A MAC APP IS PART OF THE RELEASE. A build made with
 * `OPENBOT_PINNED_DEPLOYMENT` carries that deployment's `container-images.json`; an installation
 * follows the version in it forever. The beta.10 app was built in a worktree where a beta.7 pin was
 * still set and had none of that version's compose, so a new installation installed beta.7. The
 * version named here, when there is one, must be the tag being published.
 */
export function pinnedAppVersion(archive: string): string | null {
  const entries = execFileSync("tar", ["-tzf", archive], {
    encoding: "utf8",
  }).split("\n");
  const binary = entries.find((entry) =>
    /(^|\/)Contents\/MacOS\/[^/]+$/.test(entry),
  );
  if (!binary) return null;
  const text = execFileSync("tar", ["-xOzf", archive, binary], {
    maxBuffer: 64 * 1024 * 1024,
  }).toString("latin1");
  return /"version"\s*:\s*"(v[^"]+)"/.exec(text)?.[1] ?? null;
}

/** The Compose file a release tag in the destination repository serves, or `null` when it has none. */
export function publishedCompose(tag: string): string | null {
  try {
    return gh(
      "api",
      `repos/${DESTINATION}/contents/docker-compose.yml?ref=${tag}`,
      "-H",
      "Accept: application/vnd.github.raw",
    );
  } catch (error) {
    const stderr =
      (error as { stderr?: string | Buffer }).stderr?.toString() ?? "";
    if (stderr.includes("HTTP 404")) return null;
    throw error;
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const allowed = new Set([
    "--tag",
    "--run",
    "--source-sha",
    "--notes",
    "--mac-arm64",
    "--mac-x64",
    "--dmg-arm64",
    "--dmg-x64",
    "--windows-dir",
    "--dry-run",
    "--force",
  ]);
  for (let i = 0; i < args.length; i++) {
    if (!allowed.has(args[i])) throw new Error(`Unknown argument: ${args[i]}`);
    if (args[i] !== "--dry-run" && args[i] !== "--force") i++;
  }
  const dry = args.includes("--dry-run");
  const tag = option(args, "tag", true) ?? "";
  if (!TAG.test(tag)) throw new Error("Invalid release tag");
  const notesFile = resolve(option(args, "notes", true) ?? "");
  const notes = readFileSync(notesFile, "utf8");
  const localWindows = option(args, "windows-dir");
  const run = option(args, "run");
  const sourceSha = option(args, "source-sha");
  /*
   * WHERE THE BUILD CAME FROM, exactly one way. A local directory is the beta.8 path — the VM builds
   * Windows and this machine builds the Mac — and it has to name the commit the artifacts came from,
   * because there is no workflow run to ask. The old run-id path stays for a deployment that still
   * has Actions.
   */
  if (localWindows && run)
    throw new Error("Use either --windows-dir or --run, not both");
  if (
    !localWindows &&
    !run &&
    !option(args, "mac-arm64") &&
    !option(args, "dmg-arm64")
  )
    throw new Error(
      "Nothing to publish: pass --windows-dir (local artifacts), --run (Actions artifact), or a Mac --mac-arm64/--dmg-arm64",
    );
  if (localWindows && !sourceSha)
    throw new Error(
      "--windows-dir needs --source-sha: the commit the VM built, so the tag can be checked against it",
    );
  if (!localWindows && !run && !sourceSha)
    throw new Error(
      "A Mac-only publication needs --source-sha: the commit this machine built, so the tag can be checked against it",
    );
  // A Mac-only run still names the commit it was built from when it has it; without a Windows
  // artifact there is nothing else tying those bytes to the tag, so the check runs when given.

  if (run && !/^\d+$/.test(run)) throw new Error("Run ID must be numeric");
  if (sourceSha && !/^[0-9a-f]{40}$/.test(sourceSha))
    throw new Error("--source-sha must be a full 40-character commit sha");
  const temp = mkdtempSync(join(tmpdir(), "turno-release-"));
  try {
    const windows = localWindows ? resolve(localWindows) : temp;
    /*
     * THE TAG HAS TO POINT AT THE COMMIT THE ARTIFACTS WERE BUILT FROM (#444 r5). Without Actions
     * there is no run record tying a `.exe` to a commit, so this is the record: refuse when the
     * tag has moved. Checked before anything is read, so a wrong SHA costs one API call.
     */
    if (sourceSha) {
      const at = tagCommit(tag);
      if (at !== sourceSha)
        throw new Error(
          `${tag} points at ${at}, not ${sourceSha}: these artifacts were built from another commit`,
        );
      /*
       * THE TAG IN THE DESTINATION REPOSITORY HAS TO CARRY THE COMPOSE THIS COMMIT BUILT. A tag
       * that kept an older file is a 403 for everyone who updates; see `composeDrift`.
       */
      const published = publishedCompose(tag);
      if (published === null)
        throw new Error(
          `${tag} has no docker-compose.yml in ${DESTINATION}: the app lays its deployment out from that tag's tarball, so a release without it runs nothing`,
        );
      const drift = composeDrift(published, builtCompose());
      if (drift) throw new Error(`${tag}: ${drift}`);
    }
    if (!localWindows && run) {
      const runInfo = JSON.parse(
        gh(
          "run",
          "view",
          run ?? "",
          "--repo",
          SOURCE,
          "--json",
          "event,headBranch,headSha,conclusion,workflowName",
        ),
      );
      if (
        runInfo.event !== "push" ||
        runInfo.headBranch !== tag ||
        runInfo.conclusion !== "success" ||
        runInfo.workflowName !== "Turno Windows release artifact"
      )
        throw new Error(
          "Run is not a successful Windows artifact run for this tag",
        );
      if (tagCommit(tag) !== runInfo.headSha)
        throw new Error("Tag no longer points at the run commit");
      gh(
        "run",
        "download",
        run ?? "",
        "--repo",
        SOURCE,
        "--name",
        "turno-windows-updater",
        "--dir",
        windows,
      );
    }
    const artifacts: Artifacts = {};
    if (localWindows || run) {
      const executables = readdirSync(windows).filter((name) =>
        name.endsWith(".exe"),
      );
      if (executables.length !== 1)
        throw new Error("Expected exactly one Windows installer");
      artifacts["windows-x86_64"] = join(windows, executables[0]);
    }
    for (const [key, platform] of [
      ["mac-arm64", "darwin-aarch64"],
      ["mac-x64", "darwin-x86_64"],
    ] as const) {
      const value = option(args, key);
      if (value) {
        if (!value.endsWith(".app.tar.gz"))
          throw new Error(`${key} must be an .app.tar.gz`);
        artifacts[platform] = resolve(value);
      }
    }
    const extras = [option(args, "dmg-arm64"), option(args, "dmg-x64")]
      .filter((x): x is string => !!x)
      .map((file) => resolve(file));
    for (const file of extras)
      if (
        !file.endsWith(".dmg") ||
        !statSync(file).isFile() ||
        !statSync(file).size
      )
        throw new Error(`Invalid DMG: ${file}`);

    /*
     * NOTHING BELOW WRITES UNTIL EVERY CHECK HAS PASSED. Each of these has cost a release before:
     * a build of another tag, a signature the app would refuse, an installer with no fixed name.
     */
    for (const file of [...Object.values(artifacts), ...extras] as string[]) {
      if (!file) continue;
      requireInstallerVersion(tag, file);
    }
    for (const path of Object.values(artifacts) as string[])
      requireInstallerVersion(tag, path);
    /*
     * THE APP'S OWN KEY, from the Tauri config that ships it. The environment override exists for
     * the suite, which mints its own key pair so a test can produce a REAL signature: pointing it
     * anywhere else would verify against a key no app carries, which is why nothing in the
     * publication path sets it.
     */
    const publicKey =
      (process.env.NODE_ENV === "test"
        ? process.env.OPENBOT_UPDATER_PUBKEY
        : undefined) ??
      updaterPublicKey(
        join(
          import.meta.dir,
          "..",
          "desktop",
          "src-tauri",
          "tauri.windows-unsigned.conf.json",
        ),
      );
    for (const path of Object.values(artifacts) as string[])
      verifyUpdaterSignature({
        artifact: path,
        publicKeyBase64: publicKey,
        dir: temp,
      });
    /*
     * A MAC APP PINNED TO ANOTHER VERSION INSTALLS THAT VERSION. The pin is compiled in, so it is
     * read from the app inside the updater archive rather than from a file beside it.
     */
    const macArchive = artifacts["darwin-aarch64"];
    if (macArchive) {
      const pinned = pinnedAppVersion(macArchive);
      if (pinned && pinned !== tag)
        throw new Error(
          `${macArchive} carries the pinned deployment ${pinned}, not ${tag}: a new installation would install ${pinned}. Rebuild the app without a pin, or with ${tag}'s`,
        );
    }

    /*
     * EVERY INSTALLER IS ALSO ATTACHED UNDER ITS FIXED NAME (#444 r5). The site links to
     * `releases/latest/download/Turno-mac-arm64.dmg`; without this upload that link is a 404 even
     * when the release is otherwise perfect. The copy is made in the temp directory so an artifact
     * directory the caller owns is never written to.
     */
    /*
     * WHICH FILES HAVE A FIXED NAME (#444 r5).
     *
     * The `.exe` and the `.dmg` are what a person downloads, so both are attached twice. The Mac's
     * `.app.tar.gz` is NOT a download: it is the archive the updater installs, named once in the
     * feed, and `release-download-names.sh` rightly refuses it. Asking it for a name would have
     * failed every publication — the check found that, which is the reason it exists.
     */
    const fixed: Array<{ file: string; from: string }> = [];
    const downloads = [artifacts["windows-x86_64"], ...extras].filter(
      (file): file is string => !!file,
    );
    for (const path of downloads) {
      const name = fixedNameFor(path);
      const copy = join(temp, name);
      copyFileSync(path, copy);
      fixed.push({ file: copy, from: path });
    }

    const feed = makeFeed(tag, notes, artifacts, new Date(), {
      // The Windows run has its installer; a Mac-only run is allowed to be half a release.
      requireWindows: Boolean(localWindows || run),
    });
    const files = Object.values(artifacts)
      .flatMap((file) => [file, `${file}.sig`])
      .concat(extras);
    const allNames = files.map((file) => basename(file));
    if (
      new Set(allNames).size !== allNames.length ||
      allNames.includes("latest.json")
    )
      throw new Error("Duplicate release asset names");
    const latest = join(temp, "latest.json");
    // What the release already is, and what it carries. Only a confirmed 404 is a fresh start (#444).
    const existing: ReleaseState = dry
      ? { state: "absent", assets: [] }
      : releaseState(tag);
    // The feed another run already wrote for this tag, so the platforms it listed survive. Read ONLY
    // when the asset list says there is one: a failed read then aborts before anything is written,
    // instead of looking like an absent file and overwriting the other platform's entries.
    const previous =
      existing.assets.includes("latest.json") && existing.state !== "absent"
        ? existingFeed(tag, temp)
        : null;
    const merged = mergeFeed(feed, previous);
    /*
     * A platform this run lists that the feed did not: the Mac arriving after the Windows release
     * made the tag Latest.
     *
     * A RELEASE WITHOUT A FEED COUNTS TOO (#444). The beta.7 release on the destination is exactly
     * that: it was made Latest by a Mac run that attached `container-images.json` and no
     * `latest.json`, so a Windows run today finds Latest = its own tag, no feed to read, and would
     * be refused for adding the first one. Anything that is not `absent` is a release that exists,
     * and a platform arriving to it is what this flag is for. It is never true for a first
     * publication, which `requireNewer` handles by its own rule.
     */
    const addsPlatform =
      existing.state !== "absent" &&
      Object.keys(merged.platforms).some(
        (platform) => previous === null || !hasPlatform(previous, platform),
      );
    writeFileSync(latest, `${JSON.stringify(merged, null, 2)}\n`);
    const finalAssets = [
      ...files.map((file) => basename(file)),
      ...fixed.map((entry) => basename(entry.file)),
      "latest.json",
    ];
    console.log(
      `Release ${DESTINATION} ${tag}${dry ? " (dry-run)" : ""}\nFiles:\n${finalAssets.join("\n")}\nlatest.json:\n${JSON.stringify(merged, null, 2)}`,
    );
    if (!dry) {
      const force = args.includes("--force");
      /*
       * REPEATING A PUBLICATION IS NOT A NEW ONE (#444 r5). The operator who runs the same command
       * twice — after a network drop, say — must not be told to force: nothing about the release
       * moves. It is a no-op when the tag is already Latest, every platform it lists is already in
       * the feed, and every fixed name is already attached.
       */
      const unchanged =
        existing.state === "published" &&
        latestTag() === tag &&
        REQUIRED_DOWNLOADS.every((name) => existing.assets.includes(name)) &&
        Object.keys(merged.platforms).every(
          (platform) => previous !== null && hasPlatform(previous, platform),
        );
      if (!unchanged) requireNewer(tag, latestTag(), force, addsPlatform);
      if (existing.state === "absent") {
        gh(
          "release",
          "create",
          tag,
          "--repo",
          DESTINATION,
          "--title",
          tag,
          "--notes-file",
          notesFile,
          "--draft",
        );
      } else if (existing.state === "draft") {
        // A draft is this same publication still unfinished, so its title and notes are ours to set.
        gh(
          "release",
          "edit",
          tag,
          "--repo",
          DESTINATION,
          "--title",
          tag,
          "--notes-file",
          notesFile,
        );
      }
      // A published release keeps its own title and notes: another signing run wrote them, and
      // replacing them here erased what the Mac run had put on the release (#444).
      gh(
        "release",
        "upload",
        tag,
        "--repo",
        DESTINATION,
        ...files,
        ...fixed.map((entry) => entry.file),
        latest,
        ...(existing.state === "absent" ? [] : ["--clobber"]),
      );
      /*
       * LATEST ONLY WHEN THE RELEASE IS WHOLE (#444 r5). The asset list is read back rather than
       * assumed: another run may have attached the rest while this one was uploading, and it is the
       * release's real state that decides, not this run's intention. A release that is not complete
       * stays draft, and the other build's run completes it and makes it Latest.
       */
      const after = releaseState(tag);
      const assets = [...new Set([...after.assets, ...finalAssets])];
      const verdict = releaseIsComplete({ assets, feed: merged });
      if (after.state === "draft" && verdict.complete) {
        gh("release", "edit", tag, "--repo", DESTINATION, "--draft=false");
      }
      if (verdict.complete) {
        /*
         * `--latest` only when it is not Latest already. Repeating the command must not re-run the
         * guard, and a repeat is exactly what this branch sees; the guard above already allowed the
         * first publication, so there is nothing left to decide.
         */
        if (latestTag() !== tag)
          gh("release", "edit", tag, "--repo", DESTINATION, "--latest");
      } else {
        console.log(
          `Not Latest yet: ${tag} still needs ${verdict.missing.join(", ")}.`,
        );
      }
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
