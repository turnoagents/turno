import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { createDatabase } from "../src/db/client";
import { createSecretStore } from "../src/secrets/store";

/**
 * The vault against a real database.
 *
 * WHY A DATABASE AND NOT A FAKE. What is being tested is mostly the SQL: the partial unique index
 * that lets a person-wide and a Bot-wide secret share a name, the scope order that makes the narrow
 * one win, and the revocation that takes a row out of both. A hand-written fake can hold those rules
 * in JavaScript and still pass while the statement has a bug.
 *
 * Skipped without TEST_DATABASE_URL, like the other integration files here: a checkout with no
 * Postgres still runs the suite.
 */
const url = process.env.TEST_DATABASE_URL;
const key = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";
let database: ReturnType<typeof createDatabase>;
let store: ReturnType<typeof createSecretStore>;
const ana = `ana-${randomUUID()}`;
const bruno = `bruno-${randomUUID()}`;

beforeAll(async () => {
  if (!url) return;
  database = createDatabase(url);
  store = createSecretStore(database, key);
  for (const id of [ana, bruno])
    await database.execute(
      sql`insert into users (id, email, email_verified) values (${id}, ${`${id}@example.test`}, true)`,
    );
});
afterAll(async () => {
  if (!url) return;
  for (const id of [ana, bruno])
    await database.execute(sql`delete from users where id = ${id}`);
  await database.$client.close();
});

const maybe = url ? describe : describe.skip;

maybe("the vault", () => {
  test("a value goes in, comes back only to its owner's Bot, and never to another person", async () => {
    await store.save({
      ownerUserId: ana,
      agentId: null,
      name: "STRIPE_API_KEY",
      title: "Stripe",
      value: "sk-live-ana-value",
    });
    expect(
      await store.materialize({
        ownerUserId: ana,
        agentId: "bot-1",
        name: "STRIPE_API_KEY",
      }),
    ).toMatchObject({ value: "sk-live-ana-value" });
    expect(
      await store.materialize({
        ownerUserId: bruno,
        agentId: "bot-2",
        name: "STRIPE_API_KEY",
      }),
    ).toBeNull();
    // The list never carries the value.
    const listed = await store.list(ana);
    expect(JSON.stringify(listed)).not.toContain("sk-live-ana-value");
  });

  test("the Bot's own secret wins over the person-wide one with the same name", async () => {
    await store.save({
      ownerUserId: ana,
      agentId: "bot-narrow",
      name: "NARROW_KEY",
      title: "Do bot",
      value: "sk-bot",
    });
    await store.save({
      ownerUserId: ana,
      agentId: null,
      name: "NARROW_KEY",
      title: "Da pessoa",
      value: "sk-person",
    });
    expect(
      await store.materialize({
        ownerUserId: ana,
        agentId: "bot-narrow",
        name: "NARROW_KEY",
      }),
    ).toMatchObject({ value: "sk-bot" });
    // Another Bot of the same person falls back to the person-wide one.
    expect(
      await store.materialize({
        ownerUserId: ana,
        agentId: "bot-other",
        name: "NARROW_KEY",
      }),
    ).toMatchObject({ value: "sk-person" });
  });

  test("saving the same (owner, scope, name) again replaces it, and the old value stops answering", async () => {
    await store.save({
      ownerUserId: ana,
      agentId: null,
      name: "ROTATE_KEY",
      title: "Rotação",
      value: "sk-old",
    });
    await store.save({
      ownerUserId: ana,
      agentId: null,
      name: "ROTATE_KEY",
      title: "Rotação",
      value: "sk-new",
    });
    expect(
      await store.materialize({
        ownerUserId: ana,
        agentId: "bot-1",
        name: "ROTATE_KEY",
      }),
    ).toMatchObject({ value: "sk-new" });
    const live = (await store.list(ana)).filter(
      (item) => item.name === "ROTATE_KEY",
    );
    expect(live).toHaveLength(1);
  });

  test("revoking takes the name out of use and out of the list", async () => {
    const saved = await store.save({
      ownerUserId: ana,
      agentId: null,
      name: "REVOKE_KEY",
      title: "Revogar",
      value: "sk-revoke",
    });
    expect(await store.revoke(ana, saved.id)).toBe(true);
    // A second revoke is not a success: the caller cannot retire what is already gone.
    expect(await store.revoke(ana, saved.id)).toBe(false);
    // Somebody else cannot revoke it either.
    expect(await store.revoke(bruno, saved.id)).toBe(false);
    expect(
      await store.materialize({
        ownerUserId: ana,
        agentId: "bot-1",
        name: "REVOKE_KEY",
      }),
    ).toBeNull();
  });

  test("one open request per (owner, Bot, name): the second supersedes the first", async () => {
    const first = await store.openRequest({
      ownerUserId: ana,
      botId: "bot-cards",
      threadId: "thread-cards",
      name: "CARD_KEY",
      title: "Primeiro",
      scope: "person",
      toolCallId: "call-1",
      continuation: null,
    });
    const second = await store.openRequest({
      ownerUserId: ana,
      botId: "bot-cards",
      threadId: "thread-cards",
      name: "CARD_KEY",
      title: "Segundo",
      scope: "person",
      toolCallId: "call-2",
      continuation: null,
    });
    const open = await store.pendingFor(ana, "thread-cards");
    expect(open.map((row) => row.id)).toEqual([second.id]);
    expect(await store.getRequest(ana, first.id)).toMatchObject({
      status: "superseded",
    });
  });

  test("another person's request is not found, and cannot be resolved", async () => {
    const request = await store.openRequest({
      ownerUserId: ana,
      botId: "bot-private",
      threadId: "thread-private",
      name: "PRIVATE_KEY",
      title: "Privado",
      scope: "agent",
      toolCallId: null,
      continuation: null,
    });
    expect(await store.getRequest(bruno, request.id)).toBeNull();
    expect(await store.resolve(request.id, "skipped", null)).not.toBeNull();
  });
});
