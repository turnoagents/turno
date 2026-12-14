import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { desktopReconnectQueryOptions } from "@/lib/desktop/queries";
import { desktopShell } from "@/lib/desktop/shell";

/**
 * A quiet line while the desktop's status poll is late (#577). The window stays on the app: one
 * failed poll is a busy server, not a stopped Turno. Only a healthy check that keeps failing shows
 * this, and a single answer hides it again.
 *
 * Nothing is drawn in a browser, where there is no desktop to reconnect to.
 */
export function DesktopReconnectBanner() {
  const { t } = useTranslation();
  const { data } = useQuery(desktopReconnectQueryOptions());
  if (!desktopShell() || data !== true) return null;
  return (
    <div
      className="sticky top-0 z-50 border-border border-b bg-background/90 px-4 py-1.5 text-center text-muted-foreground text-xs backdrop-blur"
      role="status"
    >
      {t("Reconnecting…")}
    </div>
  );
}
