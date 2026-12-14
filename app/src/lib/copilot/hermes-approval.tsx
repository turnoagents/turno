import { useEffect, useState } from "react";
import { DecisionCard } from "@/components/decisions/decision-card";
import { Button } from "@/components/ui/button";
import {
  type AbstractAgent,
  type Interrupt,
  useAgent,
  useInterrupt,
  useTurnoChat,
} from "@/lib/turno-chat";
import { stoppedReason } from "./stopped-turn";

/**
 * A tool approval a remote Bot raises as a standard AG-UI interrupt.
 *
 * The context is carried under `metadata.hermes` by the AG-UI bridge in front of that Bot. This is
 * deliberately not the app's own approval inbox: the Bot, not this browser, holds the stopped run,
 * and the answer is a standard AG-UI resume. Interrupts with any other metadata belong to somebody
 * else and are left exactly as they were.
 */
export type HermesApproval = {
  runId: string;
  promptId: string;
  command: string;
  description: string;
  choices: HermesChoice[];
};

export type HermesChoice = "once" | "deny" | "session" | "always";

const CHOICE_LABELS: Record<HermesChoice, string> = {
  once: "Allow once",
  deny: "Deny",
  session: "Allow for this session",
  always: "Always allow",
};

const CHOICE_DESCRIPTIONS: Record<HermesChoice, string> = {
  once: "Run it this time. You're asked again next time.",
  deny: "Don't run it. The agent is told you said no.",
  session: "Run it now, and in this conversation without asking again.",
  always: "Run it now, and always without asking here.",
};

const DECISION_LABELS: Record<HermesChoice, string> = {
  once: "Allowed once",
  deny: "Denied",
  session: "Allowed for this session",
  always: "Always allowed",
};

const CHOICE_ORDER: HermesChoice[] = ["once", "session", "always", "deny"];

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : null;
}

/** The Hermes decision carried by an interrupt, or null for every other interrupt. */
export function hermesApproval(
  interrupt: Interrupt | null,
): HermesApproval | null {
  const metadata = record(interrupt?.metadata);
  const hermes = record(metadata?.hermes);
  if (!interrupt || !hermes) return null;
  const command = text(hermes.command);
  const runId = text(hermes.runId);
  const promptId = text(hermes.promptId);
  if (!command || !runId || !promptId) return null;
  const offered = Array.isArray(hermes.choices)
    ? hermes.choices.filter(
        (choice): choice is HermesChoice =>
          typeof choice === "string" &&
          (CHOICE_ORDER as readonly string[]).includes(choice),
      )
    : [];
  const choices = CHOICE_ORDER.filter((choice) => offered.includes(choice));
  if (choices.length === 0) return null;
  return {
    runId,
    promptId,
    command,
    description:
      text(hermes.description) ??
      text(interrupt.message) ??
      "The agent is waiting for approval to run a command.",
    choices,
  };
}

type Phase =
  | { kind: "waiting" }
  | { kind: "sending" }
  | { kind: "decided"; choice: HermesChoice }
  | { kind: "error"; message: string };

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return "The approval could not be sent. Try again.";
}

/**
 * The mistake that looks like success: a run whose Bot could not be reached still resolves.
 *
 * The transport reports the failure as a RUN_ERROR event inside a stream it answered with 200, so
 * `resolve` comes back with no error even though nothing was approved. Watch the agent for the
 * length of the resume and hand back the sentence that ended the run, if one did.
 */
async function watchForFailure(
  agent: AbstractAgent,
  resume: () => Promise<unknown>,
): Promise<string | null> {
  let failure: string | null = null;
  const subscription = agent.subscribe({
    onRunStartedEvent: () => {
      failure = null;
    },
    onRunErrorEvent: ({ event }) => {
      failure = stoppedReason(event?.message);
    },
    onRunFailed: ({ error }) => {
      failure = stoppedReason(error);
    },
  });
  try {
    await resume();
    return failure;
  } finally {
    subscription.unsubscribe();
  }
}

/** The command being approved, in a block that wraps instead of widening the card. */
function HermesCommand({ command }: { command: string }) {
  return (
    <pre
      className="m-0 max-h-56 overflow-auto whitespace-pre-wrap rounded-md border border-border bg-muted/50 p-3 font-mono text-xs leading-relaxed [overflow-wrap:anywhere]"
      data-slot="hermes-command"
    >
      {command}
    </pre>
  );
}

/** The two rows of answers, with the lasting rules kept secondary. */
function choicesToShow(approval: HermesApproval) {
  const primary = approval.choices.filter(
    (choice) => choice === "once" || choice === "deny",
  );
  const secondary = approval.choices.filter(
    (choice) => choice === "session" || choice === "always",
  );
  return {
    options: (primary.length > 0 ? primary : approval.choices).map(
      (choice) => ({
        value: choice,
        label: CHOICE_LABELS[choice],
        description: CHOICE_DESCRIPTIONS[choice],
      }),
    ),
    secondary,
  };
}

/**
 * The card itself, separated from the SDK hook so its states can be exercised without a runtime.
 * `resolve` answers one interrupt; it is the hook's function when mounted and a test's spy here.
 */
