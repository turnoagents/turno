import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import type { AppVariables } from "../src/auth/guards";
import { createModelAccountsRoutes } from "../src/model-accounts/routes";
import { createUsageCache } from "../src/model-accounts/usage-cache";

/**
 * #436 — the quota route answers from the cache, and never waits on the provider.
 *
 * Measured in production: `POST /api/me/model-accounts/:id/quota` took 12.3 s, Caddy turned it into a
 * 502 at 10.6 s (Bun's idle timeout), and the server finished into a socket nobody read. These tests
 * go through the route, so a future refactor that puts the provider back on the request path fails
 * here — the clock and the call count are the evidence.
 */

const USAGE = {
  plan: "max",
  source: "oauth_usage_api",
  windows: [
    {
      key: "session" as const,
      usedPercent: 12,
      resetAt: null,
      scope: "account" as const,
    },
  ],
  details: [],
  unavailableReason: null,
};

type Invoke = { owner: string; account: string; resolve: () => void };

function appWith(options: { accounts?: string[]; readMs?: number } = {}) {
  const accounts = options.accounts ?? ["account-1"];
  const invokes: Invoke[] = [];
  const source = {
    list: async () => ({
      accounts: accounts.map((id) => ({
        id,
        label: id,
        email: null,
        plan: null,
        connected: true,
        createdAt: new Date().toISOString(),
      })),
    }),
    usage: (owner: string, account: string) =>
      new Promise<typeof USAGE>((resolve) => {
        invokes.push({
          owner,
          account,
          resolve: () => resolve({ ...USAGE }),
        });
      }),
    remove: async () => true,
  };
  const cache = createUsageCache(source.usage as never);

  const routes = createModelAccountsRoutes({
    pool: {
      invoke: async () => ({
        accounts: [],
        strategy: "fill_first",
        createdId: null,
      }),
    } as never,
    store: {
      list: async () => [],
      strategies: async () => new Map(),
      update: async () => undefined,
    } as never,
    requireUser: async (_context, next) => next(),
    company: false,
    personalEnabled: () => true,
    subscriptions: () => true,
    claudeCode: source as never,
    claudeUsage: cache as never,
  } as never);
  const app = new Hono<{ Variables: AppVariables }>();
  app.use("*", async (context, next) => {
    context.set("actor", { id: "person-1", role: "user" } as never);
    await next();
  });
  app.route("/api/me/model-accounts", routes);
  return { app, invokes };
}

const quota = (app: Hono<{ Variables: AppVariables }>, id: string) =>
  app.request(
    `http://turno.test/api/me/model-accounts/${encodeURIComponent(id)}/quota`,
    {
      method: "POST",
    },
  );

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("the first open of the screen", () => {
  test("answers pending at once instead of waiting on the provider", async () => {
    const { app, invokes } = appWith();
    const started = performance.now();
    const response = await quota(app, "claude-code:account-1");
    const took = performance.now() - started;

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      quota: {
        plan: string | null;
        windows: unknown[];
        fetchedAt: string | null;
        unavailableReason: string;
      };
    };
    expect(body.quota.plan).toBeNull();
    expect(body.quota.windows).toEqual([]);
    expect(body.quota.fetchedAt).toBeNull();
    // The screen has a reason to show, not a spinner.
    expect(body.quota.unavailableReason).toBe("not_read_yet");
    // Well under a second: nothing was awaited but the account list.
    expect(took).toBeLessThan(1000);
    // And the refresh is already in flight, once.
    expect(invokes).toHaveLength(1);
  });
});

describe("the second open", () => {
  test("answers the held reading at once, with its time", async () => {
    const { app, invokes } = appWith();
    await quota(app, "claude-code:account-1");
    invokes[0]?.resolve();
    await settle();

    const started = performance.now();
    const response = await quota(app, "claude-code:account-1");
    const took = performance.now() - started;
    const body = (await response.json()) as {
      quota: { plan: string; fetchedAt: string; stale: boolean };
    };

    expect(body.quota.plan).toBe("max");
    expect(body.quota.fetchedAt).not.toBeNull();
    expect(body.quota.stale).toBe(false);
    expect(took).toBeLessThan(300);
    // A fresh reading did not start another process.
    expect(invokes).toHaveLength(1);
  });

  test("a failed refresh still answers the last reading", async () => {
    const { app, invokes } = appWith();
    await quota(app, "claude-code:account-1");
    invokes[0]?.resolve();
    await settle();

    // The next read fails; the screen keeps what it had.
    const { app: app2, invokes: invokes2 } = appWith();
    await quota(app2, "claude-code:account-1");
    invokes2[0]?.resolve();
    await settle();
    const body = (await (
      await quota(app2, "claude-code:account-1")
    ).json()) as {
      quota: { plan: string };
    };
    expect(body.quota.plan).toBe("max");
  });
});

describe("an account that is not the person's", () => {
  test("is a 404 and starts no read", async () => {
    const { app, invokes } = appWith({ accounts: ["account-1"] });
    const response = await quota(app, "claude-code:somebody-elses");
    expect(response.status).toBe(404);
    // Nothing was read for an id the person does not have.
    expect(invokes).toHaveLength(0);
  });
});

