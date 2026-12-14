import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

/**
 * The one small label of the app (#186, piece 3): a state ("Done", "Waiting for you"), a count (the
 * 2 on an agent's row), a fact about a routine. Before there were three drawings: this rectangle
 * for states, a dark circle for counts, and three separate pills called `Chip`.
 *
 * 19px tall, corner 7 (the app's `rounded-md`), 11.25px/500. A count is the same label with a number
 * in it, never a circle. Amber means one thing, as the guide says (§4): it is waiting for the
 * person, so a count is `caution` only when what it counts is what waits on them, and neutral
 * otherwise. A filter that can be taken off is not a label: that is a button (the Audit's chips).
 */
export type Tone = "neutral" | "positive" | "caution" | "negative";

const TONES: Record<Tone, string> = {
  neutral: "bg-foreground/5 text-foreground/70",
  positive:
    "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 dark:bg-emerald-500/15",
  caution:
    "bg-amber-500/10 text-amber-700 dark:text-amber-400 dark:bg-amber-500/15",
  negative: "bg-red-500/10 text-red-700 dark:text-red-400 dark:bg-red-500/15",
};

/** For a label drawn over an icon, where a see-through tone would show the icon behind it. */
const SOLID: Record<Tone, string> = {
  neutral: "bg-foreground text-background",
  positive: "bg-emerald-600 text-white",
  caution: "bg-amber-400 text-amber-950",
  negative: "bg-red-600 text-white",
};

export function Badge({
  tone = "neutral",
  size = "default",
  count = false,
  dot,
  solid = false,
  className,
  children,
  ...props
}: Omit<ComponentProps<"span">, "children"> & {
  tone?: Tone;
  /** `sm` is the 16px label on the rail's icon: corner 5, so it stays a rounded square and not a circle. */
  size?: "default" | "sm";
  /** A number: the same label, at least as wide as it is tall, digits that do not jump. */
  count?: boolean;
  /** A small mark before the text, with its own colour (`bg-…`), for a state that has one. */
  dot?: string;
  solid?: boolean;
  children?: React.ReactNode;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 whitespace-nowrap rounded-md font-medium",
        size === "sm"
          ? "h-4 min-w-4 rounded-[5px] px-1 text-[11px] leading-none"
          : "px-1.5 py-0.5 text-xs",
        count && "justify-center tabular-nums",
        count && size === "default" && "min-w-[19px]",
        solid ? SOLID[tone] : TONES[tone],
        className,
      )}
      {...props}
    >
      {dot ? (
        <span
          aria-hidden="true"
          className={cn("size-1.5 shrink-0 rounded-full", dot)}
        />
      ) : null}
      {children}
    </span>
  );
}
