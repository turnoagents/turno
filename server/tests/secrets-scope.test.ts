import { afterEach, describe, expect, test } from "bun:test";
import { Hono, type MiddlewareHandler } from "hono";
import type { AppVariables } from "../src/auth/guards";
import { createSecretRoutes } from "../src/secrets/routes";
import type { SecretStore, UsableSecret } from "../src/secrets/store";

/**
 * WHO MAY ANSWER, READ AND USE A SECRET.
 *
 * The point of this file is the boundary, not the happy path: B never sees A's request, never answers
 * it, never lists A's secrets and never uses one — and an administrator does not answer on anybody's
 * behalf. Those are the four cases the Atlas asked to be pinned, so they are the four written first.
 *
 * The value itself is the least interesting part here: it goes in through `provide` and never comes
 * out of any answer. What the tests check about it is that it does not appear in a response, because
 * that is the property the whole design rests on.
 */

const A = { id: "ana", email: "ana@example.test", role: "user" as const };
const B = { id: "bruno", email: "bruno@example.test", role: "user" as const };
const ADMIN = { id: "ada", email: "ada@example.test", role: "admin" as const };

type Row = {
  id: string;
  ownerUserId: string;
  botId: string;
  threadId: string | null;
  name: string;
  title: string;
  scope: "person" | "agent";
  status: "pending" | "saved" | "skipped" | "expired" | "superseded";
  secretId: string | null;
  createdAt: Date;
  expiresAt: Date;
  resolvedAt: Date | null;
};

type Saved = {
  id: string;
  ownerUserId: string;
  agentId: string | null;
  name: string;
  title: string;
  value: string;
  revoked: boolean;
  updatedAt: Date;
  lastUsedAt: Date | null;
};

/** The real store's contract, with two owners' rows and the same rules about scope and revocation. */
function storeWith(rows: Row[] = [], saved: Saved[] = []) {
  const usable = (ownerUserId: string, agentId: string, name: string) => {
    const live = saved.filter(
      (item) =>
        item.ownerUserId === ownerUserId &&
        item.name === name &&
        !item.revoked &&
        (item.agentId === null || item.agentId === agentId),
    );
    // Narrow scope wins, as the real query orders it.
    return live.sort(
      (x, y) => Number(x.agentId === null) - Number(y.agentId === null),
    )[0];
  };
  const store: SecretStore = {
    list: async (ownerUserId) =>
      saved
        .filter((item) => item.ownerUserId === ownerUserId && !item.revoked)
        .map((item) => ({
          id: item.id,
          name: item.name,
          title: item.title,
          scope: item.agentId ? ("agent" as const) : ("person" as const),
          agentId: item.agentId,
          updatedAt: item.updatedAt,
          lastUsedAt: item.lastUsedAt,
        })),
    save: async (input) => {
      for (const item of saved)
        if (
          item.ownerUserId === input.ownerUserId &&
          item.name === input.name &&
          !item.revoked &&
          (input.agentId === null
            ? item.agentId === null
            : item.agentId === input.agentId)
        )
          item.revoked = true;
      const row: Saved = {
        id: `secret-${saved.length + 1}`,
        ownerUserId: input.ownerUserId,
        agentId: input.agentId,
        name: input.name,
        title: input.title,
        value: input.value,
        revoked: false,
        updatedAt: new Date(),
        lastUsedAt: null,
      };
      saved.push(row);
      return {
        id: row.id,
        name: row.name,
        title: row.title,
        scope: row.agentId ? ("agent" as const) : ("person" as const),
        agentId: row.agentId,
        updatedAt: row.updatedAt,
        lastUsedAt: null,
      };
    },
    materialize: async (input) => {
      const row = usable(input.ownerUserId, input.agentId, input.name);
      if (!row) return null;
      const secret: UsableSecret = {
        id: row.id,
        name: row.name,
        scope: row.agentId ? "agent" : "person",
        value: row.value,
      };
      return secret;
    },
    exists: async (input) =>
      usable(input.ownerUserId, input.agentId, input.name) !== undefined,
    revoke: async (ownerUserId, id) => {
      const row = saved.find(
        (item) =>
          item.ownerUserId === ownerUserId && item.id === id && !item.revoked,
      );
      if (!row) return false;
      row.revoked = true;
      return true;
    },
    openRequest: async (input) => {
      for (const item of rows)
        if (
          item.ownerUserId === input.ownerUserId &&
          item.botId === input.botId &&
          item.name === input.name &&
          item.status === "pending"
        ) {
          item.status = "superseded";
          item.resolvedAt = new Date();
        }
      const row: Row = {
        ...input,
        id: `request-${rows.length + 1}`,
        status: "pending",
        secretId: null,
        createdAt: new Date(),
        expiresAt: new Date(Date.now() + 15 * 60_000),
        resolvedAt: null,
      };
      rows.push(row);
      return row as never;
    },
    getRequest: async (ownerUserId, id) =>
      (rows.find(
        (item) => item.ownerUserId === ownerUserId && item.id === id,
      ) ?? null) as never,
    pendingFor: async (ownerUserId, threadId) =>
      rows.filter(
        (item) =>
          item.ownerUserId === ownerUserId &&
          item.threadId === threadId &&
          item.status === "pending",
      ) as never,
    resolve: async (id, status, secretId) => {
      const row = rows.find(
        (item) => item.id === id && item.status === "pending",
      );
      if (!row) return null;
      row.status = status;
      row.secretId = secretId;
      row.resolvedAt = new Date();
      return row as never;
    },
  };
  return { store, rows, saved };
}

