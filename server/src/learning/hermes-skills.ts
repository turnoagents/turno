/**
 * Skills a Hermes profile creates on its own, held until the person approves them.
 *
 * The Hermes runtime writes a new skill straight into `<profile>/skills`, which is the folder it
 * loads from, so an unapproved skill would be used on the very next run. This module moves every
 * skill that is new, or whose content changed since it was approved, out of that folder into
 * `<profile>/skills-pending`, where the Hermes does not look, and records what the person was shown.
 * Approving moves it back exactly as it was shown; rejecting deletes it.
 *
 * A skill is identified by its folder under `skills/`, one or two levels deep (`name` or
 * `category/name`), the same depth the Hermes reads. Its identity is a hash of every file in it, so
 * an edit made by the agent counts as a new skill and waits for approval again.
 *
 * Nothing here runs the skill. Its text is data for the person to read.
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import {
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";

export const SKILLS_DIR = "skills";
export const PENDING_DIR = "skills-pending";
const MANIFEST = "openbot-skills.json";

/** A skill key is `name` or `category/name`, each a plain folder name. Nothing else reaches disk. */
const SEGMENT = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

export type SkillSuggestion = {
  /** `name` or `category/name`: the same key the approval routes use. */
  key: string;
  /** Hash of the files the person was shown; approval must match it. */
  hash: string;
  /** The skill's SKILL.md, shown to the person. Untrusted text: display it, never run it. */
  body: string;
};

type Manifest = {
  version: 1;
  /** Skills in `skills/` that were approved, by key, with the hash approved. */
  approved: Record<string, string>;
  /** Skills in `skills-pending/`, by key, with the hash the person will be shown. */
  pending: Record<string, string>;
};

/** Serialises work on one profile, so a scan and a decision never interleave. */
const locks = new Map<string, Promise<unknown>>();
function exclusive<T>(profileDir: string, work: () => Promise<T>): Promise<T> {
  const previous = locks.get(profileDir) ?? Promise.resolve();
  const next = previous.catch(() => {}).then(work);
  locks.set(profileDir, next);
  return next;
}

export function isSkillKey(key: string): boolean {
  const parts = key.split("/");
  return (
    (parts.length === 1 || parts.length === 2) &&
    parts.every((part) => SEGMENT.test(part))
  );
}

function assertKey(key: string): void {
  if (!isSkillKey(key)) throw new SkillError("That skill name is not valid.");
}

export class SkillError extends Error {}

async function readManifest(profileDir: string): Promise<Manifest | null> {
  const path = join(profileDir, MANIFEST);
  if (!existsSync(path)) return null;
  const parsed = JSON.parse(await readFile(path, "utf8")) as Manifest;
  if (parsed.version !== 1)
    throw new SkillError("The skills record has an unknown version.");
  return parsed;
}

async function writeManifest(
  profileDir: string,
  manifest: Manifest,
): Promise<void> {
  await mkdir(profileDir, { recursive: true });
  await writeFile(
    join(profileDir, MANIFEST),
    JSON.stringify(manifest, null, 2),
    { mode: 0o600 },
  );
}

/** Skill folders under a root: a folder holding SKILL.md, at one or two levels. */
async function skillKeys(root: string): Promise<string[]> {
  if (!existsSync(root)) return [];
  const keys: string[] = [];
  const isSkill = (dir: string) => existsSync(join(dir, "SKILL.md"));
  for (const first of await readdir(root, { withFileTypes: true })) {
    if (!first.isDirectory() || !SEGMENT.test(first.name)) continue;
    const firstPath = join(root, first.name);
    if (isSkill(firstPath)) {
      keys.push(first.name);
      continue;
    }
    for (const second of await readdir(firstPath, { withFileTypes: true })) {
      if (!second.isDirectory() || !SEGMENT.test(second.name)) continue;
      if (isSkill(join(firstPath, second.name)))
        keys.push(`${first.name}/${second.name}`);
    }
  }
  return keys.sort();
}

/**
 * The skill names the Hermes itself seeded from its bundle, from `skills/.bundled_manifest` (one
 * `name:hash` line each). Those are the runtime's own skills, not the agent's, so they are trusted.
 * Known gap: an agent that overwrites a bundled skill keeps its name and is trusted with it.
 */
async function bundledNames(profileDir: string): Promise<Set<string>> {
  const path = join(profileDir, SKILLS_DIR, ".bundled_manifest");
  if (!existsSync(path)) return new Set();
  const lines = (await readFile(path, "utf8")).split(/\r?\n/);
  return new Set(
    lines.map((line) => (line.split(":")[0] ?? "").trim()).filter(Boolean),
  );
}

