import type * as React from "react";
import { useTranslation } from "react-i18next";
import { ItemTitle } from "@/components/ui/item";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";

/**
 * The "?" that keeps a sentence off the row (#595, CEO 30/11).
 *
 * The Approvals screen shows a title and its control; what the row explains used to be a paragraph
 * under it. It lives here instead, one press away: a 16 px circle beside the title, glued to it at 6
 * px so it reads as part of the label, not as a second column.
 *
 * A popover and not a hover-only tooltip: a phone has no hover, and the hint has to open for a
 * keyboard too. Base UI gives the trigger `aria-expanded`, closes on Escape and on a press outside,
 * and returns focus to the "?" — the button's name says which setting it explains.
 */
export function ApprovalHelp({
  title,
  children,
  className,
}: {
  /** What the hint is about, for the button's accessible name and the popover's label. */
  title: string;
  children: React.ReactNode;
  className?: string;
}) {
  const { t } = useTranslation();
  return (
    <Popover>
      <PopoverTrigger
        render={
          <button
            aria-label={t("Help for {{title}}", { title })}
            className={`grid size-4 shrink-0 place-items-center rounded-full border border-(--text-muted)/70 p-0 text-[10px] text-(--text-muted) leading-none outline-none transition-colors hover:border-(--text-muted) hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring ${className ?? ""}`}
            data-slot="approval-help"
            type="button"
          />
        }
      >
        ?
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label={t("Help for {{title}}", { title })}
        className="w-80 max-w-[calc(100vw-2rem)] text-pretty text-[13px] text-muted-foreground leading-relaxed"
        sideOffset={6}
      >
        <p>{children}</p>
      </PopoverContent>
    </Popover>
  );
}

/**
 * A row title with its "?" on the same line, immediately after the last word. A flex row would
 * push the "?" onto a line of its own as soon as the title filled the row, which is not the design;
 * an inline trigger follows the text and wraps with it.
 */
export function SlimRowTitle({
  children,
  help,
}: {
  children: React.ReactNode;
  help?: React.ReactNode;
}) {
  return (
    <ItemTitle className="block! w-auto! gap-0! line-clamp-none text-sm leading-5">
      {children}
      {help ? (
        <span className="ml-1.5 inline-grid align-[-2px]">{help}</span>
      ) : null}
    </ItemTitle>
  );
}
