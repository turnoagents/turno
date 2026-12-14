import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inArray } from "drizzle-orm";
import type { MiddlewareHandler } from "hono";
import type { AppVariables } from "../src/auth/guards";
import { createDatabase } from "../src/db/client";
import { modelAccounts, users } from "../src/db/schema";
import { createModelAccountsPool } from "../src/model-accounts/pool";
import { createModelAccountsRoutes } from "../src/model-accounts/routes";
import { createModelAccountStore } from "../src/model-accounts/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const source = process.env.HERMES_TEST_SOURCE;
const python = process.env.HERMES_TEST_PYTHON;
describe.skipIf(!source || !python)(
  "model accounts with postgres and Hermes",
  () => {
    const database = createDatabase(testDatabaseUrl(), TEST_POOL);
    const prefix = `model-accounts-${randomUUID()}`;
    const alice = `${prefix}-alice`;
    const bob = `${prefix}-bob`;
    const companyIds: string[] = [];
    const store = createModelAccountStore(database);
    let root: string;
    let pool: ReturnType<typeof createModelAccountsPool>;
    const fakeFetch = (async (
      _url: string | URL | Request,
      init?: RequestInit,
    ) => {
      const auth = new Headers(init?.headers).get("authorization") ?? "";
      return new Response(null, {
        status: auth.includes("openbot-invalid-control-key") ? 401 : 200,
      });
    }) as typeof fetch;
    function app(id: string, company = false) {
      const requireUser: MiddlewareHandler<{
        Variables: AppVariables;
      }> = async (c, next) => {
        c.set("actor", {
          id,
          email: `${id}@example.test`,
          role: company ? "admin" : "user",
        });
        await next();
      };
      return createModelAccountsRoutes({
        pool,
        store,
        requireUser,
        company,
        personalEnabled: () => true,
        request: fakeFetch,
      });
    }
    const post = (server: ReturnType<typeof app>, label: string) =>
      server.request("/", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          provider: "openrouter",
          type: "api_key",
          label,
          apiKey: `fake-key-${label}`,
        }),
      });
    beforeAll(async () => {
      root = await mkdtemp(join(tmpdir(), "model-accounts-db-"));
      pool = createModelAccountsPool({
        root,
        source: source as string,
        python: python as string,
        script: join(import.meta.dir, "../scripts/hermes-model-accounts.py"),
      });
      await database.insert(users).values([
        { id: alice, email: `${alice}@example.test` },
        { id: bob, email: `${bob}@example.test` },
      ]);
    });
    afterAll(async () => {
      if (companyIds.length)
        await database
          .delete(modelAccounts)
          .where(inArray(modelAccounts.id, companyIds));
      await database.delete(users).where(inArray(users.id, [alice, bob]));
      if (root) await rm(root, { recursive: true, force: true });
    });

    afterAll(async () => {
      await database.$client.close();
    });
    test("persists two isolated personal keys and a separate company account", async () => {
      const a = app(alice);
      const first = await post(a, "First");
      expect(first.status).toBe(201);
      const firstText = await first.text();
      expect(firstText).not.toContain("fake-key-First");
      expect((await post(a, "Second")).status).toBe(201);
      expect((await (await a.request("/")).json()).accounts).toHaveLength(2);
      expect(
        (await (await app(bob).request("/")).json()).accounts,
      ).toHaveLength(0);
      const corporate = await post(app(alice, true), "Corporate");
      expect(corporate.status).toBe(201);
      companyIds.push((await corporate.json()).account.id);
      expect(
        (
          await app(bob).request(`/${JSON.parse(firstText).account.id}`, {
            method: "DELETE",
          })
        ).status,
      ).toBe(404);
      const stored = await store.list({ kind: "person", userId: alice });
      expect(JSON.stringify(stored)).not.toContain("fake-key-");
      const second = stored.find((row) => row.label === "Second");
      expect(second).toBeDefined();
      const moved = await a.request(`/${second?.id}/priority`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ priority: 0 }),
      });
      expect(moved.status).toBe(200);
      const strategy = await a.request("/strategy", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          provider: "openrouter",
          strategy: "round_robin",
        }),
      });
      expect(strategy.status).toBe(200);
      const refreshed = await (await a.request("/")).json();
      expect(refreshed.strategies.openrouter).toBe("round_robin");
      expect(refreshed.accounts[0].label).toBe("Second");
      expect(
        (
          await a.request(`/${JSON.parse(firstText).account.id}`, {
            method: "DELETE",
          })
        ).status,
      ).toBe(200);
    }, 20000);
    test("subscription rows persist for their owner, and the database refuses any other kind", async () => {
      const row = await store.create(
        { kind: "person", userId: alice },
        {
          provider: "openai-codex",
          label: "Assinatura",
          poolEntryId: `${prefix}-codex-entry`,
          priority: 0,
          kind: "subscription",
        },
      );
      expect(row.kind).toBe("subscription");
      expect(
        (await store.list({ kind: "person", userId: alice })).some(
          (item) => item.id === row.id && item.kind === "subscription",
        ),
      ).toBe(true);
      await expect(
        (async () => {
          await database.insert(modelAccounts).values({
            ownerType: "person",
            ownerUserId: alice,
            provider: "openai-codex",
            label: "Invalido",
            kind: "oauth" as "api_key",
            poolEntryId: `${prefix}-bogus`,
            priority: 1,
          });
        })(),
      ).rejects.toThrow();
    });
  },
);
