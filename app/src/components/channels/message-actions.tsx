import {
  IconArrowBackUp,
  IconCopy,
  IconDots,
  IconFileText,
  IconFileTypePdf,
  IconMailOpened,
  IconMarkdown,
  IconMoodSmile,
} from "@tabler/icons-react";
import { type ReactNode, useState } from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import i18n from "@/i18n";
import { PICKER_REACTIONS, type ReactionGroup } from "@/lib/reactions";
import { cn } from "@/lib/utils";

/**
 * What a person can do with one message: react, reply, copy, and mark it unread (#474).
 *
 * THREE SURFACES, ONE SET OF ACTIONS. An emoji button and a "…" sit on the message's own line. The
 * emoji button opens the picker in a Popover, which the app positions for us — opening UPWARDS when
 * there is no room below, which is the case for a message near the composer. The "…" opens the menu
 * of the brief: Reply, Copy message, React ▸, Mark unread; on a phone it is a bottom sheet, because a
 * dropdown anchored to a line near the bottom of a phone screen has nowhere to open.
 *
 * NOTHING IS RESERVED. The row is absolutely positioned over the message's own edge, so it takes no
 * height and a conversation of short messages keeps its rhythm. It is invisible until the message is
 * hovered or something inside it has keyboard focus, and always visible on a touch screen.
 *
 * A REACTION IS NOT A TURN. Pressing an emoji saves it and draws the chip; no Bot is asked anything.
 * The next time somebody addresses a Bot in this conversation it is told what people reacted with —
 * which is why the route does not touch the queue.
 */
