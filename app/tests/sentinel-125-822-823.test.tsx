import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { QuotedMessage } from "@/components/channels/quoted-message";
import { MyUsageBody } from "@/components/usage/my-usage";
import type { UsageEnvelope } from "@/lib/usage/model";
import { forecastQuotaDuration } from "@/lib/usage/quota-forecast";

const NOW = Date.parse("2026-12-12T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;

function makeEnvelope(
  accounts: UsageEnvelope["accounts"],
  planQuota?: UsageEnvelope["planQuota"],
): UsageEnvelope {
  return {
    month: "2026-12",
    months: ["2026-12"],
    fx: null,
    rows: [],
    accounts,
    totals: {
      calls: 10,
      inputTokens: 1000,
      outputTokens: 500,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costMicroUsd: 0,
      costBrlMicro: 0,
      unpricedCalls: 0,
    },
    budgets: [],
    planQuota,
  };
}

describe("sentinel 125 — #822 QuotedMessage", () => {
  test("renders assistant markdown with table, ordered list, bold, and group/aria-labelledby", () => {
    const md = [
      "### Summary",
      "",
      "Check **important** items:",
      "",
      "1. First step",
      "2. Second step",
      "",
      "| Metric | Value |",
      "| --- | --- |",
      "| Revenue | 100 |",
    ].join("\n");

    const html = renderToStaticMarkup(
      <QuotedMessage markdown speaker="Agent">
        {md}
      </QuotedMessage>,
    );

    expect(html).toContain('role="group"');
    expect(html).toContain("aria-labelledby=");
    expect(html).toContain("Agent");
    expect(html).toContain("<table");
    expect(html).toContain("<ol");
    expect(html).toContain('data-streamdown="strong"');
    expect(html).not.toContain("**important**");
    expect(html).not.toContain("| --- |");
    expect(html).not.toContain("### Summary");
  });

  test("renders user message as literal plain text without markdown interpretation", () => {
    const html = renderToStaticMarkup(
      <QuotedMessage markdown={false} speaker="Person">
        {"Please check **literal** text"}
      </QuotedMessage>,
    );
    expect(html).toContain('role="group"');
    expect(html).toContain("Person");
    expect(html).toContain("**literal**");
    expect(html).not.toContain('data-streamdown="strong"');
  });
});

describe("sentinel 125 — #823 quota duration forecast", () => {
  test("account at 80% used with 3 days left of a 7-day week warns short and offers Connect another account", () => {
    const now = Date.now();
    const envelope = makeEnvelope([
      {
        accountId: "acc-1",
        label: "Claude Pro",
        provider: "anthropic",
        vendor: "anthropic",
        kind: "subscription",
        owner: "person",
        source: "hermes_plan",
        calls: 50,
        inputTokens: 50000,
        outputTokens: 10000,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        costMicroUsd: null,
        costBrlMicro: null,
        priced: false,
        pricedCalls: 0,
        unpricedCalls: 0,
        plan: true,
        quota: {
          accountId: "acc-1",
          provider: "anthropic",
          label: "Claude Pro",
          fetchedAt: new Date(now).toISOString(),
          windows: [
            {
              key: "week",
              usedPercent: 80,
              resetAt: new Date(now + 3 * DAY).toISOString(),
            },
          ],
        },
      },
    ]);

    const forecast = forecastQuotaDuration(envelope, now);
    expect(forecast).not.toBeNull();
    expect(forecast?.status).toBe("short");
    if (forecast?.status === "short") {
      expect(forecast.accountLabel).toBe("Claude Pro");
      expect(forecast.exhausted).toBe(false);
      // 80% used in 4 days -> 20%/day -> remaining 20% lasts ~1 day (< 3 days left)
      const hitDeltaDays = (Date.parse(forecast.projectedHitAt) - now) / DAY;
      expect(hitDeltaDays).toBeCloseTo(1, 2);
    }

    const html = renderToStaticMarkup(
      <MyUsageBody data={envelope} isAdmin={false} locale="en-US" />,
    );
    expect(html).toContain('data-testid="quota-forecast-card"');
    expect(html).toContain('data-verdict="short"');
    expect(html).toContain("Connect another account");
    expect(html).toContain("/settings/ai?tab=contas&amp;add=1");
  });

  test("account at 20% used with 1 day left of a 7-day week is on track", () => {
    const now = Date.now();
    const envelope = makeEnvelope([
      {
        accountId: "acc-2",
        label: "ChatGPT Plus",
        provider: "openai-codex",
        vendor: "openai",
        kind: "subscription",
        owner: "person",
        source: "hermes_plan",
        calls: 12,
        inputTokens: 12000,
        outputTokens: 3000,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        costMicroUsd: null,
        costBrlMicro: null,
        priced: false,
        pricedCalls: 0,
        unpricedCalls: 0,
        plan: true,
        quota: {
          accountId: "acc-2",
          provider: "openai-codex",
          label: "ChatGPT Plus",
          fetchedAt: new Date(now).toISOString(),
          windows: [
            {
              key: "week",
              usedPercent: 20,
              resetAt: new Date(now + 1 * DAY).toISOString(),
            },
          ],
        },
      },
    ]);

    const forecast = forecastQuotaDuration(envelope, now);
    expect(forecast?.status).toBe("ok");

    const html = renderToStaticMarkup(
      <MyUsageBody data={envelope} isAdmin={false} locale="en-US" />,
    );
    expect(html).toContain('data-testid="quota-forecast-card"');
    expect(html).toContain('data-verdict="ok"');
    expect(html).toContain("On track");
    expect(html).not.toContain("Connect another account");
  });

  test("missing resetAt does not invent a projection", () => {
    const envelope = makeEnvelope([], {
      accountId: "acc-3",
      provider: "anthropic",
      label: "Claude Team",
      fetchedAt: new Date(NOW).toISOString(),
      windows: [{ key: "week", usedPercent: 60, resetAt: null }],
    });
    const forecast = forecastQuotaDuration(envelope, NOW);
    expect(forecast?.status).toBe("no_reset");
  });

  test("zero usage reports insufficient history instead of guessing", () => {
    const envelope = makeEnvelope([], {
      accountId: "acc-4",
      provider: "anthropic",
      label: "Fresh Account",
      fetchedAt: new Date(NOW).toISOString(),
      windows: [
        {
          key: "week",
          usedPercent: 0,
          resetAt: new Date(NOW + 6 * DAY).toISOString(),
        },
      ],
    });
    const forecast = forecastQuotaDuration(envelope, NOW);
    expect(forecast?.status).toBe("insufficient_history");
  });
});
