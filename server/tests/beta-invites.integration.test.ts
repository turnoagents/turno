import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import { createAuth } from "../src/auth";
import type { AppVariables } from "../src/auth/guards";
import { createBetaInviteRoutes } from "../src/beta/invite-routes";
import { createBetaInviteStore } from "../src/beta/invites";
import type { DeploymentConfig } from "../src/config";
import { loadConfig } from "../src/config";
import { createDatabase } from "../src/db/client";
import { betaInvites, users } from "../src/db/schema";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { testEnvironment } from "./support/environment";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `beta-${randomUUID()}`;
const adminEmail = `${prefix}-admin@example.test`;

afterEach(async () => {
  await database
    .delete(betaInvites)
    .where(sql`${betaInvites.email} like ${`${prefix}%`}`);
  await database.delete(users).where(sql`${users.email} like ${`${prefix}%`}`);
});

afterAll(async () => {
  await database.$client.close();
});

function signedIn(
  role: "admin" | "user",
): MiddlewareHandler<{ Variables: AppVariables }> {
  return async (context, next) => {
    context.set("actor", {
      id: `${prefix}-${role}`,
      email: role === "admin" ? adminEmail : `${prefix}-user@example.test`,
      role,
    });
    await next();
  };
}

function appFor(
  store: ReturnType<typeof createBetaInviteStore>,
  role: "admin" | "user",
) {
  const app = new Hono<{ Variables: AppVariables }>();
  app.route(
    "/api/admin/beta-invites",
    createBetaInviteRoutes({ store }, signedIn(role)),
  );
  return app;
}

