import { approvalDetails, approvalWords } from "@openbot/shared/tool-name";
import {
  IconDots,
  IconInfinity,
  IconMessageQuestion,
  IconMessages,
  IconX,
} from "@tabler/icons-react";
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Fragment, type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { ApprovalDetails } from "@/components/approvals/approval-details";
import { ApprovalMark } from "@/components/approvals/approval-mark";
import { PageRows } from "@/components/layout/page-shell";
import { BoardRow } from "@/components/needs-you/board-row";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupText,
  InputGroupTextarea,
} from "@/components/ui/input-group";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { LoadError } from "@/components/ui/load-state";
import { Separator } from "@/components/ui/separator";
import { Textarea } from "@/components/ui/textarea";
import { useBotNames } from "@/lib/agents/bot-names";
import { agentListQueryOptions } from "@/lib/agents/queries";
import {
  type ApprovalDecision,
  type ApprovalInboxData,
  answerPersonQuestionMutationOptions,
  approvalInboxOptions,
  decideApprovalMutationOptions,
  dismissPersonQuestionMutationOptions,
} from "@/lib/approvals";
import { approvalPresentation } from "@/lib/approvals/presentation";
import {
  alwaysAllowLabel,
  offersStandingAnswer,
} from "@/lib/approvals/standing";
import { channelListQueryOptions } from "@/lib/channels/queries";
import { relativeTime } from "@/lib/relative-time";
import { queryClient } from "@/query-client";

type WaitingQuestion = ApprovalInboxData["questions"][number];
type WaitingRequest = ApprovalInboxData["requests"][number];

/**
 * What waits on the person in the approval inbox, for one Bot or for all of them: the questions its
 * Bots asked, and the actions waiting on a decision. A question asked during a hand-off belongs to
 * the Bot whose conversation it is.
 */
function useWaiting(agentId: string | undefined) {
  const inbox = useQuery(approvalInboxOptions());
  const ours = (botId: string) => agentId === undefined || botId === agentId;
  return {
    error: inbox.error,
    /*
     * THE ERROR IS ONLY THE PANEL'S ANSWER WHEN THE PANEL HAS NOTHING (#628). A refetch that failed
     * over data already on screen used to replace the list with the failure sentence, hiding the
     * requests the person could still decide. Two flags, so the panel can say it quietly in that
     * case and reserve the error state for a read that brought nothing.
     */
    nothingLoaded: inbox.data === undefined,
    refetch: inbox.refetch,
    fetching: inbox.isFetching,
    questions: (inbox.data?.questions ?? []).filter((question) =>
      ours(question.conversationBotId ?? question.botId),
    ),
    pending: (inbox.data?.requests ?? []).filter(
      (request) => request.status === "pending" && ours(request.action.botId),
    ),
  };
}

/**
 * One request as the Home shows it (#628).
 *
 * THE HOME IS NOT THE BOARD. A row here is read in passing: a face, a short title, where and when,
 * and at most the one decision that does not need the whole card in front of the person. Anything
 * that sends, pays or deletes for good is only seen in the conversation, through "Ver".
 */
export type WaitingHomeEntry = {
  id: string;
  key: string;
  kind: "question" | "request";
  botId: string;
  botName: string;
  avatarSeed: string;
  avatarImageUrl?: string | null;
  /** What the row is about, in the person's words: the question itself, or the action. */
  title: string;
  /** Who, where and when, as one quiet line: "Pixel · ~/Projetos/site · há 2 min". */
  detail: string;
  /** The conversation "Ver" opens, when the roster can name it. */
  channelId?: string;
  /** The one decision the Home offers; absent for the kinds that are only seen in full. */
  choice?: Extract<ApprovalDecision, "allow_once" | "handled">;
  primaryLabel?: string;
  /** When it was asked, for the side panel's "Now" and "Earlier" (Figma 198:62394). */
  createdAt: string;
  /** The side panel's filter: an approval of an action, an access, or a question. */
  group: "approvals" | "access" | "questions";
  /** The panel's second line: why the request is here, in the policy's words. */
  note?: string;
  /** The request also offers "Always allow here", as the board's card does. */
  standing?: boolean;
  /** The person was handed the action to do themselves. */
  handOff?: boolean;
};

