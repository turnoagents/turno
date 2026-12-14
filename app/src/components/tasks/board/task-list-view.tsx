import {
  IconAlertTriangle,
  IconArrowUp,
  IconCalendar,
  IconDots,
  IconEyeOff,
  IconMessage,
  IconPlus,
} from "@tabler/icons-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { Assignee, BoardCard, CardStatus } from "@/lib/board/cards";
import {
  CARD_STATUSES,
  PRIORITY_NAME,
  STATUS_NAME,
  waitsForYou,
} from "@/lib/board/cards";
import { type BoardFilters, visibleStatuses } from "@/lib/board/filter";
import { cn } from "@/lib/utils";
import { AssigneeAvatar } from "./assignee-avatar";
import { cardDay, isOverdue } from "./board-card";
import { StatusIcon } from "./board-icons";

/** The list's order, as the mock has it: what waits on the person first, Done last. */
const LIST_ORDER: CardStatus[] = [
  "in_review",
  "in_progress",
  "todo",
  "backlog",
  "done",
];

/** Completed is the long one: three rows and the rest behind a button, as the drawing has it. */
const DONE_VISIBLE = 3;

/**
 * The list of the same cards (#702), beside the board: one row per task, grouped by status, in the
 * order of the mock. It is the body only; the bar, the search and the view switch are the board's,
 * so the two screens cannot drift apart.
 *
 * THE PHONE IS A DIFFERENT DRAWING, NOT A SQUEEZED DESKTOP. Below `md` the same data becomes cards
 * with the filters as pills that scroll sideways; the 44 px row and its seven columns only make
 * sense at a desk.
 */
/** Singular/plural key matching the desktop board's hidden-columns pill (#788). */
export function hiddenColumnsLabelKey(count: number): string {
  return count === 1 ? "{{count}} hidden column" : "{{count}} hidden columns";
}

