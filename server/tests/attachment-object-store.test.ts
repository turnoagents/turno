import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import type { AppVariables } from "../src/auth/guards";
import {
  createAttachmentRoutes,
  createChannelAttachmentRoutes,
} from "../src/channels/attachments";
import { createDatabase } from "../src/db/client";
import {
  attachments,
  channelMemberships,
  channels,
  fileDeletions,
  users,
} from "../src/db/schema";
import { MemoryBlobStore } from "../src/files/blob-store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const databaseUrl = testDatabaseUrl();
const database = createDatabase(databaseUrl, TEST_POOL);
const prefix = `attachment-object-${randomUUID()}`;
const channelIds: string[] = [];
const userIds: string[] = [];
const storageKeys: string[] = [];

afterEach(async () => {
  for (const id of channelIds.splice(0)) {
    await database.delete(channels).where(eq(channels.id, id));
  }
  for (const id of userIds.splice(0)) {
    await database.delete(users).where(eq(users.id, id));
  }
  for (const key of storageKeys.splice(0)) {
    await database
      .delete(fileDeletions)
      .where(eq(fileDeletions.storageKey, key));
  }
});

afterAll(async () => {
  await database.$client.close();
});

function actor(
  actorId: string,
): MiddlewareHandler<{ Variables: AppVariables }> {
  return async (context, next) => {
    context.set("actor", {
      id: actorId,
      email: `${actorId}@example.test`,
      role: "user",
    });
    await next();
  };
}

async function harness() {
  const userId = `${prefix}-user-${randomUUID()}`;
  await database
    .insert(users)
    .values({ id: userId, email: `${userId}@example.test` });
  userIds.push(userId);

  const channelId = `${prefix}-channel-${randomUUID()}`;
  await database.insert(channels).values({
    id: channelId,
    name: "Object Store Test Channel",
    description: "Attachment object storage.",
  });
  channelIds.push(channelId);
  await database.insert(channelMemberships).values({ channelId, userId });

  const requireUser = actor(userId);
  const store = new MemoryBlobStore();
  const uploads = new Hono<{ Variables: AppVariables }>();
  uploads.route(
    "/",
    createChannelAttachmentRoutes(database, requireUser, { store }),
  );
  const fetches = new Hono<{ Variables: AppVariables }>();
  fetches.route("/", createAttachmentRoutes(database, requireUser, { store }));
  return { userId, channelId, store, uploads, fetches };
}

const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0xfe, 0x0d, 0x0d,
  0x0a, 0x7f, 0x80, 0x00, 0x01,
]);

describe("attachments with an object store", () => {
  test("the upload writes the object, the row points at it, and the fetch returns the bytes", async () => {
    const { channelId, store, uploads, fetches } = await harness();
    const body = new FormData();
    body.set("file", new File([PNG], "object.png", { type: "image/png" }));
    body.set("uploadGroup", randomUUID());

    const uploaded = await uploads.request(
      `http://test/${channelId}/attachments`,
      { method: "POST", body },
    );
    expect(uploaded.status).toBe(201);
    const created = (await uploaded.json()) as {
      id: string;
      sizeBytes: number;
    };
    expect(created.sizeBytes).toBe(PNG.length);

    const [row] = await database
      .select()
      .from(attachments)
      .where(eq(attachments.id, created.id));
    expect(row.storage).toBe("s3");
    expect(row.bytes).toBeNull();
    expect(row.storageKey).toBe(`attachments/${created.id}`);
    storageKeys.push(row.storageKey as string);
    expect(store.peek(row.storageKey as string)).toEqual(new Uint8Array(PNG));

    const served = await fetches.request(`http://test/${created.id}`);
    expect(served.status).toBe(200);
    expect(Buffer.from(await served.arrayBuffer())).toEqual(PNG);
    expect(served.headers.get("content-type")).toBe("image/png");
  });

  test("a file one byte over 100 MB is refused before anything is stored", async () => {
    const { channelId, store, uploads } = await harness();
    const huge = Buffer.alloc(100 * 1024 * 1024 + 1, 0x20);
    Buffer.from("%PDF-1.7\n").copy(huge);
    const body = new FormData();
    body.set("file", new File([huge], "huge.pdf", { type: "application/pdf" }));
    body.set("uploadGroup", randomUUID());

    const uploaded = await uploads.request(
      `http://test/${channelId}/attachments`,
      { method: "POST", body },
    );
    expect(uploaded.status).toBe(413);
    expect(((await uploaded.json()) as { error: string }).error).toContain(
      "100MB",
    );
    expect(store.peek("attachments/anything")).toBeUndefined();
    const rows = await database
      .select({ id: attachments.id })
      .from(attachments)
      .where(eq(attachments.channelId, channelId));
    expect(rows).toHaveLength(0);
  });

  test("a bucket that refuses the put leaves no row behind", async () => {
    const { channelId, store, uploads } = await harness();
    store.failOn = "put";
    const body = new FormData();
    body.set("file", new File([PNG], "object.png", { type: "image/png" }));
    body.set("uploadGroup", randomUUID());

    const uploaded = await uploads.request(
      `http://test/${channelId}/attachments`,
      { method: "POST", body },
    );
    expect(uploaded.status).toBe(503);
    const rows = await database
      .select({ id: attachments.id })
      .from(attachments)
      .where(eq(attachments.channelId, channelId));
    expect(rows).toHaveLength(0);
  });

  test("withdrawing a draft queues the object for deletion", async () => {
    const { channelId, uploads, store } = await harness();
    const body = new FormData();
    body.set("file", new File([PNG], "object.png", { type: "image/png" }));
    body.set("uploadGroup", randomUUID());
    const uploaded = await uploads.request(
      `http://test/${channelId}/attachments`,
      { method: "POST", body },
    );
    const created = (await uploaded.json()) as { id: string };

    // The withdrawal route lives on the attachment router; a fresh request as the uploader.
    const { userId } = await (async () => {
      const [membership] = await database
        .select({ userId: channelMemberships.userId })
        .from(channelMemberships)
        .where(eq(channelMemberships.channelId, channelId));
      return { userId: membership.userId };
    })();
    const withdraw = new Hono<{ Variables: AppVariables }>();
    withdraw.route(
      "/",
      createAttachmentRoutes(database, actor(userId), { store }),
    );
    const removed = await withdraw.request(`http://test/${created.id}`, {
      method: "DELETE",
    });
    expect(removed.status).toBe(204);

    const queued = await database
      .select({ storageKey: fileDeletions.storageKey })
      .from(fileDeletions)
      .where(eq(fileDeletions.storageKey, `attachments/${created.id}`));
    expect(queued).toHaveLength(1);
  });
});
