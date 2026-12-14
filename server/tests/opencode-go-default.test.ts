import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createAccountModelCatalogue } from "../src/model-accounts/catalogue";
import { createActorModelCatalogue } from "../src/model-accounts/catalogue-for-actor";
import type { ModelAccountStore } from "../src/model-accounts/store";
import { createModelCatalogue } from "../src/model-catalogue";

/*
 * #553, with the catalogue the OpenCode Go account actually answered on 29/11. The listing carries
 * paid models, free demonstration models (`beam-free`, `hungerg-free`) and the DeepSeek line the team
 * uses. Before this, the account default was the row that sorted first, and `beam-free` won.
 */
const NOW = Date.parse("2026-11-29T12:00:00Z");
const listing = JSON.parse(
  readFileSync(
    new URL("./fixtures/opencode-go-models.json", import.meta.url),
    "utf8",
  ),
) as unknown;

type Row = Awaited<ReturnType<ModelAccountStore["list"]>>[number];

function account(): Row {
  return {
    id: "a-open",
    ownerType: "person",
    ownerUserId: "person-1",
    provider: "opencode-go",
    label: "OpenCode Go",
    kind: "subscription",
    poolEntryId: "pool-open",
    priority: 0,
    status: "ok",
    lastError: null,
    accountIdentifier: null,
    quotaSnapshot: null,
    quotaFetchedAt: null,
    createdAt: new Date(NOW),
  } as Row;
}

function store(rows: Row[]): ModelAccountStore {
  return {
    async list(scope) {
      return scope.kind === "person" ? rows : [];
    },
    strategies: async () => new Map(),
    setStrategy: async () => ({}),
  } as unknown as ModelAccountStore;
}

function subject(rows: Row[] = [account()]) {
  const accounts = createAccountModelCatalogue({
    store: store(rows),
    proxyFor: async () => ({
      token: "profile-token",
      baseUrlFor: (provider: string) => `http://proxy/${provider}/v1`,
    }),
    capabilitiesFor: () => undefined,
    fetch: (async (input: string | URL | Request) => {
      const url = new URL(String(input));
      if (url.pathname.includes("/opencode-go/")) return Response.json(listing);
      if (url.pathname.includes("/commandcode/"))
        return Response.json({
          object: "list",
          data: [{ id: "deepseek/deepseek-v4.1-flash", object: "model" }],
        });
      return new Response("{}", { status: 404 });
    }) as typeof fetch,
    now: () => NOW,
    refreshMs: 60_000,
  });
  const base = createModelCatalogue({
    model: { provider: "openai", defaultModel: "gpt-6-astra" },
    apiKey: async () => "sk-proj-not-a-real-key-0123456789",
    environment: {},
    fetch: (async () =>
      Response.json({
        object: "list",
        data: [{ id: "gpt-6-astra", object: "model", created: 1 }],
      })) as typeof fetch,
    capabilitiesUrl: null,
  });
  return createActorModelCatalogue({
    base,
    accounts,
    actorId: "person-1",
    installationCanRun: async () => false,
    locale: "en",
  });
}

describe("the OpenCode Go default on the real catalogue", () => {
  test("leads with the paid DeepSeek line, not a free demonstration model", async () => {
    const read = await subject().read();

    expect(read.default).toBe("deepseek-v4.1-flash");
    expect(read.default).not.toMatch(/free/i);
    expect(read.models.some((model) => model.id === "beam-free")).toBe(true);
    expect(read.models.some((model) => model.id === "hungerg-free")).toBe(true);
    expect(
      read.models.find((model) => model.id === read.default)?.account?.id,
    ).toBe("a-open");
  });

  test("a run that falls back to it thinks at max", async () => {
    const choice = await subject().choose({
      model: "deepseek/deepseek-v4.1-flash",
    });

    expect(choice).toMatchObject({
      model: "deepseek-v4.1-flash",
      effort: "max",
      route: { accountId: "a-open" },
      substitution: { reason: "not_connected" },
    });
  });

  /*
   * An imported agent says the model and the provider, and nobody picked an account for it. It ran
   * on another provider's account, spent, while its conversation said OpenCode Go (#441).
   */
  test("a pick that names no account runs on its own provider's account", async () => {
    const commandCode = {
      ...account(),
      id: "a-command",
      provider: "commandcode",
      label: "CommandCode",
      poolEntryId: "pool-command",
    } as Row;
    for (const accountId of [null, undefined]) {
      const choice = await subject([commandCode, account()]).choose({
        model: "deepseek-v4.1-flash",
        provider: "opencode-go",
        accountId,
      });
      expect(choice).toMatchObject({
        model: "deepseek-v4.1-flash",
        vendor: "opencode-go",
        route: { accountId: "a-open" },
      });
      expect(choice.substitution).toBeUndefined();
    }
  });
});
