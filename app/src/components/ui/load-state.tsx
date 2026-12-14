import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

/**
 * What a list shows while its read is still going, which includes the quiet retries the app makes
 * when the server is restarting (#419). Shape of the rows to come, not a spinner and not an error.
 */
const WIDTHS = [70, 58, 64, 46, 52, 40];

export function LoadingRows({
  rows = 3,
  className,
}: {
  rows?: number;
  className?: string;
}) {
  const { t } = useTranslation();
  return (
    <div
      aria-busy="true"
      aria-label={t("Loading…")}
      className={cn("grid gap-2 px-3.5 py-1.5", className)}
      data-testid="load-state-skeleton"
      role="status"
    >
      {WIDTHS.slice(0, rows).map((width) => (
        <div className="flex items-center gap-2.5" key={width}>
          <Skeleton className="size-5 shrink-0 rounded-full" />
          <Skeleton className="h-3 flex-1" style={{ maxWidth: `${width}%` }} />
        </div>
      ))}
    </div>
  );
}

/**
 * The failure of a read, shown only after the app has given up retrying, with the way out that does
 * not need a page reload: it asks the server again, and the list comes back by itself if the server
 * is up.
 */
export function LoadError({
  message,
  onRetry,
  retrying,
  className,
}: {
  message: string;
  onRetry: () => void;
  retrying?: boolean;
  className?: string;
}) {
  const { t } = useTranslation();
  return (
    <div
      className={cn("grid justify-items-start gap-1.5", className)}
      data-testid="load-state-error"
    >
      <p className="text-[12px] text-destructive" role="alert">
        {message}
      </p>
      <Button
        disabled={retrying}
        onClick={onRetry}
        size="sm"
        type="button"
        variant="outline"
      >
        {t("Retry")}
      </Button>
    </div>
  );
}