export function MessageActions({
  align,
  mine,
  onCopy,
  onReply,
  onReact,
  onMarkUnread,
  onSaveAsPage,
  onExportMarkdown,
  onExportPdf,
  onOpenMenu,
  chips,
  copied,
  marked,
  pending,
  time,
  revealed = false,
}: {
  align: "start" | "end";
  /** A message this person wrote: it may be marked unread, and has nobody to reply to. */
  mine: boolean;
  onCopy: () => void;
  /** Absent, there is no "Reply": a group has no per-message reply yet (#474). */
  onReply?: () => void;
  onReact: (emoji: string) => void;
  /** Absent, there is no "Mark unread": only a one-Bot conversation has that pointer. */
  onMarkUnread?: () => void;
  /** Save an assistant text reply as a Live Page (#838). */
  onSaveAsPage?: () => void;
  /** Export an assistant text reply as a `.md` file (#838). */
  onExportMarkdown?: () => void;
  /** Export an assistant text reply as a printable PDF (#838). */
  onExportPdf?: () => void;
  /**
   * The touch menu, anchored to this message (#487). Absent, there is no hidden "…" for the
   * keyboard and VoiceOver; present, a touch screen gets that path and the desktop keeps the
   * dropdown below.
   */
  onOpenMenu?: (rect: DOMRect) => void;
  /** The emoji already on this message, so the picker can draw them pressed. */
  chips: readonly ReactionGroup[];
  copied: boolean;
  marked: boolean;
  pending: boolean;
  /**
   * The server's clock for this message (#490 review). Drawn inside this bar, so it appears with
   * the emoji and reply on hover and costs neither height nor a line of quiet conversation.
   */
  time?: string | null;
  /** The coarse-pointer bar was revealed by a tap on the message (#630 r2). */
  revealed?: boolean;
}) {
  const [picker, setPicker] = useState(false);

  return (
    <div
      className={cn(
        /*
         * BESIDE THE BUBBLE (#630), and above the message only where a narrow mouse cannot give it
         * room. From 900 px the bar sits on the bubble's outer side, bottom-aligned to its last
         * line: left of a person's bubble, right of the Bot's. Below 900 px with a mouse it stays
         * in the old place under the message, in the 12 px gap the transcript now keeps.
         *
         * A coarse pointer also gets the side, because there the bar is only the "…" (see below),
         * and a thumb reaching a message should find it beside the words rather than under them.
         *
         * IT HAS NO CHROME. No border, no shadow, no background — icons over the page, which is what
         * makes them read as controls belonging to the message rather than as a floating card.
         * `e2e/tests/e2e-reacoes-474.test.ts` measures the painted boxes against the bubble, the
         * message above and below, and a code block's Copy.
         */
        "absolute z-10 flex h-6 w-max items-center gap-0.5",
        "top-full",
        align === "end" ? "right-0" : "left-0",
        "min-[900px]:top-auto min-[900px]:bottom-0",
        align === "end"
          ? "min-[900px]:right-full min-[900px]:mr-2"
          : "min-[900px]:left-full min-[900px]:ml-2",
        "[@media(pointer:coarse)]:top-auto [@media(pointer:coarse)]:bottom-0",
        align === "end"
          ? "[@media(pointer:coarse)]:right-full [@media(pointer:coarse)]:mr-2"
          : "[@media(pointer:coarse)]:left-full [@media(pointer:coarse)]:ml-2",
        /*
         * QUIET UNTIL WANTED. A mouse gets the row on hover or when something inside it has keyboard
         * focus; a coarse pointer gets ONLY the "…" (see `Menu`), because a bar of five targets on
         * every message is not what a thumb is for.
         */
        "opacity-0 transition-opacity group-hover/message:opacity-100 focus-within:opacity-100 motion-reduce:transition-none",
        /*
         * A TOUCH SCREEN GETS ONE CONTROL (#474 review, decided): the "…", which opens the sheet that
         * already holds the emoji and the actions. The other buttons are not merely hidden — a hidden
         * button is still a target — they are not drawn at all, below.
         */
        revealed
          ? "[@media(pointer:coarse)]:opacity-100"
          : "[@media(pointer:coarse)]:opacity-0",
      )}
      data-testid="message-actions"
    >
      {align === "start" && time ? <BarTime time={time} /> : null}
      {/*
       * THE ORDER IS THE BRIEF'S (#474 review, decided): react, reply (↩), "…". Reply is a BUTTON
       * here, not a menu item only — the gesture people reach for most after the emoji.
       *
       * ON A TOUCH SCREEN NONE OF THESE IS DRAWN: one control, the "…", whose sheet already holds
       * the emoji and every action. A phone with a bar of four 24px targets on every message is the
       * thing the review named; the sheet is what a thumb gets.
       */}
      <div className="flex items-center gap-0.5 [@media(pointer:coarse)]:hidden">
        <Popover onOpenChange={setPicker} open={picker}>
          <PopoverTrigger
            render={
              <Action
                icon={<IconMoodSmile aria-hidden className="size-4" />}
                label={i18n.t("React")}
                pressed={picker}
              />
            }
          />
          {/* The picker goes above the message: the Popover flips it when there is no room below. */}
          <PopoverContent
            align={align === "end" ? "end" : "start"}
            className="w-auto"
            side="top"
          >
            {/*
             * THE PICKER'S BOX IS THE EMOJI'S BOX (#474 review). Four columns, `w-max`, and
             * `w-auto` on the PopoverContent above — that element is the one with a fixed width,
             * which is why the first fix (on the fieldset alone) left the empty strip at 390.
             */}
            <fieldset
              aria-label={i18n.t("Reactions")}
              className="m-0 grid w-max grid-cols-4 gap-1 border-0 p-0"
              style={{ inlineSize: "max-content" }}
            >
              {PICKER_REACTIONS.map((emoji) => {
                const chosen = chips.find((chip) => chip.emoji === emoji);
                return (
                  <button
                    aria-label={i18n.t("React with {{emoji}}", { emoji })}
                    aria-pressed={chosen?.mine === true}
                    className={cn(
                      "grid size-10 place-items-center rounded-md text-xl outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring",
                      chosen?.mine === true && "bg-muted",
                    )}
                    disabled={pending}
                    key={emoji}
                    onClick={() => {
                      onReact(emoji);
                      setPicker(false);
                    }}
                    type="button"
                  >
                    {emoji}
                  </button>
                );
              })}
            </fieldset>
          </PopoverContent>
        </Popover>
        {!mine && onReply ? (
          <Action
            icon={<IconArrowBackUp aria-hidden className="size-4" />}
            label={i18n.t("Reply")}
            onClick={onReply}
          />
        ) : null}
      </div>
      {/*
       * A TOUCH SCREEN'S ONE PATH TO THE MENU, INVISIBLE UNTIL FOCUS (#487 review). The hold opens
       * it for a finger; this button is what VoiceOver and a keyboard reach, and it draws nothing
       * until somebody is on it. A fine pointer gets the dropdown below instead.
       */}
      {onOpenMenu ? (
        <button
          aria-haspopup="dialog"
          aria-label={i18n.t("More message options")}
          className={cn(
            "sr-only focus:not-sr-only focus:absolute focus:bottom-0 focus:left-0 focus:z-20 focus:inline-flex focus:size-6 focus:items-center focus:justify-center focus:rounded-md focus:bg-background focus:text-muted-foreground focus:ring-2 focus:ring-ring [@media(pointer:fine)]:hidden",
            /*
             * At rest the coarse bar is invisible and this stays sr-only, so VoiceOver and a
             * keyboard still reach it; a tap reveals the bar and the control with it (#630 r2).
             */
            revealed &&
              "[@media(pointer:coarse)]:not-sr-only [@media(pointer:coarse)]:relative [@media(pointer:coarse)]:inline-flex [@media(pointer:coarse)]:size-6 [@media(pointer:coarse)]:justify-center",
          )}
          onClick={(event) => {
            const row = event.currentTarget.closest("[data-message-id]");
            if (row) onOpenMenu(row.getBoundingClientRect());
          }}
          type="button"
        >
          <IconDots aria-hidden className="size-4" />
        </button>
      ) : null}
      <div className="contents [@media(pointer:coarse)]:hidden">
        <Menu
          align={align}
          copied={copied}
          marked={marked}
          mine={mine}
          onCopy={onCopy}
          onExportMarkdown={onExportMarkdown}
          onExportPdf={onExportPdf}
          onMarkUnread={onMarkUnread}
          onReact={onReact}
          onReply={onReply}
          onSaveAsPage={onSaveAsPage}
        />
      </div>
      {align === "end" && time ? <BarTime time={time} /> : null}
    </div>
  );
}

