import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inArray } from "drizzle-orm";
import { createDatabase } from "../src/db/client";
import {
  attachments,
  channelMemberships,
  channels,
  intelligenceChannelMappings,
  users,
} from "../src/db/schema";
import { channelOfThread } from "../src/files/channel-of-thread";
import { DeliveredParts } from "../src/files/parts";
import { shareRootsOf } from "../src/files/path-safety";
import { shareFileTool } from "../src/files/tool";
import { journaledMessages } from "../src/persistence/postgres-runner";
import { TEST_POOL, testDatabaseUrlFrom } from "./support/database";

/*
 * `share_file`, the Turno Bot's own door (`F1c`).
 *
 * The tool stored the file and called `onDelivered`; nothing was listening, so the card stayed dark.
 * This suite holds the two things that make it light up, against a real database: the part is
 * recorded for the run's thread when the tool delivers, and the turn the journal writes carries it.
 * It also holds the order the tool resolves things in, because the part is keyed by the thread the
 * tool was built with, not by anything the model can name.
 */

const configured = process.env.TEST_DATABASE_URL?.trim();
const db = configured ? describe : describe.skip;
const suite = randomUUID().slice(0, 8);

db("a Bot delivering a file with share_file", () => {
  let database: ReturnType<typeof createDatabase>;
  let actorId = "";
  let channelId = "";
  let threadId = "";
  let root = "";
  const madeUsers: string[] = [];

  beforeAll(async () => {
    database = createDatabase(testDatabaseUrlFrom(process.env), TEST_POOL);
    actorId = `f1c-tool-${suite}`;
    madeUsers.push(actorId);
    await database
      .insert(users)
      .values({ id: actorId, email: `${actorId}@example.test` });

    channelId = `f1c-tool-channel-${suite}`;
    await database
      .insert(channels)
      .values({ id: channelId, name: "F1c", description: "Tool." });
    await database
      .insert(channelMemberships)
      .values({ channelId, userId: actorId });

    threadId = `f1c-tool-thread-${suite}`;
    await database
      .insert(intelligenceChannelMappings)
      .values({ channelId, userId: actorId, threadId });

    root = await mkdtemp(join(tmpdir(), "f1c-tool-"));
    await writeFile(join(root, "relatório.pdf"), "%PDF-1.4 shared by a Bot");
  });

  afterEach(() => {
    // The registry is per process; a leftover part would be read as this turn's.
    parts.clear(threadId);
  });

  afterAll(async () => {
    await database
      .delete(attachments)
      .where(inArray(attachments.channelId, [channelId]));
    await database
      .delete(intelligenceChannelMappings)
      .where(inArray(intelligenceChannelMappings.threadId, [threadId]));
    await database
      .delete(channelMemberships)
      .where(inArray(channelMemberships.channelId, [channelId]));
    await database.delete(channels).where(inArray(channels.id, [channelId]));
    await database.delete(users).where(inArray(users.id, madeUsers));
    await database.$client.close();
    await rm(root, { recursive: true, force: true });
  });

  const parts = new DeliveredParts();

  /**
   * The tool as this deployment builds it (`index.ts`), with the part registry in place.
   *
   * `resolve` is called per invocation, so the channel is read from the thread the run is in — the
   * same reason the real one does it, and the reason a stale channel cannot end up in a part.
   */
  const tool = () =>
    shareFileTool({
      resolve: async () => {
        const found = await channelOfThread({
          database,
          actorId,
          threadId,
        });
        if (!found) return null;
        return {
          database,
          channelId: found,
          ownerUserId: actorId,
          roots: shareRootsOf([root]),
          onDelivered: (file) => parts.add(threadId, file),
        };
      },
    });

  test("a Bot's share lands in the conversation and is announced on the turn", async () => {
    const text = await tool().execute({ path: join(root, "relatório.pdf") });
    // The model is told it worked, and told not to paste the path.
    expect(text).toContain("relatório.pdf");
    expect(text).toContain("do not also paste its path");

    const [row] = await database
      .select({ id: attachments.id, kind: attachments.mimeType })
      .from(attachments)
      .where(inArray(attachments.channelId, [channelId]));
    expect(row).toBeDefined();

    // The announcement: the part the screen draws the card from, keyed by THIS run's thread.
    expect(parts.of(threadId)).toEqual([
      {
        type: "file",
        fileId: row.id,
        name: "relatório.pdf",
        size: expect.any(Number),
        mimeType: "application/pdf",
        kind: "pdf",
      },
    ]);
  });

  test("the turn the journal writes carries the part, and survives a reload", async () => {
    /*
     * A reload reads the stored thread, so the assertion is on the shape `PostgresAgentRunner`
     * writes: the run's assistant message with the `file` part appended, the sentence still there
     * as a text part. A part that only existed in memory would be this bug with a smaller window.
     */
    await tool().execute({ path: join(root, "relatório.pdf") });
    // The runner's own decision, not a copy of it.
    const stored = journaledMessages({
      snapshot: [
        { id: "u1", role: "user", content: "me manda o relatório" },
        { id: "a1", role: "assistant", content: "Segue o relatório." },
      ],
      input: [],
      delivered: parts.of(threadId),
    });
    const content = stored[1].content as Array<{ type: string }>;
    expect(content[0]).toEqual({ type: "text", text: "Segue o relatório." });
    expect(content.some((part) => part.type === "file")).toBe(true);
  });

  test("a refused path announces nothing", async () => {
    // Outside every root: refused, and a card for a file nobody stored would be a broken one.
    await expect(tool().execute({ path: "/etc/passwd" })).resolves.toContain(
      "Refused",
    );
    expect(parts.of(threadId)).toEqual([]);
  });

  test("a run outside a conversation is refused and announces nothing", async () => {
    const orphan = shareFileTool({
      resolve: async () => null,
    });
    await expect(
      orphan.execute({ path: join(root, "relatório.pdf") }),
    ).resolves.toContain("Refused");
    expect(parts.of(threadId)).toEqual([]);
  });
});
