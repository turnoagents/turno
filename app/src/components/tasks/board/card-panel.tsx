import {
  IconArchive,
  IconCheck,
  IconChevronDown,
  IconChevronLeft,
  IconChevronUp,
  IconDots,
  IconLink,
  IconMessage,
  IconPencil,
  IconPlus,
  IconSend,
  IconTrash,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  type ReactNode,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { DetailPanel, PANEL_WIDTH } from "@/components/layout/detail-panel";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { LoadError, LoadingRows } from "@/components/ui/load-state";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast";
import {
  type Assignee,
  type BoardCard,
  canStart,
  STATUS_NAME,
  updateCardMutationOptions,
} from "@/lib/board/cards";
import {
  addBoardCommentMutationOptions,
  approveBoardItemMutationOptions,
  boardDeliveriesQueryOptions,
  boardStage2Keys,
  boardSubtasksQueryOptions,
  boardTimelineQueryOptions,
  requestBoardChangesMutationOptions,
} from "@/lib/board/stage2";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";
import { AssigneeAvatar } from "./assignee-avatar";
import { StatusIcon } from "./board-icons";
import { CardEvent, CardFile } from "./card-activity";
import { CardOverview } from "./card-overview";
import { PrivateBadge, showsPrivateLabel } from "./private-badge";
import { reportMoveError } from "./report";

/** How often the plan and the story are read again while the agent is at work. */
const WORKING_REFRESH_MS = 5_000;

type Tab = "overview" | "activity" | "deliveries";

type PanelActions = {
  onArchive: (card: BoardCard) => void;
  onDelete: (card: BoardCard) => void;
  /** Puts the agent that has the card to work on it, and makes the task that follows. */
  onStart: () => void;
  onStep: (direction: -1 | 1) => void;
};

/**
 * One card beside the board (a full screen on a phone), as Figma 143:45307, 143:46370 and 143:41588
 * draw it: what it waits for at the top, then the overview, its story and what the agent delivered.
 * The board keeps its place on the left, and each field saves when it changes.
 */
export function CardPanel({
  card,
  position,
  total,
  assignees,
  workspace,
  onClose,
  children,
  ...actions
}: {
  card: BoardCard | null;
  /** Solo or company; the "Private" label only means something in a company. */
  workspace: "solo" | "company" | undefined;
  /** 1-based place among the cards on view, and how many there are. */
  position: number;
  total: number;
  assignees: Assignee[];
  onClose: () => void;
  /** The board the panel stands beside. */
  children: ReactNode;
} & PanelActions) {
  const { t } = useTranslation();
  const body = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(PANEL_WIDTH);
  // The header keeps the card's name while the column slides shut.
  const last = useRef(card);
  if (card) last.current = card;
  const named = card ?? last.current;
  const copy = () => {
    if (!card) return;
    const link = `${location.origin}/tasks/board?card=${encodeURIComponent(card.id)}`;
    if (!navigator.clipboard?.writeText) {
      toast.add({ title: t("Couldn't copy link."), type: "error" });
      return;
    }
    void navigator.clipboard
      .writeText(link)
      .then(() => toast.add({ title: t("Link copied"), type: "success" }))
      .catch(() =>
        toast.add({ title: t("Couldn't copy link."), type: "error" }),
      );
  };
  const [estimating, setEstimating] = useState<string | null>(null);
  const menuItems = card ? (
    <>
      {card.estimate === null && estimating !== card.id ? (
        <DropdownMenuItem onClick={() => setEstimating(card.id)}>
          <IconPlus />
          {t("Add an estimate")}
        </DropdownMenuItem>
      ) : null}
      <DropdownMenuItem onClick={() => actions.onArchive(card)}>
        <IconArchive />
        {t("Archive")}
      </DropdownMenuItem>
      {card.taskId === null ? (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onClick={() => actions.onDelete(card)}
            variant="destructive"
          >
            <IconTrash />
            {t("Delete")}
          </DropdownMenuItem>
        </>
      ) : null}
    </>
  ) : null;
  return (
    <DetailPanel
      actions={
        <div className="flex items-center gap-1">
          <Button
            aria-label={t("Previous task")}
            disabled={position <= 1}
            onClick={() => actions.onStep(-1)}
            size="icon-sm"
            variant="ghost"
          >
            <IconChevronUp />
          </Button>
          <Button
            aria-label={t("Next task")}
            disabled={position >= total}
            onClick={() => actions.onStep(1)}
            size="icon-sm"
            variant="ghost"
          >
            <IconChevronDown />
          </Button>
          <Button
            aria-label={t("Copy link")}
            onClick={copy}
            size="icon-sm"
            variant="ghost"
          >
            <IconLink />
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  aria-label={t("More actions")}
                  size="icon-sm"
                  variant="ghost"
                />
              }
            >
              <IconDots />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-48">
              {menuItems}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      }
      detail={
        card ? (
          <CardDetail
            assignees={assignees}
            card={card}
            estimating={estimating === card.id}
            focusRef={body}
            key={card.id}
            onClose={onClose}
            onStart={actions.onStart}
            phoneHeader={
              <div className="flex h-14 shrink-0 items-center gap-2 px-4 sm:hidden">
                <Button
                  aria-label={t("Back")}
                  className="size-11 shrink-0 rounded-full"
                  onClick={onClose}
                  size="icon"
                  variant="secondary"
                >
                  <IconChevronLeft className="size-5" />
                </Button>
                <span className="flex h-11 min-w-0 flex-1 items-center gap-2 rounded-full bg-secondary px-4">
                  <StatusIcon className="size-[15px]" status={card.status} />
                  <span className="shrink-0 font-semibold text-(--text-strong) text-sm tabular-nums">
                    {card.code}
                  </span>
                  <span className="truncate text-(--text-muted) text-[13px]">
                    {t(STATUS_NAME[card.status])}
                  </span>
                </span>
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={
                      <Button
                        aria-label={t("More actions")}
                        className="size-11 shrink-0 rounded-full"
                        size="icon"
                        variant="secondary"
                      />
                    }
                  >
                    <IconDots className="size-5" />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="min-w-52">
                    <DropdownMenuItem
                      disabled={position <= 1}
                      onClick={() => actions.onStep(-1)}
                    >
                      <IconChevronUp />
                      {t("Previous task")}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      disabled={position >= total}
                      onClick={() => actions.onStep(1)}
                    >
                      <IconChevronDown />
                      {t("Next task")}
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={copy}>
                      <IconLink />
                      {t("Copy link")}
                    </DropdownMenuItem>
                    {menuItems}
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            }
            workspace={workspace}
          />
        ) : undefined
      }
      detailScroll={false}
      detailWidth={width}
      hideHeaderOnMobile
      initialFocus={body}
      maxDetailWidth={720}
      minDetailWidth={360}
      onClose={onClose}
      onDetailWidthChange={setWidth}
      open={card !== null}
      resizeLabel={t("Resize the task column")}
      splitCards
      title={
        named ? (
          <>
            <StatusIcon
              className="size-[15px] shrink-0"
              status={named.status}
            />
            <span className="truncate font-medium text-(--text-muted) text-[13px] tabular-nums">
              {named.code}
            </span>
          </>
        ) : undefined
      }
    >
      {children}
    </DetailPanel>
  );
}

