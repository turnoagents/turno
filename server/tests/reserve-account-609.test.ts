import { describe, expect, it } from "bun:test";
import {
  buildReserveState,
  sanitizeProviderError,
} from "../src/agents/reserve-lifecycle";
import {
  createModelChoices,
  quotaLimitReset,
} from "../src/channels/model-choice";
import type { Database } from "../src/db/client";
import type { ModelCatalogueReader } from "../src/model-catalogue";

/**
 * The real selection path: `createModelChoices().forRun` builds the fallback list a run reads when
 * the primary is refused. The tests here call that function, not a parallel policy helper.
 */

const clock = Date.parse("2026-12-07T10:00:00.000Z");

function fakeDatabase(): Database {
  return {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => [],
        }),
      }),
    }),
  } as unknown as Database;
}

function listing(overrides: Record<string, { status?: "ok" | "paused" }> = {}) {
  const model = (accountId: string, status: "ok" | "paused" = "ok") => ({
    id: "shared-model",
    label: `Shared ${accountId}`,
    tier: "current" as const,
    isNew: false,
    provider: "anthropic",
    account: {
      id: accountId,
      label: `Reserve ${accountId}`,
      via: "key" as const,
    },
    efforts: ["high"],
    ...(overrides[accountId]?.status
      ? { accountStatus: overrides[accountId].status }
      : status === "ok"
        ? {}
        : { accountStatus: status }),
  });
  return {
    provider: "anthropic",
    source: "anthropic" as const,
    default: "shared-model",
    exposure: "all" as const,
    models: [
      model("a", overrides.a?.status),
      model("b", overrides.b?.status),
      {
        id: "reserve-model",
        label: "Reserve model",
        tier: "current" as const,
        isNew: false,
        provider: "anthropic",
        account: { id: "b", label: "Reserve b", via: "key" as const },
        efforts: ["high"],
      },
    ],
    accounts: [],
  };
}

function catalogueOf(listingValue = listing()): ModelCatalogueReader {
  return {
    read: async () => listingValue,
    choose: async (input: {
      model: string;
      provider?: string;
      accountId?: string | null;
      effort?: string | null;
    }) => ({
      model: input.model,
      label: input.model,
      effort: input.effort ?? "high",
      route: {
        accountId:
          input.accountId ??
          (input.model === "reserve-model" ? "b" : "primary"),
        poolProvider: input.provider ?? "anthropic",
        via: "key" as const,
      },
    }),
    allows: async () => true,
    effortsFor: async () => ["high"],
  } as unknown as ModelCatalogueReader;
}

function agentOf(
  reserve: {
    provider: string;
    model: string;
    accountId: string | null;
    effort?: string | null;
    until: string;
    reason: string;
  } | null = null,
) {
  return async () => ({
    model: {
      provider: "anthropic",
      model: "shared-model",
      accountId: "primary",
      effort: "high",
    },
    fallback: {
      policy: "automatic" as const,
      candidates: [
        {
          provider: "anthropic",
          model: "shared-model",
          accountId: "a",
          label: "Reserve A",
          accountLabel: "A",
          effort: "high",
        },
        {
          provider: "anthropic",
          model: "shared-model",
          accountId: "b",
          label: "Reserve B",
          accountLabel: "B",
          effort: "high",
        },
      ],
    },
    reserve,
  });
}

function choices(options: {
  listingValue?: ReturnType<typeof listing>;
  reserve?: Parameters<typeof agentOf>[0];
  now?: number;
  usable?: (accountId: string) => boolean;
  cleared?: string[];
}) {
  return createModelChoices({
    database: fakeDatabase(),
    model: { provider: "anthropic", defaultModel: "shared-model" },
    catalogue: catalogueOf(options.listingValue),
    enabled: () => true,
    now: () => options.now ?? clock,
    agentModel: agentOf(options.reserve ?? null),
    clearReserve: async (agentId) => {
      options.cleared?.push(agentId);
    },
    reserveUsable: async (_actorId, accountId) =>
      options.usable ? options.usable(accountId) : true,
  });
}