describe("beta invites", () => {
  test("normalizes, adds one or many, lists and removes without deleting a person", async () => {
    const store = createBetaInviteStore(database);
    const app = appFor(store, "admin");
    const first = await app.request("/api/admin/beta-invites", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        emails: [
          `  ${prefix.toUpperCase()}-One@Example.Test `,
          `${prefix}-one@example.test`,
          "not-an-email",
        ],
        note: "primeiro lote",
      }),
    });
    expect(first.status).toBe(201);
    const firstBody = (await first.json()) as {
      added: string[];
      invalid: string[];
    };
    expect(firstBody.added).toEqual([`${prefix}-one@example.test`]);
    expect(firstBody.invalid).toEqual(["not-an-email"]);
    expect(
      await store.isInvited(`${prefix.toUpperCase()}-ONE@example.test`),
    ).toBe(true);

    const list = await app.request("/api/admin/beta-invites");
    expect(list.status).toBe(200);
    const listed = (await list.json()) as { invites: { email: string }[] };
    expect(
      listed.invites
        .map((item) => item.email)
        .filter((email) => email.startsWith(prefix)),
    ).toEqual([`${prefix}-one@example.test`]);

    const second = await app.request("/api/admin/beta-invites", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        emails: [`${prefix}-one@example.test`, `${prefix}-two@example.test`],
      }),
    });
    expect(second.status).toBe(201);
    const secondBody = (await second.json()) as {
      added: string[];
      existing: string[];
    };
    expect(secondBody.added).toEqual([`${prefix}-two@example.test`]);
    expect(secondBody.existing).toEqual([`${prefix}-one@example.test`]);

    const removed = await app.request(
      `/api/admin/beta-invites/${encodeURIComponent(`${prefix}-one@example.test`)}`,
      { method: "DELETE" },
    );
    expect(removed.status).toBe(200);
    expect((await removed.json()) as { removed: boolean }).toMatchObject({
      removed: true,
    });
    expect(await store.isInvited(`${prefix}-one@example.test`)).toBe(false);
    expect(await store.isInvited(`${prefix}-two@example.test`)).toBe(true);
  });

  test("a non-administrator is refused by every route", async () => {
    const store = createBetaInviteStore(database);
    const app = appFor(store, "user");
    for (const init of [
      { method: "GET" },
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ emails: [`${prefix}-x@example.test`] }),
      },
      {
        method: "DELETE",
      },
    ] as const) {
      const response = await app.request(
        init.method === "DELETE"
          ? `/api/admin/beta-invites/${encodeURIComponent(`${prefix}-x@example.test`)}`
          : "/api/admin/beta-invites",
        init,
      );
      expect(response.status).toBe(403);
    }
    expect(await store.isInvited(`${prefix}-x@example.test`)).toBe(false);
  });

  test("the hook admits an invite and an initial administrator, refuses the rest and audits", async () => {
    const store = createBetaInviteStore(database);
    await store.addMany(adminEmail, [`${prefix}-guest@example.test`]);
    const audit: { payload?: Record<string, unknown> }[] = [];
    const config = {
      auth: {
        baseUrl: "http://localhost:3001",
        secret: "a-test-secret-at-least-32-characters-long",
        trustedOrigins: ["http://localhost:3000"],
        initialAdminEmails: [adminEmail],
        allowedEmailDomains: [],
        signupInviteOnly: true,
        signupInviteRequestUrl: "https://turno.test/acesso",
      },
      keyEncryptionKey: "a-test-key-encryption-key",
    } as DeploymentConfig;
    const auth = createAuth(
      config,
      database,
      undefined,
      {
        insert: async (event) => {
          audit.push(event as { payload?: Record<string, unknown> });
        },
      },
      {
        isInvited: (email) => store.isInvited(email),
      },
    );
    const context = await auth.$context;
    const before = context.options.databaseHooks?.user?.create?.before;
    expect(typeof before).toBe("function");
    const hookContext = {
      getHeader: (name: string) =>
        name.toLowerCase() === "accept-language" ? "pt-BR" : null,
    };
    const user = (email: string) =>
      ({
        id: randomUUID(),
        email,
        name: "Pessoa Teste",
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      }) as never;

    await expect(
      before?.(user(`${prefix}-guest@example.test`), hookContext as never),
    ).resolves.toBeTruthy();
    await expect(
      before?.(user(adminEmail.toUpperCase()), hookContext as never),
    ).resolves.toBeTruthy();
    let refused: unknown;
    try {
      await before?.(
        user(`${prefix}-stranger@example.test`),
        hookContext as never,
      );
    } catch (error) {
      refused = error;
    }
    expect(refused).toBeInstanceOf(Error);
    expect((refused as Error).message).toBe(
      "O Turno está em beta fechada. Peça acesso em https://turno.test/acesso",
    );
    expect(audit.at(-1)?.payload).toMatchObject({ reason: "not invited" });
    const rows = await database
      .select({ id: users.id })
      .from(users)
      .where(sql`${users.email} like ${`${prefix}%`}`);
    expect(rows).toEqual([]);
  });

  test("Google, Microsoft and password all reach the same create gate", async () => {
    const base = {
      baseUrl: "http://localhost:3001",
      secret: "a-test-secret-at-least-32-characters-long",
      trustedOrigins: ["http://localhost:3000"],
      initialAdminEmails: [adminEmail],
      allowedEmailDomains: [],
      signupInviteOnly: true,
    };
    const providers = [
      {
        ...base,
        google: { clientId: "google-id", clientSecret: "google-secret" },
      },
      {
        ...base,
        microsoft: {
          clientId: "microsoft-id",
          clientSecret: "microsoft-secret",
          tenantId: "common",
          apiScope: "api://microsoft-id/.default",
          allowedClients: [],
        },
      },
      { ...base, password: true as const },
    ];
    for (const authConfig of providers) {
      const auth = createAuth(
        {
          auth: authConfig,
          keyEncryptionKey: "a-test-key-encryption-key",
        } as DeploymentConfig,
        database,
        undefined,
        undefined,
        { isInvited: async () => false },
      );
      const context = await auth.$context;
      const before = context.options.databaseHooks?.user?.create?.before;
      expect(typeof before).toBe("function");
      await expect(
        before?.(
          {
            id: randomUUID(),
            email: `${prefix}-provider@example.test`,
            name: "Pessoa Provider",
            emailVerified: true,
            createdAt: new Date(),
            updatedAt: new Date(),
          } as never,
          null,
        ),
      ).rejects.toThrow("Turno is in a closed beta.");
    }
  });

  test("somebody who already has an account still gets a session when the beta is closed", async () => {
    const existing = `${prefix}-existing@example.test`;
    await database.insert(users).values({
      id: `${prefix}-existing`,
      email: existing,
      name: "Pessoa Existente",
    });
    const config = {
      auth: {
        baseUrl: "http://localhost:3001",
        secret: "a-test-secret-at-least-32-characters-long",
        trustedOrigins: ["http://localhost:3000"],
        initialAdminEmails: [adminEmail],
        allowedEmailDomains: [],
        signupInviteOnly: true,
      },
      keyEncryptionKey: "a-test-key-encryption-key",
    } as DeploymentConfig;
    const auth = createAuth(config, database, undefined, undefined, {
      isInvited: async () => false,
    });
    const context = await auth.$context;
    const sessionBefore =
      context.options.databaseHooks?.session?.create?.before;
    expect(typeof sessionBefore).toBe("function");
    const session = {
      id: randomUUID(),
      userId: `${prefix}-existing`,
      token: randomUUID(),
      expiresAt: new Date(Date.now() + 86_400_000),
      createdAt: new Date(),
      updatedAt: new Date(),
    } as never;
    await expect(sessionBefore?.(session, null)).resolves.toBeTruthy();
  });

  test("configuration is off by default, can be switched on, and validates the link", () => {
    const off = loadConfig(testEnvironment());
    expect(off.auth?.signupInviteOnly).toBe(false);
    const on = loadConfig(
      testEnvironment({
        SIGNUP_INVITE_ONLY: "true",
        SIGNUP_INVITE_REQUEST_URL: "https://turno.test/acesso",
      }),
    );
    expect(on.auth?.signupInviteOnly).toBe(true);
    expect(on.auth?.signupInviteRequestUrl).toBe("https://turno.test/acesso");
    expect(() =>
      loadConfig(
        testEnvironment({
          SIGNUP_INVITE_ONLY: "true",
          SIGNUP_INVITE_REQUEST_URL: "not a URL",
        }),
      ),
    ).toThrow("SIGNUP_INVITE_REQUEST_URL must be a valid HTTP(S) URL");
  });
});
