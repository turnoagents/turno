import { IconChevronRight } from "@tabler/icons-react";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChannelAvatar } from "@/components/channels/avatar";
import { useNow } from "@/hooks/use-now";
import type { WorkingStep } from "@/lib/channels/working-step";
import { cn } from "@/lib/utils";
import { ReasoningBody } from "./reasoning-row";

/**
 * The working line at the end of a conversation (#454, part B).
 *
 * ONE LINE, IN THE CONVERSATION. It takes the place of `Thinking` and of the live header of the
 * reasoning row: the agent's face, the step in the same words the tool line uses, and, beside it,
 * the step number and the turn's clock. The queue no longer lives in the composer, and neither
 * does this: what the person is waiting for sits where the answer will appear.
 *
 * THE CLOCK IS ITS OWN COMPONENT. It ticks once a second and changes only its own text; the
 * transcript above it does not re-render. `role="status"` is on the label alone, and the time is
 * `aria-hidden`: a screen reader hears the work change, never a number every second.
 *
 * NO STEP, NO LIE. A turn this browser did not start has no message of its own to read a step from
 * and no instant it saw begin. It says "Working…" and hides the clock rather than counting from
 * zero; the step number only appears once there is a step to number.
 *
 * A HOP IS THE SAME LINE (#473). A Bot this one asked, or a routine running out of sight, is work
 * the conversation waits on; it gets the same face, the same label and, when it gave up, the same
 * line saying so instead of a band above the composer claiming a wait that is over.
 */
export type WorkAgent = {
  id: string;
  name: string;
};

export type WorkHop = {
  key: string;
  agent: WorkAgent;
  /** The queue's own state; absent on a server older than #473, which reads as waiting. */
  state?: "queued" | "working" | "failed";
};

/** One line: this tab's turn, or a hop / routine the server says is running. */
type Line =
  | {
      kind: "turn";
      key: "turn";
      agent: WorkAgent | null;
      step: WorkingStep | null;
      /** When this browser saw the turn start; null for a turn followed from elsewhere. */
      startedAt: number | null;
      reasoning: string | null;
    }
  | {
      kind: "hop";
      key: string;
      agent: WorkAgent;
      state: WorkHop["state"];
    };