/** The action kinds the side panel files under "Approvals"; any other request is an access. */
const APPROVAL_KINDS = new Set([
  "deleting",
  "sending",
  "sharing",
  "publishing",
  "payments",
]);

/** How much of an argument a title carries before the row's own ellipsis takes over. */
const TITLE_WHAT = 48;

/** The first line of a value, cut once, so a command or subject never brings its newlines. */
function oneLine(text: string, limit = TITLE_WHAT): string {
  const line = text.split("\n")[0]?.trim() ?? "";
  return line.length > limit ? `${line.slice(0, limit - 1).trimEnd()}…` : line;
}

/**
 * The row's title with the object of the request in it (#628 r2).
 *
 * "Run a command" and "Send email" say the kind, not what is being allowed. The request already
 * carries the command and its folder, or the subject and who it goes to; those go in the sentence —
 * "Pixel wants to run git log in ~/Projetos/site", "Send email “October report” to the accountant" —
 * and only a request with none of them falls back to the action's own name. One line, cut with an
 * ellipsis; never an id, and never the rest of the arguments.
 */
export function requestTitle(
  action: WaitingRequest["action"],
  botName: string,
  t: (key: string, options?: Record<string, string | number>) => string,
): string {
  const presented = approvalPresentation(action);
  const details = approvalDetails(action.args, action);
  const value = (label: string) =>
    details.find((detail) => detail.label === label)?.value;
  const command = value("Command");
  if (command) {
    const folder = value("Folder");
    const short = oneLine(command);
    return folder
      ? t("{{bot}} wants to run {{command}} in {{folder}}", {
          bot: botName,
          command: short,
          folder: oneLine(folder, 40),
        })
      : t("{{bot}} wants to run {{command}}", {
          bot: botName,
          command: short,
        });
  }
  const subject = value("Subject");
  const to = value("To");
  if (subject && to)
    return t("{{action}} “{{subject}}” to {{to}}", {
      action: presented.action,
      subject: oneLine(subject),
      to: oneLine(to, 36),
    });
  if (subject)
    return t("{{action}} “{{subject}}”", {
      action: presented.action,
      subject: oneLine(subject),
    });
  if (to)
    return t("{{action}} to {{to}}", {
      action: presented.action,
      to: oneLine(to, 36),
    });
  return presented.action;
}

/**
 * The waiting list as the Home's rows, given the inbox and the roster.
 *
 * Pure, so the three-row rule, the order and the safe-decision rule can be tested without a browser:
 * questions first, then requests; one entry per pending request; no id in any text.
 */
