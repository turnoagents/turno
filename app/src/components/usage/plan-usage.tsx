import { useTranslation } from "react-i18next";
import { BrandMark } from "@/components/marks/brand-mark";
import { markIdOf } from "@/lib/accounts/catalogue";
import type { PlanQuotaWindow } from "@/lib/usage/model";

/**
 * A plan's allowance, drawn the way the product draws usage: the provider's own mark and name at
 * the top, then one line per window with its label, a thin bar, the share LEFT in evidence, and the
 * time until that window comes back.
 *
 * Shared by the two places that show it — the tooltip of the quota ring and the account's own row
 * in Ajustes › Minhas contas de IA — so the two cannot say different things about the same account.
 *
 * LEFT, NOT USED (`% restante`): the number a person acts on is how much they still have, and a
 * bar that empties as it goes is the same picture in reverse. The server sends `usedPercent`
 * (null when the provider did not say, never a zero), so this is where that is turned around: a
 * read that did not happen is "sem dado", never "100% restante".
 *
 * The bar and the ring draw what is LEFT, and use the same colours for the same remaining
 * (`usageColor`): amber below 25% left, red below 10%.
 */

/** Which window each key is, in the person's words. */
export const WINDOW_LABEL: Record<PlanQuotaWindow["key"], string> = {
  session: "5-hour session",
  week: "Week",
  week_model: "Week of model",
  month: "Month",
  other: "Other",
};

/** How much is left, or null when the provider did not say. */
export function remainingPercent(window: PlanQuotaWindow): number | null {
  const used = window.usedPercent;
  if (used === null || !Number.isFinite(used)) return null;
  return Math.max(0, Math.min(100, 100 - used));
}

/**
 * The time until a window comes back, short: "34 min", "5 h 12 min", "5 d 22 h".
 *
 * `null` when there is no reset to show, which is not the same as "now": an absent date is a
 * provider that did not say, and printing a made-up one would be worse than the space it takes.
 */
export function untilReset(
  resetAt: string | null,
  now: number = Date.now(),
): string | null {
  if (!resetAt) return null;
  const at = Date.parse(resetAt);
  if (!Number.isFinite(at)) return null;
  const minutes = Math.max(0, Math.round((at - now) / 60_000));
  if (minutes < 1) return "< 1 min";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours < 24) return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
  const days = Math.floor(hours / 24);
  const restHours = hours % 24;
  return restHours === 0 ? `${days} d` : `${days} d ${restHours} h`;
}

/**
 * The colour of a window by how much of it is LEFT: the same three steps as the ring around the
 * icon (`quota-rings.tsx`), so the bar in the account row and the ring never disagree.
 *
 * The warning starts when there is little left, not when much was used: amber below 25% left, red
 * below 10%.
 */
export function usageColor(remainingPercent: number): string {
  return remainingPercent < 10
    ? "#dc3e42"
    : remainingPercent < 25
      ? "#d58b13"
      : "#22a06b";
}

