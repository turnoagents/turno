import { IconX } from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  Fragment,
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Streamdown } from "streamdown";
import type { FaceState } from "@/components/agents/turno-face-art";
import {
  QuestionNotice,
  type WaitingQuestion,
} from "@/components/approvals/question-notice";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import {
  MessageContent,
  MessageHeader,
  Message as MessageRow,
} from "@/components/ui/message";
import i18n from "@/i18n";
import { agentListQueryOptions } from "@/lib/agents/queries";
import {
  type ApprovalInboxData,
  answerPersonQuestionMutationOptions,
  approvalInboxOptions,
} from "@/lib/approvals";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import {
  dayKey,
  formatDayLabel,
  formatMessageTime,
} from "@/lib/channels/message-time";
import { channelQueryOptions } from "@/lib/channels/queries";
import {
  remarkSpaceMentions,
  SPACE_MENTION_INS,
  withSpaceMentions,
} from "@/lib/channels/space-mentions";
import {
  type GroupMessage,
  groupKeys,
  groupQueryOptions,
  reactToGroupMessageMutationOptions,
  type SpaceWorkingBot,
  sendGroupMessageMutationOptions,
} from "@/lib/groups";
import {
  markdownComponents,
  markdownPlugins,
  replyRemarkPlugins,
} from "@/lib/markdown";
import { newId } from "@/lib/new-id";
import {
  groupFailedLineView,
  groupWaitingLineView,
} from "@/lib/upstream-polish";
import { cn } from "@/lib/utils";
import { ChannelAvatar } from "./avatar";
import { Composer, toAgentOptions } from "./composer";
import { MessageActions, MessageReactions } from "./message-actions";
import { MessageSwipe } from "./message-swipe";
import {
  openSpaceWork,
  SpaceApprovalBar,
  SpaceHandoffBrief,
  SpaceWorkChip,
} from "./space-work";
import { TeamBotConsentCard } from "./team-bot-consent";
import { type TouchMenuAnchor, TouchMessageMenu } from "./touch-message-menu";
import type { WorkHop } from "./work-line";

const EMPTY_BOTS: readonly { id: string; name: string }[] = [];
const EMPTY_MESSAGES: readonly GroupMessage[] = [];

/**
 * One conversation with several Bots, read from the server's shared transcript.
 *
 * Not the chat library's transcript. Each Bot answers in a thread of its own on the server, so no one
 * agent for a browser run to bind to; the person posts a message, the server runs every addressed
 * Bot through the ordinary headless AG-UI path, and this draws what each of them said, attributed.
 * `@Name` in the composer addresses one Bot. With one person in the group, no address means every
 * Bot answers, one after another; with more than one person, it means nobody is called (#612).
 *
 * A Bot here can ask the person something (`ask_person`), as it can in a conversation of its own.
 * The question waits above the composer, and what the person sends while it does is their answer,
 * unless they address another Bot. The server puts the answer in the transcript and runs the Bot
 * that asked on it (`approvals/questions.ts`).
 */
