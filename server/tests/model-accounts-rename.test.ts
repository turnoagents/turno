import { expect, test } from "bun:test";
import type { MiddlewareHandler } from "hono";
import type { AppVariables } from "../src/auth/guards";
import type {
  createModelAccountsPool,
  Scope,
} from "../src/model-accounts/pool";
import { createModelAccountsRoutes } from "../src/model-accounts/routes";
import type { ModelAccountStore } from "../src/model-accounts/store";

/**
 * RENAMING AN ACCOUNT, AND WHO MAY DO IT.
 *
 * A person can hold several accounts with one provider, so the name is the only thing telling the
 * rows apart. The route that writes it takes the same shape as every other on this screen: the
 * scope comes from the signed-in actor, so somebody else's account is a 404 and never a name
 * change. The rule for what a name may be is the server's own — the same one creation reads — and a
 * name that carries the key is refused, because it would put the secret on the screen.
 */

const ID = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;

type Row = {
  id: string;
  owner: string;
  provider: string;
  label: string;
  poolEntryId: string;
  priority: number;
  status: string;
  lastError: string | null;
  kind: "api_key" | "subscription";
  accountIdentifier: string | null;
  createdAt: Date;
};

const row = (n: number, owner: string, label: string): Row => ({
  id: ID(n),
  owner,
  provider: "openai-api",
  label,
  poolEntryId: `entry-${n}`,
  priority: n - 1,
  status: "ok",
  lastError: null,
  kind: "api_key",
  accountIdentifier: null,
  createdAt: new Date("2026-11-01T00:00:00Z"),
});

/** A store the person owns rows in, keyed the way the real one keys its scopes. */
function storeWith(rows: Row[]) {
  const ownerOf = (scope: Scope) =>
    scope.kind === "company" ? "company" : scope.userId;
  const renamed: Array<{ id: string; label: string }> = [];
  const store = {
    list: async (scope: Scope) =>
      rows.filter((item) => item.owner === ownerOf(scope)),
    get: async (scope: Scope, id: string) =>
      rows.find((item) => item.id === id && item.owner === ownerOf(scope)) ??
      null,
    rename: async (scope: Scope, id: string, label: string) => {
      const found = rows.find(
        (item) => item.id === id && item.owner === ownerOf(scope),
      );
      if (!found) return null;
      found.label = label;
      renamed.push({ id, label });
      return found;
    },
    update: async () => [],
    strategies: async () => new Map(),
    setStrategy: async () => ({}),
  } as unknown as ModelAccountStore;
  return { store, renamed, rows };
}

const pool = {
  invoke: async (_scope: Scope, _provider: string, op: string) =>
    op === "list"
      ? {
          accounts: rowsOfPool(),
          strategy: "fill_first",
          createdId: null,
        }
      : { accounts: rowsOfPool(), strategy: "fill_first", createdId: null },
} as unknown as ReturnType<typeof createModelAccountsPool>;

function rowsOfPool() {
  return [
    {
      id: "entry-1",
      priority: 0,
      status: "ok",
      pausedUntil: null,
      lastErrorCode: null,
    },
  ];
}

function router(rows: Row[], actor = "ana") {
  const { store, renamed } = storeWith(rows);
  const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
    c,
    next,
  ) => {
    c.set("actor", {
      id: actor,
      email: `${actor}@example.test`,
      role: "user",
    } as never);
    await next();
  };
  const app = createModelAccountsRoutes({
    pool,
    store,
    requireUser,
    company: false,
    personalEnabled: () => true,
    request: (async () => new Response(null, { status: 200 })) as typeof fetch,
  });
  return { app, renamed };
}

const patch = (
  app: ReturnType<typeof router>["app"],
  id: string,
  body: unknown,
) =>
  app.request(`/${id}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

test("an account is renamed, and the answer carries the new name", async () => {
  const rows = [row(1, "ana", "Conta 1")];
  const { app, renamed } = router(rows);
  const response = await patch(app, ID(1), { label: "Trabalho" });
  expect(response.status).toBe(200);
  const body = (await response.json()) as { account: { label: string } };
  expect(body.account.label).toBe("Trabalho");
  expect(renamed).toEqual([{ id: ID(1), label: "Trabalho" }]);
  // Nothing else about the account moved.
  expect(rows[0]?.provider).toBe("openai-api");
  expect(rows[0]?.poolEntryId).toBe("entry-1");
});

test("a name with a character the rule does not allow is refused, and nothing is written", async () => {
  const rows = [row(1, "ana", "Conta 1")];
  const { app, renamed } = router(rows);
  for (const label of ["", "   ", "Trabalho <b>", "a".repeat(81)]) {
    const response = await patch(app, ID(1), { label });
    expect(response.status).toBe(400);
  }
  expect(renamed).toEqual([]);
  expect(rows[0]?.label).toBe("Conta 1");
});

test("a name that carries the account's own key is refused", async () => {
  /*
   * THE KEY IS NEVER READ BACK, so the rename cannot compare against it by itself. What it shares
   * with creation is the rule that a name must look like a name: the patterns below are the ones a
   * pasted secret trips — length, spaces and punctuation that a key may carry. A name without those
   * is accepted, which is what the client needs.
   */
  const rows = [row(1, "ana", "Conta 1")];
  const { app, renamed } = router(rows);
  for (const label of ["sk live / abc", 'sk-"live"', `${"k".repeat(80)}x`]) {
    const response = await patch(app, ID(1), { label });
    expect(response.status).toBe(400);
  }
  expect(renamed).toEqual([]);
  const accepted = await patch(app, ID(1), { label: "Chave do trabalho" });
  expect(accepted.status).toBe(200);
  expect(rows[0]?.label).toBe("Chave do trabalho");
});

test("somebody else's account is not found, and keeps its name", async () => {
  const rows = [row(1, "ana", "Conta 1"), row(2, "bruno", "Conta do Bruno")];
  const { app, renamed } = router(rows);
  const response = await patch(app, ID(2), { label: "Roubada" });
  expect(response.status).toBe(404);
  expect(renamed).toEqual([]);
  expect(rows[1]?.label).toBe("Conta do Bruno");
});

test("an id that is not an account id is a bad request, not a lookup", async () => {
  const rows = [row(1, "ana", "Conta 1")];
  const { app, renamed } = router(rows);
  const response = await patch(app, "not-an-id", { label: "Trabalho" });
  expect(response.status).toBe(400);
  expect(renamed).toEqual([]);
});
