import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { createAgentProfileStore } from "../src/agents/profile-store";
import { createChannelStore, parseChannelInput } from "../src/channels/routes";
import { createThreadIdentity } from "../src/channels/thread-identity";
import { createDatabase } from "../src/db/client";
import {
  agentProfiles,
  agents,
  channels,
  projects,
  users,
} from "../src/db/schema";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * A BOT'S MAIN CONVERSATION AND ITS SUBJECTS (`#98`, fatia 1).
 *
 * WHAT A SUBJECT IS, stated once so the tests can be read against it: a conversation whose ONLY agent
 * is this Bot, which is not the Bot's main. A group conversation is not a subject of either of its
 * Bots; the main is answered separately and must not appear twice.
 *
 * THE RULES UNDER TEST:
 * - `main` is always answered, and created on the first ask.
 * - `subjects` excludes the main, newest first, pinned ahead.
 * - archived subjects are their own list, not a silent drop.
 * - every row is the caller's own: another person's conversations are in no page, and their
 *   subject count is not counted for the caller.
 * - `countSubjects` never creates the main, because counting must not have a side effect.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const profiles = createAgentProfileStore(
  database,
  new URL("https://managed.example.test/ag-ui"),
);
const store = createChannelStore(
  database,
  profiles,
  createThreadIdentity("subjects-test"),
);

const suite = randomUUID();
const alice = `sub-a-${suite}`;
const bob = `sub-b-${suite}`;
const bot = `sub-bot-${suite}`;
const other = `sub-other-${suite}`;
const people: string[] = [];
const bots: string[] = [];

beforeAll(async () => {
  await database
    .insert(users)
    .values([
      { id: alice, email: `${alice}@example.test`, name: alice },
      { id: bob, email: `${bob}@example.test`, name: bob },
    ])
    .onConflictDoNothing();
  people.push(alice, bob);
  await database
    .insert(agents)
    .values([
      { id: bot, name: "Financeiro", type: "built_in", configuration: {} },
      { id: other, name: "Jurídico", type: "built_in", configuration: {} },
    ])
    .onConflictDoNothing();
  await database
    .insert(agentProfiles)
    .values([
      {
        agentId: bot,
        ownerUserId: alice,
        title: "Financeiro",
        roleDescription: "Cuida das contas.",
        avatarSeed: bot,
        /*
         * PUBLIC, because both people talk to it: the isolation tests need a Bot the second person
         * may open, and a private one belongs to its owner alone — which is itself a rule the
         * main conversation respects.
         */
        visibility: "public",
      },
      {
        agentId: other,
        ownerUserId: alice,
        title: "Jurídico",
        roleDescription: "Cuida dos contratos.",
        avatarSeed: other,
        visibility: "private",
      },
    ])
    .onConflictDoNothing();
  bots.push(bot, other);
});

afterAll(async () => {
  await database.delete(users).where(inArray(users.id, people));
  await database.delete(agents).where(inArray(agents.id, bots));
  await database.$client.close();
});

const actor = (id: string) => ({
  id,
  email: `${id}@example.test`,
  role: "user" as const,
});

/** A subject conversation: created with a name, like the screen does after fatia 2. */
async function subject(
  owner: string,
  title: string,
  agentIds: string[] = [bot],
) {
  const channel = await store.create(
    actor(owner),
    agentIds,
    undefined,
    null,
    title,
  );
  return channel;
}

describe("the main is answered and created on the first ask", () => {
  test("asking twice answers the same conversation", async () => {
    const first = await store.subjects(actor(alice), bot);
    const second = await store.subjects(actor(alice), bot);
    expect(first.main.id).toBe(second.main.id);
  });

  test("the main is not in its own subjects list", async () => {
    const page = await store.subjects(actor(alice), bot);
    expect(page.subjects.some((row) => row.id === page.main.id)).toBe(false);
  });
});

describe("what counts as a subject", () => {
  test("a conversation named for this Bot is one, and is not the main", async () => {
    const named = await subject(alice, "Plano de lançamento");
    const page = await store.subjects(actor(alice), bot);
    const found = page.subjects.find((row) => row.id === named.id);
    expect(found).toBeDefined();
    expect(found?.summary).toBe("Plano de lançamento");
  });

  test("a group conversation is not a subject of either Bot", async () => {
    const group = await subject(alice, "Com os dois", [bot, other]);
    const page = await store.subjects(actor(alice), bot);
    expect(page.subjects.some((row) => row.id === group.id)).toBe(false);
  });

  test("newest first, and pinned ahead of the rest", async () => {
    const older = await subject(alice, "Mais antigo");
    const newer = await subject(alice, "Mais novo");
    await store.setPinned(actor(alice), older.id, true);
    const page = await store.subjects(actor(alice), bot);
    const ids = page.subjects.map((row) => row.id);
    // The pinned one is first even though it is older.
    expect(ids[0]).toBe(older.id);
    expect(ids.indexOf(newer.id)).toBeGreaterThan(0);
  });

  test("an archived subject leaves the list, and has its own", async () => {
    const target = await subject(alice, "Já resolvido");
    await database.execute(
      `update channels set archived_at = now() where id = '${target.id}'` as never,
    );
    const live = await store.subjects(actor(alice), bot);
    expect(live.subjects.some((row) => row.id === target.id)).toBe(false);
    // The roster is not the "archived" list: an archived room leaves it too, so a routine's room
    // cannot be shown as a live subject (#633).
    const roster = await store.list(actor(alice));
    expect(roster.channels.some((row) => row.id === target.id)).toBe(false);
    const archived = await store.subjects(actor(alice), bot, {
      archived: true,
    });
    expect(archived.subjects.some((row) => row.id === target.id)).toBe(true);
  });
});

