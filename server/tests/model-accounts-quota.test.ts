import { describe, expect, test } from "bun:test";
import type { MiddlewareHandler } from "hono";
import type { AppVariables } from "../src/auth/guards";
import type {
  createModelAccountsPool,
  Scope,
} from "../src/model-accounts/pool";
import {
  parseQuotaLine,
  planQuotaFor,
  QUOTA_MIN_INTERVAL_MS,
  type QuotaSnapshot,
  quotaIsFresh,
  quotaReset,
  supportsPlanQuota,
} from "../src/model-accounts/quota";
import { createModelAccountsRoutes } from "../src/model-accounts/routes";
import type { ModelAccountStore } from "../src/model-accounts/store";

const nowIso = "2026-11-12T12:00:00.000Z";
const nowMs = Date.parse(nowIso);

describe("the window that blocked an account (#609)", () => {
  const snapshot = {
    windows: [
      {
        key: "session",
        usedPercent: 40,
        resetAt: "2026-11-12T17:00:00Z",
        scope: "account",
      },
      {
        key: "week",
        usedPercent: 100,
        resetAt: "2026-11-19T12:00:00Z",
        scope: "account",
      },
      {
        key: "month",
        usedPercent: 100,
        resetAt: "2026-11-01T12:00:00Z",
        scope: "account",
      },
    ],
  };

  test("names the fullest window whose reset is still ahead", () => {
    expect(quotaReset(snapshot, nowMs)).toEqual({
      at: Date.parse("2026-11-19T12:00:00Z"),
      window: "week",
    });
  });

  test("ignores a reset in the past and an unknown window", () => {
    expect(
      quotaReset(
        {
          windows: [
            { key: "month", usedPercent: 100, resetAt: "2026-11-01T12:00:00Z" },
            { key: "other", usedPercent: 90, resetAt: "2026-11-19T12:00:00Z" },
          ],
        },
        nowMs,
      ),
    ).toBeUndefined();
  });
});

describe("plan quota parsing", () => {
  test("a valid answer keeps its windows and drops everything else", () => {
    const line = JSON.stringify({
      ok: true,
      provider: "openai-codex",
      plan: "plus",
      source: "codex_usage_api",
      fetchedAt: nowIso,
      windows: [
        {
          key: "session",
          usedPercent: 40,
          resetAt: "2026-11-12T17:00:00Z",
          scope: "account",
        },
        { key: "week", usedPercent: 62, resetAt: null, scope: "account" },
        { key: "week_model", usedPercent: 12, resetAt: null, scope: "model" },
      ],
      details: ["token fake-leak"],
      raw: { access_token: "fake-leak" },
    });
    const snapshot = parseQuotaLine(line, nowIso) as QuotaSnapshot;
    expect(snapshot.plan).toBe("plus");
    expect(snapshot.windows.map((w) => w.key)).toEqual([
      "session",
      "week",
      "week_model",
    ]);
    expect(snapshot.windows[0]?.resetAt).toBe("2026-11-12T17:00:00.000Z");
    expect(JSON.stringify(snapshot)).not.toContain("fake-leak");
    expect(snapshot).not.toHaveProperty("raw");
    expect(snapshot).not.toHaveProperty("details");
  });

  test("garbage is refused, unknown keys become other, and bad numbers are dropped", () => {
    expect(parseQuotaLine("not json", nowIso)).toBeNull();
    expect(parseQuotaLine("[]", nowIso)).toBeNull();
    const line = JSON.stringify({
      ok: true,
      provider: "opencode-go",
      windows: [
        { key: "nonsense", usedPercent: 5 },
        { key: "session", usedPercent: "lots" },
        { key: "session", usedPercent: Number.NaN, resetAt: "not a date" },
      ],
    });
    const snapshot = parseQuotaLine(line, nowIso) as QuotaSnapshot;
    expect(
      snapshot.windows.map((w) => [w.key, w.usedPercent, w.resetAt]),
    ).toEqual([
      ["other", 5, null],
      ["session", null, null],
      ["session", null, null],
    ]);
    expect(snapshot.fetchedAt).toBe(nowIso);
  });

  test("an unavailable answer carries a short reason only", () => {
    const snapshot = parseQuotaLine(
      JSON.stringify({
        ok: false,
        unavailableReason: "no_credentials_or_fetch_failed",
      }),
      nowIso,
    ) as QuotaSnapshot;
    expect(snapshot.unavailableReason).toBe("no_credentials_or_fetch_failed");
    expect(snapshot.windows).toEqual([]);
    const hostile = parseQuotaLine(
      JSON.stringify({
        ok: false,
        unavailableReason: "<script>alert(1)</script>",
      }),
      nowIso,
    ) as QuotaSnapshot;
    expect(hostile.unavailableReason).toBe("unavailable");
  });
});