describe("the real model choice skips unusable reserves (#609)", () => {
  it("primary at its limit + reserve A at 100% + reserve B ok -> B is the fallback", async () => {
    const picked = await choices({ usable: (id) => id !== "a" }).forRun(
      "alice",
      "thread-1",
      { agentId: "bot" },
    );
    expect(picked.fallback?.candidates.map((c) => c.accountId)).toEqual(["b"]);
  });

  it("keeps the owner's order when both reserves are usable", async () => {
    const chosen = choices({}).forRun("alice", "thread-1", { agentId: "bot" });
    const picked = await chosen;
    // The fake agent above lists A then B; this asserts the order is preserved, never sorted.
    expect(picked.fallback?.candidates.map((c) => c.accountId)).toEqual([
      "a",
      "b",
    ]);
  });

  it("skips a reserve whose pool status is paused", async () => {
    const picked = await choices({
      listingValue: listing({ a: { status: "paused" } }),
    }).forRun("alice", "thread-1", { agentId: "bot" });
    expect(picked.fallback?.candidates.map((c) => c.accountId)).toEqual(["b"]);
  });

  it("stays on a live reserve without clearing it", async () => {
    const cleared: string[] = [];
    const picked = await choices({
      reserve: {
        provider: "anthropic",
        model: "reserve-model",
        accountId: "b",
        effort: "high",
        until: "2026-12-07T11:00:00.000Z",
        reason: "provider_rate_limited",
      },
      cleared,
    }).forRun("alice", "thread-1", { agentId: "bot" });
    expect(picked.model).toBe("reserve-model");
    expect(picked.route?.accountId).toBe("b");
    expect(picked.effort).toBe("high");
    expect(cleared).toEqual([]);
  });

  it("at the reset returns to the primary with the model and effort the person chose", async () => {
    const cleared: string[] = [];
    const picked = await choices({
      reserve: {
        provider: "anthropic",
        model: "reserve-model",
        accountId: "b",
        effort: "high",
        until: "2026-12-07T10:00:00.000Z",
        reason: "provider_rate_limited",
      },
      now: Date.parse("2026-12-07T11:00:00.000Z"),
      cleared,
    }).forRun("alice", "thread-1", { agentId: "bot" });
    expect(picked.model).toBe("shared-model");
    expect(picked.route?.accountId).toBe("primary");
    expect(picked.effort).toBe("high");
    expect(cleared).toEqual(["bot"]);
  });

  it("the quota helper reads a spent window and ignores a healthy or past one", () => {
    const nowMs = Date.parse("2026-12-07T10:00:00.000Z");
    expect(
      quotaLimitReset(
        {
          windows: [
            {
              key: "session",
              usedPercent: 100,
              resetAt: "2026-12-07T15:00:00.000Z",
            },
          ],
        },
        nowMs,
      ),
    ).toBe(Date.parse("2026-12-07T15:00:00.000Z"));
    expect(
      quotaLimitReset(
        {
          windows: [
            {
              key: "session",
              usedPercent: 12,
              resetAt: "2026-12-07T15:00:00.000Z",
            },
          ],
        },
        nowMs,
      ),
    ).toBeNull();
    expect(
      quotaLimitReset(
        {
          windows: [
            {
              key: "session",
              usedPercent: 100,
              resetAt: "2026-12-07T09:00:00.000Z",
            },
          ],
        },
        nowMs,
      ),
    ).toBeNull();
  });
});

describe("the reserve marker and the scrubber (#609)", () => {
  it("builds the reserve from the primary account's quota and keeps from/to", () => {
    const { reserve, rotation } = buildReserveState({
      from: {
        provider: "anthropic",
        model: "shared-model",
        accountId: "primary",
        accountLabel: "Primary",
      },
      to: {
        provider: "anthropic",
        model: "reserve-model",
        accountId: "b",
        accountLabel: "Reserve B",
      },
      code: "provider_rate_limited",
      primaryQuotaSnapshot: {
        windows: [
          {
            key: "session",
            usedPercent: 100,
            resetAt: "2026-12-07T13:30:00.000Z",
          },
        ],
      },
      reserveQuotaSnapshot: {
        windows: [
          {
            key: "session",
            usedPercent: 12,
            resetAt: "2026-12-07T14:55:00.000Z",
          },
        ],
      },
      nowMs: clock,
    });
    expect(reserve.until).toBe("2026-12-07T13:30:00.000Z");
    expect(reserve.window).toBe("session");
    expect(reserve.fromAccountId).toBe("primary");
    expect(rotation.toAccountId).toBe("b");
  });

  it("scrubs Google, AWS and GitLab credentials from provider errors", () => {
    const googleKey = "AIza" + "SyA1234567890abcdefghijklmnopqrstuv";
    const awsKey = "AKIA" + "IOSFODNN7EXAMPLE";
    const gitlabKey = "glpat-" + "abcdefghijklmnopqrst";
    const raw = `quota reached: ${googleKey} ${awsKey} ${gitlabKey}`;
    const clean = sanitizeProviderError(raw);
    expect(clean).not.toBeNull();
    expect(clean).not.toContain(googleKey);
    expect(clean).not.toContain(awsKey);
    expect(clean).not.toContain(gitlabKey);
    expect(clean).toContain("[REDACTED]");
  });

  it("keeps the rotation record free of the provider's raw key", () => {
    const googleKey = "AIza" + "SyA1234567890abcdefghijklmnopqrstuv";
    const { reserve, rotation } = buildReserveState({
      from: {
        provider: "google",
        model: "gemini-4-neon",
        accountId: "primary",
        accountLabel: "Google AI Pro",
      },
      to: {
        provider: "google",
        model: "gemini-4-neon",
        accountId: "reserve",
        accountLabel: "Google reserve",
      },
      code: "provider_rate_limited",
      refusal: {
        message: `quota reached for ${googleKey}; resets in 1 hour`,
      },
      nowMs: clock,
    });
    expect(reserve.providerError).not.toContain(googleKey);
    expect(rotation.providerError).not.toContain(googleKey);
    expect(rotation.fromAccountId).toBe("primary");
    expect(rotation.toAccountId).toBe("reserve");
  });
});