/**
 * The message's clock, in the row that only appears when the message is wanted (#490 review).
 *
 * IT IS NOT DRAWN AT REST. The clock used to sit under every line and beside every person's bubble,
 * which made a quiet conversation read as a log. It now shares the hover bar with the emoji and
 * reply: visible when the line is hovered or something in it has focus, gone otherwise. The bar is
 * absolute, so the time reserves no height or width either.
 *
 * THE PHONE KEEPS IT IN THE SHEET. A coarse pointer has no hover; the hold already opens the
 * message sheet, and the time is drawn there instead (see `TouchMessageMenu`).
 */
function BarTime({ time }: { time: string }) {
  return (
    <time className="px-1 text-[11px] text-muted-foreground tabular-nums [@media(pointer:coarse)]:hidden">
      {time}
    </time>
  );
}

/** One item of the menu, as the shape both surfaces draw: an icon, the words, and what to do. */
type MenuItem = { icon: ReactNode; label: string; onSelect: () => void };

/**
 * The "…" menu on a fine pointer: the dropdown the app already uses everywhere else.
 *
 * THE TOUCH MENU IS ITS OWN COMPONENT (#487). It is anchored to the message, keeps the message in
 * view and has the emoji in one row; a bottom sheet put both away and is gone from here. The items
 * below are still written once, for the surface that remains.
 */
