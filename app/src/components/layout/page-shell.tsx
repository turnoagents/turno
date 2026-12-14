import type { LinkProps } from "@tanstack/react-router";
import * as React from "react";
import { cn } from "@/lib/utils";
import {
  COLUMN_GUTTER,
  COLUMN_WIDTH,
  PageColumn,
  type ShellWidth,
} from "./page-parts";
import {
  PageTrail,
  type Trail,
  TrailInBarContext,
  trailLevels,
  usePublishTrail,
} from "./page-trail";
import { useRememberPlace } from "./parent-place";
import {
  type PhonePrimaryAction,
  usePhonePrimaryActionSlot,
} from "./phone-primary-action";
import { SidebarToggle, useSidebarToggleVisible } from "./sidebar-toggle";

/**
 * The frame every configuration screen sits in.
 *
 * WHAT THIS IS FIXING. Admin was nine pages that shared no layout: four container widths plus three
 * pages with no container at all, four heading sizes, four padding schemes, and a sidebar 20px wider
 * than the rest of the app. Three of those pages imported nothing from `components/ui` and drew
 * their own buttons, inputs and tables. The result did not read as a different screen, it read as a
 * different application — which is the impression an administrator forms at exactly the moment they
 * are deciding whether to trust it with credentials.
 *
 * The shape was never in doubt: Skills and Settings already had it. So this is that shape, extracted
 * once and used everywhere, INCLUDING by Skills and Settings. Leaving those two as hand-written
 * copies would mean three dialects rather than two, and the next screen somebody writes copies
 * whichever it happened to see first.
 */

