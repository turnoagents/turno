import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { createHermesFileDelivery } from "../../agent-hermes/src/file-delivery";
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
import { TEST_POOL, testDatabaseUrlFrom } from "./support/database";

/*
 * The bridge's client and the server's door, run against each other (`F1`).
 *
 * Each side has its own tests; this one exists because the parts can each be right and still not fit:
 * the client sends headers the route reads, the route answers a shape the client parses, and the run
 * assertion crosses the boundary as a string that has to verify on the other side.
 */

const configured = process.env.TEST_DATABASE_URL?.trim();
const db = configured ? describe : describe.skip;
const suite = randomUUID().slice(0, 8);
const KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const TOKEN = "f1-e2e-token";

db("the bridge handing a file to the server", () => {
  let database: ReturnType<typeof createDatabase>;
  let app: Hono;
  let channelId = "";
  let actorId = "";
  let threadId = "";
  let root = "";
  const madeUsers: string[] = [];

  beforeAll(async () => {
    database = createDatabase(testDatabaseUrlFrom(process.env), TEST_POOL);
    actorId = `f1-e2e-${suite}`;
    madeUsers.push(actorId);
    await database
      .insert(users)
      .values({ id: actorId, email: `${actorId}@example.test` });
    channelId = `f1-e2e-channel-${suite}`;
    await database
      .insert(channels)
      .values({ id: channelId, name: "E2E", description: "Delivery." });
    await database
      .insert(channelMemberships)
      .values({ channelId, userId: actorId });
    threadId = `f1-e2e-thread-${suite}`;
    await database
      .insert(intelligenceChannelMappings)
      .values({ channelId, userId: actorId, threadId });

    root = await mkdtemp(join(tmpdir(), "f1-e2e-"));
    await writeFile(join(root, "chart.png"), pngBytes());

    app = new Hono();
    app.route(
      "/",
      createAgentFileRoutes({
        database,
        token: TOKEN,
        encryptionKey: KEY,
        rootsFor: () => (root ? [root] : []),
      }),
    );
  });

  afterAll(async () => {
    await database
      .delete(attachments)
      .where(eq(attachments.channelId, channelId));
    await database
      .delete(intelligenceChannelMappings)
      .where(eq(intelligenceChannelMappings.threadId, threadId));
    await database
      .delete(channelMemberships)
      .where(eq(channelMemberships.channelId, channelId));
    await database.delete(channels).where(eq(channels.id, channelId));
    await database.delete(users).where(inArray(users.id, madeUsers));
    await database.$client.close();
    await rm(root, { recursive: true, force: true });
  });

  const assertion = () =>
    mintRunAssertion(
      { actorId, botId: `b-${suite}`, threadId, runId: randomUUID(), depth: 0 },
      KEY,
    );

  /* The real client, with `fetch` pointed at the Hono app instead of a socket. */
  const client = () =>
    createHermesFileDelivery(
      { url: "http://bridge.test/files", token: TOKEN },
      (async (_url: Parameters<typeof fetch>[0], init?: RequestInit) =>
        app.request("/", init)) as unknown as typeof fetch,
    );

  test("a file the run produced is stored and named", async () => {
    const result = await client().deliver({
      run: assertion(),
      threadId,
      roots: [root],
      path: join(root, "chart.png"),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.name).toBe("chart.png");
    expect(result.size).toBeGreaterThan(0);

    const [row] = await database
      .select({
        channelId: attachments.channelId,
        mimeType: attachments.mimeType,
      })
      .from(attachments)
      .where(eq(attachments.id, result.id));
    expect(row?.channelId).toBe(channelId);
    // The bytes, not the extension, decided the type.
    expect(row?.mimeType).toBe("image/png");
  });

  test("a refusal comes back as a reason the caller can log", async () => {
    /*
     * A THREAD WITH NO CONVERSATION is a refusal the server owns and the client cannot predict. It
     * proves the pair agrees on the failure shape: the route answers `{ error }`, the client turns it
     * into a reason, and the bridge logs that instead of failing the answer the person already has.
     */
    const loose = `f1-e2e-loose-${suite}`;
    const result = await client().deliver({
      run: mintRunAssertion(
        {
          actorId,
          botId: `b-${suite}`,
          threadId: loose,
          runId: randomUUID(),
          depth: 0,
        },
        KEY,
      ),
      threadId: loose,
      roots: [root],
      path: join(root, "chart.png"),
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toContain("not in a conversation");
  });

  test("a missing file never reaches the server", async () => {
    const result = await client().deliver({
      run: assertion(),
      threadId,
      roots: [root],
      path: join(root, "not-there.pdf"),
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toContain("not there");
  });
});

/** A one-pixel PNG, enough for a signature. */
function pngBytes(): Uint8Array {
  return new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48,
    0x44, 0x52,
  ]);
}
