import { HostAccessRefusedError } from "./broker";
import type { HostAccessGrant } from "./schema";

/**
 * Where an absolute path is allowed, and what the desktop is told (#206).
 *
 * A GRANT IS A FOLDER, NOT A STRING PREFIX. `/Users/me/project2` is not inside
 * `/Users/me/project`, and a normalised comparison makes that true for `/` and `\`, for a
 * trailing slash, and for Windows' case-insensitive paths. The desktop still canonicalises the
 * final relative path and checks it against the same root; this is the server's first gate, so a
 * path outside every grant never reaches the desktop.
 */
export type HostPathGrant = Pick<HostAccessGrant, "id" | "root" | "revoked">;

export type ResolvedHostPath = {
  /** The grant the path belongs to. */
  grantId: string;
  /** The path inside it, always with `/` separators. Empty means the grant root itself. */
  relativePath: string;
};

const WINDOWS_DRIVE = /^[A-Za-z]:\//;
const UNC_START = /^\/\/[^/]/;

function refuse(message: string): never {
  throw new HostAccessRefusedError(message);
}

function normalizedPath(value: string): string {
  const slashes = value.replace(/\\/g, "/");
  if (slashes.length > 1 && slashes.endsWith("/"))
    return slashes.replace(/\/+$/, "");
  return slashes;
}

function windowsPath(value: string): boolean {
  const path = normalizedPath(value);
  return WINDOWS_DRIVE.test(path) || UNC_START.test(path);
}

function comparable(value: string, windows: boolean): string {
  const path = normalizedPath(value);
  return windows ? path.toLowerCase() : path;
}

function hasTraversal(value: string): boolean {
  return value.split("/").some((segment) => segment === "..");
}

function absolute(value: string): boolean {
  const path = normalizedPath(value);
  return path.startsWith("/") || WINDOWS_DRIVE.test(path);
}

/** Whether `candidate` is the root itself or a child, not a sibling with a shared prefix. */
function inside(root: string, candidate: string): boolean {
  const windows = windowsPath(root);
  const base = comparable(root, windows);
  const path = comparable(candidate, windows);
  if (base === "/") return path.startsWith("/");
  return path === base || path.startsWith(`${base}/`);
}

/** The path inside the root, from the original path so its casing is preserved. */
function relativeTo(root: string, candidate: string): string {
  const normalizedRoot = normalizedPath(root);
  const normalizedCandidate = normalizedPath(candidate);
  if (normalizedRoot === "/") return normalizedCandidate.slice(1) || ".";
  const rest = normalizedCandidate.slice(normalizedRoot.length);
  return rest.replace(/^\/+/, "") || ".";
}

function activeRoots(grants: readonly HostPathGrant[]): (HostPathGrant & {
  root: string;
})[] {
  return grants.filter(
    (grant): grant is HostPathGrant & { root: string } =>
      !grant.revoked && typeof grant.root === "string" && grant.root.length > 0,
  );
}

/**
 * Resolve one path the model named to a grant and a relative path.
 *
 * `grantId` wins when it is given: a path inside another grant is refused rather than silently
 * switched, because the model is then talking about a different folder than the one it named.
 * Without it, an absolute path is matched against every grant for the actor and Bot, longest root
 * first; a relative path needs exactly one grant to be unambiguous.
 */
export function resolveHostPath(input: {
  grants: readonly HostPathGrant[];
  path?: string;
  grantId?: string;
  /** A list with no path means the grant root; a read with no path is a mistake. */
  required?: boolean;
  /** What an empty path means when it is allowed, such as "." for a listing. */
  defaultPath?: string;
}): ResolvedHostPath {
  const raw = (input.path ?? input.defaultPath ?? "").trim();
  if (raw.includes("\u0000")) refuse("That path is not valid.");

  if (input.grantId) {
    const grant = input.grants.find(
      (candidate) => candidate.id === input.grantId && !candidate.revoked,
    );
    if (!grant) refuse("That folder is no longer available.");
    if (!raw) {
      if (input.required) refuse("A path is required.");
      return { grantId: grant.id, relativePath: input.defaultPath ?? "." };
    }
    if (absolute(raw)) {
      if (!grant.root)
        refuse(
          "This folder was approved by an older desktop, which did not send its path. Use a path relative to the folder.",
        );
      if (hasTraversal(raw) || !inside(grant.root, raw))
        refuse(
          "That path is outside the folder this person approved for this Bot.",
        );
      return { grantId: grant.id, relativePath: relativeTo(grant.root, raw) };
    }
    if (hasTraversal(raw))
      refuse("A path cannot traverse upward inside an approved folder.");
    return { grantId: grant.id, relativePath: raw };
  }

  if (absolute(raw)) {
    if (hasTraversal(raw))
      refuse("A path cannot traverse upward inside an approved folder.");
    const matches = activeRoots(input.grants)
      .filter((grant) => inside(grant.root, raw))
      .sort(
        (left, right) =>
          normalizedPath(right.root).length - normalizedPath(left.root).length,
      );
    const grant = matches[0];
    if (!grant)
      refuse(
        "That path is outside the folders this person approved for this Bot. Call host_list_folders to see the approved paths.",
      );
    return { grantId: grant.id, relativePath: relativeTo(grant.root, raw) };
  }

  const active = input.grants.filter((grant) => !grant.revoked);
  if (!raw && !input.required && active.length === 1) {
    const only = active[0];
    if (only)
      return {
        grantId: only.id,
        relativePath: input.defaultPath ?? ".",
      };
  }

  if (active.length === 1) {
    const only = active[0];
    if (!only) refuse("That folder is no longer available.");
    if (hasTraversal(raw))
      refuse("A path cannot traverse upward inside an approved folder.");
    return { grantId: only.id, relativePath: raw || "." };
  }
  refuse(
    "Choose an approved folder first: call host_list_folders, then pass its grantId or its path.",
  );
}
