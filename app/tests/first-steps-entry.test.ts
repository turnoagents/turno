import { expect, test } from "bun:test";
import { firstStepsEntry } from "@/lib/first-run/first-steps";

/*
 * Settings › General's first-run row. A postponed onboarding must read "Continue" and reopen the
 * saved step; "Redo" is only for somebody who finished, where the link adds `again=true`.
 */

test("a postponed onboarding continues at the saved step", () => {
  expect(firstStepsEntry({ step: 4, completedAt: null })).toEqual({
    label: "Continue the first steps",
    href: "/onboarding?step=ai",
  });
});

test("the saved step 2 reopens the person-or-company question", () => {
  expect(firstStepsEntry({ step: 2, completedAt: null })).toEqual({
    label: "Continue the first steps",
    href: "/onboarding?step=mode",
  });
});

test("a retired saved step falls back to welcome", () => {
  expect(firstStepsEntry({ step: 3, completedAt: null })).toEqual({
    label: "Continue the first steps",
    href: "/onboarding?step=welcome",
  });
});

test("a completed onboarding offers a redo", () => {
  expect(
    firstStepsEntry({
      step: 6,
      completedAt: "2026-11-12T00:00:00.000Z",
    }),
  ).toEqual({
    label: "Redo the first steps",
    href: "/onboarding?step=welcome&again=true",
  });
});

test("a deployment without onboarding keeps the redo link", () => {
  expect(firstStepsEntry(null)).toEqual({
    label: "Redo the first steps",
    href: "/onboarding?step=welcome&again=true",
  });
});
