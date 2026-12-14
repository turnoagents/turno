import { describe, expect, test } from "bun:test";
import {
  WAITLIST_NOTE_MAX,
  WAITLIST_OBJECTIVES,
} from "@openbot/shared/waitlist-profile";
import { Hono } from "hono";
import { createWaitlistRateLimiter } from "../src/waitlist/rate-limit";
import {
  createWaitlistAdminRoutes,
  createWaitlistRoutes,
} from "../src/waitlist/routes";
import type {
  WaitlistInput,
  WaitlistProfileInput,
} from "../src/waitlist/store";
import { newWaitlistToken } from "../src/waitlist/store";

/**
 * THE OPTIONAL SECOND STEP (#615), at the route.
 *
 * The first step hands the site a single-use token; the second completes the entry that token
 * names. These cases hold the contract Atlas wires the site to: what a token looks like, that an
 * unknown, spent and expired one are the same answer, that an out-of-list value is a 400, and that
 * the body's email changes nothing.
 */

const site = "https://site.test";
const json = { accept: "application/json" };

type Issued = {
  token: string;
  entryId: string;
  expiresAt: number;
  usedAt: number | null;
};

/** The store, in memory, with the single-use rule the SQL enforces: one write per token. */
function fixture(options: { limit?: number; ttlMs?: number } = {}) {
  const saved: WaitlistInput[] = [];
  const profiles: { entryId: string; input: WaitlistProfileInput }[] = [];
  const issued = new Map<string, Issued>();
  const store = {
    create: async (input: WaitlistInput) => {
      saved.push(input);
      return { id: `id-${saved.length}` };
    },
    issueProfileToken: async (entryId: string) => {
      // Shaped like the real one: 32 random bytes, URL-safe.
      const token = newWaitlistToken();
      issued.set(token, {
        token,
        entryId,
        expiresAt: Date.now() + (options.ttlMs ?? 30 * 60_000),
        usedAt: null,
      });
      return { token, expiresAt: new Date(issued.get(token)!.expiresAt) };
    },
    completeProfile: async (token: string, input: WaitlistProfileInput) => {
      const row = issued.get(token);
      if (!row || row.usedAt !== null || row.expiresAt <= Date.now())
        return null;
      row.usedAt = Date.now();
      profiles.push({ entryId: row.entryId, input });
      return { entryId: row.entryId };
    },
  };
  const app = new Hono();
  app.route(
    "/",
    createWaitlistRoutes({
      store,
      siteOrigin: site,
      // High by default: these cases are about the contract, and one caller makes many calls;
      // the window is what the two rate-limit cases pin down.
      limiter: createWaitlistRateLimiter({
        limit: options.limit ?? 100,
        windowMs: 1000,
      }),
      clientKey: () => "198.51.100.7",
    }),
  );
  return { app, saved, profiles, issued };
}

function form(fields: Record<string, string>) {
  return new URLSearchParams(fields).toString();
}

async function signUp(
  app: Hono,
  email = "ana@empresa.test",
  campaign: Record<string, string> = {
    utm_source: "linkedin",
    utm_medium: "post",
    utm_content: "li-01-manifesto",
  },
) {
  const response = await app.request("/", {
    method: "POST",
    headers: { ...json, "content-type": "application/x-www-form-urlencoded" },
    body: form({ origem: "site-beta", email, idioma: "pt-BR", ...campaign }),
  });
  return { response, body: (await response.json()) as Record<string, unknown> };
}

