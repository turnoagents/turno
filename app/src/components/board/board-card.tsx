import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

/** Shared card surface for tasks, backlog and the serverless site preview. */
export function BoardCard({ className, ...props }: ComponentProps<"article">) {
  return (
    <article
      className={cn(
        "rounded-lg border bg-card p-3 text-card-foreground",
        className,
      )}
      {...props}
    />
  );
}