/** A hash over every file in the skill's folder, names and contents, in a fixed order. */
async function hashSkill(dir: string): Promise<string> {
  const hash = createHash("sha256");
  const walk = async (current: string, relative: string): Promise<void> => {
    for (const entry of (await readdir(current, { withFileTypes: true })).sort(
      (a, b) => a.name.localeCompare(b.name),
    )) {
      const path = join(current, entry.name);
      const rel = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(path, rel);
      else if (entry.isFile()) {
        hash.update(`${rel}\0`);
        hash.update(await readFile(path));
        hash.update("\0");
      }
    }
  };
  await walk(dir, "");
  return hash.digest("hex");
}

/** The first time a profile is seen, the skills already in it are taken as approved. */
async function loadManifest(profileDir: string): Promise<Manifest> {
  const existing = await readManifest(profileDir);
  if (existing) return existing;
  const approved: Record<string, string> = {};
  for (const key of await skillKeys(join(profileDir, SKILLS_DIR)))
    approved[key] = await hashSkill(
      join(profileDir, SKILLS_DIR, ...key.split("/")),
    );
  const manifest: Manifest = { version: 1, approved, pending: {} };
  await writeManifest(profileDir, manifest);
  return manifest;
}

/**
 * Records the profile's skills as they are now, before any run. Call it when the profile is written:
 * a skill made before this record exists is taken as approved, so the record must come first.
 */
export function initSkillRecord(profileDir: string): Promise<void> {
  return exclusive(profileDir, async () => {
    await loadManifest(profileDir);
  });
}

/**
 * Called at the end of each run. Moves every skill that is new or changed out of the folder the
 * Hermes loads, and returns the suggestions to show. Idempotent: a skill already pending stays put.
 */
export function quarantineNewSkills(
  profileDir: string,
): Promise<SkillSuggestion[]> {
  return exclusive(profileDir, async () => {
    const manifest = await loadManifest(profileDir);
    const bundled = await bundledNames(profileDir);
    for (const key of await skillKeys(join(profileDir, SKILLS_DIR))) {
      const from = join(profileDir, SKILLS_DIR, ...key.split("/"));
      const hash = await hashSkill(from);
      if (manifest.approved[key] === hash) continue;
      if (bundled.has(key.split("/").at(-1) ?? "")) {
        // Seeded by the Hermes itself: not the agent's to hold back.
        manifest.approved[key] = hash;
        delete manifest.pending[key];
        continue;
      }
      const to = join(profileDir, PENDING_DIR, ...key.split("/"));
      await mkdir(join(to, ".."), { recursive: true });
      await rm(to, { recursive: true, force: true });
      await rename(from, to);
      manifest.pending[key] = hash;
      delete manifest.approved[key];
    }
    await writeManifest(profileDir, manifest);
    return listPending(profileDir, manifest);
  });
}

async function listPending(
  profileDir: string,
  manifest: Manifest,
): Promise<SkillSuggestion[]> {
  const out: SkillSuggestion[] = [];
  for (const [key, hash] of Object.entries(manifest.pending).sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    const body = await readFile(
      join(profileDir, PENDING_DIR, ...key.split("/"), "SKILL.md"),
      "utf8",
    ).catch(() => "");
    out.push({ key, hash, body });
  }
  return out;
}

export function listSkillSuggestions(
  profileDir: string,
): Promise<SkillSuggestion[]> {
  return exclusive(profileDir, async () => {
    const manifest = await loadManifest(profileDir);
    return listPending(profileDir, manifest);
  });
}

/** Puts the approved skill back where the Hermes loads it, if it is still what was shown. */
export async function approveSkill(
  profileDir: string,
  key: string,
  shownHash: string,
): Promise<void> {
  assertKey(key);
  return exclusive(profileDir, async () => {
    const manifest = await loadManifest(profileDir);
    const pendingHash = manifest.pending[key];
    if (!pendingHash)
      throw new SkillError("That skill is not waiting for approval.");
    if (
      pendingHash !== shownHash ||
      shownHash !==
        (await hashSkill(join(profileDir, PENDING_DIR, ...key.split("/"))))
    )
      throw new SkillError(
        "That skill changed after it was shown. Review it again.",
      );
    const from = join(profileDir, PENDING_DIR, ...key.split("/"));
    const to = join(profileDir, SKILLS_DIR, ...key.split("/"));
    await mkdir(join(to, ".."), { recursive: true });
    await rm(to, { recursive: true, force: true });
    await rename(from, to);
    manifest.approved[key] = pendingHash;
    delete manifest.pending[key];
    await writeManifest(profileDir, manifest);
  });
}

/** Deletes a suggested skill. It is not kept, so the Hermes cannot load it. */
export async function rejectSkill(
  profileDir: string,
  key: string,
): Promise<void> {
  assertKey(key);
  return exclusive(profileDir, async () => {
    const manifest = await loadManifest(profileDir);
    if (!manifest.pending[key])
      throw new SkillError("That skill is not waiting for approval.");
    await rm(join(profileDir, PENDING_DIR, ...key.split("/")), {
      recursive: true,
      force: true,
    });
    delete manifest.pending[key];
    await writeManifest(profileDir, manifest);
  });
}
