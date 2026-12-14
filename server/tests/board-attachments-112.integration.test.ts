import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import type { MiddlewareHandler } from "hono";
import type { AppVariables } from "../src/auth/guards";
import { createBoardRoutes } from "../src/board/routes";
import { createBoardStore } from "../src/board/store";
import { createDatabase } from "../src/db/client";
import {
  agents,
  attachments,
  boardItemAttachments,
  boardItems,
  botTasks,
  channels,
  fileDeletions,
  users,
} from "../src/db/schema";
import type { BlobStore } from "../src/files/blob-store";

const DATABASE_URL = process.env.TEST_DATABASE_URL;

describe.skipIf(!DATABASE_URL)(
  "Files on a card's comments (112) with a real database and a bucket",
  () => {
    const db = createDatabase(DATABASE_URL!);
    const alice = `u-alice-${randomUUID()}`;
    const bob = `u-bob-${randomUUID()}`;
    const botId = `bot-${randomUUID()}`;
    const channelId = `ch-${randomUUID()}`;
    const taskId = `task-${randomUUID()}`;
    const objects = new Map<string, Uint8Array>();
    const sent: Array<readonly { id: string; name: string }[] | undefined> = [];
    const bucket: BlobStore = {
      kind: "s3",
      put: async (key, bytes) => void objects.set(key, bytes),
      get: async (key) => {
        const bytes = objects.get(key);
        if (!bytes) return null;
        return {
          size: bytes.byteLength,
          stream: new Blob([new Uint8Array(bytes)]).stream(),
        };
      },
      head: async (key) => {
        const bytes = objects.get(key);
        return bytes ? { size: bytes.byteLength } : null;
      },
      delete: async (key) => void objects.delete(key),
    };
    const store = createBoardStore(
      db,
      {
        list: async () => [
          {
            id: taskId,
            channelId,
            agentId: botId,
            title: "Report",
            status: "ready_for_review",
            origin: "board",
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            resolvedAt: null,
          },
        ],
        resolve: async () => {},
        reopen: async () => {},
        create: async () => null,
      } as never,
      {
        blobStore: bucket,
        queueFollowUp: async (_owner, _task, _request, _text, files) => {
          sent.push(files);
          return true;
        },
      },
    );
    const as = (userId: string) => {
      const requireUser: MiddlewareHandler<{
        Variables: AppVariables;
      }> = async (c, next) => {
        c.set("actor", { id: userId, role: "user" } as never);
        await next();
      };
      return createBoardRoutes(
        store,
        {} as never,
        requireUser,
        async () => false,
      );
    };
    let itemId = "";
    const upload = async (userId: string, name: string, text = "Q3: 42") => {
      const form = new FormData();
      form.append("file", new File([text], name, { type: "text/plain" }));
      return as(userId).request(`/items/${itemId}/attachments`, {
        method: "POST",
        body: form,
      });
    };
    const uploaded = async (name: string) => {
      const response = await upload(alice, name);
      expect(response.status).toBe(201);
      return (
        (await response.json()) as {
          attachment: { id: string; downloadUrl: string };
        }
      ).attachment;
    };
    const post = (path: string, body: unknown) =>
      as(alice).request(`/items/${itemId}/${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });

    beforeAll(async () => {
      await db.insert(users).values([
        { id: alice, email: `${alice}@example.com`, name: "Alice" },
        { id: bob, email: `${bob}@example.com`, name: "Bob" },
      ]);
      await db.insert(agents).values({
        id: botId,
        name: "Analyst",
        type: "built_in",
        configuration: {},
      } as never);
      await db.insert(channels).values({
        id: channelId,
        name: "Task",
        description: "",
        title: "Task",
        active: true,
      } as never);
      await db.insert(botTasks).values({
        id: taskId,
        ownerUserId: alice,
        agentId: botId,
        channelId,
        title: "Report",
        origin: "board",
      } as never);
      const card = await store.create({
        ownerUserId: alice,
        title: "Report",
        status: "in_review",
        createdByKind: "person",
        createdById: alice,
      });
      itemId = card.id;
      await db
        .update(boardItems)
        .set({ taskId, status: "in_review" })
        .where(eq(boardItems.id, itemId));
    });

    afterAll(async () => {
      await db.delete(boardItems).where(eq(boardItems.id, itemId));
      await db.delete(botTasks).where(eq(botTasks.id, taskId));
      await db.delete(channels).where(eq(channels.id, channelId));
      await db.delete(agents).where(eq(agents.id, botId));
      await db.delete(users).where(inArray(users.id, [alice, bob]));
      await db.$client.end();
    });

    test("a file goes with a comment once, and only people who see the card reach it", async () => {
      expect((await upload(bob, "stranger.txt")).status).toBe(404);
      const file = await uploaded("notes.txt");
      const path = `/items/${itemId}/attachments/${file.id}`;
      expect((await as(bob).request(path)).status).toBe(404);

      const comment = await post("comments", { attachmentIds: [file.id] });
      expect(comment.status).toBe(201);
      const { event } = (await comment.json()) as {
        event: { bodyMd: string | null; attachments: { name: string }[] };
      };
      expect(event.bodyMd).toBeNull();
      expect(event.attachments.map(({ name }) => name)).toEqual(["notes.txt"]);

      const read = await as(alice).request(path);
      expect(read.status).toBe(200);
      expect(await read.text()).toBe("Q3: 42");
      expect(
        (await post("comments", { bodyMd: "Again", attachmentIds: [file.id] }))
          .status,
      ).toBe(400);
    });

    test("the agent gets a copy of its own, so deleting the conversation keeps the card's file", async () => {
      const file = await uploaded("spec.txt");
      const asked = await post("request-changes", {
        text: "Use this spec",
        attachmentIds: [file.id],
      });
      expect(asked.status).toBe(200);
      const copy = sent.at(-1)?.[0];
      expect(copy?.name).toBe("spec.txt");
      const [row] = await db
        .select({ key: attachments.storageKey, owner: attachments.uploadedBy })
        .from(attachments)
        .where(eq(attachments.id, copy!.id));
      const [own] = await db
        .select({ key: boardItemAttachments.storageKey })
        .from(boardItemAttachments)
        .where(eq(boardItemAttachments.id, file.id));
      expect(row?.owner).toBe(alice);
      expect(row?.key).not.toBe(own?.key as string);
      expect(objects.get(row?.key as string)).toEqual(
        objects.get(own?.key as string) as Uint8Array,
      );

      await db.delete(attachments).where(eq(attachments.id, copy!.id));
      const queued = await db
        .select({ key: fileDeletions.storageKey })
        .from(fileDeletions)
        .where(
          inArray(fileDeletions.storageKey, [
            row?.key as string,
            own?.key as string,
          ]),
        );
      expect(queued.map(({ key }) => key)).toEqual([row?.key as string]);
    });

    test("files nobody sent free their slots after a day and leave the bucket's queue to erase them", async () => {
      const waiting: string[] = [];
      for (let index = 0; index < 8; index += 1)
        waiting.push((await uploaded(`draft-${index}.txt`)).id);
      expect((await upload(alice, "ninth.txt")).status).toBe(409);
      await db
        .update(boardItemAttachments)
        .set({ createdAt: new Date(Date.now() - 25 * 60 * 60 * 1000) })
        .where(inArray(boardItemAttachments.id, waiting));
      expect((await upload(alice, "ninth.txt")).status).toBe(201);
      const queued = await db
        .select({ key: fileDeletions.storageKey })
        .from(fileDeletions)
        .where(
          inArray(
            fileDeletions.storageKey,
            waiting.map((id) => `attachments/${id}`),
          ),
        );
      expect(queued).toHaveLength(8);
    });

    test("only the upload route goes past the body limit", async () => {
      const body = "x".repeat(400_000);
      const response = await as(alice).request(`/items/${itemId}/comments`, {
        method: "POST",
        headers: {
          "content-type": "multipart/form-data; boundary=x",
          "content-length": String(body.length),
        },
        body,
      });
      expect(response.status).toBe(413);
    });

    test("a failed turn is told on the card in both languages, without the provider's words", async () => {
      await store.recordAgentFailure(alice, channelId, botId, "quota_exceeded");
      const activity = (await (
        await as(alice).request(`/items/${itemId}/activity`)
      ).json()) as {
        events: {
          failureReason: string | null;
          failureMessage: Record<string, string> | null;
        }[];
      };
      const failed = activity.events.filter((event) => event.failureReason);
      expect(failed).toHaveLength(1);
      expect(failed[0]?.failureReason).toBe("quota_exceeded");
      expect(failed[0]?.failureMessage).toEqual({
        "pt-BR": "A cota de uso do modelo foi atingida.",
        en: "The model usage quota was reached.",
      });
    });
  },
);