describe("plan quota windows", () => {
  test("a read is fresh for a minute and no longer", () => {
    expect(quotaIsFresh(new Date(nowMs - 30_000).toISOString(), nowMs)).toBe(
      true,
    );
    expect(
      quotaIsFresh(
        new Date(nowMs - QUOTA_MIN_INTERVAL_MS - 1).toISOString(),
        nowMs,
      ),
    ).toBe(false);
    expect(quotaIsFresh(null, nowMs)).toBe(false);
  });

  test("Codex, OpenCode Go and both CommandCode key names have a plan quota; Claude does not", () => {
    expect(supportsPlanQuota("openai-codex")).toBe(true);
    expect(supportsPlanQuota("opencode-go")).toBe(true);
    expect(supportsPlanQuota("commandcode")).toBe(true);
    expect(supportsPlanQuota("commandcode-anthropic")).toBe(true);
    expect(supportsPlanQuota("anthropic")).toBe(false);
    expect(supportsPlanQuota("openrouter")).toBe(false);
  });

  test("the usage view lists each quota account with its answer, or why there is none yet", () => {
    const entries = planQuotaFor([
      {
        id: "a",
        provider: "openai-codex",
        vendor: "openai",
        label: "ChatGPT",
        quotaSnapshot: null,
        quotaFetchedAt: null,
      },
      {
        id: "b",
        provider: "opencode-go",
        vendor: "opencode-go",
        label: "Go",
        quotaSnapshot: {
          provider: "opencode-go",
          plan: null,
          source: "go_usage_api",
          fetchedAt: nowIso,
          windows: [
            {
              key: "session",
              usedPercent: 10,
              resetAt: null,
              scope: "account",
            },
          ],
          unavailableReason: null,
        },
        quotaFetchedAt: nowIso,
      },
      {
        id: "c",
        provider: "deepseek",
        vendor: "deepseek",
        label: "DeepSeek",
        quotaSnapshot: null,
        quotaFetchedAt: null,
      },
    ]);
    expect(entries.map((entry) => entry.accountId)).toEqual(["a", "b"]);
    expect(entries[0]).toMatchObject({
      unavailableReason: "not_read_yet",
      windows: [],
    });
    expect(entries[1]).toMatchObject({
      fetchedAt: nowIso,
      unavailableReason: null,
    });
    expect(entries[1]?.windows[0]).toMatchObject({
      key: "session",
      usedPercent: 10,
    });
  });

  test("the CommandCode answer keeps the account id and the three windows", () => {
    const entries = planQuotaFor([
      {
        id: "cc-account",
        provider: "commandcode",
        vendor: "commandcode",
        label: "commandcode-1",
        quotaSnapshot: {
          provider: "commandcode",
          plan: "individual-goat",
          source: "commandcode_alpha",
          fetchedAt: nowIso,
          windows: [
            {
              key: "session",
              usedPercent: 0,
              resetAt: null,
              scope: "account",
            },
            {
              key: "week",
              usedPercent: 96.68,
              resetAt: null,
              scope: "account",
            },
            {
              key: "month",
              usedPercent: 48.34,
              resetAt: null,
              scope: "account",
            },
          ],
          unavailableReason: null,
        },
        quotaFetchedAt: nowIso,
      },
    ]);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      accountId: "cc-account",
      provider: "commandcode",
      vendor: "commandcode",
      plan: "individual-goat",
      fetchedAt: nowIso,
      unavailableReason: null,
    });
    expect(entries[0]?.windows.map((window) => window.key)).toEqual([
      "session",
      "week",
      "month",
    ]);
    expect(entries[0]?.windows.map((window) => window.usedPercent)).toEqual([
      0, 96.68, 48.34,
    ]);
  });
});