/** What the card waits for, in one strip under its name: the only colour in the column. */
function Notice({
  children,
  face,
  text,
  tone,
  working = false,
}: {
  children?: ReactNode;
  face: Assignee;
  text: string;
  tone: "brand" | "warning" | "danger" | "neutral";
  working?: boolean;
}) {
  return (
    <div
      className={cn(
        "flex min-h-11 items-center gap-2 rounded-[10px] py-2 pr-2 pl-3 font-medium text-[13px] leading-[17px]",
        tone === "brand" && "bg-(--bg-selected) text-(--text-brand)",
        tone === "warning" && "bg-(--tint-warning) text-(--text-strong)",
        tone === "danger" && "bg-(--tint-danger) text-(--text-danger)",
        tone === "neutral" && "bg-(--bg-muted) text-(--text-default)",
      )}
      data-panel-state={
        tone === "brand"
          ? "working"
          : tone === "danger"
            ? "failed"
            : tone === "warning"
              ? "waiting"
              : "ready"
      }
      role="status"
    >
      <span className="shrink-0">
        <AssigneeAvatar assignee={face} size={22} />
      </span>
      {working ? (
        <span aria-hidden="true" className="flex shrink-0 gap-[3px]">
          <span className="size-1 rounded-full bg-current" />
          <span className="size-1 rounded-full bg-current opacity-70" />
          <span className="size-1 rounded-full bg-current opacity-40" />
        </span>
      ) : null}
      <span className="min-w-0 flex-1 text-pretty">{text}</span>
      {children}
    </div>
  );
}

