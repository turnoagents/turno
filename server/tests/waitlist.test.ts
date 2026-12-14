import { describe, expect, test } from "bun:test";
import { Hono, type MiddlewareHandler } from "hono";
import type { AppVariables } from "../src/auth/guards";
import type { DeploymentConfig } from "../src/config";
import type { EmailMessage } from "../src/email";
import { createOriginGuard } from "../src/request-trust";
import { createWaitlistRateLimiter } from "../src/waitlist/rate-limit";
import {
  createWaitlistAdminRoutes,
  createWaitlistRoutes,
} from "../src/waitlist/routes";
import type { WaitlistInput } from "../src/waitlist/store";

const site = "https://site.test";
const json = { accept: "application/json" };

function fixture(limit = 5) {
  const saved: WaitlistInput[] = [];
  /*
   * The two steps of the beta form (#615): the store hands the first one a single-use token, and
   * the second one is answered here so the route's contract is the real one. The tests below are
   * about the first step; the token and the profile have their own file.
   */
  const store = {
    create: async (input: WaitlistInput) => {
      saved.push(input);
      return { id: `id-${saved.length}` };
    },
    issueProfileToken: async (entryId: string) => ({
      token: `token-for-${entryId}`,
      expiresAt: new Date(Date.now() + 30 * 60_000),
    }),
    completeProfile: async () => null,
    list: async () => saved,
  };
  const limiter = createWaitlistRateLimiter({ limit, windowMs: 1000 });
  const app = new Hono();
  app.route(
    "/",
    createWaitlistRoutes({
      store,
      siteOrigin: site,
      limiter,
      clientKey: () => "198.51.100.7",
    }),
  );
  return { app, saved };
}

function form(fields: Record<string, string>) {
  return new URLSearchParams(fields).toString();
}

