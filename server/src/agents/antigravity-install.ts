/**
 * The official Antigravity CLI, downloaded on demand and pinned by version and SHA-256.
 *
 * Google publishes the CLI 1.5.24 through its own release manifest. The deployment accepts exactly
 * one host and one path prefix, so a manifest that was tampered with, a redirect to somewhere else,
 * or a mirror cannot put a binary on somebody's computer. The archive is verified BEFORE it is
 * unpacked, and the unpacked binary is verified again after extraction, because an archive hash
 * alone does not say what came out of it.
 *
 * Nothing here runs an installer: the tarball contains the `antigravity` binary, and that file is
 * moved into a versioned directory under the deployment's home. The official CLI's own updater is
 * never used, so the running version cannot drift from the lock.
 */
import { createHash, randomUUID } from "node:crypto";
import { chmod, mkdir, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";

/** One pinned, official release. Tests replace this with a small archive of their own. */
export type AntigravityLock = {
  version: string;
  platform: "darwin-arm64" | "linux-arm64" | "linux-x64";
  /** The exact archive Google's manifest names. */
  url: string;
  /** Bytes the archive must have. */
  size: number;
  archiveSha256: string;
  /** The file inside the archive, and the SHA-256 it must have after extraction. */
  binaryName: string;
  binarySha256: string;
};

const BASE_URL =
  "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.24-5270640559783936";

/*
 * ONE BUILD PER MACHINE THE SERVER RUNS ON (CEO, 13/12: "entrar com o Gemini não funciona. Ele pede
 * pra baixar algo, nunca baixa e morre"). The lock named only the Mac build, from when the server
 * ran on the Mac itself. The Mac app now runs the server inside the Turno machine, a Linux arm64
 * VM, so it downloaded a Mac binary that Linux cannot start and the sign-in died. Google publishes
 * the same release for Linux; each archive and binary hash was measured from Google's own files.
 */
export const ANTIGRAVITY_LOCKS: Record<
  AntigravityLock["platform"],
  AntigravityLock
> = {
  "darwin-arm64": {
    version: "1.5.24",
    platform: "darwin-arm64",
    url: `${BASE_URL}/darwin-arm/cli_mac_arm64.tar.gz`,
    size: 88_075_822,
    archiveSha256:
      "a0b8efcf888738fb0abc9d6f011a9c105e8b301d45f9132717e712741414b0ab",
    binaryName: "antigravity",
    binarySha256:
      "2a55687111c4328a8bcc21357c89f830f4af594a7e69925024f2b0fe7538c0f9",
  },
  "linux-arm64": {
    version: "1.5.24",
    platform: "linux-arm64",
    url: `${BASE_URL}/linux-arm/cli_linux_arm64.tar.gz`,
    size: 96_577_919,
    archiveSha256:
      "f52384af98841b81c8ed47748301688a3df011e47da67c5f0592c525a64f2a36",
    binaryName: "antigravity",
    binarySha256:
      "0c313e59b08766591c8a4d08d5559a138091df92d129950c51e3bdfd55464701",
  },
  "linux-x64": {
    version: "1.5.24",
    platform: "linux-x64",
    url: `${BASE_URL}/linux-x64/cli_linux_x64.tar.gz`,
    size: 105_998_435,
    archiveSha256:
      "65bbc9ed7e880eece4a7ff8a81c16fd7f469010384080708a531cf3f1fe1520e",
    binaryName: "antigravity",
    binarySha256:
      "4ac9bb6eb4814e0e9ecaa24b0b053214274cf17913e0395b288ed787f7fb29b9",
  },
};

/** The build for this machine; the Mac one only on a Mac. */
export function antigravityLockFor(
  platform: string = process.platform,
  arch: string = process.arch,
): AntigravityLock {
  if (platform === "linux")
    return arch === "x64"
      ? ANTIGRAVITY_LOCKS["linux-x64"]
      : ANTIGRAVITY_LOCKS["linux-arm64"];
  return ANTIGRAVITY_LOCKS["darwin-arm64"];
}

export const ANTIGRAVITY_LOCK: AntigravityLock = antigravityLockFor();

/** The only download Google's own manifest may name. */
export const ANTIGRAVITY_DOWNLOAD_HOST = "storage.googleapis.com";
export const ANTIGRAVITY_DOWNLOAD_PREFIX =
  "/antigravity-public/antigravity-cli/";

/**
 * Whether a URL is the official Google release host and path.
 *
 * A host check alone is not enough (`storage.googleapis.com.evil.test`), and a prefix check on a
 * decoded path is not enough either (`/antigravity-public/../../elsewhere`). URL parsing normalizes
 * the path and refuses credentials, ports and non-HTTPS schemes.
 */
export function antigravityDownloadAllowed(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  return (
    url.protocol === "https:" &&
    url.hostname === ANTIGRAVITY_DOWNLOAD_HOST &&
    url.port === "" &&
    url.username === "" &&
    url.password === "" &&
    url.pathname.startsWith(ANTIGRAVITY_DOWNLOAD_PREFIX)
  );
}

/** The SHA-256 of a file on disk, read in chunks. */
export async function sha256File(path: string): Promise<string> {
  const hash = createHash("sha256");
  const stream = Bun.file(path).stream();
  for await (const chunk of stream) hash.update(chunk);
  return hash.digest("hex");
}

function runtimeRoot(home: string): string {
  return join(home, "antigravity-plan", "runtime");
}

/** Where the pinned binary would be, whether or not it has been downloaded. */
export function antigravityExecutablePath(
  home: string,
  lock: AntigravityLock = ANTIGRAVITY_LOCK,
): string {
  return join(runtimeRoot(home), lock.version, lock.binaryName);
}

/**
 * The CLI this deployment runs: an operator-provided binary wins, otherwise the pinned install.
 *
 * An override is still checked against the lock's hash by `installAntigravity` before a profile is
 * provisioned; this function only says which path exists.
 */
export function locateAntigravity(options: {
  home: string;
  env?: Record<string, string | undefined>;
  lock?: AntigravityLock;
}): string | null {
  const env = options.env ?? process.env;
  const override =
    env.ANTIGRAVITY_PLAN_EXECUTABLE?.trim() ||
    env.ANTIGRAVITY_EXECUTABLE?.trim();
  return override || null;
}

/** The installed path, or null when the download has not happened yet. */
export async function installedAntigravity(
  home: string,
  lock: AntigravityLock = ANTIGRAVITY_LOCK,
): Promise<string | null> {
  const path = antigravityExecutablePath(home, lock);
  try {
    const info = await stat(path);
    return info.isFile() ? path : null;
  } catch {
    return null;
  }
}

export type InstallAntigravityOptions = {
  home: string;
  lock?: AntigravityLock;
  fetch?: typeof fetch;
  /** For tests: verify a supplied binary without downloading. */
  executable?: string;
};

/**
 * Download, verify and install one pinned release. Idempotent: a verified install is returned as is.
 *
 * The archive is never kept. A failure leaves no half-installed binary: everything is staged in a
 * private directory and moved into place only after both hashes match.
 */
export async function installAntigravity(
  options: InstallAntigravityOptions,
): Promise<string> {
  const lock = options.lock ?? ANTIGRAVITY_LOCK;
  const http = options.fetch ?? fetch;
  const destination = join(runtimeRoot(options.home), lock.version);
  const binary = join(destination, lock.binaryName);

  if (options.executable) {
    const actual = await sha256File(options.executable);
    if (actual !== lock.binarySha256.toLowerCase())
      throw new Error("antigravity_binary_hash_mismatch");
    await mkdir(destination, { recursive: true, mode: 0o700 });
    await rm(binary, { force: true });
    await Bun.write(binary, Bun.file(options.executable));
    await chmod(binary, 0o755);
    return binary;
  }

  try {
    if ((await sha256File(binary)) === lock.binarySha256.toLowerCase())
      return binary;
  } catch {
    // Not installed yet.
  }

  if (!antigravityDownloadAllowed(lock.url))
    throw new Error("antigravity_download_host_refused");
  const parent = runtimeRoot(options.home);
  await mkdir(parent, { recursive: true, mode: 0o700 });
  const staging = join(parent, `.staging-${randomUUID()}`);
  await mkdir(staging, { recursive: true, mode: 0o700 });
  const archive = join(staging, "cli.tar.gz");
  try {
    const response = await http(lock.url, { redirect: "follow" });
    if (!response.ok) throw new Error("antigravity_download_failed");
    // A redirect must land on the same official host and prefix. `response.url` is the last URL.
    if (response.url && !antigravityDownloadAllowed(response.url))
      throw new Error("antigravity_download_host_refused");
    await Bun.write(archive, response);
    const info = await stat(archive);
    if (info.size !== lock.size)
      throw new Error("antigravity_archive_size_mismatch");
    const archiveHash = await sha256File(archive);
    if (archiveHash !== lock.archiveSha256.toLowerCase())
      throw new Error("antigravity_archive_hash_mismatch");

    const extract = Bun.spawn(
      ["tar", "-xzf", archive, "-C", staging, lock.binaryName],
      { stdout: "ignore", stderr: "pipe" },
    );
    const stderr = await new Response(
      extract.stderr as ReadableStream<Uint8Array>,
    ).text();
    const exit = await extract.exited;
    if (exit !== 0)
      throw new Error(
        `antigravity_extract_failed${stderr ? `: ${stderr.slice(0, 200)}` : ""}`,
      );
    const stagedBinary = join(staging, lock.binaryName);
    const binaryHash = await sha256File(stagedBinary);
    if (binaryHash !== lock.binarySha256.toLowerCase())
      throw new Error("antigravity_binary_hash_mismatch");
    await chmod(stagedBinary, 0o755);

    await rm(destination, { recursive: true, force: true });
    await mkdir(destination, { recursive: true, mode: 0o700 });
    await rename(stagedBinary, binary);
    await chmod(binary, 0o755);
    return binary;
  } finally {
    await rm(staging, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** The official version this deployment pins, for the screen and the lock tests. */
export function antigravityVersion(
  lock: AntigravityLock = ANTIGRAVITY_LOCK,
): string {
  return lock.version;
}

/** Whether the binary on disk still matches the lock. A replaced binary is refused. */
export async function verifyInstalledAntigravity(
  path: string,
  lock: AntigravityLock = ANTIGRAVITY_LOCK,
): Promise<boolean> {
  try {
    const actual = await sha256File(path);
    return actual === lock.binarySha256.toLowerCase();
  } catch {
    return false;
  }
}
