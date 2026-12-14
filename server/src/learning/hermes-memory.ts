/**
 * The memory a Hermes profile keeps about the person and the work: `MEMORY.md` (the agent's notes)
 * and `USER.md` (what it knows of the person). The Hermes writes both itself, entries separated by a
 * `§` line. This module reads them so the person can see, edit and delete each entry.
 *
 * Memory is internal to the deployment and shown to its person, so an edit or delete takes effect at
 * once; it does not wait for approval the way a skill does.
 */
import { existsSync } from "node:fs";
import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

export const MEMORY_FILES = ["MEMORY.md", "USER.md"] as const;
export type MemoryFile = (typeof MEMORY_FILES)[number];

/** The separator the Hermes writes between entries (`ENTRY_DELIMITER` in its memory store). */
export const ENTRY_DELIMITER = "\n§\n";

export type MemoryEntry = {
  /** `<file>#<index>`. Recomputed on every read, so it is only good for the read it came from. */
  id: string;
  file: MemoryFile;
  text: string;
};

export class MemoryError extends Error {}

function parseId(id: string): { file: MemoryFile; index: number } {
  const [file, index] = id.split("#");
  if (!MEMORY_FILES.includes(file as MemoryFile) || !/^\d+$/.test(index ?? ""))
    throw new MemoryError("That memory entry is not valid.");
  return { file: file as MemoryFile, index: Number(index) };
}

/** Entries of one file. An empty or missing file has none. */
function split(content: string): string[] {
  const trimmed = content.replace(/\s+$/, "");
  if (trimmed === "") return [];
  return trimmed
    .split(ENTRY_DELIMITER)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

export async function listMemories(profileDir: string): Promise<MemoryEntry[]> {
  const out: MemoryEntry[] = [];
  for (const file of MEMORY_FILES) {
    const path = join(profileDir, file);
    if (!existsSync(path)) continue;
    for (const [index, text] of split(await readFile(path, "utf8")).entries()) {
      out.push({ id: `${file}#${index}`, file, text });
    }
  }
  return out;
}

async function rewrite(
  profileDir: string,
  file: MemoryFile,
  entries: string[],
): Promise<void> {
  const path = join(profileDir, file);
  const body = entries.length ? `${entries.join(ENTRY_DELIMITER)}\n` : "";
  // Written beside the file and renamed over it, so a crash never leaves half a memory.
  const temp = `${path}.tmp`;
  await writeFile(temp, body, { mode: 0o600 });
  await rename(temp, path);
}

async function entriesOf(
  profileDir: string,
  file: MemoryFile,
): Promise<string[]> {
  const path = join(profileDir, file);
  return existsSync(path) ? split(await readFile(path, "utf8")) : [];
}

export async function editMemory(
  profileDir: string,
  id: string,
  text: string,
): Promise<MemoryEntry> {
  const { file, index } = parseId(id);
  const clean = text.trim();
  if (!clean)
    throw new MemoryError("A memory cannot be empty. Delete it instead.");
  if (clean.split("\n").some((line) => line.trim() === "§"))
    throw new MemoryError("A memory cannot contain the entry separator.");
  const entries = await entriesOf(profileDir, file);
  if (index >= entries.length)
    throw new MemoryError("That memory entry no longer exists.");
  entries[index] = clean;
  await rewrite(profileDir, file, entries);
  return { id, file, text: clean };
}

export async function deleteMemory(
  profileDir: string,
  id: string,
): Promise<void> {
  const { file, index } = parseId(id);
  const entries = await entriesOf(profileDir, file);
  if (index >= entries.length)
    throw new MemoryError("That memory entry no longer exists.");
  entries.splice(index, 1);
  await rewrite(profileDir, file, entries);
}
