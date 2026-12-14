import { IconTool } from "@tabler/icons-react";
import {
  createContext,
  type ReactNode,
  type SyntheticEvent,
  useContext,
  useState,
} from "react";
import { useTranslation } from "react-i18next";

/**
 * One line for one thing a Bot did.
 *
 * Every tool call in the transcript draws through this, so a browser action, an MCP call and a
 * refusal read as the same kind of event. Detail stays behind a disclosure so the transcript keeps a
 * single-line action rhythm.
 *
 * While it is still running the text shimmers, which is the only signal that the Bot is working on
 * something with nothing to show yet.
 */
/**
 * Inside a fold that draws what it holds once it is opened (`drawnWhenOpened`): the rows drawn there
 * are history, drawn at rest, as they were when every fold drew its rows with the conversation.
 */
export const DrawnWhenOpened = createContext(false);

/**
 * Whether a fold's contents are drawn: not until it is first opened, and from then on while it is on
 * screen, so closing it again keeps what the person had open inside it.
 *
 * Ported from CopilotKit/OpenBot, #2782 (MIT); see NOTICE and LICENSE-MIT-COPILOTKIT.
 *
 * A folded step draws nothing beneath it. Seen in a long turn, every step's result was drawn inside
 * its folded line, every step's line inside its folded group, and every group inside the turn's
 * folded "Worked for" line, though nobody could see any of it until they opened them. A closed
 * `<details>` shows none of it and lays none of it out; drawing it only once opened changes nothing
 * anyone sees.
 */
export function useDrawnOnceOpened(initiallyOpen: boolean): {
  drawn: boolean;
  onToggle: (event: SyntheticEvent<HTMLDetailsElement>) => void;
  onSummaryClick: () => void;
} {
  const [drawn, setDrawn] = useState(initiallyOpen);
  return {
    drawn,
    onToggle: (event) => {
      if (event.currentTarget.open) setDrawn(true);
    },
    // Opening or closing: either way it has been, or is about to be, opened.
    onSummaryClick: () => setDrawn(true),
  };
}

/** A label this short stays on one line: "Asked you", "Searched the web", "Fetch". */
const SHORT_LABEL = 32;

/**
 * A tool step is a chip, as the CEO's reference draws it (#375): a rounded outline with the step's
 * words inside, quiet beside the answer's text. An expandable step wears it on its `summary`, so
 * the chevron is inside the chip and the opened part hangs below it.
 */
const TOOL_CHIP =
  "rounded-full border border-border bg-muted/40 px-3 py-1 transition-colors hover:bg-muted";

/**
 * A chip whose detail is a whole sentence and wraps (#599): a pill around six lines is an oval
 * around a hole. The same quiet surface, with a rounded rectangle's corners.
 */
const TOOL_CHIP_WRAPPED =
  "rounded-xl border border-border bg-muted/40 px-3 py-2 transition-colors hover:bg-muted";

