import { realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { MAX_SHARED_FILE_BYTES } from "@openbot/shared/delivered-file";

/**
 * Which files a Bot may deliver, and which are refused.
 *
 * THE PATH COMES FROM THE MODEL, so everything here assumes it was chosen adversarially. A model
 * told "share the report" may well produce `/etc/passwd`, a `../../..` chain, or a symlink it made
 * in its own workspace that points at a credential. `share_file` therefore resolves the REAL path
 * first and then asks whether that real path is inside a folder the person allowed — never whether
 * the string it was handed looks like it is. The difference is the whole of it: `workspace/secret`
 * is a fine name and can be a symlink to `/etc/shadow`.
 *
 * WHAT "INSIDE" MEANS. After both sides are resolved through `realpath`, one is a prefix of the
 * other at a path boundary. A string prefix is not enough: `/work/agent-evil` starts with
 * `/work/agent` and is a different folder.
 *
 * REFUSED, ALWAYS, whatever the folders say: a path that is relative (this is not a shell), a path
 * with a NUL, and the folders themselves rather than a file inside them.
 */
export type SharedFile = {
  name: string;
  bytes: Uint8Array;
  size: number;
};

/** A refusal the model is told about, in a sentence that names what was wrong. */
export class SharedFileRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SharedFileRefused";
  }
}

/**
 * NAMES THAT ARE NEVER DELIVERABLE, EVEN INSIDE AN ALLOWED FOLDER.
 *
 * The folder rule alone is not enough, and this is the half the first version of F1 was missing. A
 * Bot's profile directory contains the model key and the deployment's own configuration, and it is
 * exactly where a run writes its output too — so "inside the working folder" would have covered
 * `.env` quite comfortably. The same is true of a key file a tool saved, an auth token, a private
 * key. These are refused by NAME wherever they are found.
 *
 * Compared case-insensitively and on the final path segment, so `.ENV`, `prod.env` is not covered by
 * that spelling but `.env` and `.env.local` are: the names below are matched as exact segments or as
 * `<name>.<anything>`, which is how secret files are conventionally spelled.
 */
const DENIED_BASENAMES = new Set([
  ".env",
  ".netrc",
  ".npmrc",
  ".pgpass",
  ".git-credentials",
  "auth.json",
  "credentials.json",
  "id_rsa",
  "id_dsa",
  "id_ecdsa",
  "id_ed25519",
  "config.yaml",
  "profile.yaml",
  "secrets.json",
  "token.json",
]);

/** Suffixes that mark a key or a certificate whatever the stem is called. */
const DENIED_SUFFIXES = [".pem", ".key", ".p12", ".pfx", ".keystore", ".jks"];

/**
 * FOLDERS THAT ARE NEVER DELIVERABLE, whatever root contains them.
 *
 * `/proc/self/environ` is the sharpest example: it is inside no folder a Bot writes to, but a check
 * that only compared against configured roots would be one mistaken root away from serving it. These
 * are refused by where they are, before any folder is consulted.
 */
const DENIED_PREFIXES = ["/proc", "/sys", "/etc"];

