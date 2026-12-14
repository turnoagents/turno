import type { Message } from "@ag-ui/core";
import { useCopilotChatConfiguration } from "@copilotkit/react-core/v2";
import type { TFunction } from "i18next";
import { useMemo, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import {
  StepIcon,
  type StepDetails,
  stepDetails,
} from "@/components/channels/tool-activity";
import { toVisibleChatItems } from "@/components/channels/chat-messages";
import { subscribeToTimeline, timelineFor } from "@/lib/activity/timeline";

/** One line of the timeline: the step the chat drew, the hour this browser watched it, and its sentence. */
export type ActivityEntry = {
  step: StepDetails;
  /** Absent for a step this browser did not watch start: no guessed hour is drawn. */
  at?: number;
  /** The short Portuguese phrase the row shows. */
  sentence: string;
  /** What it was done to, when the step's own detail only repeated the connector. */
  detail?: string;
};

/** The first argument that names what a connector call worked on, in the order people read it. */
const SUBJECT_KEYS = [
  "query",
  "q",
  "channel",
  "channel_id",
  "path",
  "page_id",
  "title",
  "url",
  "name",
  "term",
  "search",
] as const;

function detailOf(step: StepDetails): string | undefined {
  const own = step.detail?.trim();
  const connector = step.connector?.trim();
  if (
    own &&
    own.toLowerCase() !== connector?.toLowerCase() &&
    own !== step.mark
  )
    return own;
  if (step.kind !== "connector") return own;
  for (const key of SUBJECT_KEYS) {
    const found = step.inputs.find(([name]) => name === key);
    if (found?.[1]?.trim()) return found[1].trim();
  }
  return undefined;
}

/**
 * The first word of a connector's tool label, as the sentence the timeline draws.
 *
 * The chat's label is written for the model's action ("Fetch emails", "Create page"); the timeline
 * only needs the verb, with the connector named beside it. Written as one English sentence per verb
 * because the verb itself is translated: passing a Portuguese word into an English template is what
 * left "Atualizou em Gmail" on the English screen.
 */
const VERB_SENTENCE: Record<string, string> = {
  add: "Added in {{connector}}",
  click: "Clicked in {{connector}}",
  comment: "Commented in {{connector}}",
  create: "Created in {{connector}}",
  delete: "Deleted in {{connector}}",
  download: "Downloaded from {{connector}}",
  draft: "Drafted in {{connector}}",
  edit: "Edited in {{connector}}",
  execute: "Ran in {{connector}}",
  fetch: "Fetched in {{connector}}",
  find: "Found in {{connector}}",
  get: "Fetched in {{connector}}",
  invite: "Invited in {{connector}}",
  list: "Listed in {{connector}}",
  move: "Moved in {{connector}}",
  open: "Opened in {{connector}}",
  post: "Posted in {{connector}}",
  read: "Read in {{connector}}",
  remove: "Removed from {{connector}}",
  reply: "Replied in {{connector}}",
  run: "Ran in {{connector}}",
  schedule: "Scheduled in {{connector}}",
  search: "Searched in {{connector}}",
  send: "Sent in {{connector}}",
  share: "Shared in {{connector}}",
  update: "Updated in {{connector}}",
  upload: "Uploaded to {{connector}}",
  write: "Wrote in {{connector}}",
};

/** What a step says when its own label is not a connector action. */
const KIND_SENTENCE: Record<string, string> = {
  browser: "Browsed the web",
  directory: "Listed a folder",
  fetch: "Read the page",
  file: "Read the file",
  pattern: "Searched the code",
  search: "Searched the web",
  subtask: "Ran a subagent",
  tool: "Used a tool",
};

function sentenceOf(step: StepDetails, t: TFunction): string {
  if (step.kind === "connector") {
    const first = step.label.split(/\s+/)[0]?.toLowerCase() ?? "";
    const sentence = VERB_SENTENCE[first];
    if (sentence && step.connector)
      return t(sentence, { connector: step.connector });
    if (step.connector)
      return t("Used {{connector}}", { connector: step.connector });
    return t("Used a tool");
  }
  return t(KIND_SENTENCE[step.kind] ?? "Used a tool");
}

/**
 * The steps of a conversation, oldest first, as the Activity tab reads them.
 *
 * Exported so the projection can be tested without a browser: it is the same `toVisibleChatItems`
 * and `stepDetails` the transcript uses, just filtered to the calls the person can see as work.
 */
export function activityEntries(
  messages: readonly Message[],
  times: ReadonlyMap<string, number>,
  t: TFunction,
): ActivityEntry[] {
  return toVisibleChatItems(messages)
    .filter(
      (item): item is Extract<typeof item, { kind: "tool" }> =>
        item.kind === "tool",
    )
    .map(stepDetails)
    .map((step) => {
      const detail = detailOf(step);
      return {
        step,
        ...(times.has(step.id) ? { at: times.get(step.id) } : {}),
        sentence: sentenceOf(step, t),
        ...(detail ? { detail } : {}),
      };
    });
}

function timeOf(at: number, locale: string): string {
  return new Date(at).toLocaleTimeString(
    locale === "pt-BR" ? "pt-BR" : undefined,
    {
      hour: "2-digit",
      minute: "2-digit",
    },
  );
}

/**
 * The conversation's Activity tab: one row per thing the Bot did, with the hour this browser
 * watched it start, the connector's own mark, and a short sentence.
 *
 * It draws nothing of its own: the messages come from the channel's existing timeline store, the
 * steps from the transcript's projection, and the mark from `shared/marks`. A connector without a
 * mark falls back to the transcript's kind icon; a connector with no label is still named, because
 * "which system was reached" is the person's own fact.
 */
export function ActivityTimeline({
  timelineId,
}: {
  /** Defaults to the conversation's thread, which is what `ChannelChat` feeds. */
  timelineId?: string;
}) {
  const { t, i18n } = useTranslation();
  const chat = useCopilotChatConfiguration();
  const id = timelineId ?? chat?.threadId ?? "";
  const feed = useSyncExternalStore(
    subscribeToTimeline,
    () => timelineFor(id),
    () => timelineFor(id),
  );
  const entries = useMemo(
    () => activityEntries(feed.messages, feed.times, t),
    [feed, t],
  );

  if (entries.length === 0)
    return (
      <p className="text-muted-foreground text-sm">
        {t("Nothing yet. The agent's steps appear here.")}
      </p>
    );

  return (
    <ol
      aria-label={t("Activity timeline")}
      className="min-w-0 divide-y divide-border/60"
    >
      {entries.map(({ step, at, sentence, detail }) => (
        <li
          className="grid grid-cols-[3.25rem_1rem_minmax(0,1fr)] items-start gap-2 py-2 first:pt-0 last:pb-0"
          data-step-kind={step.kind}
          key={step.id}
        >
          {at === undefined ? (
            <span aria-hidden="true" />
          ) : (
            <time
              className="pt-0.5 text-muted-foreground text-xs tabular-nums"
              dateTime={new Date(at).toISOString()}
            >
              {timeOf(at, i18n.resolvedLanguage ?? "en")}
            </time>
          )}
          <span className="pt-0.5">
            <StepIcon
              kind={step.kind}
              mark={step.mark}
              name={step.connector}
              size="size-4"
            />
          </span>
          <div className="min-w-0">
            <p
              className={
                step.refused
                  ? "break-words text-destructive text-sm"
                  : step.failed
                    ? "break-words text-amber-600 text-sm dark:text-amber-500"
                    : step.pending
                      ? "break-words text-muted-foreground text-sm"
                      : "break-words text-sm"
              }
            >
              {sentence}
            </p>
            {detail ? (
              <p className="mt-0.5 line-clamp-2 break-words text-muted-foreground text-xs">
                {detail}
              </p>
            ) : null}
          </div>
        </li>
      ))}
    </ol>
  );
}
