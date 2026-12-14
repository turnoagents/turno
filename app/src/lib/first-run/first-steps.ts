import type { OnboardingStatus } from "@/lib/auth/queries";
import { type FirstRunStep, STEP_NUMBER } from "./areas";

/**
 * What Settings › General calls the first-run row, and where it goes.
 *
 * A person who postponed onboarding has a saved step and no completion; the row continues from
 * there. Only somebody who finished it gets "Redo", because `again=true` is what opens first run
 * for a completed person and would be a lie for somebody still on their first pass. A deployment
 * that does not track onboarding keeps the old redo link.
 */
export function firstStepsEntry(
  onboarding: OnboardingStatus | null | undefined,
): {
  label: "Redo the first steps" | "Continue the first steps";
  href: string;
} {
  const completed = onboarding?.completedAt != null;
  if (completed || !onboarding) {
    return {
      label: "Redo the first steps",
      href: "/onboarding?step=welcome&again=true",
    };
  }
  const saved =
    (Object.entries(STEP_NUMBER) as [FirstRunStep, number][]).find(
      ([, number]) => number === onboarding.step,
    )?.[0] ?? "welcome";
  return {
    label: "Continue the first steps",
    href: `/onboarding?step=${saved}`,
  };
}
