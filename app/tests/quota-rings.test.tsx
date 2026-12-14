import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { TooltipProvider } from "../src/components/ui/tooltip";
import { usageColor } from "../src/components/usage/plan-usage";
import {
  QUOTA_PROVIDERS,
  QuotaRing,
  quotaMarkClass,
} from "../src/components/usage/quota-rings";
import type { ModelAccount } from "../src/lib/accounts/catalogue";
import type { PlanQuota } from "../src/lib/usage/model";

const account: ModelAccount = {
  id: "a",
  provider: "openai-codex",
  vendor: "openai",
  label: "Minha conta",
  kind: "subscription",
  priority: 0,
  status: "ok",
  pausedUntil: null,
  lastError: null,
  accountIdentifier: null,
};

describe("quota rings", () => {
  for (const value of [0, 50, 95, null])
    test(`${value}`, () => {
      const quota = {
        provider: "openai-codex",
        fetchedAt: null,
        windows: [
          { key: "session" as const, usedPercent: value, resetAt: null },
        ],
      };
      const html = renderToStaticMarkup(
        <TooltipProvider>
          <QuotaRing account={account} quota={quota} />
        </TooltipProvider>,
      );
      // The ring around the mark is the progress of what is LEFT, like the tooltip's text.
      expect(html).toContain(
        `stroke-dasharray="${value === null ? 0 : 100 - value} 100"`,
      );
      // USAGE-UI: the tooltip is the drawing `PlanUsage` makes, which says what is LEFT.
      expect(html).toContain(
        value === null ? "usage is not available" : `${100 - value}% left`,
      );
    });
});

/**
 * TWO WINDOWS, TWO RINGS (`SCRUM`, CEO 14/11; `CLAUDE-UI-ref/image-2.png`).
 *
 * The ring used to draw ONE window, picking the session and falling back to the week, so a person
 * with both a nearly-spent session and a fresh week saw only the session — and could not tell a
 * monthly limit from a five-hour one. The reference draws the session inside and the week outside.
 */
describe("the double ring", () => {
  /*
   * Typed through the account's own shape rather than inferred: a plain object literal narrows
   * `resetAt` to the type of the first value it sees (`null`), and the case that DOES carry a date
   * then fails to typecheck against it.
   */
  const both = (session: number | null, week: number | null): PlanQuota => ({
    provider: "claude-code",
    fetchedAt: null,
    windows: [
      { key: "session", usedPercent: session, resetAt: null },
      { key: "week", usedPercent: week, resetAt: null },
    ],
  });
  const html = (quota: ReturnType<typeof both>) =>
    renderToStaticMarkup(
      <TooltipProvider>
        <QuotaRing account={account} quota={quota} />
      </TooltipProvider>,
    );

  test("each window has its own arc, with its own percentage", () => {
    const markup = html(both(20, 80));

    // Inner is the session, outer is the week: different radii, different dash arrays.
    expect(markup).toContain('data-testid="quota-progress"');
    expect(markup).toContain('data-testid="quota-progress-week"');
    expect(markup).toMatch(
      /data-testid="quota-progress"[^>]*stroke-dasharray="80 100"/,
    );
    expect(markup).toMatch(
      /data-testid="quota-progress-week"[^>]*stroke-dasharray="20 100"/,
    );
    expect(markup).toMatch(/data-testid="quota-progress"[^>]*r="13\.5"/);
    expect(markup).toMatch(/data-testid="quota-progress-week"[^>]*r="16\.5"/);
  });

  test("a spent session does not paint the week, and the reverse", () => {
    // 95% session: red. 10% week: green. One colour must not stand in for the other.
    const markup = html(both(95, 10));

    expect(markup).toMatch(/data-testid="quota-progress"[^>]*stroke="#dc3e42"/);
    expect(markup).toMatch(
      /data-testid="quota-progress-week"[^>]*stroke="#22a06b"/,
    );
  });

  test("the hint says both percentages and when each renews", () => {
    const markup = html({
      provider: "claude-code",
      fetchedAt: null,
      windows: [
        {
          key: "session" as const,
          usedPercent: 12,
          resetAt: "2026-11-15T20:00:00.000Z",
        },
        {
          key: "week" as const,
          usedPercent: 30,
          resetAt: "2026-11-20T12:00:00.000Z",
        },
      ],
    });

    // The same window name everywhere since #195 (aba030dc2).
    expect(markup).toContain("5-hour session");
    expect(markup).toContain("Week");
    expect(markup).toContain("88% left");
    expect(markup).toContain("70% left");
  });

  test("a window the provider did not report draws no arc", () => {
    const markup = html(both(40, null));

    expect(markup).toMatch(
      /data-testid="quota-progress"[^>]*stroke-dasharray="60 100"/,
    );
    // No week arc at all: absent, not zero.
    expect(markup).not.toContain('data-testid="quota-progress-week"');
  });
});

/**
 * THE MARK FITS THE INNERMOST RING (#264, CEO 17/11). The logo was a fixed 20 px while the inner
 * ring, with three rings, has less room than that: it crossed the ring. The size comes from the
 * innermost radius now, and the arcs are thick enough to see at 32 px.
 */
