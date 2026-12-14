/**
 * "Para os seus agentes começarem" (#262): the checklist the home screen shows until the person has
 * done what a new agent needs to answer. Pure on purpose: the screen reads the real session state
 * (profile, AI accounts, agents, connected apps) and hands the facts in, so the rules below are
 * tested without a browser.
 */

export type StartStepId = "plan" | "agents" | "ai" | "phone";

/**
 * The plan step (#259) has no screen yet. It stays out of the list until that exists; flipping this
 * (and passing `planDone`) puts it back as the first step and makes the AI and apps steps wait for
 * it, which is the order the CEO drew.
 */
export const PLAN_STEP_ENABLED = false;

export type StartFacts = {
  /** The plan is on. Only read while `PLAN_STEP_ENABLED`. */
  planDone: boolean;
  /** The person has an agent besides the one that opens the chat. */
  agentsDone: boolean;
  /** An AI account that works. Also true where this deployment offers none to connect. */
  aiDone: boolean;
  /**
   * The third step, now "Connect your phone". #302 owns the real fact; until it is wired the
   * screen passes false, never a made-up connected.
   */
  phoneDone: boolean;
};

/** Why a step is dimmed. The screen turns it into one short sentence. */
export type StartStepWait = "plan" | "ai";

export type StartStep = {
  id: StartStepId;
  done: boolean;
  /**
   * A step the person may skip (#503 regression). The phone is the one: the card can finish, and
   * the normal Home's PhoneCard offers it afterwards. An optional step still counts in `total`,
   * but it does not hold `complete` back.
   */
  optional?: boolean;
  /** Set while the step cannot be done yet; absent when it can. */
  waitingFor?: StartStepWait;
};

export type StartProgress = {
  steps: StartStep[];
  doneCount: number;
  total: number;
  /** Every non-optional step done: the card goes away. */
  complete: boolean;
};

export function startProgress(
  facts: StartFacts,
  planEnabled: boolean = PLAN_STEP_ENABLED,
): StartProgress {
  const planWait: { waitingFor?: StartStepWait } =
    planEnabled && !facts.planDone ? { waitingFor: "plan" } : {};
  const steps: StartStep[] = [];
  if (planEnabled) steps.push({ id: "plan", done: facts.planDone });
  steps.push({ id: "agents", done: facts.agentsDone });
  steps.push({
    id: "ai",
    done: facts.aiDone,
    ...(facts.aiDone ? {} : planWait),
  });
  // The phone connects through the same account the AI belongs to, so it waits for it (and the plan).
  // It is OPTIONAL (#503): agents + AI already make a working Home; the PhoneCard offers the phone.
  steps.push({
    id: "phone",
    done: facts.phoneDone,
    optional: true,
    ...(facts.phoneDone
      ? {}
      : planWait.waitingFor
        ? planWait
        : facts.aiDone
          ? {}
          : { waitingFor: "ai" as const }),
  });
  const doneCount = steps.filter((step) => step.done).length;
  return {
    steps,
    doneCount,
    total: steps.length,
    complete: steps.every((step) => step.optional === true || step.done),
  };
}
