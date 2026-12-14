import { type ReactNode, useState } from "react";
import { icons } from "@/lib/icons";
import { cn } from "@/lib/utils";

/** The small capitals over a group of the UI-V2 sidebar (#300): CHAT, AGENTS, PEOPLE. */
export function WsLabel({
  children,
  actions,
  className,
}: {
  children: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex h-7 items-center justify-between pr-1 pl-2.5 text-[12px] font-normal text-(--ws-muted)",
        className,
      )}
    >
      <span>{children}</span>
      {actions ? (
        <span className="flex items-center gap-1">{actions}</span>
      ) : null}
    </div>
  );
}

/** A 28px round icon button of the sidebar (#692): a grey glyph that lights on hover. */
export const wsIconButton =
  "grid size-7 place-items-center rounded-full text-(--icon-default) outline-none transition-colors hover:bg-(--bg-hover) hover:text-(--text-strong) focus-visible:ring-2 focus-visible:ring-ring [&_svg.app-icon]:size-4";

/** Shown only while the group is pointed at, focused or has its menu open. */
export const wsOnHover =
  "opacity-0 group-focus-within/agents:opacity-100 group-hover/agents:opacity-100 aria-expanded:opacity-100";

/**
 * A group of the sidebar that folds: its title with a chevron ("Surfaces ⌄"), the actions on the
 * right and the rows under it. Folded or open is remembered per group, so it is as the person left it.
 */
export function WsSection({
  actions,
  children,
  fill = false,
  id,
  label,
}: {
  actions?: ReactNode;
  children: ReactNode;
  /** The rows hug their content up to five rows, then scroll inside: they never push the agents out of sight. */
  fill?: boolean;
  id: string;
  label: string;
}) {
  const key = `ws-section-${id}`;
  const [open, setOpen] = useState(() => {
    try {
      return window.localStorage.getItem(key) !== "closed";
    } catch {
      return true;
    }
  });
  const toggle = () => {
    setOpen(!open);
    try {
      window.localStorage.setItem(key, open ? "closed" : "open");
    } catch {
      // Private mode: it folds for this visit only.
    }
  };
  return (
    <section
      aria-label={label}
      className={cn("mt-4", "shrink-0")}
      data-testid={`ws-section-${id}`}
    >
      <WsLabel actions={actions}>
        <button
          aria-controls={`ws-section-${id}-rows`}
          aria-expanded={open}
          className="-ml-1 flex items-center gap-0.5 rounded px-1 text-left text-[12px] font-normal text-(--ws-muted) outline-none hover:text-(--ws-ink) focus-visible:ring-2 focus-visible:ring-ring"
          data-testid={`ws-section-${id}-toggle`}
          onClick={toggle}
          type="button"
        >
          {label}
          <icons.workspace.sectionOpen
            className={cn(
              "size-3.5 transition-transform [--icon-stroke:2]",
              !open && "-rotate-90",
            )}
            size={14}
          />
        </button>
      </WsLabel>
      {open ? (
        <div
          className={cn(
            "mt-0.5",
            fill &&
              "max-h-[168px] overflow-y-auto overscroll-contain [scrollbar-width:thin]",
          )}
          id={`ws-section-${id}-rows`}
        >
          {children}
        </div>
      ) : null}
    </section>
  );
}