export function WorkLines({
  agent,
  step,
  startedAt,
  reasoning,
  hops = [],
  showNames = false,
  open,
  onOpenChange,
}: {
  /** The agent running this tab's turn; null when the work is only the hops. */
  agent?: WorkAgent | null;
  /** The step `workingStep` found, or null when this browser knows of none. */
  step?: WorkingStep | null;
  startedAt?: number | null;
  /** The live reasoning text, when its row is folded into this line. */
  reasoning?: string | null;
  hops?: readonly WorkHop[];
  /** A conversation with more than one agent names who each line belongs to. */
  showNames?: boolean;
  /** Optional lifted expansion state for the live turn line (#839). */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const lines: Line[] = [];
  /*
   * WRITING IS NOT WORKING. Once the answer starts to come out, the transcript is already saying
   * the Bot is at work; a second line under a half-written answer claims it stopped and started
   * again. The step knows it locally; a followed turn has no step, and the transcript's own last
   * row is what says it.
   */
  if (agent && step?.kind !== "writing")
    lines.push({
      kind: "turn",
      key: "turn",
      agent,
      step: step ?? null,
      startedAt: startedAt ?? null,
      reasoning: reasoning ?? null,
    });
  for (const hop of hops)
    lines.push({
      kind: "hop",
      key: hop.key,
      agent: hop.agent,
      state: hop.state,
    });
  if (lines.length === 0) return null;
  return (
    <div
      className="flex min-w-0 flex-col gap-1"
      data-slot="work-lines"
      data-testid="work-lines"
    >
      {lines.map((line) => (
        <WorkLine
          agent={line.agent}
          hop={line.kind === "hop"}
          key={line.key}
          onOpenChange={line.kind === "turn" ? onOpenChange : undefined}
          open={line.kind === "turn" ? open : undefined}
          reasoning={line.kind === "turn" ? line.reasoning : null}
          showName={showNames || line.kind === "hop"}
          startedAt={line.kind === "turn" ? line.startedAt : null}
          state={line.kind === "hop" ? (line.state ?? "working") : "working"}
          step={line.kind === "turn" ? line.step : null}
        />
      ))}
    </div>
  );
}

function WorkLine({
  agent,
  step,
  startedAt,
  state,
  reasoning,
  showName,
  hop,
  open: openProp,
  onOpenChange,
}: {
  agent: WorkAgent | null;
  step: WorkingStep | null;
  startedAt: number | null;
  state: "queued" | "working" | "failed";
  reasoning: string | null;
  showName: boolean;
  hop: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const [internalOpen, setInternalOpen] = useState(false);
  const isControlled = openProp !== undefined;
  const open = isControlled ? openProp : internalOpen;
  const bodyId = useId();
  const followed = startedAt === null;
  /*
   * A HOP THE SERVER NEVER NAMED A STATE FOR IS STILL EXPECTED. Absent is what a server older than
   * #473 sends for a hop that is on the queue; `failed` is the only state that is over.
   */
  const label =
    state === "failed"
      ? t("Didn't answer")
      : hop && state === "queued"
        ? t("Queued")
        : followed
          ? t("Working…")
          : step
            ? step.labelIsKey
              ? t(step.label)
              : step.label
            : t("Thinking…");
  const actions = !followed && step ? step.actions : 0;
  const clock = !followed && state !== "failed" && startedAt !== null;
  const running = state !== "failed";
  const body =
    reasoning !== null && state !== "failed"
      ? reasoning
      : (null as string | null);
  const rowClass =
    "flex min-h-8 min-w-0 max-w-full items-center gap-2 rounded-md px-1 py-1 text-left outline-none";

  const content = (
    <>
      {agent ? (
        <ChannelAvatar
          participantIds={[agent.id]}
          size={24}
          state={running ? "working" : "idle"}
        />
      ) : (
        <span aria-hidden className="size-6 shrink-0" />
      )}
      {showName && agent ? (
        <span
          className="shrink-0 text-(--text-strong) text-label"
          data-slot="work-line-name"
        >
          {agent.name}
        </span>
      ) : null}
      <span
        className={cn(
          "min-w-0 truncate text-(--text-muted)! text-body",
          running && "tool-line-running",
        )}
        role="status"
      >
        {label}
      </span>
      {/*
       * THE META BOX IS ALWAYS THERE, EMPTY OR NOT. The clock used to mount and unmount inside the
       * flex row at the turn's edge; reserving the caption height keeps the line's own box the same
       * whether this device knows the start or not, so the footer cannot move by the caption's 8 px.
       */}
      <span
        aria-hidden={actions === 0 && !clock}
        className="flex min-h-4 shrink-0 items-center gap-1 text-(--text-muted) text-caption tabular-nums"
        data-slot="work-line-meta"
      >
        {actions > 0 ? (
          <span data-slot="work-line-step">
            {t("step {{number}}", { number: actions })}
          </span>
        ) : null}
        {clock ? (
          <span aria-hidden data-slot="work-line-time">
            {actions > 0 ? "· " : null}
            <Elapsed startedAt={startedAt} />
          </span>
        ) : null}
      </span>
    </>
  );

  if (body === null)
    return (
      <div className="min-w-0" data-slot="work-line" data-state={state}>
        <div className={rowClass}>{content}</div>
      </div>
    );

  return (
    <section className="min-w-0" data-slot="work-line" data-state={state}>
      <button
        aria-controls={bodyId}
        aria-expanded={open}
        className={cn(
          rowClass,
          "transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
        )}
        onClick={() => {
          const next = !open;
          if (isControlled) onOpenChange?.(next);
          else {
            setInternalOpen(next);
            onOpenChange?.(next);
          }
        }}
        type="button"
      >
        {content}
        <IconChevronRight
          aria-hidden
          data-slot="work-line-chevron"
          className={cn(
            "size-3.5 shrink-0 text-muted-foreground transition-transform duration-200 motion-reduce:transition-none",
            open && "rotate-90",
          )}
          stroke={2}
        />
      </button>
      <div
        className="grid transition-[grid-template-rows] duration-200 ease-in-out motion-reduce:transition-none"
        id={bodyId}
        inert={!open}
        style={{ gridTemplateRows: open ? "1fr" : "0fr" }}
      >
        <div className="relative overflow-hidden">
          <ReasoningBody live={running} text={body} />
        </div>
      </div>
    </section>
  );
}

/**
 * m:ss, from a real instant, ticking in this component only.
 *
 * Fixed-width digits (`tabular-nums`) so the line does not jump when 9 becomes 10; no hours, because
 * a turn that long is already a problem the person can see.
 */
function Elapsed({ startedAt }: { startedAt: number }) {
  const now = useNow(true, 1000);
  const seconds = Math.max(0, Math.floor((now - startedAt) / 1000));
  return (
    <>
      {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
    </>
  );
}
