import { IconAlertTriangle, IconInfoCircle } from "@tabler/icons-react";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * The design system's Aviso: one line of explanation with an icon, on a tinted surface.
 *
 * `danger` is the tone for something that stopped or failed; `info` is the neutral one. The text
 * keeps the column's width, so an Aviso inside a conversation reads as part of it rather than as a
 * floating card. `role="alert"` is on the surface, not on the icon: the whole sentence is what a
 * screen reader should announce.
 */
export function Aviso({
  children,
  tone = "danger",
  className,
  ...props
}: {
  children: ReactNode;
  tone?: "danger" | "info" | "attention";
  className?: string;
} & Omit<ComponentProps<"div">, "children" | "className">) {
  const Icon = tone === "info" ? IconInfoCircle : IconAlertTriangle;
  return (
    <div
      className={cn(
        "flex w-full items-start gap-2 rounded-lg border px-3 py-2.5 text-sm",
        tone === "danger"
          ? "border-destructive/30 bg-destructive/10 text-destructive"
          : tone === "attention"
            ? "border-(--text-warning)/30 bg-(--tint-warning) text-foreground"
            : "border-border bg-muted/50 text-foreground",
        className,
      )}
      data-slot="aviso"
      role="alert"
      {...props}
    >
      <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      <div className="min-w-0 text-pretty">{children}</div>
    </div>
  );
}
