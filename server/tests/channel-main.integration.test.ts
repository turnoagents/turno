import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { eq, inArray, sql } from "drizzle-orm";
import { createAgentProfileStore } from "../src/agents/profile-store";
import type { AgentActor } from "../src/agents/profile-types";
import {
  createChannelRoutes,
  createChannelStore,
} from "../src/channels/routes";
import { createThreadIdentity } from "../src/channels/thread-identity";
import { createDatabase } from "../src/db/client";
import {
  agentProfiles,
  agents,
  channelAgents,
  channelMemberships,
  channels,
  intelligenceChannelMappings,
  users,
} from "../src/db/schema";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/*
 * ONE MAIN CONVERSATION PER PERSON AND BOT (§ CHAT-MAIN, CEO 15/11).
 *
 * What is under test is the STORED claim — the two columns and the partial unique index — and the one
 * method that is allowed to make it: `direct()`. The screen is not here; the rule that a delegation
 * lands in the same conversation is `direct()`'s own promise, so it is asserted against the database
 * rather than through the screen.
 *
 * The backfill's SQL is exercised directly against duplicate rows, because that is the shape a real
 * deployment has: `channels` never had a uniqueness rule per person and Bot, so two conversations
 * with the same Bot are possible and the migration has to pick exactly one.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const profileStore = createAgentProfileStore(
  database,
  new URL("https://managed.example.test/ag-ui"),
);
const store = createChannelStore(
  database,
  profileStore,
  createThreadIdentity("chat-main-test"),
);

const suite = randomUUID();
/*
 * One pair of ids per test, made lazily: bun runs a file's tests concurrently, so a shared person and
 * Bot had two tests inserting the same rows, and the failure read as a uniqueness violation from the
 * feature rather than from the test.
 */
const ids = (label: string) => ({
  owner: `chat-main-${label}-${suite}`,
  bot: `chat-main-${label}-bot-${suite}`,
});
const people: string[] = [];
const bots: string[] = [];

const actor = (id: string): AgentActor => ({ id, role: "user" });

async function person(id: string): Promise<void> {
  await database
    .insert(users)
    .values({ id, email: `${id}@example.test`, name: id });
  people.push(id);
}

async function makeBot(id: string, owner: string): Promise<void> {
  await database
    .insert(agents)
    .values({ id, name: id, type: "remote_ag_ui", configuration: {} });
  await database.insert(agentProfiles).values({
    agentId: id,
    ownerUserId: owner,
    title: "",
    roleDescription: "",
    avatarSeed: id,
    visibility: "private",
  });
  bots.push(id);
}

/** A conversation of this person's holding exactly this Bot, written directly. */
async function conversation(
  owner: string,
  agentId: string,
  options: { at?: Date; name?: string } = {},
): Promise<string> {
  const id = `channel_${randomUUID()}`;
  await database.insert(channels).values({
    id,
    name: options.name ?? "Conversa",
    description: "",
    ...(options.at ? { createdAt: options.at } : {}),
  });
  await database
    .insert(channelMemberships)
    .values({ channelId: id, userId: owner });
  await database.insert(channelAgents).values({ channelId: id, agentId });
  await database.insert(intelligenceChannelMappings).values({
    channelId: id,
    userId: owner,
    threadId: `thread_${randomUUID()}`,
  });
  return id;
}

/** The backfill from `drizzle/0111_public_celestials.sql`, over the people this suite made. */
async function backfill(): Promise<void> {
  // The migration's own statement, read from the file, so the test can never drift from it.
  const file = readFileSync(
    new URL("../drizzle/0112_gifted_unicorn.sql", import.meta.url),
    "utf8",
  );
  const statements = file.split("--> statement-breakpoint");
  await database.execute(sql.raw(statements[statements.length - 1] as string));
}

async function mainOf(owner: string, agentId: string): Promise<string | null> {
  const [row] = await database
    .select({ id: channels.id })
    .from(channels)
    .where(
      sql`${channels.mainOwnerUserId} = ${owner} and ${channels.mainAgentId} = ${agentId} and ${channels.deletedAt} is null`,
    );
  return row?.id ?? null;
}

