import {
  IconAlertTriangle,
  IconCheck,
  IconClockExclamation,
  IconLoader2,
  IconPlayerStop,
  IconUserCheck,
} from "@tabler/icons-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import type { HermesRunStatus } from "@/lib/copilot/hermes-run-status";
import { cn } from "@/lib/utils";

/** What each state says, in the words the interface already uses for the same facts. */
const LABELS: Record<HermesRunStatus, string> = {
  running: "Working",
  waiting_approval: "Waiting for your approval",
  completed: "Done",
  cancelled: "Cancelled",
  failed: "Failed",
  timeout: "Timed out",
};

function Glyph({ status }: { status: HermesRunStatus }) {
  if (status === "running")
    return (
      <Icon
        className="animate-spin motion-reduce:animate-none"
        icon={IconLoader2}
        size={14}
      />
    );
  if (status === "waiting_approval")
    return (
      <Icon className="text-(--icon-ink-warn)" icon={IconUserCheck} size={14} />
    );
  if (status === "completed")
    return (
      <Icon
        className="text-emerald-600 dark:text-emerald-400"
        icon={IconCheck}
        size={14}
      />
    );
  if (status === "cancelled") return <Icon icon={IconPlayerStop} size={14} />;
  if (status === "timeout")
    return (
      <Icon
        className="text-(--icon-ink-warn)"
        icon={IconClockExclamation}
        size={14}
      />
    );
  return (
    <Icon className="text-destructive" icon={IconAlertTriangle} size={14} />
  );
}

/**
 * A discreet line above the composer saying how the running Bot's execution is going.
 *
 * Only Hermes-engine runs report these states, so a conversation with any other Bot draws nothing.
 * `waiting_approval` points at the card that already asks for the decision; `failed` and `timeout`
 * offer the app's own way of trying again, which is sending the last message through the same path
 * the composer uses. So does `cancelled`, for the partial answer a stop leaves behind (#380).
 */
export function RunStatusRow({
  status,
  onReview,
  onRetry,
  paused,
  onResume,
}: {
  status: HermesRunStatus;
  onReview?: () => void;
  onRetry?: () => void;
  /**
   * The Bot is paused, so trying again can only be refused (#384, N9).
   *
   * The button used to send the last message and take a 409 from the server: a retry that cannot
   * work, and a failed request in the console. A paused Bot offers the one action that makes the
   * retry possible instead, and it is the same pause the strip above the conversation shows.
   */
  paused?: boolean;
  onResume?: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div
      aria-live="polite"
      className={cn(
        "mx-4 mb-1 flex min-h-6 flex-wrap items-center gap-2 text-muted-foreground text-xs",
        status === "failed" && "text-destructive",
      )}
      data-run-status={status}
      role="status"
    >
      <Glyph status={status} />
      <span className="font-medium">
        {status === "cancelled"
          ? // A stopped answer, said as one in Portuguese ("Cancelada").
            t(LABELS[status], { context: "answer" })
          : t(LABELS[status])}
      </span>
      {status === "waiting_approval" && onReview ? (
        <Button
          className="-my-1 h-6 px-2 text-xs"
          onClick={onReview}
          size="sm"
          type="button"
          variant="ghost"
        >
          {t("Review")}
        </Button>
      ) : null}
      {(status === "failed" ||
        status === "timeout" ||
        status === "cancelled") &&
      onRetry ? (
        paused && onResume ? (
          <Button
            className="-my-1 h-6 px-2 text-xs"
            onClick={onResume}
            size="sm"
            type="button"
            variant="ghost"
          >
            {t("Agent paused. Resume?")}
          </Button>
        ) : paused ? (
          // No way to lift it from here: say why the retry is not offered, rather than offer a
          // button the server would refuse.
          <span className="text-muted-foreground">
            {t("Not sent: agent paused")}
          </span>
        ) : (
          <Button
            className="-my-1 h-6 px-2 text-xs"
            onClick={onRetry}
            size="sm"
            type="button"
            variant="ghost"
          >
            {t("Try again")}
          </Button>
        )
      ) : null}
    </div>
  );
}
