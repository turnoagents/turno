import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import type { AppVariables } from "../src/auth/guards";
import { createDatabase } from "../src/db/client";
import {
  attachments,
  channelMemberships,
  channels,
  users,
} from "../src/db/schema";
import { deliverFile } from "../src/files/deliver";
import { createDeliveredFileRoutes } from "../src/files/routes";
import { TEST_POOL, testDatabaseUrlFrom } from "./support/database";

/*
 * F1's server half, against a real database.
 *
 * The security line the brief asks for is here: a member of the channel reads the file, and somebody
 * who is not gets 404 — the same answer as a file that does not exist, so the route cannot be used
 * to learn which ids exist.
 */

const configured = process.env.TEST_DATABASE_URL?.trim();
const db = configured ? describe : describe.skip;
const suite = randomUUID().slice(0, 8);

function actorMiddleware(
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

db("a file a Bot delivers", () => {
  let database: ReturnType<typeof createDatabase>;
  let channelId = "";
  let memberId = "";
  let strangerId = "";
  const madeUsers: string[] = [];

  beforeAll(async () => {
    database = createDatabase(testDatabaseUrlFrom(process.env), TEST_POOL);
    memberId = `f1-member-${suite}`;
    strangerId = `f1-stranger-${suite}`;
    madeUsers.push(memberId, strangerId);
    await database.insert(users).values([
      { id: memberId, email: `${memberId}@example.test` },
      { id: strangerId, email: `${strangerId}@example.test` },
    ]);
    channelId = `f1-channel-${suite}`;
    await database.insert(channels).values({
      id: channelId,
      name: "F1 delivery",
      description: "Files a Bot delivered.",
    });
    await database
      .insert(channelMemberships)
      .values({ channelId, userId: memberId });
  });

  afterAll(async () => {
    await database
      .delete(attachments)
      .where(eq(attachments.channelId, channelId));
    await database.delete(channels).where(eq(channels.id, channelId));
    await database.delete(users).where(inArray(users.id, madeUsers));
    await database.$client.close();
  });

  const appFor = (actorId: string) => {
    const app = new Hono<{ Variables: AppVariables }>();
    app.route(
      "/",
      createDeliveredFileRoutes(database, actorMiddleware(actorId)),
    );
    return app;
  };

  test("a delivered file can be read by a member and downloaded as an attachment", async () => {
    const delivered = await deliverFile({
      database,
      channelId,
      ownerUserId: memberId,
      name: "report.pdf",
      bytes: new TextEncoder().encode("%PDF-1.4 hello"),
    });
    expect(delivered.kind).toBe("pdf");
    const [row] = await database
      .select({ sha256: attachments.sha256, kind: attachments.kind })
      .from(attachments)
      .where(eq(attachments.id, delivered.id));
    expect(row?.sha256).toBe(
      createHash("sha256")
        .update(new TextEncoder().encode("%PDF-1.4 hello"))
        .digest("hex"),
    );
    expect(row?.kind).toBe("pdf");

    const response = await appFor(memberId).request(
      `/${channelId}/files/${delivered.id}`,
    );
    expect(response.status).toBe(200);
    // Opaque, never inline: the bytes are a Bot's output whatever their name says.
    expect(response.headers.get("Content-Type")).toBe(
      "application/octet-stream",
    );
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(response.headers.get("Content-Disposition")).toContain("report.pdf");
    expect(new TextDecoder().decode(await response.arrayBuffer())).toBe(
      "%PDF-1.4 hello",
    );
  });

  test("the preview names the kind the panel should draw", async () => {
    const delivered = await deliverFile({
      database,
      channelId,
      ownerUserId: memberId,
      name: "notes.md",
      bytes: new TextEncoder().encode("# Title\n\nBody"),
    });
    const response = await appFor(memberId).request(
      `/${channelId}/files/${delivered.id}/preview`,
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      kind: string;
      text?: string;
      name: string;
    };
    expect(body.kind).toBe("markdown");
    expect(body.name).toBe("notes.md");
    expect(body.text).toContain("# Title");
  });

  test("somebody who is not in the channel gets 404, on both routes", async () => {
    const delivered = await deliverFile({
      database,
      channelId,
      ownerUserId: memberId,
      name: "secret.txt",
      bytes: new TextEncoder().encode("only members"),
    });
    for (const path of [
      `/${channelId}/files/${delivered.id}`,
      `/${channelId}/files/${delivered.id}/preview`,
    ]) {
      const response = await appFor(strangerId).request(path);
      expect(response.status).toBe(404);
    }
  });

  test("a file id from another channel is 404 even for a member of both", async () => {
    /*
     * The pair has to match. A client showing one conversation must not be able to read a file out
     * of another by swapping the id, which is what the channel in the path is for.
     */
    const delivered = await deliverFile({
      database,
      channelId,
      ownerUserId: memberId,
      name: "here.txt",
      bytes: new TextEncoder().encode("here"),
    });
    const other = `f1-other-${suite}`;
    await database.insert(channels).values({
      id: other,
      name: "Another",
      description: "Another channel.",
    });
    await database
      .insert(channelMemberships)
      .values({ channelId: other, userId: memberId });
    try {
      const response = await appFor(memberId).request(
        `/${other}/files/${delivered.id}`,
      );
      expect(response.status).toBe(404);
    } finally {
      await database
        .delete(channelMemberships)
        .where(eq(channelMemberships.channelId, other));
      await database.delete(channels).where(eq(channels.id, other));
    }
  });

  test("a text that is not uuid-shaped is 404, not a 500", async () => {
    const response = await appFor(memberId).request(
      `/${channelId}/files/not-a-uuid`,
    );
    expect(response.status).toBe(404);
  });

  test("a delivered file is attached at birth, so the sweeper will not reclaim it", async () => {
    const delivered = await deliverFile({
      database,
      channelId,
      ownerUserId: memberId,
      name: "kept.txt",
      bytes: new TextEncoder().encode("kept"),
    });
    const [row] = await database
      .select({ attachedAt: attachments.attachedAt })
      .from(attachments)
      .where(eq(attachments.id, delivered.id));
    expect(row?.attachedAt).not.toBeNull();
  });
});
