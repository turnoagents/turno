import {
  IconArrowsDiagonal,
  IconArrowsDiagonalMinimize2,
  IconChevronLeft,
  IconX,
} from "@tabler/icons-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  type ComponentProps,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { EASE_OUT } from "@/lib/motion";
import { cn } from "@/lib/utils";

/**
 * A main pane with details beside it when there is room, or in a sheet on narrow windows.
 *
 * The open/closed state belongs to the caller, in practice a search parameter, so opening a detail
 * is a real navigation: it survives a reload, it can be linked to, and Back closes it.
 *
 * The pane is animated by width and the content inside it is given that width outright, so the
 * content is laid out once and the pane reveals it.
 *
 * A SHEET COVERS THE MAIN PANE, so whatever there is waiting on the person (`waiting`, an approval
 * card) is drawn at the top of the sheet as well. A Bot's screen opens itself while the Bot works,
 * and on a narrow window that sheet used to hide the approval the Bot then stopped for, until the
 * person thought to close it. Beside the main pane it is already in view, and is not repeated.
 */

const HOUSE_EASE = [0.2, 0, 0, 1] as const;
const SPLIT_ENTER_SECONDS = 0.26;
const SPLIT_EXIT_SECONDS = 0.22;
const SPLIT_GAP_PX = 8;

const ANIMATION_DURATION_SECONDS = 0.3;
/** One width for every detail on the right (Design System v1.1, §2). */
export const PANEL_WIDTH = 440;
const DEFAULT_DETAIL_WIDTH = PANEL_WIDTH;
const MIN_MAIN_WIDTH = 400;

/**
 * The pieces every right-hand detail is built from (Design System v1.1, §2).
 *
 * A panel used to draw its own header, padding and footer, so five screens had five nearly equal
 * shells. These parts are the one shell: 52px header with its actions at 28, a body padded 20 that
 * scrolls on its own, a 12/16 footer, and a 32px property line with a 112px label.
 */
export function PanelHeader({
  actions,
  className,
  closeLabel,
  onBack,
  onClose,
  slot = "panel-header",
  title,
  titleSlot = "panel-title",
}: {
  /** Icon buttons at the right, before the close button. */
  actions?: ReactNode;
  className?: string;
  closeLabel?: string;
  /** Drawn before the title on a phone, where the panel is the whole screen. */
  onBack?: () => void;
  onClose?: () => void;
  /** The hook this header carries; `detail-pane-header` on the pane's own header. */
  slot?: string;
  title?: ReactNode;
  titleSlot?: string;
}) {
  const { t } = useTranslation();
  return (
    <div
      className={cn(
        "flex h-[52px] shrink-0 items-center gap-2 border-b border-border pr-3 pl-4",
        className,
      )}
      data-slot={slot}
    >
      {onBack ? (
        <Button
          aria-label={t("Back")}
          className="-ml-2 sm:hidden"
          onClick={onBack}
          size="icon-sm"
          variant="ghost"
        >
          <IconChevronLeft />
        </Button>
      ) : null}
      {typeof title === "string" ? (
        <span
          className="min-w-0 flex-1 truncate font-medium text-sm leading-[18px]"
          data-slot={titleSlot}
        >
          {title}
        </span>
      ) : (
        <div
          className="flex min-w-0 flex-1 items-center gap-1.5 font-medium text-sm leading-[18px] [&>*]:min-w-0"
          data-slot={titleSlot}
        >
          {title}
        </div>
      )}
      {actions ? (
        <div className="flex shrink-0 items-center gap-2">{actions}</div>
      ) : null}
      {onClose ? (
        <Button
          aria-label={closeLabel ?? t("Close")}
          className={onBack ? "max-sm:hidden" : undefined}
          onClick={onClose}
          size="icon-sm"
          variant="ghost"
        >
          <IconX />
        </Button>
      ) : null}
    </div>
  );
}

/** The scrolling middle of a panel: 20px around, 16px between its groups. */
export function PanelBody({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overflow-x-hidden p-5",
        className,
      )}
      data-slot="panel-body"
    >
      {children}
    </div>
  );
}

