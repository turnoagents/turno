import { IconChevronDown } from "@tabler/icons-react";
import {
  type ReactNode,
  useEffect,
  useId,
  useState,
  useSyncExternalStore,
} from "react";
import { useTranslation } from "react-i18next";
import i18n from "@/i18n";
import {
  markTimelineToolDrawn,
  noteTimelineStart,
  subscribeToTimeline,
  timelineFor,
  timelineIsLive,
  timelineToolWasDrawn,
} from "@/lib/activity/timeline";
import { cn } from "@/lib/utils";
import { ChannelAvatar } from "./avatar";

/**
 * One exchange with another Bot, in the quiet centre of the conversation.
 *
 * A handoff is not something either speaker says: it happens beside the conversation, between two
 * Bots, and the person only needs to notice it. So it takes no side of the transcript: a small line
 * in the middle, the verb that says which way it went, the Bot's own face and name, and the hour.
 * The arrow opens what was actually sent or answered; the line is the whole of it until then.
 *
 * The verb is chosen by the event, not by the renderer:
 *
 * - `message` — a request that expects a reply (`message_bot` with `expecting`);
 * - `informed` — something passed along with no reply expected (`message_bot` without it);
 * - `answered` — another Bot's answer, recognized by `answerMessageId`;
 * - `interrupted` — `interrupt_agent`.
 */
export type HandoffVerb = "message" | "informed" | "answered" | "interrupted";

/**
 * Which of the two `message_bot` markers a call reads as.
 *
 * `expecting` is the field the server already takes for "what a good answer looks like coming
 * back"; its presence is exactly the difference between asking for an answer and passing something
 * along, and no new server field is invented for the screen.
 */
export function handoffVerb(expecting: string | undefined | null): HandoffVerb {
  return expecting?.trim() ? "message" : "informed";
}

/** The verb as the line shows it, before the Bot's name. */
const VISIBLE_VERB: Record<HandoffVerb, string> = {
  message: "Message from",
  informed: "Informed",
  answered: "Answered",
  interrupted: "Interrupted another agent",
};

/**
 * The verb as a screen reader hears it, with the name where each language wants it.
 *
 * Kept as four whole sentences rather than a verb plus a name: Portuguese says "Mensagem de Atlas"
 * and English says "Message from Atlas", and joining the pieces at the call site would fix one
 * language's order for the other.
 */
const SPOKEN_VERB: Record<HandoffVerb, string> = {
  message: "Message from {{name}}",
  informed: "Informed {{name}}",
  answered: "Answered {{name}}",
  interrupted: "Interrupted another agent {{name}}",
};

/** The hour as the rest of the app writes it: the locale's own clock, two digits each. */
function clockOf(at: number): string {
  return new Date(at).toLocaleTimeString(
    i18n.resolvedLanguage ?? i18n.language,
    {
      hour: "2-digit",
      minute: "2-digit",
    },
  );
}

