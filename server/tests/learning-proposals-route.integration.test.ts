import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { inArray } from "drizzle-orm";
import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import { createAuditStore } from "../src/audit";
import type { AppVariables } from "../src/auth/guards";
import { createDatabase } from "../src/db/client";
import { skills, users } from "../src/db/schema";
import { createPluginRoutes } from "../src/plugins/routes";
import { createPluginStore } from "../src/plugins/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * THE ROUTE THE SETTINGS SCREEN READS (`LEARN-LOOP`, #115, fatia 2).
 *
 * WHY THIS FILE EXISTS. The first version of the screen called `GET /api/plugins/skills`, which does
 * not exist — and its test used a fixture that answered anyway, so the screen was blank in the mounted
 * app while the test passed. This calls the REAL router, with the real store and a migrated database,
 * so the route's existence is part of what is being proved.
 *
 * THE TWO RULES THAT MATTER:
 * 1. A person sees their OWN pending proposals, with their text, because they are the one deciding.
 * 2. They see nobody else's — not the other person's pending row, not an approved one, and not a
 *    deployment-wide skill somebody installed.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const store = createPluginStore({
  database,
  deploymentId: "proposals-route",
  auditStore: createAuditStore(database),
  credentials: {} as never,
  encryptionKey: "a".repeat(64),
  policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
  brokerProvider: "composio",
  approvalGate: (async () => ({ replay: undefined })) as never,
});

const suite = randomUUID();
const alice = `prop-route-a-${suite}`;
const bob = `prop-route-b-${suite}`;
const people: string[] = [];
const slugs = [
  `proposta-a-${suite}`,
  `proposta-b-${suite}`,
  `aprovada-a-${suite}`,
  `do-bot-${suite}`,
];

const signedIn =
  (id: string): MiddlewareHandler<{ Variables: AppVariables }> =>
  async (c, next) => {
    c.set("actor", { id, email: `${id}@example.test`, role: "user" } as never);
    await next();
  };

/** The real router, mounted the way the server mounts it. */
const routeFor = (actor: string) =>
  new Hono<{ Variables: AppVariables }>().route(
    "/api/plugins",
    createPluginRoutes(store, signedIn(actor), async () => true),
  );

beforeAll(async () => {
  await database
    .insert(users)
    .values([
      { id: alice, email: `${alice}@example.test`, name: alice },
      { id: bob, email: `${bob}@example.test`, name: bob },
    ])
    .onConflictDoNothing();
  people.push(alice, bob);
  await store.installSkill({
    slug: slugs[0] as string,
    title: "Relatório semanal",
    summary: "O resumo de sexta.",
    instructions: "1. Leia os números.\n2. Escreva três parágrafos.",
    ownerUserId: alice,
    by: alice,
    status: "pending",
  });
  await store.installSkill({
    slug: slugs[1] as string,
    title: "Resumo de reunião",
    summary: "Da transcrição às decisões.",
    instructions: "Liste as decisões e as pendências.",
    ownerUserId: bob,
    by: bob,
    status: "pending",
  });
  // A skill Alice already accepted: not a proposal any more.
  await store.installSkill({
    slug: slugs[2] as string,
    title: "Ata de reunião",
    summary: "Já aprovada.",
    instructions: "Resuma.",
    ownerUserId: alice,
    by: alice,
  });
  // A deployment-wide skill, which no person proposes and nobody decides here.
  await store.installSkill({
    slug: slugs[3] as string,
    title: "Do Bot embarcado",
    summary: "Instalada com a imagem.",
    instructions: "Regras da casa.",
    ownerUserId: null,
    by: "deployment",
  });
});

afterAll(async () => {
  await database.delete(skills).where(inArray(skills.slug, slugs));
  await database.delete(users).where(inArray(users.id, people));
  await database.$client.close();
});

describe("GET /api/plugins/skills/proposals", () => {
  test("the route exists and answers the caller's own pending proposals", async () => {
    /*
     * The existence is half the assertion: the screen's first version called a route that was not
     * there, and a fixture hid it. A 404 here is the exact bug this test exists for.
     */
    const response = await routeFor(alice).request(
      "/api/plugins/skills/proposals",
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      proposals: Array<{ slug: string; title: string; instructions: string }>;
    };
    const mine = body.proposals.map((row) => row.slug);
    expect(mine).toContain(slugs[0] as string);
    // With the text, because this person is the one deciding.
    const proposal = body.proposals.find((row) => row.slug === slugs[0]);
    expect(proposal?.instructions).toContain("Leia os números");
  });

  test("another person's proposal is not in the answer", async () => {
    const response = await routeFor(alice).request(
      "/api/plugins/skills/proposals",
    );
    const body = (await response.json()) as {
      proposals: Array<{ slug: string }>;
    };
    const mine = body.proposals.map((row) => row.slug);
    expect(mine).not.toContain(slugs[1] as string);
    // Bob sees his own, and not Alice's.
    const bobs = (await (
      await routeFor(bob).request("/api/plugins/skills/proposals")
    ).json()) as { proposals: Array<{ slug: string }> };
    expect(bobs.proposals.map((row) => row.slug)).toEqual([slugs[1] as string]);
  });

  test("an approved skill and a deployment-wide one are not proposals", async () => {
    const response = await routeFor(alice).request(
      "/api/plugins/skills/proposals",
    );
    const body = (await response.json()) as {
      proposals: Array<{ slug: string }>;
    };
    const mine = body.proposals.map((row) => row.slug);
    expect(mine).not.toContain(slugs[2] as string);
    expect(mine).not.toContain(slugs[3] as string);
  });

  test("accepting through the real route publishes it, and it leaves the list", async () => {
    /*
     * THE WHOLE FLOW, through the two routes the screen uses: list, decide, list again. This is what
     * the fixture could not prove.
     */
    const before = (await (
      await routeFor(bob).request("/api/plugins/skills/proposals")
    ).json()) as { proposals: Array<{ slug: string }> };
    expect(before.proposals.map((row) => row.slug)).toContain(
      slugs[1] as string,
    );

    const accepted = await routeFor(bob).request(
      `/api/plugins/skills/${slugs[1]}/proposal`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ decision: "accept" }),
      },
    );
    expect(accepted.status).toBe(200);

    const after = (await (
      await routeFor(bob).request("/api/plugins/skills/proposals")
    ).json()) as { proposals: Array<{ slug: string }> };
    expect(after.proposals.map((row) => row.slug)).not.toContain(
      slugs[1] as string,
    );
    // And it is a real skill now.
    const readable = await store.readableSkill({
      slug: slugs[1] as string,
      actorId: bob,
    });
    expect(readable?.instructions).toBe("Liste as decisões e as pendências.");
  });
});
