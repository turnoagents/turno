import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  deleteMemory,
  editMemory,
  listMemories,
  MemoryError,
} from "../src/learning/hermes-memory";

let profile: string;
beforeEach(() => {
  profile = mkdtempSync(join(tmpdir(), "hermes-memory-"));
  writeFileSync(
    join(profile, "MEMORY.md"),
    "Prefere resumos curtos\n§\nCliente Acme usa Excel\n",
  );
  writeFileSync(join(profile, "USER.md"), "Ana, gerente de vendas\n");
});
afterEach(() => rmSync(profile, { recursive: true, force: true }));

describe("what the Hermes remembers, shown and editable by the person", () => {
  test("lists every entry of both files, each with an id", async () => {
    const entries = await listMemories(profile);
    expect(entries.map((e) => [e.id, e.text])).toEqual([
      ["MEMORY.md#0", "Prefere resumos curtos"],
      ["MEMORY.md#1", "Cliente Acme usa Excel"],
      ["USER.md#0", "Ana, gerente de vendas"],
    ]);
  });

  test("a missing file has no entries", async () => {
    rmSync(join(profile, "USER.md"));
    expect((await listMemories(profile)).map((e) => e.file)).toEqual([
      "MEMORY.md",
      "MEMORY.md",
    ]);
  });

  test("editing one entry rewrites only that entry, keeping the others", async () => {
    await editMemory(profile, "MEMORY.md#1", "Cliente Acme usa Google Sheets");
    expect(readFileSync(join(profile, "MEMORY.md"), "utf8")).toBe(
      "Prefere resumos curtos\n§\nCliente Acme usa Google Sheets\n",
    );
    expect(readFileSync(join(profile, "USER.md"), "utf8")).toBe(
      "Ana, gerente de vendas\n",
    );
  });

  test("deleting an entry removes it from its file", async () => {
    await deleteMemory(profile, "MEMORY.md#0");
    expect((await listMemories(profile)).map((e) => e.id)).toEqual([
      "MEMORY.md#0",
      "USER.md#0",
    ]);
  });

  test("an empty edit is refused, and so is a text that would split the entry", async () => {
    await expect(
      editMemory(profile, "USER.md#0", "   "),
    ).rejects.toBeInstanceOf(MemoryError);
    await expect(
      editMemory(profile, "USER.md#0", "a\n§\nb"),
    ).rejects.toBeInstanceOf(MemoryError);
  });

  test("an id that names no file or no entry is refused", async () => {
    await expect(deleteMemory(profile, "../etc#0")).rejects.toBeInstanceOf(
      MemoryError,
    );
    await expect(deleteMemory(profile, "USER.md#9")).rejects.toBeInstanceOf(
      MemoryError,
    );
    await expect(
      editMemory(profile, "MEMORY.md#x", "y"),
    ).rejects.toBeInstanceOf(MemoryError);
  });
});