export function AgentHandoffMarker({
  verb,
  name,
  botId,
  at: givenAt,
  timeId,
  timelineId,
  running = false,
  refused = false,
  defaultOpen = false,
  children,
}: {
  verb: HandoffVerb;
  /** The Bot this marker is about, already resolved by the caller. */
  name: string;
  /** Whose face to draw. Absent for a Bot no longer on the roster, which still gets its name. */
  botId?: string;
  /** An hour the caller knows; otherwise the one this browser watched, keyed by `timeId`. */
  at?: number;
  /** The tool call or message id whose watched hour is the marker's. */
  timeId?: string;
  /** The conversation's timeline, where the watched hours live. */
  timelineId?: string;
  running?: boolean;
  refused?: boolean;
  /** An answer arrives open: its words are the message, not a detail behind the marker. */
  defaultOpen?: boolean;
  /** What the arrow opens: the request, the answer, or the interruption's outcome. */
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const bodyId = useId();
  const [open, setOpen] = useState(defaultOpen);
  const feed = useSyncExternalStore(
    subscribeToTimeline,
    () => timelineFor(timelineId ?? ""),
    () => timelineFor(timelineId ?? ""),
  );
  const live = useSyncExternalStore(
    subscribeToTimeline,
    () => timelineIsLive(timelineId ?? ""),
    () => timelineIsLive(timelineId ?? ""),
  );
  const watched = timeId ? feed.times.get(timeId) : undefined;
  const at = givenAt ?? watched;

  /*
   * A call that was already running when this page first drew it is the one case with no watched
   * hour: `onToolExecutionStart` happened before the page subscribed. Marking the first render is
   * honest (the page saw it now) while the call runs — and also while the conversation's turn runs,
   * because an interrupt can be drawn complete the first time and still be an event this page
   * watched. A step loaded from history keeps no hour rather than inventing one.
   */
  useEffect(() => {
    if (!timelineId || !timeId) return;
    /*
     * The first time this page draws the marker is the only time it can claim the hour. A live
     * turn re-renders every marker, history included; one already drawn gets nothing new.
     */
    if (timelineToolWasDrawn(timelineId, timeId)) return;
    markTimelineToolDrawn(timelineId, timeId);
    if (at !== undefined || (!running && !live)) return;
    noteTimelineStart(timelineId, timeId);
  }, [running, live, at, timelineId, timeId]);

  const expandable = children !== undefined && children !== null;
  const time = at === undefined ? null : clockOf(at);
  const spokenVerb = t(SPOKEN_VERB[verb], { name });
  const spoken = time
    ? t("{{label}}, {{time}}", { label: spokenVerb, time })
    : spokenVerb;

  const line = (
    <>
      <span
        className={cn(
          "shrink-0 whitespace-nowrap",
          running && "tool-line-running",
        )}
      >
        {t(VISIBLE_VERB[verb])}
      </span>
      {botId ? (
        <span aria-hidden className="flex shrink-0 items-center">
          <ChannelAvatar participantIds={[botId]} size={18} />
        </span>
      ) : null}
      <span
        className={cn(
          "min-w-0 truncate font-medium",
          refused ? "text-destructive" : "text-foreground/80",
        )}
      >
        {name}
      </span>
      {at !== undefined ? (
        <time
          className="shrink-0 tabular-nums"
          dateTime={new Date(at).toISOString()}
        >
          {clockOf(at)}
        </time>
      ) : null}
      {expandable ? (
        <IconChevronDown
          aria-hidden
          className={cn(
            "size-3.5 shrink-0 transition-transform duration-200 motion-reduce:transition-none",
            open && "rotate-180",
          )}
          stroke={1.75}
        />
      ) : null}
    </>
  );

  return (
    <div className="my-1 flex min-w-0 flex-col" data-handoff-marker={verb}>
      <div className="flex w-full min-w-0 justify-center">
        {expandable ? (
          <button
            aria-controls={bodyId}
            aria-expanded={open}
            aria-label={spoken}
            className={cn(
              "flex max-w-full min-w-0 cursor-pointer items-center justify-center gap-1.5 rounded-md px-2 py-1 text-xs transition-colors",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              refused
                ? "text-destructive"
                : "text-muted-foreground hover:text-foreground",
            )}
            onClick={() => setOpen((was) => !was)}
            type="button"
          >
            {line}
          </button>
        ) : (
          <span className="flex max-w-full min-w-0 items-center justify-center gap-1.5 px-2 py-1 text-muted-foreground text-xs">
            {line}
          </span>
        )}
      </div>
      {expandable ? (
        <div
          aria-hidden={!open}
          className={cn(
            "grid min-w-0 transition-[grid-template-rows] duration-300 ease-out motion-reduce:transition-none",
            open ? "grid-rows-[1fr]" : "grid-rows-[0fr]",
          )}
          id={bodyId}
          inert={!open}
        >
          <div className="relative min-h-0 overflow-hidden">
            <div
              className={cn(
                "w-full pt-1 text-sm transition-opacity duration-200 motion-reduce:transition-none",
                open ? "opacity-100" : "opacity-0",
              )}
            >
              {children}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