describe("the mark and the strokes (#264)", () => {
  const html = (quota: PlanQuota) =>
    renderToStaticMarkup(
      <TooltipProvider>
        <QuotaRing account={account} quota={quota} />
      </TooltipProvider>,
    );
  const windows = (
    session: number | null,
    week: number | null,
    month: number | null,
  ): PlanQuota => ({
    provider: "opencode-go",
    fetchedAt: null,
    windows: [
      { key: "session", usedPercent: session, resetAt: null },
      ...(week === null
        ? []
        : [{ key: "week" as const, usedPercent: week, resetAt: null }]),
      ...(month === null
        ? []
        : [
            {
              key: "month" as const,
              usedPercent: month,
              resetAt: "2026-12-01T00:00:00.000Z",
            },
          ]),
    ],
  });

  test("three rings use the 15 px mark and 2.25 px arcs", () => {
    expect(quotaMarkClass(true)).toBe("size-[15px]");
    const markup = html(windows(10, 50, 90));
    // The session arc, the one always drawn, is thicker than the old 2 px.
    expect(markup).toMatch(
      /data-testid="quota-progress"[^>]*stroke-width="2\.25"/,
    );
    // The gray track under it is thicker than the old 1.5 px.
    expect(markup).toMatch(/opacity="0\.15"[^>]*stroke-width="1\.75"/);
  });

  test("two rings and one ring use the 21 px mark", () => {
    // One and two rings share the innermost radius (13.5), so the same box.
    expect(quotaMarkClass(false)).toBe("size-[21px]");
  });

  test("neighbouring rings keep 0.75 px of visible gap", () => {
    const markup = html(windows(10, 50, 90));
    const arcs = [
      ...markup.matchAll(
        /<circle[^>]*data-testid="quota-progress[^"]*"[^>]*>/g,
      ),
    ]
      .map(([tag]) => ({
        r: Number(/ r="([\d.]+)"/.exec(tag)?.[1]),
        s: Number(/stroke-width="([\d.]+)"/.exec(tag)?.[1]),
      }))
      .sort((a, b) => b.r - a.r);
    const gaps = arcs
      .slice(1)
      .map(
        (ring, index) =>
          arcs[index].r - ring.r - (arcs[index].s / 2 + ring.s / 2),
      );
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(0.75);
  });
});

test("the colour warns by what is left: amber below 25%, red below 10%", () => {
  expect(usageColor(25)).toBe("#22a06b");
  expect(usageColor(24)).toBe("#d58b13");
  expect(usageColor(10)).toBe("#d58b13");
  expect(usageColor(9)).toBe("#dc3e42");
});

test("the ring is a button for the hint only, with no popup behind it", () => {
  const html = renderToStaticMarkup(
    <TooltipProvider>
      <QuotaRing account={account} />
    </TooltipProvider>,
  );
  expect(html).toContain('data-slot="tooltip-trigger"');
  expect(html).toMatch(/<button[^>]*aria-label="Minha conta:/);
  expect(html).not.toContain('aria-haspopup="dialog"');
  expect(html).not.toContain("Reconnect");
});

/**
 * THE MONTH IS THE THIRD RING (#256, CEO 17/11). Some providers report a monthly window as well as
 * the 5-hour and the weekly ones; it is drawn outermost and only when the provider said, so a plan
 * without it keeps the two-ring drawing unchanged.
 */
describe("the month ring", () => {
  const three = (
    session: number | null,
    week: number | null,
    month: number | null,
  ): PlanQuota => ({
    provider: "opencode-go",
    fetchedAt: null,
    windows: [
      { key: "session", usedPercent: session, resetAt: null },
      { key: "week", usedPercent: week, resetAt: null },
      {
        key: "month",
        usedPercent: month,
        resetAt: "2026-12-01T00:00:00.000Z",
      },
    ],
  });
  const html = (quota: PlanQuota) =>
    renderToStaticMarkup(
      <TooltipProvider>
        <QuotaRing account={account} quota={quota} />
      </TooltipProvider>,
    );

  test("the month draws outermost, with its own arc and percentage", () => {
    const markup = html(three(10, 50, 90));

    // What is LEFT, like the other arcs: 90% used leaves 10.
    expect(markup).toMatch(
      /data-testid="quota-progress-month"[^>]*stroke-dasharray="10 100"/,
    );
    expect(markup).toMatch(/data-testid="quota-progress-month"[^>]*r="16\.5"/);
    // With three rings the week moves to the middle and the session to the inside.
    expect(markup).toMatch(/data-testid="quota-progress-week"[^>]*r="13\.5"/);
    expect(markup).toMatch(/data-testid="quota-progress"[^>]*r="10\.5"/);
  });

  test("the hint names all three windows", () => {
    const markup = html(three(10, 50, 90));

    expect(markup).toContain("5-hour session");
    expect(markup).toContain("Week");
    expect(markup).toContain("Month");
  });

  test("no month window keeps the two rings where they were", () => {
    const markup = html({
      provider: "claude-code",
      fetchedAt: null,
      windows: [
        { key: "session", usedPercent: 20, resetAt: null },
        { key: "week", usedPercent: 40, resetAt: null },
      ],
    });

    expect(markup).not.toContain('data-testid="quota-progress-month"');
    expect(markup).toMatch(/data-testid="quota-progress"[^>]*r="13\.5"/);
    expect(markup).toMatch(/data-testid="quota-progress-week"[^>]*r="16\.5"/);
  });
});

/**
 * WHICH ACCOUNTS THE RING ASKS THE SERVER ABOUT (#256). A provider missing from this list is an
 * account whose first quota read never happens — it would sit with no ring until something else
 * asked. CommandCode has two spellings in the pool and both are read.
 */
test("CommandCode accounts are read, in both spellings the pool uses", () => {
  expect(QUOTA_PROVIDERS).toContain("commandcode");
  expect(QUOTA_PROVIDERS).toContain("commandcode-anthropic");
});
