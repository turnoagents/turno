import { Input as InputPrimitive } from "@base-ui/react/input";
import type * as React from "react";

import { cn } from "@/lib/utils";

/**
 * `size="xl"` is the 44px field for the screens where one question is the whole page (first-run,
 * sign-in). It shares the app's corner and focus ring; only the height and the type size change.
 * It borrows the name of the DOM `size` attribute, so a number still goes through to the element
 * as the character count it always was, and only the word "xl" is ours.
 */
function Input({
  className,
  type,
  size,
  ...props
}: Omit<React.ComponentProps<"input">, "size"> & {
  size?: React.ComponentProps<"input">["size"] | "xl";
}) {
  const xl = size === "xl";
  return (
    <InputPrimitive
      type={type}
      size={xl ? undefined : (size as number | undefined)}
      data-slot="input"
      data-size={xl ? "xl" : undefined}
      className={cn(
        "h-9 w-full min-w-0 rounded-lg border border-input bg-card px-2.5 py-1 text-base transition-[color,border-color,box-shadow] outline-none file:inline-flex file:h-6 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/15 disabled:pointer-events-none disabled:cursor-not-allowed disabled:bg-input/50 disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-2 aria-invalid:ring-destructive/20 md:text-sm dark:bg-input/30 dark:focus-visible:border-white/45 dark:focus-visible:ring-white/10 dark:disabled:bg-input/80 dark:aria-invalid:border-destructive/60 dark:aria-invalid:ring-destructive/25",
        xl && "h-11 px-3.5 text-base md:text-[15px]",
        className,
      )}
      {...props}
    />
  );
}

export { Input };
