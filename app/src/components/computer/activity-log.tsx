/**
 * What the Bot has been doing on its computer, beside the screen that shows what it is looking at.
 *
 * The screen answered half the question. A Bot that spends two minutes in a terminal installing a
 * package showed a blank browser and one grey line per command in the transcript, so the honest
 * answer to "what is it doing" was "something, on a machine holding your logins". This is the other
 * half: every command, what it printed, and what it exited with, as it happens.
 *
 * Read from the conversation, so it is the same whichever way a call ran: in the browser, at the
 * server's gate, or after a person allowed it. A conversation opened again, after a reload too,
 * shows what was already done in it. What this page watched happen says when; what was done before
 * the page opened it does not, because when it ran is not something the conversation says. The
 * record is still the audit trail on the server; this is the window beside the screen.
 */

import { useSyncExternalStore } from "react";
import i18n from "@/i18n";
import {
  activityFor,
  type ComputerActivity,
  subscribeToActivity,
} from "@/lib/computers/activity";
import { icons } from "@/lib/icons";
import { CommandOutput } from "./command-output";
import { commandStatus, TerminalBlock } from "./terminal-block";

const ICONS = {
  command: icons.computer.terminal,
  read_file: icons.computer.files,
  write_file: icons.computer.files,
  list_files: icons.computer.files,
} as const;

/** What the line says was done. The subject beside it says what it was done to. */
const LABELS = {
  command: () => i18n.t("Ran"),
  read_file: () => i18n.t("Read"),
  write_file: () => i18n.t("Saved"),
  list_files: () => i18n.t("Listed"),
} as const;

function timeOf(at: number): string {
  return new Date(at).toLocaleTimeString(i18n.language, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

/**
 * A command, drawn as the chat draws it: a terminal block, which opens the live terminal above. Its
 * time sits in the header, where the chat has its words.
 */
function CommandEntry({
  computerId,
  entry,
}: {
  computerId: string;
  entry: ComputerActivity;
}) {
  return (
    <li>
      <TerminalBlock
        aside={
          entry.at === undefined ? null : (
            <time
              className="shrink-0 text-[10px] text-muted-foreground tabular-nums"
              dateTime={new Date(entry.at).toISOString()}
            >
              {timeOf(entry.at)}
            </time>
          )
        }
        command={entry.subject}
        computerId={computerId}
        /*
         * No label: the block's header names the thing ("Command") and the badge says what became
         * of it, in every state. The pane used to add its own word on top — "Ran", "Declined",
         * "Didn't run" — which put the outcome in the header as well as in the badge, and for a
         * refused command that read "Didn't run" twice on one card (#463 review).
         */
        output={entry.output}
        status={commandStatus({
          running: false,
          refused: entry.refused === true,
          declined: entry.declined === true,
          byYou: entry.doneByPerson === true,
          ...(entry.exitCode !== undefined ? { exitCode: entry.exitCode } : {}),
          timedOut: entry.timedOut === true,
          outOfMemory: entry.outOfMemory === true,
          ...(entry.stoppedBySignal !== undefined
            ? { stoppedBySignal: entry.stoppedBySignal }
            : {}),
          /*
           * A command that did not run is drawn as one that did not run, never as "Ran … Exit 0"
           * (#463). The state was already here; nothing passed it. From CopilotKit/OpenBot #2055
           * (MIT).
           */
          failed: entry.failed === true,
        })}
        truncated={entry.truncated === true}
      />
    </li>
  );
}

/** What a file step that did not happen says in place of its label: never "Saved" about an unsaved file. */
const NOT_DONE_LABELS = {
  read_file: () => i18n.t("Didn't read"),
  write_file: () => i18n.t("Didn't save"),
  list_files: () => i18n.t("Didn't list"),
} as const;

function Entry({ entry }: { entry: ComputerActivity }) {
  const Icon = ICONS[entry.kind];
  const notDone = entry.failed === true && entry.kind !== "command";
  const failed =
    entry.refused === true ||
    notDone ||
    (typeof entry.exitCode === "number" && entry.exitCode !== 0);

  return (
    <li className="border-border/60 border-b py-2 last:border-b-0">
      <div className="flex items-baseline gap-2">
        <Icon
          aria-hidden
          className={`size-4 shrink-0 translate-y-0.5 ${
            failed ? "text-destructive" : "text-(--icon-ink)"
          }`}
        />
        <span className="shrink-0 text-muted-foreground text-xs">
          {entry.declined === true
            ? i18n.t("Declined")
            : notDone && entry.kind !== "command"
              ? NOT_DONE_LABELS[entry.kind]()
              : LABELS[entry.kind]()}
        </span>
        {/*
          The command wraps rather than truncating. In the transcript one line per call is what keeps
          it readable; here the whole point is to see exactly what ran, and a long command with its
          middle cut out is the one thing this pane must not do.
        */}
        <code className="min-w-0 break-all font-mono text-xs">
          {entry.subject}
        </code>
        {entry.at === undefined ? null : (
          <time
            className="ml-auto shrink-0 text-[10px] text-muted-foreground tabular-nums"
            dateTime={new Date(entry.at).toISOString()}
          >
            {timeOf(entry.at)}
          </time>
        )}
      </div>

      {entry.refused === true ? (
        <p className="mt-1 pl-5 text-destructive text-xs">
          {entry.output || i18n.t("A boundary refused it.")}
        </p>
      ) : notDone ? (
        <p className="mt-1 pl-5 text-destructive text-xs">
          {entry.output || i18n.t("It did not work.")}
        </p>
      ) : entry.doneByPerson === true ? (
        <p className="mt-1 pl-5 text-muted-foreground text-xs">
          {entry.output || i18n.t("You did it yourself.")}
        </p>
      ) : (
        <div className="mt-1 max-h-64 overflow-auto pl-5">
          <CommandOutput
            {...(entry.exitCode !== undefined
              ? { exitCode: entry.exitCode }
              : {})}
            output={entry.output}
            outOfMemory={entry.outOfMemory === true}
            timedOut={entry.timedOut === true}
            {...(entry.stoppedBySignal !== undefined
              ? { stoppedBySignal: entry.stoppedBySignal }
              : {})}
            truncated={entry.truncated === true}
          />
        </div>
      )}
    </li>
  );
}

export function ActivityLog({ computerId }: { computerId: string }) {
  const entries = useSyncExternalStore(
    subscribeToActivity,
    () => activityFor(computerId),
    () => activityFor(computerId),
  );

  // One quiet line under the screen, not a box as tall as the screen's own card, while there is nothing to list.
  if (entries.length === 0) {
    return (
      <p className="text-muted-foreground text-sm">
        {i18n.t(
          "Nothing yet. Commands the agent runs and files it reads appear here.",
        )}
      </p>
    );
  }

  // Newest first: what somebody watching wants is what just happened, without scrolling for it.
  const newestFirst = [...entries].reverse();

  return (
    <ul className="min-w-0">
      {newestFirst.map((entry) =>
        entry.kind === "command" ? (
          <CommandEntry computerId={computerId} entry={entry} key={entry.id} />
        ) : (
          <Entry entry={entry} key={entry.id} />
        ),
      )}
    </ul>
  );
}