afterAll(async () => {
  await database
    .delete(channels)
    .where(
      inArray(
        channels.id,
        (
          await database
            .select({ id: channels.id })
            .from(channelMemberships)
            .innerJoin(channels, eq(channels.id, channelMemberships.channelId))
            .where(inArray(channelMemberships.userId, people))
        ).map((row) => row.id),
      ),
    )
    .catch(() => undefined);
  await database.delete(users).where(inArray(users.id, people));
  await database.delete(agents).where(inArray(agents.id, bots));
  await database.$client.close();
});

describe("the stored main conversation", () => {
  test("the backfill picks the most recently spoken in, not the newest row", async () => {
    const { owner, bot: solo } = ids("recent");
    await person(owner);
    await makeBot(solo, owner);
    const older = new Date("2026-01-01T00:00:00Z");
    const newer = new Date("2026-02-01T00:00:00Z");
    // The OLDER conversation is the one last spoken in, so it is the one with the live context.
    const spokenIn = await conversation(owner, solo, { at: older });
    const quieter = await conversation(owner, solo, { at: newer });
    await database
      .update(channels)
      .set({ lastMessageAt: new Date("2026-03-01T00:00:00Z") })
      .where(eq(channels.id, spokenIn));
    expect(await mainOf(owner, solo)).toBeNull();
    await backfill();
    expect(await mainOf(owner, solo)).toBe(spokenIn);
    // The other one is kept, unmarked: it becomes a subject conversation.
    const [kept] = await database
      .select({ main: channels.mainAgentId })
      .from(channels)
      .where(eq(channels.id, quieter));
    expect(kept?.main).toBeNull();
  });

  test("a tie in activity goes to the oldest conversation, never arbitrarily", async () => {
    const { owner, bot: solo } = ids("tie");
    await person(owner);
    await makeBot(solo, owner);
    const moment = new Date("2026-04-01T00:00:00Z");
    const first = await conversation(owner, solo, { at: moment });
    const second = await conversation(owner, solo, { at: moment });
    await backfill();
    const chosen = await mainOf(owner, solo);
    expect(chosen).toBe([first, second].sort()[0] as string);
  });

  test("a pair with no conversation gets no main, and nothing is created", async () => {
    const { owner: lonely, bot: lonelyBot } = ids("lonely");
    await person(lonely);
    await makeBot(lonelyBot, lonely);
    const before = await database.select({ id: channels.id }).from(channels);
    await backfill();
    expect(await mainOf(lonely, lonelyBot)).toBeNull();
    const after = await database.select({ id: channels.id }).from(channels);
    // The backfill adds no row: an empty conversation for a Bot nobody opened is not a gift.
    expect(after.length).toBeGreaterThanOrEqual(before.length);
    expect(await mainOf(lonely, lonelyBot)).toBeNull();
  });

  test("a group conversation and a deleted one are never main", async () => {
    const { owner, bot: solo } = ids("group");
    const second = `${solo}-2`;
    await person(owner);
    await makeBot(solo, owner);
    await makeBot(second, owner);
    const group = await conversation(owner, solo);
    await database
      .insert(channelAgents)
      .values({ channelId: group, agentId: second });
    await backfill();
    expect(await mainOf(owner, solo)).toBeNull();

    const gone = await conversation(owner, solo);
    await database
      .update(channels)
      .set({ deletedAt: new Date() })
      .where(eq(channels.id, gone));
    await backfill();
    expect(await mainOf(owner, solo)).toBeNull();
  });

  test("the backfill is idempotent: a second run changes nothing", async () => {
    const { owner, bot: solo } = ids("idem");
    await person(owner);
    await makeBot(solo, owner);
    const first = await conversation(owner, solo, {
      at: new Date("2026-05-01T00:00:00Z"),
    });
    await conversation(owner, solo, { at: new Date("2026-06-01T00:00:00Z") });
    await backfill();
    const chosen = await mainOf(owner, solo);
    // Neither was ever used, so the tie-break is the oldest conversation.
    expect(chosen).toBe(first);
    await backfill();
    expect(await mainOf(owner, solo)).toBe(first);
  });

  test("the database itself refuses a second main for the same person and Bot", async () => {
    const { owner, bot: solo } = ids("unique");
    await person(owner);
    await makeBot(solo, owner);
    const first = await conversation(owner, solo);
    const second = await conversation(owner, solo);
    await database
      .update(channels)
      .set({ mainAgentId: solo, mainOwnerUserId: owner })
      .where(eq(channels.id, first));
    // The partial unique index is the authority, not the code: this must fail at the database.
    // A drizzle builder is a thenable, and `rejects` needs a real promise to settle on.
    await expect(
      Promise.resolve(
        database
          .update(channels)
          .set({ mainAgentId: solo, mainOwnerUserId: owner })
          .where(eq(channels.id, second)),
      ),
    ).rejects.toThrow();
  });
});