function router(
  store: SecretStore,
  actor: typeof A | typeof B | typeof ADMIN = A,
  canUse = async (_actor: unknown, botId: string) => botId !== "not-mine",
) {
  const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
    context,
    next,
  ) => {
    context.set("actor", { ...actor } as never);
    await next();
  };
  const secrets = createSecretRoutes(
    store,
    requireUser,
    canUse as never,
    async (input) => ({
      path: `/var/lib/openbot-secrets/${input.secretId}/${input.name}`,
    }),
    async () => undefined,
  );
  /*
   * Mounted under the two prefixes the app uses, exactly as app.ts does. The alternative — one router
   * at the root with both groups in it — is what let a duplicated segment slip past the tests while
   * the browser was asking the real, prefixed URL.
   */
  const app = new Hono<{ Variables: AppVariables }>();
  app.route("/api/secret-requests", secrets.requests);
  app.route("/api/secrets", secrets.vault);
  return app;
}

const request = (
  app: ReturnType<typeof router>,
  path: string,
  init?: { method?: string; body?: unknown },
) =>
  app.request(path, {
    method: init?.method,
    headers: init?.body ? { "content-type": "application/json" } : undefined,
    body: init?.body ? JSON.stringify(init.body) : undefined,
  });

const pending = (over: Partial<Row> = {}): Row => ({
  id: "request-1",
  ownerUserId: A.id,
  botId: "bot-a",
  threadId: "thread-1",
  name: "STRIPE_API_KEY",
  title: "Chave do Stripe para o relatório",
  scope: "person",
  status: "pending",
  secretId: null,
  createdAt: new Date(),
  expiresAt: new Date(Date.now() + 15 * 60_000),
  resolvedAt: null,
  ...over,
});

afterEach(() => {
  // Nothing global is mutated; the marker keeps the shape of the other route tests.
});

describe("someone else's secret", () => {
  test("B is never shown A's open card", async () => {
    const { store } = storeWith([pending()]);
    const list = await request(
      router(store, B),
      "/api/secret-requests?threadId=thread-1",
    );
    expect(await list.json()).toEqual({ requests: [] });
  });

  test("B cannot answer A's card, and the answer does not say it exists", async () => {
    const { store, saved, rows } = storeWith([pending()]);
    const response = await request(
      router(store, B),
      "/api/secret-requests/request-1/provide",
      {
        method: "POST",
        body: { value: "sk-live-should-not-be-stored" },
      },
    );
    expect(response.status).toBe(404);
    expect(saved).toEqual([]);
    expect(rows[0]?.status).toBe("pending");
  });

  test("a card for a Bot this person cannot use is not answered", async () => {
    /*
     * The owner check alone is not enough: the request is A's, but a card opened by a Bot A cannot
     * reach is not A's to answer. Same 404 as a missing id, so the answer says nothing about
     * whether the Bot exists.
     */
    const { store, saved } = storeWith([pending({ botId: "not-mine" })]);
    const response = await request(
      router(store),
      "/api/secret-requests/request-1/provide",
      {
        method: "POST",
        body: { value: "sk-live-ana" },
      },
    );
    expect(response.status).toBe(404);
    expect(saved).toEqual([]);
  });

  test("an administrator does not answer on somebody's behalf", async () => {
    const { store, saved } = storeWith([pending()]);
    const response = await request(
      router(store, ADMIN),
      "/api/secret-requests/request-1/provide",
      { method: "POST", body: { value: "sk-live-admin" } },
    );
    expect(response.status).toBe(404);
    expect(saved).toEqual([]);
  });

  test("B does not see, change or remove A's saved secret", async () => {
    const { store, saved } = storeWith(
      [],
      [
        {
          id: "secret-1",
          ownerUserId: A.id,
          agentId: null,
          name: "STRIPE_API_KEY",
          title: "Stripe",
          value: "sk-live-ana",
          revoked: false,
          updatedAt: new Date(),
          lastUsedAt: null,
        },
      ],
    );
    const asB = router(store, B);
    expect(await (await request(asB, "/api/secrets")).json()).toEqual({
      secrets: [],
    });
    expect(
      (
        await request(asB, "/api/secrets/secret-1", {
          method: "PUT",
          body: { value: "sk-live-bruno" },
        })
      ).status,
    ).toBe(404);
    expect(
      (await request(asB, "/api/secrets/secret-1", { method: "DELETE" }))
        .status,
    ).toBe(404);
    expect(saved[0]?.value).toBe("sk-live-ana");
    expect(saved[0]?.revoked).toBe(false);
  });

  test("B does not use A's secret, and A still can", async () => {
    const { store } = storeWith(
      [],
      [
        {
          id: "secret-1",
          ownerUserId: A.id,
          agentId: null,
          name: "STRIPE_API_KEY",
          title: "Stripe",
          value: "sk-live-ana",
          revoked: false,
          updatedAt: new Date(),
          lastUsedAt: null,
        },
      ],
    );
    // The store is the boundary for use: the same call with each owner's id.
    expect(
      await store.materialize({
        ownerUserId: B.id,
        agentId: "bot-b",
        name: "STRIPE_API_KEY",
      }),
    ).toBeNull();
    const used = await store.materialize({
      ownerUserId: A.id,
      agentId: "bot-a",
      name: "STRIPE_API_KEY",
    });
    expect(used?.value).toBe("sk-live-ana");
  });
});