export function GroupChat({
  channelId,
  focusMessageId,
  onFaceState,
}: {
  channelId: string;
  /** A message from a search result, to scroll to and mark. */
  focusMessageId?: string;
  /** The conversation's state, for the face in the screen's header. */
  onFaceState?: (state: FaceState) => void;
}) {
  const queryClient = useQueryClient();
  const group = useQuery(groupQueryOptions(channelId));
  /*
   * Who the Bots here are waiting for (#473). The group transcript is its own read and does not
   * carry `work`; the conversation's read does, from the hop queue, and polling it keeps the band
   * honest across a reload and on a phone.
   */
  const conversation = useQuery({
    ...channelQueryOptions(channelId),
    refetchInterval: (query) =>
      (query.state.data?.work?.length ?? 0) > 0 ? 2_000 : false,
  });
  const me = useQuery(currentUserQueryOptions()).data;
  const send = useMutation(
    sendGroupMessageMutationOptions(queryClient, channelId),
  );
  /*
   * THE ACTIONS ON A GROUP'S MESSAGE (#474): the reaction answers with the chips as they now stand,
   * and the mutation writes that answer into the conversation, so the chip moves at once. Copy is
   * local — the clipboard, and a word on the line that was copied.
   */
  const react = useMutation(
    reactToGroupMessageMutationOptions(queryClient, channelId),
  );
  const [copiedId, setCopiedId] = useState<string | null>(null);
  /** The group message the composer answers (#487 v2). */
  const [replyTo, setReplyTo] = useState<GroupMessage | undefined>(undefined);
  /** The message menu opened by the hold or the hidden "…" (#487 v2). */
  const [touchMenu, setTouchMenu] = useState<TouchMenuAnchor | null>(null);
  const groupName = (message: GroupMessage) =>
    message.agentId
      ? (names.get(message.agentId) ?? "An agent no longer here")
      : message.ownerUserId === me?.id
        ? "You"
        : "A teammate";
  const copy = useCallback((messageId: string, text: string) => {
    void navigator.clipboard
      ?.writeText(text)
      .then(() => {
        setCopiedId(messageId);
        window.setTimeout(
          () =>
            setCopiedId((current) => (current === messageId ? null : current)),
          1_600,
        );
      })
      .catch(() => undefined);
  }, []);
  const focusComposer = useCallback(() => {
    window.requestAnimationFrame(() => {
      document
        .querySelector<HTMLElement>(
          '[data-slot="composer-input"] [contenteditable="true"]',
        )
        ?.focus();
    });
  }, []);
  const replyToGroupMessage = useCallback(
    (message: GroupMessage) => {
      setReplyTo(message);
      focusComposer();
    },
    [focusComposer],
  );
  const openGroupMenu = useCallback(
    (
      messageId: string,
      text: string,
      rect: DOMRect,
      preview: ReactNode,
      align: "start" | "end",
    ) => {
      const anchor = {
        messageId,
        said: text,
        align,
        preview,
        rect,
      };
      setTouchMenu(anchor);
      return () =>
        setTouchMenu((current) =>
          current?.messageId === anchor.messageId ? null : current,
        );
    },
    [],
  );
  const reactMutate = react.mutate;
  const reactToGroupMessage = useCallback(
    (messageId: string, emoji: string) => {
      reactMutate({ messageId, emoji });
    },
    [reactMutate],
  );
  const selectGroupText = (messageId: string) => {
    window.requestAnimationFrame(() => {
      const element = viewportRef.current?.querySelector(
        `[data-message-id="${CSS.escape(messageId)}"] [data-slot="bubble-content"]`,
      );
      if (!(element instanceof HTMLElement)) return;
      const range = document.createRange();
      range.selectNodeContents(element);
      const selection = window.getSelection();
      if (!selection) return;
      selection.removeAllRanges();
      selection.addRange(range);
    });
  };
  const bots = group.data?.bots ?? EMPTY_BOTS;
  const agentList = useQuery(agentListQueryOptions()).data;
  /** The cargo under each Bot's name, as the Figma line draws it ("Atlas · CTO · 09:12"). */
  const titles = useMemo(
    () => new Map((agentList ?? []).map((bot) => [bot.id, bot.title])),
    [agentList],
  );
  const mentionNames = useMemo(() => bots.map((bot) => bot.name), [bots]);
  const spaceRemarkPlugins = useMemo(
    () =>
      [
        ...replyRemarkPlugins,
        [remarkSpaceMentions, { names: mentionNames }],
      ] as typeof replyRemarkPlugins,
    [mentionNames],
  );
  const names = useMemo(
    () => new Map(bots.map((bot) => [bot.id, bot.name])),
    [bots],
  );
  const manyPeople = (group.data?.people.length ?? 0) > 1;
  const mentionOnly = group.data?.mentionOnly ?? manyPeople;
  const botNames = new Intl.ListFormat(i18n.language, {
    style: "long",
    type: "conjunction",
  }).format(bots.map((bot) => bot.name));
  const messages = group.data?.messages ?? EMPTY_MESSAGES;
  const working = messages.some(
    (message) => message.status === "running" || message.status === "queued",
  );
  /*
   * A HOP IS A LINE OF ITS OWN (#473, #454 part B). A group message with no text already draws the
   * agent working on it; a Bot this group asked, or a routine running out of sight, has no such
   * row, so it joins the end as the same line with its own name.
   */
  const drawn = new Set(
    messages
      .filter(
        (message) =>
          message.agentId &&
          (message.status === "running" || message.status === "queued"),
      )
      .map((message) => message.agentId),
  );
  /*
   * WHO IS WORKING, AT THE TOP OF THE SPACE (Figma Espaços 1, 208:395902). The Space keeps only the
   * finished answers; while a Bot works, one band above the transcript says so, instead of a
   * "working" row between the messages.
   */
  const workingIds = [
    ...new Set(
      messages
        .filter(
          (message) =>
            message.agentId &&
            (message.status === "running" || message.status === "queued"),
        )
        .map((message) => message.agentId as string),
    ),
  ];
  const hopLines: WorkHop[] = (conversation.data?.work ?? [])
    .filter((entry) => !drawn.has(entry.botId))
    .map((entry) => {
      const bot = bots.find((candidate) => candidate.id === entry.botId);
      return {
        agent: {
          id: entry.botId,
          name: bot?.name ?? entry.botName ?? i18n.t("Another agent"),
        },
        key: entry.key,
        ...(entry.kind === "handoff" ? { state: entry.state } : {}),
      };
    });

  const inbox = useQuery(approvalInboxOptions());
  const question = groupQuestion(inbox.data, channelId);
  /** A turn that just ended keeps "finished" for a moment, then the face goes back to rest. */
  const lastStatus = messages.at(-1)?.status;
  const [justFinished, setJustFinished] = useState(false);
  const wasGroupWorking = useRef(working);
  useEffect(() => {
    if (wasGroupWorking.current && !working && lastStatus !== "failed") {
      setJustFinished(true);
      const timer = setTimeout(() => setJustFinished(false), 2400);
      wasGroupWorking.current = working;
      return () => clearTimeout(timer);
    }
    wasGroupWorking.current = working;
  }, [working, lastStatus]);
  const faceState: FaceState = question
    ? "waiting"
    : working
      ? "working"
      : lastStatus === "failed"
        ? "error"
        : justFinished
          ? "done"
          : "idle";
  const reportFaceState = useRef(onFaceState);
  reportFaceState.current = onFaceState;
  useEffect(() => {
    reportFaceState.current?.(faceState);
  }, [faceState]);
  // The Bot whose conversation it is: for a hand-off, the one that handed the work on.
  const askerId = question?.conversationBotId ?? question?.botId;
  const asker = agentList?.find((bot) => bot.id === askerId);
  const answer = useMutation(answerPersonQuestionMutationOptions(queryClient));
  const answerTo = async (text: string, asked: WaitingQuestion) => {
    await answer.mutateAsync({ id: asked.id, response: text });
    // The answer is in the transcript now, and the Bot's turn on it is queued.
    await queryClient.invalidateQueries({
      queryKey: groupKeys.detail(channelId),
    });
  };
  /*
   * The inbox is read every 10 s, and a Bot that asks ends its turn on the question. Read again the
   * moment the Bots stop, so the question is above the composer when the reply that asks it is.
   */
  const wasWorking = useRef(working);
  useEffect(() => {
    if (wasWorking.current && !working)
      void queryClient.invalidateQueries({
        queryKey: approvalInboxOptions().queryKey,
      });
    wasWorking.current = working;
  }, [working, queryClient]);

  /*
   * LAND AT THE BOTTOM BEFORE THE FIRST PAINT, THEN FOLLOW ONLY A READER WHO IS STILL THERE.
   *
   * This was `scrollIntoView` in a `useEffect`, which runs after the browser has painted: every
   * group chat showed its top for a frame and then jumped. A layout effect moves it before paint.
   * And it followed every new line unconditionally, pulling somebody reading an earlier answer back
   * down each time a Bot spoke; `atBottom` is where the reader was at their last scroll.
   */
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const atBottom = useRef(true);
  // Once per mount, which is once per channel: the route keys `GroupChat` on its channel id.
  const landed = useRef(false);
  const newest = messages.at(-1);
  const newestIsMine = newest !== undefined && newest.ownerUserId === me?.id;
  const lastKey = `${messages.length}:${newest?.status ?? ""}`;
  useLayoutEffect(() => {
    const element = viewportRef.current;
    if (element === null || lastKey === "0:") return;
    if (
      shouldFollowGroup({
        landed: landed.current,
        atBottom: atBottom.current,
        newestIsMine,
      })
    ) {
      element.scrollTop = element.scrollHeight;
      landed.current = true;
      atBottom.current = true;
    }
  }, [lastKey, newestIsMine]);

  /*
   * A search result opens the group at the message it matched. A group transcript is loaded whole,
   * so the row is already there; land on it immediately and mark it for a moment.
   */
  useEffect(() => {
    if (!focusMessageId) return;
    if (messages.length === 0) return;
    const element = viewportRef.current?.querySelector<HTMLElement>(
      `[data-message-id="${CSS.escape(focusMessageId)}"]`,
    );
    if (!element) return;
    element.scrollIntoView({ block: "center" });
    const target =
      element.querySelector<HTMLElement>('[data-slot="bubble-content"]') ??
      element;
    const classes = [
      "ring-2",
      "ring-amber-400/70",
      "ring-offset-2",
      "ring-offset-background",
    ];
    target.classList.add(...classes);
    const timer = window.setTimeout(() => {
      target.classList.remove(...classes);
    }, 2600);
    return () => {
      window.clearTimeout(timer);
      target.classList.remove(...classes);
    };
  }, [focusMessageId, messages.length]);

  if (group.isPending) return null;
  if (group.isError)
    return (
      <p className="p-8 text-sm text-destructive" role="alert">
        {group.error.message}
      </p>
    );

  const bandAgents = [
    ...workingIds.map((id) => ({
      id,
      name: names.get(id) ?? i18n.t("Another agent"),
    })),
    ...hopLines.map((hop) => hop.agent),
  ];
  let previousDay: string | null = null;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {bandAgents.length > 0 ? (
        <SpaceWorkingBand
          agents={bandAgents}
          channelId={channelId}
          working={group.data.working ?? []}
        />
      ) : null}
      <div
        className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto"
        onScroll={(event) => {
          atBottom.current = isNearBottom(event.currentTarget);
        }}
        ref={viewportRef}
      >
        <div
          className="mx-auto flex min-h-full w-full max-w-[1120px] flex-col justify-end gap-[18px] px-[var(--conversation-gutter)] py-6 md:px-[32px]"
          data-transcript-column
        >
          {messages.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {i18n.t(
                mentionOnly
                  ? "Say something to {{names}}. Start with @Name to call one; without @, the message stays with the people here."
                  : "Say something to {{names}}. Every agent answers in turn; start with @Name to ask just one.",
                { names: botNames },
              )}
            </p>
          ) : null}
          {messages.map((message) => {
            const day = dayKey(message.createdAt);
            const newDay = day !== null && day !== previousDay;
            if (day !== null) previousDay = day;
            const dayLabel = newDay ? formatDayLabel(message.createdAt) : null;
            return (
              <Fragment key={message.id}>
                {dayLabel ? (
                  <div className="flex justify-center" data-slot="space-day">
                    <span className="rounded-full bg-(--bg-muted) px-[10px] py-[3px] font-medium text-(--text-muted) text-[11.5px]">
                      {dayLabel}
                    </span>
                  </div>
                ) : null}
                <GroupLine
                  briefTo={
                    message.handoffBrief
                      ? names.get(message.handoffBrief.to)
                      : undefined
                  }
                  channelId={channelId}
                  copied={copiedId === message.id}
                  message={message}
                  title={
                    message.agentId ? titles.get(message.agentId) : undefined
                  }
                  mentionNames={mentionNames}
                  remarkPlugins={spaceRemarkPlugins}
                  onCopy={copy}
                  onOpenMenu={openGroupMenu}
                  onReact={reactToGroupMessage}
                  onReply={replyToGroupMessage}
                  pending={react.isPending}
                  name={
                    message.agentId
                      ? (names.get(message.agentId) ??
                        "An agent no longer here")
                      : message.ownerUserId === me?.id
                        ? "You"
                        : "A teammate"
                  }
                  answeredBy={
                    message.answeredBy
                      ? (names.get(message.answeredBy) ?? "another agent")
                      : undefined
                  }
                  mine={message.ownerUserId === me?.id}
                />
              </Fragment>
            );
          })}
        </div>
      </div>
      {/* The same column and the same compact composer as a conversation with one Bot. */}
      <div
        className="mx-auto w-full max-w-[1120px] shrink-0 px-[var(--conversation-gutter)] pb-4 md:px-[32px] md:pb-[20px]"
        data-slot="composer-column"
      >
        {send.error ? (
          <p className="pb-2 text-sm text-destructive" role="alert">
            {send.error.message}
          </p>
        ) : null}
        {answer.error ? (
          <p className="pb-2 text-sm text-destructive" role="alert">
            {answer.error.message}
          </p>
        ) : null}
        {/* Figma Espaços 1 e 5: the approval a Bot here is waiting on, above the composer. */}
        {(group.data.pendingApprovals ?? []).slice(0, 1).map((approval) => (
          <SpaceApprovalBar
            agentName={names.get(approval.agentId) ?? i18n.t("Another agent")}
            approval={approval}
            channelId={channelId}
            key={approval.approvalId}
          />
        ))}
        {/* The same drawer a conversation with one Bot draws its question in. */}
        {question ? (
          <div
            className="mx-5 -mb-4 rounded-t-2xl border border-border border-b-0 bg-muted pb-4"
            data-slot="composer-drawer"
          >
            <QuestionNotice
              avatarSeed={asker?.avatarSeed || (askerId ?? question.id)}
              avatarImageUrl={asker?.avatarImageUrl}
              botName={
                (askerId && names.get(askerId)) || asker?.name || "An agent"
              }
              onAnswered={(text) => answerTo(text, question)}
              question={question}
            />
          </div>
        ) : null}
        {/*
         * THE BAND REPLACES THE WORKING LINE, the same rule as a conversation with one Bot (#473):
         * when there is a named Bot to wait for, saying "an agent is working" says less.
         */}
        <Composer
          agents={toAgentOptions(bots)}
          className="relative mt-auto w-full"
          commands={[]}
          recipient={
            manyPeople && mentionOnly
              ? i18n.t("Message the space — use @ to call an agent")
              : i18n.t("Message the space")
          }
          narrowRecipient={i18n.t("Message the space")}
          compact
          disabled={bots.length === 0}
          pending={send.isPending || answer.isPending || working}
          quoted={
            replyTo ? (
              <div
                className="flex min-w-0 items-stretch gap-2 py-1 pl-2"
                data-testid="composer-reply"
              >
                <span
                  aria-hidden
                  className="w-[3px] shrink-0 rounded-[1px] bg-primary"
                />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-semibold text-[13px] leading-5">
                    {i18n.t("Replying to {{name}}", {
                      name: groupName(replyTo),
                    })}
                  </p>
                  <p className="truncate text-muted-foreground text-xs">
                    {replyTo.text}
                  </p>
                </div>
                <button
                  aria-label={i18n.t("Cancel reply")}
                  className="relative size-8 shrink-0 self-center rounded-md text-muted-foreground outline-none after:absolute after:-inset-1.5 after:content-[''] hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
                  onClick={() => setReplyTo(undefined)}
                  type="button"
                >
                  <IconX aria-hidden className="size-4" />
                </button>
              </div>
            ) : undefined
          }
          autoFocus
          onSubmit={async (draft) => {
            if (!draft.text) return;
            if (question && (!draft.agentId || draft.agentId === askerId)) {
              await answerTo(draft.text, question);
              return;
            }
            const quoted = replyTo;
            setReplyTo(undefined);
            await send.mutateAsync({
              id: newId(),
              text: draft.text,
              agentId: draft.agentId,
              ...(quoted ? { replyToId: quoted.id } : {}),
            });
          }}
        />
      </div>
      {touchMenu
        ? (() => {
            const touched = messages.find(
              (message) => message.id === touchMenu.messageId,
            );
            return (
              <TouchMessageMenu
                anchor={touchMenu}
                canMarkUnread={false}
                canReply
                chips={touched?.reactions ?? []}
                copied={touched ? copiedId === touched.id : false}
                marked={false}
                onClose={() => setTouchMenu(null)}
                onCopy={() => {
                  if (touched) copy(touched.id, touched.text);
                }}
                onMarkUnread={() => undefined}
                onReact={(emoji) => {
                  if (touched) react.mutate({ messageId: touched.id, emoji });
                }}
                onReply={() => {
                  if (touched) replyToGroupMessage(touched);
                }}
                onSelectText={() => {
                  if (touched) selectGroupText(touched.id);
                }}
                pending={react.isPending}
              />
            );
          })()
        : null}
    </div>
  );
}

