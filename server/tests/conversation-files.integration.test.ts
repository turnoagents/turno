import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import type { AppVariables } from "../src/auth/guards";
import { createDatabase } from "../src/db/client";
import {
  agents,
  attachments,
  channelMemberships,
  channels,
  users,
} from "../src/db/schema";
import { createDeliveredFileRoutes } from "../src/files/routes";
import { TEST_POOL, testDatabaseUrlFrom } from "./support/database";

/*
 * The files of one conversation (#228).
 *
 * The Files tab used to list the agent computer's workspace. What it shows now is the conversation's
 * own files: the person's sent attachments and the Bot's deliveries, in one list, with who sent each.
 * The two things this holds are the ones a list like this gets wrong — a file nobody sent must not
 * appear, and somebody outside the conversation must not learn that it exists.
 */

const configured = process.env.TEST_DATABASE_URL?.trim();
const db = configured ? describe : describe.skip;
const suite = randomUUID().slice(0, 8);

db("the files of a conversation", () => {
  let database: ReturnType<typeof createDatabase>;
  let app: Hono;
  let outsiderApp: Hono;
  let personId = "";
  let outsiderId = "";
  let channelId = "";
  let otherChannelId = "";
  let agentId = "";

  const as =
    (
      id: string,
      email: string,
    ): MiddlewareHandler<{ Variables: AppVariables }> =>
    async (context, next) => {
      context.set("actor", { id, email, role: "user" });
      await next();
    };

  beforeAll(async () => {
    database = createDatabase(testDatabaseUrlFrom(process.env), TEST_POOL);
    personId = `cf-person-${suite}`;
    outsiderId = `cf-outsider-${suite}`;
    agentId = `cf-bot-${suite}`;
    await database.insert(users).values([
      { id: personId, email: `${personId}@example.test`, name: "Ana" },
      { id: outsiderId, email: `${outsiderId}@example.test`, name: "Rui" },
    ]);
    await database.insert(agents).values({
      id: agentId,
      name: "Dev-Pixel",
      type: "built_in",
      configuration: {},
    });

    channelId = `cf-channel-${suite}`;
    otherChannelId = `cf-other-${suite}`;
    await database.insert(channels).values([
      {
        id: channelId,
        name: "Entrega",
        description: "Arquivos desta conversa.",
      },
      { id: otherChannelId, name: "Outra", description: "Outra conversa." },
    ]);
    await database
      .insert(channelMemberships)
      .values({ channelId, userId: personId });

    await database.insert(attachments).values([
      {
        channelId,
        uploadedBy: personId,
        name: "briefing.pdf",
        mimeType: "application/pdf",
        sizeBytes: 1200,
        bytes: Buffer.from("%PDF-1.4 briefing"),
        attachedAt: new Date("2026-11-16T18:10:00Z"),
        uploadGroup: "grupo-1",
      },
      {
        channelId,
        uploadedBy: personId,
        name: "relatorio.md",
        mimeType: "text/markdown",
        sizeBytes: 80,
        bytes: Buffer.from("# Relatório\n"),
        attachedAt: new Date("2026-11-16T19:40:00Z"),
        deliveredAgentId: agentId,
      },
      {
        // Picked in a composer and never sent: the uploader's business alone.
        channelId,
        uploadedBy: personId,
        name: "rascunho.txt",
        mimeType: "text/plain",
        sizeBytes: 7,
        bytes: Buffer.from("staged\n"),
        uploadGroup: "grupo-2",
      },
      {
        // A file in a conversation this person is in, but not this one.
        channelId: otherChannelId,
        uploadedBy: personId,
        name: "de-fora.pdf",
        mimeType: "application/pdf",
        sizeBytes: 10,
        bytes: Buffer.from("%PDF-1.4 x"),
        attachedAt: new Date("2026-11-16T20:00:00Z"),
      },
    ]);

    app = new Hono<{ Variables: AppVariables }>();
    app.route(
      "/api/channels",
      createDeliveredFileRoutes(
        database,
        as(personId, `${personId}@example.test`),
      ),
    );
    outsiderApp = new Hono<{ Variables: AppVariables }>();
    outsiderApp.route(
      "/api/channels",
      createDeliveredFileRoutes(
        database,
        as(outsiderId, `${outsiderId}@example.test`),
      ),
    );
  });

  afterAll(async () => {
    await database
      .delete(attachments)
      .where(inArray(attachments.channelId, [channelId, otherChannelId]));
    await database
      .delete(channels)
      .where(inArray(channels.id, [channelId, otherChannelId]));
    await database.delete(agents).where(eq(agents.id, agentId));
    await database
      .delete(users)
      .where(inArray(users.id, [personId, outsiderId]));
  });

  // Registered after the cleanup above, so the pool outlives the rows it is closing.
  afterAll(async () => {
    await database.$client.close();
  });

  test("one list: the person's sent files and the Bot's, newest first, with who sent each", async () => {
    const response = await app.request(`/api/channels/${channelId}/files`);
    expect(response.status).toBe(200);
    const page = (await response.json()) as {
      files: {
        name: string;
        kind: string;
        sender: { kind: string; name: string };
      }[];
      truncated: boolean;
    };

    expect(page.files.map((file) => file.name)).toEqual([
      "relatorio.md",
      "briefing.pdf",
    ]);
    expect(page.files[0]).toMatchObject({
      kind: "markdown",
      sender: { kind: "agent", name: "Dev-Pixel" },
    });
    expect(page.files[1]).toMatchObject({
      kind: "pdf",
      sender: { kind: "person", name: "Ana" },
    });
    expect(page.truncated).toBe(false);
  });

  test("a staged upload is not in the list, and another conversation's file never is", async () => {
    const response = await app.request(`/api/channels/${channelId}/files`);
    const page = (await response.json()) as { files: { name: string }[] };
    const names = page.files.map((file) => file.name);
    expect(names).not.toContain("rascunho.txt");
    expect(names).not.toContain("de-fora.pdf");
  });

  test("somebody outside the conversation is answered as though it does not exist", async () => {
    const response = await outsiderApp.request(
      `/api/channels/${channelId}/files`,
    );
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      error: "That conversation is no longer available.",
    });
  });

  test("a conversation that does not exist reads the same", async () => {
    const response = await app.request(
      `/api/channels/nao-existe-${suite}/files`,
    );
    expect(response.status).toBe(404);
  });
});
