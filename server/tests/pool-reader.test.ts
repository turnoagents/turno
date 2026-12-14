import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  cooldownSeconds,
  exhaustedUntil,
  namesQuotaExhaustion,
  nextTransientStrike,
  parseDeclaredReset,
  readPoolFromHome,
  TRANSIENT_BACKOFF_SECONDS,
  TRANSIENT_STREAK_RESET_SECONDS,
  transientCooldownSeconds,
} from "../src/model-accounts/pool-reader";
import { accountStatus } from "../src/model-accounts/status";

async function withPoolHome(
  auth: unknown,
  fn: (home: string) => Promise<void>,
): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "pool-reader-690-"));
  try {
    await writeFile(join(dir, "auth.json"), JSON.stringify(auth));
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const NOW = 1_795_291_656; // 2026-11-21T20:07:36Z

describe("pool-reader #690: rate-limit classification and backoff", () => {
  test("plain 429 without last_error_reset_at benches for 30s (transient), not 1h", async () => {
    await withPoolHome(
      {
        credential_pool: {
          openrouter: [
            {
              id: "acc-1",
              label: "Conta 1",
              auth_type: "api_key",
              priority: 0,
              last_status: "exhausted",
              last_error_code: 429,
              last_error_message: "Rate limit exceeded",
              last_status_at: NOW,
              api_key: "sk-fake-1",
            },
            {
              id: "acc-2",
              label: "Conta 2",
              auth_type: "api_key",
              priority: 1,
              last_status: "ok",
              last_status_at: NOW,
              api_key: "sk-fake-2",
            },
          ],
        },
      },
      async (home) => {
        const snap = await readPoolFromHome(home, "openrouter");
        expect(snap).not.toBeNull();
        expect(snap?.accounts[0]?.pausedUntil).toBe(NOW + 30);
        expect(snap?.accounts[0]?.pauseReason).toBe("transient");
        expect(snap?.accounts[1]?.pausedUntil).toBeNull();
        expect(snap?.accounts[1]?.pauseReason).toBeNull();
      },
    );
  });

  test("consecutive transient 429s back off 30s -> 2 min -> 5 min and cap at 5 min", async () => {
    expect(TRANSIENT_BACKOFF_SECONDS).toEqual([30, 120, 300]);
    expect(transientCooldownSeconds(undefined)).toBe(30);
    expect(transientCooldownSeconds(1)).toBe(30);
    expect(transientCooldownSeconds(2)).toBe(120);
    expect(transientCooldownSeconds(3)).toBe(300);
    expect(transientCooldownSeconds(4)).toBe(300);

    for (const [strikes, expected] of [
      [1, 30],
      [2, 120],
      [3, 300],
      [4, 300],
    ] as const) {
      await withPoolHome(
        {
          credential_pool: {
            openrouter: [
              {
                id: "acc-1",
                label: "Conta 1",
                auth_type: "api_key",
                priority: 0,
                last_status: "exhausted",
                last_error_code: 429,
                last_error_message: "Too many requests",
                last_status_at: NOW,
                cooldown_kind: "transient",
                transient_strikes: strikes,
                transient_at: NOW,
                api_key: "sk-fake-1",
              },
              {
                id: "acc-2",
                label: "Conta 2",
                auth_type: "api_key",
                priority: 1,
                last_status: "ok",
                last_status_at: NOW,
                api_key: "sk-fake-2",
              },
            ],
          },
        },
        async (home) => {
          const snap = await readPoolFromHome(home, "openrouter");
          expect(snap?.accounts[0]?.pausedUntil).toBe(NOW + expected);
          expect(snap?.accounts[0]?.pauseReason).toBe("transient");
        },
      );
    }
  });

  test("transient strike counter increments within 15 min and resets after 15 quiet min", () => {
    expect(nextTransientStrike(null, null, NOW)).toBe(1);
    expect(nextTransientStrike(NOW, 1, NOW + 31)).toBe(2);
    expect(nextTransientStrike(NOW, 2, NOW + 121)).toBe(3);
    expect(
      nextTransientStrike(NOW, 3, NOW + TRANSIENT_STREAK_RESET_SECONDS),
    ).toBe(4);
    expect(
      nextTransientStrike(NOW, 3, NOW + TRANSIENT_STREAK_RESET_SECONDS + 1),
    ).toBe(1);
  });

  test("sole credential caps transient backoff at 60s while preserving 30s first strike", () => {
    expect(cooldownSeconds(429, true, null, "transient", 1)).toBe(30);
    expect(cooldownSeconds(429, true, null, "transient", 2)).toBe(60);
    expect(cooldownSeconds(429, true, null, "transient", 3)).toBe(60);
  });

  test("spent quota / billing without a reset stays on 1h (quota)", async () => {
    await withPoolHome(
      {
        credential_pool: {
          openrouter: [
            {
              id: "acc-quota",
              label: "Cota gasta",
              auth_type: "api_key",
              priority: 0,
              last_status: "exhausted",
              last_error_code: 429,
              last_error_message:
                "You exceeded your current quota, please check your plan and billing details.",
              last_status_at: NOW,
              api_key: "sk-fake-1",
            },
            {
              id: "acc-usage",
              label: "Limite de uso",
              auth_type: "api_key",
              priority: 1,
              last_status: "exhausted",
              last_error_code: 429,
              last_error_message: "usage limit reached",
              last_status_at: NOW,
              api_key: "sk-fake-2",
            },
            {
              id: "acc-402",
              label: "Sem credito",
              auth_type: "api_key",
              priority: 2,
              last_status: "exhausted",
              last_error_code: 402,
              last_error_message: "Insufficient credits",
              last_status_at: NOW,
              api_key: "sk-fake-3",
            },
          ],
        },
      },
      async (home) => {
        const snap = await readPoolFromHome(home, "openrouter");
        expect(snap?.accounts[0]?.pausedUntil).toBe(NOW + 3600);
        expect(snap?.accounts[0]?.pauseReason).toBe("quota");
        expect(snap?.accounts[1]?.pausedUntil).toBe(NOW + 3600);
        expect(snap?.accounts[1]?.pauseReason).toBe("quota");
        expect(snap?.accounts[2]?.pausedUntil).toBe(NOW + 3600);
        expect(snap?.accounts[2]?.pauseReason).toBe("quota");
      },
    );
  });

  test("Google per-minute 429 without retry-in is transient (30s), not 1h quota", async () => {
    const googlePerMinute =
      "Quota exceeded for quota metric 'Generate Content API requests per minute'";
    expect(namesQuotaExhaustion(googlePerMinute)).toBe(false);
    expect(parseDeclaredReset(googlePerMinute, null, NOW)).toBeNull();
    await withPoolHome(
      {
        credential_pool: {
          google: [
            {
              id: "acc-g1",
              label: "Google 1",
              auth_type: "api_key",
              priority: 0,
              last_status: "exhausted",
              last_error_code: 429,
              last_error_message: googlePerMinute,
              last_status_at: NOW,
              api_key: "sk-fake-g1",
            },
            {
              id: "acc-g2",
              label: "Google 2",
              auth_type: "api_key",
              priority: 1,
              last_status: "ok",
              last_status_at: NOW,
              api_key: "sk-fake-g2",
            },
          ],
        },
      },
      async (home) => {
        const snap = await readPoolFromHome(home, "google");
        expect(snap?.accounts[0]?.pausedUntil).toBe(NOW + 30);
        expect(snap?.accounts[0]?.pauseReason).toBe("transient");
      },
    );
  });

  test("Gemini RESOURCE_EXHAUSTED ('Resource has been exhausted (e.g. check quota).') without retryDelay is transient (30s)", async () => {
    const geminiMsg = "Resource has been exhausted (e.g. check quota).";
    expect(namesQuotaExhaustion(geminiMsg)).toBe(false);
    expect(namesQuotaExhaustion(`RESOURCE_EXHAUSTED: ${geminiMsg}`)).toBe(
      false,
    );
    // Explicit account walls still win even when paired with RESOURCE_EXHAUSTED.
    expect(
      namesQuotaExhaustion(
        "RESOURCE_EXHAUSTED: You exceeded your current quota, please check your plan and billing details.",
      ),
    ).toBe(true);
    await withPoolHome(
      {
        credential_pool: {
          google: [
            {
              id: "acc-g1",
              label: "Gemini 1",
              auth_type: "api_key",
              priority: 0,
              last_status: "exhausted",
              last_error_code: 429,
              last_error_reason: "RESOURCE_EXHAUSTED",
              last_error_message: geminiMsg,
              last_status_at: NOW,
              api_key: "sk-fake-g1",
            },
            {
              id: "acc-g2",
              label: "Gemini 2",
              auth_type: "api_key",
              priority: 1,
              last_status: "ok",
              last_status_at: NOW,
              api_key: "sk-fake-g2",
            },
          ],
        },
      },
      async (home) => {
        const snap = await readPoolFromHome(home, "google");
        expect(snap?.accounts[0]?.pausedUntil).toBe(NOW + 30);
        expect(snap?.accounts[0]?.pauseReason).toBe("transient");
      },
    );
  });

  test("Google RetryInfo.retryDelay JSON payload sets window reset", async () => {
    const retryInfoPayload =
      '{"details":[{"@type":"type.googleapis.com/google.rpc.RetryInfo","retryDelay":"23s"}]}';
    expect(parseDeclaredReset(retryInfoPayload, null, NOW)).toBe(NOW + 23);
    await withPoolHome(
      {
        credential_pool: {
          google: [
            {
              id: "acc-g1",
              label: "Google 1",
              auth_type: "api_key",
              priority: 0,
              last_status: "exhausted",
              last_error_code: 429,
              last_error_message: retryInfoPayload,
              last_status_at: NOW,
              api_key: "sk-fake-g1",
            },
            {
              id: "acc-g2",
              label: "Google 2",
              auth_type: "api_key",
              priority: 1,
              last_status: "ok",
              last_status_at: NOW,
              api_key: "sk-fake-g2",
            },
          ],
        },
      },
      async (home) => {
        const snap = await readPoolFromHome(home, "google");
        expect(snap?.accounts[0]?.pausedUntil).toBe(NOW + 23);
        expect(snap?.accounts[0]?.pauseReason).toBe("window");
      },
    );
  });

  test("namesQuotaExhaustion distinguishes spent allowance from throttles and overloads", () => {
    expect(namesQuotaExhaustion("Rate limit exceeded")).toBe(false);
    expect(namesQuotaExhaustion("Too many requests")).toBe(false);
    expect(
      namesQuotaExhaustion(
        "This request would exceed your account's rate limit. Please try again later.",
      ),
    ).toBe(false);
    expect(namesQuotaExhaustion("Overloaded")).toBe(false);
    expect(
      namesQuotaExhaustion(
        "The service may be temporarily overloaded, please try again later",
      ),
    ).toBe(false);
    expect(namesQuotaExhaustion("usage limit reached")).toBe(true);
    expect(
      namesQuotaExhaustion(
        "You exceeded your current quota, please check your plan and billing details.",
      ),
    ).toBe(true);
    expect(namesQuotaExhaustion("Insufficient credits")).toBe(true);
  });

  test("last_error_reset_at remains the primary reset source (window)", async () => {
    const primaryReset = NOW + 900;
    await withPoolHome(
      {
        credential_pool: {
          openai: [
            {
              id: "acc-1",
              label: "Principal",
              auth_type: "api_key",
              priority: 0,
              last_status: "exhausted",
              last_error_code: 429,
              last_error_reset_at: primaryReset,
              last_error_message: "usage limit reached, resets in 8 hours",
              last_status_at: NOW,
              api_key: "sk-fake-1",
            },
            {
              id: "acc-2",
              label: "Reserva",
              auth_type: "api_key",
              priority: 1,
              last_status: "ok",
              last_status_at: NOW,
              api_key: "sk-fake-2",
            },
          ],
        },
      },
      async (home) => {
        const snap = await readPoolFromHome(home, "openai");
        expect(snap?.accounts[0]?.pausedUntil).toBe(primaryReset);
        expect(snap?.accounts[0]?.pauseReason).toBe("window");
      },
    );
  });

  test("declared reset in last_error_message without last_error_reset_at benches until reset (window)", async () => {
    await withPoolHome(
      {
        credential_pool: {
          openai: [
            {
              id: "acc-1",
              label: "Principal",
              auth_type: "api_key",
              priority: 0,
              last_status: "exhausted",
              last_error_code: 429,
              last_error_message: "usage limit reached, resets in 8 hours",
              last_status_at: NOW,
              api_key: "sk-fake-1",
            },
            {
              id: "acc-2",
              label: "Reserva",
              auth_type: "api_key",
              priority: 1,
              last_status: "ok",
              last_status_at: NOW,
              api_key: "sk-fake-2",
            },
          ],
        },
      },
      async (home) => {
        const snap = await readPoolFromHome(home, "openai");
        expect(snap?.accounts[0]?.pausedUntil).toBe(NOW + 8 * 3600);
        expect(snap?.accounts[0]?.pauseReason).toBe("window");
      },
    );
  });

  test("open Claude unified window treats 429 as transient and keeps only a shorter Retry-After", () => {
    const longBucket = exhaustedUntil(
      {
        last_status: "exhausted",
        last_error_code: 429,
        last_status_at: NOW,
        last_error_headers: {
          "anthropic-ratelimit-unified-status": "allowed",
          "anthropic-ratelimit-requests-reset": "1800s",
        },
      },
      false,
    );
    expect(longBucket).toBe(NOW + 30);

    const shortRetry = exhaustedUntil(
      {
        last_status: "exhausted",
        last_error_code: 429,
        last_status_at: NOW,
        last_error_headers: {
          "anthropic-ratelimit-unified-status": "allowed",
          "retry-after": "5",
        },
      },
      false,
    );
    expect(shortRetry).toBe(NOW + 5);
  });

  test("account returns automatically once pausedUntil passes, without restart", async () => {
    await withPoolHome(
      {
        credential_pool: {
          openrouter: [
            {
              id: "acc-1",
              label: "Conta 1",
              auth_type: "api_key",
              priority: 0,
              last_status: "exhausted",
              last_error_code: 429,
              last_error_message: "Rate limit exceeded",
              last_status_at: NOW,
              api_key: "sk-fake-1",
            },
            {
              id: "acc-2",
              label: "Conta 2",
              auth_type: "api_key",
              priority: 1,
              last_status: "ok",
              last_status_at: NOW,
              api_key: "sk-fake-2",
            },
          ],
        },
      },
      async (home) => {
        const snap = await readPoolFromHome(home, "openrouter");
        const acc = snap?.accounts[0];
        expect(acc).toBeDefined();
        const before = accountStatus(acc, (NOW + 10) * 1000);
        expect(before).toEqual({
          status: "paused",
          pausedUntil: new Date((NOW + 30) * 1000).toISOString(),
          pauseReason: "transient",
          pause: {
            reason: "transient",
            until: new Date((NOW + 30) * 1000).toISOString(),
          },
        });
        const after = accountStatus(acc, (NOW + 31) * 1000);
        expect(after).toEqual({ status: "ok", pausedUntil: null });
      },
    );
  });
});

describe("parseDeclaredReset", () => {
  test("parses text phrases from Hermes PR #163439", () => {
    expect(
      parseDeclaredReset("usage limit reached, resets in 8 hours", null, NOW),
    ).toBe(NOW + 8 * 3600);
    expect(
      parseDeclaredReset(
        "You've hit your usage limit. Try again in 2h 13m.",
        null,
        NOW,
      ),
    ).toBe(NOW + 2 * 3600 + 13 * 60);
    expect(
      parseDeclaredReset(
        "You exceeded your current quota. Please retry in 33.5s.",
        null,
        NOW,
      ),
    ).toBeCloseTo(NOW + 33.5, 5);
    expect(parseDeclaredReset("Please try again in 6m0s.", null, NOW)).toBe(
      NOW + 360,
    );
    expect(
      parseDeclaredReset("Please try again in 20ms.", null, NOW),
    ).toBeCloseTo(NOW + 0.02, 5);
    expect(
      parseDeclaredReset(
        "Rate limit exceeded: free-models-per-min (reset after 3s)",
        null,
        NOW,
      ),
    ).toBe(NOW + 3);
    expect(
      parseDeclaredReset(
        "Weekly limit reached, resets in 6 days 4 hours",
        null,
        NOW,
      ),
    ).toBe(NOW + 6 * 86_400 + 4 * 3600);
    expect(
      parseDeclaredReset(
        "Try again in a moment. Your usage resets in 2h",
        null,
        NOW,
      ),
    ).toBe(NOW + 7200);
    expect(parseDeclaredReset("quotaResetDelay: 45s", null, NOW)).toBe(
      NOW + 45,
    );
    expect(parseDeclaredReset("'resets_in_seconds': 30995", null, NOW)).toBe(
      NOW + 30_995,
    );
    expect(
      parseDeclaredReset(
        "Limit reached: resets at 5 requests per minute",
        null,
        NOW,
      ),
    ).toBeNull();
    expect(parseDeclaredReset("Rate limit exceeded", null, NOW)).toBeNull();
  });

  test("parses resets at clock times and ISO timestamps", () => {
    const baseUtc = Date.UTC(2026, 11, 4, 12, 0, 0) / 1000;
    expect(
      parseDeclaredReset("Your limit resets at 15:00 UTC", null, baseUtc),
    ).toBe(Date.UTC(2026, 11, 4, 15, 0, 0) / 1000);
    expect(parseDeclaredReset("resets at 11:00 UTC", null, baseUtc)).toBe(
      Date.UTC(2026, 11, 5, 11, 0, 0) / 1000,
    );
    expect(
      parseDeclaredReset(
        "Usage limit reached. Your limit resets at 2026-12-04T18:30:00Z",
        null,
        baseUtc,
      ),
    ).toBe(Date.UTC(2026, 11, 4, 18, 30, 0) / 1000);

    // Local clock time "resets at 3:00 PM" resolves to the next 15:00 in local time.
    const localNoon = new Date(2026, 11, 4, 12, 0, 0).getTime() / 1000;
    const expectedLocal3pm = new Date(2026, 11, 4, 15, 0, 0).getTime() / 1000;
    expect(
      parseDeclaredReset("Your limit resets at 3:00 PM", null, localNoon),
    ).toBe(expectedLocal3pm);
  });

  test("parses Retry-After, X-RateLimit-Reset, vendor and Anthropic unified headers", () => {
    expect(parseDeclaredReset(null, { "Retry-After": "120" }, NOW)).toBe(
      NOW + 120,
    );
    expect(
      parseDeclaredReset(null, new Headers({ "retry-after": "120" }), NOW),
    ).toBe(NOW + 120);
    // Epoch seconds and epoch ms (OpenRouter) in X-RateLimit-Reset
    expect(
      parseDeclaredReset(
        null,
        { "X-RateLimit-Reset": String(NOW + 5400) },
        NOW,
      ),
    ).toBe(NOW + 5400);
    expect(
      parseDeclaredReset(
        null,
        { "X-RateLimit-Reset": String((NOW + 5400) * 1000) },
        NOW,
      ),
    ).toBe(NOW + 5400);
    // Vendor bucket header
    expect(
      parseDeclaredReset(null, { "x-ratelimit-reset-requests": "6m0s" }, NOW),
    ).toBe(NOW + 360);
    // Anthropic unified headers: only when rejected/blocked, earliest future wins
    expect(
      parseDeclaredReset(
        null,
        {
          "anthropic-ratelimit-unified-status": "rejected",
          "anthropic-ratelimit-unified-5h-reset": String(NOW + 600),
          "anthropic-ratelimit-unified-7d-reset": String(NOW + 86_400),
        },
        NOW,
      ),
    ).toBe(NOW + 600);
    expect(
      parseDeclaredReset(
        null,
        {
          "anthropic-ratelimit-unified-status": "allowed",
          "anthropic-ratelimit-unified-5h-reset": String(NOW + 600),
        },
        NOW,
      ),
    ).toBeNull();
  });
});
