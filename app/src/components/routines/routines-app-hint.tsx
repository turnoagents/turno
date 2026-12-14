import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";

/**
 * Beside Routines in a list of apps a Bot can use: what asking for one sounds like, and the way to
 * the Routines page. Without it, Routines reads as one more app next to Gmail, with no hint that it
 * means "do this on a schedule".
 */
export function RoutinesAppHint({ className }: { className?: string }) {
  const { t } = useTranslation();
  /*
   * ON A PHONE IT GOES UNDER THE NAME. The row is the app's name first: sharing one line with this
   * sentence cut "Rotinas" down to "Ro…". The row wraps, so the sentence and the link take the line
   * below at the row's full width, and sit beside the name again where there is room.
   */
  return (
    <span
      className={cn(
        "flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-muted-foreground text-xs max-sm:w-full sm:ml-auto",
        className,
      )}
    >
      <span className="text-pretty">
        {t("Set a schedule and let an agent do the work.")}
      </span>
      <Link
        className="shrink-0 font-medium text-foreground underline-offset-2 hover:underline"
        to="/routines"
      >
        {t("Open Routines")}
      </Link>
    </span>
  );
}