describe("waitlist", () => {
  test("stores the e-mail form and answers 201 without echoing it", async () => {
    const { app, saved } = fixture();
    const response = await app.request("/", {
      method: "POST",
      headers: { ...json, "content-type": "application/x-www-form-urlencoded" },
      body: form({ origem: "empresas-ia-inclusa", email: "ana@empresa.test" }),
    });
    expect(response.status).toBe(201);
    const text = await response.text();
    expect(text).not.toContain("ana@empresa.test");
    const body = JSON.parse(text) as { ok: boolean; token?: string };
    expect(body.ok).toBe(true);
    // The address form carries the single-use link that completes it (#615).
    expect(body.token).toBe("token-for-id-1");
    expect(saved[0]).toMatchObject({
      origin: "empresas-ia-inclusa",
      email: "ana@empresa.test",
    });
  });

  test("stores the full trial form", async () => {
    const { app, saved } = fixture();
    const response = await app.request("/", {
      method: "POST",
      headers: { ...json, "content-type": "application/x-www-form-urlencoded" },
      body: form({
        origem: "empresas-tarde-de-prova",
        empresa: "Padaria do Zé",
        nome: "Zé",
        contato: "ze@padaria.test",
        tamanho: "4 a 10",
        rotina: "cobrar boleto vencido",
        onde_roda: "no nosso servidor",
      }),
    });
    expect(response.status).toBe(201);
    expect(saved[0]).toMatchObject({
      origin: "empresas-tarde-de-prova",
      company: "Padaria do Zé",
      name: "Zé",
      contact: "ze@padaria.test",
      size: "4 a 10",
      routine: "cobrar boleto vencido",
      whereRuns: "no nosso servidor",
    });
  });

  test("stores the site beta form with its language, defaulting an unknown one to Portuguese", async () => {
    const { app, saved } = fixture(10);
    for (const [idioma, expected] of [
      ["en", "en"],
      ["pt-BR", "pt-BR"],
      ["fr", "pt-BR"],
      ["", "pt-BR"],
    ] as const) {
      const response = await app.request("/", {
        method: "POST",
        headers: {
          ...json,
          "content-type": "application/x-www-form-urlencoded",
        },
        body: form({
          origem: "site-beta",
          email: `beta-${expected}-${idioma || "empty"}@empresa.test`,
          idioma,
        }),
      });
      expect(response.status).toBe(201);
      expect(saved.at(-1)).toMatchObject({
        origin: "site-beta",
        email: `beta-${expected}-${idioma || "empty"}@empresa.test`,
        locale: expected,
      });
    }
  });

  test("the site beta form refuses an invalid e-mail and ignores the honeypot", async () => {
    const { app, saved } = fixture();
    const invalid = await app.request("/", {
      method: "POST",
      headers: { ...json, "content-type": "application/x-www-form-urlencoded" },
      body: form({ origem: "site-beta", email: "not-an-email", idioma: "en" }),
    });
    expect(invalid.status).toBe(400);
    const honeypot = await app.request("/", {
      method: "POST",
      headers: { ...json, "content-type": "application/x-www-form-urlencoded" },
      body: form({
        origem: "site-beta",
        email: "bot@empresa.test",
        idioma: "en",
        website: "https://spam.example",
      }),
    });
    expect(honeypot.status).toBe(201);
    expect(saved).toHaveLength(0);
  });

  test("refuses an invalid origin or an invalid e-mail", async () => {
    const { app, saved } = fixture();
    for (const fields of [
      { origem: "outra", email: "ana@empresa.test" },
      { origem: "empresas-ia-inclusa", email: "not-an-email" },
      { origem: "empresas-ia-inclusa", email: "" },
      { origem: "site-beta", email: "not-an-email", idioma: "en" },
      {
        origem: "empresas-tarde-de-prova",
        empresa: "X",
        nome: "Y",
        contato: "z",
        tamanho: "1 a 3",
        rotina: "r",
        onde_roda: "lugar nenhum",
      },
    ]) {
      const response = await app.request("/", {
        method: "POST",
        headers: {
          ...json,
          "content-type": "application/x-www-form-urlencoded",
        },
        body: form(fields),
      });
      expect(response.status).toBe(400);
    }
    expect(saved).toHaveLength(0);
  });

  test("accepts multipart and refuses a body over the limit", async () => {
    const { app, saved } = fixture();
    const data = new FormData();
    data.set("origem", "empresas-ia-inclusa");
    data.set("email", "ana@empresa.test");
    const multipart = await app.request("/", {
      method: "POST",
      headers: { accept: "application/json" },
      body: data,
    });
    expect(multipart.status).toBe(201);
    expect(saved).toHaveLength(1);

    const tooBig = await app.request("/", {
      method: "POST",
      headers: { ...json, "content-type": "application/x-www-form-urlencoded" },
      body: `origem=empresas-ia-inclusa&email=ana%40empresa.test&x=${"a".repeat(20_000)}`,
    });
    expect(tooBig.status).toBe(413);
  });

  test("a honeypot hit looks successful and stores nothing", async () => {
    const { app, saved } = fixture();
    const response = await app.request("/", {
      method: "POST",
      headers: { ...json, "content-type": "application/x-www-form-urlencoded" },
      body: form({
        origem: "empresas-ia-inclusa",
        email: "bot@example.test",
        website: "https://spam.example",
      }),
    });
    expect(response.status).toBe(201);
    expect(saved).toHaveLength(0);
  });

  test("the rate limit refuses the next submission from the same caller", async () => {
    const { app, saved } = fixture(2);
    for (let index = 0; index < 2; index += 1) {
      const response = await app.request("/", {
        method: "POST",
        headers: {
          ...json,
          "content-type": "application/x-www-form-urlencoded",
        },
        body: form({
          origem: "empresas-ia-inclusa",
          email: `ana${index}@empresa.test`,
        }),
      });
      expect(response.status).toBe(201);
    }
    const refused = await app.request("/", {
      method: "POST",
      headers: { ...json, "content-type": "application/x-www-form-urlencoded" },
      body: form({ origem: "empresas-ia-inclusa", email: "ana@empresa.test" }),
    });
    expect(refused.status).toBe(429);
    expect(saved).toHaveLength(2);
  });

  test("a browser form without JavaScript gets the 303", async () => {
    const { app } = fixture();
    const response = await app.request("/", {
      method: "POST",
      headers: {
        accept: "text/html",
        "content-type": "application/x-www-form-urlencoded",
      },
      body: form({ origem: "empresas-ia-inclusa", email: "ana@empresa.test" }),
    });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      "empresas.html?enviado=1#prova",
    );
  });

  test("CORS is open only to SITE_ORIGIN", async () => {
    const { app } = fixture();
    const preflight = await app.request("/", {
      method: "OPTIONS",
      headers: { origin: site },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe(site);

    const allowed = await app.request("/", {
      method: "POST",
      headers: {
        ...json,
        origin: site,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: form({ origem: "site-beta", email: "beta@empresa.test" }),
    });
    expect(allowed.status).toBe(201);
    expect(allowed.headers.get("access-control-allow-origin")).toBe(site);

    const other = await app.request("/", {
      method: "POST",
      headers: {
        ...json,
        origin: "https://outro.test",
        "content-type": "application/x-www-form-urlencoded",
      },
      body: form({ origem: "empresas-ia-inclusa", email: "ana@empresa.test" }),
    });
    expect(other.status).toBe(403);
  });

  test("the admin read admits an administrator and refuses a member", async () => {
    const saved: WaitlistInput[] = [
      {
        origin: "empresas-ia-inclusa",
        email: "ana@empresa.test",
        company: null,
        name: null,
        contact: null,
        size: null,
        routine: null,
        whereRuns: null,
        locale: null,
      },
    ];
    const store = {
      list: async () => saved,
      find: async () => null,
    };
    const as = (role: "admin" | "user") =>
      new Hono<{ Variables: AppVariables }>().route(
        "/",
        createWaitlistAdminRoutes({
          store,
          requireUser: (async (context, next) => {
            context.set("actor", {
              id: "owner",
              email: "owner@example.test",
              role,
            });
            await next();
          }) as MiddlewareHandler<{ Variables: AppVariables }>,
        }),
      );
    expect((await as("admin").request("/")).status).toBe(200);
    expect((await as("user").request("/")).status).toBe(403);
  });
});

describe("waitlist rate limiter", () => {
  test("the window frees a caller after it passes", () => {
    let now = 0;
    const limiter = createWaitlistRateLimiter({
      limit: 2,
      windowMs: 1000,
      now: () => now,
    });
    expect(limiter.take("ip")).toBe(true);
    expect(limiter.take("ip")).toBe(true);
    expect(limiter.take("ip")).toBe(false);
    now = 1001;
    expect(limiter.take("ip")).toBe(true);
  });
});

describe("waitlist limits behind a proxy", () => {
  function appWith(options: {
    limit?: number;
    key?: () => string;
    siteOrigins?: string[];
    invalidLimit?: number;
    globalLimit?: number;
  }) {
    const saved: WaitlistInput[] = [];
    const store = {
      create: async (input: WaitlistInput) => {
        saved.push(input);
        return { id: `id-${saved.length}` };
      },
      list: async () => saved,
    };
    const app = new Hono();
    app.route(
      "/",
      createWaitlistRoutes({
        store,
        siteOrigins: options.siteOrigins ?? [site],
        limiter: createWaitlistRateLimiter({
          limit: options.limit ?? 5,
          windowMs: 1000,
        }),
        clientKey: options.key ?? (() => "198.51.100.7"),
        ...(options.invalidLimit === undefined
          ? {}
          : {
              invalidLimiter: createWaitlistRateLimiter({
                limit: options.invalidLimit,
                windowMs: 1000,
              }),
            }),
        ...(options.globalLimit === undefined
          ? {}
          : {
              globalLimiter: createWaitlistRateLimiter({
                limit: options.globalLimit,
                windowMs: 1000,
              }),
            }),
      }),
    );
    return { app, saved };
  }

  const post = (app: Hono, fields: Record<string, string>, origin = site) =>
    app.request("/", {
      method: "POST",
      headers: {
        ...json,
        ...(origin ? { origin } : {}),
        "content-type": "application/x-www-form-urlencoded",
      },
      body: form(fields),
    });

  test("six different clients behind one proxy all pass; the same client is refused on the sixth", async () => {
    let n = 0;
    const distinct = appWith({ limit: 5, key: () => `198.51.100.${++n}` });
    for (let index = 0; index < 6; index += 1) {
      expect(
        (
          await post(distinct.app, {
            origem: "empresas-ia-inclusa",
            email: `ana${index}@empresa.test`,
          })
        ).status,
      ).toBe(201);
    }

    const same = appWith({ limit: 5, key: () => "198.51.100.7" });
    for (let index = 0; index < 5; index += 1) {
      expect(
        (
          await post(same.app, {
            origem: "empresas-ia-inclusa",
            email: `bia${index}@empresa.test`,
          })
        ).status,
      ).toBe(201);
    }
    expect(
      (
        await post(same.app, {
          origem: "empresas-ia-inclusa",
          email: "bia5@empresa.test",
        })
      ).status,
    ).toBe(429);
  });

  test("an invalid post does not spend a valid submitter's quota", async () => {
    const { app, saved } = appWith({ limit: 1, invalidLimit: 10 });
    expect(
      (await post(app, { origem: "site-beta", email: "not-an-email" })).status,
    ).toBe(400);
    expect(
      (await post(app, { origem: "site-beta", email: "ok@empresa.test" }))
        .status,
    ).toBe(201);
    expect(saved).toHaveLength(1);
  });

  test("invalid attempts have their own looser ceiling", async () => {
    const { app } = appWith({ invalidLimit: 1 });
    expect(
      (await post(app, { origem: "site-beta", email: "not-an-email" })).status,
    ).toBe(400);
    expect(
      (await post(app, { origem: "site-beta", email: "not-an-email" })).status,
    ).toBe(429);
  });

  test("the global ceiling stops distributed valid traffic", async () => {
    let n = 0;
    const { app } = appWith({
      key: () => `198.51.100.${++n}`,
      globalLimit: 1,
    });
    expect(
      (
        await post(app, {
          origem: "empresas-ia-inclusa",
          email: "um@empresa.test",
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await post(app, {
          origem: "empresas-ia-inclusa",
          email: "dois@empresa.test",
        })
      ).status,
    ).toBe(429);
  });

  test("apex and www are both allowed and the requested origin is echoed; a third is refused", async () => {
    const apex = "https://turnoagents.com";
    const www = "https://www.turnoagents.com";
    const { app } = appWith({ siteOrigins: [apex, www] });
    for (const origin of [apex, www]) {
      const response = await post(
        app,
        { origem: "site-beta", email: "beta@empresa.test" },
        origin,
      );
      expect(response.status).toBe(201);
      expect(response.headers.get("access-control-allow-origin")).toBe(origin);
    }
    expect(
      (
        await post(
          app,
          { origem: "site-beta", email: "beta@empresa.test" },
          "https://outro.test",
        )
      ).status,
    ).toBe(403);
  });

  test("an empty origin list keeps the old behaviour: the cross-site guard decides", async () => {
    const saved: WaitlistInput[] = [];
    const app = new Hono();
    app.use(
      "/*",
      createOriginGuard({
        browserOrigins: [],
        recorder: undefined,
      } as unknown as Pick<DeploymentConfig, "browserOrigins" | "recorder">),
    );
    app.route(
      "/",
      createWaitlistRoutes({
        store: {
          create: async (input) => {
            saved.push(input);
            return { id: String(saved.length) };
          },
        },
        siteOrigins: [],
        limiter: createWaitlistRateLimiter({ limit: 5, windowMs: 1000 }),
        clientKey: () => "198.51.100.7",
      }),
    );

    // Same host: the guard admits it and the route no longer refuses an unlisted origin itself.
    const sameHost = await app.request("/", {
      method: "POST",
      headers: {
        ...json,
        host: "site.test",
        origin: "https://site.test",
        "content-type": "application/x-www-form-urlencoded",
      },
      body: form({ origem: "site-beta", email: "beta@empresa.test" }),
    });
    expect(sameHost.status).toBe(201);
    expect(sameHost.headers.get("access-control-allow-origin")).toBeNull();
    expect(saved).toHaveLength(1);

    // Another site: the guard, not the route, refuses it, exactly as before SITE_ORIGINS.
    const foreign = await app.request("/", {
      method: "POST",
      headers: {
        ...json,
        host: "site.test",
        origin: "https://outro.test",
        "sec-fetch-site": "cross-site",
        "content-type": "application/x-www-form-urlencoded",
      },
      body: form({ origem: "site-beta", email: "outra@empresa.test" }),
    });
    expect(foreign.status).toBe(403);
    expect(saved).toHaveLength(1);

    // A preflight from any origin is still answered, without granting CORS.
    const preflight = await app.request("/", {
      method: "OPTIONS",
      headers: { origin: "https://outro.test" },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBeNull();
  });
});

describe("the site's two waitlist steps through the cross-site guard (#615)", () => {
  /*
   * The second step is a page of the site's own form, posted from the site's origin, exactly as the
   * first one is. The guard learns the path by name, and only from the configured site origins: a
   * path under the list that is not one of the two steps stays closed.
   */
  function fixture() {
    const saved: WaitlistInput[] = [];
    const spent = new Set<string>();
    const app = new Hono();
    app.use(
      "/api/*",
      createOriginGuard(
        {
          browserOrigins: ["https://app.test"],
          recorder: undefined,
        } as unknown as Pick<DeploymentConfig, "browserOrigins" | "recorder">,
        site,
      ),
    );
    app.route(
      "/api/lista-espera",
      createWaitlistRoutes({
        store: {
          create: async (input) => {
            saved.push(input);
            return { id: `id-${saved.length}` };
          },
          issueProfileToken: async (entryId) => ({
            token: `token-${entryId}`,
            expiresAt: new Date(Date.now() + 60_000),
          }),
          completeProfile: async (token) => {
            if (spent.has(token) || !token.startsWith("token-")) return null;
            spent.add(token);
            return { entryId: token.slice("token-".length) };
          },
        },
        siteOrigins: [site],
        limiter: createWaitlistRateLimiter({ limit: 50, windowMs: 60_000 }),
        clientKey: () => "198.51.100.7",
      }),
    );
    return { app, saved };
  }

  test("the second step from the site is admitted, and the token works once", async () => {
    const { app } = fixture();
    const first = await app.request("/api/lista-espera", {
      method: "POST",
      headers: {
        ...json,
        host: "turno.test",
        origin: site,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: form({ origem: "site-beta", email: "beta@empresa.test" }),
    });
    expect(first.status).toBe(201);
    const { token } = (await first.json()) as { token: string };

    const second = await app.request("/api/lista-espera/perfil", {
      method: "POST",
      headers: {
        ...json,
        host: "turno.test",
        origin: site,
        "content-type": "application/json",
      },
      body: JSON.stringify({ token, perfil: "empresa-11-50" }),
    });
    // The guard admits the path; the route answers the token, not a 403 from the front door.
    expect(second.status).toBe(200);

    const again = await app.request("/api/lista-espera/perfil", {
      method: "POST",
      headers: {
        ...json,
        host: "turno.test",
        origin: site,
        "content-type": "application/json",
      },
      body: JSON.stringify({ token, perfil: "empresa-11-50" }),
    });
    expect(again.status).toBe(410);
  });

  test("the second step from another origin is still refused", async () => {
    const { app } = fixture();
    const foreign = await app.request("/api/lista-espera/perfil", {
      method: "POST",
      headers: {
        ...json,
        host: "turno.test",
        origin: "https://outro.test",
        "sec-fetch-site": "cross-site",
        "content-type": "application/json",
      },
      body: JSON.stringify({ token: "token-id-1" }),
    });
    expect(foreign.status).toBe(403);
  });

  test("a path under the list that is not one of the two steps stays closed", async () => {
    const { app } = fixture();
    const under = await app.request("/api/lista-espera/perfil/extra", {
      method: "POST",
      headers: {
        ...json,
        host: "turno.test",
        origin: site,
        "content-type": "application/json",
      },
      body: "{}",
    });
    expect(under.status).toBe(403);
  });
});

describe("waitlist honeypot quota", () => {
  test("the honeypot spends only the invalid bucket, and still answers 201", async () => {
    const saved: WaitlistInput[] = [];
    const app = new Hono();
    app.route(
      "/",
      createWaitlistRoutes({
        store: {
          create: async (input) => {
            saved.push(input);
            return { id: String(saved.length) };
          },
        },
        siteOrigins: [site],
        limiter: createWaitlistRateLimiter({ limit: 1, windowMs: 1000 }),
        invalidLimiter: createWaitlistRateLimiter({
          limit: 0,
          windowMs: 1000,
        }),
        clientKey: () => "198.51.100.7",
      }),
    );
    for (let index = 0; index < 2; index += 1) {
      const response = await app.request("/", {
        method: "POST",
        headers: {
          ...json,
          "content-type": "application/x-www-form-urlencoded",
        },
        body: form({
          origem: "empresas-ia-inclusa",
          email: "bot@empresa.test",
          website: "https://spam.example",
        }),
      });
      expect(response.status).toBe(201);
    }
    const valid = await app.request("/", {
      method: "POST",
      headers: { ...json, "content-type": "application/x-www-form-urlencoded" },
      body: form({
        origem: "empresas-ia-inclusa",
        email: "person@empresa.test",
      }),
    });
    expect(valid.status).toBe(201);
    expect(saved).toHaveLength(1);
  });
});

describe("waitlist global safety versus one caller", () => {
  test("a caller at its own ceiling does not spend the global budget for a new caller", async () => {
    const saved: WaitlistInput[] = [];
    let key = "198.51.100.1";
    const app = new Hono();
    app.route(
      "/",
      createWaitlistRoutes({
        store: {
          create: async (input) => {
            saved.push(input);
            return { id: String(saved.length) };
          },
        },
        siteOrigins: [site],
        limiter: createWaitlistRateLimiter({ limit: 1, windowMs: 1000 }),
        globalLimiter: createWaitlistRateLimiter({
          limit: 3,
          windowMs: 1000,
        }),
        clientKey: () => key,
      }),
    );
    const post = async (email: string) =>
      app.request("/", {
        method: "POST",
        headers: {
          ...json,
          "content-type": "application/x-www-form-urlencoded",
        },
        body: form({ origem: "empresas-ia-inclusa", email }),
      });

    expect((await post("a1@empresa.test")).status).toBe(201);
    expect((await post("a2@empresa.test")).status).toBe(429);
    expect((await post("a3@empresa.test")).status).toBe(429);
    key = "198.51.100.2";
    expect((await post("b1@empresa.test")).status).toBe(201);
    expect(saved).toHaveLength(2);
  });
});

describe("waitlist Resend notifications", () => {
  test("sends admin alert and visitor confirmation for site-beta and empresas-tarde-de-prova", async () => {
    const saved: WaitlistInput[] = [];
    const sent: Array<{
      message: EmailMessage;
      skipRateLimit?: boolean;
    }> = [];
    const app = new Hono();
    app.route(
      "/",
      createWaitlistRoutes({
        store: {
          create: async (input) => {
            saved.push(input);
            return { id: String(saved.length) };
          },
          issueProfileToken: async () => ({
            token: "tok-1",
            expiresAt: new Date(Date.now() + 60_000),
          }),
          completeProfile: async () => "ok",
        },
        siteOrigins: [site],
        limiter: createWaitlistRateLimiter({ limit: 10, windowMs: 60_000 }),
        clientKey: () => "198.51.100.9",
        notify: {
          email: {
            configured: true,
            sendMessage: async (message, opts) => {
              sent.push({
                message,
                ...(opts?.skipRateLimit ? { skipRateLimit: true } : {}),
              });
              return { id: `msg-${sent.length}` };
            },
          },
          adminEmails: ["ceo@turnoagents.com"],
          appUrl: "https://app.turnoagents.com",
        },
      }),
    );

    const betaRes = await app.request("/", {
      method: "POST",
      headers: {
        ...json,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: form({
        origem: "site-beta",
        email: "lead@example.com",
        idioma: "en",
      }),
    });
    expect(betaRes.status).toBe(201);
    expect(sent).toHaveLength(2);
    expect(sent[0]?.message.template).toBe("waitlist-alert");
    expect(sent[0]?.message.to).toBe("ceo@turnoagents.com");
    expect(sent[0]?.skipRateLimit).toBe(true);
    expect(sent[1]?.message.template).toBe("waitlist-received");
    expect(sent[1]?.message.to).toBe("lead@example.com");
    expect(sent[1]?.message.subject).toBe("You're on the Turno beta waitlist");

    const waRes = await app.request("/", {
      method: "POST",
      headers: {
        ...json,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: form({
        origem: "empresas-tarde-de-prova",
        empresa: "Padaria Silva",
        nome: "Carlos",
        contato: "+55 11 91234-5678",
        tamanho: "4 a 10",
        rotina: "cobrar boleto vencido",
        onde_roda: "no meu computador",
        idioma: "pt-BR",
      }),
    });
    expect(waRes.status).toBe(201);
    expect(sent).toHaveLength(3);
    expect(sent[2]?.message.template).toBe("waitlist-alert");
    expect(sent[2]?.message.text).toContain("Padaria Silva");
    expect(sent[2]?.message.text).toContain("+55 11 91234-5678");
    expect(sent[2]?.message.text).toContain("cobrar boleto vencido");

    const emailTrialRes = await app.request("/", {
      method: "POST",
      headers: {
        ...json,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: form({
        origem: "empresas-tarde-de-prova",
        empresa: "Oficina Lemos",
        nome: "Ana",
        contato: "ana@oficinalemos.com.br",
        tamanho: "11 a 25",
        rotina: "responder clientes no WhatsApp",
        onde_roda: "no nosso servidor",
        idioma: "pt-BR",
      }),
    });
    expect(emailTrialRes.status).toBe(201);
    expect(sent).toHaveLength(5);
    expect(sent[3]?.message.template).toBe("waitlist-alert");
    expect(sent[4]?.message.template).toBe("waitlist-received");
    expect(sent[4]?.message.to).toBe("ana@oficinalemos.com.br");
    expect(sent[4]?.message.text).toContain("Oficina Lemos");
  });

  test("a Resend failure never fails the 201 waitlist signup", async () => {
    const app = new Hono();
    app.route(
      "/",
      createWaitlistRoutes({
        store: {
          create: async () => ({ id: "row-1" }),
          issueProfileToken: async () => ({
            token: "tok-1",
            expiresAt: new Date(Date.now() + 60_000),
          }),
          completeProfile: async () => "ok",
        },
        siteOrigins: [site],
        limiter: createWaitlistRateLimiter({ limit: 5, windowMs: 60_000 }),
        clientKey: () => "198.51.100.10",
        notify: {
          email: {
            configured: true,
            sendMessage: async () => {
              throw new Error("Resend 503");
            },
          },
          adminEmails: ["ceo@turnoagents.com"],
          appUrl: "https://app.turnoagents.com",
        },
      }),
    );
    const res = await app.request("/", {
      method: "POST",
      headers: {
        ...json,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: form({ origem: "site-beta", email: "safe@example.com" }),
    });
    expect(res.status).toBe(201);
  });
});
