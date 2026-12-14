import type { AppIcon } from "@/lib/icons";
import { cn } from "@/lib/utils";
import { Icon } from "./icon";

/**
 * Turno Design System v1.1: the one segmented control of the app.
 *
 * A grey track (`bg/muted`) holds the options; the chosen one sits on `bg/surface` with the card
 * shadow and the strong text. Every use is this component: the sidebar's Agents · Spaces, the
 * calendar's view, the board's group-by and the Agents page's My agents · Ready-made agents.
 *
 * `stretch` makes the options share the whole width (the sidebar does), and `icon` is optional so
 * a set that needs a mark (Agents · Spaces) can carry one without a variant of its own.
 */

export type SegmentedOption<T extends string> = {
  id: T;
  label: string;
  icon?: AppIcon;
  /** A number after the label, as the routines bar counts each situation. */
  count?: number;
  /** A count that is a warning rather than information ("With a failure"). */
  countTone?: "muted" | "danger";
};

export function SegmentedControl<T extends string>({
  "aria-label": ariaLabel,
  className,
  dense = false,
  onValueChange,
  options,
  stretch = false,
  value,
}: {
  "aria-label": string;
  className?: string;
  onValueChange: (value: T) => void;
  /**
   * #692 etapa 2: the reference's 3px track with 28px options, for the sidebar's Agentes · Espaços.
   * Every other use keeps the 32px control it already had.
   */
  dense?: boolean;
  options: readonly SegmentedOption<T>[];
  /** The options share the width, each one the same half. */
  stretch?: boolean;
  value: T;
}) {
  return (
    <div
      aria-label={ariaLabel}
      className={cn(
        "inline-flex min-w-0 items-center gap-[2px] rounded-[10px] bg-(--bg-muted) p-[3px]",
        dense ? "h-[34px]" : "h-8 rounded-md",
        stretch && "flex w-full",
        className,
      )}
      role="group"
    >
      {options.map((option) => {
        const current = option.id === value;
        return (
          <button
            aria-pressed={current}
            className={cn(
              "flex min-w-0 items-center justify-center gap-1.5 px-2 text-(length:--text-label) font-medium whitespace-nowrap outline-none transition-colors focus-visible:ring-2 focus-visible:ring-(--border-focus)",
              dense
                ? "h-[28px] rounded-[7px] text-[12.5px]"
                : "h-full rounded-sm",
              current
                ? "bg-(--segment-active) text-(--segment-active-ink) shadow-card"
                : "text-(--text-muted) hover:text-(--text-strong)",
              stretch && "flex-1",
            )}
            key={option.id}
            onClick={() => onValueChange(option.id)}
            type="button"
          >
            {option.icon ? <Icon icon={option.icon} size={16} /> : null}
            <span className="truncate">{option.label}</span>
            {option.count === undefined ? null : (
              <span
                className={cn(
                  "text-xs font-normal tabular-nums",
                  option.countTone === "danger"
                    ? "text-(--text-danger)"
                    : "text-(--text-faint)",
                  current ? "text-(--text-faint)" : "",
                )}
              >
                {option.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
