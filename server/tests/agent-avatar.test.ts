import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { createAgentProfileStore } from "../src/agents/profile-store";
import type { AgentActor } from "../src/agents/profile-types";
import { createAgentRoutes, parseAgentInput } from "../src/agents/routes";
import type { AppVariables } from "../src/auth/guards";
import { createDatabase } from "../src/db/client";
import { agentAvatars, users } from "../src/db/schema";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `avatar-${randomUUID()}`;
const createdUsers: string[] = [];
const store = createAgentProfileStore(database, undefined);

afterEach(async () => {
  await database
    .delete(agentAvatars)
    .where(sql`${agentAvatars.agentId} like ${`${prefix}%`}`);
  for (const id of createdUsers.splice(0))
    await database.delete(users).where(eq(users.id, id));
});

afterAll(async () => {
  await database.$client.close();
});

async function person(role: "admin" | "user"): Promise<AgentActor> {
  const id = `${prefix}-user-${randomUUID()}`;
  await database
    .insert(users)
    .values({ id, email: `${id}@example.test`, name: "Avatar Tester" });
  createdUsers.push(id);
  return { id, role };
}

async function bot(owner: AgentActor, visibility: "public" | "private") {
  return await store.create(owner, {
    name: `Avatar ${randomUUID()}`,
    title: "Tester",
    roleDescription: "Tests an avatar.",
    visibility,
    systemPrompt: "Test.",
  });
}

/** A real 1x1 PNG. */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=",
  "base64",
);

describe("the chosen face seed", () => {
  test("accepts the picker's turno seed and refuses anything else", () => {
    const base = {
      name: "Face",
      title: "Tester",
      roleDescription: "Tests.",
      visibility: "public",
    };
    expect(parseAgentInput({ ...base, avatarSeed: "turno:rose:2" }).ok).toBe(
      true,
    );
    expect(parseAgentInput({ ...base, avatarSeed: "turno:rose:3" }).ok).toBe(
      false,
    );
    expect(parseAgentInput({ ...base, avatarSeed: "not-a-face" }).ok).toBe(
      false,
    );
  });
});

describe("a Bot's picture", () => {
  test("uploads, serves and removes raw bytes, and the profile carries the URL", async () => {
    const owner = await person("admin");
    const agent = await bot(owner, "private");
    const app = new Hono<{ Variables: AppVariables }>();
    app.use("*", async (context, next) => {
      context.set("actor", owner);
      await next();
    });
    app.route(
      "/api/agents",
      createAgentRoutes(store, async (_c, next) => next()),
    );

    const upload = await app.request(`/api/agents/${agent.id}/avatar`, {
      method: "POST",
      headers: { "content-type": "image/png" },
      body: PNG,
    });
    expect(upload.status).toBe(200);
    const body = (await upload.json()) as { avatarImageUrl: string | null };
    expect(body.avatarImageUrl).toContain(`/api/agents/${agent.id}/avatar?v=`);

    const served = await app.request(`/api/agents/${agent.id}/avatar`);
    expect(served.status).toBe(200);
    expect(served.headers.get("content-type")).toBe("image/png");
    expect(Buffer.from(await served.arrayBuffer())).toEqual(PNG);

    const profile = await store.get(owner, agent.id);
    expect(profile?.avatarImageUrl).toBe(body.avatarImageUrl);

    const removed = await app.request(`/api/agents/${agent.id}/avatar`, {
      method: "DELETE",
    });
    expect(removed.status).toBe(204);
    expect((await store.get(owner, agent.id))?.avatarImageUrl).toBeNull();
    expect(await store.getAvatar(owner, agent.id)).toBeNull();
  });

  test("refuses somebody who cannot manage the Bot and a body that is not an image", async () => {
    const owner = await person("admin");
    const other = await person("user");
    const agent = await bot(owner, "private");

    await expect(
      store.setAvatar(other, agent.id, { mimeType: "image/png", bytes: PNG }),
    ).rejects.toBeTruthy();

    const app = new Hono<{ Variables: AppVariables }>();
    app.use("*", async (context, next) => {
      context.set("actor", owner);
      await next();
    });
    app.route(
      "/api/agents",
      createAgentRoutes(store, async (_c, next) => next()),
    );
    const refused = await app.request(`/api/agents/${agent.id}/avatar`, {
      method: "POST",
      headers: { "content-type": "image/png" },
      body: Buffer.from("not a picture"),
    });
    expect(refused.status).toBe(415);
    const tooBig = await app.request(`/api/agents/${agent.id}/avatar`, {
      method: "POST",
      headers: { "content-type": "image/png" },
      body: Buffer.alloc(256 * 1024 + 1, 0),
    });
    expect(tooBig.status).toBe(413);
  });
});
