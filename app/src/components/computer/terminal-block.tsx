import {
  IconArrowUpRight,
  IconCheck,
  IconChevronDown,
  IconChevronUp,
  IconTerminal2,
} from "@tabler/icons-react";
import { type ReactNode, useState } from "react";
import { Badge, type Tone } from "@/components/gallery/frame";
import { Button } from "@/components/ui/button";
import i18n from "@/i18n";
import { personOutcome as outcomeForPerson } from "@/lib/brand";
import { outputOf, readOutcome } from "@/lib/computers/activity";
import type { ToolOutcome } from "@/lib/computers/call";
import { showComputerView } from "@/lib/computers/panel-view";
import { cn } from "@/lib/utils";
import { TERMINAL_BACKGROUND, TERMINAL_TEXT } from "./terminal-theme";

/**
 * A command the Bot ran, drawn as a terminal: the prompt and the command, what it printed, and how it
 * exited. In the chat, where each `computer_run_command` is one of these, and in the Activity pane
 * beside the screen, so the two say the same thing in the same shape.
 *
 * The frame is the one the chat's coding cards are drawn in (`coding-tool-cards.tsx`): a sidebar-
 * coloured card with a header row. The body is the live terminal's own dark ground and colours
 * (`terminal-theme.ts`), so a command in the chat reads as the terminal it ran in, and clicking it
 * opens that terminal in the Computer panel.
 */

/** Lines shown before the rest fold away. A line or two past it is shown rather than folded. */
const SHOWN_LINES = 4;

export type TerminalBlockStatus =
  | { state: "running" }
  | { state: "starting" }
  /** Under way when its turn was stopped: nobody knows how far it got. See `commandCall`. */
  | { state: "stopped" }
  | {
      state: "exited";
      exitCode: number;
      timedOut?: boolean;
      outOfMemory?: boolean;
      stoppedBySignal?: number;
    }
  | { state: "blocked" | "declined" | "by-you" | "failed"; reason?: string };

function linesOf(text: string): string[] {
  const trimmed = text.replace(/\s+$/, "");
  return trimmed ? trimmed.split("\n") : [];
}

/** How it ended, in the header: clear at a glance, and in words a person reads. */
function StatusBadge({ status }: { status: TerminalBlockStatus }) {
  const [tone, label, icon]: [Tone, string, ReactNode] =
    status.state === "running"
      ? ["neutral", i18n.t("Running"), null]
      : status.state === "starting"
        ? ["caution", i18n.t("Computer starting"), null]
        : status.state === "stopped"
          ? ["neutral", i18n.t("Not completed"), null]
          : status.state === "exited"
            ? status.outOfMemory
              ? ["negative", i18n.t("Out of memory"), null]
              : status.timedOut
                ? ["caution", i18n.t("Stopped: too long"), null]
                : status.stoppedBySignal !== undefined
                  ? ["negative", i18n.t("Stopped by force"), null]
                  : status.exitCode === 0
                    ? [
                        "positive",
                        i18n.t("Exit 0"),
                        <IconCheck aria-hidden className="size-3" key="ok" />,
                      ]
                    : [
                        "negative",
                        i18n.t("Exit {{code}}", { code: status.exitCode }),
                        null,
                      ]
            : status.state === "blocked"
              ? ["negative", i18n.t("Blocked"), null]
              : status.state === "declined"
                ? ["neutral", i18n.t("Declined"), null]
                : status.state === "by-you"
                  ? ["neutral", i18n.t("Done by you"), null]
                  : ["negative", i18n.t("Didn't run"), null];
  return (
    <span
      className={cn(
        "shrink-0",
        status.state === "running" ? "tool-line-running" : undefined,
      )}
    >
      <Badge
        tone={tone}
        /* The stopped label sits on the muted badge; 85% keeps it readable at 4.5:1. */
        className={
          status.state === "stopped" ? "text-foreground/85" : undefined
        }
      >
        <span className="inline-flex items-center gap-1">
          {icon}
          {label}
        </span>
      </Badge>
    </span>
  );
}

