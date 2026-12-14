/**
 * A few bars as a page draws them (Figma Páginas 03, "Entregas por dia"): the title, the bars and
 * their names, with no axis or grid. A longer or richer chart keeps the full renderer.
 */

import { formatInteractiveNumber } from "@openbot/shared/interactive-chat";
import type { PageBlock } from "@openbot/shared/pages";
import { useTranslation } from "react-i18next";
import { SERIES_COLOURS } from "@/components/gallery/palette";
import { cn } from "@/lib/utils";

const MOST_BARS = 8;
/** The longest name that fits under a bar, and under one of the few bars of a project's statuses. */
const NAME = 10;
const NAME_OF_FEW = 14;
const FEW = 5;
const TALLEST = 90;

type Bar = { label: string; value: number };
export type PlainBars = {
  bars: Bar[];
  format?: "number" | "currency" | "percent" | "compact";
  currency?: string;
  unit?: string;
};

/** The bars, when the block is one series of a few positive values; null for any other chart. */
export function plainBars(block: PageBlock): PlainBars | null {
  const { chartType, data, series, xKey, yAxis, stacked, layout, subtitle } =
    block.props as Record<string, unknown>;
  if ((chartType ?? "bar") !== "bar" || stacked || yAxis || subtitle)
    return null;
  if (layout === "vertical" || !Array.isArray(data)) return null;
  if (data.length === 0 || data.length > MOST_BARS) return null;
  if (!Array.isArray(series) || series.length !== 1) return null;
  const one = series[0] as string | { key?: unknown; type?: unknown };
  const key = typeof one === "string" ? one : one?.key;
  if (typeof key !== "string" || typeof xKey !== "string") return null;
  if (typeof one === "object" && one.type && one.type !== "bar") return null;
  const bars = data.map((row) => {
    const cells = (row ?? {}) as Record<string, unknown>;
    return { label: String(cells[xKey] ?? ""), value: Number(cells[key]) };
  });
  if (bars.some((bar) => !Number.isFinite(bar.value) || bar.value < 0))
    return null;
  // Names that would not fit under a bar need the full chart's axis.
  const longest = bars.length <= FEW ? NAME_OF_FEW : NAME;
  if (bars.some((bar) => bar.label.length > longest)) return null;
  const { format, currency, unit } = block.props as Partial<PlainBars>;
  return { bars, format, currency, unit };
}

export function PageBars({
  bars: { bars, format, currency, unit },
  title,
}: {
  bars: PlainBars;
  title?: unknown;
}) {
  const { i18n } = useTranslation();
  const most = Math.max(...bars.map((bar) => bar.value), 1);
  // On a phone a name such as "Em andamento" takes two lines; every name then keeps that height.
  const twoLines = bars.some((bar) => bar.label.length > NAME);
  return (
    <figure
      className="rounded-xl border border-(--border-default) bg-(--bg-surface) px-[17px] pt-[15px] pb-[15px]"
      data-block-type="Chart"
    >
      {typeof title === "string" && title.trim() ? (
        <figcaption className="mb-3 font-semibold text-(--text-strong) text-[13px] leading-4">
          {title}
        </figcaption>
      ) : null}
      <ul
        className={cn(
          "flex h-[120px] items-end gap-[18px] max-sm:gap-2",
          twoLines && "max-sm:-mx-1.5 max-sm:h-[134px] max-sm:gap-1",
        )}
      >
        {bars.map((bar, index) => {
          const value = formatInteractiveNumber(bar.value, {
            format,
            currency,
            unit,
            locale: i18n.language,
          });
          return (
            <li
              className="group/bar flex min-w-0 flex-1 flex-col items-center gap-1.5"
              // biome-ignore lint/suspicious/noArrayIndexKey: a bar is its place; two may share a name.
              key={index}
            >
              <span className="relative flex flex-col items-center">
                <span className="absolute -top-[15px] whitespace-nowrap text-(--text-muted) text-[11.5px] leading-[14px] opacity-0 tabular-nums transition-opacity group-hover/bar:opacity-100">
                  {value}
                </span>
                <span
                  aria-hidden
                  className="block w-9 max-w-full rounded-md"
                  style={{
                    background: SERIES_COLOURS[0],
                    height: Math.max(
                      bar.value > 0 ? 3 : 1,
                      Math.round((bar.value / most) * TALLEST),
                    ),
                  }}
                />
              </span>
              <span
                className={cn(
                  "text-(--text-muted) text-[11.5px] leading-[14px]",
                  twoLines
                    ? "whitespace-nowrap max-sm:h-7 max-sm:whitespace-normal max-sm:text-center max-sm:text-[11px]"
                    : "max-w-full truncate",
                )}
              >
                {bar.label}
              </span>
            </li>
          );
        })}
      </ul>
    </figure>
  );
}

/** A chart with nothing to draw yet: the same card, at the height of one line. */
export function EmptyChart({ title }: { title?: unknown }) {
  const { t } = useTranslation();
  return (
    <figure
      className="rounded-xl border border-(--border-default) bg-(--bg-surface) px-[17px] pt-[15px] pb-[15px]"
      data-block-type="Chart"
    >
      {typeof title === "string" && title.trim() ? (
        <figcaption className="mb-2 font-semibold text-(--text-strong) text-[13px] leading-4">
          {title}
        </figcaption>
      ) : null}
      <p className="text-(--text-muted) text-[13px] leading-[18px]">
        {t("Nothing here yet.")}
      </p>
    </figure>
  );
}
