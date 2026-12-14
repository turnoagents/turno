import type { AppIcon, AppIconProps } from "@/lib/icons";
import { cn } from "@/lib/utils";

/** The only sizes the icon rule allows: navigation bars, tabs and buttons, rows, badges. */
export type IconSize = 14 | 16 | 18 | 20;

/**
 * An icon at the app's one stroke weight and on its size scale.
 *
 * The stroke is the rule, not a per-call choice: an active row changes colour and background, never
 * weight. `className` is where a caller says which ink the icon is drawn in; a filled control leaves
 * it inheriting the label's colour, which is what keeps its icon legible on a coloured surface.
 */
export function Icon({
  icon: Glyph,
  size = 20,
  className,
  ...props
}: { icon: AppIcon; size?: IconSize } & Omit<AppIconProps, "size">) {
  return (
    <Glyph
      aria-hidden="true"
      className={cn("app-icon shrink-0", className)}
      size={size}
      stroke={1.25}
      {...props}
    />
  );
}
