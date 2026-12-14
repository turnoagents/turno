import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, like } from "drizzle-orm";
import { Hono } from "hono";
import { createDatabase } from "../src/db/client";
import { waitlistEntries, waitlistTokens } from "../src/db/schema";
import { createWaitlistRateLimiter } from "../src/waitlist/rate-limit";
import { createWaitlistRoutes } from "../src/waitlist/routes";
import { createWaitlistStore, waitlistTokenHash } from "../src/waitlist/store";
import { TEST_POOL, testDatabaseUrlFrom } from "./support/database";

/**
 * THE TWO STEPS AGAINST A REAL DATABASE (#615).
 *
 * The route tests hold the contract with a store in memory; this one holds what only Postgres can
 * say: that the token is stored as a hash and never as itself, that spending it and writing the
 * profile are one transaction, and that the admin filters read the columns the migration added.
 */

const configured = process.env.TEST_DATABASE_URL?.trim();
const db = configured ? describe : describe.skip;

db("waitlist profile, end to end", () => {
  const database = createDatabase(testDatabaseUrlFrom(process.env), TEST_POOL);
  const store = createWaitlistStore(database);
  const prefix = `qa-615-${randomUUID()}`;
  const app = new Hono();
  app.route(
    "/",
    createWaitlistRoutes({
      store,
      siteOrigin: "https://site.test",
      limiter: createWaitlistRateLimiter({ limit: 500, windowMs: 60_000 }),
      clientKey: () => `${prefix}-caller`,
    }),
  );

  const emailOf = (name: string) => `${prefix}-${name}@example.test`;

  async function signUp(name: string) {
    const response = await app.request("/", {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        origem: "site-beta",
        email: emailOf(name),
        idioma: "pt-BR",
        utm_source: "linkedin",
        utm_medium: "post",
        utm_campaign: "beta",
        utm_content: "li-01-manifesto",
      }).toString(),
    });
    return {
      response,
      body: (await response.json()) as { token?: string; expiresAt?: string },
    };
  }

  function answer(token: string, fields: Record<string, unknown> = {}) {
    return app.request("/perfil", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token, ...fields }),
    });
  }

  async function entryOf(email: string) {
    const [row] = await database
      .select()
      .from(waitlistEntries)
      .where(eq(waitlistEntries.email, email))
      .limit(1);
    return row;
  }

  afterAll(async () => {
    await database
      .delete(waitlistEntries)
      .where(like(waitlistEntries.email, `${prefix}%`));
    // The full trial form has no address; its rows are the ones this run made without one.
    await database
      .delete(waitlistEntries)
      .where(like(waitlistEntries.company, `${prefix}%`));
    // Last, and in this file's only afterAll: the pool outlives the cleanup above, never the file.
    await database.$client.close();
  });

  test("the address is stored first, the profile second, and the link works once", async () => {
    const { response, body } = await signUp("ana");
    expect(response.status).toBe(201);
    expect(typeof body.token).toBe("string");

    const before = await entryOf(emailOf("ana"));
    expect(before?.profile).toBeNull();
    expect(before?.completedAt).toBeNull();
    expect(before?.utmSource).toBe("linkedin");
    expect(before?.utmContent).toBe("li-01-manifesto");

    // The token is a hash in the table, and the token itself appears nowhere.
    const stored = await database
      .select()
      .from(waitlistTokens)
      .where(
        eq(waitlistTokens.tokenHash, waitlistTokenHash(body.token as string)),
      );
    expect(stored).toHaveLength(1);
    expect(stored[0]?.usedAt).toBeNull();
    expect(JSON.stringify(stored)).not.toContain(body.token as string);

    const completed = await answer(body.token as string, {
      perfil: "empresa-11-50",
      area: "operacoes",
      objetivos: ["relatorios", "suporte-interno", "cobranca"],
      ia: ["chatgpt", "gemini"],
      canal: "indicacao",
      livre: "Quero automatizar o fechamento do mês.",
      utm_source: "linkedin",
      utm_medium: "post",
      utm_campaign: "beta-nov",
      utm_content: "li-02-carrossel",
    });
    expect(completed.status).toBe(200);

    const after = await entryOf(emailOf("ana"));
    expect(after).toMatchObject({
      profile: "empresa-11-50",
      area: "operacoes",
      objectives: ["relatorios", "suporte-interno", "cobranca"],
      aiTools: ["chatgpt", "gemini"],
      channel: "indicacao",
      note: "Quero automatizar o fechamento do mês.",
      utmSource: "linkedin",
      utmMedium: "post",
      utmCampaign: "beta-nov",
      utmContent: "li-02-carrossel",
    });
    expect(after?.completedAt).not.toBeNull();

    const spent = await database
      .select()
      .from(waitlistTokens)
      .where(
        eq(waitlistTokens.tokenHash, waitlistTokenHash(body.token as string)),
      );
    expect(spent[0]?.usedAt).not.toBeNull();

    // One write per link, as the SQL says.
    expect(
      (await answer(body.token as string, { perfil: "so-eu" })).status,
    ).toBe(410);
    expect((await entryOf(emailOf("ana")))?.profile).toBe("empresa-11-50");
  });

  test("a token completes its own entry and no other", async () => {
    const first = await signUp("bruno");
    const second = await signUp("carla");
    expect(
      (await answer(first.body.token as string, { perfil: "so-eu" })).status,
    ).toBe(200);
    // Carla never answered; her row is untouched even though both addresses were on the list.
    expect((await entryOf(emailOf("carla")))?.profile).toBeNull();
    expect((await entryOf(emailOf("bruno")))?.profile).toBe("so-eu");
    // Carla's own link still works afterwards.
    expect(
      (await answer(second.body.token as string, { area: "marketing" })).status,
    ).toBe(200);
  });

  test("an expired link writes nothing", async () => {
    const created = await store.create({
      origin: "site-beta",
      email: emailOf("davi"),
      company: null,
      name: null,
      contact: null,
      size: null,
      routine: null,
      whereRuns: null,
      locale: "pt-BR",
    });
    // A minute in the past, not a millisecond: the database clock and this one are not the same
    // clock, and the check is the database's.
    const issued = await store.issueProfileToken(created.id, {
      ttlMs: -60_000,
    });
    expect((await answer(issued.token, { perfil: "mais-50" })).status).toBe(
      410,
    );
    expect((await entryOf(emailOf("davi")))?.profile).toBeNull();
  });

  test("the admin filters read the new columns", async () => {
    // The rows above: ana is 11–50/operations/referral, bruno is just-me, carla is marketing.
    const ops = await store.list(500, { profile: "empresa-11-50" });
    expect(ops.map((row) => row.email)).toContain(emailOf("ana"));
    expect(ops.every((row) => row.profile === "empresa-11-50")).toBe(true);

    const referral = await store.list(500, { channel: "indicacao" });
    expect(referral.map((row) => row.email)).toContain(emailOf("ana"));

    const post = await store.list(500, { utmContent: "li-02" });
    expect(post.map((row) => row.email)).toEqual([emailOf("ana")]);
    const caseInsensitive = await store.list(500, { utmContent: "LI-01" });
    expect(caseInsensitive.map((row) => row.email)).toContain(emailOf("bruno"));

    const marketing = await store.list(500, { area: "marketing" });
    expect(marketing.map((row) => row.email)).toContain(emailOf("carla"));

    const none = await store.list(500, { profile: "mais-50", area: "vendas" });
    expect(none).toEqual([]);
  });
});