function CardDetail({
  assignees,
  card,
  estimating,
  focusRef,
  onClose,
  onStart,
  phoneHeader,
  workspace,
}: {
  assignees: Assignee[];
  card: BoardCard;
  estimating: boolean;
  focusRef: RefObject<HTMLDivElement | null>;
  onClose: () => void;
  onStart: () => void;
  phoneHeader: ReactNode;
  workspace: "solo" | "company" | undefined;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const agent = card.assignee?.kind === "agent" ? card.assignee : null;
  const waitsReview = card.status === "in_review" && agent !== null;
  const working = card.taskStatus === "working";
  const [tab, setTab] = useState<Tab>(waitsReview ? "activity" : "overview");
  const refetchInterval = working ? WORKING_REFRESH_MS : false;
  const timeline = useQuery({
    ...boardTimelineQueryOptions(card.id),
    refetchInterval,
  });
  const deliveries = useQuery({
    ...boardDeliveriesQueryOptions(card.id),
    enabled: card.taskId !== null,
  });
  const subtasks = useQuery({
    ...boardSubtasksQueryOptions(card.id),
    enabled: card.taskId !== null,
    refetchInterval,
  });
  const approve = useMutation(approveBoardItemMutationOptions(queryClient));
  const comment = useMutation(addBoardCommentMutationOptions(queryClient));
  const askChanges = useMutation(
    requestBoardChangesMutationOptions(queryClient),
  );
  const [draft, setDraft] = useState("");
  const field = useRef<HTMLTextAreaElement>(null);
  const canAsk =
    timeline.data?.canAskAgent === true &&
    card.status === "in_review" &&
    agent !== null &&
    !working;

  // The board hears that the card changed; its story, plan and files are then read again.
  const version = `${card.updatedAt}|${card.status}|${card.taskStatus ?? ""}`;
  const seen = useRef(version);
  useEffect(() => {
    if (seen.current === version) return;
    seen.current = version;
    void queryClient.invalidateQueries({
      queryKey: boardStage2Keys.activityAll(card.id),
    });
    void queryClient.invalidateQueries({
      queryKey: boardStage2Keys.subtasks(card.id),
    });
    void queryClient.invalidateQueries({
      queryKey: boardStage2Keys.deliveries(card.id),
    });
  }, [card.id, version]);

  const channelId = deliveries.data?.channelId ?? null;
  const openConversation = (file?: string) => {
    if (!channelId) return;
    void navigate({
      to: "/channel/$channelId",
      params: { channelId },
      ...(file ? { search: { file } } : {}),
    } as never);
  };
  const conversationButton = channelId ? (
    <Button
      className="h-7 shrink-0 gap-1.5 border-transparent bg-card pr-3 pl-[11px] font-medium text-(--text-strong) text-[12.5px] shadow-none max-sm:h-10 [&_svg]:size-3.5"
      onClick={() => openConversation()}
      size="sm"
      variant="outline"
    >
      <IconMessage />
      {t("Open conversation")}
    </Button>
  ) : null;
  const sending = comment.isPending || askChanges.isPending;
  const send = () => {
    const text = draft.trim();
    if (!text || sending) return;
    const done = {
      onError: reportMoveError,
      onSuccess: () => {
        setDraft("");
        setTab("activity");
      },
    };
    if (canAsk) askChanges.mutate({ id: card.id, text }, done);
    else comment.mutate({ id: card.id, bodyMd: text }, done);
  };

  const events = timeline.data?.events ?? [];
  const files = deliveries.data?.deliveries ?? [];
  const tabs: { id: Tab; label: string; count?: number }[] = [
    { id: "overview", label: t("Overview") },
    {
      id: "activity",
      label: t("Activity"),
      ...(timeline.data ? { count: events.length } : {}),
    },
    {
      id: "deliveries",
      label: t("Deliveries"),
      ...(deliveries.data ? { count: files.length } : {}),
    },
  ];
  // The story ends at its latest line, so that is where it opens.
  const scroller = useRef<HTMLDivElement>(null);
  const count = events.length;
  useEffect(() => {
    if (tab !== "activity" || count === 0 || !scroller.current) return;
    scroller.current.scrollTop = scroller.current.scrollHeight;
  }, [tab, count]);

  const notice =
    card.taskStatus === "working" && agent ? (
      <Notice
        face={agent}
        text={t("{{name}} is working on this", { name: agent.name })}
        tone="brand"
        working
      >
        {conversationButton}
      </Notice>
    ) : card.taskStatus === "needs_input" && agent ? (
      <Notice
        face={agent}
        text={t("{{name}} is waiting for you", { name: agent.name })}
        tone="warning"
      >
        {conversationButton}
      </Notice>
    ) : card.taskStatus === "failed" && agent ? (
      <Notice
        face={agent}
        text={t("{{name}} didn't finish", { name: agent.name })}
        tone="danger"
      >
        {conversationButton}
      </Notice>
    ) : waitsReview && agent ? (
      <div
        className="rounded-[10px] bg-(--tint-warning) p-3"
        data-panel-state="review"
        role="status"
      >
        <p className="flex min-h-[22px] items-center gap-2 font-medium text-(--text-strong) text-[13px] leading-[17px]">
          <span className="shrink-0">
            <AssigneeAvatar assignee={agent} size={22} />
          </span>
          {t("{{name}} finished and is waiting for your review", {
            name: agent.name,
          })}
        </p>
        <div className="mt-2.5 flex gap-2 max-sm:[&>*]:min-w-0 max-sm:[&>*]:flex-auto max-sm:[&>*]:px-2">
          <Button
            className="h-[30px] gap-1.5 rounded-[8px] px-3 pl-2.5 font-medium text-[13px] max-sm:h-10 [&_svg]:size-3.5"
            disabled={approve.isPending}
            onClick={() =>
              approve.mutate(card.id, { onError: reportMoveError })
            }
            size="sm"
          >
            <IconCheck />
            {t("Approve and complete")}
          </Button>
          {canAsk ? (
            <Button
              className="h-[30px] gap-1.5 rounded-[8px] px-3 pl-2.5 font-medium text-(--text-strong) text-[13px] max-sm:h-10 [&_svg]:size-3.5"
              onClick={() => field.current?.focus()}
              size="sm"
              variant="outline"
            >
              <IconPencil />
              {t("Ask for a change")}
            </Button>
          ) : null}
        </div>
      </div>
    ) : agent &&
      card.taskId === null &&
      (card.status === "backlog" || card.status === "todo") ? (
      <Notice
        face={agent}
        text={t("{{name}} starts when you say so", { name: agent.name })}
        tone="neutral"
      >
        <Button
          className="h-7 shrink-0 px-3 font-medium text-[12.5px] max-sm:h-10"
          disabled={!canStart(card)}
          onClick={onStart}
          size="sm"
        >
          {t("Start")}
        </Button>
      </Notice>
    ) : null;

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Escape closes the column, as it closed the sheet.
    <div
      className="flex min-h-0 flex-1 flex-col outline-none max-sm:bg-(--bg-canvas)"
      data-slot="card-panel"
      onKeyDown={(event) => {
        if (
          event.key === "Escape" &&
          !event.defaultPrevented &&
          event.currentTarget.contains(event.target as Node)
        )
          onClose();
      }}
      ref={focusRef}
      tabIndex={-1}
    >
      {phoneHeader}
      <div className="flex shrink-0 flex-col gap-3 px-5 pt-4 pb-3 max-sm:pt-2">
        <CardTitle card={card} />
        {showsPrivateLabel(card, workspace) ? (
          <div>
            <PrivateBadge focusable />
          </div>
        ) : null}
        {notice}
      </div>
      <Tabs
        className="shrink-0 gap-0 border-(--border-default) border-b px-5"
        onValueChange={(value) => setTab(value as Tab)}
        value={tab}
      >
        <TabsList
          aria-label={t("Task")}
          className="h-[39px] gap-5 bg-transparent p-0 group-data-horizontal/tabs:h-[39px] max-sm:h-[42px]"
          variant="line"
        >
          {tabs.map((item) => (
            <TabsTrigger
              className="px-0 text-[13px] max-sm:text-sm group-data-horizontal/tabs:after:bottom-[-2px]"
              key={item.id}
              value={item.id}
            >
              {item.label}
              {item.count !== undefined ? (
                <span className="font-normal text-(--text-faint) text-[12px] tabular-nums">
                  {item.count}
                </span>
              ) : null}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      <div
        className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-5 py-4"
        ref={scroller}
      >
        {tab === "overview" ? (
          <CardOverview
            assignees={assignees}
            author={
              events.find((event) => event.kind === "created")?.actor.name
            }
            card={card}
            estimating={estimating}
            plan={subtasks.data?.subtasks ?? []}
          />
        ) : tab === "activity" ? (
          timeline.isPending ? (
            <LoadingRows rows={3} />
          ) : timeline.error ? (
            <LoadError
              message={t("Couldn't load the task activity. Try again.")}
              onRetry={() => void timeline.refetch()}
              retrying={timeline.isFetching}
            />
          ) : events.length === 0 ? (
            <Nothing>{t("Nothing has happened on this task yet.")}</Nothing>
          ) : (
            <ol className="flex flex-col gap-4" data-slot="card-activity">
              {events.map((event) => (
                <CardEvent
                  event={event}
                  key={event.id}
                  onOpenFile={openConversation}
                />
              ))}
            </ol>
          )
        ) : card.taskId !== null && deliveries.isPending ? (
          <LoadingRows rows={2} />
        ) : deliveries.error ? (
          <LoadError
            message={t("Couldn't load the delivered files. Try again.")}
            onRetry={() => void deliveries.refetch()}
            retrying={deliveries.isFetching}
          />
        ) : files.length === 0 ? (
          <Nothing>{t("What the agent delivers shows up here.")}</Nothing>
        ) : (
          <div className="flex flex-col gap-2">
            {files.map((file) => (
              <CardFile
                file={file}
                key={file.id}
                onOpen={() => openConversation(file.id)}
              />
            ))}
          </div>
        )}
      </div>
      <form
        className="shrink-0 border-(--border-default) border-t px-4 py-2.5 max-sm:pb-[max(10px,env(safe-area-inset-bottom))]"
        onSubmit={(event) => {
          event.preventDefault();
          send();
        }}
      >
        <div className="flex items-end gap-1.5 rounded-[12px] border border-(--border-strong) bg-(--bg-canvas) py-[6px] pr-1.5 pl-3 focus-within:border-ring max-sm:rounded-[22px] max-sm:border-transparent max-sm:bg-secondary max-sm:py-1 max-sm:pr-1 max-sm:pl-4">
          <textarea
            aria-label={
              canAsk && agent
                ? t("Comment or ask {{name}} for a change…", {
                    name: agent.name,
                  })
                : t("Write a comment…")
            }
            className="max-h-32 min-h-7 flex-1 resize-none bg-transparent py-[5px] text-(--text-strong) text-[13px] leading-[18px] outline-none [field-sizing:content] placeholder:text-(--text-faint) max-sm:min-h-9 max-sm:py-2 max-sm:text-base max-sm:leading-5"
            maxLength={20000}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (
                event.key !== "Enter" ||
                event.shiftKey ||
                event.nativeEvent.isComposing
              )
                return;
              event.preventDefault();
              send();
            }}
            placeholder={
              canAsk && agent
                ? t("Comment or ask {{name}} for a change…", {
                    name: agent.name,
                  })
                : t("Write a comment…")
            }
            ref={field}
            rows={1}
            value={draft}
          />
          <Button
            aria-label={t("Send")}
            className="size-7 shrink-0 rounded-[8px] max-sm:size-9 max-sm:rounded-full max-sm:bg-card"
            disabled={!draft.trim() || sending}
            size="icon-sm"
            type="submit"
            variant="secondary"
          >
            <IconSend />
          </Button>
        </div>
      </form>
    </div>
  );
}

function Nothing({ children }: { children: ReactNode }) {
  return (
    <p className="py-6 text-center text-(--text-muted) text-[13px] leading-5 text-balance">
      {children}
    </p>
  );
}

function CardTitle({ card }: { card: BoardCard }) {
  const { t } = useTranslation();
  const update = useMutation(updateCardMutationOptions(queryClient));
  const [title, setTitle] = useState(card.title);
  useEffect(() => setTitle(card.title), [card.title]);
  return (
    <Textarea
      aria-label={t("Title")}
      className="-mx-1.5 min-h-0 w-[calc(100%+12px)] resize-none border-transparent bg-transparent px-1.5 py-0 font-semibold text-(--text-strong) text-[17px] leading-6 shadow-none [field-sizing:content] md:text-[17px] dark:bg-transparent max-sm:text-[20px] max-sm:leading-7"
      maxLength={200}
      onBlur={() => {
        const next = title.trim();
        if (!next) return setTitle(card.title);
        if (next !== card.title)
          update.mutate(
            { id: card.id, title: next },
            { onError: reportMoveError },
          );
      }}
      onChange={(event) => setTitle(event.target.value)}
      onKeyDown={(event) => {
        if (event.key !== "Enter") return;
        event.preventDefault();
        event.currentTarget.blur();
      }}
      rows={1}
      value={title}
    />
  );
}