export function waitingHomeEntries({
  questions,
  requests,
  agents,
  channels,
  t,
}: {
  questions: readonly WaitingQuestion[];
  requests: readonly WaitingRequest[];
  agents: readonly {
    id: string;
    name: string;
    avatarSeed?: string | null;
    avatarImageUrl?: string | null;
  }[];
  channels: readonly { id: string; threadId: string }[];
  t: (key: string, options?: Record<string, string | number>) => string;
}): WaitingHomeEntry[] {
  const agentOf = (id: string) => agents.find((agent) => agent.id === id);
  const channelOf = new Map<string, string>();
  for (const channel of channels) channelOf.set(channel.threadId, channel.id);

  const entries: WaitingHomeEntry[] = [];
  for (const question of questions) {
    const botId = question.conversationBotId ?? question.botId;
    const agent = agentOf(botId);
    const name = agent?.name ?? t("Your agent");
    entries.push({
      id: question.id,
      key: `question-${question.id}`,
      kind: "question",
      botId,
      botName: name,
      avatarSeed: agent?.avatarSeed || botId,
      avatarImageUrl: agent?.avatarImageUrl,
      title: question.question,
      detail: [
        t("{{name}} asks", { name }),
        relativeTime(question.createdAt),
      ].join(" · "),
      ...(question.channelId ? { channelId: question.channelId } : {}),
      primaryLabel: t("Answer"),
      createdAt: question.createdAt,
      group: "questions",
    });
  }
  for (const request of requests) {
    const agent = agentOf(request.action.botId);
    const name = agent?.name ?? t("Your agent");
    const presented = approvalPresentation(request.action);
    const words = approvalWords(request.action);
    const handOff = request.action.policy?.behaviour === "hand_off";
    const kind = request.action.policy?.kind;
    /*
     * SENDING, PAYING AND DELETING END UP IN THE CONVERSATION (#628). A button that does one of
     * those from a collapsed row is a decision taken without the card that says what it acts on;
     * the row keeps "Ver", and the conversation keeps the decision.
     */
    const seenWhole =
      kind === "deleting" || kind === "sending" || kind === "payments";
    const where = presented.app || words.place;
    /*
     * THE LINE UNDER NAMES WHY, WHEN THE REQUEST SAYS WHY (#628 r2). "Computer" under a title that
     * already says the folder is a second word for the same fact; the policy's own reason is what
     * the person needs to decide — "Fora da pasta liberada", "Relatório mensal".
     */
    const reason = request.action.policy?.reason;
    const channelId = channelOf.get(request.action.threadId);
    entries.push({
      id: request.id,
      key: `request-${request.id}`,
      kind: "request",
      botId: request.action.botId,
      botName: name,
      avatarSeed: agent?.avatarSeed || request.action.botId,
      avatarImageUrl: agent?.avatarImageUrl,
      title: requestTitle(request.action, name, t),
      detail: [
        name,
        handOff ? t("Handed to you") : reason ? t(reason) : where,
        relativeTime(request.createdAt),
      ]
        .filter(Boolean)
        .join(" · "),
      ...(channelId ? { channelId } : {}),
      createdAt: request.createdAt,
      group: kind && APPROVAL_KINDS.has(kind) ? "approvals" : "access",
      ...(reason ? { note: t(reason) } : where ? { note: where } : {}),
      ...(handOff ? { handOff: true } : {}),
      ...(!handOff && !seenWhole && offersStandingAnswer(request.action)
        ? { standing: true }
        : {}),
      ...(handOff
        ? { choice: "handled" as const, primaryLabel: t("I did it myself") }
        : seenWhole
          ? {}
          : { choice: "allow_once" as const, primaryLabel: t("Allow") }),
    });
  }
  return entries;
}

/**
 * The waiting list reduced to what the Home can say in three rows.
 *
 * Questions first, as the board orders them. The face is the Bot's real one, the title is the
 * question or the action, and the detail carries who and where and when — never a Bot id, an actor
 * id, a grant, a raw command or the tool's name (#628).
 */
export function useWaitingHome(agentId?: string) {
  const waiting = useWaiting(agentId);
  const { t } = useTranslation();
  const agents = useQuery(agentListQueryOptions());
  const channels = useInfiniteQuery(channelListQueryOptions());
  return {
    ...waiting,
    entries: waitingHomeEntries({
      questions: waiting.questions,
      requests: waiting.pending,
      agents: agents.data ?? [],
      channels: channels.data ?? [],
      t: (key, options) => String(t(key, options as never)),
    }),
  };
}

/**
 * One row of the Home's "Waiting for you" (#628): face, title, who/where/when, Ver and — when it is
 * safe from here — the one decision. No arrows into technical detail, no raw command, no ids.
 */