export function TerminalBlock({
  computerId,
  command,
  output,
  status,
  truncated,
  label,
  aside,
}: {
  /** Whose terminal clicking opens. Absent, the block is only a record. */
  computerId?: string;
  command: string;
  /** What it printed, or the reason it did not run. */
  output: string;
  status: TerminalBlockStatus;
  /** The far side cut the output short; this is the end of it. */
  truncated?: boolean;
  /** The header's words: "Ran a command", or a time in the Activity pane. */
  label?: ReactNode;
  /** Beside the status: a time, in the Activity pane. */
  aside?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  /*
   * THE HEADER NAMES THE THING, AND THE BADGE SAID WHAT BECAME OF IT (#463 review).
   *
   * It used to carry the outcome too — "Ran a command", "Command refused", "Didn't run" — so a
   * refused command read "Didn't run" in the header beside "Didn't run" in the red badge, the same
   * sentence twice on one card. The badge is where a state belongs; the header is the title of a
   * terminal block, and a terminal block is "Command" whatever happened to it. That also means the
   * header no longer contradicts a badge when a caller passes a state the header did not expect.
   */
  const heading = label ?? i18n.t("Command");
  const lines = linesOf(output);
  const folds = lines.length > SHOWN_LINES + 2;
  const shown = folds && !open ? lines.slice(-SHOWN_LINES) : lines;
  const finished = status.state !== "running" && status.state !== "starting";
  const ran = status.state === "exited";
  const openTerminal = computerId
    ? () => showComputerView(computerId, "terminal")
    : undefined;

  const body = (
    <>
      <div className="flex min-w-0 gap-2">
        <span
          aria-hidden
          className="shrink-0 select-none"
          style={{ color: TERMINAL_TEXT.prompt }}
        >
          $
        </span>
        <span className="min-w-0 whitespace-pre-wrap break-all">{command}</span>
      </div>
      {folds && !open ? (
        <div className="select-none" style={{ color: TERMINAL_TEXT.muted }}>
          {i18n.t("… {{count}} earlier lines", {
            count: lines.length - SHOWN_LINES,
          })}
        </div>
      ) : null}
      {shown.length ? (
        <pre
          className="m-0 whitespace-pre-wrap break-words font-mono"
          style={{
            color: ran ? TERMINAL_TEXT.foreground : TERMINAL_TEXT.muted,
          }}
        >
          {shown.join("\n")}
        </pre>
      ) : finished &&
        ran &&
        !status.outOfMemory &&
        status.stoppedBySignal === undefined ? (
        <div className="italic" style={{ color: TERMINAL_TEXT.muted }}>
          {i18n.t("It printed nothing.")}
        </div>
      ) : null}
      {status.state === "exited" && status.outOfMemory ? (
        <div style={{ color: TERMINAL_TEXT.muted }}>
          {i18n.t("The command was stopped because it ran out of memory.")}
        </div>
      ) : status.state === "exited" &&
        status.stoppedBySignal !== undefined &&
        !status.timedOut ? (
        <div style={{ color: TERMINAL_TEXT.muted }}>
          {i18n.t("Stopped by force (signal {{signal}})", {
            signal: status.stoppedBySignal,
          })}
        </div>
      ) : null}
    </>
  );

  return (
    <section
      aria-label={typeof label === "string" ? label : i18n.t("Command")}
      className="my-1.5 flex w-full min-w-0 flex-col gap-1.5 rounded-xl border border-border bg-sidebar p-1.5 dark:border-white/10"
    >
      <header className="flex h-7 min-w-0 items-center gap-2 px-1 text-xs">
        <IconTerminal2
          aria-hidden
          className="size-4 shrink-0 text-muted-foreground"
        />
        <span className="min-w-0 flex-1 truncate text-muted-foreground">
          {heading}
        </span>
        {aside}
        <StatusBadge status={status} />
        {openTerminal ? (
          <Button
            aria-label={i18n.t("Open in the terminal")}
            className="text-muted-foreground"
            onClick={openTerminal}
            size="icon-xs"
            title={i18n.t("Open in the terminal")}
            variant="ghost"
          >
            <IconArrowUpRight />
          </Button>
        ) : null}
      </header>
      <div
        className="min-w-0 overflow-hidden rounded-lg ring-1 ring-black/10 dark:ring-white/15"
        style={{ background: TERMINAL_BACKGROUND }}
      >
        {openTerminal ? (
          <button
            className="block w-full cursor-pointer px-3 py-2 text-left font-mono text-xs leading-5 outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={openTerminal}
            style={{ color: TERMINAL_TEXT.foreground }}
            type="button"
          >
            {body}
          </button>
        ) : (
          <div
            className="px-3 py-2 font-mono text-xs leading-5"
            style={{ color: TERMINAL_TEXT.foreground }}
          >
            {body}
          </div>
        )}
        {folds || truncated ? (
          <div className="flex items-center justify-between gap-2 border-white/10 border-t px-1.5 py-1">
            {folds ? (
              <Button
                aria-expanded={open}
                className="text-white/70 hover:bg-white/10 hover:text-white"
                onClick={() => setOpen((was) => !was)}
                size="xs"
                variant="ghost"
              >
                {open ? <IconChevronUp /> : <IconChevronDown />}
                {open
                  ? i18n.t("Show less")
                  : i18n.t("Show all {{count}} lines", { count: lines.length })}
              </Button>
            ) : (
              <span />
            )}
            {truncated ? (
              <span className="px-1.5 text-[11px] text-white/60">
                Long output. This is the end of it.
              </span>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}

export const STILL_STARTING_DETAIL = "The computer is still starting.";

/**
 * A `computer_run_command` call as its terminal block draws it, read from what the Bot asked to run
 * and what came back. `live`: the call's turn is still going, so a call with no answer yet is
 * running. Once the turn is over, one with no answer was stopped under way (#2558).
 */
export function commandCall(
  command: unknown,
  result: string | undefined,
  live: boolean,
): {
  command: string;
  output: string;
  status: TerminalBlockStatus;
  truncated: boolean;
} {
  const answered = readOutcome(result);
  const outcome = (answered ?? {}) as Partial<ToolOutcome> & {
    stoppedBySignal?: number;
    outOfMemory?: boolean;
    runStopped?: boolean;
    stopped?: boolean;
  };
  const refused = outcome.refused === true;
  const starting = outcome.ok === false && outcome.starting === true;
  const byYou = outcome.doneByPerson === true;
  const stopped =
    answered === null
      ? !live
      : outcome.ok === false &&
        (outcome.stopped === true || outcome.runStopped === true);
  return {
    command: typeof command === "string" ? command : "",
    output: stopped
      ? ""
      : refused
        ? outcomeForPerson(String(outcome.reason ?? ""))
        : starting
          ? STILL_STARTING_DETAIL
          : outputOf(outcome as ToolOutcome),
    status: commandStatus({
      running: answered === null && live,
      stopped,
      starting,
      refused,
      declined: outcome.declined === true,
      byYou,
      ...(typeof outcome.exitCode === "number"
        ? { exitCode: outcome.exitCode }
        : {}),
      timedOut: outcome.timedOut === true,
      outOfMemory: outcome.outOfMemory === true,
      ...(typeof outcome.stoppedBySignal === "number"
        ? { stoppedBySignal: outcome.stoppedBySignal }
        : {}),
      failed:
        outcome.ok === false && !stopped && !refused && !starting && !byYou,
    }),
    truncated: outcome.truncated === true,
  };
}

/** What a command's result says about how it ended, for the block's badge. */
export function commandStatus(input: {
  running: boolean;
  stopped?: boolean;
  starting?: boolean;
  refused?: boolean;
  declined?: boolean;
  byYou?: boolean;
  exitCode?: number;
  timedOut?: boolean;
  outOfMemory?: boolean;
  stoppedBySignal?: number;
  failed?: boolean;
}): TerminalBlockStatus {
  if (input.running) return { state: "running" };
  if (input.stopped) return { state: "stopped" };
  if (input.starting) return { state: "starting" };
  if (input.declined) return { state: "declined" };
  if (input.refused) return { state: "blocked" };
  if (input.byYou) return { state: "by-you" };
  if (typeof input.exitCode === "number")
    return {
      state: "exited",
      exitCode: input.exitCode,
      ...(input.timedOut ? { timedOut: true } : {}),
      ...(input.outOfMemory ? { outOfMemory: true } : {}),
      ...(input.stoppedBySignal !== undefined
        ? { stoppedBySignal: input.stoppedBySignal }
        : {}),
    };
  return input.failed ? { state: "failed" } : { state: "exited", exitCode: 0 };
}
