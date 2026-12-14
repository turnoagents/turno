import type * as React from "react";
import { cn } from "@/lib/utils";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../ui/empty";

/**
 * `prose` is the default because configuration is mostly reading, and every screen uses it so none is
 * wider than another. It is `max-w-3xl`, 768px: room for a row's label
 * and its control side by side. Page and section descriptions use the column's full width, so they line
 * up with the rows under them.
 *
 * `full` exists for the audit log. An audit log is a table you scan, and forcing it into the prose
 * column would wrap every row. The page is exactly the window's height and does not scroll: the title
 * sits at the pane's left edge, lined up with the table's first column rather than centred above a
 * table that is not, and the children fill what is left, so the table can be the one thing that
 * scrolls. It is not a licence for anything else to be wide. `board` is the other full-height page:
 * the Tasks board needs the window's height, but keeps the standard frame and header rhythm (the
 * same x and 32 px under the header as every other page).
 */
export type ShellWidth =
  | "prose"
  | "narrow"
  | "standard"
  | "wide"
  | "full"
  /** The board: the standard frame and rhythm, but the height of a full page for its columns. */
  | "board";

/**
 * One frame for every page: the pane beside the sidebar, less a gutter each side, up to 1600px of
 * content (1664 with the gutters). `standard` and `wide` are the same frame and stay only so the
 * pages that name them keep compiling; `narrow`/`prose` do not change the frame, they limit the
 * page's own content to 768px inside it (`NARROW_CONTENT`), so the header sits at the same x on
 * every page. `full` is the page-height table (audit). A page that does not say gets `narrow`.
 */
export const COLUMN_WIDTH = "max-w-[1664px]";

/**
 * What a page that is narrow by nature (a form, a reading column) limits its own content to. The
 * frame is the same for every page so the header never moves; only what sits under the header
 * is held to 768px, left-aligned, never centred.
 */
export const NARROW_CONTENT =
  "[&>*:not([data-slot=page-header]):not([data-slot=page-toolbar]):not([data-slot=page-trail])]:max-w-3xl";

/**
 * The gutter either side of the frame: 16px under 640px of pane, 32px from there up. A container
 * query on the scroller (the pane beside the sidebar), not the viewport. The top bar uses the
 * same one so the sidebar toggle and the title start at the same x.
 */
export const COLUMN_GUTTER = "px-4 @min-[40rem]:px-8";

/**
 * The scroller and the centred `prose` column every configuration screen sits in, without the bar. The
 * bar needs the router, so `PageShell` draws it and passes `bar` to say whether it did; this file
 * imports nothing from the router so the extension can render the same column.
 */
export function PageColumn({
  bar,
  children,
  className,
  width = "narrow",
  inWindow = false,
}: {
  bar: boolean;
  children: React.ReactNode;
  className?: string;
  width?: Exclude<ShellWidth, "full" | "board">;
  /** The Settings window supplies the gutters, the top space and the 768 column (#595). */
  inWindow?: boolean;
}) {
  return (
    <>
      {/*
       * The scroller. Every shell — app, admin, settings — is exactly the window's height and holds
       * the page in an inset panel that never grows past it, so a page taller than the window
       * scrolls here, inside the panel, and the panel's rounded corners stay on screen.
       *
       * `min-h-0` is the load-bearing half of `min-h-0 flex-1`: a flex item's default `min-height:
       * auto` refuses to shrink below its content, so `flex-1` alone would grow this past the panel
       * and the overflow would be clipped instead of scrolled.
       *
       * Separate from the centred column below so the scrollbar rides the pane's edge instead of
       * appearing inside the measure with content either side of it.
       */}
      <div
        className="@container min-h-0 flex-1 overflow-y-auto"
        data-slot="page-scroller"
      >
        <div
          className={cn(
            /*
             * #333: the page opens on one compact line, not on a title block. The line sits 16px
             * under the frame's edge and the content 16px under it, so the first thing a person
             * reads is the page's own work. The first section loses its usual top margin here only:
             * every later section keeps the space that separates it from what came before.
             *
             * IN THE SETTINGS WINDOW the shell has already placed the column: no gutters, no top
             * padding, no 768 cap of its own, and no side margins. Only the bottom keeps a breath
             * above the window's edge.
             */
            "relative flex w-full flex-col",
            /*
             * In the window the scroller spans the whole pane, so its bar rides the window's right
             * edge instead of the rows (CEO 01/12); the 768 column sits inside it, from the left.
             */
            inWindow
              ? cn(
                  "pt-6 pb-8 pl-10",
                  // A wide page (the audit table) takes the whole pane; the rest keep the column.
                  width === "wide" ? "max-w-none pr-8" : "max-w-[856px] pr-12",
                )
              : "mx-auto pt-4 pb-16",
            !inWindow &&
              [COLUMN_GUTTER, COLUMN_WIDTH].filter(Boolean).join(" "),
            "[&>[data-slot=page-content]>*:first-child]:mt-0",
            !inWindow &&
              (width === "narrow" || width === "prose" ? NARROW_CONTENT : null),
            className,
          )}
          data-bar={bar ? "yes" : "no"}
          data-page-width={width}
        >
          {children}
        </div>
      </div>
    </>
  );
}

