import type * as React from "react";
import { cn } from "@/lib/utils";
import { Button } from "./button";

/**
 * Design System v1.1: the filter chip of a page bar. A 32px outline button with the chip's own
 * slot name, so a screen and a test can tell it from a primary or a plain secondary action. The
 * count, the icon and the accessible label stay the caller's.
 */
export function FilterChip({
  className,
  size = "default",
  variant = "outline",
  ...props
}: React.ComponentProps<typeof Button>) {
  return (
    <Button
      className={cn("gap-1.5", className)}
      data-slot="filter-chip"
      size={size}
      variant={variant}
      {...props}
    />
  );
}