export function PageShell({
  action,
  children,
  className,
  description,
  title,
  phoneAction,
  toolbar,
  view,
  width = "standard",
  backButton,
  titleInBar = false,
  showTitle = false,
  headerAside,
  headerNarrow = false,
  inWindow = false,
  flush = false,
}: {
  /** The page's one primary verb, at the right of the bar. */
  action?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  /**
   * Kept for the screen reader only (#333). The page's name is in the tab strip, its controls are
   * in the compact line, and the big title block used to take the space the content needed.
   */
  description?: React.ReactNode;
  /** The page's name, read by assistive technology; the tab strip shows it on screen. */
  title: string;
  /**
   * The mark the navigation entry carries. Accepted for the pages that still pass it; the compact
   * page no longer draws a title block to put it beside.
   */
  titleIcon?: React.ComponentType<{ className?: string }>;
  /**
   * The page's primary on the phone's top bar: a 32px plus with this accessible name. While it is
   * set, the page bar hides its own action below 900px, where the frame draws the plus instead.
   */
  phoneAction?: PhonePrimaryAction;
  /** The set switch, search and filters, at the left of the bar. */
  toolbar?: React.ReactNode;
  /** The view switch (grade/lista, semana/dia), at the right, before the action. */
  view?: React.ReactNode;
  width?: ShellWidth;
  backButton?: {
    linkProps: LinkProps;
    label: string;
  };
  /**
   * Name the page in the top bar on a phone. Pages inside the app frame get their name there from
   * the frame; Settings has a frame of its own and the bar was a lone menu icon.
   */
  titleInBar?: boolean;
  /** Draw the title and description visibly, as the Settings redesign does. */
  showTitle?: boolean;
  /** The control beside the title (the You | Company selector). */
  headerAside?: React.ReactNode;
  /** Hold the title block to the 768 content column, as the Settings design does. */
  headerNarrow?: boolean;
  /**
   * Drawn inside the desktop Settings window (#595): the window already supplies the gutters, the
   * top space and the 768 column, so this drops the page's own and keeps the title at the top.
   */
  inWindow?: boolean;
  /** Drop the 16px band between the page bar and the content when the title is sr-only (#708 r3). */
  flush?: boolean;
}) {
  /*
   * Design System v1.1, §1: one page bar, 56 (52 below 900px), with one slot at the left (the
   * set switch, search, filters or, on an internal page, the trail) and one at the right (the
   * view switch and the page's one primary action). It sits in the same frame as the content, so
   * the first control lines up with the first row beneath it.
   */
  const setPhoneAction = usePhonePrimaryActionSlot()?.setAction;
  const phoneOnClick = React.useRef(phoneAction?.onClick);
  phoneOnClick.current = phoneAction?.onClick;
  const phoneLabel = phoneAction?.label;
  React.useEffect(() => {
    if (!setPhoneAction) return;
    if (!phoneLabel) {
      setPhoneAction(null);
      return;
    }
    setPhoneAction({
      label: phoneLabel,
      onClick: () => phoneOnClick.current?.(),
    });
    return () => setPhoneAction(null);
  }, [setPhoneAction, phoneLabel]);

  /*
   * Inside the Settings window the app's sidebar is behind the dimmed backdrop: its toggle would
   * only add a 56 px bar above the title (CEO 01/12, the gap at the window's top).
   */
  const sidebarToggleVisible = useSidebarToggleVisible();
  const showToggle = sidebarToggleVisible && !inWindow;
  /*
   * The page on screen keeps its address, so a sub-page below it can return with the search and the
   * filter this person left it in (#374). Every page goes through this shell, so it is kept here
   * once rather than by each parent screen.
   */
  useRememberPlace();
  const trail: Trail | null = backButton ? { parent: backButton, title } : null;
  usePublishTrail(trail);
  const trailInBar = React.useContext(TrailInBarContext);
  const trailBand = trail && !trailInBar ? trailLevels(trail) : null;
  const hasBar = Boolean(toolbar || view || action || showToggle || trailBand);
  /*
   * THE BOARD IS THE ONE TOOLBAR THAT FITS THE PHONE (#354 follow-up). Its search takes the width
   * the selector leaves; the other pages keep their toolbar's own width and scroll sideways.
   */
  const toolbarFit = width === "board";

  /*
   * #333: the page's name and sentence stay for a screen reader, and the visible page starts with
   * one compact line. The big title block spent the height the content needed; the tab strip above
   * already names the page for everybody else.
   */
  /*
   * A TOOLBAR THAT SCROLLS SIDEWAYS SAYS SO (#606). On a phone the Tasks filters are wider than the
   * bar; the strip scrolled with no visible edge, so "Responsável" looked cut. The fade appears only
   * while there is more to the right, as the Settings tabs' does.
   */
  const toolsRef = React.useRef<HTMLDivElement | null>(null);
  const [toolsMore, setToolsMore] = React.useState(false);
  const readTools = React.useCallback(() => {
    const element = toolsRef.current;
    if (!element) return;
    setToolsMore(
      element.scrollWidth > element.clientWidth + 1 &&
        element.scrollLeft + element.clientWidth < element.scrollWidth - 1,
    );
  }, []);
  React.useEffect(() => {
    const element = toolsRef.current;
    if (!element) return;
    readTools();
    element.addEventListener("scroll", readTools, { passive: true });
    window.addEventListener("resize", readTools);
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(readTools);
    observer?.observe(element);
    return () => {
      element.removeEventListener("scroll", readTools);
      window.removeEventListener("resize", readTools);
      observer?.disconnect();
    };
  }, [readTools]);

  const heading = showTitle ? (
    <header
      className={cn(
        "relative flex min-h-12 flex-col gap-1",
        headerNarrow && "max-w-3xl",
        inWindow && "min-h-0 max-w-none",
      )}
      data-slot="page-header"
    >
      {/*
       * THE SUBTITLE USES THE WHOLE COLUMN. The selector used to sit in a row beside the title, so
       * the title and subtitle were held to 768 - 135 - 16: a long sentence wrapped around 1065 px
       * (#358, page 3). The selector stays on the title's line, out of the flow, and the sentence
       * below it takes the 768 px column.
       */}
      {/* Ported from CopilotKit/OpenBot, #2843 (MIT): a name with nowhere to break stays inside. */}
      <h1
        className={cn(
          "min-w-0 font-semibold text-2xl text-foreground leading-8 tracking-tight wrap-break-word",
          headerNarrow && headerAside && "pr-[151px]",
        )}
        data-slot="page-title"
      >
        {title}
      </h1>
      {description ? (
        // The Settings design lets the subtitle use the 768 column; other pages keep 560px.
        <p
          className={cn(
            "text-muted-foreground text-sm leading-relaxed",
            !headerNarrow && "max-w-[560px]",
          )}
        >
          {description}
        </p>
      ) : null}
      {headerAside ? (
        <div className="absolute top-0 right-0">{headerAside}</div>
      ) : null}
    </header>
  ) : (
    <header className="sr-only" data-slot="page-header">
      <h1 data-slot="page-title">{title}</h1>
      {description ? <p>{description}</p> : null}
    </header>
  );
  const bar = hasBar ? (
    <div className="@container w-full shrink-0" data-slot="page-bar">
      <div
        className={cn(
          "mx-auto flex h-14 w-full items-center gap-2 max-[899px]:h-[52px]",
          inWindow
            ? "mx-0 max-w-[856px] pr-12 pl-10"
            : [COLUMN_WIDTH, COLUMN_GUTTER],
        )}
      >
        {showToggle ? <SidebarToggle /> : null}
        {trailBand ? (
          <PageTrail
            className="min-w-0 shrink-0 text-(--text-muted)"
            levels={trailBand}
          />
        ) : null}
        {titleInBar ? (
          <span className="min-w-0 truncate text-sm md:hidden">{title}</span>
        ) : null}
        <div className="relative min-w-0 flex-1" data-slot="page-tools">
          <div
            className={cn(
              "flex min-w-0 flex-1 items-center gap-2 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
              toolbarFit && "max-[899px]:pr-1",
            )}
            data-slot="page-tools-scroll"
            ref={toolsRef}
          >
            {/*
             * One line, always: the bar is 56/52 high, and a page toolbar written for a wrapping
             * row (Calendar's, today) must not grow it. The slot scrolls sideways instead.
             */}
            <div
              className={cn(
                "flex items-center gap-2 [&>*]:flex-nowrap",
                toolbarFit
                  ? "min-w-0 max-[899px]:w-full min-[900px]:min-w-max"
                  : "min-w-max",
              )}
              data-slot="page-toolbar"
            >
              {toolbar}
            </div>
          </div>
          {toolsMore ? (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0 right-0 w-8 bg-gradient-to-l from-background to-transparent"
              data-slot="page-tools-fade"
            />
          ) : null}
        </div>
        {view || action ? (
          <div
            className="ms-auto flex shrink-0 items-center gap-2"
            data-slot="page-actions"
          >
            {view}
            {/* The phone's top bar carries the one primary; the view switch stays. */}
            {action ? (
              <div
                className={cn(
                  "flex items-center gap-2",
                  phoneAction && "max-[899px]:hidden",
                )}
              >
                {action}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  ) : null;

  if (width === "full" || width === "board") {
    // The board keeps the standard page frame (32 px gutter from 640 px up) and the header rhythm
    // (32 px under the header); only its height behaviour is the full page's.
    const board = width === "board";
    return (
      /*
       * Exactly the panel's height, never scrolls. `min-w-0` lets a table wider than the pane scroll
       * inside its own container instead of pushing the page sideways.
       */
      <div
        className="@container flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
        data-page-width={width}
      >
        {bar}
        {flush && !showTitle ? (
          heading
        ) : (
          <div className={cn("shrink-0 pt-4", board ? COLUMN_GUTTER : "px-4")}>
            {heading}
          </div>
        )}
        <div
          className={cn("flex min-h-0 flex-1 flex-col", className)}
          data-slot="page-content"
        >
          {children}
        </div>
      </div>
    );
  }

  return (
    <>
      {bar}
      <PageColumn
        bar={hasBar}
        className={className}
        inWindow={inWindow}
        width={width}
      >
        {heading}
        <div className="flex min-h-0 flex-1 flex-col" data-slot="page-content">
          {children}
        </div>
      </PageColumn>
    </>
  );
}

export { PageCard, PageEmpty, PageRows, PageSection } from "./page-parts";
