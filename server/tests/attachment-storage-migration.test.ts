import { describe, expect, test } from "bun:test";
import { MemoryBlobStore } from "../src/files/blob-store";
import {
  type DeletionQueue,
  sweepQueuedDeletions,
} from "../src/files/file-deletions";
import {
  type MigrationDirection,
  type MigrationPort,
  type MigrationRow,
  migrateAttachmentStorage,
} from "../src/files/storage-migration";

const ID = "22222222-2222-4222-8222-222222222222";
const BYTES = Buffer.from("os mesmos bytes, antes e depois");

function fakePort(initial: MigrationRow[]) {
  const rows = new Map(initial.map((row) => [row.id, { ...row }]));
  const port: MigrationPort = {
    async list(direction: MigrationDirection, limit: number) {
      const source = direction === "s3" ? "postgres" : "s3";
      return [...rows.values()]
        .filter((row) => row.storage === source)
        .slice(0, limit)
        .map((row) => ({ ...row }));
    },
    async moveToObject(id, storageKey) {
      const row = rows.get(id);
      if (row?.storage !== "postgres") return false;
      rows.set(id, { ...row, storage: "s3", storageKey, bytes: null });
      return true;
    },
    async moveToPostgres(id, bytes) {
      const row = rows.get(id);
      if (row?.storage !== "s3") return false;
      rows.set(id, { ...row, storage: "postgres", storageKey: null, bytes });
      return true;
    },
  };
  return { port, rows };
}

describe("moving attachments to an object store and back", () => {
  test("ida: bytes leave the row for the bucket, unchanged", async () => {
    const store = new MemoryBlobStore();
    const { port, rows } = fakePort([
      {
        id: ID,
        storage: "postgres",
        storageKey: null,
        bytes: BYTES,
      },
    ]);

    const result = await migrateAttachmentStorage({
      direction: "s3",
      port,
      store,
      batchSize: 10,
    });

    expect(result).toMatchObject({ scanned: 1, moved: 1, dryRun: false });
    const row = rows.get(ID);
    expect(row?.storage).toBe("s3");
    expect(row?.bytes).toBeNull();
    expect(row?.storageKey).toBe(`attachments/${ID}`);
    expect(store.peek(`attachments/${ID}`)).toEqual(new Uint8Array(BYTES));
  });

  test("volta: bytes come back from the bucket and the object is removed", async () => {
    const store = new MemoryBlobStore();
    await store.put(`attachments/${ID}`, BYTES);
    const { port, rows } = fakePort([
      {
        id: ID,
        storage: "s3",
        storageKey: `attachments/${ID}`,
        bytes: null,
      },
    ]);

    const result = await migrateAttachmentStorage({
      direction: "postgres",
      port,
      store,
      batchSize: 10,
    });

    expect(result).toMatchObject({ scanned: 1, moved: 1 });
    const row = rows.get(ID);
    expect(row?.storage).toBe("postgres");
    expect(row?.storageKey).toBeNull();
    expect(Buffer.from(row?.bytes ?? [])).toEqual(BYTES);
    expect(store.peek(`attachments/${ID}`)).toBeUndefined();
  });

  test("a bucket failure leaves the row where it was", async () => {
    const store = new MemoryBlobStore();
    store.failOn = "put";
    const { port, rows } = fakePort([
      { id: ID, storage: "postgres", storageKey: null, bytes: BYTES },
    ]);

    await expect(
      migrateAttachmentStorage({ direction: "s3", port, store }),
    ).rejects.toThrow("object store is unavailable");
    expect(rows.get(ID)?.storage).toBe("postgres");
    expect(rows.get(ID)?.bytes).toEqual(BYTES);
  });

  test("dry run counts what would move and touches nothing", async () => {
    const store = new MemoryBlobStore();
    const { port, rows } = fakePort([
      { id: ID, storage: "postgres", storageKey: null, bytes: BYTES },
    ]);

    const result = await migrateAttachmentStorage({
      direction: "s3",
      port,
      store,
      dryRun: true,
    });

    expect(result).toMatchObject({ scanned: 1, moved: 0, dryRun: true });
    expect(rows.get(ID)?.storage).toBe("postgres");
    expect(store.peek(`attachments/${ID}`)).toBeUndefined();
  });
});

describe("the deletion queue", () => {
  test("removes the object and marks the row only after the driver confirms", async () => {
    const store = new MemoryBlobStore();
    await store.put("attachments/old", BYTES);
    const pending = [{ id: "d1", storageKey: "attachments/old" }];
    const marked: string[] = [];
    const queue: DeletionQueue = {
      async claim(limit) {
        return pending.slice(0, limit);
      },
      async markDeleted(id) {
        marked.push(id);
        pending.splice(
          pending.findIndex((row) => row.id === id),
          1,
        );
      },
    };

    expect(await sweepQueuedDeletions({ queue, store, batchSize: 10 })).toBe(1);
    expect(marked).toEqual(["d1"]);
    expect(store.peek("attachments/old")).toBeUndefined();
  });

  test("a failing bucket leaves the row pending for the next sweep", async () => {
    const store = new MemoryBlobStore();
    store.failOn = "delete";
    const marked: string[] = [];
    const queue: DeletionQueue = {
      async claim(limit) {
        return [{ id: "d1", storageKey: "attachments/old" }].slice(0, limit);
      },
      async markDeleted(id) {
        marked.push(id);
      },
    };

    await expect(
      sweepQueuedDeletions({ queue, store, batchSize: 10 }),
    ).rejects.toThrow("object store is unavailable");
    expect(marked).toEqual([]);
  });
});
