import {
  IconArrowBackUp,
  IconCopy,
  IconCursorText,
  IconFileText,
  IconFileTypePdf,
  IconMailOpened,
  IconMarkdown,
  IconMoodPlus,
} from "@tabler/icons-react";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import i18n from "@/i18n";
import { REACTIONS, type ReactionGroup } from "@/lib/reactions";
import { cn } from "@/lib/utils";

/**
 * The phone's message sheet (#487, Atlas 25/11).
 *
 * A BOTTOM SHEET, NOT A MENU BESIDE THE BUBBLE. The reaction strip, the 18-reaction grid behind
 * "more" and the two action blocks live in one surface that rises from the bottom; the held message
 * stays in the conversation, marked under the scrim, and is never cloned. The gesture — pull,
 * scroll, 430ms hold — is not touched here: this component only answers `onLongPress`.
 *
 * DRAG FOLLOWS THE FINGER WITHOUT REACT. A native non-passive touch listener moves the surface with
 * `transform`; the component does not render during the drag. A short drag springs back; past 25%
 * of the height, or a flick over 0.5 px/ms, it closes.
 *
 * THE OPENING TOUCH DOES NOT CHOOSE ANYTHING. A 300ms guard covers the release that opened the
 * sheet; a new press arms the reactions and actions.
 */
export type TouchMenuAnchor = {
  messageId: string;
  said: string;
  align: "start" | "end";
  mine?: boolean;
  interim?: boolean;
  preview?: ReactNode;
  rect: DOMRect;
};

/** The first eleven plus "more"; the grid behind it is the whole list, in the same sheet. */
const FIRST_ROW = REACTIONS.slice(0, 11);

function ReactionButton({
  emoji,
  chosen,
  disabled,
  onPick,
}: {
  emoji: string;
  chosen: boolean;
  disabled: boolean;
  onPick: () => void;
}) {
  return (
    <button
      aria-label={i18n.t("React with {{emoji}}", { emoji })}
      aria-pressed={chosen}
      className={cn(
        "grid size-12 shrink-0 place-items-center rounded-full bg-bg-hover text-[26px] leading-none outline-none",
        "focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        chosen && "bg-bg-selected ring-[1.5px] ring-brand-violet",
      )}
      disabled={disabled}
      onClick={onPick}
      type="button"
    >
      {emoji}
    </button>
  );
}

function ActionRow({
  icon,
  label,
  onSelect,
  divider,
}: {
  icon: ReactNode;
  label: string;
  onSelect: () => void;
  divider?: boolean;
}) {
  return (
    <button
      className={cn(
        "relative flex h-[52px] w-full items-center gap-3 px-4 text-left text-[15px] leading-[22px] outline-none",
        "text-(--text-strong) focus-visible:bg-bg-selected active:bg-bg-selected [&_svg]:size-5 [&_svg]:shrink-0 [&_svg]:text-(--icon-default)",
        divider &&
          "before:absolute before:top-0 before:right-0 before:left-12 before:h-px before:bg-(--border-strong)",
      )}
      data-sheet-row
      onClick={onSelect}
      type="button"
    >
      {icon}
      <span className="min-w-0 flex-1 truncate">{label}</span>
    </button>
  );
}

function ActionBlock({ children }: { children: ReactNode }) {
  return (
    <div className="overflow-hidden rounded-xl bg-bg-hover" data-sheet-block>
      {children}
    </div>
  );
}