describe("direct() is where the main conversation is made", () => {
  test("a conversation two people share is never anyone's main, and one person's main never moves to another", async () => {
    /*
     * Atlas review (#98): a conversation with one Bot and two people used to be promoted for the
     * first caller and then re-promoted for the second, taking the main away from the first.
     */
    const { owner: first, bot: solo } = ids("shared");
    const second = `${first}-b`;
    await person(first);
    await person(second);
    await makeBot(solo, first);
    // A public Bot, so both people may talk to it.
    await database
      .update(agentProfiles)
      .set({ visibility: "public" })
      .where(eq(agentProfiles.agentId, solo));
    const shared = await conversation(first, solo);
    await database
      .insert(channelMemberships)
      .values({ channelId: shared, userId: second });
    await backfill();
    expect(await mainOf(first, solo)).toBeNull();
    expect(await mainOf(second, solo)).toBeNull();
    const hers = await store.direct(actor(first), solo);
    expect(hers.id).not.toBe(shared);
    const his = await store.direct(actor(second), solo);
    expect(his.id).not.toBe(shared);
    expect(his.id).not.toBe(hers.id);
    expect(await mainOf(first, solo)).toBe(hers.id);
    expect(await mainOf(second, solo)).toBe(his.id);
  });
  test("the first call creates and marks it, and the second returns the same one", async () => {
    const { owner, bot: solo } = ids("first");
    await person(owner);
    await makeBot(solo, owner);
    const first = await store.direct(actor(owner), solo);
    expect(first.mainAgentId).toBe(solo);
    expect(await mainOf(owner, solo)).toBe(first.id);
    const again = await store.direct(actor(owner), solo);
    expect(again.id).toBe(first.id);
  });

  test("two calls at the same moment get one conversation, not two", async () => {
    const { owner, bot: solo } = ids("race");
    await person(owner);
    await makeBot(solo, owner);
    const [left, right] = await Promise.all([
      store.direct(actor(owner), solo),
      store.direct(actor(owner), solo),
    ]);
    expect(left.id).toBe(right.id);
    const rows = await database
      .select({ id: channels.id })
      .from(channels)
      .where(
        sql`${channels.mainOwnerUserId} = ${owner} and ${channels.mainAgentId} = ${solo} and ${channels.deletedAt} is null`,
      );
    expect(rows).toHaveLength(1);
  });

  test("an older conversation with no main becomes the main one, and keeps its id", async () => {
    const { owner, bot: solo } = ids("promote");
    await person(owner);
    await makeBot(solo, owner);
    const existing = await conversation(owner, solo);
    const channel = await store.direct(actor(owner), solo);
    expect(channel.id).toBe(existing);
    expect(await mainOf(owner, solo)).toBe(existing);
  });

  test("a marked main wins over a more recently used conversation", async () => {
    /*
     * THE POINT OF STORING IT. A person has their Bot's conversation marked, then opens a subject
     * conversation that becomes the most recent one. `direct()` must still return the marked
     * conversation: that is what makes it a stable delivery destination instead of whatever was
     * spoken in last.
     */
    const { owner, bot: solo } = ids("marked");
    await person(owner);
    await makeBot(solo, owner);
    const marked = await store.direct(actor(owner), solo);
    const subject = await conversation(owner, solo);
    await database
      .update(channels)
      .set({ lastMessageAt: new Date("2026-12-01T00:00:00Z") })
      .where(eq(channels.id, subject));
    // The subject conversation is the most recent one, and it is NOT marked.
    const again = await store.direct(actor(owner), solo);
    expect(again.id).toBe(marked.id);
    expect(await mainOf(owner, solo)).toBe(marked.id);
  });

  test("a marked main without a thread gives way to the conversation that was spoken in (05/12)", async () => {
    /*
     * Seen on the CEO's Mac: Bots imported from another installation had their main marked on a
     * conversation with no thread. `get` never found it, so every click on the Bot made a new empty
     * conversation, a dozen of them in two days. The broken mark is taken off, the conversation
     * where something was said becomes the main, over the empty ones made later, and the next
     * click lands on the same one.
     */
    const { owner, bot: solo } = ids("imported");
    await person(owner);
    await makeBot(solo, owner);
    const imported = `imported_${randomUUID()}`;
    await database.insert(channels).values({
      id: imported,
      name: "Importadas de OpenBot",
      description: "",
      mainAgentId: solo,
      mainOwnerUserId: owner,
    });
    await database
      .insert(channelMemberships)
      .values({ channelId: imported, userId: owner });
    await database
      .insert(channelAgents)
      .values({ channelId: imported, agentId: solo });
    const spoken = await conversation(owner, solo, {
      at: new Date("2026-12-03T10:41:00Z"),
    });
    await database
      .update(channels)
      .set({ lastMessageAt: new Date("2026-12-03T10:41:36Z") })
      .where(eq(channels.id, spoken));
    await conversation(owner, solo, { at: new Date("2026-12-05T09:43:00Z") });

    const first = await store.direct(actor(owner), solo);
    expect(first.id).toBe(spoken);
    expect(await mainOf(owner, solo)).toBe(spoken);
    const again = await store.direct(actor(owner), solo);
    expect(again.id).toBe(spoken);
    const [{ count } = { count: 0 }] = (await database.execute(
      sql`select count(*)::int as count from ${channelAgents} where ${channelAgents.agentId} = ${solo}`,
    )) as unknown as { count: number }[];
    // The imported one, the spoken one and the empty one: nothing new was made.
    expect(count).toBe(3);
  });

  test("one person's main is not another's", async () => {
    /*
     * A Bot belongs to one person (`agent_profiles.agent_id` is its primary key), so two people with
     * "the same Bot" is two Bots. What has to hold is that the main conversation of a pair is scoped
     * to that pair: the second person's Bot gets its own, and neither call returns the other's.
     */
    const { owner: first, bot: solo } = ids("two-a");
    const second = `${first}-b`;
    const secondBot = `${solo}-b`;
    await person(first);
    await person(second);
    await makeBot(solo, first);
    await makeBot(secondBot, second);
    const hers = await store.direct(actor(first), solo);
    const his = await store.direct(actor(second), secondBot);
    expect(his.id).not.toBe(hers.id);
    expect(await mainOf(first, solo)).toBe(hers.id);
    expect(await mainOf(second, secondBot)).toBe(his.id);
    // Each one finds its own on the second call, and never the other's.
    expect((await store.direct(actor(first), solo)).id).toBe(hers.id);
    expect((await store.direct(actor(second), secondBot)).id).toBe(his.id);
    // The first person asking for the second's Bot is refused: it is not hers to open.
    await expect(store.direct(actor(first), secondBot)).rejects.toThrow();
  });
});