function Menu({
  align,
  mine,
  onCopy,
  onReply,
  onReact,
  onMarkUnread,
  onSaveAsPage,
  onExportMarkdown,
  onExportPdf,
  copied,
  marked,
}: {
  align: "start" | "end";
  mine: boolean;
  onCopy: () => void;
  onReply?: () => void;
  onReact: (emoji: string) => void;
  onMarkUnread?: () => void;
  onSaveAsPage?: () => void;
  onExportMarkdown?: () => void;
  onExportPdf?: () => void;
  copied: boolean;
  marked: boolean;
}) {
  const [open, setOpen] = useState(false);
  const items: MenuItem[] = [
    ...(!mine && onReply
      ? [
          {
            icon: <IconArrowBackUp aria-hidden className="size-4" />,
            label: i18n.t("Reply"),
            onSelect: onReply,
          },
        ]
      : []),
    {
      icon: <IconCopy aria-hidden className="size-4" />,
      label: copied ? i18n.t("Copied") : i18n.t("Copy message"),
      onSelect: onCopy,
    },
    ...(onMarkUnread
      ? [
          {
            icon: <IconMailOpened aria-hidden className="size-4" />,
            label: marked ? i18n.t("Marked unread") : i18n.t("Mark unread"),
            onSelect: onMarkUnread,
          },
        ]
      : []),
    ...(!mine && onSaveAsPage
      ? [
          {
            icon: <IconFileText aria-hidden className="size-4" />,
            label: i18n.t("Save as Page"),
            onSelect: onSaveAsPage,
          },
        ]
      : []),
    ...(!mine && onExportMarkdown
      ? [
          {
            icon: <IconMarkdown aria-hidden className="size-4" />,
            label: i18n.t("Export Markdown (.md)"),
            onSelect: onExportMarkdown,
          },
        ]
      : []),
    ...(!mine && onExportPdf
      ? [
          {
            icon: <IconFileTypePdf aria-hidden className="size-4" />,
            label: i18n.t("Export PDF"),
            onSelect: onExportPdf,
          },
        ]
      : []),
  ];
  const trigger = (
    <Action
      icon={<IconDots aria-hidden className="size-4" />}
      label={i18n.t("More message options")}
    />
  );
  return (
    <DropdownMenu onOpenChange={setOpen} open={open}>
      <DropdownMenuTrigger render={trigger} />
      <DropdownMenuContent
        align={align === "end" ? "end" : "start"}
        className="w-max whitespace-nowrap"
        side="top"
      >
        {/*
         * THE EMOJI IN THE MENU TOO, as one row: the brief's "Reagir ▸" is this, drawn flat so the
         * menu stays two groups instead of a submenu that costs another click. The toolbar's own emoji
         * button is the quick route; this is the discoverable one.
         */}
        <div className="flex items-center gap-0.5 px-1 pb-1">
          {PICKER_REACTIONS.slice(0, 4).map((emoji) => (
            <button
              aria-label={i18n.t("React with {{emoji}}", { emoji })}
              className="grid size-8 place-items-center rounded-md text-base outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
              key={emoji}
              onClick={() => {
                onReact(emoji);
                setOpen(false);
              }}
              type="button"
            >
              {emoji}
            </button>
          ))}
        </div>
        {items.map((item) => (
          <DropdownMenuItem
            className="whitespace-nowrap"
            key={item.label}
            onClick={() => {
              item.onSelect();
              setOpen(false);
            }}
          >
            {item.icon}
            {item.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** One small control: an icon with a word a screen reader reads and a tooltip a person sees. */
function Action({
  icon,
  label,
  pressed,
  ...props
}: React.ComponentProps<"button"> & {
  icon: ReactNode;
  label: string;
  pressed?: boolean;
}) {
  return (
    <button
      {...props}
      aria-label={label}
      aria-pressed={pressed}
      /*
       * 24px, WITH A 16px ICON (#474 review, decided). The row has to fit the gap between two
       * messages, which is 24, or it lands on the next one's first line; and every control in it is
       * the same size, which the first version got wrong — react was 24 and the rest 16, so the
       * emoji looked like a different kind of control from the arrow beside it. A touch screen never
       * sees this row: only the "…", whose target is widened by `::after`.
       */
      className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      title={label}
      type="button"
    >
      {icon}
    </button>
  );
}

/**
 * The chips under a message: one per emoji, with its count, pressed when the reader put it there.
 *
 * THE COUNT IS ALWAYS SHOWN, even at one: a chip without a number reads as a badge rather than as
 * "somebody reacted", and the number is what changes when another person joins in.
 */
export function MessageReactions({
  groups,
  onToggle,
}: {
  groups: readonly ReactionGroup[];
  onToggle: (emoji: string) => void;
}) {
  if (groups.length === 0) return null;
  return (
    <div className="mt-1 flex flex-wrap items-center gap-1">
      {groups.map((group) => (
        <button
          aria-label={i18n.t("{{emoji}}, {{count}} reactions", {
            emoji: group.emoji,
            count: group.count,
          })}
          aria-pressed={group.mine}
          className={cn(
            "inline-flex h-6 items-center gap-1 rounded-full border px-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring",
            group.mine
              ? "border-ring/60 bg-foreground/10 text-foreground"
              : "border-border bg-foreground/5 text-foreground/70 hover:bg-foreground/10",
          )}
          key={group.emoji}
          onClick={() => onToggle(group.emoji)}
          title={group.people.join(", ")}
          type="button"
        >
          <span aria-hidden>{group.emoji}</span>
          <span className="tabular-nums">{group.count}</span>
        </button>
      ))}
    </div>
  );
}