function profile(app: Hono, body: Record<string, unknown>) {
  return app.request("/perfil", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("waitlist second step", () => {
  test("the first step hands back a single-use token that is not the address", async () => {
    const { app, issued } = fixture();
    const { response, body } = await signUp(app);
    expect(response.status).toBe(201);
    expect(body.ok).toBe(true);
    expect(typeof body.token).toBe("string");
    expect((body.token as string).length).toBeGreaterThan(20);
    expect(body.token).not.toContain("ana@empresa.test");
    expect(typeof body.expiresAt).toBe("string");
    expect(Number.isNaN(Date.parse(body.expiresAt as string))).toBe(false);
    // One row, one link, and the link names that row.
    expect(issued.get(body.token as string)?.entryId).toBe("id-1");
  });

  test("a honeypot hit gets a token-shaped answer and no row", async () => {
    const { app, saved, issued } = fixture();
    const response = await app.request("/", {
      method: "POST",
      headers: { ...json, "content-type": "application/x-www-form-urlencoded" },
      body: form({
        origem: "site-beta",
        email: "bot@empresa.test",
        website: "https://spam.example",
      }),
    });
    expect(response.status).toBe(201);
    const body = (await response.json()) as { token?: string };
    expect(typeof body.token).toBe("string");
    expect(saved).toHaveLength(0);
    // A link nobody issued: it is not in the table, so the second step refuses it.
    expect(issued.size).toBe(0);
    expect((await profile(app, { token: body.token })).status).toBe(410);
  });

  test("a full profile is stored once, and the link cannot be spent twice", async () => {
    const { app, profiles } = fixture();
    const { body } = await signUp(app);
    const token = body.token as string;
    const answer = await profile(app, {
      token,
      perfil: "equipe-2-10",
      area: "vendas",
      objetivos: ["relatorios", "cobranca"],
      ia: ["chatgpt", "claude"],
      canal: "linkedin",
      livre: "  Quero começar pelos relatórios.  ",
      utm_source: "linkedin",
      utm_medium: "post",
      utm_campaign: "beta",
    });
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({ ok: true });
    expect(profiles).toHaveLength(1);
    expect(profiles[0]).toMatchObject({
      entryId: "id-1",
      input: {
        profile: "equipe-2-10",
        area: "vendas",
        objectives: ["relatorios", "cobranca"],
        aiTools: ["chatgpt", "claude"],
        channel: "linkedin",
        note: "Quero começar pelos relatórios.",
        utmSource: "linkedin",
        utmMedium: "post",
        utmCampaign: "beta",
      },
    });

    const again = await profile(app, { token, area: "marketing" });
    expect(again.status).toBe(410);
    expect(profiles).toHaveLength(1);
  });

  test("the post id travels with both steps, and a too-long one is dropped (#615)", async () => {
    const { app, saved, profiles } = fixture();
    const { body } = await signUp(app);
    expect(saved[0]?.utmContent).toBe("li-01-manifesto");
    const answer = await profile(app, {
      token: body.token,
      utm_content: "li-02-carrossel",
    });
    expect(answer.status).toBe(200);
    expect(profiles[0]?.input.utmContent).toBe("li-02-carrossel");

    // Tracking never refuses a person: a value over the ceiling is dropped, not a 400.
    const second = await signUp(app, "bruno@empresa.test", {
      utm_content: "x".repeat(81),
    });
    expect(second.response.status).toBe(201);
    expect(saved[1]?.utmContent).toBeNull();
  });

  test("every field is optional, and an empty one is no answer", async () => {
    const { app, profiles } = fixture();
    const { body } = await signUp(app);
    const answer = await profile(app, { token: body.token });
    expect(answer.status).toBe(200);
    expect(profiles[0]?.input).toMatchObject({
      profile: null,
      area: null,
      objectives: null,
      aiTools: null,
      channel: null,
      note: null,
    });
  });

  test("a value outside its list is a 400 and not a stored answer", async () => {
    const { app, profiles } = fixture();
    const { body } = await signUp(app);
    const token = body.token as string;
    for (const invalid of [
      { perfil: "so-nos" },
      { area: "juridico" },
      { canal: "instagram" },
      { objetivos: ["relatorios", "fotografia"] },
      { objetivos: [...WAITLIST_OBJECTIVES].slice(0, 4) },
      { ia: ["copilot"] },
      { objetivos: "relatorios" },
      { livre: "x".repeat(WAITLIST_NOTE_MAX + 1) },
    ]) {
      const answer = await profile(app, { token, ...invalid });
      expect({ invalid, status: answer.status }).toMatchObject({
        invalid,
        status: 400,
      });
    }
    expect(profiles).toHaveLength(0);
  });

  test("unknown, expired and spent tokens are the same 410", async () => {
    const { app } = fixture({ ttlMs: 40 });
    const { body } = await signUp(app);
    const token = body.token as string;
    const unknown = await profile(app, { token: "not-a-token-that-exists" });
    expect(unknown.status).toBe(410);
    const unknownBody = await unknown.text();

    // Expired: the link's own moment has passed.
    await new Promise((resolve) => setTimeout(resolve, 60));
    const expired = await profile(app, { token, perfil: "so-eu" });
    expect(expired.status).toBe(410);
    expect(await expired.text()).toBe(unknownBody);

    // Spent: a fresh link, used once, then used again.
    const second = await signUp(app);
    const spent = second.body.token as string;
    expect((await profile(app, { token: spent })).status).toBe(200);
    const reused = await profile(app, { token: spent });
    expect(reused.status).toBe(410);
    expect(await reused.text()).toBe(unknownBody);
  });

  test("the body's email changes nothing: only the token names an entry", async () => {
    const { app, profiles } = fixture();
    const { body } = await signUp(app, "ana@empresa.test");
    const answer = await profile(app, {
      token: body.token,
      email: "outra@empresa.test",
      perfil: "so-eu",
    });
    expect(answer.status).toBe(200);
    expect(profiles[0]?.entryId).toBe("id-1");
  });

  test("the second step spends the same window as the first", async () => {
    const { app } = fixture({ limit: 1 });
    const { body } = await signUp(app);
    // The first step already spent this caller's one submission in the window.
    expect((await profile(app, { token: body.token })).status).toBe(429);
  });

  test("the second step refuses an origin the site list does not name", async () => {
    const { app } = fixture();
    const response = await app.request("/perfil", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://elsewhere.test",
      },
      body: JSON.stringify({ token: "whatever" }),
    });
    expect(response.status).toBe(403);
  });

  test("a malformed body is a 400, and a huge one is refused", async () => {
    const { app } = fixture();
    const broken = await app.request("/perfil", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{",
    });
    expect(broken.status).toBe(400);
    const huge = await app.request("/perfil", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: "x", livre: "y".repeat(20 * 1024) }),
    });
    expect(huge.status).toBe(413);
  });

  test("CORS answers the preflight for the second step, and only for the site", async () => {
    const { app } = fixture();
    const allowed = await app.request("/perfil", {
      method: "OPTIONS",
      headers: { origin: site },
    });
    expect(allowed.status).toBe(204);
    expect(allowed.headers.get("access-control-allow-origin")).toBe(site);
    expect(allowed.headers.get("access-control-allow-headers")).toContain(
      "Content-Type",
    );
    const refused = await app.request("/perfil", {
      method: "OPTIONS",
      headers: { origin: "https://elsewhere.test" },
    });
    expect(refused.status).toBe(403);
  });
});

