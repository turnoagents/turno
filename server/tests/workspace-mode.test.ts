import { describe, expect, test } from "bun:test";
import type { Database } from "../src/db/client";
import { createWorkspaceModeStore } from "../src/workspace-mode";

function database() {
  let row: { value: unknown } | undefined;
  const db = {
    transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(db),
    execute: async () => undefined,
    select: () => ({ from: () => ({ where: async () => (row ? [row] : []) }) }),
    insert: () => ({
      values: (record: { value: unknown }) => ({
        onConflictDoUpdate: async () => {
          row = { value: record.value };
        },
      }),
    }),
  } as unknown as Database;
  return {
    db,
    corrupt: (value: unknown) => {
      row = { value };
    },
  };
}

describe("workspace mode persistence", () => {
  test("preserves existing team installs and sees changes across store instances", async () => {
    const { db } = database();
    const first = createWorkspaceModeStore(db, "team");
    const second = createWorkspaceModeStore(db, "team");
    expect(await first.get()).toBe("company");
    await first.set("solo", "admin");
    expect(await second.get()).toBe("solo");
    await second.set("company", "admin");
    expect(await first.get()).toBe("company");
  });

  test("personal desktop stays personal and does not overwrite the setting", async () => {
    const { db } = database();
    const team = createWorkspaceModeStore(db, "team");
    const personal = createWorkspaceModeStore(db, "personal");
    await personal.set("solo", "admin");
    await expect(personal.set("company", "admin")).rejects.toThrow();
    expect(await personal.get()).toBe("solo");
    expect(await team.get()).toBe("company");
  });

  test("a corrupted setting fails rather than silently enabling company features", async () => {
    const { db, corrupt } = database();
    corrupt({ value: "unexpected" });
    await expect(createWorkspaceModeStore(db, "team").get()).rejects.toThrow();
  });
});