/**
 * The newest open question a Bot asked in this group, from an inbox read. Each Bot here asks from a
 * thread of its own, so it is found by the conversation, not by a thread.
 */
export function groupQuestion(
  inbox: ApprovalInboxData | undefined,
  channelId: string,
): WaitingQuestion | undefined {
  return inbox?.questions.find((question) => question.channelId === channelId);
}

/**
 * The band at the top of a Space while its Bots work (Figma Espaços 1, 208:395902): the face of the
 * first one with the typing dots, and who is working, in one quiet pill above the transcript.
 */
function SpaceWorkingBand({
  agents,
  channelId,
  working,
}: {
  agents: readonly { id: string; name: string }[];
  channelId: string;
  /** What the server says the Bots here are doing (#743): activity only for the turn's owner. */
  working: readonly SpaceWorkingBot[];
}) {
  const first = agents[0];
  if (!first) return null;
  const live = working.find((entry) => entry.agentId === first.id);
  const detail = live
    ? [
        live.activity,
        live.steps > 0
          ? live.steps === 1
            ? i18n.t("{{count}} step so far", { count: live.steps })
            : i18n.t("{{count}} steps so far", { count: live.steps })
          : null,
      ].filter(Boolean)
    : [];
  const label =
    agents.length === 1
      ? i18n.t("{{name}} is working", { name: first.name })
      : i18n.t("{{names}} are working", {
          names: new Intl.ListFormat(i18n.language, {
            style: "long",
            type: "conjunction",
          }).format(agents.map((agent) => agent.name)),
        });
  return (
    <div
      className="flex shrink-0 justify-center px-[12px] py-[10px] md:px-[20px]"
      data-slot="space-working"
      role="status"
    >
      <div className="flex h-[36px] min-w-0 max-w-[1120px] flex-1 items-center gap-[8px] rounded-full bg-(--bg-muted) pr-[6px] pl-[8px]">
        <ChannelAvatar
          participantIds={[first.id]}
          size={22}
          state="working"
          typing
        />
        <span className="shrink-0 truncate font-semibold text-(--text-strong) text-[13px] max-md:min-w-0 max-md:flex-1">
          {label}
        </span>
        <span className="min-w-0 flex-1 truncate text-(--text-muted) text-[13px] max-md:hidden">
          {detail.length > 0 ? `· ${detail.join(" · ")}` : null}
        </span>
        {live ? (
          <button
            className="flex h-[26px] shrink-0 items-center rounded-full border border-(--border-default) bg-(--bg-surface) px-[12px] font-medium text-(--text-strong) text-[12.5px] outline-none hover:bg-(--app-hover) focus-visible:ring-2 focus-visible:ring-ring"
            data-testid="space-working-see"
            onClick={() =>
              openSpaceWork({
                channelId,
                target: { agentId: first.id },
                agentId: first.id,
                agentName: first.name,
              })
            }
            type="button"
          >
            {i18n.t("See the work")}
          </button>
        ) : null}
      </div>
    </div>
  );
}

