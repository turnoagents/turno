import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { createDatabase } from "../src/db/client";
import {
  attachments,
  channelMemberships,
  channels,
  users,
} from "../src/db/schema";
import { MemoryBlobStore } from "../src/files/blob-store";
import { attachmentMigrationPort } from "../src/files/storage-migration-db";
import { migrateAttachmentStorage } from "../src/files/storage-migration";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `migration-${randomUUID()}`;
const channelIds: string[] = [];
const userIds: string[] = [];

afterEach(async () => {
  for (const id of channelIds.splice(0)) {
    await database.delete(channels).where(eq(channels.id, id));
  }
  for (const id of userIds.splice(0)) {
    await database.delete(users).where(eq(users.id, id));
  }
});

afterAll(async () => {
  await database.$client.close();
});

describe("migration against the real schema", () => {
  test("a bytea row moves to the bucket and back with the same bytes", async () => {
    const userId = `${prefix}-user`;
    await database
      .insert(users)
      .values({ id: userId, email: `${userId}@example.test` });
    userIds.push(userId);
    const channelId = `${prefix}-channel`;
    await database.insert(channels).values({
      id: channelId,
      name: "Migration Test",
      description: "Attachment storage migration.",
    });
    channelIds.push(channelId);
    await database.insert(channelMemberships).values({ channelId, userId });

    const payload = Buffer.from("bytes que atravessam a migração");
    const [row] = await database
      .insert(attachments)
      .values({
        channelId,
        uploadedBy: userId,
        name: "migration.txt",
        mimeType: "text/plain",
        sizeBytes: payload.byteLength,
        bytes: payload,
      })
      .returning({ id: attachments.id });

    const store = new MemoryBlobStore();
    const port = attachmentMigrationPort(database);

    const toObject = await migrateAttachmentStorage({
      direction: "s3",
      port,
      store,
      batchSize: 100,
    });
    expect(toObject.moved).toBeGreaterThanOrEqual(1);
    const [moved] = await database
      .select()
      .from(attachments)
      .where(eq(attachments.id, row.id));
    expect(moved.storage).toBe("s3");
    expect(moved.bytes).toBeNull();
    expect(moved.storageKey).toBe(`attachments/${row.id}`);
    expect(store.peek(`attachments/${row.id}`)).toEqual(
      new Uint8Array(payload),
    );

    const back = await migrateAttachmentStorage({
      direction: "postgres",
      port,
      store,
      batchSize: 100,
    });
    expect(back.moved).toBeGreaterThanOrEqual(1);
    const [restored] = await database
      .select()
      .from(attachments)
      .where(eq(attachments.id, row.id));
    expect(restored.storage).toBe("postgres");
    expect(restored.storageKey).toBeNull();
    expect(Buffer.from(restored.bytes ?? [])).toEqual(payload);
    expect(store.peek(`attachments/${row.id}`)).toBeUndefined();
  });
});