/** The page's title, its one primary action and its description. */
export function PageHeader({
  action,
  description,
  title,
  titleIcon: TitleIcon,
}: {
  action?: React.ReactNode;
  description?: React.ReactNode;
  title: string;
  /** The same mark the navigation entry carries, when the page has one. Decorative. */
  titleIcon?: React.ComponentType<{ className?: string }>;
}) {
  return (
    <header className="flex flex-col gap-2" data-slot="page-header">
      {/*
       * Wraps rather than crushing the title on a phone: the page's own controls move to a line
       * under it when there is no room beside it, as they did not on a 390px window where an
       * app's title and its two buttons shared one row and the title broke in half.
       */}
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
        {/* Ported from CopilotKit/OpenBot, #2843 (MIT): a name with nowhere to break stays inside. */}
        <h1
          className="flex min-h-9 min-w-0 items-center gap-2 font-semibold text-2xl tracking-tight wrap-break-word"
          data-slot="page-title"
        >
          {TitleIcon ? (
            <TitleIcon className="size-6 shrink-0 text-muted-foreground" />
          ) : null}
          {title}
        </h1>
        {action ? (
          // Same height as the title's line, so a taller button never moves the title.
          <div className="flex min-h-9 items-center gap-2">{action}</div>
        ) : null}
      </div>
      {description ? (
        <div className="max-w-[70ch] text-pretty text-muted-foreground text-sm leading-relaxed">
          {description}
        </div>
      ) : null}
    </header>
  );
}

/**
 * A titled group of rows.
 *
 * The gap above a section is deliberately large. These pages are lists of unrelated decisions, and
 * the space is what stops the eye running two of them together — it is doing the work a divider
 * would otherwise do, without drawing a line.
 */
export function PageSection({
  action,
  children,
  className,
  description,
  help,
  title,
  compact = false,
}: {
  action?: React.ReactNode;
  children?: React.ReactNode;
  className?: string;
  description?: React.ReactNode;
  /** The "?" beside the title, for the sentence the row's own text no longer holds (#595). */
  help?: React.ReactNode;
  title?: string;
  /** The tighter rhythm of the Approvals screen: 24 px between sections, a 22 px title. */
  compact?: boolean;
}) {
  return (
    <section className={cn(compact ? "mt-6" : "mt-12", className)}>
      {title ? (
        <div
          className={cn(
            "flex flex-row items-center justify-between gap-4",
            compact ? "min-h-0" : "min-h-8",
          )}
        >
          {help ? (
            <div className="flex min-w-0 items-center gap-1.5">
              {/*
               * Close to body size and lighter than the page title, so the sections read as parts of
               * the page rather than as a second row of titles competing with it.
               */}
              <h2
                className={cn(
                  "font-semibold",
                  compact ? "text-[15px] leading-[22px]" : "text-base",
                )}
              >
                {title}
              </h2>
              {help}
            </div>
          ) : (
            <h2
              className={cn(
                "font-semibold",
                compact ? "text-[15px] leading-[22px]" : "text-base",
              )}
            >
              {title}
            </h2>
          )}
          {action}
        </div>
      ) : null}
      {description ? (
        <div className="mt-1 text-pretty text-muted-foreground text-sm leading-relaxed">
          {description}
        </div>
      ) : null}
      {children}
    </section>
  );
}

