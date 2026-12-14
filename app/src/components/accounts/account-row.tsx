import {
  IconArrowDown,
  IconArrowUp,
  IconChevronRight,
  IconDots,
  IconInfoCircle,
  IconTrash,
} from "@tabler/icons-react";
import type { TFunction } from "i18next";
import type { ReactNode } from "react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { BrandMark } from "@/components/marks/brand-mark";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { PlanUsage, remainingPercent } from "@/components/usage/plan-usage";
import { useIsMobile } from "@/hooks/use-mobile";
import { useNow } from "@/hooks/use-now";
import type { AccountState } from "@/lib/accounts/catalogue";
import {
  type AccountPause,
  pauseInstant,
  pauseSecondsLeft,
} from "@/lib/accounts/pause";
import type { PlanQuotaWindow } from "@/lib/usage/model";
import { cn } from "@/lib/utils";

/**
 * One account row for every AI provider (CONTAS #265).
 *
 * The capture that opened the issue showed three shapes on one screen: CommandCode with no usage
 * at all, ChatGPT's bars starting at one edge, Claude's at another and only a bin. This is the one
 * grid: number, name, status, a fixed usage column and the same four actions. Provider differences
 * enter through props — the menu items, the reasons a move is unavailable, and whether usage was
 * read — never by drawing a different row.
 */

const STATE_STYLE: Record<AccountState, string> = {
  ok: "bg-green-600/10 text-green-800 dark:bg-green-400/10 dark:text-green-300",
  "no-balance": "bg-destructive/10 text-destructive dark:text-red-300",
  paused:
    "bg-amber-500/15 text-amber-900 dark:bg-amber-400/10 dark:text-amber-200",
  reconnect:
    "bg-amber-500/15 text-amber-900 dark:bg-amber-400/10 dark:text-amber-200",
  check:
    "bg-amber-500/15 text-amber-900 dark:bg-amber-400/10 dark:text-amber-200",
};

/**
 * WHAT A STATE IS CALLED, in the person's words.
 *
 * One function for the two drawings of the same state: the chip of the Claude and Grok pages and
 * the compact badge of the account list (#557). A paused account says why (#690) and, when the
 * server gave an instant, when it returns: "Too many requests · back in 30 s", "Paused until 14:32",
 * "Quota used up · back at 15:10". With no instant it says only the reason. Once the instant has
 * passed the account is working again, even before the list refreshes.
 */
export function accountStatusText(
  t: TFunction,
  language: string,
  state: AccountState,
  pausedUntil?: string | null,
  label?: string,
  pause?: AccountPause | null,
  now = Date.now(),
): string {
  const detail =
    state === "paused"
      ? (pause ??
        (pausedUntil
          ? { reason: "window" as const, until: pausedUntil }
          : null))
      : null;
  const at = pauseInstant(detail?.until);
  if (state === "paused" && at !== null && at <= now)
    return label ?? t("Account working");
  if (detail?.reason === "transient") {
    const seconds = pauseSecondsLeft(detail, now);
    return (
      label ??
      (seconds === null
        ? t("Too many requests")
        : t("Too many requests · back in {{time}}", {
            time: pauseDuration(seconds),
          }))
    );
  }
  if (detail?.reason === "quota") {
    return (
      label ??
      (at === null
        ? t("Quota used up")
        : t("Quota used up · back at {{time}}", {
            time: pauseClock(language, at, now),
          }))
    );
  }
  if (detail?.reason === "window" && at !== null) {
    return (
      label ??
      t("Paused until {{time}}", { time: pauseClock(language, at, now) })
    );
  }
  if (detail?.reason === "window") return label ?? t("Rate limit window");
  return (
    label ??
    {
      ok: t("Account working"),
      "no-balance": t("No balance"),
      paused: t("Account paused"),
      reconnect: t("Needs reconnecting"),
      check: t("Needs attention"),
    }[state]
  );
}

