import { describe, expect, test } from "bun:test";
import {
  computeAccountPaceScore,
  formatReserveSwitchNotice,
  isAccountEligibleForRouting,
  isProviderRestrictionError,
  MAX_RESERVES,
  pickAccountByPace,
  validateReserveList,
} from "../../shared/model-accounts-rotation";
import { parseAgentModelInput } from "../src/agents/model-settings";
import {
  selectNextReserveAndBuildState,
  shouldReturnToPrimary,
} from "../src/agents/reserve-lifecycle";
import { accountStatus } from "../src/model-accounts/status";

describe("#715 AI accounts: toggle off, up to 4 reserves, switch/reset & pace rotation", () => {
  test("1) Disabled account never routes, stays in list, and routes again when re-enabled", () => {
    const accounts = [
      {
        id: "acc-1",
        provider: "openai",
        label: "Principal",
        priority: 1,
        enabled: false,
        status: "ok" as const,
      },
      {
        id: "acc-2",
        provider: "openai",
        label: "Reserva 1",
        priority: 2,
        enabled: true,
        status: "ok" as const,
      },
    ];
    expect(isAccountEligibleForRouting(accounts[0]!)).toBe(false);
    expect(pickAccountByPace(accounts)?.id).toBe("acc-2");

    // Re-enable with one toggle -> routes again as priority 1.
    accounts[0]!.enabled = true;
    expect(isAccountEligibleForRouting(accounts[0]!)).toBe(true);
    expect(pickAccountByPace(accounts)?.id).toBe("acc-1");
  });

  test("2) 5th reserve is rejected (max 4 reserves)", () => {
    const five = Array.from({ length: 5 }, (_, i) => ({
      provider: "openai",
      model: "gpt-5",
      accountId: `acc-${i + 1}`,
    }));
    expect(MAX_RESERVES).toBe(4);
    const validated = validateReserveList(five);
    expect(validated.ok).toBe(false);
    if (!validated.ok) expect(validated.code).toBe("too_many_reserves");

    const four = validateReserveList(five.slice(0, 4));
    expect(four.ok).toBe(true);
  });

  test("3) Limit hit switches to next eligible reserve, skips disabled/restricted, and emits single-line pt-BR notice", () => {
    const t0 = Date.parse("2026-12-08T12:00:00Z");
    const resetMs = Date.parse("2026-12-08T17:00:00Z");

    const switched = selectNextReserveAndBuildState({
      from: {
        provider: "openai",
        model: "gpt-5",
        accountId: "acc-main",
        accountLabel: "Conta Principal",
      },
      reserves: [
        {
          provider: "openai",
          model: "gpt-5",
          accountId: "acc-off",
          accountLabel: "Conta Desligada",
          enabled: false,
          status: "ok",
        },
        {
          provider: "openai",
          model: "gpt-5",
          accountId: "acc-hold",
          accountLabel: "Conta Restrita",
          enabled: true,
          status: "restricted",
        },
        {
          provider: "openai",
          model: "gpt-5",
          accountId: "acc-r2",
          accountLabel: "Reserva Trabalho",
          enabled: true,
          status: "ok",
        },
      ],
      code: "provider_rate_limited",
      refusal: {
        message: "Rate limit exceeded",
        resetsAtMs: resetMs,
      },
      nowMs: t0,
      locale: "pt-BR",
    });

    expect(switched).not.toBeNull();
    expect(switched!.reserve.accountId).toBe("acc-r2");
    expect(switched!.notice).toBe(
      "Mudei para Reserva Trabalho porque Conta Principal chegou ao limite.",
    );
    expect(switched!.rotation.fromAccountId).toBe("acc-main");
    expect(switched!.rotation.toAccountId).toBe("acc-r2");
    expect(
      formatReserveSwitchNotice({
        fromAccountLabel: "A",
        toAccountLabel: "B",
        locale: "en",
      }),
    ).toBe("Switched to B because A reached its limit.");
  });

  test("4) Window reset returns to primary account", () => {
    const until = "2026-12-08T17:00:00.000Z";
    expect(
      shouldReturnToPrimary({ until }, Date.parse("2026-12-08T16:59:59Z")),
    ).toBe(false);
    expect(
      shouldReturnToPrimary({ until }, Date.parse("2026-12-08T17:00:00Z")),
    ).toBe(true);
    expect(
      shouldReturnToPrimary({ until }, Date.parse("2026-12-08T17:05:00Z")),
    ).toBe(true);
  });

  test("5) Pace rotation prefers higher remaining-per-day headroom and skips exhausted or restricted accounts", () => {
    const now = Date.parse("2026-12-08T12:00:00Z");
    const in5Days = new Date(now + 5 * 86_400_000).toISOString();

    const fastBurn = {
      id: "acc-burn",
      provider: "openai-codex",
      label: "Queimando",
      priority: 1,
      enabled: true,
      status: "ok" as const,
      windows: [{ key: "week", usedPercent: 80, resetAt: in5Days }], // 20% / 5d = 4%/day
    };
    const healthy = {
      id: "acc-healthy",
      provider: "openai-codex",
      label: "Folga",
      priority: 2,
      enabled: true,
      status: "ok" as const,
      windows: [{ key: "week", usedPercent: 28, resetAt: in5Days }], // 72% / 5d = 14.4%/day
    };
    const exhausted = {
      id: "acc-full",
      provider: "openai-codex",
      label: "Cheia",
      priority: 0,
      enabled: true,
      status: "ok" as const,
      windows: [{ key: "week", usedPercent: 100, resetAt: in5Days }],
    };

    expect(computeAccountPaceScore(healthy.windows, now)).toBeGreaterThan(
      computeAccountPaceScore(fastBurn.windows, now)!,
    );
    expect(pickAccountByPace([exhausted, fastBurn, healthy], now)?.id).toBe(
      "acc-healthy",
    );

    // Restricted / on-hold accounts are classified cleanly and never retried.
    expect(
      isProviderRestrictionError(
        "Your account is on hold pending billing review",
      ),
    ).toBe(true);
    expect(
      accountStatus(
        { status: "restricted", pausedUntil: null, lastErrorCode: 403 },
        now,
      ).status,
    ).toBe("restricted");
  });

  test("6) Agents without rotation or reserves configured keep priority order and default behavior untouched", () => {
    const accounts = [
      {
        id: "acc-2",
        provider: "openai",
        label: "Segunda",
        priority: 2,
        enabled: true,
        status: "ok" as const,
      },
      {
        id: "acc-1",
        provider: "openai",
        label: "Primeira",
        priority: 1,
        enabled: true,
        status: "ok" as const,
      },
    ];
    expect(pickAccountByPace(accounts)?.id).toBe("acc-1");
    expect(shouldReturnToPrimary(null)).toBe(false);
  });

  test("7) the server itself refuses a fifth reserve and accepts four", () => {
    const entry = (index: number) => ({
      provider: "openai",
      model: "gpt-5",
      accountId: `acc-${index}`,
    });
    const four = parseAgentModelInput({
      fallback: { policy: "auto", order: [1, 2, 3, 4].map(entry) },
    });
    expect(four.ok).toBe(true);

    const five = parseAgentModelInput({
      fallback: { policy: "auto", order: [1, 2, 3, 4, 5].map(entry) },
    });
    expect(five.ok).toBe(false);
    if (!five.ok) expect(five.error).toContain("at most 4");

    // An uncertain fallback list ("ask") keeps its own, larger cap.
    const ask = parseAgentModelInput({
      fallback: { policy: "ask", order: [1, 2, 3, 4, 5].map(entry) },
    });
    expect(ask.ok).toBe(true);
  });

  test("8) selectAccountForTurn honors pace mode, priority/none mode, and never picks disabled accounts", async () => {
    const { selectAccountForTurn } = await import(
      "../src/agents/reserve-lifecycle"
    );
    const now = Date.parse("2026-12-08T12:00:00Z");
    const in5Days = new Date(now + 5 * 86_400_000).toISOString();

    const candidates = [
      {
        id: "acc-disabled",
        priority: 0,
        enabled: false,
        status: "ok" as const,
        windows: [{ key: "week", usedPercent: 5, resetAt: in5Days }],
      },
      {
        id: "acc-busy",
        priority: 1,
        enabled: true,
        status: "ok" as const,
        windows: [{ key: "week", usedPercent: 85, resetAt: in5Days }],
      },
      {
        id: "acc-headroom",
        priority: 2,
        enabled: true,
        status: "ok" as const,
        windows: [{ key: "week", usedPercent: 15, resetAt: in5Days }],
      },
    ];

    // Pace mode picks the account with more headroom and skips disabled.
    expect(
      selectAccountForTurn({ rotation: "pace", candidates, nowMs: now })?.id,
    ).toBe("acc-headroom");

    // Priority/none mode picks lowest priority eligible account and still skips disabled.
    expect(
      selectAccountForTurn({ rotation: "none", candidates, nowMs: now })?.id,
    ).toBe("acc-busy");
    expect(
      selectAccountForTurn({ rotation: "priority", candidates, nowMs: now })
        ?.id,
    ).toBe("acc-busy");

    // All disabled -> null in both modes.
    const allDisabled = candidates.map((c) => ({ ...c, enabled: false }));
    expect(
      selectAccountForTurn({
        rotation: "pace",
        candidates: allDisabled,
        nowMs: now,
      }),
    ).toBeNull();
    expect(
      selectAccountForTurn({
        rotation: "none",
        candidates: allDisabled,
        nowMs: now,
      }),
    ).toBeNull();
  });

  test("9) createClaudeCodeAccounts persists setEnabled and reorder in accounts.json", async () => {
    const { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } =
      await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { createClaudeCodeAccounts } = await import(
      "../src/agents/claude-code"
    );

    const idA = "11111111-1111-4111-8111-111111111111";
    const idB = "22222222-2222-4222-8222-222222222222";
    const dir = mkdtempSync(join(tmpdir(), "openbot-claude-715-"));
    try {
      const storeDir = join(dir, "claude-code");
      mkdirSync(storeDir, { recursive: true });
      const storePath = join(storeDir, "accounts.json");
      writeFileSync(
        storePath,
        JSON.stringify({
          version: 1,
          accounts: [
            {
              id: idA,
              label: "Conta A",
              ownerUserId: "u1",
              createdAt: "2026-12-01T00:00:00Z",
              enabled: true,
              priority: 0,
            },
            {
              id: idB,
              label: "Conta B",
              ownerUserId: "u1",
              createdAt: "2026-12-02T00:00:00Z",
              enabled: true,
              priority: 1,
            },
          ],
        }),
      );

      const accounts = createClaudeCodeAccounts({ home: dir });

      expect(await accounts.setEnabled("u1", idA, false)).toBe(true);
      expect(await accounts.setEnabled("other-user", idA, false)).toBe(false);

      // Verify persistence in accounts.json on disk.
      const afterToggle = JSON.parse(readFileSync(storePath, "utf8")) as {
        accounts: Array<{ id: string; enabled?: boolean; priority?: number }>;
      };
      expect(afterToggle.accounts.find((a) => a.id === idA)?.enabled).toBe(
        false,
      );

      // Reorder: move acc-b to priority 0 and verify persistence on disk.
      expect(await accounts.reorder("u1", idB, 0)).toBe(true);
      const afterReorder = JSON.parse(readFileSync(storePath, "utf8")) as {
        accounts: Array<{ id: string; enabled?: boolean; priority?: number }>;
      };
      expect(afterReorder.accounts.find((a) => a.id === idB)?.priority).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("10) PATCH /:id/enabled and /:id/priority return 501 when Claude source lacks persistence methods", async () => {
    const { Hono } = await import("hono");
    const { createModelAccountsRoutes } = await import(
      "../src/model-accounts/routes"
    );
    const sourceWithoutMethods = {
      list: async () => ({ version: 1, accounts: [] }),
      remove: async () => false,
    };
    const app = new Hono();
    app.use("*", async (context, next) => {
      context.set(
        "actor" as never,
        {
          id: "u1",
          email: "u1@example.test",
          role: "admin",
        } as never,
      );
      await next();
    });
    app.route(
      "/api/me/model-accounts",
      createModelAccountsRoutes({
        requireUser: async (_context, next) => {
          await next();
        },
        company: false,
        personalEnabled: () => true,
        claudeCode: sourceWithoutMethods as never,
        store: {
          get: async () => null,
          list: async () => [],
          setEnabled: async () => null,
        } as never,
        pool: {
          invoke: async () => ({
            accounts: [],
            strategy: "fill_first",
            createdId: null,
          }),
        } as never,
      }),
    );

    const enabledRes = await app.request(
      "/api/me/model-accounts/claude-code:account-1/enabled",
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ enabled: false }),
      },
    );
    expect(enabledRes.status).toBe(501);

    const priorityRes = await app.request(
      "/api/me/model-accounts/claude-code:account-1/priority",
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ priority: 1 }),
      },
    );
    expect(priorityRes.status).toBe(501);
  });
});
