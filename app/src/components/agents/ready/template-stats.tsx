import { IconDownload, IconStarFilled } from "@tabler/icons-react";
import { useTranslation } from "react-i18next";
import type { TemplateStats } from "@/lib/agents/templates";

/**
 * The card's "★ 4,9  ↓ 18,2 mil" line. It exists for the beta: until `OPENBOT_TEMPLATE_STATS` is on
 * the server sends no `stats`, this is given nothing, and the card has no row at all. Switched on,
 * the numbers are the real ones: installs counted from the trail, and a rating only when somebody
 * has rated (a null rating hides the star rather than drawing a zero).
 */
export function TemplateStatsRow({
  stats,
}: {
  stats: TemplateStats | undefined;
}) {
  const { t, i18n } = useTranslation();
  if (!stats) return null;
  const compact = new Intl.NumberFormat(i18n.language, {
    maximumFractionDigits: 1,
    notation: "compact",
  });
  return (
    <ul
      aria-label={t("How it was received")}
      className="flex items-center gap-3.5 text-[13px] text-muted-foreground tabular-nums"
    >
      {stats.rating ? (
        <li
          className="flex items-center gap-1"
          title={t("{{count}} ratings", { count: stats.rating.count })}
        >
          <IconStarFilled aria-hidden className="size-3.5" />
          <span>
            <span className="sr-only">{t("Rating")} </span>
            {stats.rating.average.toLocaleString(i18n.language, {
              maximumFractionDigits: 1,
              minimumFractionDigits: 1,
            })}
          </span>
        </li>
      ) : null}
      <li className="flex items-center gap-1">
        <IconDownload aria-hidden className="size-3.5" />
        <span>
          <span className="sr-only">{t("Installs")} </span>
          {compact.format(stats.installs)}
        </span>
      </li>
    </ul>
  );
}