/** "30 s", "2 min", "1 h": the shortest reading of a wait that still says its size. */
function pauseDuration(seconds: number): string {
  if (seconds < 60) return `${seconds} s`;
  if (seconds < 3600) return `${Math.ceil(seconds / 60)} min`;
  return `${Math.ceil(seconds / 3600)} h`;
}

/** The clock time the pause ends, with the date when it is not today. */
function pauseClock(language: string, at: number, now: number): string {
  const until = new Date(at);
  // A 12-hour clock reads "2:32 PM", not "02:32 PM"; a 24-hour one keeps "09:05".
  const twelve = new Intl.DateTimeFormat(language, { hour: "numeric" })
    .resolvedOptions()
    .hourCycle?.startsWith("h1");
  return new Intl.DateTimeFormat(language, {
    hour: twelve ? "numeric" : "2-digit",
    minute: "2-digit",
    ...(until.toDateString() === new Date(now).toDateString()
      ? {}
      : { day: "2-digit", month: "2-digit" }),
  }).format(until);
}

/** The one status mark in the app's account rows. */
export function AccountStatusChip({
  state,
  pausedUntil,
  pause,
  now,
  label,
}: {
  state: AccountState;
  /** Only for `paused`: when the account comes back. */
  pausedUntil?: string | null;
  /** Only for `paused`: why it is paused and when it returns (#690). */
  pause?: AccountPause | null;
  /** The clock to read, when the caller already ticks one. */
  now?: number;
  /** A provider's own words for a state the app does not model, such as "not connected". */
  label?: string;
}) {
  const { t, i18n } = useTranslation();
  const live = useNow(
    now === undefined &&
      state === "paused" &&
      Boolean(pausedUntil || pause?.until),
  );
  const text = accountStatusText(
    t,
    i18n.language,
    state,
    pausedUntil,
    label,
    pause,
    now ?? live,
  );
  return (
    <span
      className={cn(
        /*
         * THE CHIP NEVER WRAPS (#467). In a 1440 window the side panel is still narrow, and
         * "Needs reconnecting" broke into two lines inside the pill, which then read as two
         * states stacked. A state is one line.
         */
        "inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-medium",
        STATE_STYLE[state],
      )}
      data-state={state}
    >
      <i aria-hidden="true" className="size-1.5 rounded-full bg-current" />
      {text}
    </span>
  );
}

/**
 * THE STATE, AS THE DESIGN DRAWS IT (#557): a small label of 20 px, corner 4, 11 px medium.
 *
 * The same words as the chip above, without the dot: that chip is the state of the Claude and Grok
 * pages, and this one sits beside the "Manage" button of the account list, where the row already
 * carries the vendor's mark and a summary line.
 */
const BADGE_TONE: Record<AccountState, "positive" | "negative" | "caution"> = {
  ok: "positive",
  "no-balance": "negative",
  paused: "caution",
  reconnect: "caution",
  check: "caution",
};

export function AccountStateBadge({
  state,
  pausedUntil,
  pause,
  now,
  label,
}: {
  state: AccountState;
  pausedUntil?: string | null;
  pause?: AccountPause | null;
  /** The clock to read, when the caller already ticks one. */
  now?: number;
  label?: string;
}) {
  const { t, i18n } = useTranslation();
  const live = useNow(
    now === undefined &&
      state === "paused" &&
      Boolean(pausedUntil || pause?.until),
  );
  return (
    <Badge
      className="h-5 rounded-[4px] px-1.5 text-[11px] leading-none"
      data-state={state}
      tone={BADGE_TONE[state]}
    >
      {accountStatusText(
        t,
        i18n.language,
        state,
        pausedUntil,
        label,
        pause,
        now ?? live,
      )}
    </Badge>
  );
}

