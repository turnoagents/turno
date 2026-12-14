import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import {
  AccountStateBadge,
  accountStatusText,
} from "@/components/accounts/account-row";
import i18n from "@/i18n";
import type { AccountPause, AccountPauseReason } from "@/lib/accounts/pause";

/**
 * #690: an account paused by a rate limit says why and when it returns, and is working again at
 * the instant the server gave, without waiting for a reload.
 *
 * The three reasons the pool now classifies (`transient`, `window`, `quota`), each with and without
 * an end; the exact words in English and Portuguese; and the badge reading the clock it is given.
 */

const NOW = Date.parse("2026-12-05T17:00:00.000Z");
const at = (seconds: number) => NOW + seconds * 1000;
const until = (seconds: number) => new Date(at(seconds)).toISOString();
const pause = (
  reason: AccountPauseReason,
  seconds: number | null,
): AccountPause => ({
  reason,
  until: seconds === null ? null : until(seconds),
});

/** The same clock `accountStatusText` draws, so a timezone cannot make the test lie. */
const clock = (language: string, seconds: number) =>
  new Intl.DateTimeFormat(language, {
    hour: new Intl.DateTimeFormat(language, { hour: "numeric" })
      .resolvedOptions()
      .hourCycle?.startsWith("h1")
      ? "numeric"
      : "2-digit",
    minute: "2-digit",
  }).format(new Date(at(seconds)));

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterAll(() => {
  cleanup();
  GlobalRegistrator.unregister();
});
beforeEach(() => cleanup());

test("a burst says how long, and a declared window says the clock time", () => {
  const t = i18n.getFixedT("en");
  expect(
    accountStatusText(
      t,
      "en",
      "paused",
      until(30),
      undefined,
      pause("transient", 30),
      NOW,
    ),
  ).toBe("Too many requests · back in 30 s");
  expect(
    accountStatusText(
      t,
      "en",
      "paused",
      until(300),
      undefined,
      pause("window", 300),
      NOW,
    ),
  ).toBe(`Paused until ${clock("en", 300)}`);
  expect(
    accountStatusText(
      t,
      "en",
      "paused",
      until(300),
      undefined,
      pause("quota", 300),
      NOW,
    ),
  ).toBe(`Quota used up · back at ${clock("en", 300)}`);
});

test("without an instant it says only the reason", () => {
  const t = i18n.getFixedT("en");
  for (const [reason, expected] of [
    ["transient", "Too many requests"],
    ["window", "Rate limit window"],
    ["quota", "Quota used up"],
  ] as const) {
    expect(
      accountStatusText(
        t,
        "en",
        "paused",
        null,
        undefined,
        pause(reason, null),
        NOW,
      ),
    ).toBe(expected);
  }
});

test("the three reasons in Portuguese", () => {
  const t = i18n.getFixedT("pt-BR");
  expect(
    accountStatusText(
      t,
      "pt-BR",
      "paused",
      until(30),
      undefined,
      pause("transient", 30),
      NOW,
    ),
  ).toBe("Muitos pedidos seguidos · volta em 30 s");
  expect(
    accountStatusText(
      t,
      "pt-BR",
      "paused",
      until(300),
      undefined,
      pause("window", 300),
      NOW,
    ),
  ).toBe(`Pausada até ${clock("pt-BR", 300)}`);
  expect(
    accountStatusText(
      t,
      "pt-BR",
      "paused",
      until(300),
      undefined,
      pause("quota", 300),
      NOW,
    ),
  ).toBe(`Cota gasta · volta às ${clock("pt-BR", 300)}`);
  expect(
    accountStatusText(
      t,
      "pt-BR",
      "paused",
      null,
      undefined,
      pause("transient", null),
      NOW,
    ),
  ).toBe("Muitos pedidos seguidos");
});

test("at the instant it ends, the account is working again", () => {
  const t = i18n.getFixedT("en");
  for (const reason of ["transient", "window", "quota"] as const) {
    expect(
      accountStatusText(
        t,
        "en",
        "paused",
        until(-1),
        undefined,
        pause(reason, -1),
        NOW,
      ),
    ).toBe("Account working");
  }
});

test("the badge reads the given clock: counting down, then working at the end", () => {
  const first = render(
    <AccountStateBadge
      state="paused"
      pausedUntil={until(2)}
      pause={pause("transient", 2)}
      now={NOW}
    />,
  );
  expect(first.getByText("Too many requests · back in 2 s")).toBeTruthy();
  first.unmount();

  const second = render(
    <AccountStateBadge
      state="paused"
      pausedUntil={until(-1)}
      pause={pause("transient", -1)}
      now={NOW}
    />,
  );
  expect(second.getByText("Account working")).toBeTruthy();
});