export function TouchMessageMenu({
  chips,
  copied,
  marked,
  canReply,
  canMarkUnread,
  pending,
  time,
  onReply,
  onCopy,
  onSelectText,
  onMarkUnread,
  onSaveAsPage,
  onExportMarkdown,
  onExportPdf,
  onReact,
  onClose,
}: {
  anchor: TouchMenuAnchor;
  chips: readonly ReactionGroup[];
  copied: boolean;
  marked: boolean;
  canReply: boolean;
  canMarkUnread: boolean;
  pending: boolean;
  /** The server's clock for this message (#490 review); absent when it never timed it. */
  time?: string | null;
  onReply: () => void;
  onCopy: () => void;
  onSelectText: () => void;
  onMarkUnread: () => void;
  /** Save an assistant text reply as a Live Page (#838). */
  onSaveAsPage?: () => void;
  /** Export an assistant text reply as a `.md` file (#838). */
  onExportMarkdown?: () => void;
  /** Export an assistant text reply as a printable PDF (#838). */
  onExportPdf?: () => void;
  onReact: (emoji: string) => void;
  onClose: () => void;
}) {
  const [grid, setGrid] = useState(false);
  const [closing, setClosing] = useState(false);
  const [copiedHere, setCopiedHere] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{
    id: number;
    startY: number;
    lastY: number;
    lastT: number;
    dy: number;
    velocity: number;
    active: boolean;
    fromHandle: boolean;
  } | null>(null);
  const chosen = new Set(
    chips.filter((chip) => chip.mine).map((chip) => chip.emoji),
  );

  /* The iPhone keyboard gives the sheet its room; the open quote in the composer does not change. */
  useEffect(() => {
    const active = document.activeElement;
    if (
      active instanceof HTMLElement &&
      active.closest('[contenteditable="true"]')
    ) {
      active.blur();
    }
  }, []);

  const requestClose = useCallback(() => {
    setClosing(true);
  }, []);
  useEffect(() => {
    if (!closing) return;
    const timer = window.setTimeout(onClose, 200);
    return () => window.clearTimeout(timer);
  }, [closing, onClose]);

  /*
   * THE DRAG. A finger that starts on the handle, or on the body while the inner scroll is at the
   * top and moves down, follows the surface 1:1. Upward movement is the content's scroll. The
   * listeners are attached by a callback ref: the sheet's portal mounts after this component's
   * first effect, and an effect ran before the ref was there.
   */
  const detach = useRef<(() => void) | null>(null);
  const setSurface = useCallback(
    (node: HTMLDivElement | null) => {
      detach.current?.();
      detach.current = null;
      if (!node) return;
      const scroller = scrollRef.current;
      const start = (event: TouchEvent) => {
        if (event.touches.length !== 1) return;
        const touch = event.touches[0];
        if (!touch) return;
        const target = event.target as Element | null;
        const fromHandle = Boolean(target?.closest("[data-sheet-handle]"));
        const atTop = (scroller?.scrollTop ?? 0) <= 0;
        if (!fromHandle && !atTop) return;
        drag.current = {
          id: touch.identifier,
          startY: touch.clientY,
          lastY: touch.clientY,
          lastT: performance.now(),
          dy: 0,
          velocity: 0,
          active: false,
          fromHandle,
        };
      };
      const move = (event: TouchEvent) => {
        const current = drag.current;
        const touch = event.touches[0];
        if (!current || !touch || touch.identifier !== current.id) return;
        const dy = touch.clientY - current.startY;
        const now = performance.now();
        if (!current.active) {
          if (dy < 6) return;
          current.active = true;
          node.style.transition = "none";
        }
        event.preventDefault();
        const dt = Math.max(1, now - current.lastT);
        current.velocity = (dy - current.dy) / dt;
        current.dy = Math.max(0, dy);
        current.lastY = touch.clientY;
        current.lastT = now;
        node.style.transform = `translateY(${current.dy}px)`;
      };
      const end = () => {
        const current = drag.current;
        drag.current = null;
        if (!current?.active) return;
        const height = node.getBoundingClientRect().height || 1;
        const fast = current.dy > 24 && current.velocity > 0.5;
        const far = current.dy > height * 0.25;
        if (fast || far) {
          node.style.transition = "transform 180ms ease-in";
          node.style.transform = `translateY(${height}px)`;
          window.setTimeout(requestClose, 160);
        } else {
          node.style.transition =
            "transform 220ms cubic-bezier(0.22, 1, 0.36, 1)";
          node.style.transform = "translateY(0)";
        }
      };
      node.addEventListener("touchstart", start, { passive: true });
      node.addEventListener("touchmove", move, { passive: false });
      node.addEventListener("touchend", end, { passive: true });
      node.addEventListener("touchcancel", end, { passive: true });
      detach.current = () => {
        node.removeEventListener("touchstart", start);
        node.removeEventListener("touchmove", move);
        node.removeEventListener("touchend", end);
        node.removeEventListener("touchcancel", end);
      };
    },
    [requestClose],
  );

  const pick = (emoji: string) => {
    if (pending) return;
    onReact(emoji);
    requestClose();
  };
  const copy = () => {
    onCopy();
    setCopiedHere(true);
    window.setTimeout(requestClose, 1_300);
  };

  return (
    <Sheet
      onOpenChange={(open) => {
        if (!open) requestClose();
      }}
      open={!closing}
    >
      <SheetContent
        className={cn(
          "max-h-[min(640px,calc(100svh-16px))] gap-0 border-0 bg-transparent! p-0 shadow-none!",
          "data-[side=bottom]:data-starting-style:translate-y-full data-[side=bottom]:data-ending-style:translate-y-full",
          "data-[side=bottom]:transition-transform data-[side=bottom]:duration-300 data-[side=bottom]:ease-[cubic-bezier(0.22,1,0.36,1)]",
          "data-[side=bottom]:data-ending-style:duration-[180ms] data-[side=bottom]:data-ending-style:ease-in",
          "data-[side=bottom]:bottom-[calc(env(safe-area-inset-bottom,0px)+8px)]",
        )}
        data-slot="dialog-content"
        initialFocus={false}
        overlayClassName="bg-[var(--overlay-scrim)] duration-200 supports-backdrop-filter:backdrop-blur-none"
        showCloseButton={false}
        side="bottom"
        variant="inset"
      >
        <SheetTitle className="sr-only">{i18n.t("Message actions")}</SheetTitle>
        <div
          className="relative rounded-[28px] border border-border-default bg-bg-surface px-2 pt-2 pb-5 text-(--text-default) shadow-[0_-8px_48px_rgb(15_18_26/0.18)] dark:bg-bg-canvas dark:shadow-[0_-8px_48px_rgb(0_0_0/0.5)]"
          data-sheet-surface
          ref={setSurface}
        >
          <div className="relative mx-auto h-1 w-9">
            <div
              className="h-1 w-9 rounded-full bg-(--border-strong) dark:bg-(--text-faint)"
              data-sheet-bar
            />
            {/* The bar is 4px; the touch target around it is 44. */}
            <div
              className="absolute -inset-x-4 -inset-y-5 touch-none"
              data-sheet-handle
            />
          </div>
          {time ? (
            /*
             * THE PHONE'S CLOCK (#490 review). A finger has no hover, so the time a mouse finds in
             * the actions bar lives here, on the surface the hold already opens. It sits in the
             * corner rather than in the flow: the measured spacing of the sheet (#487) does not
             * move, and the conversation itself stays clean at rest.
             */
            <p className="absolute top-2.5 right-5 text-[11px] text-(--text-muted) tabular-nums">
              <span className="sr-only">
                {i18n.t("Sent at {{time}}", { time })}
              </span>
              <time aria-hidden="true">{time}</time>
            </p>
          ) : null}
          <div
            className="max-h-[calc(640px-44px)] overflow-y-auto overscroll-contain"
            ref={scrollRef}
          >
            <fieldset
              aria-label={grid ? i18n.t("More reactions") : i18n.t("Reactions")}
              className="m-0 mt-5 grid grid-cols-6 gap-3 border-0 px-2"
              data-sheet-reactions
            >
              {grid
                ? REACTIONS.map((emoji) => (
                    <ReactionButton
                      chosen={chosen.has(emoji)}
                      disabled={pending}
                      emoji={emoji}
                      key={emoji}
                      onPick={() => pick(emoji)}
                    />
                  ))
                : [
                    ...FIRST_ROW.map((emoji) => (
                      <ReactionButton
                        chosen={chosen.has(emoji)}
                        disabled={pending}
                        emoji={emoji}
                        key={emoji}
                        onPick={() => pick(emoji)}
                      />
                    )),
                    <button
                      aria-label={i18n.t("More reactions")}
                      className="grid size-12 place-items-center rounded-full bg-bg-hover text-(--text-muted) outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                      key="more"
                      onClick={() => setGrid(true)}
                      type="button"
                    >
                      <IconMoodPlus aria-hidden className="size-[22px]" />
                    </button>,
                  ]}
            </fieldset>
            <div className="mt-5 flex flex-col gap-3 px-2">
              {canReply || (canMarkUnread && !pending) ? (
                <ActionBlock>
                  {canReply ? (
                    <ActionRow
                      icon={<IconArrowBackUp aria-hidden />}
                      label={i18n.t("Reply")}
                      onSelect={() => {
                        onReply();
                        requestClose();
                      }}
                    />
                  ) : null}
                  {canMarkUnread && !pending ? (
                    <ActionRow
                      divider={canReply}
                      icon={<IconMailOpened aria-hidden />}
                      label={
                        marked ? i18n.t("Marked unread") : i18n.t("Mark unread")
                      }
                      onSelect={() => {
                        onMarkUnread();
                        requestClose();
                      }}
                    />
                  ) : null}
                </ActionBlock>
              ) : null}
              <ActionBlock>
                <ActionRow
                  icon={<IconCopy aria-hidden />}
                  label={
                    copiedHere || copied
                      ? i18n.t("Copied")
                      : i18n.t("Copy message")
                  }
                  onSelect={copy}
                />
                <ActionRow
                  divider
                  icon={<IconCursorText aria-hidden />}
                  label={i18n.t("Select text")}
                  onSelect={() => {
                    onSelectText();
                    requestClose();
                  }}
                />
              </ActionBlock>
              {onSaveAsPage || onExportMarkdown || onExportPdf ? (
                <ActionBlock>
                  {onSaveAsPage ? (
                    <ActionRow
                      icon={<IconFileText aria-hidden />}
                      label={i18n.t("Save as Page")}
                      onSelect={() => {
                        onSaveAsPage();
                        requestClose();
                      }}
                    />
                  ) : null}
                  {onExportMarkdown ? (
                    <ActionRow
                      divider={Boolean(onSaveAsPage)}
                      icon={<IconMarkdown aria-hidden />}
                      label={i18n.t("Export Markdown (.md)")}
                      onSelect={() => {
                        onExportMarkdown();
                        requestClose();
                      }}
                    />
                  ) : null}
                  {onExportPdf ? (
                    <ActionRow
                      divider={Boolean(onSaveAsPage || onExportMarkdown)}
                      icon={<IconFileTypePdf aria-hidden />}
                      label={i18n.t("Export PDF")}
                      onSelect={() => {
                        onExportPdf();
                        requestClose();
                      }}
                    />
                  ) : null}
                </ActionBlock>
              ) : null}
            </div>
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}