/**
 * ONE ACCOUNT, AS THE DESIGN DRAWS IT (#557): mark, name and one summary line, the state and the
 * one button of the row.
 *
 * The usage bars left the row and live in the Manage sheet; the row only says the headline of the
 * reading ("62% restante · renova em 3 d"), so four accounts fit in one card. The name takes the
 * room the actions leave and wraps instead of running under them (#556) — an e-mail is how two
 * Claude accounts are told apart.
 *
 * TWO DRAWINGS, NOT ONE HIDDEN BY CSS. On a phone the whole row is the button that opens the
 * sheet, the state sits under the summary and the Reconnect press, when there is one, goes below;
 * on a desktop the sheet opens from the "Manage" button and the state sits beside it. Drawing both
 * and hiding one with `display: none` would leave two buttons with the same name in the document,
 * which screen readers and tests read as two.
 */
export function AccountListRow({
  actions,
  className,
  companyBadge,
  markId,
  markName,
  name,
  onOpen,
  reconnect,
  status,
  summary,
}: {
  /** The desktop row's button: Manage, or Reconnect. */
  actions: ReactNode;
  className?: string;
  /** "Also the company's", when the same account is connected on both sides. */
  companyBadge?: ReactNode;
  markId: string | null | undefined;
  markName: string;
  name: string;
  onOpen: () => void;
  /** The phone's Reconnect press, drawn under the row. */
  reconnect?: ReactNode;
  status: ReactNode;
  /** "Claude · Assinatura · 62% restante · renova em 3 d". */
  summary: string;
}) {
  const { t } = useTranslation();
  const phone = useIsMobile();
  /*
   * THE MARK'S COLUMN IS RESERVED (#557): a provider whose artwork is missing must not pull its
   * text 16 px to the left of every other row. The box holds the width; the official mark fills it
   * when there is one, and no stand-in is invented when there is not.
   */
  const mark = (
    <span className="flex size-4 shrink-0 items-center justify-center">
      <BrandMark className="size-4 shrink-0" id={markId} name={markName} />
    </span>
  );
  const text = (
    <span className="min-w-0 flex-1">
      <span className="block font-medium text-foreground text-sm [overflow-wrap:anywhere]">
        {name}
      </span>
      <span className="block text-muted-foreground text-xs [overflow-wrap:anywhere]">
        {summary}
      </span>
    </span>
  );
  if (phone)
    return (
      <li
        className={cn("border-b border-border last:border-b-0", className)}
        data-account-row=""
      >
        <div className="flex flex-col gap-3 px-4 py-3">
          <button
            aria-label={t("Manage {{name}}", { name })}
            className="flex w-full min-w-0 items-center gap-4 rounded-md text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
            onClick={onOpen}
            type="button"
          >
            {mark}
            <span className="min-w-0 flex-1">
              <span className="block font-medium text-foreground text-sm [overflow-wrap:anywhere]">
                {name}
              </span>
              <span className="block text-muted-foreground text-xs [overflow-wrap:anywhere]">
                {summary}
              </span>
              <span className="mt-1 flex flex-wrap items-center gap-1.5">
                {status}
                {companyBadge}
              </span>
            </span>
            <IconChevronRight
              aria-hidden="true"
              className="size-4 shrink-0 text-text-faint"
            />
          </button>
          {reconnect ? <div className="pl-8">{reconnect}</div> : null}
        </div>
      </li>
    );
  return (
    <li
      className={cn("border-b border-border last:border-b-0", className)}
      data-account-row=""
    >
      <div className="flex items-center gap-4 px-4 py-3">
        {mark}
        {text}
        <div className="flex shrink-0 items-center gap-2">
          {status}
          {companyBadge}
          {actions}
        </div>
      </div>
    </li>
  );
}

