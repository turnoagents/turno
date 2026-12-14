import { useAppUpdateAvailable } from "@/lib/desktop/app-update";
import { cn } from "@/lib/utils";

/**
 * A quiet dot saying a newer desktop version is waiting. Nothing at all outside the desktop app
 * or when there is no newer version. Put it inside a `relative` parent; `className` places it.
 */
export function UpdateDot({ className }: { className?: string }) {
  const waiting = useAppUpdateAvailable();
  if (!waiting) return null;
  return (
    <span
      aria-hidden
      className={cn(
        "pointer-events-none size-2 rounded-full bg-primary",
        className,
      )}
      data-testid="settings-update-dot"
    />
  );
}