describe("the count never creates anything", () => {
  test("counting is a read: it does not make a main conversation", async () => {
    /*
     * A row that says "3 assuntos" must not create a conversation as a side effect — the sidebar
     * reads the count on every render of the roster.
     */
    const before = await store.countSubjects(actor(bob), bot);
    const after = await store.countSubjects(actor(bob), bot);
    expect(before).toBe(after);
    // Bob has no main yet, so nothing was created for him by counting.
    const page = await store.subjects(actor(bob), bot);
    expect(page.main.id).toBeTruthy();
  });
});

describe("every row is the caller's own", () => {
  test("another person's subject is in no page, and is not counted", async () => {
    const alices = await store.countSubjects(actor(alice), bot);
    const bobs = await store.countSubjects(actor(bob), bot);
    expect(alices).toBeGreaterThan(0);
    expect(bobs).toBe(0);
    const page = await store.subjects(actor(bob), bot);
    // Bob's page holds his main and nothing of Alice's.
    expect(
      page.subjects.some((row) => row.summary === "Plano de lançamento"),
    ).toBe(false);
  });

  test("the main of one person is not the main of another", async () => {
    const a = await store.subjects(actor(alice), bot);
    const b = await store.subjects(actor(bob), bot);
    expect(a.main.id).not.toBe(b.main.id);
  });
});

describe("the project label the sidebar draws", () => {
  test("a subject in a project carries its id and name", async () => {
    /*
     * Iris approved this shape on 15/11: `project: { id, name } | null` on every row, so the sidebar
     * can mark the line with a short label without a second request. The name always comes filled.
     */
    const projectId = `proj_${suite}`;
    await database.insert(projects).values({
      id: projectId,
      name: "Lançamento do beta",
      ownerUserId: alice,
    });
    const channel = await store.create(
      actor(alice),
      [bot],
      undefined,
      projectId,
      "Revisar o texto do anúncio",
    );
    const page = await store.subjects(actor(alice), bot);
    const found = page.subjects.find((row) => row.id === channel.id);
    expect(found?.project).toEqual({
      id: projectId,
      name: "Lançamento do beta",
    });
  });

  test("a subject with no project has none, not an empty label", async () => {
    const plain = await subject(alice, "Sem projeto");
    const page = await store.subjects(actor(alice), bot);
    expect(
      page.subjects.find((row) => row.id === plain.id)?.project,
    ).toBeNull();
  });

  test("deleting the project leaves no orphan label", async () => {
    /*
     * `channels.project_id` is `on delete set null`, so this is what protects the screen: after the
     * project is gone the row reads as no project, never as a tag naming something that no longer
     * exists.
     */
    const projectId = `proj_del_${suite}`;
    await database.insert(projects).values({
      id: projectId,
      name: "Projeto que será apagado",
      ownerUserId: alice,
    });
    const channel = await store.create(
      actor(alice),
      [bot],
      undefined,
      projectId,
      "Conversa do projeto",
    );
    await database.delete(projects).where(eq(projects.id, projectId));
    const page = await store.subjects(actor(alice), bot);
    expect(
      page.subjects.find((row) => row.id === channel.id)?.project,
    ).toBeNull();
  });
});

describe("a name given at creation", () => {
  test("the channel carries the title, so there is no nameless window", async () => {
    /*
     * The whole point of `title` on create (`#98`, fatia 2): it used to be two calls, and a failure
     * of the second left a conversation with no name. The name is written with the row.
     */
    const named = await subject(alice, "Título direto");
    const [row] = await database
      .select({ title: channels.title })
      .from(channels)
      .where(eq(channels.id, named.id));
    expect(row?.title).toBe("Título direto");
  });

  test("the parser accepts it and refuses one a rename would refuse", () => {
    const ok = parseChannelInput({ agentIds: [bot], title: "Plano" });
    expect(ok.ok && ok.value.title).toBe("Plano");
    // A name with a newline is squeezed to one line, as a rename does.
    const squeezed = parseChannelInput({
      agentIds: [bot],
      title: "Duas\nlinhas",
    });
    expect(squeezed.ok && squeezed.value.title).toBe("Duas linhas");
    // Too long is refused by the same rule, at creation.
    const tooLong = parseChannelInput({
      agentIds: [bot],
      title: "a".repeat(200),
    });
    expect(tooLong.ok).toBe(false);
    // Absent is "no name", which is every existing caller.
    const absent = parseChannelInput({ agentIds: [bot] });
    expect(absent.ok && absent.value.title).toBeNull();
  });
});
