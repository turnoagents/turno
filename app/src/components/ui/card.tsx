import type * as React from "react";

import { cn } from "@/lib/utils";

/**
 * The bordered surface a card sits on, used by the conversation canvas.
 *
 * Kept deliberately small: the screens that need a heading or a footer compose them, so there is
 * one border, one radius and one background token for every card in the app.
 */
function Card({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card"
      className={cn(
        "rounded-xl border border-border bg-card text-card-foreground shadow-xs",
        className,
      )}
      {...props}
    />
  );
}

export { Card };
