import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import type { AppVariables } from "../src/auth/guards";
import { createModelAccountsRoutes } from "../src/model-accounts/routes";

/**
 * #415, rounds 2 and 3 — how `GET /api/me/model-accounts` gets its pool.
 *
 * Round 2 made the Python calls cheaper (`list-all` from two providers up). Round 3 removed Python
 * from the READ entirely: the pool is a JSON file in the scope's `HERMES_HOME`, and reading it costs
 * a millisecond. What these tests pin is the order of preference — files first, helper only when a
 * file cannot be vouched for — and that a fallback is not a failure.
 *
 * The pool counters are the point: "did not spawn Python" is not observable in a response.
 */

type Deps = Parameters<typeof createModelAccountsRoutes>[0];

let homes = "";

beforeAll(async () => {
  homes = await mkdtemp(join(tmpdir(), "pool-read-"));
});

afterAll(async () => {
  await rm(homes, { recursive: true, force: true });
});

/** A scope home with a pool file for the given providers. */
async function homeWith(name: string, providers: string[]): Promise<string> {
  const home = join(homes, name);
  await mkdir(home, { recursive: true });
  await writeFile(
    join(home, "auth.json"),
    JSON.stringify({
      credential_pool: Object.fromEntries(
        providers.map((provider) => [
          provider,
          [
            {
              id: `${provider}-1`,
              label: "Conta",
              auth_type: "api_key",
              priority: 0,
              last_status: "ok",
              last_status_at: 1795291656,
              api_key: "not-a-real-key",
            },
          ],
        ]),
      ),
    }),
  );
  await writeFile(
    join(home, "config.yaml"),
    "auth:\n  adopt_external_logins: false\n",
  );
  return home;
}

const EMPTY_POOL = { accounts: [], strategy: "fill_first", createdId: null };

function appWith(input: {
  providers: string[];
  home: (
    scope: { kind: "company" } | { kind: "person"; userId: string },
  ) => Promise<string>;
  invoke: (provider: string, operation: string) => Promise<unknown>;
}) {
  const calls: string[] = [];
  const routes = createModelAccountsRoutes({
    pool: {
      invoke: async (_scope: unknown, provider: string, operation: string) => {
        calls.push(`${provider}/${operation}`);
        return input.invoke(provider, operation);
      },
      homeFor: input.home,
    } as never,
    store: {
      list: async () =>
        input.providers.map((provider, index) => ({
          provider,
          poolEntryId: `${provider}-1`,
          id: `row-${index}`,
        })),
      strategies: async () => new Map(),
      update: async () => undefined,
    } as never,
    requireUser: async (_context, next) => next(),
    company: false,
    personalEnabled: () => true,
    subscriptions: () => true,
  } as Deps);
  const app = new Hono<{ Variables: AppVariables }>();
  app.use("*", async (context, next) => {
    context.set("actor", { id: "person-1", role: "user" } as never);
    await next();
  });
  app.route("/api/me/model-accounts", routes);
  return { app, calls };
}

describe("reading the pool", () => {
  test("three providers are read from files, with no Python at all", async () => {
    const home = await homeWith("three", ["openai", "anthropic", "openrouter"]);
    const { app, calls } = appWith({
      providers: ["openai", "anthropic", "openrouter"],
      home: async () => home,
      invoke: async () => EMPTY_POOL,
    });

    const response = await app.request(
      "http://turno.test/api/me/model-accounts",
    );
    expect(response.status).toBe(200);
    // The whole round-3 point: nothing was spawned.
    expect(calls).toEqual([]);
    const body = (await response.json()) as {
      accounts: { provider: string }[];
    };
    expect(body.accounts.map((account) => account.provider).sort()).toEqual([
      "anthropic",
      "openai",
      "openrouter",
    ]);
  });

  test("one provider is also read from files", async () => {
    const home = await homeWith("one", ["openai"]);
    const { app, calls } = appWith({
      providers: ["openai"],
      home: async () => home,
      invoke: async () => EMPTY_POOL,
    });

    expect(
      (await app.request("http://turno.test/api/me/model-accounts")).status,
    ).toBe(200);
    expect(calls).toEqual([]);
  });

  test("a pool file this build cannot read falls back to the helper, and says so", async () => {
    const home = join(homes, "broken");
    await mkdir(home, { recursive: true });
    // Valid JSON, unknown shape: an entry without an id is newer than this reader.
    await writeFile(
      join(home, "auth.json"),
      JSON.stringify({ credential_pool: { openai: [{ label: "sem id" }] } }),
    );
    const said: string[] = [];
    const realWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      said.push(args.map(String).join(" "));
    };
    try {
      const { app, calls } = appWith({
        providers: ["openai"],
        home: async () => home,
        invoke: async () => EMPTY_POOL,
      });
      expect(
        (await app.request("http://turno.test/api/me/model-accounts")).status,
      ).toBe(200);
      // The helper answered for that request — the single-provider path, as the round-2
      // measurement requires (the batch call is slower with one provider).
      expect(calls).toEqual(["openai/list"]);
      // …and the fallback was recorded, without pool contents.
      expect(said.some((line) => line.includes("pool-read-fallback"))).toBe(
        true,
      );
      expect(said.join(" ")).not.toContain("sem id");
    } finally {
      console.warn = realWarn;
    }
  });

  test("a home that cannot be resolved falls back instead of failing the screen", async () => {
    const { app, calls } = appWith({
      providers: ["openai", "anthropic"],
      home: async () => {
        throw new Error("unsafe_profile_home");
      },
      invoke: async () => EMPTY_POOL,
    });

    const response = await app.request(
      "http://turno.test/api/me/model-accounts",
    );
    expect(response.status).toBe(200);
    // Both went to the helper: an unusable home is not a reason to answer with nothing.
    expect(calls.length).toBeGreaterThan(0);
  });

  test("the helper is still used when the batch call is unavailable", async () => {
    const home = await homeWith("batch-broken", ["openai", "anthropic"]);
    await writeFile(join(home, "auth.json"), "{ nao e json");
    const { app, calls } = appWith({
      providers: ["openai", "anthropic"],
      home: async () => home,
      invoke: async (_provider, operation) => {
        if (operation === "list-all") throw new Error("invalid_operation");
        return EMPTY_POOL;
      },
    });

    expect(
      (await app.request("http://turno.test/api/me/model-accounts")).status,
    ).toBe(200);
    // Batch first, then one per provider — the older-image path still works.
    expect(calls).toEqual(["all/list-all", "openai/list", "anthropic/list"]);
  });
});