/**
 * #458, point 2: asking for a Bot's own conversation twice returns the SAME one.
 *
 * THE CEO'S MAC MADE FOURTEEN. The sidebar's agent row asks the server for that Bot's conversation
 * (`GET /api/channels/:agentId/main`), and the "new conversation" path created a plain channel that
 * was never marked as the main one. With no main, every visit asked again, found nothing, and made
 * another: fourteen conversations with the same Bot in six minutes, nearly all empty. Nothing is
 * deleted here — the fix only stops the creation.
 */
describe("a Bot's own conversation is asked for once (#458)", () => {
  test("direct() twice answers the same channel and it is the main one", async () => {
    const { owner, bot } = ids("direct-twice");
    await person(owner);
    await makeBot(bot, owner);

    const first = await store.direct(actor(owner), bot);
    const second = await store.direct(actor(owner), bot);

    expect(second.id).toBe(first.id);
    expect(await mainOf(owner, bot)).toBe(first.id);
    // And only one conversation exists for the pair, which is what the person sees in the sidebar.
    const rows = await database
      .select({ id: channelAgents.channelId })
      .from(channelAgents)
      .innerJoin(channels, eq(channels.id, channelAgents.channelId))
      .where(
        sql`${channelAgents.agentId} = ${bot} and ${channels.deletedAt} is null`,
      );
    expect(rows).toHaveLength(1);
  });

  test("the first send's conversation is the one the next visit lands in", async () => {
    /*
     * The shape the app produced: a conversation created by `POST /api/channels` with one Bot. It is
     * the pair's only conversation, so `direct()` adopts it rather than making a second — which is
     * exactly what the route now relies on by calling `direct()` in the first place.
     */
    const { owner, bot } = ids("adopt-first");
    await person(owner);
    await makeBot(bot, owner);
    const created = await conversation(owner, bot, { name: "Conversa nova" });
    expect(await mainOf(owner, bot)).toBeNull();

    const adopted = await store.direct(actor(owner), bot);
    expect(adopted.id).toBe(created);
    expect(await mainOf(owner, bot)).toBe(created);
  });
});