describe("waitlist admin filters", () => {
  function admin() {
    const asked: unknown[] = [];
    const app = new Hono();
    app.route(
      "/",
      createWaitlistAdminRoutes({
        store: {
          list: async (_limit: number, filters: unknown) => {
            asked.push(filters);
            return [];
          },
          find: async () => null,
        },
        requireUser: async (_context, next) => {
          _context.set("actor", {
            id: "admin-1",
            email: "admin@example.test",
            role: "admin",
          } as never);
          await next();
        },
      }),
    );
    return { app, asked };
  }

  test("the three filters reach the store, and none means every row", async () => {
    const { app, asked } = admin();
    expect((await app.request("/")).status).toBe(200);
    expect(asked[0]).toMatchObject({
      profile: null,
      area: null,
      channel: null,
    });
    expect(
      (await app.request("/?perfil=equipe-2-10&area=vendas&canal=indicacao"))
        .status,
    ).toBe(200);
    expect(asked[1]).toMatchObject({
      profile: "equipe-2-10",
      area: "vendas",
      channel: "indicacao",
    });
  });

  test("a filter outside its list is refused rather than ignored", async () => {
    const { app } = admin();
    for (const query of [
      "?perfil=chefe",
      "?area=juridico",
      "?canal=tiktok",
      "?utm_content=" + "x".repeat(81),
    ]) {
      const response = await app.request(`/${query}`);
      expect({ query, status: response.status }).toMatchObject({
        query,
        status: 400,
      });
    }
  });
});