describe("plan quota route", () => {
  type Row = {
    id: string;
    owner: string;
    provider: string;
    label: string;
    poolEntryId: string;
    quotaSnapshot: Record<string, unknown> | null;
    quotaFetchedAt: Date | null;
  };

  function fixture(readAnswer: string | null) {
    let answer = readAnswer;
    const rows: Row[] = [
      {
        id: "11111111-1111-4111-8111-111111111111",
        owner: "alice",
        provider: "openai-codex",
        label: "ChatGPT",
        poolEntryId: "entry-personal",
        quotaSnapshot: null,
        quotaFetchedAt: null,
      },
      {
        id: "22222222-2222-4222-8222-222222222222",
        owner: "alice",
        provider: "anthropic",
        label: "Claude",
        poolEntryId: "entry-claude",
        quotaSnapshot: null,
        quotaFetchedAt: null,
      },
      {
        // A second account with the SAME provider: the defect is that both rows drew one quota.
        id: "33333333-3333-4333-8333-333333333333",
        owner: "alice",
        provider: "openai-codex",
        label: "ChatGPT do trabalho",
        poolEntryId: "entry-work",
        quotaSnapshot: null,
        quotaFetchedAt: null,
      },
      {
        id: "44444444-4444-4444-8444-444444444444",
        owner: "alice",
        provider: "commandcode",
        label: "CommandCode",
        poolEntryId: "entry-cc",
        quotaSnapshot: null,
        quotaFetchedAt: null,
      },
    ];
    // What each read was asked for: the account id, never only the provider.
    const reads: string[] = [];
    const owner = (scope: Scope) =>
      scope.kind === "company" ? "company" : scope.userId;
    const store = {
      get: async (scope: Scope, id: string) =>
        rows.find((r) => r.owner === owner(scope) && r.id === id) ?? null,
      setQuota: async (
        scope: Scope,
        id: string,
        quota: { snapshot: Record<string, unknown>; fetchedAt: Date },
      ) => {
        const row = rows.find((r) => r.owner === owner(scope) && r.id === id);
        if (row)
          Object.assign(row, {
            quotaSnapshot: quota.snapshot,
            quotaFetchedAt: quota.fetchedAt,
          });
        return row ? [row] : [];
      },
      list: async () => [],
      strategies: async () => new Map(),
      setStrategy: async () => ({}),
    } as unknown as ModelAccountStore;
    const pool = {
      invoke: async () => ({
        accounts: [],
        strategy: "fill_first",
        createdId: null,
      }),
      readAccountUsage: async (
        _scope: Scope,
        provider: string,
        accountId: string,
      ) => {
        reads.push(`${provider}:${accountId}`);
        return answer;
      },
    } as unknown as ReturnType<typeof createModelAccountsPool>;
    const app = (id: string) => {
      const requireUser: MiddlewareHandler<{
        Variables: AppVariables;
      }> = async (c, next) => {
        c.set("actor", { id, email: `${id}@example.test`, role: "user" });
        await next();
      };
      return createModelAccountsRoutes({
        pool,
        store,
        requireUser,
        company: false,
        personalEnabled: () => true,
      });
    };
    return {
      app,
      rows,
      reads,
      setAnswer: (next: string | null) => {
        answer = next;
      },
    };
  }

  const codexLine = JSON.stringify({
    ok: true,
    provider: "openai-codex",
    plan: "plus",
    source: "codex_usage_api",
    fetchedAt: new Date().toISOString(),
    windows: [
      { key: "session", usedPercent: 40, resetAt: null, scope: "account" },
    ],
  });

  const commandcodeLine = JSON.stringify({
    ok: true,
    provider: "commandcode",
    plan: "goat",
    source: "commandcode_alpha",
    fetchedAt: new Date().toISOString(),
    windows: [
      { key: "session", usedPercent: 0, resetAt: null, scope: "account" },
      { key: "week", usedPercent: 96.69, resetAt: null, scope: "account" },
      { key: "month", usedPercent: 48.34, resetAt: null, scope: "account" },
    ],
  });

  test("a CommandCode account is read through its own pool entry", async () => {
    const f = fixture(commandcodeLine);
    const response = await f
      .app("alice")
      .request("/44444444-4444-4444-8444-444444444444/quota", {
        method: "POST",
      });
    expect(response.status).toBe(200);
    const answer = await response.json();
    expect(answer.refreshed).toBe(true);
    expect(answer.quota).toMatchObject({
      provider: "commandcode",
      plan: "goat",
      windows: [
        { key: "session", usedPercent: 0 },
        { key: "week", usedPercent: 96.69 },
        { key: "month", usedPercent: 48.34 },
      ],
    });
    expect(f.reads).toEqual(["commandcode:entry-cc"]);
  });

  test("a failed CommandCode read is stored with a safe reason and logged", async () => {
    const f = fixture(
      JSON.stringify({
        ok: false,
        unavailableReason: "commandcode_fetch_failed",
      }),
    );
    const logged: string[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    };
    let response: Response;
    try {
      response = await f
        .app("alice")
        .request("/44444444-4444-4444-8444-444444444444/quota", {
          method: "POST",
        });
    } finally {
      console.error = original;
    }
    expect(response.status).toBe(200);
    const answer = await response.json();
    expect(answer.quota).toMatchObject({
      unavailableReason: "commandcode_fetch_failed",
      windows: [],
    });
    const line = logged.join("\n");
    expect(line).toContain('"type":"model-account-quota-unavailable"');
    expect(line).toContain('"provider":"commandcode"');
    expect(line).toContain('"code":"commandcode_fetch_failed"');
  });

  test("a failed CommandCode read is retried inside the freshness window", async () => {
    const f = fixture(
      JSON.stringify({
        ok: false,
        unavailableReason: "commandcode_fetch_failed",
      }),
    );
    const first = await f
      .app("alice")
      .request("/44444444-4444-4444-8444-444444444444/quota", {
        method: "POST",
      });
    expect((await first.json()).quota).toMatchObject({
      unavailableReason: "commandcode_fetch_failed",
      windows: [],
    });

    f.setAnswer(commandcodeLine);
    const second = await f
      .app("alice")
      .request("/44444444-4444-4444-8444-444444444444/quota", {
        method: "POST",
      });
    const answer = await second.json();
    expect(f.reads).toEqual(["commandcode:entry-cc", "commandcode:entry-cc"]);
    expect(answer.refreshed).toBe(true);
    expect(answer.quota).toMatchObject({
      provider: "commandcode",
      plan: "goat",
      unavailableReason: null,
    });
    expect(
      (answer.quota.windows as Array<{ key: string }>).map(
        (window) => window.key,
      ),
    ).toEqual(["session", "week", "month"]);
  });

  test("a Claude account has no plan quota; another person's account is not found", async () => {
    const f = fixture(codexLine);
    const alice = f.app("alice");
    const claude = await alice.request(
      "/22222222-2222-4222-8222-222222222222/quota",
      { method: "POST" },
    );
    expect(claude.status).toBe(422);
    expect(await claude.json()).toMatchObject({ error: "quota_unavailable" });
    const bob = f.app("bob");
    const other = await bob.request(
      "/11111111-1111-4111-8111-111111111111/quota",
      { method: "POST" },
    );
    expect(other.status).toBe(404);
    expect(f.reads).toEqual([]);
  });

  test("the first read is stored; a second request inside a minute reuses it without a new read", async () => {
    const f = fixture(codexLine);
    const alice = f.app("alice");
    const id = "11111111-1111-4111-8111-111111111111";
    const first = await (
      await alice.request(`/${id}/quota`, { method: "POST" })
    ).json();
    expect(first.refreshed).toBe(true);
    expect(first.quota.windows[0]).toMatchObject({
      key: "session",
      usedPercent: 40,
    });
    expect(first.quota.plan).toBe("plus");
    const second = await (
      await alice.request(`/${id}/quota`, { method: "POST" })
    ).json();
    expect(second.refreshed).toBe(false);
    expect(f.reads).toEqual(["openai-codex:entry-personal"]);
  });

  test("two accounts of one provider are read by their own ids, and neither answers for the other", async () => {
    const f = fixture(codexLine);
    const alice = f.app("alice");
    const personal = "11111111-1111-4111-8111-111111111111";
    const work = "33333333-3333-4333-8333-333333333333";
    const first = await (
      await alice.request(`/${personal}/quota`, { method: "POST" })
    ).json();
    const second = await (
      await alice.request(`/${work}/quota`, { method: "POST" })
    ).json();
    // Each request read its own pool entry, and each answer names its own account.
    expect(f.reads).toEqual([
      "openai-codex:entry-personal",
      "openai-codex:entry-work",
    ]);
    expect(first.quota.accountId).toBe(personal);
    expect(second.quota.accountId).toBe(work);
  });

  test("a stale answer is served at once and read again behind it", async () => {
    const f = fixture(codexLine);
    const id = "11111111-1111-4111-8111-111111111111";
    f.rows[0]!.quotaFetchedAt = new Date(
      Date.now() - QUOTA_MIN_INTERVAL_MS - 60_000,
    );
    f.rows[0]!.quotaSnapshot = {
      provider: "openai-codex",
      plan: "plus",
      source: "x",
      fetchedAt: "old",
      windows: [],
      unavailableReason: null,
    };
    const first = await (
      await f.app("alice").request(`/${id}/quota`, { method: "POST" })
    ).json();
    expect(first.refreshed).toBe(false);
    expect(first.quota.windows).toEqual([]);
    await Bun.sleep(20);
    expect(f.reads).toHaveLength(1);
    const second = await (
      await f.app("alice").request(`/${id}/quota`, { method: "POST" })
    ).json();
    expect(second.refreshed).toBe(false);
    expect(second.quota.windows[0]).toMatchObject({
      key: "session",
      usedPercent: 40,
    });
  });

  test("a helper that prints nothing is recorded as helper_failed, not as an empty plan", async () => {
    const f = fixture(null);
    const res = await (
      await f
        .app("alice")
        .request("/11111111-1111-4111-8111-111111111111/quota", {
          method: "POST",
        })
    ).json();
    expect(res.refreshed).toBe(true);
    expect(res.quota).toMatchObject({
      unavailableReason: "helper_failed",
      windows: [],
    });
  });
});