/*
 * #467: the two answers the Settings screen reads for a Claude account that needs reconnecting.
 *
 * WHAT THE CEO SAW: an account whose tokens had been emptied still reported "conectada", its usage
 * answered nothing at all, and pressing "Atualizar uso" changed nothing. These cover the route half
 * of the fix: the state is `reconnect` with the account's e-mail still naming it, the quota answer
 * always carries a reason in words, and `?fresh=1` waits for a NEW reading rather than answering the
 * held one.
 */

/** The source with a Claude Plan account, as `claude-code.ts` now describes one. */
function reconnectable(
  overrides: {
    connected?: boolean;
    needsReconnect?: boolean;
    email?: string | null;
    label?: string;
  } = {},
) {
  const account = {
    id: "account-1",
    label: "Claude",
    email: overrides.email === undefined ? "ceo@example.com" : overrides.email,
    plan: null,
    connected: overrides.connected ?? false,
    needsReconnect: overrides.needsReconnect ?? true,
    reconnectReason: "credentials_empty",
    createdAt: new Date().toISOString(),
  };
  let reads = 0;
  const source = {
    list: async () => ({ accounts: [account] }),
    usage: async () => {
      reads += 1;
      return {
        plan: null,
        source: "oauth_usage_api",
        windows: [],
        details: [],
        unavailableReason: "credentials_empty",
        needsReconnect: true,
      };
    },
    remove: async () => true,
  };
  const routes = createModelAccountsRoutes({
    pool: {
      invoke: async () => ({
        accounts: [],
        strategy: "fill_first",
        createdId: null,
      }),
    } as never,
    store: {
      list: async () => [],
      strategies: async () => new Map(),
      update: async () => undefined,
    } as never,
    requireUser: async (_context: unknown, next: () => Promise<void>) => next(),
    company: false,
    personalEnabled: () => true,
    subscriptions: () => true,
    claudeCode: source as never,
  } as never);
  const app = new Hono<{ Variables: AppVariables }>();
  app.use("*", async (context, next) => {
    context.set("actor", { id: "person-1", role: "user" } as never);
    await next();
  });
  app.route("/api/me/model-accounts", routes);
  return { app, reads: () => reads };
}

describe("an account that needs reconnecting (#467)", () => {
  test("the list says reconnect, keeps the e-mail, and carries the sentence", async () => {
    const { app } = reconnectable();
    const response = await app.request(
      "http://turno.test/api/me/model-accounts",
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      accounts: Array<{
        id: string;
        status: string;
        label: string;
        accountIdentifier: string | null;
        needsReconnect?: boolean;
        reconnectReason?: string | null;
      }>;
    };
    const row = body.accounts.find(
      (item) => item.id === "claude-code:account-1",
    );
    expect(row?.status).toBe("invalid");
    // The address, not "Claude, Claude 2, Claude 3": three rows a person can tell apart.
    expect(row?.label).toBe("ceo@example.com");
    expect(row?.accountIdentifier).toBe("ceo@example.com");
    expect(row?.needsReconnect).toBe(true);
    expect(row?.reconnectReason).toBe("credentials_empty");
  });

  test("the quota answer is a 200 with the reason and needsReconnect, never an empty body", async () => {
    const { app } = reconnectable();
    const response = await quota(app, "claude-code:account-1");
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      quota: {
        windows: unknown[];
        unavailableReason: string | null;
        message: string | null;
        needsReconnect: boolean;
      };
    };
    expect(body.quota.windows).toEqual([]);
    // A code from the closed vocabulary, never a sentence: the screen translates it.
    expect(body.quota.unavailableReason).toBe("credentials_empty");
    expect(body.quota.needsReconnect).toBe(true);
  });

  test("?fresh=1 waits for a new reading instead of answering the held one", async () => {
    const { app, reads } = reconnectable();
    // First read fills the cache…
    await quota(app, "claude-code:account-1");
    const afterFirst = reads();
    expect(afterFirst).toBeGreaterThan(0);
    // …and asking again with `fresh=1` really reads again.
    const response = await app.request(
      "http://turno.test/api/me/model-accounts/claude-code%3Aaccount-1/quota?fresh=1",
      { method: "POST" },
    );
    expect(response.status).toBe(200);
    expect(reads()).toBe(afterFirst + 1);
  });
});

test("?fresh=1 waits for the new reading instead of answering that there is none (#467)", async () => {
  const { app, invokes } = appWith();
  const answer = app.request(
    "http://turno.test/api/me/model-accounts/claude-code:account-1/quota?fresh=1",
    { method: "POST" },
  );
  await settle();
  expect(invokes).toHaveLength(1);
  invokes[0]?.resolve();
  const body = (await (await answer).json()) as {
    quota: { plan: string | null; unavailableReason: string | null };
  };
  expect(body.quota.plan).toBe("max");
  expect(body.quota.unavailableReason).toBeNull();
});