/** The actions at the bottom: an optional hint on the left, buttons on the right. */
export function PanelFooter({
  children,
  className,
  hint,
}: {
  children?: ReactNode;
  className?: string;
  hint?: ReactNode;
}) {
  return (
    <div
      className={cn(
        "flex shrink-0 flex-col gap-2 border-t border-border px-4 py-3 sm:flex-row sm:flex-wrap sm:items-center",
        className,
      )}
      data-slot="panel-footer"
    >
      {hint ? (
        <p className="text-muted-foreground text-xs sm:mr-auto">{hint}</p>
      ) : null}
      {children ? (
        <div className="flex flex-col gap-2 sm:ml-auto sm:flex-row sm:items-center">
          {children}
        </div>
      ) : null}
    </div>
  );
}

/** One property of the thing on view: a 112px label and its value, on a 32px line. */
export function PanelProp({
  children,
  label,
}: {
  children: ReactNode;
  label: string;
}) {
  return (
    <div
      className="grid min-h-8 grid-cols-[7rem_minmax(0,1fr)] items-center gap-3 text-sm"
      data-slot="panel-prop"
    >
      <span className="text-[13px] text-muted-foreground">{label}</span>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/**
 * A detail of 440 that slides in from the right, using the parts above.
 *
 * At 390 it is the whole screen: no border, no shadow, and a "‹" in place of the close button.
 * The page behind keeps its place, so closing returns to exactly what was on screen.
 */
export function PanelSheet({
  actions,
  children,
  className,
  footer,
  headerTitle,
  initialFocus,
  onClose,
  open,
  title,
}: {
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  /** Actions under the body, always visible. */
  footer?: ReactNode;
  /** The header's own content when it is more than the accessible title. */
  headerTitle?: ReactNode;
  /** What takes focus when the sheet opens; the panel itself when it is not a control. */
  initialFocus?: ComponentProps<typeof SheetContent>["initialFocus"];
  onClose: () => void;
  open: boolean;
  /** The panel's accessible name. */
  title: string;
}) {
  const content = useRef<HTMLDivElement>(null);
  return (
    <Sheet
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      open={open}
    >
      <SheetContent
        className={cn(
          "w-full gap-0 bg-card p-0 data-[side=right]:w-full data-[side=right]:sm:max-w-[440px] max-sm:border-0 max-sm:shadow-none",
          className,
        )}
        initialFocus={initialFocus ?? content}
        showCloseButton={false}
        showOverlay={false}
        side="right"
      >
        <SheetTitle className="sr-only">{title}</SheetTitle>
        <PanelHeader
          actions={actions}
          onBack={onClose}
          onClose={onClose}
          title={headerTitle ?? title}
        />
        {/*
         * The whole panel takes the first focus, never its first icon button: a ring on "close" the
         * moment it opens says nothing to somebody who has not touched the keyboard.
         */}
        <div
          className="flex min-h-0 flex-1 flex-col outline-none"
          ref={content}
          tabIndex={-1}
        >
          {children}
        </div>
        {footer}
      </SheetContent>
    </Sheet>
  );
}

/**
 * The content overlaps the tail of the pane rather than following it.
 *
 * Delaying content slightly but ending with the pane keeps the reveal as one motion.
 */
const CONTENT_ENTRANCE_SECONDS = 0.18;
const CONTENT_ENTRANCE_DELAY_SECONDS = 0.12;
const CONTENT_ENTRANCE_OFFSET = "translateY(8px)";

export function DetailPanel({
  open,
  onClose,
  title,
  actions,
  backOnMobile,
  detail,
  footer,
  detailWidth = DEFAULT_DETAIL_WIDTH,
  minDetailWidth = 320,
  maxDetailWidth = 720,
  onDetailWidthChange,
  resizeLabel,
  waiting,
  hideHeaderOnMobile,
  animationDurationSeconds = ANIMATION_DURATION_SECONDS,
  detailScroll = true,
  sheetSide = "right",
  splitCards = false,
  pageFadesItself: _pageFadesItself = false,
  initialFocus,
  children,
}: {
  open: boolean;
  onClose: () => void;
  /** Rendered at the left of the detail pane's header row, beside the close button. */
  title?: ReactNode;
  /** Icon buttons at the right of the header, before the close button. */
  actions?: ReactNode;
  /** On a phone, a "‹" in the header in place of the close button. */
  backOnMobile?: boolean;
  detail?: ReactNode;
  /** Actions under the body, always visible: the panel's primary verb and its cancel. */
  footer?: ReactNode;
  /** Open width of the detail pane, in pixels. */
  detailWidth?: number;
  /** Limits for a pane the person can drag, in pixels. */
  minDetailWidth?: number;
  maxDetailWidth?: number;
  /** Makes the pane draggable and keyboard-resizable. */
  onDetailWidthChange?: (width: number) => void;
  /** The separator's accessible name. */
  resizeLabel?: string;
  /** What in the main pane waits on the person: drawn atop the sheet, which would cover it. */
  waiting?: ReactNode;
  /** A screen that draws its own phone header, such as an open file (#693). */
  hideHeaderOnMobile?: boolean;
  /** How long the pane takes to slide in. The Routines column enters in 200ms. */
  animationDurationSeconds?: number;
  /**
   * Let the detail scroll as one block (default), or own its layout and scroll its own body, which
   * a panel with a fixed status row and tabs needs.
   */
  detailScroll?: boolean;
  /** On a narrow window the detail is a sheet: from the right, or from the bottom. */
  sheetSide?: "right" | "bottom";
  /** Draw main pane and detail pane as two separate shell cards with an 8px gap (#708 r3). */
  splitCards?: boolean;
  /** The page already crossfades its own body when the column opens (the Calendar's grids). */
  pageFadesItself?: boolean;
  /** What takes focus when the sheet opens; its first control when absent. */
  initialFocus?: ComponentProps<typeof SheetContent>["initialFocus"];
  children: ReactNode;
}) {
  const { t } = useTranslation();
  // Reduced motion keeps the fade, which explains the change, and drops the movement.
  const shouldReduceMotion = useReducedMotion();
  const container = useRef<HTMLDivElement>(null);
  const [overlay, setOverlay] = useState(true);
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ startX: number; startWidth: number } | null>(null);
  /*
   * The width a double-click goes back to. Tracked from every width the pane really has below its
   * ceiling, so dragging to the maximum and double-clicking still returns to the width the person
   * chose, not to whatever it happened to be before the first double-click.
   */
  const restorableWidth = useRef(detailWidth);
  useEffect(() => {
    if (detailWidth < maxDetailWidth) restorableWidth.current = detailWidth;
  }, [detailWidth, maxDetailWidth]);
  const resizable = Boolean(onDetailWidthChange);
  const maximized = detailWidth >= maxDetailWidth;
  const clampWidth = (width: number) =>
    Math.min(maxDetailWidth, Math.max(minDetailWidth, width));
  const maximize = resizable ? (
    <Button
      aria-label={maximized ? t("Restore panel") : t("Maximize panel")}
      className="max-sm:hidden"
      onClick={() =>
        onDetailWidthChange?.(
          maximized
            ? clampWidth(restorableWidth.current)
            : clampWidth(maxDetailWidth),
        )
      }
      size="icon-sm"
      title={maximized ? t("Restore panel") : t("Maximize panel")}
      type="button"
      variant="ghost"
    >
      {maximized ? (
        <IconArrowsDiagonalMinimize2 className="size-4" />
      ) : (
        <IconArrowsDiagonal className="size-4" />
      )}
    </Button>
  ) : null;
  useLayoutEffect(() => {
    const element = container.current;
    if (!element) return;
    const measure = (width: number) =>
      setOverlay(width < detailWidth + MIN_MAIN_WIDTH);
    measure(element.getBoundingClientRect().width);
    const observer = new ResizeObserver(([entry]) => {
      if (entry) measure(entry.contentRect.width);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [detailWidth]);

  const sheetClasses =
    sheetSide === "bottom"
      ? "max-h-[92dvh] w-full gap-0 rounded-t-xl border-t bg-card p-0"
      : "w-full gap-0 bg-card p-0 data-[side=right]:w-full data-[side=right]:sm:max-w-[440px] max-sm:border-0 max-sm:shadow-none";

  const pane = (
    <div
      className={cn(
        "relative flex h-full flex-col",
        splitCards
          ? "overflow-hidden rounded-xl border border-(--border-default) bg-(--bg-canvas) shadow-[0_1px_3px_rgba(26,26,38,0.05)]"
          : "border-l border-border bg-card",
      )}
      data-slot="detail-pane"
      style={{ width: detailWidth }}
    >
      {resizable ? (
        <hr
          aria-label={resizeLabel ?? t("Resize panel")}
          aria-orientation="vertical"
          aria-valuemax={maxDetailWidth}
          aria-valuemin={minDetailWidth}
          aria-valuenow={Math.round(detailWidth)}
          className="absolute inset-y-0 left-0 z-10 m-0 h-full w-1.5 cursor-col-resize border-0 bg-transparent transition-colors hover:bg-border focus-visible:bg-ring focus-visible:outline-none"
          data-maximized={maximized || undefined}
          data-slot="detail-resize"
          onDoubleClick={(event) => {
            event.preventDefault();
            onDetailWidthChange?.(
              maximized
                ? clampWidth(restorableWidth.current)
                : clampWidth(maxDetailWidth),
            );
          }}
          onKeyDown={(event) => {
            const step = event.shiftKey ? 64 : 16;
            if (
              event.key !== "ArrowLeft" &&
              event.key !== "ArrowRight" &&
              event.key !== "Home" &&
              event.key !== "End"
            )
              return;
            event.preventDefault();
            const next =
              event.key === "Home"
                ? minDetailWidth
                : event.key === "End"
                  ? maxDetailWidth
                  : detailWidth + (event.key === "ArrowLeft" ? step : -step);
            onDetailWidthChange?.(clampWidth(next));
          }}
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            event.preventDefault();
            event.currentTarget.setPointerCapture(event.pointerId);
            drag.current = {
              startX: event.clientX,
              startWidth: detailWidth,
            };
            setDragging(true);
          }}
          onPointerMove={(event) => {
            if (!drag.current) return;
            onDetailWidthChange?.(
              clampWidth(
                drag.current.startWidth - (event.clientX - drag.current.startX),
              ),
            );
          }}
          onPointerUp={(event) => {
            if (!drag.current) return;
            drag.current = null;
            setDragging(false);
            if (event.currentTarget.hasPointerCapture(event.pointerId))
              event.currentTarget.releasePointerCapture(event.pointerId);
          }}
          onPointerCancel={() => {
            drag.current = null;
            setDragging(false);
          }}
          tabIndex={0}
        />
      ) : null}
      {/* Rendered for the whole animation, so the way out is available immediately. */}
      <PanelHeader
        actions={
          <>
            {actions}
            {maximize}
          </>
        }
        className={cn(
          "sticky top-0 bg-card",
          hideHeaderOnMobile && "max-sm:hidden",
        )}
        closeLabel={t("Close details")}
        onBack={backOnMobile ? onClose : undefined}
        onClose={onClose}
        slot="detail-pane-header"
        title={title ?? t("Details")}
        titleSlot="detail-pane-title"
      />
      {/*
       * Unmount while closed so dismissed form state and detail queries do not remain active.
       */}
      {open ? (
        <motion.div
          animate={{ opacity: 1, transform: "translateY(0px)" }}
          className={cn(
            "min-h-0 flex-1",
            detailScroll ? "overflow-y-auto" : "flex flex-col overflow-hidden",
          )}
          // The shell column arrives whole; only the pane revealed by width staggers its content.
          initial={
            splitCards
              ? false
              : {
                  opacity: 0,
                  transform: shouldReduceMotion
                    ? "none"
                    : CONTENT_ENTRANCE_OFFSET,
                }
          }
          transition={{
            delay: shouldReduceMotion ? 0 : CONTENT_ENTRANCE_DELAY_SECONDS,
            duration: CONTENT_ENTRANCE_SECONDS,
            ease: EASE_OUT,
          }}
        >
          {detail}
        </motion.div>
      ) : null}
      {open ? footer : null}
    </div>
  );

  return (
    <div
      className="flex h-full min-h-0"
      data-split-cards={splitCards ? "" : undefined}
      ref={container}
    >
      <div
        className={cn(
          "flex min-w-0 flex-1 flex-col",
          splitCards &&
            "md:overflow-hidden md:rounded-xl md:border md:border-(--border-default) md:bg-(--bg-canvas) md:shadow-[0_1px_3px_rgba(26,26,38,0.05)]",
        )}
        data-slot="detail-page"
      >
        {children}
      </div>
      {overlay ? (
        <Sheet
          open={open}
          onOpenChange={(next) => {
            if (!next) onClose();
          }}
        >
          <SheetContent
            className={sheetClasses}
            initialFocus={initialFocus}
            showCloseButton={false}
            showOverlay={false}
            side={sheetSide}
            style={{
              width:
                sheetSide === "bottom"
                  ? "100%"
                  : `min(${detailWidth}px, 100vw)`,
              maxWidth: "100vw",
            }}
          >
            <SheetTitle className="sr-only">
              {typeof title === "string" ? title : t("Details")}
            </SheetTitle>
            <PanelHeader
              actions={
                <>
                  {actions}
                  {maximize}
                </>
              }
              className={cn(hideHeaderOnMobile && "max-sm:hidden")}
              onBack={backOnMobile ? onClose : undefined}
              onClose={onClose}
              closeLabel={t("Close")}
              title={title ?? t("Details")}
            />
            <div
              className={cn(
                "min-h-0 flex-1",
                detailScroll
                  ? "overflow-y-auto"
                  : "flex flex-col overflow-hidden",
              )}
            >
              {open && waiting ? (
                <div className="px-4 pt-4 empty:hidden">{waiting}</div>
              ) : null}
              {open ? detail : null}
            </div>
            {open ? footer : null}
          </SheetContent>
        </Sheet>
      ) : splitCards ? (
        // No entry animation on first paint: URL-opened panels should appear as initial state.
        <AnimatePresence initial={false}>
          {open ? (
            <motion.div
              animate={{
                marginLeft: SPLIT_GAP_PX,
                opacity: 1,
                width: detailWidth,
              }}
              className="shrink-0 overflow-hidden"
              exit={{
                marginLeft: 0,
                opacity: 0,
                width: 0,
                transition: shouldReduceMotion
                  ? { duration: 0.12 }
                  : {
                      marginLeft: {
                        duration: SPLIT_EXIT_SECONDS,
                        ease: HOUSE_EASE,
                      },
                      opacity: { duration: 0.14, ease: [0.4, 0, 1, 1] },
                      width: { duration: SPLIT_EXIT_SECONDS, ease: HOUSE_EASE },
                    },
              }}
              initial={{
                marginLeft: 0,
                opacity: 0,
                width: 0,
              }}
              key="detail-column"
              transition={
                dragging || shouldReduceMotion
                  ? { duration: 0 }
                  : {
                      marginLeft: {
                        duration: SPLIT_ENTER_SECONDS,
                        ease: HOUSE_EASE,
                      },
                      opacity: { duration: 0.16, ease: [0, 0, 0.58, 1] },
                      width: {
                        duration: SPLIT_ENTER_SECONDS,
                        ease: HOUSE_EASE,
                      },
                    }
              }
            >
              {pane}
            </motion.div>
          ) : null}
        </AnimatePresence>
      ) : (
        <motion.div
          animate={{ width: open ? detailWidth : 0 }}
          className="shrink-0 overflow-hidden"
          // No entry animation on first paint: URL-opened panels should appear as initial state.
          initial={false}
          transition={{
            duration:
              dragging || shouldReduceMotion ? 0 : animationDurationSeconds,
            ease: EASE_OUT,
          }}
        >
          {pane}
        </motion.div>
      )}
    </div>
  );
}