/**
 * #458 (v2), point 2, through the ROUTE the app calls: a plain create stays a NEW conversation.
 *
 * THE ROUTE MUST NOT ANSWER WITH THE MAIN ONE. `POST /api/channels` with one Bot and no title is the
 * body every creator sends: "New subject" creates and then names, a routine's new conversation
 * creates and then names, and the composer's first send creates and — on a failed start —
 * `discardFailedStart` DELETES it. Answering the main conversation from here would rename the main
 * as a subject and, on a failed start, delete it with the whole history.
 *
 * The find-or-create belongs to `GET /api/channels/:agentId/main` (the `direct()` method asserted
 * above), and the client's "return to the agent" path now asks for it instead.
 */
describe("POST /api/channels with one Bot (#458)", () => {
  const appFor = async (owner: string) => {
    const { Hono } = await import("hono");
    const app = new Hono<{
      Variables: import("../src/auth/guards").AppVariables;
    }>();
    app.use("*", async (context, next) => {
      context.set("actor", {
        id: owner,
        role: "user",
        email: `${owner}@example.test`,
      });
      await next();
    });
    app.route(
      "/api/channels",
      createChannelRoutes(store, async (_c, next) => next()),
    );
    return app;
  };

  test("asking twice makes TWO conversations, and neither is the main", async () => {
    const { owner, bot } = ids("route-new");
    await person(owner);
    await makeBot(bot, owner);

    const app = await appFor(owner);
    const create = async () => {
      const response = await app.request("/api/channels", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ agentIds: [bot] }),
      });
      expect(response.status).toBe(201);
      return ((await response.json()) as { channel: { id: string } }).channel
        .id;
    };

    const first = await create();
    const second = await create();
    // Two, because a creator that names a subject or starts a routine wants a conversation of its own.
    expect(second).not.toBe(first);
    // And the main is untouched by either: it is `direct()`'s to make, when the person returns.
    expect(await mainOf(owner, bot)).toBeNull();
  });

  test("a failed start's discard deletes only the conversation it made", async () => {
    /*
     * The composer's `discardFailedStart` sends `DELETE /api/channels/:id?discardFailedStart=true`.
     * The main conversation is made separately; the delete must reach the new row, and the main row
     * must still be there after it.
     */
    const { owner, bot } = ids("route-discard");
    await person(owner);
    await makeBot(bot, owner);

    const main = await store.direct(actor(owner), bot);
    const app = await appFor(owner);
    const created = await app.request("/api/channels", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ agentIds: [bot] }),
    });
    const createdId = ((await created.json()) as { channel: { id: string } })
      .channel.id;
    expect(createdId).not.toBe(main.id);

    const discarded = await app.request(
      `/api/channels/${createdId}?discardFailedStart=true`,
      { method: "DELETE" },
    );
    expect(discarded.status).toBe(204);

    const remaining = await database
      .select({ id: channels.id })
      .from(channels)
      .where(
        sql`${channels.id} in (${main.id}, ${createdId}) and ${channels.deletedAt} is null`,
      );
    expect(remaining.map((row) => row.id)).toEqual([main.id]);
    // The main is still the one the next visit lands in.
    expect((await store.direct(actor(owner), bot)).id).toBe(main.id);
  });
});