/** Whether this resolved path names something that must never leave the machine. */
export function isRefusedPath(resolved: string): boolean {
  const parts = resolved.split(/[\\/]/).filter((part) => part.length > 0);
  const base = (parts.at(-1) ?? "").toLowerCase();
  if (DENIED_BASENAMES.has(base)) return true;
  // `.env.local`, `server.env` and `model-settings.env` are the same secret under another spelling;
  // the last one was caught by the review inside the Hermes home.
  if (base.startsWith(".env.") || base.endsWith(".env")) return true;
  if (DENIED_SUFFIXES.some((suffix) => base.endsWith(suffix))) return true;
  if (base === ".openbot-profiles.json") return true;
  const normalized = `/${parts.join("/")}`;
  if (isInstallSecret(normalized, base)) return true;
  if (isProfileOutsideWork(normalized)) return true;
  if (isModelAccount(normalized, parts)) return true;
  return DENIED_PREFIXES.some(
    (prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`),
  );
}

/** The folder the app's install secret lives in, outside every share root and the Hermes home. */
const INSTALL_SECRET_DIR = "/opt/turno-install";

/**
 * The install secret, whatever the renamed file is called: the configured file, its staged
 * `.next`, and the `.install-token.<pid>.<rand>` temporaries the rotation writes beside it.
 *
 * The location is the first defence — `/opt/turno-install` is nobody's share root — and this is the
 * second: a misconfigured root, a symlink or a future caller cannot deliver the file by pointing at
 * it. The path is compared after both sides are normalized, and the basenames are refused anywhere.
 */
function isInstallSecret(normalized: string, base: string): boolean {
  if (
    base === "install-token" ||
    base === "install-token.next" ||
    base.startsWith(".install-token.")
  )
    return true;
  if (
    normalized === INSTALL_SECRET_DIR ||
    normalized.startsWith(`${INSTALL_SECRET_DIR}/`)
  )
    return true;
  const configured = process.env.OPENBOT_INSTALL_TOKEN_FILE?.trim();
  if (!configured || !isAbsolute(configured)) return false;
  const candidate = resolve(configured);
  return (
    normalized === candidate ||
    normalized === `${candidate}.next` ||
    normalized.startsWith(`${dirname(candidate)}/.install-token.`)
  );
}

/**
 * A profile's own private tree is not deliverable except where a run writes its output.
 *
 * The three folders `sharedFileRoots` offers are the profile's `work` and its two media caches. A
 * path anywhere else under `<home>/profiles` — another Bot's folder, the profile's `.env`, its
 * `config.yaml`, the manifest — is refused even if some root (the Hermes home, a symlink, a
 * deployment that named `/opt/data` as the agent workspace) would otherwise contain it.
 */
function isProfileOutsideWork(normalized: string): boolean {
  const home = process.env.HERMES_PROFILES_HOME?.trim();
  if (!home || !isAbsolute(home)) return false;
  const profiles = `${resolve(home)}/profiles`;
  if (normalized !== profiles && !normalized.startsWith(`${profiles}/`))
    return false;
  const segments = normalized
    .slice(profiles.length + 1)
    .split("/")
    .filter(Boolean);
  // `<name>/work/...`, `<name>/cache/images/...`, `<name>/cache/audio/...`.
  if (segments.length >= 2 && segments[1] === "work") return false;
  if (
    segments.length >= 3 &&
    segments[1] === "cache" &&
    (segments[2] === "images" || segments[2] === "audio")
  )
    return false;
  return true;
}

/** The model accounts are credentials of the person's own AI plans, never a Bot's to deliver. */
function isModelAccount(normalized: string, parts: string[]): boolean {
  const home = process.env.HERMES_PROFILES_HOME?.trim();
  const root =
    home && isAbsolute(home) ? `${resolve(home)}/model-accounts` : null;
  if (root && (normalized === root || normalized.startsWith(`${root}/`)))
    return true;
  return parts.some((part) => part.toLowerCase() === "model-accounts");
}

/** The last path segment, which is the name the person sees. */
export function displayNameOf(path: string): string {
  const parts = path.split(/[\\/]/).filter((part) => part.length > 0);
  return parts.at(-1) ?? "file";
}

/**
 * Whether `candidate` is the same folder as `root` or sits inside it, both already resolved.
 *
 * Compared segment-wise for the reason in the header: a plain `startsWith` says `/work/agent-evil`
 * is inside `/work/agent`.
 */
export function isInside(root: string, candidate: string): boolean {
  if (root === candidate) return false; // the folder itself is not a deliverable
  const rel = relative(root, candidate);
  if (rel === "") return false;
  if (isAbsolute(rel)) return false;
  return !rel.startsWith(`..${sep}`) && rel !== "..";
}

/**
 * Read a file the Bot asked to deliver, or refuse it.
 *
 * `roots` are the folders the person allowed for this run: the agent's working folder, and anything
 * they opened explicitly. They are resolved here too, because a root that is itself a symlink would
 * otherwise compare a resolved candidate against an unresolved prefix and refuse everything.
 */
export async function readSharedFile(input: {
  path: string;
  roots: readonly string[];
  /**
   * The conversation Bot's own three profile folders (`sharedFileRoots`). When the Hermes home is
   * configured, a path under its `profiles/` is only deliverable from one of these — another Bot's
   * `work`, a profile's `.env` or a path a symlink points into are refused even if some broader
   * root (a workspace set to the home, say) contains them. Absent refuses every profile path.
   */
  profileRoots?: readonly string[];
}): Promise<SharedFile> {
  const requested = input.path.trim();
  if (requested.length === 0)
    throw new SharedFileRefused("Name the file to share.");
  if (requested.includes("\u0000"))
    throw new SharedFileRefused("That path is not a file this Bot can share.");
  if (!isAbsolute(requested))
    throw new SharedFileRefused(
      "Share an absolute path inside the folder you are working in.",
    );

  const roots: string[] = [];
  for (const root of input.roots) {
    const resolved = await realpath(root).catch(() => null);
    if (resolved) roots.push(resolved);
  }
  if (roots.length === 0)
    throw new SharedFileRefused(
      "This conversation has no folder a file can be shared from.",
    );

  /*
   * The real path of the request, not of the string. `realpath` follows every symlink on the way,
   * which is what makes a link planted in the workspace unable to name a file outside it.
   */
  const resolved = await realpath(requested).catch(() => null);
  if (!resolved)
    throw new SharedFileRefused(
      `There is no file at '${displayNameOf(requested)}'.`,
    );

  const allowed = roots.some((root) => isInside(root, resolved));
  if (!allowed)
    throw new SharedFileRefused(
      `'${displayNameOf(requested)}' is outside the folder this conversation may share from.`,
    );

  /*
   * THE FOLDER IS NECESSARY AND NOT SUFFICIENT. A profile's working folder is also where its `.env`
   * and its `config.yaml` live, so being inside one says nothing about whether the file is the
   * person's to see. This is the check the first version of F1 lacked, and the reason a run could
   * have delivered its own model key.
   */
  if (isRefusedPath(resolved))
    throw new SharedFileRefused(
      `'${displayNameOf(requested)}' is a file this conversation cannot share.`,
    );

  /*
   * THE PROFILE TREE IS THE AGENT'S OWN, AND ONLY ITS OWN. The roots above already name the three
   * folders; this second check is about a root that CONTAINS the profiles (the Hermes home was one
   * until v3, and a workspace can be pointed anywhere). Inside `<home>/profiles`, the real path has
   * to be under this run's `work` or media caches, or it is another Bot's folder or a profile secret.
   */
  const home = process.env.HERMES_PROFILES_HOME?.trim();
  if (home && isAbsolute(home)) {
    // The configured home can be a symlinked spelling of the real one (`/var` → `/private/var`
    // on macOS); `resolved` is always the real path, so the comparison uses the real home too.
    const realHome = await realpath(home).catch(() => home);
    const profiles = resolve(realHome, "profiles");
    if (resolved === profiles || resolved.startsWith(`${profiles}${sep}`)) {
      const allowedProfiles: string[] = [];
      for (const root of input.profileRoots ?? []) {
        const real = await realpath(root).catch(() => null);
        if (real) allowedProfiles.push(real);
      }
      if (!allowedProfiles.some((root) => isInside(root, resolved)))
        throw new SharedFileRefused(
          `'${displayNameOf(requested)}' is outside this Bot's working folder.`,
        );
    }
  }

  const details = await stat(resolved).catch(() => null);
  if (!details?.isFile())
    throw new SharedFileRefused(
      `'${displayNameOf(requested)}' is not a file that can be shared.`,
    );
  if (details.size > MAX_SHARED_FILE_BYTES)
    throw new SharedFileRefused(
      `'${displayNameOf(requested)}' is larger than the 50MB limit for a shared file.`,
    );

  const { readFile } = await import("node:fs/promises");
  const bytes = new Uint8Array(await readFile(resolved));
  /*
   * THE SIZE IS CHECKED AGAIN ON THE BYTES. `stat` and `readFile` are two calls, and the file can
   * grow between them — a log being written to, or a Bot writing its own output. The bytes are what
   * gets stored, so the bytes are what the limit has to hold for.
   */
  if (bytes.byteLength > MAX_SHARED_FILE_BYTES)
    throw new SharedFileRefused(
      `'${displayNameOf(requested)}' is larger than the 50MB limit for a shared file.`,
    );
  return { name: displayNameOf(resolved), bytes, size: bytes.byteLength };
}

/** The roots a run may share from, resolved and de-duplicated. */
export function shareRootsOf(
  candidates: readonly (string | null | undefined)[],
): string[] {
  const seen = new Set<string>();
  for (const candidate of candidates) {
    const trimmed = candidate?.trim();
    if (trimmed) seen.add(resolve(trimmed));
  }
  return [...seen];
}
