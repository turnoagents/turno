import {
  IconAlertTriangle,
  IconArrowUp,
  IconCalendar,
  IconDots,
  IconMessage,
} from "@tabler/icons-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { BoardCard } from "@/lib/board/cards";
import {
  CARD_STATUSES,
  canStart,
  PRIORITY_NAME,
  STATUS_NAME,
  waitsForYou,
} from "@/lib/board/cards";
import { cn } from "@/lib/utils";
import { AssigneeAvatar } from "./assignee-avatar";
import { PrivateBadge, showsPrivateLabel } from "./private-badge";

/** `2026-11-15` as "15/11", in the person's language: compact enough for a card's last line. */
export function shortDay(day: string, locale: string): string {
  const date = new Date(`${day}T12:00:00`);
  return new Intl.DateTimeFormat(locale, {
    day: "2-digit",
    month: "2-digit",
  }).format(date);
}

/**
 * The card's due day as the drawing writes it (Figma 143:42587): "sex, 6 dez" / "Fri, Dec 6",
 * without the abbreviation dots and the "de".
 */
export function cardDay(day: string, locale: string): string {
  const parts = new Intl.DateTimeFormat(locale, {
    weekday: "short",
    day: "numeric",
    month: "short",
  }).formatToParts(new Date(`${day}T12:00:00`));
  const part = (type: string) =>
    (parts.find((item) => item.type === type)?.value ?? "").replace(/\.$/, "");
  return locale.startsWith("pt")
    ? `${part("weekday")}, ${part("day")} ${part("month")}`
    : `${part("weekday")}, ${part("month")} ${part("day")}`;
}

/** Today as `YYYY-MM-DD` in the person's own time zone, the way `dueOn` is written. */
function localToday(today = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
}

/** A day that has passed on a card that is not done. */
export function isOverdue(card: BoardCard, today = new Date()): boolean {
  if (!card.dueOn || card.status === "done") return false;
  return card.dueOn < localToday(today);
}

/** What the card's menu can do; the board decides how each is carried out. */
export type CardActions = {
  onOpen: () => void;
  onStart: () => void;
  /** From the menu, without dragging: the board moves it and offers the undo. */
  onMove: (status: BoardCard["status"]) => void;
  onArchive: () => void;
  onDelete: () => void;
};

/**
 * One card: its id, who has it, what it is, how urgent, its labels, the comments and the day it is
 * due. The whole card opens the panel; the drag is the card's own; the menu is a second control
 * beside the avatar, so it is not drawn inside the card's button.
 */