/** The fixed grid one account occupies, in every provider. */
export function AccountRow({
  index,
  name,
  status,
  kind,
  identifier,
  usage,
  actions,
  companyBadge,
  className,
}: {
  index: number;
  name: ReactNode;
  status: ReactNode;
  /** The second line's word: a plan or a key, from the account itself. */
  kind: "plan" | "key";
  identifier?: string | null;
  /** Nothing when the account has no usage to show (it needs reconnecting): never a placeholder. */
  usage?: ReactNode;
  actions: ReactNode;
  companyBadge?: ReactNode;
  className?: string;
}) {
  const { t } = useTranslation();
  /*
   * THE LAYOUT FOLLOWS THE ROW'S OWN WIDTH, NOT THE WINDOW'S (#467). The row sat in a 520 px side
   * panel on a 1440 px screen: `md:` (a window query) opened the four-column grid with a 20 rem
   * usage column, the name column shrank to nothing and the status chip drew over the usage. A
   * container query asks the thing that is actually narrow.
   */
  return (
    <li
      className={cn(
        "@container border-b border-border last:border-b-0",
        className,
      )}
      data-account-row=""
    >
      <div
        className={cn(
          "grid grid-cols-[1.5rem_minmax(0,1fr)] items-start gap-x-3 gap-y-2 px-4 py-3 @[45rem]:items-center",
          /*
           * USAGE AND ACTIONS SHARE ONE TAIL OF FIXED WIDTH (#467), so every row's usage begins on
           * the same axis whatever its buttons are. Inside it the usage takes what the actions
           * leave: a row with Reconnect has a short reason to show, a row that works has two windows
           * that need the room.
           */
          usage
            ? "@[45rem]:grid-cols-[1.5rem_minmax(0,1fr)_30rem] @[56rem]:grid-cols-[1.5rem_minmax(0,1fr)_32rem]"
            : "@[45rem]:grid-cols-[1.5rem_minmax(0,1fr)_auto]",
        )}
      >
        <span
          aria-hidden="true"
          className="grid size-6 place-items-center rounded-full bg-muted text-xs font-semibold text-muted-foreground"
        >
          {index + 1}
        </span>
        <div className="min-w-0">
          {/*
           * THE NAME GETS THE ROW, AND THE CHIP SITS UNDER IT (#467). Side by side, a long name —
           * a Claude account's e-mail — and the "Needs reconnecting" chip competed for the same
           * line and the name was cut, which is the one thing a person reads to tell accounts
           * apart. The chip below is still first in reading order after the name.
           */}
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
            {name}
            {companyBadge}
          </div>
          {status ? <div className="mt-0.5 flex">{status}</div> : null}
          <small className="block truncate text-xs text-muted-foreground">
            {kind === "plan" ? t("Plan") : t("Key")}
            {identifier ? (
              <>
                {" · "}
                <span>{identifier}</span>
              </>
            ) : null}
          </small>
        </div>
        <div className="contents @[45rem]:flex @[45rem]:min-w-0 @[45rem]:items-center @[45rem]:gap-3">
          {usage ? (
            <div
              className="col-span-2 min-w-0 @[45rem]:flex-1"
              data-account-usage=""
            >
              {usage}
            </div>
          ) : null}
          <div
            className="col-span-2 flex justify-end gap-1 @[45rem]:ml-auto @[45rem]:shrink-0"
            data-account-actions=""
          >
            {actions}
          </div>
        </div>
      </div>
    </li>
  );
}

/** What the row says when a provider's usage could not be read, in the bars' own space. */
export function UsageUnavailable({ reason }: { reason?: string | null }) {
  const { t } = useTranslation();
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            className="inline-flex cursor-help items-center gap-1.5 text-xs text-muted-foreground underline decoration-border underline-offset-4"
            type="button"
          />
        }
      >
        <IconInfoCircle aria-hidden="true" className="size-3.5" />
        {t("Usage unavailable")}
      </TooltipTrigger>
      <TooltipContent>
        {reason ?? t("No usage data for this account")}
      </TooltipContent>
    </Tooltip>
  );
}

