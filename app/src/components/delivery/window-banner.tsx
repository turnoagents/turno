import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { deliveryWindow } from "@/lib/delivery-window";
import type { AgentChannel } from "@/lib/channels/queries";

/**
 * The 24-hour reply window of a customer conversation, above the transcript.
 *
 * Meta only lets the company answer a customer within 24 hours of their last message; a closed
 * window needs an approved template. The banner counts down with the screen's own clock and says
 * when it has closed, so the admin does not draft an answer the guards will refuse.
 */
export function DeliveryWindowBanner({
  delivery,
}: {
  delivery: NonNullable<AgentChannel["delivery"]>;
}) {
  const { t } = useTranslation();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const windowLeft = deliveryWindow(delivery.windowEndsAt, now);
  if (!windowLeft) return null;
  return (
    <div
      className={
        windowLeft.open
          ? "border-b border-amber-500/40 bg-amber-500/10 px-4 py-2 text-sm"
          : "border-b border-destructive/40 bg-destructive/10 px-4 py-2 text-sm"
      }
      role="status"
    >
      {windowLeft.open
        ? windowLeft.hours > 0
          ? t("The 24-hour window closes in {{hours}} h", {
              hours: windowLeft.hours,
            })
          : t("The 24-hour window closes in {{minutes}} min", {
              minutes: windowLeft.minutes,
            })
        : t(
            "The 24-hour window has closed. Only an approved template can reopen the conversation.",
          )}
      <span className="ml-2 text-muted-foreground text-xs">
        {t("Customer: {{name}}", { name: delivery.contactName })}
      </span>
    </div>
  );
}