/** An action named for a sentence ("record a follow-up") starts a line with a capital. */
function upperFirst(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function ToolLine({
  icon,
  label: labelKey,
  attempted,
  detail,
  detailWrap,
  running,
  refused,
  failed,
  failedLabel,
  notYet,
  stopped,
  interrupted,
  byYou,
  bare,
  drawnWhenOpened,
  children,
}: {
  /** Drawn before the label, small and muted. A group of steps puts its kinds here. */
  icon?: ReactNode;
  /** What was done, in a couple of words: "Searched Slack", "Filled in", "Read the page". */
  label: string;
  /**
   * What was tried, for a step that was refused: "Save file", not "Saved file". A refused step did
   * not happen, so its line says what was attempted. Without it the label is used.
   */
  attempted?: string;
  /** What it was done to. Muted, and truncated rather than wrapped. */
  detail?: string;
  /**
   * The detail is a whole sentence the person must be able to read (#599), not a file or a server:
   * it wraps instead of being cut at the edge of the line.
   */
  detailWrap?: boolean;
  running?: boolean;
  /** A policy or a boundary said no. Final: nothing the Bot does differently will help. */
  refused?: boolean;
  /** It was permitted and did not work. A different request might. */
  failed?: boolean;
  /**
   * What a failed step says in place of "<label>, didn't work", where the label would claim the step
   * happened: a file that was not saved reads "Didn't save a file", not "Saved a file, didn't work".
   *
   * Ported from CopilotKit/OpenBot, #1563 (MIT); see NOTICE and LICENSE-MIT-COPILOTKIT.
   */
  failedLabel?: string;
  /**
   * Nothing was done yet, for an ordinary reason: a computer still starting turned the call away
   * before it reached anything. Muted like a success, because nothing went wrong, and labelled so it
   * does not read as one.
   */
  notYet?: boolean;
  /**
   * The call has no result and nothing is working on it any more: its run was stopped or dropped.
   * Drawn still and muted, saying so, instead of pulsing as if the Bot were on it.
   */
  stopped?: boolean;
  /**
   * Under way when its run was cut off, so nobody knows how it ended: neither done, failed nor
   * still running. Ported from CopilotKit/OpenBot, #1696 and #2235 (MIT).
   */
  interrupted?: boolean;
  /**
   * The step was handed to the person and they did it themselves. Muted like a success, because it
   * was done, and labelled so it does not read as the Bot having done it.
   */
  byYou?: boolean;
  /** Shown when the line is expanded. Without it the line is not expandable. */
  children?: ReactNode;
  /**
   * The expanded part grows with what it holds instead of scrolling, for children that bound
   * themselves: a group's list of steps, each of which folds its own result. One scrolling box
   * inside another left two scrollbars side by side.
   */
  bare?: boolean;
  /**
   * What it opens to is drawn only once it is opened (`useDrawnOnceOpened`), for a line holding
   * nothing that must be on the page while folded: a group's list of steps, which can run to
   * thousands. Lines holding a card the page reads leave it unset.
   */
  drawnWhenOpened?: boolean;
}) {
  // The label is an English sentence the catalogue translates; a label with no translation shows as written.
  const { t } = useTranslation();
  const contents = useDrawnOnceOpened(!children);
  const atRestAbove = useContext(DrawnWhenOpened);
  const label = t(labelKey);
  const tone = refused
    ? "text-destructive"
    : failed
      ? "text-amber-600 dark:text-amber-500"
      : // The label reads as the step, its detail beside it in grey ("Queried orders 40,213,880 rows").
        "text-foreground/85";
  // An expandable step shows the tool's own icon where a bare arrow used to sit; the chip itself is
  // the thing to open.
  const mark =
    icon ??
    (children ? (
      <IconTool
        aria-hidden
        className="size-3.5 text-muted-foreground"
        stroke={1.75}
      />
    ) : null);

  const text = (
    <span
      className={`inline-flex min-w-0 items-baseline gap-1.5 text-sm ${tone} ${
        running ? "tool-line-running" : ""
      } ${detailWrap ? "w-full max-w-2xl flex-wrap" : "max-w-full"} ${
        children ? "" : detailWrap ? TOOL_CHIP_WRAPPED : TOOL_CHIP
      }`}
    >
      {mark ? <span className="shrink-0 self-center">{mark}</span> : null}
      {/*
       * Free to shrink, so a long label (a folded run's "Read 1 file, searched for 2 patterns and
       * listed 1 directory") wraps in a phone-width column instead of running past it. The detail
       * shrinks a hundred times faster, but even a hundred times faster still took a few pixels from
       * the label, enough to break "Asked you" over two lines beside a long question. So a label of a
       * few words never shrinks at all, and only a long one is left free to wrap.
       */}
      <span
        className={
          label.length <= SHORT_LABEL ? "shrink-0 whitespace-nowrap" : "min-w-0"
        }
      >
        {refused
          ? // What was tried, named in the person's language: "Bloqueado: Criar um cartão" (#376 D23).
            t("Blocked: {{action}}", {
              action: upperFirst(t(attempted ?? labelKey)),
            })
          : failed
            ? failedLabel
              ? t(failedLabel)
              : t("{{label}}, didn't work", { label })
            : interrupted
              ? t("{{label}}, interrupted", { label })
              : stopped
                ? t("{{label}}, not completed", { label })
                : notYet
                  ? t("{{label}}, not done yet", { label })
                  : byYou
                    ? t("{{label}}, done by you", { label })
                    : label}
      </span>
      {detail ? (
        <span
          className={`min-w-0 text-muted-foreground ${
            detailWrap ? "w-full whitespace-normal" : "shrink-[100] truncate"
          }`}
        >
          {detail}
        </span>
      ) : null}
    </span>
  );

  if (!children) return <div className="my-1.5">{text}</div>;

  return (
    <details className="tool-line my-1.5 min-w-0" onToggle={contents.onToggle}>
      {/*
       * Native <details> owns expansion because SDK tool renderers can be re-invoked independently
       * of this component's React state.
       */}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: a summary is its details' own control; the press only draws what it opens to (`useDrawnOnceOpened`). */}
      <summary
        className={`flex w-fit max-w-full cursor-pointer list-none items-baseline gap-1.5 ${TOOL_CHIP}`}
        onClick={drawnWhenOpened ? contents.onSummaryClick : undefined}
      >
        {text}
      </summary>
      {/*
       * Headings are cut down to the size of the surrounding text. A tool result is markdown a
       * server wrote for a model, so its `#` is a section marker rather than a page title.
       */}
      {drawnWhenOpened && !contents.drawn ? null : (
        <div
          className={`mt-2 border-l pl-3 text-xs ${bare ? "" : "max-h-80 overflow-auto"} [&_h1]:text-sm [&_h2]:text-xs [&_h3]:text-xs [&_h4]:text-xs [&_h1]:font-medium [&_h2]:font-medium [&_h3]:font-medium`}
        >
          {/* Always the provider, so a line that comes to draw once opened keeps its rows at rest. */}
          <DrawnWhenOpened.Provider
            value={atRestAbove || drawnWhenOpened === true}
          >
            {children}
          </DrawnWhenOpened.Provider>
        </div>
      )}
    </details>
  );
}
