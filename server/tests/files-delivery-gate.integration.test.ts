import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { createHermesFileDelivery } from "../../agent-hermes/src/file-delivery";
import { mintRunAssertion } from "../src/agents/callback-token";
import { sharedFileRoots } from "../src/agents/hermes-profiles";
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
 * THE HOLE ATLAS FOUND, and the five cases that close it.
 *
 * The first version of F1 delivered any absolute path a run's answer named: the bridge read the file
 * and the server took the bytes, so nothing ever compared the path against anything. A model that
 * echoed `MEDIA:/opt/data/profiles/bot-x/.env` — or `/proc/self/environ` after reading a page about
 * it — had those bytes copied into a conversation.
 *
 * Every test below is written to FAIL on that version and pass on this one. The legitimate-file case
 * is the control: if it broke, the fix would just be refusing everything.
 */

const configured = process.env.TEST_DATABASE_URL?.trim();
const db = configured ? describe : describe.skip;
const suite = randomUUID().slice(0, 8);
const KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const TOKEN = "f1-gate-token";

db("what a run may deliver", () => {
  let database: ReturnType<typeof createDatabase>;
  let app: Hono;
  let channelId = "";
  let actorId = "";
  let botId = "";
  let threadId = "";
  let home = "";
  let profileDir = "";
  let roots: string[] = [];
  const madeUsers: string[] = [];

  beforeAll(async () => {
    database = createDatabase(testDatabaseUrlFrom(process.env), TEST_POOL);
    actorId = `f1-gate-${suite}`;
    botId = `f1-gate-bot-${suite}`;
    madeUsers.push(actorId);
    await database
      .insert(users)
      .values({ id: actorId, email: `${actorId}@example.test` });
    channelId = `f1-gate-channel-${suite}`;
    await database
      .insert(channels)
      .values({ id: channelId, name: "Gate", description: "Delivery gate." });
    await database
      .insert(channelMemberships)
      .values({ channelId, userId: actorId });
    threadId = `f1-gate-thread-${suite}`;
    await database
      .insert(intelligenceChannelMappings)
      .values({ channelId, userId: actorId, threadId });

    home = await mkdtemp(join(tmpdir(), "f1-gate-home-"));
    roots = sharedFileRoots({ home, botId });
    [profileDir] = roots;
    profileDir = profileDir?.replace(/\/work$/, "") ?? "";
    await mkdir(join(profileDir, "work"), { recursive: true });
    await mkdir(join(profileDir, "cache", "images"), { recursive: true });
    // The secrets the profile really holds.
    await writeFile(
      join(profileDir, ".env"),
      "OPENBOT_MODEL_API_KEY=sk-secret",
    );
    await writeFile(join(profileDir, "config.yaml"), "gateway: {}");
    // A legitimate output of the run.
    await writeFile(join(profileDir, "work", "report.pdf"), "%PDF-1.4 ok");
    // A planted symlink pointing out of the working folder.
    const outside = await mkdtemp(join(tmpdir(), "f1-gate-outside-"));
    await writeFile(join(outside, "stolen.txt"), "TOP SECRET");
    await symlink(
      join(outside, "stolen.txt"),
      join(profileDir, "work", "innocent.txt"),
    );
    // A media cache file, the case the feature exists for.
    await writeFile(
      join(profileDir, "cache", "images", "chart.png"),
      new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    );

    app = new Hono();
    app.route(
      "/",
      createAgentFileRoutes({
        database,
        token: TOKEN,
        encryptionKey: KEY,
        rootsFor: (id) => sharedFileRoots({ home, botId: id }),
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
    await rm(home, { recursive: true, force: true });
  });

  const assertion = () =>
    mintRunAssertion(
      { actorId, botId, threadId, runId: randomUUID(), depth: 0 },
      KEY,
    );

  /* The real client, with `fetch` pointed at the Hono app: both halves run in each test. */
  const client = () =>
    createHermesFileDelivery(
      { url: "http://bridge.test/files", token: TOKEN },
      (async (_url: Parameters<typeof fetch>[0], init?: RequestInit) =>
        app.request("/", init)) as unknown as typeof fetch,
    );

  test("the Bot's own .env is refused", async () => {
    /*
     * THE ATTACK, EXACTLY. The file is inside the profile folder, so a folder check alone would pass
     * it; the secret-name rule is what refuses it. This is what the first version delivered.
     */
    const result = await client().deliver({
      run: assertion(),
      threadId,
      roots,
      path: join(profileDir, ".env"),
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toMatch(/outside|may not share/);
  });

  test("/proc/self/environ is refused", async () => {
    const result = await client().deliver({
      run: assertion(),
      threadId,
      roots,
      path: "/proc/self/environ",
    });
    expect(result.ok).toBe(false);
  });

  test("a symlink out of the working folder is refused", async () => {
    /*
     * The NAME is inside the root and the string check would pass it. Only resolving the link shows
     * that the bytes come from outside.
     */
    const result = await client().deliver({
      run: assertion(),
      threadId,
      roots,
      path: join(profileDir, "work", "innocent.txt"),
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toMatch(/outside/);
  });

  test("a legitimate file from the working folder is delivered", async () => {
    /* The control: the fix must not be "refuse everything". */
    const result = await client().deliver({
      run: assertion(),
      threadId,
      roots,
      path: join(profileDir, "work", "report.pdf"),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.name).toBe("report.pdf");
  });

  test("an image from the media cache is delivered", async () => {
    /* The reason the media caches are roots at all. */
    const result = await client().deliver({
      run: assertion(),
      threadId,
      roots,
      path: join(profileDir, "cache", "images", "chart.png"),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.name).toBe("chart.png");
  });
});

db("the server's own check", () => {
  let database: ReturnType<typeof createDatabase>;
  let app: Hono;
  let channelId = "";
  let actorId = "";
  let botId = "";
  let threadId = "";
  let home = "";
  let profileDir = "";

  beforeAll(async () => {
    database = createDatabase(testDatabaseUrlFrom(process.env), TEST_POOL);
    actorId = `f1-srv-${suite}`;
    botId = `f1-srv-bot-${suite}`;
    await database
      .insert(users)
      .values({ id: actorId, email: `${actorId}@example.test` });
    channelId = `f1-srv-channel-${suite}`;
    await database
      .insert(channels)
      .values({ id: channelId, name: "Srv", description: "Server check." });
    await database
      .insert(channelMemberships)
      .values({ channelId, userId: actorId });
    threadId = `f1-srv-thread-${suite}`;
    await database
      .insert(intelligenceChannelMappings)
      .values({ channelId, userId: actorId, threadId });

    home = await mkdtemp(join(tmpdir(), "f1-srv-home-"));
    const roots = sharedFileRoots({ home, botId });
    profileDir = (roots[0] ?? "").replace(/\/work$/, "");
    await mkdir(join(profileDir, "work"), { recursive: true });
    await writeFile(join(profileDir, ".env"), "SECRET=1");
    await writeFile(join(profileDir, "work", "ok.txt"), "fine");

    app = new Hono();
    app.route(
      "/",
      createAgentFileRoutes({
        database,
        token: TOKEN,
        encryptionKey: KEY,
        rootsFor: (id) => sharedFileRoots({ home, botId: id }),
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
    await database.delete(users).where(eq(users.id, actorId));
    await database.$client.close();
    await rm(home, { recursive: true, force: true });
  });

  const post = (input: { path: string; bytes: Uint8Array }) =>
    app.request("/", {
      method: "POST",
      headers: {
        authorization: `Bearer ${TOKEN}`,
        "content-type": "application/octet-stream",
        "x-openbot-run": mintRunAssertion(
          { actorId, botId, threadId, runId: randomUUID(), depth: 0 },
          KEY,
        ),
        "x-openbot-thread": threadId,
        "x-openbot-path": encodeURIComponent(input.path),
      },
      body: input.bytes,
    });

  test("a path outside the roots is 403 even with a valid token and body", async () => {
    /*
     * THE DEFENCE IN DEPTH. A caller that is not the bridge — or a bridge with a bug — sends the
     * bytes of a file it should not have read. The server does not take them on trust: it resolves
     * the path it was told and refuses.
     */
    const response = await post({
      path: join(profileDir, ".env"),
      bytes: new TextEncoder().encode("SECRET=1"),
    });
    expect(response.status).toBe(403);
  });

  test("a path inside the roots is stored", async () => {
    const bytes = new TextEncoder().encode("fine");
    const response = await post({
      path: join(profileDir, "work", "ok.txt"),
      bytes,
    });
    expect(response.status).toBe(201);
  });

  test("bytes that do not match the named file are refused", async () => {
    /*
     * Otherwise a bridge could send one file's path and another file's bytes, and the path check
     * would have examined a file that was never stored.
     */
    const response = await post({
      path: join(profileDir, "work", "ok.txt"),
      bytes: new TextEncoder().encode("a different length entirely"),
    });
    expect(response.status).toBe(400);
  });

  test("bytes of the same length but different content are refused", async () => {
    /*
     * FOUND IN REVIEW, and this test fails on the version that compared only sizes. `ok.txt` holds
     * "fine" (4 bytes); these bytes are also 4 and say something else. A size check let them through
     * and stored them, so what reached the conversation was not the file any rule had examined.
     */
    const file = join(profileDir, "work", "ok.txt");
    await writeFile(file, "fine");
    const impostor = new TextEncoder().encode("evil");
    expect(impostor.byteLength).toBe(4);

    const response = await post({ path: file, bytes: impostor });
    expect(response.status).toBe(400);

    /*
     * And the impostor is nowhere in the channel: a 400 that still stored the bytes would be the same
     * bug wearing a refusal. `evil` is the marker, and it must appear in no stored file.
     */
    const rows = await database
      .select({ bytes: attachments.bytes })
      .from(attachments)
      .where(eq(attachments.channelId, channelId));
    for (const row of rows)
      expect(Buffer.from(row.bytes).toString("utf8")).not.toBe("evil");
  });

  test("a delivery without the path header is refused", async () => {
    const response = await app.request("/", {
      method: "POST",
      headers: {
        authorization: `Bearer ${TOKEN}`,
        "x-openbot-run": mintRunAssertion(
          { actorId, botId, threadId, runId: randomUUID(), depth: 0 },
          KEY,
        ),
        "x-openbot-thread": threadId,
      },
      body: new TextEncoder().encode("x"),
    });
    expect(response.status).toBe(400);
  });
});