export function WaitingHomeRow({ entry }: { entry: WaitingHomeEntry }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const decision = useMutation(decideApprovalMutationOptions(queryClient));
  const openConversation = () => {
    if (entry.channelId)
      void navigate({
        to: "/channel/$channelId",
        params: { channelId: entry.channelId },
      });
    else void navigate({ to: "/tasks/board" });
  };
  const decide = () => {
    if (!entry.choice) return;
    decision.mutate({ id: entry.id, choice: entry.choice });
  };
  return (
    <div
      // Figma Início v2 (198:55023): 16 by 12, a hairline above each row, 28 px face.
      className="flex min-w-0 flex-col gap-1 border-border border-t px-4 py-3 sm:flex-row sm:items-center sm:gap-3"
      data-testid={`home-waiting-${entry.kind}`}
    >
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <AbstractAvatar
          imageUrl={entry.avatarImageUrl}
          name={entry.botName}
          seed={entry.avatarSeed}
          size={28}
          {...(entry.kind === "question" ? { state: "waiting" as const } : {})}
        />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          {/* A phone gives the title two lines rather than cutting it for the buttons (#628). */}
          <p className="line-clamp-2 font-medium text-[14px] text-(--text-strong) leading-5 sm:truncate">
            {entry.title}
          </p>
          <p className="truncate text-[12px] leading-4 text-muted-foreground">
            {entry.detail}
          </p>
          {decision.error ? (
            <p className="text-destructive text-xs" role="alert">
              {decision.error.message}
            </p>
          ) : null}
        </div>
      </div>
      <div className="flex shrink-0 items-center justify-end gap-3 pl-10 sm:pl-0">
        <Button onClick={openConversation} size="sm" variant="ghost">
          {t("See")}
        </Button>
        {entry.primaryLabel ? (
          <Button
            disabled={decision.isPending}
            onClick={entry.kind === "question" ? openConversation : decide}
            size="sm"
          >
            {entry.primaryLabel}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

/** A question a Bot asked mid-run, answered on the row's own footer line. */
function QuestionRow({
  question,
  botName,
}: {
  question: WaitingQuestion;
  botName: string;
}) {
  const [text, setText] = useState("");
  const { t } = useTranslation();
  const answer = useMutation(answerPersonQuestionMutationOptions(queryClient));
  return (
    <Item size="sm">
      <ItemMedia variant="icon">
        <IconMessageQuestion />
      </ItemMedia>
      <ItemContent>
        <ItemTitle className="line-clamp-none">
          {t("{{name}} asks: {{question}}", {
            name: botName,
            question: question.question,
          })}
        </ItemTitle>
        {question.why ? (
          <ItemDescription className="line-clamp-none">
            {question.why}
          </ItemDescription>
        ) : null}
      </ItemContent>
      {/* In from the edge by the icon and its gap, so the answer lines up with the question. */}
      <ItemFooter className="flex-col items-start pl-11">
        <Textarea
          aria-label={t("Your answer")}
          onChange={(event) => setText(event.target.value)}
          placeholder={t("Your answer")}
          value={text}
        />
        <Button
          disabled={answer.isPending || !text.trim()}
          onClick={() => answer.mutate({ id: question.id, response: text })}
          size="sm"
        >
          {answer.isPending ? t("Sending…") : t("Send answer")}
        </Button>
        {answer.error ? (
          <p role="alert" className="text-sm text-destructive">
            {answer.error.message}
          </p>
        ) : null}
      </ItemFooter>
    </Item>
  );
}

/**
 * An action waiting on a decision, decided on the row's own footer line, in from the edge by the
 * icon and its gap so the buttons line up with the text, as a task's and an item's do beside it.
 */
function RequestRow({
  request,
  botName,
}: {
  request: WaitingRequest;
  botName: string;
}) {
  const { t } = useTranslation();
  const decision = useMutation(decideApprovalMutationOptions(queryClient));
  const words = approvalWords(request.action);
  const presented = approvalPresentation(request.action);
  const sentenceAction = presented.app
    ? presented.action.charAt(0).toLowerCase() + presented.action.slice(1)
    : words.action;
  return (
    <Item className="border-(--approval-border)" size="sm">
      <ItemMedia className="ring-(--approval-border)" variant="icon">
        <ApprovalMark named={presented.named} />
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle className="line-clamp-none break-words">
          {t("{{bot}} wants to {{action}}", {
            bot: botName,
            action: sentenceAction,
          })}
        </ItemTitle>
        <ItemDescription className="line-clamp-none break-words">
          {presented.app || words.place}
        </ItemDescription>
        {request.action.policy ? (
          <p className="text-sm">
            {request.action.policy.behaviour === "hand_off"
              ? t("Handed to you: ")
              : ""}
            {t(request.action.policy.reason)}
          </p>
        ) : null}
        <ApprovalDetails action={request.action} className="mt-1" />
      </ItemContent>
      {request.action.policy?.behaviour === "hand_off" ? (
        <ItemFooter className="flex-wrap justify-start pl-11">
          <Button
            disabled={decision.isPending}
            onClick={() =>
              decision.mutate({ id: request.id, choice: "handled" })
            }
            size="sm"
          >
            {t("I did it myself")}
          </Button>
          <Button
            disabled={decision.isPending}
            onClick={() => decision.mutate({ id: request.id, choice: "deny" })}
            size="sm"
            variant="outline"
          >
            {t("Don't do it")}
          </Button>
        </ItemFooter>
      ) : (
        <ItemFooter className="flex-wrap justify-start pl-11">
          <Button
            disabled={decision.isPending}
            onClick={() =>
              decision.mutate({
                id: request.id,
                choice: "allow_once",
              })
            }
            size="sm"
          >
            {t("Allow once")}
          </Button>
          {offersStandingAnswer(request.action) ? (
            <>
              <Button
                disabled={decision.isPending}
                onClick={() =>
                  decision.mutate({
                    id: request.id,
                    choice: "allow_conversation",
                  })
                }
                size="sm"
                variant="outline"
              >
                {t("Allow for this conversation")}
              </Button>
              <Button
                className="max-w-full"
                disabled={decision.isPending}
                onClick={() =>
                  decision.mutate({
                    id: request.id,
                    choice: "allow_always",
                  })
                }
                size="sm"
                variant="outline"
              >
                <span className="truncate">
                  {alwaysAllowLabel(botName, (key, options) =>
                    String(t(key, options as never)),
                  )}
                </span>
              </Button>
            </>
          ) : null}
          <Button
            disabled={decision.isPending}
            onClick={() => decision.mutate({ id: request.id, choice: "deny" })}
            size="sm"
            variant="outline"
          >
            {t("Deny")}
          </Button>
        </ItemFooter>
      )}
      {decision.error ? (
        <p role="alert" className="basis-full pl-11 text-sm text-destructive">
          {decision.error.message}
        </p>
      ) : null}
    </Item>
  );
}

/**
 * The waiting questions and actions under each Bot's header on the Needs you board, questions first,
 * each with when it was asked so the header can say how long it has waited.
 */
export function useWaitingByBot(agentId: string | undefined) {
  const waiting = useWaiting(agentId);
  const byBot = new Map<string, { rows: ReactNode[]; times: string[] }>();
  const add = (botId: string, row: ReactNode, at: string) => {
    const group = byBot.get(botId) ?? { rows: [], times: [] };
    group.rows.push(row);
    group.times.push(at);
    byBot.set(botId, group);
  };
  for (const question of waiting.questions)
    add(
      question.conversationBotId ?? question.botId,
      <QuestionBoardRow key={`question-${question.id}`} question={question} />,
      question.createdAt,
    );
  for (const request of waiting.pending)
    add(
      request.action.botId,
      <RequestBoardRow key={`request-${request.id}`} request={request} />,
      request.createdAt,
    );
  return {
    error: waiting.error,
    refetch: waiting.refetch,
    fetching: waiting.fetching,
    byBot,
  };
}

/**
 * A question on the board: one line, and Answer (or a click on it) opens a dialog with the whole
 * question, why the Bot stopped, and the box to answer in. A question can run to a paragraph, and a
 * dialog gives it room without stretching the list.
 */
/**
 * A question, answered in the conversation it was asked in: Answer and the row itself open it, where
 * the question waits above the composer. A question with no conversation on record is answered in a
 * dialog instead.
 */
function QuestionBoardRow({ question }: { question: WaitingQuestion }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [answering, setAnswering] = useState(false);
  const { channelId } = question;
  const open = () =>
    channelId
      ? navigate({ to: "/channel/$channelId", params: { channelId } })
      : setAnswering(true);
  const dismiss = useMutation(
    dismissPersonQuestionMutationOptions(queryClient),
  );
  return (
    <>
      <BoardRow
        actions={
          <>
            <Button onClick={open} size="sm">
              {t("Answer")}
            </Button>
            {/* Put it down unanswered: the Bot is not resumed, and nothing is sent to it. */}
            <Button
              aria-label={t("Dismiss {{question}}", {
                question: question.question,
              })}
              disabled={dismiss.isPending}
              onClick={() => dismiss.mutate({ id: question.id })}
              size="icon-sm"
              variant="ghost"
            >
              <IconX />
            </Button>
          </>
        }
        detail={question.why}
        icon={<IconMessageQuestion />}
        meta={[
          dismiss.error ? (
            <span className="text-destructive" key="error" role="alert">
              {dismiss.error.message}
            </span>
          ) : null,
        ]}
        onSelect={open}
        title={question.question}
        waiting
      />
      <AnswerDialog
        onOpenChange={setAnswering}
        open={answering}
        question={question}
      />
    </>
  );
}

/** Whether the send shortcut is ⌘ or Ctrl, as the person's keyboard says it. */
const MAC =
  typeof navigator !== "undefined" &&
  /Mac|iPhone|iPad/.test(navigator.platform);

/**
 * Answering a Bot's question, laid out as a reply: who asked and when, the question itself as the
 * heading with the Bot's reason under it, and one box to answer in with Send in its corner. ⌘↵ or
 * Ctrl↵ sends; Escape or the close button puts it away with nothing sent.
 */
function AnswerDialog({
  question,
  open,
  onOpenChange,
}: {
  question: WaitingQuestion;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState("");
  const answer = useMutation(answerPersonQuestionMutationOptions(queryClient));
  const agents = useQuery(agentListQueryOptions());
  const asker = question.conversationBotId ?? question.botId;
  const bot = agents.data?.find((agent) => agent.id === asker);
  const name = bot?.name ?? t("Your agent");
  const ready = text.trim().length > 0 && !answer.isPending;
  const send = () => {
    if (!ready) return;
    answer.mutate(
      { id: question.id, response: text },
      { onSuccess: () => onOpenChange(false) },
    );
  };
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="gap-5 sm:max-w-xl">
        <DialogHeader className="gap-3">
          <div className="flex items-center gap-2 text-muted-foreground text-xs">
            <AbstractAvatar
              imageUrl={bot?.avatarImageUrl}
              name={name}
              seed={bot?.avatarSeed || asker}
              size={20}
            />
            <span className="font-medium text-foreground">{name}</span>
            <span aria-hidden>·</span>
            <span>
              {t("asked {{when}}", { when: relativeTime(question.createdAt) })}
            </span>
          </div>
          <DialogTitle className="whitespace-pre-wrap font-medium text-base leading-snug">
            {question.question}
          </DialogTitle>
          {question.why ? (
            <DialogDescription className="whitespace-pre-wrap">
              {question.why}
            </DialogDescription>
          ) : (
            <DialogDescription className="sr-only">
              {t("{{name}} stopped until you answer.", { name })}
            </DialogDescription>
          )}
        </DialogHeader>
        <InputGroup>
          <InputGroupTextarea
            aria-label={t("Your answer")}
            autoFocus
            className="min-h-28"
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                send();
              }
            }}
            placeholder={t("Reply to {{name}}", { name })}
            value={text}
          />
          <InputGroupAddon align="block-end">
            {answer.error ? (
              <InputGroupText className="text-destructive text-xs" role="alert">
                {answer.error.message}
              </InputGroupText>
            ) : (
              <InputGroupText className="gap-1 font-normal text-xs">
                {/* Keys drawn as the Settings shortcuts are, so the glyphs sit centred on the row. */}
                {[MAC ? "⌘" : "Ctrl", "↵"].map((key) => (
                  <kbd
                    className="inline-flex h-5 min-w-5 items-center justify-center rounded-md border bg-muted px-1 font-sans text-[11px] text-muted-foreground leading-none"
                    key={key}
                  >
                    {key}
                  </kbd>
                ))}
                <span className="ml-0.5">{t("to send")}</span>
              </InputGroupText>
            )}
            <InputGroupButton
              className="ml-auto"
              disabled={!ready}
              onClick={send}
              size="sm"
              variant="default"
            >
              {answer.isPending ? t("Sending…") : t("Send answer")}
            </InputGroupButton>
          </InputGroupAddon>
        </InputGroup>
      </DialogContent>
    </Dialog>
  );
}

/**
 * An action on the board: what it wants to do and where, with Deny and Allow on the right, and
 * Allow for this conversation and Always allow here in the menu. Where it acts and what it would send are always on screen, whole:
 * nobody allows something they were not shown.
 */
function RequestBoardRow({ request }: { request: WaitingRequest }) {
  const { t } = useTranslation();
  const botNames = useBotNames();
  const decision = useMutation(decideApprovalMutationOptions(queryClient));
  const words = approvalWords(request.action);
  const presented = approvalPresentation(request.action);
  const actionTitle = presented.app
    ? presented.title
    : words.action.charAt(0).toUpperCase() + words.action.slice(1);
  const handOff = request.action.policy?.behaviour === "hand_off";
  const decide = (choice: ApprovalDecision) =>
    decision.mutate({ id: request.id, choice });
  return (
    <BoardRow
      actions={
        handOff ? (
          <>
            <Button
              disabled={decision.isPending}
              onClick={() => decide("deny")}
              size="sm"
              variant="outline"
            >
              {t("Don't do it")}
            </Button>
            <Button
              disabled={decision.isPending}
              onClick={() => decide("handled")}
              size="sm"
            >
              {t("I did it myself")}
            </Button>
          </>
        ) : (
          <>
            <Button
              disabled={decision.isPending}
              onClick={() => decide("deny")}
              size="sm"
              variant="outline"
            >
              {t("Deny")}
            </Button>
            <Button
              disabled={decision.isPending}
              onClick={() => decide("allow_once")}
              size="sm"
            >
              {t("Allow")}
            </Button>
            {offersStandingAnswer(request.action) ? (
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button
                      aria-label={t("More for {{action}}", {
                        action: presented.action,
                      })}
                      size="icon-sm"
                      variant="ghost"
                    />
                  }
                >
                  <IconDots />
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="end"
                  className="w-auto min-w-56 max-w-80"
                >
                  <DropdownMenuItem
                    className="whitespace-nowrap text-foreground"
                    disabled={decision.isPending}
                    onClick={() => decide("allow_conversation")}
                  >
                    <IconMessages aria-hidden="true" />
                    {t("Allow for this conversation")}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    className="min-w-0 text-foreground"
                    disabled={decision.isPending}
                    onClick={() => decide("allow_always")}
                    title={t("in any conversation; other agents still ask")}
                  >
                    <IconInfinity aria-hidden="true" className="shrink-0" />
                    <span className="truncate">
                      {alwaysAllowLabel(
                        botNames(request.action.botId),
                        (key, options) => String(t(key, options as never)),
                      )}
                    </span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
          </>
        )
      }
      detail={presented.app ? undefined : words.place}
      icon={<ApprovalMark named={presented.named} />}
      meta={[
        request.action.policy ? (
          <span key="why">
            {handOff ? t("Handed to you: ") : ""}
            {t(request.action.policy.reason)}
          </span>
        ) : null,
        decision.error ? (
          <span className="text-destructive" key="error" role="alert">
            {decision.error.message}
          </span>
        ) : null,
      ]}
      more={<ApprovalDetails action={request.action} />}
      open
      title={actionTitle}
      waiting
      wholeDetail
    />
  );
}

/** The waiting questions and actions as rows, questions first, for a card that may hold more. */
export function useWaitingRows(agentId: string | undefined) {
  const waiting = useWaiting(agentId);
  const botName = useBotNames();
  return {
    error: waiting.error,
    refetch: waiting.refetch,
    fetching: waiting.fetching,
    rows: [
      ...waiting.questions.map((question) => (
        <QuestionRow
          botName={botName(question.botId)}
          key={`question-${question.id}`}
          question={question}
        />
      )),
      ...waiting.pending.map((request) => (
        <RequestRow
          botName={botName(request.action.botId)}
          key={`request-${request.id}`}
          request={request}
        />
      )),
    ],
  };
}

/**
 * Questions and actions waiting on the person, one row each, decided where it is shown: the answer
 * box and the decision buttons sit on the row's own footer line. Given a Bot, only that Bot's. The
 * same requests the conversation draws inline, so a decision made in either place is the one
 * decision.
 */
export function WaitingForYou({ agentId }: { agentId?: string }) {
  const { error, refetch, fetching, rows } = useWaitingRows(agentId);
  return (
    <>
      {error ? (
        <LoadError
          className="mt-4"
          message={error.message}
          onRetry={() => void refetch()}
          retrying={fetching}
        />
      ) : null}
      {rows.length > 0 ? (
        <PageRows>
          {rows.map((row, index) => (
            <Fragment key={row.key}>
              {index > 0 ? <Separator /> : null}
              {row}
            </Fragment>
          ))}
        </PageRows>
      ) : null}
    </>
  );
}
