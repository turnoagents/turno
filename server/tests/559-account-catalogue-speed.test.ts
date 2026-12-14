import { describe, expect, test } from "bun:test";
import { createAccountModelCatalogue } from "../src/model-accounts/catalogue";
import type { Scope } from "../src/model-accounts/pool";
import type { ModelAccountStore } from "../src/model-accounts/store";

/*
 * #559: six accounts were read as if they were one. The first screen after a restart paid for
 * every account (2 CommandCode, 1 OpenCode Go, 3 Claude), and one slow provider could hold the
 * whole picker. These tests keep the listings independent: all start together, one slow account
 * is left out after the per-account cap, the answer is cached for a minute, and a reconnect
 * forgets it.
 */

type Row = Awaited<ReturnType<ModelAccountStore["list"]>>[number];

const NOW = Date.parse("2026-11-29T12:00:00Z");

function account(id: string, provider: string): Row {
  return {
    id,
    ownerType: "person",
    ownerUserId: "person-1",
    provider,
    label: id,
    kind: "api_key",
    poolEntryId: `pool-${id}`,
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
    async list(scope: Scope) {
      return scope.kind === "company" ? [] : rows;
    },
    strategies: async () => new Map(),
    setStrategy: async () => ({}),
  } as unknown as ModelAccountStore;
}

const CC1 = account("cc-1", "commandcode");
const CC2 = account("cc-2", "commandcode");
const OPEN = account("open", "opencode-go");

const listing = (ids: string[]) =>
  Response.json({
    data: ids.map((id, index) => ({ id, created: 1_700_000_000 + index })),
  });

function make(options: {
  rows?: Row[];
  slow?: string | null;
  now?: () => number;
  freshMs?: number;
  waitMs?: number;
}) {
  const calls: string[] = [];
  const subject = createAccountModelCatalogue({
    store: store(options.rows ?? [CC1, CC2, OPEN]),
    companyAllowed: async () => false,
    proxyFor: async () => ({
      token: "profile-token",
      baseUrlFor: (provider) => `http://proxy/p/${provider}/v1`,
    }),
    capabilitiesFor: () => undefined,
    fetch: (async (input: string | URL | Request) => {
      const url = new URL(String(input));
      const id = url.searchParams.get("account") ?? "";
      calls.push(id);
      if (id === options.slow) {
        await Bun.sleep(1_000);
        return listing(["slow-model"]);
      }
      return listing([`model-${id}`]);
    }) as typeof fetch,
    now: options.now ?? (() => NOW),
    freshMs: options.freshMs ?? 60_000,
    listingWaitMs: options.waitMs ?? 100,
    timeoutMs: 15_000,
  });
  return { subject, calls };
}

describe("each account's listing is independent (#559)", () => {
  test("a slow account does not hold the fast ones, and is left out after the cap", async () => {
    const { subject, calls } = make({ slow: "pool-cc-2" });
    const started = performance.now();
    const models = await subject.modelsFor({
      actorId: "person-1",
      runnableOnly: true,
    });
    const elapsed = performance.now() - started;

    expect(elapsed).toBeLessThan(700);
    expect(calls).toHaveLength(3);
    expect(models.map((model) => model.id).sort()).toEqual([
      "model-pool-cc-1",
      "model-pool-open",
    ]);
    // The slow listing keeps running behind the answer; it is not cancelled.
    await Bun.sleep(1_100);
    const later = await subject.modelsFor({
      actorId: "person-1",
      runnableOnly: true,
    });
    expect(later.map((model) => model.id)).toContain("slow-model");
  });

  test("a held listing is served for a minute, then refreshed in the background", async () => {
    let clock = NOW;
    const { subject, calls } = make({ now: () => clock });
    await subject.modelsFor({ actorId: "person-1", runnableOnly: true });
    expect(calls).toHaveLength(3);

    clock += 30_000;
    await subject.modelsFor({ actorId: "person-1", runnableOnly: true });
    expect(calls).toHaveLength(3);

    clock += 31_000;
    const stale = await subject.modelsFor({
      actorId: "person-1",
      runnableOnly: true,
    });
    expect(stale).toHaveLength(3);
    await Bun.sleep(10);
    expect(calls).toHaveLength(6);
  });

  test("forgetting a scope drops the listings; a reconnect is not served the old models", async () => {
    const { subject, calls } = make({ rows: [CC1] });
    await subject.modelsFor({ actorId: "person-1", runnableOnly: true });
    expect(calls).toHaveLength(1);

    subject.forgetScope({ kind: "person", userId: "person-1" });
    await subject.modelsFor({ actorId: "person-1", runnableOnly: true });
    expect(calls).toHaveLength(2);
  });
});