export function PlanUsage({
  name,
  markId,
  windows,
  /** What to say when the provider sent no window at all. */
  empty,
  /**
   * Whether to draw the provider's mark and name above the windows. The ring's tooltip needs it;
   * the account row does not, because its card is already headed by the provider.
   */
  showProvider = true,
  /**
   * "row": one grid line per window (label, bar, % left, time), the compact form of the usage
   * tooltip (CEO, 15/11). "stacked": the numbers over a full-width bar, for the account row, which
   * must also fit a phone.
   */
  layout = "stacked",
  className,
}: {
  /** The provider, as the person reads it: "ChatGPT", "Claude". */
  name: string;
  /** Its brand id, for the artwork in `shared/marks`; null where no mark is kept. */
  markId: string | null | undefined;
  windows: PlanQuotaWindow[];
  empty?: string;
  showProvider?: boolean;
  layout?: "stacked" | "row";
  className?: string;
}) {
  const { t } = useTranslation();
  const shown = windows.filter((window) => remainingPercent(window) !== null);
  return (
    <div className={className} data-testid="plan-usage">
      {showProvider ? (
        <div className="mb-2.5 flex min-w-0 items-center gap-2">
          <BrandMark id={markId} name={name} className="size-4 shrink-0" />
          <span className="min-w-0 truncate text-sm font-medium" title={name}>
            {name}
          </span>
        </div>
      ) : null}
      {shown.length === 0 ? (
        <p className="text-xs text-muted-foreground" role="status">
          {empty ?? t("No usage data for this account")}
        </p>
      ) : /*
       * One block per window: the label and the numbers on one line that never wraps, the bar
       * under it at full width. It reads the same at 390 px as in a tooltip or a wide row
       * (CEO, 15/11: "17 h 17 min" fell into three lines and the bar shrank to a stub).
       */
      layout === "row" ? (
        <ul className="grid grid-cols-[auto_minmax(3rem,1fr)_auto_auto] items-center gap-x-3 gap-y-1.5 text-xs">
          {shown.map((window) => {
            const left = remainingPercent(window) ?? 0;
            const color = left < 25 ? usageColor(left) : "var(--foreground)";
            const back = untilReset(window.resetAt);
            return (
              <li
                className="contents"
                data-window={window.key}
                key={`${window.key}-${window.scope ?? "account"}`}
              >
                <span className="whitespace-nowrap text-muted-foreground">
                  {t(WINDOW_LABEL[window.key])}
                </span>
                <span
                  aria-hidden="true"
                  className="block h-1 w-full overflow-hidden rounded-full bg-muted"
                >
                  <span
                    className="block h-full min-w-1 rounded-full"
                    style={{ width: `${left}%`, backgroundColor: color }}
                  />
                </span>
                <b
                  className={
                    left < 10
                      ? "whitespace-nowrap text-right font-semibold text-destructive"
                      : left < 25
                        ? "whitespace-nowrap text-right font-semibold text-amber-600 dark:text-amber-500"
                        : "whitespace-nowrap text-right font-semibold"
                  }
                  data-testid="plan-usage-left"
                >
                  {t("{{percent}}% left", { percent: Math.round(left) })}
                </b>
                <span className="whitespace-nowrap text-right text-muted-foreground tabular-nums">
                  {back ?? ""}
                </span>
              </li>
            );
          })}
        </ul>
      ) : (
        <ul className="flex flex-col gap-2.5">
          {shown.map((window) => {
            const left = remainingPercent(window) ?? 0;
            // The text colour while there is room; amber, then red, only when it runs short.
            const color = left < 25 ? usageColor(left) : "var(--foreground)";
            const back = untilReset(window.resetAt);
            const renewal = back
              ? t("renews in {{time}}", { time: back })
              : t("Renewal not informed");
            return (
              <li
                className="flex flex-col gap-1 text-xs"
                data-window={window.key}
                key={`${window.key}-${window.scope ?? "account"}`}
              >
                {/*
                 * THE THREE COLUMNS ARE THE SAME IN EVERY WINDOW, and the renewal column is always
                 * written. A window the provider sent without a reset used to leave the column out,
                 * which moved its percentage to the far right and made the row read differently from
                 * the two below it (#323, CEO 18/11). The fixed columns keep the percentages on one
                 * edge and every row the same height; "Renewal not informed" says the absence in the
                 * same quiet voice as the real time.
                 */}
                <span className="grid grid-cols-[minmax(0,1fr)_4.75rem_9rem] items-baseline gap-x-2">
                  <span className="truncate text-muted-foreground">
                    {t(WINDOW_LABEL[window.key])}
                  </span>
                  <b
                    className={
                      left < 10
                        ? "whitespace-nowrap text-right font-semibold text-destructive tabular-nums"
                        : left < 25
                          ? "whitespace-nowrap text-right font-semibold text-amber-600 tabular-nums dark:text-amber-500"
                          : "whitespace-nowrap text-right font-semibold tabular-nums"
                    }
                    data-testid="plan-usage-left"
                  >
                    {t("{{percent}}% left", { percent: Math.round(left) })}
                  </b>
                  <span
                    className="truncate text-right text-[11px] text-muted-foreground tabular-nums"
                    title={renewal}
                  >
                    {renewal}
                  </span>
                </span>
                <span
                  aria-hidden="true"
                  className="block h-1.5 w-full overflow-hidden rounded-full bg-muted"
                >
                  <span
                    className="block h-full rounded-full"
                    style={{ width: `${left}%`, backgroundColor: color }}
                  />
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** The provider's name and mark as the rows need them, from the account itself. */
export function planUsageFor(
  name: string,
  provider: string,
  windows: PlanQuotaWindow[],
  empty?: string,
) {
  return { name, markId: markIdOf(provider), windows, empty };
}