export function HermesApprovalCard({
  approval,
  resolve,
  initialError,
}: {
  approval: HermesApproval;
  resolve: (payload: { choice: HermesChoice }) => Promise<unknown>;
  /** Start in the failed state, for the card drawn after a resume failed. */
  initialError?: string;
}) {
  const [phase, setPhase] = useState<Phase>(
    initialError
      ? { kind: "error", message: initialError }
      : { kind: "waiting" },
  );

  const decide = async (choice: HermesChoice) => {
    if (phase.kind === "sending" || phase.kind === "decided") return;
    setPhase({ kind: "sending" });
    try {
      await resolve({ choice });
      setPhase({ kind: "decided", choice });
    } catch (error) {
      setPhase({ kind: "error", message: errorMessage(error) });
    }
  };

  const answered =
    phase.kind === "decided"
      ? {
          label: phase.choice === "deny" ? "Denied" : "Approved",
          choice:
            phase.choice === "deny"
              ? "Nothing was run"
              : DECISION_LABELS[phase.choice],
          tone: (phase.choice === "deny" ? "negative" : "positive") as
            | "negative"
            | "positive",
        }
      : undefined;

  const { options, secondary } = choicesToShow(approval);

  return (
    <DecisionCard
      title="Approve a command?"
      caption={approval.description}
      answer={answered}
      error={phase.kind === "error" ? phase.message : null}
      keepBody
      onSubmit={(choice) => {
        if (approval.choices.includes(choice as HermesChoice))
          void decide(choice as HermesChoice);
      }}
      footer={
        secondary.length > 0 && phase.kind !== "decided" ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-muted-foreground text-xs">Or</span>
            {secondary.map((choice) => (
              <Button
                disabled={phase.kind === "sending"}
                key={choice}
                onClick={() => void decide(choice)}
                size="sm"
                type="button"
                variant="ghost"
              >
                {CHOICE_LABELS[choice]}
              </Button>
            ))}
          </div>
        ) : undefined
      }
      options={options}
      submitting={phase.kind === "sending"}
    >
      <HermesCommand command={approval.command} />
    </DecisionCard>
  );
}

type Outcome =
  | {
      kind: "decided";
      interrupt: Interrupt;
      approval: HermesApproval;
      choice: HermesChoice;
    }
  | {
      kind: "error";
      interrupt: Interrupt;
      approval: HermesApproval;
      choice?: HermesChoice;
      message: string;
    };

/**
 * Registers the Hermes interrupt on the conversation surface. The element is returned rather than
 * published into the SDK's own chat because this app draws its transcript itself; the caller places
 * it above the composer.
 */
export function HermesApproval({ agentId }: { agentId: string }) {
  const { copilotkit } = useTurnoChat();
  const { agent } = useAgent({ agentId });
  const [outcome, setOutcome] = useState<Outcome | null>(null);

  /*
   * A settled answer is kept until the conversation moves on. It is recorded only after the resume
   * has ended, so the next run to start is the person's next message, and the card is put away
   * instead of sitting above the composer for the rest of the conversation.
   */
  const settled = outcome?.kind === "decided";
  useEffect(() => {
    if (!settled) return;
    const subscription = agent.subscribe({
      onRunStartedEvent: () => setOutcome(null),
    });
    return () => subscription.unsubscribe();
  }, [agent, settled]);

  const element = useInterrupt({
    agentId,
    renderInChat: false,
    enabled: ({ value }) => hermesApproval(value as Interrupt) !== null,
    render: ({ interrupt, resolve }) => {
      const approval = hermesApproval(interrupt);
      // biome-ignore lint/complexity/noUselessFragments: render must return an element, not null.
      if (!interrupt || !approval) return <></>;
      return (
        <HermesApprovalCard
          approval={approval}
          resolve={async (payload) => {
            try {
              const failure = await watchForFailure(agent, () =>
                resolve(payload, interrupt.id),
              );
              if (failure) throw new Error(failure);
              setOutcome({
                kind: "decided",
                interrupt,
                approval,
                choice: payload.choice,
              });
            } catch (error) {
              setOutcome({
                kind: "error",
                interrupt,
                approval,
                choice: payload.choice,
                message: errorMessage(error),
              });
              throw error;
            }
          }}
        />
      );
    },
  });

  /*
   * The SDK clears its pending element when the resume starts. Keep the answer visible where the
   * card was, and keep an error with the same command available after a failed resume, instead of
   * making the decision disappear at the exact moment somebody needs to see it.
   */
  if (element) return element;
  if (!outcome) return null;
  const { interrupt, approval } = outcome;
  if (outcome.kind === "error") {
    return (
      <HermesApprovalCard
        approval={approval}
        initialError={outcome.message}
        resolve={async (payload) => {
          try {
            const failure = await watchForFailure(agent, () =>
              copilotkit.runAgent({
                agent,
                resume: [
                  {
                    interruptId: interrupt.id,
                    status: "resolved",
                    payload,
                  },
                ],
              }),
            );
            if (failure) throw new Error(failure);
            setOutcome({
              kind: "decided",
              interrupt,
              approval,
              choice: payload.choice,
            });
          } catch (error) {
            setOutcome({
              ...outcome,
              choice: payload.choice,
              message: errorMessage(error),
            });
            throw error;
          }
        }}
      />
    );
  }
  return (
    <DecisionCard
      title="Approve a command?"
      caption={approval.description}
      answer={{
        label: outcome.choice === "deny" ? "Denied" : "Approved",
        choice:
          outcome.choice === "deny"
            ? "Nothing was run"
            : DECISION_LABELS[outcome.choice],
        tone: outcome.choice === "deny" ? "negative" : "positive",
      }}
      keepBody
      onSubmit={() => {}}
      options={[]}
    >
      <HermesCommand command={approval.command} />
    </DecisionCard>
  );
}
