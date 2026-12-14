import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { inArray } from "drizzle-orm";
import { Hono } from "hono";
import type { AppVariables, AuthenticatedActor } from "../src/auth/guards";
import { createDatabase } from "../src/db/client";
import { modelAccounts, modelCalls, users } from "../src/db/schema";
import { createUsageRoutes } from "../src/usage/routes";
import { createUsageStore } from "../src/usage/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const configured = process.env.TEST_DATABASE_URL?.trim();

/**
 * #195: "Meu uso" by account.
 *
 * The person sees the calls they made on their own accounts and on the company's; a personal
 * account of somebody else never appears, which is the privacy rule of REVIEW item 3. The admin
 * sees the company's accounts across people, never a person's personal account.
 */
describe.skipIf(!configured)("usage by account (#195)", () => {
  const database = createDatabase(testDatabaseUrl(), TEST_POOL);
  const usage = createUsageStore({ database });
  const prefix = `usage-accounts-${randomUUID()}`;
  const madeUsers: string[] = [];
  const month = new Date().toISOString().slice(0, 7);
  const at = new Date();

  async function person(name: string) {
    const id = `${prefix}-person-${randomUUID()}`;
    await database.insert(users).values({
      id,
      email: `${id}@example.test`,
      name,
    });
    madeUsers.push(id);
    return id;
  }

  async function account(input: {
    owner: string | null;
    provider: string;
    label: string;
    kind: "api_key" | "subscription";
  }) {
    const id = randomUUID();
    await database.insert(modelAccounts).values({
      id,
      ownerType: input.owner ? "person" : "company",
      ownerUserId: input.owner,
      provider: input.provider,
      label: input.label,
      kind: input.kind,
      poolEntryId: id.slice(0, 6),
      priority: 0,
      status: "ok",
    });
    return id;
  }

  async function call(input: {
    owner: string;
    accountId: string | null;
    accountLabel: string | null;
    provider: string;
    source: "person_key" | "company_key" | "hermes_plan" | "unknown";
    cost?: number | null;
    priced?: boolean;
    input?: number;
    output?: number;
  }) {
    await database.insert(modelCalls).values({
      userId: input.owner,
      agentId: `${prefix}-agent`,
      provider: input.provider,
      model: "model-1",
      source: input.source,
      accountId: input.accountId,
      accountLabel: input.accountLabel,
      inputTokens: input.input ?? 10,
      outputTokens: input.output ?? 5,
      costMicroUsd: input.cost ?? null,
      priced: input.priced ?? false,
      fxE4: 50_000,
      createdAt: at,
    });
  }

  afterAll(async () => {
    await database
      .delete(modelCalls)
      .where(inArray(modelCalls.userId, madeUsers))
      .catch(() => undefined);
    await database
      .delete(users)
      .where(inArray(users.id, madeUsers))
      .catch(() => undefined);
    await database.$client.close();
  });

  test("A sees their plan and the company's account, never B's personal account", async () => {
    const a = await person("Ana");
    const b = await person("Bia");
    const aPlan = await account({
      owner: a,
      provider: "openai-codex",
      label: "Conta da Ana",
      kind: "subscription",
    });
    const bPersonal = await account({
      owner: b,
      provider: "openai-api",
      label: "Chave da Bia",
      kind: "api_key",
    });
    const company = await account({
      owner: null,
      provider: "openai-api",
      label: "Conta da empresa",
      kind: "api_key",
    });

    await call({
      owner: a,
      accountId: aPlan,
      accountLabel: "Conta da Ana",
      provider: "openai-codex",
      source: "hermes_plan",
      input: 11,
      output: 7,
    });
    await call({
      owner: a,
      accountId: aPlan,
      accountLabel: "Conta da Ana",
      provider: "openai-codex",
      source: "hermes_plan",
      input: 13,
      output: 9,
    });
    await call({
      owner: a,
      accountId: company,
      accountLabel: "Conta da empresa",
      provider: "openai-api",
      source: "company_key",
      cost: 1_000,
      priced: true,
      input: 7,
      output: 3,
    });
    await call({
      owner: a,
      accountId: null,
      accountLabel: null,
      provider: "openai.responses",
      source: "company_key",
      input: 4,
      output: 2,
    });
    await call({
      owner: b,
      accountId: bPersonal,
      accountLabel: "Chave da Bia",
      provider: "openai-api",
      source: "person_key",
      cost: 2_000,
      priced: true,
    });
    /*
     * A stale or misrouted row: A's call charged to B's personal account. A may see their own
     * usage, but never B's account: the row is left out instead of naming an account that is not
     * A's to see.
     */
    await call({
      owner: a,
      accountId: bPersonal,
      accountLabel: "Chave da Bia",
      provider: "openai-api",
      source: "person_key",
      cost: 100,
      priced: true,
    });
    await call({
      owner: b,
      accountId: company,
      accountLabel: "Conta da empresa",
      provider: "openai-api",
      source: "company_key",
      cost: 300,
      priced: true,
    });

    const rows = await usage.accountsForUser(a, month);
    const plan = rows.find((row) => row.accountId === aPlan);
    expect(plan).toMatchObject({
      label: "Conta da Ana",
      provider: "openai-codex",
      vendor: "openai",
      kind: "subscription",
      owner: "person",
      calls: 2,
      inputTokens: 24,
      outputTokens: 16,
      costMicroUsd: null,
      costBrlMicro: null,
      plan: true,
      priced: false,
      unpricedCalls: 0,
    });
    const companyRow = rows.find((row) => row.accountId === company);
    expect(companyRow).toMatchObject({
      calls: 1,
      inputTokens: 7,
      outputTokens: 3,
      costMicroUsd: 1_000,
      plan: false,
      priced: true,
      owner: "company",
    });
    const installation = rows.find((row) => row.accountId === null);
    expect(installation).toMatchObject({
      provider: "openai.responses",
      vendor: "openai",
      calls: 1,
      costMicroUsd: null,
      priced: false,
      unpricedCalls: 1,
    });
    expect(rows.some((row) => row.accountId === bPersonal)).toBe(false);
    expect(rows.some((row) => row.label === "Chave da Bia")).toBe(false);
  });

  test("the admin sees the company's accounts across people, never a person's own", async () => {
    const a = await person("Ana");
    const b = await person("Bia");
    const aPersonal = await account({
      owner: a,
      provider: "anthropic",
      label: "Chave da Ana",
      kind: "api_key",
    });
    const bPlan = await account({
      owner: b,
      provider: "openai-codex",
      label: "Plano da Bia",
      kind: "subscription",
    });
    const company = await account({
      owner: null,
      provider: "openai-api",
      label: "Conta da empresa",
      kind: "api_key",
    });
    await call({
      owner: a,
      accountId: aPersonal,
      accountLabel: "Chave da Ana",
      provider: "anthropic",
      source: "person_key",
      cost: 500,
      priced: true,
    });
    await call({
      owner: b,
      accountId: bPlan,
      accountLabel: "Plano da Bia",
      provider: "openai-codex",
      source: "hermes_plan",
    });
    await call({
      owner: a,
      accountId: company,
      accountLabel: "Conta da empresa",
      provider: "openai-api",
      source: "company_key",
      cost: 700,
      priced: true,
    });
    await call({
      owner: b,
      accountId: company,
      accountLabel: "Conta da empresa",
      provider: "openai-api",
      source: "company_key",
      cost: 300,
      priced: true,
    });

    const rows = await usage.accountsForAdmin(month);
    const companyRow = rows.find((row) => row.accountId === company);
    expect(companyRow).toMatchObject({
      calls: 2,
      costMicroUsd: 1_000,
      owner: "company",
      plan: false,
    });
    expect(rows.some((row) => row.accountId === aPersonal)).toBe(false);
    expect(rows.some((row) => row.accountId === bPlan)).toBe(false);
  });

  test("the route returns the accounts and attaches the account's own quota", async () => {
    const a = await person("Ana");
    const plan = await account({
      owner: a,
      provider: "openai-codex",
      label: "Conta da Ana",
      kind: "subscription",
    });
    await call({
      owner: a,
      accountId: plan,
      accountLabel: "Conta da Ana",
      provider: "openai-codex",
      source: "hermes_plan",
    });

    const routes = new Hono<{ Variables: AppVariables }>();
    routes.use("*", async (context, next) => {
      context.set("actor", {
        id: a,
        email: `${a}@example.test`,
        role: "user",
      } satisfies AuthenticatedActor);
      await next();
    });
    routes.route(
      "/api/usage",
      createUsageRoutes({
        usage,
        fx: { latest: async () => null } as never,
        requireUser: async (_context, next) => next(),
        planQuota: async () => [
          {
            accountId: plan,
            provider: "openai-codex",
            vendor: "openai",
            label: "Conta da Ana",
            plan: "Pro",
            windows: [
              {
                key: "session",
                usedPercent: 42,
                resetAt: "2026-11-17T20:00:00.000Z",
                scope: "account",
              },
            ],
            fetchedAt: "2026-11-17T10:00:00.000Z",
            unavailableReason: null,
          },
        ],
      }),
    );

    const response = await routes.request("/api/usage/me");
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      accounts: Array<{
        accountId: string | null;
        calls: number;
        plan: boolean;
        quota: { plan: string } | null;
      }>;
    };
    const row = body.accounts.find((item) => item.accountId === plan);
    expect(row).toMatchObject({
      calls: 1,
      plan: true,
      quota: { plan: "Pro" },
    });
  });
});