describe("the person's own secret", () => {
  test("the answer saves it, and no answer carries the value back", async () => {
    const { store, saved } = storeWith([pending()]);
    const response = await request(
      router(store),
      "/api/secret-requests/request-1/provide",
      {
        method: "POST",
        body: { value: "sk-live-ana" },
      },
    );
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).not.toContain("sk-live-ana");
    expect(JSON.parse(text).request.status).toBe("saved");
    expect(saved[0]?.value).toBe("sk-live-ana");
  });

  test('a "only this Bot" answer is stored against that Bot', async () => {
    const { store, saved } = storeWith([pending({ scope: "agent" })]);
    await request(router(store), "/api/secret-requests/request-1/provide", {
      method: "POST",
      body: { value: "sk-live-ana" },
    });
    expect(saved[0]?.agentId).toBe("bot-a");
  });

  test("skipping resolves the card and writes nothing", async () => {
    const { store, saved, rows } = storeWith([pending()]);
    const response = await request(
      router(store),
      "/api/secret-requests/request-1/skip",
      {
        method: "POST",
      },
    );
    expect(response.status).toBe(200);
    expect(rows[0]?.status).toBe("skipped");
    expect(saved).toEqual([]);
  });

  test("an expired card answers 410 and is closed", async () => {
    const { store, rows } = storeWith([
      pending({ expiresAt: new Date(Date.now() - 1_000) }),
    ]);
    const response = await request(
      router(store),
      "/api/secret-requests/request-1/provide",
      {
        method: "POST",
        body: { value: "sk-live-ana" },
      },
    );
    expect(response.status).toBe(410);
    expect(rows[0]?.status).toBe("expired");
  });

  test("a replaced value keeps the name and the scope, and revokes the old row", async () => {
    const { store, saved } = storeWith(
      [],
      [
        {
          id: "secret-1",
          ownerUserId: A.id,
          agentId: null,
          name: "STRIPE_API_KEY",
          title: "Stripe",
          value: "sk-live-old",
          revoked: false,
          updatedAt: new Date(),
          lastUsedAt: null,
        },
      ],
    );
    const response = await request(router(store), "/api/secrets/secret-1", {
      method: "PUT",
      body: { value: "sk-live-new" },
    });
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).not.toContain("sk-live-new");
    expect(saved.find((item) => item.id === "secret-1")?.revoked).toBe(true);
    expect(
      await store.materialize({
        ownerUserId: A.id,
        agentId: "bot-a",
        name: "STRIPE_API_KEY",
      }),
    ).toMatchObject({ value: "sk-live-new" });
  });

  test("removing revokes it, and the name stops answering", async () => {
    const { store } = storeWith(
      [],
      [
        {
          id: "secret-1",
          ownerUserId: A.id,
          agentId: null,
          name: "STRIPE_API_KEY",
          title: "Stripe",
          value: "sk-live-ana",
          revoked: false,
          updatedAt: new Date(),
          lastUsedAt: null,
        },
      ],
    );
    const app = router(store);
    expect(
      (await request(app, "/api/secrets/secret-1", { method: "DELETE" }))
        .status,
    ).toBe(200);
    expect(await (await request(app, "/api/secrets")).json()).toEqual({
      secrets: [],
    });
    expect(
      await store.materialize({
        ownerUserId: A.id,
        agentId: "bot-a",
        name: "STRIPE_API_KEY",
      }),
    ).toBeNull();
  });
});

