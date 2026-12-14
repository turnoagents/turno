import type * as React from "react";
import { cn } from "@/lib/utils";

/**
 * The head of a page that is about one app: its own mark, its name, one sentence about what it does,
 * and the one control that matters, with the state beside it.
 *
 * WHY A COMPONENT AND NOT FOUR LINES ON EACH PAGE. The Connections app page and the admin's plugin
 * page answer the same question — "what is this, and is it on?" — and the two used to answer it
 * differently: the admin's page drew a mark and a heading, and the app's page drew neither, because
 * `PageShell` keeps its title for the screen reader and nothing visible replaced it (#378). A person
 * arriving from the list saw a trail, a badge and a table, with no statement of what app they were on.
 *
 * THE MARK IS THE APP'S OFFICIAL ONE, and it sits on the same white tile the rows use, so the two
 * screens name the same thing in the same way. The tile is white in both themes (see `BrandMark`'s
 * `surface`): an initial or a one-colour mark takes the text colour and would vanish on the dark page.
 *
 * THE STATE IS DRAWN ONCE, HERE. Before, the same page said "Connected" in a badge in the bar, again
 * as a row's title, and a third time beside the date — three statements of one fact, in three shapes.
 */
export function AppPageHeader({
  action,
  className,
  description,
  mark,
  name,
  state,
}: {
  /** The page's one control: Connect, Configure, or the account's own menu. */
  action?: React.ReactNode;
  className?: string;
  /** One sentence, the catalogue's own summary, already translated. */
  description?: React.ReactNode;
  /** The app's official mark, at the header's size. */
  mark?: React.ReactNode;
  name: string;
  /** Whether the app answers as this person right now, in one short word. */
  state?: { label: string; connected: boolean } | null;
}) {
  return (
    <header
      className={cn(
        "flex flex-wrap items-start gap-3 @min-[34rem]:gap-4",
        className,
      )}
      data-slot="app-page-header"
    >
      {mark ? (
        <span className="grid size-11 shrink-0 place-items-center rounded-[10px] border border-border bg-white text-zinc-900">
          {mark}
        </span>
      ) : null}
      <div className="min-w-0 flex-1 basis-56">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {/*
            A HEADING FOR THE EYE, NOT A SECOND ONE FOR A SCREEN READER: `PageShell` already draws the
            page's name in its own `h1` (hidden visually, announced), so marking this one as a heading
            would give the page two names — `getByRole("heading", { name })` then finds two and fails,
            and a screen reader hears the app named twice (#378).
          */}
          <p className="min-w-0 break-words font-semibold text-xl leading-tight">
            {name}
          </p>
          {state ? (
            <span
              className={cn(
                "inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-xs",
                state.connected
                  ? "border-emerald-600/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                  : "border-border bg-muted text-muted-foreground",
              )}
              data-state={state.connected ? "connected" : "not-connected"}
            >
              {state.label}
            </span>
          ) : null}
        </div>
        {description ? (
          <p className="mt-1 max-w-2xl text-pretty text-muted-foreground text-sm leading-relaxed">
            {description}
          </p>
        ) : null}
      </div>
      {action ? (
        <div className="flex shrink-0 flex-wrap items-center gap-2 max-[33.99rem]:basis-full">
          {action}
        </div>
      ) : null}
    </header>
  );
}