/** The usage column: the same bars when the provider reported, the same explanation when not. */
export function UsageCell({
  windows,
  reason,
  markId,
  name,
  reading = false,
}: {
  windows: PlanQuotaWindow[];
  reason?: string | null;
  markId: string | null | undefined;
  name: string;
  /** A provider is still reading; it is not the same as a provider that reported nothing. */
  reading?: boolean;
}) {
  const { t } = useTranslation();
  if (reading)
    return (
      <p className="text-xs text-muted-foreground" role="status">
        {t("Reading usage…")}
      </p>
    );
  if (
    windows.length === 0 ||
    !windows.some((window) => remainingPercent(window) !== null)
  )
    return <UsageUnavailable reason={reason} />;
  return (
    <PlanUsage
      className="w-full"
      empty={t("No usage data for this account")}
      markId={markId}
      name={name}
      showProvider={false}
      windows={windows}
    />
  );
}

export type AccountMenuItem = {
  label: string;
  icon?: ReactNode;
  onSelect: () => void;
};

/** The same four actions on every row: ↑, ↓, the bin and the menu. */
export function AccountActions({
  name,
  busy = false,
  onMoveUp,
  onMoveDown,
  moveUpReason,
  moveDownReason,
  onRemove,
  menu,
}: {
  name: string;
  busy?: boolean;
  onMoveUp?: () => void;
  onMoveDown?: () => void;
  /** Why the move is not available here; shown in a tooltip on the disabled button. */
  moveUpReason?: string;
  moveDownReason?: string;
  onRemove: () => unknown | Promise<unknown>;
  /** Provider actions: Rename, Connect, Disconnect, Refresh usage, Reconnect. */
  menu: AccountMenuItem[];
}) {
  const { t } = useTranslation();
  const [confirming, setConfirming] = useState(false);
  const [removing, setRemoving] = useState(false);

  if (confirming)
    return (
      <div className="flex items-center justify-end gap-1">
        <Button
          disabled={removing || busy}
          onClick={() => {
            setRemoving(true);
            void Promise.resolve(onRemove())
              .then(() => setConfirming(false))
              .catch(() => undefined)
              .finally(() => setRemoving(false));
          }}
          size="sm"
          type="button"
          variant="destructive"
        >
          {removing ? t("Removing…") : t("Remove")}
        </Button>
        <Button
          disabled={removing}
          onClick={() => setConfirming(false)}
          size="sm"
          type="button"
          variant="ghost"
        >
          {t("Cancel")}
        </Button>
      </div>
    );

  return (
    <div className="flex items-center justify-end gap-1">
      <ActionButton
        disabled={busy || !onMoveUp}
        label={t("Move {{name}} up", { name })}
        onClick={onMoveUp}
        reason={onMoveUp ? undefined : moveUpReason}
      >
        <IconArrowUp />
      </ActionButton>
      <ActionButton
        disabled={busy || !onMoveDown}
        label={t("Move {{name}} down", { name })}
        onClick={onMoveDown}
        reason={onMoveDown ? undefined : moveDownReason}
      >
        <IconArrowDown />
      </ActionButton>
      <Button
        aria-label={t("Remove {{name}}", { name })}
        disabled={busy}
        onClick={() => setConfirming(true)}
        size="icon"
        type="button"
        variant="ghost"
      >
        <IconTrash />
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              aria-label={t("More actions for {{name}}", { name })}
              size="icon"
              type="button"
              variant="ghost"
            />
          }
        >
          <IconDots />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {menu.map((item) => (
            <DropdownMenuItem
              className="whitespace-nowrap"
              key={item.label}
              onClick={item.onSelect}
            >
              {item.icon}
              {item.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

function ActionButton({
  children,
  disabled,
  label,
  onClick,
  reason,
}: {
  children: ReactNode;
  disabled: boolean;
  label: string;
  onClick?: () => void;
  reason?: string;
}) {
  const button = (
    <Button
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      size="icon"
      type="button"
      variant="ghost"
    >
      {children}
    </Button>
  );
  if (!disabled || !reason) return button;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            aria-disabled="true"
            aria-label={label}
            className="inline-flex size-8 items-center justify-center rounded-lg text-muted-foreground opacity-50 outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={(event) => event.preventDefault()}
            type="button"
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipContent>{reason}</TooltipContent>
    </Tooltip>
  );
}