describe("ask: a saved secret answers, a missing one opens a card", () => {
  const saved = (value = "sk-live-ana"): Saved => ({
    id: "secret-1",
    ownerUserId: A.id,
    agentId: null,
    name: "STRIPE_API_KEY",
    title: "Stripe",
    value,
    revoked: false,
    updatedAt: new Date(),
    lastUsedAt: null,
  });

  test("a saved secret answers at once, with a path and no request", async () => {
    const { store, rows } = storeWith([], [saved()]);
    const response = await request(router(store), "/api/secret-requests/ask", {
      method: "POST",
      body: {
        botId: "bot-a",
        name: "STRIPE_API_KEY",
        title: "Stripe",
        scope: "person",
      },
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { status: string; path: string };
    expect(body.status).toBe("saved");
    expect(body.path).toBe("/var/lib/openbot-secrets/secret-1/STRIPE_API_KEY");
    expect(rows).toEqual([]);
    // And never the value.
    expect(JSON.stringify(body)).not.toContain("sk-live-ana");
  });

  test("a name not saved opens a request, and its answer carries no value", async () => {
    const { store, rows } = storeWith();
    const response = await request(router(store), "/api/secret-requests/ask", {
      method: "POST",
      body: {
        botId: "bot-a",
        name: "STRIPE_API_KEY",
        title: "Stripe",
        scope: "person",
        threadId: "thread-1",
      },
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      status: string;
      request: { id: string; name: string };
    };
    expect(body.status).toBe("pending");
    expect(body.request.name).toBe("STRIPE_API_KEY");
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(body)).not.toContain("sk-");
  });

  test("replace asks even when the secret exists", async () => {
    const { store, rows } = storeWith([], [saved()]);
    const response = await request(router(store), "/api/secret-requests/ask", {
      method: "POST",
      body: {
        botId: "bot-a",
        name: "STRIPE_API_KEY",
        title: "Stripe",
        scope: "person",
        replace: true,
      },
    });
    const body = (await response.json()) as { status: string };
    expect(body.status).toBe("pending");
    expect(rows).toHaveLength(1);
  });

  test("a Bot the person cannot use is not asked for on their behalf", async () => {
    const { store, rows } = storeWith([], [saved()]);
    const response = await request(router(store), "/api/secret-requests/ask", {
      method: "POST",
      body: {
        botId: "not-mine",
        name: "STRIPE_API_KEY",
        title: "Stripe",
        scope: "person",
      },
    });
    expect(response.status).toBe(404);
    expect(rows).toEqual([]);
  });

  test("a name that is not a variable name is refused before any card", async () => {
    const { store, rows } = storeWith([], [saved()]);
    const response = await request(router(store), "/api/secret-requests/ask", {
      method: "POST",
      body: { botId: "bot-a", name: "stripe key", title: "Stripe" },
    });
    expect(response.status).toBe(400);
    expect(rows).toEqual([]);
  });
});

describe("the body itself", () => {
  test("a value longer than the limit is refused, and nothing is written", async () => {
    const { store, saved } = storeWith([pending()]);
    const response = await request(
      router(store),
      "/api/secret-requests/request-1/provide",
      {
        method: "POST",
        body: { value: "k".repeat(8 * 1024 + 1) },
      },
    );
    expect(response.status).toBe(400);
    expect(saved).toEqual([]);
  });

  test("an empty value is refused", async () => {
    const { store, saved } = storeWith([pending()]);
    const response = await request(
      router(store),
      "/api/secret-requests/request-1/provide",
      {
        method: "POST",
        body: { value: "" },
      },
    );
    expect(response.status).toBe(400);
    expect(saved).toEqual([]);
  });

  test("a form post, without the JSON content type, is refused", async () => {
    const { store, saved } = storeWith([pending()]);
    const response = await router(store).request(
      "/api/secret-requests/request-1/provide",
      {
        method: "POST",
        headers: { "content-type": "text/plain" },
        body: "value=sk-live-form",
      },
    );
    expect(response.status).toBe(400);
    expect(saved).toEqual([]);
  });
});
