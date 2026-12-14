import { useMutation, useQuery } from "@tanstack/react-query";
import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { motion, useReducedMotion } from "motion/react";
import * as React from "react";
import { FirstRun } from "@/components/first-run/first-run";
import { defaultAgentProfile } from "@/lib/agents/default-agent";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { currentUserQueryOptions, needsOnboarding } from "@/lib/auth/queries";
import {
  FIRST_RUN_STEPS,
  type FirstRunStep,
  isTourStep,
  STEP_NUMBER,
} from "@/lib/first-run/areas";
import {
  advanceOnboardingMutationOptions,
  completeOnboardingMutationOptions,
} from "@/lib/onboarding/mutations";
import { queryClient } from "@/query-client";

const isStepId = (value: unknown): value is FirstRunStep =>
  typeof value === "string" &&
  (FIRST_RUN_STEPS as readonly string[]).includes(value);

/**
 * Resolves a stored onboarding step number. Numbers from retired generations (1–9, 16) are kept
 * reserved and resolve to their retired id so `FirstRun` completes onboarding and opens Turno's
 * conversation directly (#505, #809).
 */
export function stepForNumber(step: number | undefined): FirstRunStep | null {
  if (step === undefined || step <= 0) return null;
  const found = (Object.entries(STEP_NUMBER) as [FirstRunStep, number][]).find(
    ([, at]) => at === step,
  );
  return found ? found[0] : "done";
}

export const Route = createFileRoute("/_authed/onboarding")({
  validateSearch: (
    search: Record<string, unknown>,
  ): {
    step?: FirstRunStep;
    again?: true;
    billing?: string;
    checkout?: string;
  } => ({
    step: isStepId(search.step) ? search.step : undefined,
    again: search.again === true || search.again === "true" ? true : undefined,
    ...(typeof search.billing === "string" ? { billing: search.billing } : {}),
    ...(typeof search.checkout === "string"
      ? { checkout: search.checkout }
      : {}),
  }),
  beforeLoad: async ({ context, search }) => {
    const user = await context.queryClient.ensureQueryData(
      currentUserQueryOptions(),
    );
    if (
      !user ||
      (!needsOnboarding(user) && !(search.again && user.onboarding))
    ) {
      throw redirect({ to: "/" });
    }
  },
  component: RouteComponent,
});

function RouteComponent() {
  const navigate = useNavigate();
  const search = Route.useSearch();
  const complete = useMutation(completeOnboardingMutationOptions(queryClient));
  const advance = useMutation(advanceOnboardingMutationOptions(queryClient));
  const me = useQuery(currentUserQueryOptions());
  // Asked for now, so the last screen knows whose conversation to open without waiting.
  useQuery(agentListQueryOptions());
  const reduced = useReducedMotion() === true;

  const saved = stepForNumber(me.data?.onboarding?.step);
  const current: FirstRunStep = search.step ?? saved ?? "team";

  React.useEffect(() => {
    if (search.step === current) return;
    navigate({
      to: "/onboarding",
      search: {
        step: current,
        ...(search.again ? { again: true as const } : {}),
      },
      replace: true,
    });
  }, [navigate, current, search.step, search.again]);

  const savedNumber = me.data?.onboarding?.step;
  const { mutate: save } = advance;
  React.useEffect(() => {
    if (
      !isTourStep(current) ||
      savedNumber === undefined ||
      savedNumber === STEP_NUMBER[current]
    ) {
      return;
    }
    save(STEP_NUMBER[current], {
      onError: (error) =>
        console.warn("Your place in first run was not saved.", error),
    });
  }, [current, savedNumber, save]);

  const [leaving, setLeaving] = React.useState(false);
  const [failed, setFailed] = React.useState(false);

  const openTurnoConversation = React.useCallback(() => {
    setFailed(false);
    // A person who already brought their own agents has nobody to be introduced to: they land on
    // Home. Only the installation's Turno opens its first conversation.
    const roster = queryClient
      .ensureQueryData(agentListQueryOptions())
      .catch(() => undefined);
    Promise.all([roster, complete.mutateAsync(undefined)])
      .then(([agents]) => {
        const lead = defaultAgentProfile(agents);
        const turnoId = lead?.systemOwned ? lead.id : undefined;
        setLeaving(true);
        setTimeout(
          () =>
            void (turnoId
              ? navigate({ to: "/channel/new", search: { agent: turnoId } })
              : navigate({ to: "/" })),
          reduced ? 0 : 240,
        );
      })
      .catch(() => setFailed(true));
  }, [complete, navigate, reduced]);

  return (
    <motion.div
      animate={{ opacity: leaving ? 0 : 1 }}
      className={`min-h-svh w-full ${leaving ? "pointer-events-none" : ""}`}
      initial={false}
      transition={{ duration: reduced ? 0 : 0.24, ease: "easeOut" }}
    >
      <FirstRun
        leaveError={failed}
        leaving={complete.isPending || leaving}
        onLeave={openTurnoConversation}
        onStep={(to) =>
          navigate({
            to: "/onboarding",
            search: {
              step: to,
              ...(search.again ? { again: true as const } : {}),
            },
          })
        }
        step={current}
      />
    </motion.div>
  );
}