export function TaskListView({
  cards,
  filters,
  onFiltersChange,
  onMove,
  onOpen,
  onArchive,
  onDelete,
  onNew,
}: {
  cards: BoardCard[];
  assignees: Assignee[];
  filters: BoardFilters;
  onFiltersChange: (next: BoardFilters) => void;
  onMove: (id: string, status: CardStatus) => void;
  onOpen: (id: string) => void;
  onArchive: (id: string) => void;
  onDelete: (id: string) => void;
  /** The group's "+": a new task in that status (Figma 143:43481). */
  onNew?: (status: CardStatus) => void;
}) {
  const { t, i18n } = useTranslation();
  const [phoneStatus, setPhoneStatus] = useState<
    CardStatus | "all" | "waiting"
  >("all");
  const [showAllDone, setShowAllDone] = useState(false);
  const shownOrder = visibleStatuses(filters.hiddenStatuses, LIST_ORDER);
  const effectivePhoneStatus =
    phoneStatus !== "all" &&
    phoneStatus !== "waiting" &&
    filters.hiddenStatuses.has(phoneStatus)
      ? "all"
      : phoneStatus;

  const groups = shownOrder
    .map((status) => ({
      status,
      cards: cards
        .filter(
          (card) =>
            card.status === status &&
            (effectivePhoneStatus === "all" ||
              effectivePhoneStatus === status ||
              (effectivePhoneStatus === "waiting" && waitsForYou(card))),
        )
        .sort((left, right) => left.position - right.position),
    }))
    .filter((group) => group.cards.length > 0);

  const counts = (status: CardStatus) =>
    cards.filter((card) => card.status === status).length;
  const waiting = cards.filter(waitsForYou).length;
  const phonePills: Array<{
    id: CardStatus | "all" | "waiting";
    label: string;
    count: number;
  }> = [
    { id: "all", label: t("All"), count: cards.length },
    { id: "waiting", label: t("Waiting for you"), count: waiting },
    ...shownOrder.map((status) => ({
      id: status,
      label: t(STATUS_NAME[status]),
      count: counts(status),
    })),
  ];

  const state = (card: BoardCard) =>
    card.taskStatus === "working" ? (
      <span
        className="flex shrink-0 items-center gap-1.5 font-medium text-(--text-brand) text-[12px] leading-[15px]"
        data-card-state="working"
      >
        <span aria-hidden="true" className="flex gap-[3px]">
          <span className="size-1 rounded-full bg-current" />
          <span className="size-1 rounded-full bg-current" />
          <span className="size-1 rounded-full bg-current" />
        </span>
        {t("Working")}
      </span>
    ) : waitsForYou(card) ? (
      <span
        className="flex shrink-0 items-center gap-1.5 font-medium text-(--text-warning) text-[12px] leading-[15px]"
        data-card-state="waiting"
      >
        <span
          aria-hidden="true"
          className="size-[7px] rounded-full bg-(--ws-away)"
        />
        {t("Waiting for you")}
      </span>
    ) : card.taskStatus === "failed" ? (
      <span
        className="flex shrink-0 items-center gap-1.5 font-medium text-(--text-danger) text-[12px] leading-[15px]"
        data-card-state="failed"
      >
        <IconAlertTriangle aria-hidden="true" className="size-[13px]" />
        {t("Didn't finish")}
      </span>
    ) : null;

  const priority = (card: BoardCard) =>
    card.priority === "urgente" || card.priority === "alta" ? (
      <span
        className={cn(
          "inline-flex h-5 shrink-0 items-center gap-1 rounded-[6px] px-1.5 font-medium text-[11.5px] leading-[14px]",
          card.priority === "urgente"
            ? "bg-(--tint-danger) text-(--text-danger)"
            : "bg-(--tint-warning) text-(--text-warning)",
        )}
      >
        {card.priority === "urgente" ? (
          <IconAlertTriangle aria-hidden="true" className="size-3" />
        ) : (
          <IconArrowUp aria-hidden="true" className="size-3" />
        )}
        {t(PRIORITY_NAME[card.priority])}
      </span>
    ) : null;

  const today = (() => {
    const now = new Date();
    const pad = (value: number) => String(value).padStart(2, "0");
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  })();
  const due = (card: BoardCard) =>
    card.dueOn ? (
      <span
        className={cn(
          "flex shrink-0 items-center gap-1 text-(--text-muted) text-[12px] tabular-nums leading-[15px]",
          (isOverdue(card) || card.dueOn === today) &&
            "font-medium text-(--text-danger)",
        )}
      >
        <IconCalendar aria-hidden="true" className="size-3" />
        {card.dueOn === today ? t("Today") : cardDay(card.dueOn, i18n.language)}
      </span>
    ) : null;

  const comments = (card: BoardCard) =>
    card.commentCount > 0 ? (
      <span className="flex shrink-0 items-center gap-[3px] text-(--text-faint) text-[12px] tabular-nums leading-[15px]">
        <IconMessage aria-hidden="true" className="size-3" />
        {card.commentCount}
      </span>
    ) : null;

  const actions = (card: BoardCard) => (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            aria-label={t("Actions for {{title}}", { title: card.title })}
            className="absolute top-1/2 right-3 size-6 shrink-0 -translate-y-1/2 rounded-[8px] opacity-0 focus-visible:opacity-100 group-focus-within/row:opacity-100 group-hover/row:opacity-100 aria-expanded:opacity-100"
            size="icon-xs"
            variant="ghost"
          />
        }
      >
        <IconDots />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {CARD_STATUSES.filter((next) => next !== card.status).map((next) => (
          <DropdownMenuItem key={next} onClick={() => onMove(card.id, next)}>
            {t("Move to {{status}}", { status: t(STATUS_NAME[next]) })}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => onArchive(card.id)}>
          {t("Archive")}
        </DropdownMenuItem>
        {card.taskId === null ? (
          <DropdownMenuItem
            onClick={() => onDelete(card.id)}
            variant="destructive"
          >
            {t("Delete")}
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-auto pb-6 md:gap-4 md:pt-1 md:pb-4">
      {/* The phone's pills: one row, scrolling sideways, as the drawing has it. */}
      <div
        className="-mx-4 flex shrink-0 gap-1.5 overflow-x-auto px-4 [scrollbar-width:none] md:hidden [&::-webkit-scrollbar]:hidden"
        data-slot="task-list-pills"
      >
        {filters.hiddenStatuses.size > 0 ? (
          <button
            aria-label={t("Show all columns")}
            className="inline-flex h-[34px] shrink-0 items-center gap-1.5 rounded-full border border-border bg-card px-3 font-medium text-[13.5px] leading-4 text-foreground transition-colors hover:bg-muted"
            data-slot="hidden-columns-pill"
            onClick={() =>
              onFiltersChange({ ...filters, hiddenStatuses: new Set() })
            }
            title={t("Show all columns")}
            type="button"
          >
            <IconEyeOff
              aria-hidden="true"
              className="size-3.5 text-muted-foreground"
            />
            {t(hiddenColumnsLabelKey(filters.hiddenStatuses.size), {
              count: filters.hiddenStatuses.size,
            })}
          </button>
        ) : null}
        {phonePills.map((pill) => (
          <button
            aria-pressed={effectivePhoneStatus === pill.id}
            className={cn(
              "group/pill inline-flex h-[34px] shrink-0 items-center gap-1.5 rounded-full border px-3 font-medium text-[13.5px] leading-4 transition-colors",
              effectivePhoneStatus === pill.id
                ? "border-(--border-focus) bg-(--bg-selected) text-(--text-brand)"
                : "border-transparent bg-(--bg-muted) text-(--text-strong)",
            )}
            key={pill.id}
            onClick={() => setPhoneStatus(pill.id)}
            type="button"
          >
            {pill.id === "all" ? null : pill.id === "waiting" ? (
              <span
                aria-hidden="true"
                className="size-[7px] rounded-full bg-(--ws-away)"
              />
            ) : (
              <StatusIcon className="size-3.5" status={pill.id} />
            )}
            {pill.label}
            <span className="font-normal text-[12.5px] tabular-nums opacity-80 group-aria-[pressed=false]/pill:text-(--text-faint) group-aria-[pressed=false]/pill:opacity-100">
              {pill.count}
            </span>
          </button>
        ))}
      </div>

      {groups.length === 0 ? (
        <p className="px-4 text-muted-foreground text-sm" role="status">
          {t("No task matches these filters.")}
        </p>
      ) : null}

      {groups.map((group) => {
        const done = group.status === "done";
        const hidden =
          done && !showAllDone ? group.cards.length - DONE_VISIBLE : 0;
        const rows =
          done && !showAllDone
            ? group.cards.slice(0, DONE_VISIBLE)
            : group.cards;
        return (
          <section
            aria-label={t(STATUS_NAME[group.status])}
            className="flex flex-col gap-2 md:gap-0.5"
            data-column={group.status}
            key={group.status}
          >
            <div className="flex h-6 items-center gap-2 px-1 font-semibold text-(--text-muted) text-[13px] leading-4 md:h-7 md:px-3 md:text-[12px] md:leading-[15px]">
              <StatusIcon className="size-3.5" status={group.status} />
              {t(STATUS_NAME[group.status])}
              <span className="font-normal text-(--text-faint) text-[12.5px] tabular-nums md:text-[12px]">
                {group.cards.length > 99 ? "99+" : group.cards.length}
              </span>
              {onNew ? (
                <Button
                  aria-label={t("New task in {{status}}", {
                    status: t(STATUS_NAME[group.status]),
                  })}
                  className="ml-auto hidden size-6 rounded-[8px] text-(--text-muted) md:inline-flex [&_svg]:size-4!"
                  onClick={() => onNew(group.status)}
                  size="icon-xs"
                  variant="ghost"
                >
                  <IconPlus />
                </Button>
              ) : null}
            </div>

            {/* Desk: the 44 px row of the drawing. */}
            <ul className="hidden flex-col gap-0.5 md:flex">
              {rows.map((card) => (
                <li key={card.id}>
                  <div
                    className="group/row relative flex h-11 min-w-0 items-center gap-3 rounded-[8px] px-3 hover:bg-(--bg-hover)"
                    data-card-id={card.id}
                  >
                    <StatusIcon className="size-3.5" status={card.status} />
                    <span className="w-14 shrink-0 text-(--text-faint) text-[12px] tabular-nums leading-[15px]">
                      {card.code}
                    </span>
                    <button
                      className="min-w-0 flex-1 truncate text-left font-medium text-(--text-strong) text-[13.5px] leading-[18px] outline-none focus-visible:underline"
                      onClick={() => onOpen(card.id)}
                      type="button"
                    >
                      {card.title}
                    </button>
                    <span className="flex w-32 shrink-0 justify-start">
                      {state(card)}
                    </span>
                    <span className="flex w-[84px] shrink-0 justify-start">
                      {priority(card)}
                    </span>
                    <span className="flex w-24 shrink-0 justify-start">
                      {due(card)}
                    </span>
                    <span className="flex w-[120px] shrink-0 items-center gap-1.5">
                      {card.assignee ? (
                        <>
                          <AssigneeAvatar assignee={card.assignee} size={20} />
                          <span className="truncate text-(--text-default) text-[12.5px] leading-[15px]">
                            {card.assignee.name}
                          </span>
                        </>
                      ) : null}
                    </span>
                    {/* The ⋯ takes the comments' place while the row is pointed at. */}
                    <span className="flex w-8 shrink-0 justify-end group-focus-within/row:invisible group-hover/row:invisible">
                      {comments(card)}
                    </span>
                    {actions(card)}
                  </div>
                </li>
              ))}
            </ul>

            {/* Phone: a card, with the code and the priority on its first line. */}
            <ul className="flex flex-col gap-2 md:hidden">
              {rows.map((card) => (
                <li key={card.id}>
                  <div
                    className="flex flex-col gap-2 rounded-[10px] border border-(--border-default) bg-card px-3 py-2.5 shadow-[0_1px_3px_rgba(26,26,38,0.05)] dark:border-transparent"
                    data-card-id={card.id}
                  >
                    <div className="flex h-5 items-center gap-1.5">
                      <span className="text-(--text-faint) text-[12px] tabular-nums leading-[15px]">
                        {card.code}
                      </span>
                      <span className="ms-auto">{priority(card)}</span>
                    </div>
                    <button
                      className="line-clamp-2 block w-full text-left font-medium text-(--text-strong) text-[13px] leading-[18px] outline-none focus-visible:underline"
                      onClick={() => onOpen(card.id)}
                      type="button"
                    >
                      {card.title}
                    </button>
                    {card.taskStatus ? state(card) : null}
                    <div className="flex h-5 items-center gap-1.5">
                      {card.assignee ? (
                        <span className="flex min-w-0 items-center gap-1.5">
                          <AssigneeAvatar assignee={card.assignee} size={18} />
                          <span className="truncate text-(--text-muted) text-[12px] leading-[15px]">
                            {card.assignee.name}
                          </span>
                        </span>
                      ) : null}
                      <span className="ms-auto flex items-center gap-1.5">
                        {due(card)}
                        {comments(card)}
                      </span>
                    </div>
                  </div>
                </li>
              ))}
            </ul>

            {hidden > 0 ? (
              <Button
                className="mt-1 justify-start text-muted-foreground"
                onClick={() => setShowAllDone(true)}
                size="sm"
                variant="ghost"
              >
                {t("Show more {{count}}", { count: hidden })}
              </Button>
            ) : null}
          </section>
        );
      })}
    </div>
  );
}
