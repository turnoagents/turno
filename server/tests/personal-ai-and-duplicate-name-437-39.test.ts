import { describe, expect, test } from "bun:test";
import { installName } from "../src/agents/templates";
import {
  companyModelAccountsAllowed,
  createBotRouter,
} from "../src/model-accounts/bot-routing";
import type { Scope } from "../src/model-accounts/pool";
import { createModelAccountsRoutes } from "../src/model-accounts/routes";
import type { ModelAccountStore } from "../src/model-accounts/store";
import { companyHasOnePerson } from "../src/people/alone";
import type { MiddlewareHandler } from "hono";
import type { AppVariables } from "../src/auth/guards";

describe("#437 personal edition AI account scope and routing", () => {
  test("companyModelAccountsAllowed is false in personal and team-solo, true in team-company", () => {
    expect(companyModelAccountsAllowed("personal", "solo")).toBe(false);
    expect(companyModelAccountsAllowed("personal", "company")).toBe(false);
    expect(companyModelAccountsAllowed("team", "solo")).toBe(false);
    expect(companyModelAccountsAllowed("team", "company")).toBe(true);
  });

  test("personal edition with a personal account routes to the owner's account and ignores company scope", async () => {
    const proxied: string[] = [];
    const rows: Record<string, Array<{ provider: string }>> = {
      "person:dev-local-user": [{ provider: "anthropic" }],
      company: [{ provider: "openai-api" }],
    };
    const keyOf = (scope: Scope) =>
      scope.kind === "company" ? "company" : `person:${scope.userId}`;
    const router = createBotRouter({
      store: { list: async (scope) => rows[keyOf(scope)] ?? [] },
      companyAllowed: async () =>
        companyModelAccountsAllowed("personal", "solo"),
      proxyFor: async (scope, poolProvider, botId) => {
        proxied.push(`${keyOf(scope)}|${poolProvider}|${botId}`);
        return {
          baseUrl: `http://127.0.0.1:4711/p/${poolProvider}/b/${botId}/v1`,
          token: `token-${keyOf(scope)}`,
        };
      },
      audit: async () => {},
    });

    const route = await router.resolve({
      botId: "bot-1",
      ownerUserId: "dev-local-user",
      provider: "anthropic",
    });
    expect(route).toMatchObject({
      ownerScope: { kind: "person", userId: "dev-local-user" },
      poolProvider: "anthropic",
      reason: "owner_account",
    });
    expect(proxied).toEqual(["person:dev-local-user|anthropic|bot-1"]);

    // A stray company account is never used in personal edition.
    const companyOnly = await router.resolve({
      botId: "bot-1",
      ownerUserId: "dev-local-user",
      provider: "openai",
    });
    expect(companyOnly).toBeNull();
  });

  test("personal edition route (/api/me/model-accounts) lists the person's account", async () => {
    const personalRow = {
      id: "11111111-1111-4111-8111-111111111111",
      provider: "anthropic",
      label: "Conta pessoal",
      poolEntryId: "acc-person-1",
      priority: 0,
      kind: "api_key",
      status: "ok",
      lastError: null,
      createdAt: new Date(0),
      quotaSnapshot: null,
      quotaFetchedAt: null,
      accountIdentifier: null,
    };
    const store = {
      list: async (scope: Scope) =>
        scope.kind === "person" && scope.userId === "dev-local-user"
          ? [personalRow]
          : [],
      strategies: async () => new Map(),
    } as unknown as ModelAccountStore;
    const pool = {
      homeFor: async () => "/nonexistent",
      invoke: async (_scope: Scope, _provider: string, op: string) => {
        if (op === "list")
          return {
            accounts: [
              {
                id: "acc-person-1",
                priority: 0,
                status: "ok",
                lastErrorCode: null,
                pausedUntil: null,
              },
            ],
            strategy: "fill_first",
          };
        return { providers: [] };
      },
    } as never;
    const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
      c,
      next,
    ) => {
      c.set("actor", {
        id: "dev-local-user",
        email: "owner@local",
        role: "admin",
      });
      await next();
    };
    const app = createModelAccountsRoutes({
      pool,
      store,
      requireUser,
      company: false,
      personalEnabled: () => true,
    });
    const res = await app.request("/");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { accounts: Array<{ label: string }> };
    expect(body.accounts.map((a) => a.label)).toEqual(["Conta pessoal"]);
  });

  test("team edition in company mode (including a one-person company, #231) keeps company fallback", async () => {
    const alone = await companyHasOnePerson({
      list: async () => ({
        people: [{ id: "ceo", revoked: false }],
        nextCursor: null,
      }),
    } as never);
    expect(alone).toBe(true);
    expect(companyModelAccountsAllowed("team", "company")).toBe(true);

    const router = createBotRouter({
      store: {
        list: async (scope) =>
          scope.kind === "company" ? [{ provider: "anthropic" }] : [],
      },
      companyAllowed: async () =>
        companyModelAccountsAllowed("team", "company"),
      proxyFor: async (_scope, poolProvider, botId) => ({
        baseUrl: `http://127.0.0.1:4711/p/${poolProvider}/b/${botId}/v1`,
        token: "token-company",
      }),
      audit: async () => {},
    });

    const route = await router.resolve({
      botId: "bot-ceo",
      ownerUserId: "ceo",
      provider: "anthropic",
    });
    expect(route).toMatchObject({
      ownerScope: { kind: "company" },
      poolProvider: "anthropic",
      reason: "company_account",
    });
  });

  test("company agent (ownerUserId: null) never falls back to a person's account", async () => {
    const router = createBotRouter({
      store: {
        list: async (scope) =>
          scope.kind === "person" ? [{ provider: "anthropic" }] : [],
      },
      companyAllowed: async () =>
        companyModelAccountsAllowed("team", "company"),
      proxyFor: async () => {
        throw new Error("should not be called");
      },
      audit: async () => {},
    });

    const route = await router.resolve({
      botId: "bot-company",
      ownerUserId: null,
      provider: "anthropic",
    });
    expect(route).toBeNull();
  });
});

describe("#39 duplicate agent name strips numeric suffix only when base name exists", () => {
  test("duplicating 'Financeiro 2' when 'Financeiro' exists yields 'Financeiro 3'", () => {
    expect(installName("Financeiro 2", ["Financeiro", "Financeiro 2"])).toBe(
      "Financeiro 3",
    );
  });

  test("duplicating 'Plano 2024' when 'Plano' does not exist yields 'Plano 2024 2'", () => {
    expect(installName("Plano 2024", ["Plano 2024"])).toBe("Plano 2024 2");
  });

  test("always picks the next free number when 2 and 3 already exist", () => {
    expect(
      installName("Financeiro 2", [
        "Financeiro",
        "Financeiro 2",
        "Financeiro 3",
      ]),
    ).toBe("Financeiro 4");
    expect(
      installName("Financeiro 3", [
        "Financeiro",
        "Financeiro 2",
        "Financeiro 3",
      ]),
    ).toBe("Financeiro 4");
    expect(installName("Financeiro 3", ["Financeiro", "Financeiro 3"])).toBe(
      "Financeiro 2",
    );
    expect(installName("Plano 2024 2", ["Plano 2024", "Plano 2024 2"])).toBe(
      "Plano 2024 3",
    );
  });
});