/** One attributed line: a person's bubble, and a Bot's named reply on the left. */
const GroupLine = memo(function GroupLine({
  message,
  name,
  title,
  mentionNames,
  remarkPlugins,
  answeredBy,
  mine,
  onCopy,
  onReact,
  onReply,
  onOpenMenu,
  copied,
  pending,
  channelId,
  briefTo,
}: {
  /** The Space, for the "See the work" chip (Figma Espaços 1). */
  channelId: string;
  /** The name of the Bot a handoff brief goes to (Figma Espaços 3). */
  briefTo?: string;
  message: GroupMessage;
  name: string;
  /** The Bot's cargo, beside its name. */
  title?: string;
  /** The Bots' names here, drawn in the brand colour after an @. */
  mentionNames: readonly string[];
  remarkPlugins: typeof replyRemarkPlugins;
  answeredBy?: string;
  mine: boolean;
  /** Copy this line's words (#474). */
  onCopy: (messageId: string, text: string) => void;
  /** Put or take back one emoji on this line (#474). */
  onReact: (messageId: string, emoji: string) => void;
  /** The pull and the menu's Reply (#487 v2). */
  onReply?: (message: GroupMessage) => void;
  /** The hold and the hidden "…" open the touch menu here (#487 v2). */
  onOpenMenu?: (
    messageId: string,
    text: string,
    rect: DOMRect,
    preview: ReactNode,
    align: "start" | "end",
  ) => (() => void) | undefined;
  /** This line was the last one copied, so the menu can say so (#474). */
  copied: boolean;
  /** A reaction on this line is in flight (#474 review). */
  pending: boolean;
}) {
  /*
   * A GROUP KEEPS ITS MESSAGE ACTIONS (#474 review). Rebuilding this file on top of the #473 band
   * dropped them; they are the same components a one-Bot conversation uses, because the gesture and
   * the picker are the same — what differs is where the words come from, which is why `message.text`
   * is what is copied here.
   *
   * There is no "mark unread" in a group: the pointer a person owns is their own conversation's, and
   * a group has no such per-member pointer. And nobody replies to their own line.
   */
  const handleCopy = () => onCopy(message.id, message.text);
  const handleReact = (emoji: string) => onReact(message.id, emoji);
  const handleReply = onReply ? () => onReply(message) : undefined;
  const controls = (
    <MessageActions
      align={mine ? "end" : "start"}
      chips={message.reactions ?? []}
      copied={copied}
      marked={false}
      mine={mine}
      onCopy={handleCopy}
      onOpenMenu={
        onOpenMenu
          ? (rect) =>
              onOpenMenu(
                message.id,
                message.text,
                rect,
                undefined,
                message.agentId === null && mine ? "end" : "start",
              )
          : undefined
      }
      onReact={handleReact}
      onReply={handleReply}
      pending={pending}
    />
  );
  if (
    message.agentId !== null &&
    (message.status === "running" || message.status === "queued") &&
    !message.text
  ) {
    /*
     * A BOT STILL WORKING HAS NO LINE YET (Figma Espaços 1). The band at the top of the Space says
     * who is working; the line appears with the finished answer.
     */
    return null;
  }
  const time = formatMessageTime(message.createdAt);
  const author = (
    <MessageHeader className="flex items-center gap-[6px] whitespace-nowrap leading-normal">
      <span className="font-semibold text-(--text-strong) text-[13.5px]">
        {name}
      </span>
      {title ? (
        <span className="min-w-0 truncate text-(--text-muted) text-[12px]">
          {title}
        </span>
      ) : null}
      {time ? (
        <span className="shrink-0 text-(--text-muted) text-[12px] tabular-nums">
          {time}
        </span>
      ) : null}
      {answeredBy ? (
        <span className="text-(--text-muted) text-[12px]">
          {` · answer from ${answeredBy}`}
        </span>
      ) : null}
    </MessageHeader>
  );
  if (message.agentId === null) {
    const align = mine ? "end" : "start";
    const bubble = (
      <Bubble
        align={align}
        className={mine ? "ml-auto" : undefined}
        variant={mine ? "muted" : "ghost"}
      >
        <BubbleContent
          className={cn(
            "text-(--text-strong) text-[14.5px] leading-[22px]",
            mine && "rounded-[18px] bg-(--bg-muted) px-[14px] py-[9px]",
          )}
        >
          <span className="whitespace-pre-wrap">
            {withSpaceMentions(message.text, mentionNames)}
          </span>
        </BubbleContent>
      </Bubble>
    );
    if (!mine)
      return (
        <MessageRow
          align="start"
          className="gap-[12px]"
          data-message-id={message.id}
        >
          <span
            aria-hidden
            className="flex size-[28px] shrink-0 items-center justify-center rounded-full bg-(--bg-muted) font-semibold text-(--text-default) text-[12px]"
          >
            {name.trim().charAt(0).toUpperCase()}
          </span>
          <MessageContent className="gap-[4px]">
            {author}
            <MessageSwipe
              enabled={Boolean(onReply)}
              messageId={message.id}
              onOpenMenu={(rect) =>
                onOpenMenu?.(message.id, message.text, rect, bubble, align)
              }
              onReply={() => handleReply?.()}
            >
              {bubble}
            </MessageSwipe>
            <MessageReactions
              groups={message.reactions ?? []}
              onToggle={handleReact}
            />
            {controls}
          </MessageContent>
        </MessageRow>
      );
    return (
      <MessageRow align={align} data-message-id={message.id}>
        <MessageContent className="items-end gap-[4px]">
          <MessageSwipe
            enabled={Boolean(onReply)}
            messageId={message.id}
            onOpenMenu={(rect) =>
              onOpenMenu?.(message.id, message.text, rect, bubble, align)
            }
            onReply={() => handleReply?.()}
          >
            {bubble}
          </MessageSwipe>
          {time ? (
            <span className="text-(--text-muted) text-[11.5px] tabular-nums">
              {time}
            </span>
          ) : null}
          <MessageReactions
            groups={message.reactions ?? []}
            onToggle={handleReact}
          />
          {controls}
        </MessageContent>
      </MessageRow>
    );
  }
  const waiting =
    message.status === "waiting"
      ? groupWaitingLineView({
          reason: message.reason,
          mine,
          botName: name,
          agentId: message.agentId,
        })
      : null;
  const failed =
    message.status === "failed"
      ? groupFailedLineView({
          text: message.text,
          declined: message.declined,
        })
      : null;
  return (
    <MessageRow
      align="start"
      className="gap-[12px]"
      data-message-id={message.id}
      data-speaker={message.agentId}
    >
      <div className="shrink-0">
        <ChannelAvatar participantIds={[message.agentId]} size={28} />
      </div>
      <MessageContent className="gap-[4px]">
        {author}
        {waiting ? (
          /*
           * Only the person whose turn it was can answer what the Bot is waiting on, on the Bot's
           * page. Everyone else reads why it waits, in words the server writes for them, and is
           * given nothing to do: the link would open a page with nothing of theirs to answer.
           */
          <p className="text-sm text-muted-foreground" role={waiting.role}>
            {waiting.text}
            {waiting.showOpenLink ? (
              <>
                {" "}
                <Link
                  className="underline"
                  params={{ agentId: message.agentId }}
                  to="/bots/$agentId"
                >
                  {waiting.linkLabel}
                </Link>
              </>
            ) : null}
          </p>
        ) : message.consent ? (
          // Only the person whose account it asked for can answer; everyone else sees the ask.
          mine ? (
            <TeamBotConsentCard
              botId={message.consent.botId}
              message={message.text}
              serverId={message.consent.serverId}
            />
          ) : (
            <p className="text-sm text-muted-foreground">
              Asked a teammate for permission to use their own{" "}
              {message.consent.serverId} account.
            </p>
          )
        ) : failed ? (
          <p
            className={
              failed.tone === "destructive"
                ? "text-sm text-destructive"
                : "text-sm text-muted-foreground"
            }
            role={failed.role}
          >
            {failed.text}
          </p>
        ) : (
          (() => {
            const bubble = (
              <Bubble
                align="start"
                aria-busy={message.status === "running"}
                variant="ghost"
                className="w-full"
              >
                <BubbleContent
                  className={cn(
                    "w-full text-(--text-default) text-[14.5px] leading-[22px]",
                    SPACE_MENTION_INS,
                  )}
                >
                  <Streamdown
                    components={markdownComponents}
                    plugins={markdownPlugins}
                    remarkPlugins={remarkPlugins}
                  >
                    {message.text}
                  </Streamdown>
                </BubbleContent>
              </Bubble>
            );
            return (
              <MessageSwipe
                enabled={Boolean(onReply)}
                messageId={message.id}
                onOpenMenu={(rect) =>
                  onOpenMenu?.(message.id, message.text, rect, bubble, "start")
                }
                onReply={() => handleReply?.()}
              >
                {bubble}
              </MessageSwipe>
            );
          })()
        )}
        {message.handoffBrief && !failed ? (
          <SpaceHandoffBrief
            brief={message.handoffBrief}
            toName={briefTo ?? i18n.t("Another agent")}
          />
        ) : null}
        {message.agentId && message.work && !failed ? (
          <SpaceWorkChip
            agentName={name}
            channelId={channelId}
            message={message}
          />
        ) : null}
        <MessageReactions
          groups={message.reactions ?? []}
          onToggle={handleReact}
        />
        {controls}
      </MessageContent>
    </MessageRow>
  );
});

/**
 * Whether a scrolled element is close enough to its end to count as reading the newest line.
 *
 * Exported so it can be checked without mounting anything.
 */
export function isNearBottom(
  element: { scrollTop: number; scrollHeight: number; clientHeight: number },
  threshold = 80,
): boolean {
  return (
    element.scrollHeight - element.scrollTop - element.clientHeight <= threshold
  );
}

/**
 * Whether the group chat moves to its newest line.
 *
 * Always on opening, and always for the person's own message: they just sent it and are looking for
 * it. A Bot's line only for a reader already at the bottom, so somebody reading an earlier answer
 * keeps their place.
 *
 * Exported so it can be checked without mounting anything.
 */
export function shouldFollowGroup({
  landed,
  atBottom,
  newestIsMine,
}: {
  landed: boolean;
  atBottom: boolean;
  newestIsMine: boolean;
}): boolean {
  return !landed || atBottom || newestIsMine;
}
