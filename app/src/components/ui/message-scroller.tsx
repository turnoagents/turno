import {
  MessageScroller as MessageScrollerPrimitive,
  useMessageScroller,
  useMessageScrollerScrollable,
  useMessageScrollerVisibility,
} from "@shadcn/react/message-scroller";
import { IconArrowDown } from "@tabler/icons-react";
import type * as React from "react";
import { useCallback, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

function MessageScrollerProvider(
  props: React.ComponentProps<typeof MessageScrollerPrimitive.Provider>,
) {
  return <MessageScrollerPrimitive.Provider {...props} />;
}

function MessageScroller({
  className,
  children,
  ...props
}: React.ComponentProps<typeof MessageScrollerPrimitive.Root>) {
  return (
    <MessageScrollerPrimitive.Root
      data-slot="message-scroller"
      className={cn(
        "group/message-scroller relative flex size-full min-h-0 flex-col overflow-hidden",
        className,
      )}
      {...props}
    >
      {children}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-6 bg-gradient-to-t from-background to-transparent"
        data-slot="message-scroller-fade-bottom"
      />
    </MessageScrollerPrimitive.Root>
  );
}

function MessageScrollerViewport({
  className,
  tabIndex,
  ...props
}: React.ComponentProps<typeof MessageScrollerPrimitive.Viewport>) {
  // The primitive is always a tab stop so the keyboard can scroll it. One with nothing to scroll,
  // like a conversation that has not started, is a stop between the To: field and the composer.
  const scrollable = useMessageScrollerScrollable();
  // `overscroll-none`, not `-contain`: in the Mac app (WebKit) a pull past the last reply stretched
  // the conversation and sprang it back, so it looked as if there were more below (CEO, 05/12).
  return (
    <MessageScrollerPrimitive.Viewport
      data-slot="message-scroller-viewport"
      tabIndex={tabIndex ?? (scrollable.start || scrollable.end ? 0 : -1)}
      className={cn(
        "size-full min-h-0 min-w-0 scrollbar-thin scrollbar-gutter-stable overflow-x-hidden overflow-y-auto overscroll-none contain-content data-autoscrolling:scrollbar-thumb-transparent data-autoscrolling:scrollbar-track-transparent",
        className,
      )}
      {...props}
    />
  );
}

/**
 * KEEP THE ROOM THE SCROLLER MADE FOR A TURN UNTIL SOMETHING FILLS IT.
 *
 * When a person sends a message, the scroller lifts it to the top of the view and puts a spacer
 * under it, so the reply streams into empty room below the question instead of pushing the
 * conversation up. The scroller gives that room back the moment anything asks it to scroll to the
 * end: it hides the spacer and then scrolls to what is left. A view standing at the end is standing
 * in that room, so the conversation got shorter under it and the browser pulled everything down by
 * the spacer's height in one frame. The reply jumped from the top of the view to sit on the
 * composer. A touch of the trackpad after a reply was enough, because a downward wheel at the end
 * asks for the end (see `follow-intent.tsx`), and so does the scroller's own following once any
 * input has moved it off the anchored turn.
 *
 * So the content keeps the height the room gave it. Whenever the spacer is shown, the content's
 * least height is set to where the room ends; when the scroller hides the spacer, that least height
 * stays. Going to the end then lands exactly where the view already is, and nothing moves. The room
 * is only ever used up by the reply growing into it, or replaced by the room for the next turn,
 * which ends further down.
 *
 * Observed rather than computed, because the spacer is the scroller's: it writes the spacer's
 * height and `hidden` itself, and this only reads them. A mutation observer runs before the next
 * frame is painted, so the least height is in place before anything can scroll to the end.
 *
 * Ported from CopilotKit/OpenBot, #1498 (MIT); see NOTICE and LICENSE-MIT-COPILOTKIT.
 */
function holdTheRoom(content: HTMLDivElement): () => void {
  const spacer = content.querySelector<HTMLElement>(
    ":scope > [data-message-scroller-spacer]",
  );
  if (!spacer) return () => {};
  /** The turn the room was last decided for, and whether it gets any. */
  let decided: { turn: Element | null; room: boolean } | null = null;
  const hold = () => {
    if (spacer.hidden) {
      decided = null;
      return;
    }
    const turn = lastAnchor(content);
    if (decided === null || decided.turn !== turn) {
      decided = { turn, room: !fitsInView(content, spacer) };
    }
    if (!decided.room) {
      if (spacer.style.height !== "0px") spacer.style.height = "0px";
      return;
    }
    const end =
      spacer.getBoundingClientRect().bottom -
      content.getBoundingClientRect().top +
      (Number.parseFloat(getComputedStyle(content).paddingBottom) || 0);
    content.style.minHeight = `max(100%, ${end}px)`;
  };
  const observer = new MutationObserver(hold);
  observer.observe(spacer, {
    attributes: true,
    attributeFilter: ["hidden", "style"],
  });

  /*
   * THE ROOM IS GIVEN BACK AS THE READER LEAVES IT (CEO, 05/12: "não tenha como descer mais que a
   * última resposta"). A short reply leaves most of the room empty, and the least height kept it
   * there: from anywhere above, the reader could scroll down into blank space under the last reply.
   * Once the scroller has hidden the spacer, every scroll lowers the least height to the larger of
   * the conversation's real end and the bottom of the view. What the reader is looking at never
   * moves, and what is below it can only shrink, down to the last reply.
   */
  const viewport = content.parentElement;
  let frame = 0;
  const giveBack = () => {
    frame = 0;
    if (!spacer.hidden || !content.style.minHeight || !viewport) return;
    const end = contentEnd(content, spacer);
    const seen = viewport.scrollTop + viewport.clientHeight;
    const least = Math.ceil(Math.max(end, seen));
    if (least >= content.getBoundingClientRect().height - 0.5) return;
    content.style.minHeight =
      least <= viewport.clientHeight + 0.5 ? "" : `max(100%, ${least}px)`;
  };
  const onScroll = () => {
    if (frame === 0) frame = requestAnimationFrame(giveBack);
  };
  viewport?.addEventListener("scroll", onScroll, { passive: true });
  return () => {
    observer.disconnect();
    viewport?.removeEventListener("scroll", onScroll);
    if (frame !== 0) cancelAnimationFrame(frame);
  };
}

/**
 * THE LINE BEING READ STAYS WHERE IT IS WHEN SOMETHING ABOVE IT CHANGES (CEO, 05/12: "o chat do
 * nada sobe na conversa", "os textos dão umas piscadas").
 *
 * Chromium does this itself (`overflow-anchor`); the Mac app's engine, WebKit, does not. So in the
 * app, every change above the view moved the text under a reader who had not touched anything: the
 * day separator taken off the top of the drawn rows when an older page from the server landed
 * (44 px), the loading pill's room (32 px), a block above growing or shrinking.
 *
 * Kept here, after the scroller has had its say: the row nearest the top of the view and its offset
 * are noted whenever the reader scrolls, and after any change to the rows or their sizes the view is
 * moved by however far that row went. Not when the view is at the end, where the scroller follows
 * the newest reply; and not when anything else has moved the view since the note (the scroller
 * holding a prepend, lifting a sent turn, going to the end, a jump from the rail): that scroll is
 * the one that counts.
 */
function keepTheReadersPlace(content: HTMLDivElement): () => void {
  const viewport = content.parentElement;
  if (!viewport) return () => {};
  let note: { row: Element; offset: number; scrollTop: number } | null = null;
  const take = () => {
    note = null;
    const top = viewport.getBoundingClientRect().top;
    if (
      viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <=
      AT_END_PX
    )
      return;
    for (const row of content.querySelectorAll(":scope > [data-message-id]")) {
      if (row.getBoundingClientRect().bottom <= top) continue;
      /*
       * Into the row, down to the smallest thing that crosses the top of the view, as Chromium picks
       * its anchor: a work block can be taller than the screen, and a change inside it above the
       * view does not move the block's own top.
       */
      let at: Element = row;
      for (let depth = 0; depth < 24; depth += 1) {
        const inner = firstCrossing(at, top);
        if (inner === null) break;
        at = inner;
      }
      note = {
        row: at,
        offset: at.getBoundingClientRect().top - top,
        scrollTop: viewport.scrollTop,
      };
      return;
    }
  };
  const hold = () => {
    const held = note;
    if (held?.row.isConnected && viewport.scrollTop === held.scrollTop) {
      const moved =
        held.row.getBoundingClientRect().top -
        viewport.getBoundingClientRect().top -
        held.offset;
      if (Math.abs(moved) > 0.5) viewport.scrollTop += moved;
    }
    take();
  };
  /*
   * Noted in the scroll itself, not a frame later: the scroll that brings the reader near the top is
   * the one that asks for the older page and puts the pill up, and that change lands before the next
   * frame. Scroll events come at most once a frame, so this reads the layout once a frame.
   */
  const onScroll = take;
  // Queued, so it runs after every observer of the same change, the scroller's included: see `hold`.
  const rows = new MutationObserver(() => queueMicrotask(hold));
  rows.observe(content, { childList: true });
  const sizes =
    typeof ResizeObserver === "undefined" ? null : new ResizeObserver(hold);
  // The border box: the loading pill's room is padding, which the content box does not see.
  sizes?.observe(content, { box: "border-box" });
  viewport.addEventListener("scroll", onScroll, { passive: true });
  take();
  return () => {
    rows.disconnect();
    sizes?.disconnect();
    viewport.removeEventListener("scroll", onScroll);
  };
}

/** Within this many pixels of the end the scroller follows the reply; the place is not held there. */
const AT_END_PX = 8;

/**
 * The first child of `parent` with a box that reaches below `top`, looking through `display:
 * contents` wrappers, which have no box of their own.
 */
function firstCrossing(parent: Element, top: number): Element | null {
  for (const child of parent.children) {
    if (getComputedStyle(child).display === "contents") {
      const inner = firstCrossing(child, top);
      if (inner !== null) return inner;
      continue;
    }
    const box = child.getBoundingClientRect();
    if (box.height > 0 && box.bottom > top) return child;
  }
  return null;
}

/** Where the conversation itself ends, without any room: its lowest row plus the bottom padding. */
function contentEnd(content: HTMLElement, spacer: HTMLElement): number {
  const top = content.getBoundingClientRect().top;
  let bottom = 0;
  for (const child of content.children) {
    if (child === spacer) continue;
    // A `display: contents` block has no box of its own; its children are the rows.
    const boxes =
      getComputedStyle(child).display === "contents" ? child.children : [child];
    for (const box of boxes)
      bottom = Math.max(bottom, box.getBoundingClientRect().bottom - top);
  }
  return (
    bottom + (Number.parseFloat(getComputedStyle(content).paddingBottom) || 0)
  );
}

/** The newest row a turn can be lifted to: the scroller lifts the newest one it finds. */
function lastAnchor(content: HTMLElement): Element | null {
  const anchors = content.querySelectorAll(
    ':scope > [data-scroll-anchor="true"]',
  );
  return anchors[anchors.length - 1] ?? null;
}

/** Whether everything in the conversation, without any room, is within the height of the view. */
function fitsInView(content: HTMLElement, spacer: HTMLElement): boolean {
  const viewport = content.parentElement;
  if (!viewport) return false;
  return contentEnd(content, spacer) <= viewport.clientHeight + 0.5;
}

function MessageScrollerContent({
  className,
  ref,
  ...props
}: React.ComponentProps<typeof MessageScrollerPrimitive.Content>) {
  /*
   * Released on the call with `null`, not by returning a cleanup: the primitive forwards this ref
   * through its own callback, which drops whatever a ref callback returns.
   */
  const release = useRef<(() => void) | null>(null);
  const content = useCallback(
    (element: HTMLDivElement | null) => {
      release.current?.();
      if (element) {
        const room = holdTheRoom(element);
        const place = keepTheReadersPlace(element);
        release.current = () => {
          room();
          place();
        };
      } else release.current = null;
      if (typeof ref === "function") ref(element);
      else if (ref) ref.current = element;
    },
    [ref],
  );
  return (
    <MessageScrollerPrimitive.Content
      data-slot="message-scroller-content"
      className={cn("flex h-max min-h-full flex-col gap-3", className)}
      ref={content}
      {...props}
    />
  );
}

function MessageScrollerItem({
  className,
  scrollAnchor = false,
  ...props
}: React.ComponentProps<typeof MessageScrollerPrimitive.Item>) {
  return (
    <MessageScrollerPrimitive.Item
      data-slot="message-scroller-item"
      scrollAnchor={scrollAnchor}
      className={cn(
        // Do not use `content-visibility: auto`: short transcripts can reserve item height without
        // painting the message until a scroll/resize forces it.
        "min-w-0 shrink-0",
        className,
      )}
      {...props}
    />
  );
}

function MessageScrollerButton({
  direction = "end",
  className,
  children,
  render,
  variant = "secondary",
  size = "icon-sm",
  ...props
}: React.ComponentProps<typeof MessageScrollerPrimitive.Button> &
  Pick<React.ComponentProps<typeof Button>, "variant" | "size">) {
  const { t } = useTranslation();
  return (
    <MessageScrollerPrimitive.Button
      data-slot="message-scroller-button"
      data-direction={direction}
      data-variant={variant}
      data-size={size}
      direction={direction}
      className={cn(
        "absolute inset-s-1/2 -translate-x-1/2 border-border bg-background text-foreground transition-[translate,scale,opacity] duration-200 hover:bg-muted hover:text-foreground data-[active=false]:pointer-events-none data-[active=false]:scale-95 data-[active=false]:opacity-0 data-[active=false]:duration-400 data-[active=false]:ease-[cubic-bezier(0.7,0,0.84,0)] data-[active=true]:translate-y-0 data-[active=true]:scale-100 data-[active=true]:opacity-100 data-[active=true]:ease-[cubic-bezier(0.23,1,0.32,1)] data-[direction=end]:bottom-4 data-[direction=end]:data-[active=false]:translate-y-full data-[direction=start]:top-4 data-[direction=start]:data-[active=false]:-translate-y-full rtl:translate-x-1/2 data-[direction=start]:[&_svg]:rotate-180",
        className,
      )}
      render={render ?? <Button variant={variant} size={size} />}
      {...props}
    >
      {children ?? (
        <>
          <IconArrowDown />
          <span className="sr-only">
            {direction === "end" ? t("Scroll to end") : t("Scroll to start")}
          </span>
        </>
      )}
    </MessageScrollerPrimitive.Button>
  );
}

export {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
  useMessageScroller,
  useMessageScrollerScrollable,
  useMessageScrollerVisibility,
};
