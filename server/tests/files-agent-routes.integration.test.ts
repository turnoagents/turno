import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { mintRunAssertion } from "../src/agents/callback-token";
import { createDatabase } from "../src/db/client";
import {
  attachments,
  channelMemberships,
  channels,
  intelligenceChannelMappings,
  users,
} from "../src/db/schema";
import { createAgentFileRoutes } from "../src/files/agent-routes";
import { DeliveredParts } from "../src/files/parts";
import { journaledMessages } from "../src/persistence/postgres-runner";
import { TEST_POOL, testDatabaseUrlFrom } from "./support/database";

/*
 * The door the Hermes bridge hands a file to (`F1`).
 *
 * The two lines that matter are identity and scope: the bridge holds one token for the whole
 * deployment, so everything that says WHICH conversation a file lands in has to come from the signed
 * assertion — and a route that trusted a field in the body would let any holder of that token post a
 * file into anybody's conversation.
 */

const configured = process.env.TEST_DATABASE_URL?.trim();
const db = configured ? describe : describe.skip;
const suite = randomUUID().slice(0, 8);
const KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const TOKEN = "f1-bridge-token";

db("the bridge delivering a file", () => {
  let database: ReturnType<typeof createDatabase>;
  let app: Hono;
  let channelId = "";
  let otherChannelId = "";
  let actorId = "";
  let threadId = "";
  let otherThreadId = "";
  let root = "";
  const parts = new DeliveredParts();
  const madeUsers: string[] = [];

  beforeAll(async () => {
    database = createDatabase(testDatabaseUrlFrom(process.env), TEST_POOL);
    actorId = `f1-agent-${suite}`;
    madeUsers.push(actorId);
    await database
      .insert(users)
      .values({ id: actorId, email: `${actorId}@example.test` });

    channelId = `f1-agent-channel-${suite}`;
    otherChannelId = `f1-agent-other-${suite}`;
    await database.insert(channels).values([
      { id: channelId, name: "Delivery", description: "Where files land." },
      { id: otherChannelId, name: "Other", description: "Another one." },
    ]);
    await database
      .insert(channelMemberships)
      .values({ channelId, userId: actorId });

    threadId = `f1-agent-thread-${suite}`;
    otherThreadId = `f1-agent-thread-${suite}-2`;
    await database.insert(intelligenceChannelMappings).values([
      { channelId, userId: actorId, threadId },
      { channelId: otherChannelId, userId: actorId, threadId: otherThreadId },
    ]);

    root = await mkdtemp(join(tmpdir(), "f1-agent-"));
    await writeFile(join(root, "report.pdf"), "%PDF-1.4 delivered");
    await writeFile(join(root, "notes.md"), "# Notes\n");

    app = new Hono();
    app.route(
      "/",
      createAgentFileRoutes({
        database,
        token: TOKEN,
        encryptionKey: KEY,
        rootsFor: () => (root ? [root] : []),
        // The part the turn carries, exactly as `app.ts` wires it.
        onDelivered: ({ threadId: deliveredThread, file }) =>
          parts.add(deliveredThread, file),
      }),
    );
  });

  afterAll(async () => {
    await database
      .delete(attachments)
      .where(inArray(attachments.channelId, [channelId, otherChannelId]));
    await database
      .delete(intelligenceChannelMappings)
      .where(
        inArray(intelligenceChannelMappings.threadId, [
          threadId,
          otherThreadId,
        ]),
      );
    await database
      .delete(channelMemberships)
      .where(
        inArray(channelMemberships.channelId, [channelId, otherChannelId]),
      );
    await database
      .delete(channels)
      .where(inArray(channels.id, [channelId, otherChannelId]));
    await database.delete(users).where(inArray(users.id, madeUsers));
    await database.$client.close();
    await rm(root, { recursive: true, force: true });
  });

  const signed = (overrides: { threadId?: string } = {}) =>
    mintRunAssertion(
      {
        actorId,
        botId: `f1-bot-${suite}`,
        threadId: overrides.threadId ?? threadId,
        runId: randomUUID(),
        depth: 0,
      },
      KEY,
    );

  const deliver = (input: {
    run?: string;
    thread?: string;
    name?: string;
    path?: string;
    bytes?: Uint8Array;
    authorization?: string;
  }) =>
    app.request("/", {
      method: "POST",
      headers: {
        authorization: input.authorization ?? `Bearer ${TOKEN}`,
        "content-type": "application/octet-stream",
        "x-openbot-run": input.run ?? signed(),
        "x-openbot-thread": input.thread ?? threadId,
        "x-openbot-path": encodeURIComponent(
          input.path ?? join(root, input.name ?? "report.pdf"),
        ),
      },
      body: input.bytes ?? new TextEncoder().encode("%PDF-1.4 delivered"),
    });

  test("a file a run produced lands in that run's conversation", async () => {
    const response = await deliver({});
    expect(response.status).toBe(201);
    const body = (await response.json()) as {
      id: string;
      name: string;
      kind: string;
      size: number;
    };
    expect(body.kind).toBe("pdf");
    expect(body.name).toBe("report.pdf");
    expect(body.size).toBeGreaterThan(0);

    const [row] = await database
      .select({
        channelId: attachments.channelId,
        uploadedBy: attachments.uploadedBy,
        attachedAt: attachments.attachedAt,
      })
      .from(attachments)
      .where(eq(attachments.id, body.id));
    expect(row?.channelId).toBe(channelId);
    expect(row?.uploadedBy).toBe(actorId);
    // Attached at birth: the staged sweeper must never reclaim a delivered file.
    expect(row?.attachedAt).not.toBeNull();
  });

  test("the delivered file is announced on the turn, and still is after a reload", async () => {
    /*
     * F1c, the half that was missing: the row was stored and the card never lit up because nothing
     * put a `file` part on the message. What a reload reads is the stored thread, so the assertion
     * here is made on the turn as the runner writes it — parts recorded during the delivery, merged
     * onto the assistant message — not on an in-memory shape the screen never sees.
     */
    // Each test starts with no parts of its own: the registry is per process, like the runtime's.
    parts.clear(threadId);
    const response = await deliver({
      name: "notes.md",
      bytes: new TextEncoder().encode("# Notes\n"),
    });
    expect(response.status).toBe(201);
    const delivered = (await response.json()) as { id: string; kind: string };
    expect(delivered.kind).toBe("markdown");

    // The route recorded it against the thread the assertion names, which is the turn's own.
    expect(parts.of(threadId).map((part) => part.fileId)).toEqual([
      delivered.id,
    ]);

    /*
     * The turn the runner writes, through the runner's OWN function rather than a copy of it: a
     * rebuilt decision passes with the writer broken, which is the shape of the bug `F1c` fixed.
     */
    const stored = journaledMessages({
      snapshot: [
        { id: "u1", role: "user", content: "me manda as notas" },
        { id: "a1", role: "assistant", content: "Segue." },
      ],
      input: [],
      delivered: parts.of(threadId),
    });
    const cards = (
      stored[1].content as Array<{ type: string; fileId: string }>
    ).filter((part) => part.type === "file");
    expect(cards).toEqual([
      {
        type: "file",
        fileId: delivered.id,
        name: "notes.md",
        size: expect.any(Number),
        mimeType: expect.any(String),
        kind: "markdown",
      },
    ]);
    // The sentence the Bot wrote is still there, as a text part.
    expect(stored[1].content).toContainEqual({ type: "text", text: "Segue." });
  });

  test("a file delivered in one conversation is not announced in another", async () => {
    // Each thread has its own parts; a card in somebody else's conversation would be a leak.
    parts.clear(threadId);
    parts.clear(otherThreadId);
    const response = await deliver({
      name: "notes.md",
      bytes: new TextEncoder().encode("# Notes\n"),
    });
    expect(response.status).toBe(201);
    expect(parts.of(otherThreadId)).toEqual([]);
  });

  test("a run naming a conversation that is not its own is refused", async () => {
    /*
     * THE ATTACK THIS CLOSES: one valid assertion, a different thread in the header. Without the
     * comparison the file would land in a conversation the signer never authorised.
     */
    const response = await deliver({
      run: signed(),
      thread: otherThreadId,
    });
    expect(response.status).toBe(403);
  });

  test("a wrong bridge token is refused before anything is read", async () => {
    const response = await deliver({ authorization: "Bearer not-the-token" });
    expect(response.status).toBe(401);
  });

  test("an assertion signed with another key is refused", async () => {
    const foreign = mintRunAssertion(
      {
        actorId,
        botId: "b",
        threadId,
        runId: randomUUID(),
        depth: 0,
      },
      "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB=",
    );
    const response = await deliver({ run: foreign });
    expect(response.status).toBe(401);
  });

  test("an empty body is refused", async () => {
    const response = await deliver({ bytes: new Uint8Array() });
    expect(response.status).toBe(400);
  });

  test("a delivery for a thread with no conversation is refused, not guessed", async () => {
    const loose = signed({ threadId: `f1-unmapped-${suite}` });
    const response = await deliver({
      run: loose,
      thread: `f1-unmapped-${suite}`,
    });
    expect(response.status).toBe(409);
  });

  test("the name on the verified path is the name the person sees", async () => {
    /*
     * A name that is not ASCII, because the name travels through a percent-encoded header and then
     * through the path check. The route now takes the name from the SIDE IT VERIFIED rather than from
     * a header, so this also proves the two agree.
     */
    const name = "relatório final.pdf";
    const bytes = new TextEncoder().encode("%PDF-1.4 unicode");
    await writeFile(join(root, name), bytes);
    // The bytes have to be the file's own: the route compares the two lengths.
    const response = await deliver({ name, bytes });
    expect(response.status).toBe(201);
    const body = (await response.json()) as { name: string };
    expect(body.name).toBe(name);
  });
});