/**
 * The card that rows live in.
 *
 * Rows are `<Item size="sm">` with a `<Separator />` between them; this is only the border around
 * them. Rendering nothing when there is nothing is deliberate — an empty bordered box reads as a
 * thing that failed to load, where absence reads as nothing to see yet.
 */
export function PageRows({
  children,
  className,
  compact = false,
}: {
  children: React.ReactNode;
  className?: string;
  /** The Approvals card: 44 px rows, full-width dividers, 12 px above (#595). */
  compact?: boolean;
}) {
  return (
    /*
     * The rows are squared off and the card clips them. `Item` carries `rounded-lg` of its own, which
     * inside a card of divided rows painted a hover as a floating pill: a middle row has no corners,
     * and the first and last cannot be concentric with the card while sitting a border inside it.
     *
     * Every row is at least 56px, whatever it holds. A title over a description is 65px; a lone
     * line would be 48px and look stunted beside it, so it is held up to the floor. A description
     * that wraps to a second line still grows the row rather than being clipped.
     */
    <div
      data-slot="page-rows"
      className={cn(
        "overflow-hidden rounded-lg border border-border bg-card dark:border-transparent",
        compact ? "mt-3" : "mt-4",
        compact
          ? "[&_[data-slot=item]]:min-h-11 [&_[data-slot=item]]:py-3"
          : "[&_[data-slot=item]]:min-h-14",
        "[&_[data-slot=item]]:rounded-none",
        // Dividers stop 16px short of each edge, lined up with the rows' text, as Linear draws them.
        // The Approvals card draws them edge to edge, as the 30/11 design does.
        compact
          ? "[&_[data-slot=separator][data-orientation=horizontal]]:mx-0"
          : "[&_[data-slot=separator][data-orientation=horizontal]]:mx-4",
        "[&_[data-slot=separator][data-orientation=horizontal]]:w-auto",
        className,
      )}
    >
      {children}
    </div>
  );
}

/**
 * The card a page-sized form sits in: the fields, then its buttons on the right.
 *
 * For a screen that exists to fill something in, reached from a list by its Add button, with
 * `PageShell`'s back button returning to it. The same border and fill as `PageRows`, so a form and
 * a list read as the same kind of surface, padded rather than divided because it holds fields.
 */
export function PageCard({
  children,
  className,
  footer,
}: {
  children: React.ReactNode;
  className?: string;
  /** The form's buttons, Cancel then the primary action. */
  footer?: React.ReactNode;
}) {
  return (
    <div
      data-slot="page-card"
      className={cn(
        "rounded-lg border border-border bg-card p-4 dark:border-transparent",
        className,
      )}
    >
      {children}
      {footer ? (
        <div className="mt-6 flex justify-end gap-2">{footer}</div>
      ) : null}
    </div>
  );
}

/**
 * What a section says when it has nothing to list, drawn as shadcn's empty state.
 *
 * A dashed box where the rows would be, so the section keeps its shape: the icon says what kind of
 * thing would be here, the title says that there is none, the description says how one arrives, and
 * `action` is the button that adds the first one when the page has one to offer.
 *
 * Only the description is required. A section that is empty for a reason rather than because
 * nothing was added yet (a feature turned off, a search with no match) can say just that.
 */
export function PageEmpty({
  action,
  children,
  icon: Icon,
  title,
}: {
  action?: React.ReactNode;
  children?: React.ReactNode;
  icon?: React.ComponentType<{ className?: string }>;
  title?: string;
}) {
  return (
    // `isolate` gives the pattern its own stacking context, so it sits behind the text, not on it.
    <Empty className="relative isolate mt-4 overflow-hidden rounded-lg border border-border">
      {/* The pattern is decoration: see `.empty-pattern` in styles.css and its tokens in theme.css. */}
      <div aria-hidden className="empty-pattern" />
      <EmptyHeader>
        {Icon ? (
          <EmptyMedia variant="icon">
            <Icon />
          </EmptyMedia>
        ) : null}
        {title ? <EmptyTitle>{title}</EmptyTitle> : null}
        {children ? <EmptyDescription>{children}</EmptyDescription> : null}
      </EmptyHeader>
      {action ? <EmptyContent>{action}</EmptyContent> : null}
    </Empty>
  );
}