export function BoardCardView({
  card,
  active,
  dragging,
  actions,
  workspace,
  onDragStart,
  onDragEnd,
}: {
  card: BoardCard;
  /** Solo or company; the "Private" label only means something in a company. */
  workspace: "solo" | "company" | undefined;
  active: boolean;
  dragging: boolean;
  actions: CardActions;
  onDragStart: (event: React.DragEvent) => void;
  onDragEnd: () => void;
}) {
  const { t, i18n } = useTranslation();
  const overdue = isOverdue(card);
  const dueToday = card.dueOn !== null && card.dueOn === localToday();
  const startable =
    card.taskId === null && ["backlog", "todo"].includes(card.status);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the drag belongs to the card; its button and its menu are the controls.
    <div
      className={cn(
        "group/card relative flex w-full cursor-grab flex-col rounded-[10px] border border-(--border-default) bg-card shadow-[0_1px_3px_rgba(26,26,38,0.05)] transition-[box-shadow,border-color] hover:shadow-[0_12px_32px_rgba(26,26,38,0.14)] focus-within:border-ring/50 active:cursor-grabbing dark:border-transparent",
        active &&
          "border-(--text-strong) bg-(--bg-selected) dark:border-(--text-strong)",
        dragging && "opacity-40",
      )}
      data-card={card.id}
      data-card-id={card.id}
      draggable
      onDragEnd={onDragEnd}
      onDragStart={onDragStart}
    >
      <button
        aria-label={t("Open {{title}}", { title: card.title })}
        className="flex w-full cursor-[inherit] flex-col gap-2 rounded-[10px] px-3 py-2.5 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        onClick={actions.onOpen}
        type="button"
      >
        {/* The top row makes room for the ⋯ only while it shows (hover, focus, touch). */}
        <span className="flex h-5 items-center justify-between gap-1.5 group-focus-within/card:pr-[26px] group-hover/card:pr-[26px] max-md:pr-[26px]">
          <span className="text-(--text-faint) text-[12px] tabular-nums leading-[15px]">
            {card.code}
          </span>
          {card.priority === "urgente" || card.priority === "alta" ? (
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
          ) : null}
        </span>
        <span
          className="line-clamp-2 break-words font-medium text-(--text-strong) text-[13px] leading-[18px]"
          title={card.title}
        >
          {card.title}
        </span>
        {showsPrivateLabel(card, workspace) ? (
          <span className="flex">
            <PrivateBadge />
          </span>
        ) : null}
        {/*
         * THE AGENT'S STATE, AS THE CARD DRAWS IT (#702): the same three marks as the sidebar — three
         * dots and "Working" in brand, a dot and "Waiting for you" in warning, a triangle and
         * "Didn't finish" in danger. No green presence dot: a card with nothing to say says nothing.
         * The dots are still; movement on this screen comes from the Figma, not from CSS.
         */}
        {card.taskStatus === "working" ? (
          <span
            className="flex items-center gap-1.5 font-medium text-(--text-brand) text-[12px] leading-[15px]"
            data-card-state="working"
          >
            <span aria-hidden="true" className="flex items-center gap-[3px]">
              <span className="size-1 rounded-full bg-current" />
              <span className="size-1 rounded-full bg-current" />
              <span className="size-1 rounded-full bg-current" />
            </span>
            {t("Working")}
          </span>
        ) : waitsForYou(card) ? (
          <span
            className="flex items-center gap-1.5 font-medium text-(--text-warning) text-[12px] leading-[15px]"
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
            className="flex items-center gap-1.5 font-medium text-(--text-danger) text-[12px] leading-[15px]"
            data-card-state="failed"
          >
            <IconAlertTriangle aria-hidden="true" className="size-[13px]" />
            {t("Didn't finish")}
          </span>
        ) : null}
        {card.labels.length > 0 ? (
          <span className="flex min-w-0 flex-wrap gap-1">
            {card.labels.slice(0, 2).map((label) => (
              <span
                className="inline-flex h-5 max-w-full items-center gap-1 rounded-[6px] border border-(--border-default) px-1.5 text-(--text-default) text-[11.5px] leading-[14px]"
                key={label}
                title={label}
              >
                <span
                  aria-hidden="true"
                  className="size-1.5 shrink-0 rounded-full bg-(--chart-2)"
                />
                <span className="truncate">{label}</span>
              </span>
            ))}
            {card.labels.length > 2 ? (
              <span className="text-muted-foreground text-xs tabular-nums">
                +{card.labels.length - 2}
              </span>
            ) : null}
          </span>
        ) : null}
        <span className="flex h-5 min-w-0 items-center gap-1.5 text-(--text-muted) text-[12px] leading-[15px]">
          {card.assignee ? (
            <>
              <AssigneeAvatar assignee={card.assignee} size={18} />
              <span className="min-w-0 flex-1 truncate">
                {card.assignee.name}
              </span>
            </>
          ) : null}
          <span className="ml-auto flex shrink-0 items-center gap-1.5">
            {card.dueOn ? (
              <span
                className={cn(
                  "flex items-center gap-1 tabular-nums",
                  (overdue || dueToday) && "font-medium text-(--text-danger)",
                )}
              >
                <IconCalendar aria-hidden="true" className="size-3" />
                {dueToday ? t("Today") : cardDay(card.dueOn, i18n.language)}
                {overdue ? (
                  <span className="sr-only">{t("Overdue")}</span>
                ) : null}
              </span>
            ) : null}
            {card.commentCount > 0 ? (
              <span
                className="flex items-center gap-[3px] text-(--text-faint) tabular-nums"
                title={t("{{count}} comments", { count: card.commentCount })}
              >
                <IconMessage aria-hidden="true" className="size-3" />
                {card.commentCount}
              </span>
            ) : null}
          </span>
        </span>
      </button>
      <div className="absolute top-[10px] right-3 opacity-0 transition-opacity group-focus-within/card:opacity-100 group-hover/card:opacity-100 has-[[aria-expanded=true]]:opacity-100 max-md:opacity-100">
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                aria-label={t("Actions for {{title}}", { title: card.title })}
                className="size-5 rounded-[8px] [&_svg]:size-4!"
                size="icon-xs"
                variant="ghost"
              />
            }
          >
            <IconDots />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {startable ? (
              <DropdownMenuItem
                disabled={!canStart(card)}
                onClick={actions.onStart}
                title={!canStart(card) ? t("Choose an agent first") : undefined}
              >
                {t("Start")}
              </DropdownMenuItem>
            ) : null}
            {/*
             * MOVING WITHOUT DRAGGING (#702). The menu is the keyboard's way to change a column; the
             * drag is the pointer's. The board moves it and offers the undo, like the drop does.
             */}
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>{t("Move to")}</DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                {CARD_STATUSES.filter((status) => status !== card.status).map(
                  (status) => (
                    <DropdownMenuItem
                      key={status}
                      onClick={() => actions.onMove(status)}
                    >
                      {t(STATUS_NAME[status])}
                    </DropdownMenuItem>
                  ),
                )}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            <DropdownMenuItem onClick={actions.onOpen}>
              {t("Edit")}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={actions.onArchive}>
              {t("Archive")}
            </DropdownMenuItem>
            {card.taskId === null ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onClick={actions.onDelete}
                  variant="destructive"
                >
                  {t("Delete")}
                </DropdownMenuItem>
              </>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}
