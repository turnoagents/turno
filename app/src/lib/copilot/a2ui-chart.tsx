/**
 * Native interactive Recharts `Chart` component for A2UI (#798 Phase 1).
 *
 * Adapted from CopilotKit/OpenBot #3116 (commit 527c4024, MIT) and #2564 (commit 6ee661ec, MIT).
 * Supports 12 chart types: line, area, bar (vertical, stacked, horizontal), pie, donut, scatter,
 * radar, funnel, composed, treemap, and gauge — with hover/touch tooltip, clickable legend,
 * brush range selection for long series, chart↔table toggle, CSV download, Intl formatting,
 * 5,000-point cap with warning, theme CSS tokens, screen-reader table, and reduced-motion support.
 */
import {
  capChartData,
  chartDataToCsv,
  estimateYAxisWidth,
  formatAxisTick,
  formatInteractiveNumber,
  MAX_CHART_POINTS,
} from "@openbot/shared/interactive-chat";
import { BarChart3, Download, Table as TableIcon } from "lucide-react";
import { motion } from "motion/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  Brush,
  CartesianGrid,
  Cell,
  ComposedChart,
  Funnel,
  FunnelChart,
  LabelList,
  Line,
  LineChart,
  Pie,
  PieChart,
  PolarAngleAxis,
  PolarGrid,
  PolarRadiusAxis,
  Radar,
  RadarChart,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  Treemap,
  XAxis,
  YAxis,
} from "recharts";
import { seriesColour } from "@/components/gallery/palette";
import {
  INTERACTIVE_DURATION,
  INTERACTIVE_MOTION,
  usePrefersReducedMotion,
} from "./interactive-motion";

/** The band behind the hovered category: the theme's muted tone, light, never Recharts' grey block. */
const TOOLTIP_CURSOR = {
  fill: "var(--muted)",
  fillOpacity: 0.6,
  stroke: "var(--border)",
};

const LABEL_ROOM = 62;
const NARROW = 420;
const BRUSH_THRESHOLD = 14;

export type ChartSeriesSpec =
  | string
  | {
      key: string;
      label?: string;
      type?: "line" | "bar" | "area";
      stackId?: string;
    };

export type A2UIChartProps = {
  title?: string;
  subtitle?: string;
  chartType?:
    | "line"
    | "area"
    | "bar"
    | "stackedBar"
    | "horizontalBar"
    | "pie"
    | "donut"
    | "scatter"
    | "radar"
    | "funnel"
    | "composed"
    | "treemap"
    | "gauge";
  data?: Record<string, unknown>[];
  xKey?: string;
  series?: ChartSeriesSpec[];
  stacked?: boolean;
  layout?: "horizontal" | "vertical";
  format?: "number" | "currency" | "percent" | "compact";
  currency?: string;
  unit?: string;
  height?: number;
  yAxis?: {
    min?: number | "auto";
    max?: number | "auto";
    width?: number;
  };
  /** Gauge target/max when `chartType === "gauge"`. */
  maxValue?: number;
};

type NormalizedSeries = {
  key: string;
  label: string;
  type?: "line" | "bar" | "area";
  stackId?: string;
  color: string;
};

function withStableRowKeys(
  rows: readonly Record<string, unknown>[],
  xKey: string,
): { key: string; row: Record<string, unknown>; colorIndex: number }[] {
  const seen = new Map<string, number>();
  return rows.map((row, colorIndex) => {
    const base = String(row[xKey] ?? "row");
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return {
      key: count === 0 ? base : `${base}#${count}`,
      row,
      colorIndex,
    };
  });
}

/** "Semana 1" → "Sem. 1"; "Janeiro" → "Jan."; anything short enough is untouched. */
export function shortenCategory(label: string, room = LABEL_ROOM): string {
  const trimmed = label.trim();
  const fits = Math.max(2, Math.floor((room * 0.75) / 6.6));
  if (trimmed.length <= fits) return trimmed;
  const [word, ...rest] = trimmed.split(/\s+/);
  const tail = rest.join(" ");
  const head = word && word.length > 4 ? `${word.slice(0, 3)}.` : (word ?? "");
  return [head, tail].filter(Boolean).join(" ");
}

/** "receita" → "Receita"; "total_bruto" → "Total bruto"; a written label is left alone. */
export function readableSeriesLabel(key: string): string {
  if (/\s/.test(key.trim()) || /[^\w.-]/.test(key)) return key;
  const words = key
    .replace(/[_-]+/g, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Bars and areas start at zero so visual length stays proportional to value. */
export function fromZero(props: A2UIChartProps): A2UIChartProps {
  const type = props.chartType ?? "bar";
  if (
    type !== "bar" &&
    type !== "area" &&
    type !== "stackedBar" &&
    type !== "horizontalBar"
  ) {
    return props;
  }
  if (props.yAxis?.min !== undefined) return props;
  return { ...props, yAxis: { ...(props.yAxis ?? {}), min: 0 } };
}

export function A2UIChart(rawProps: A2UIChartProps) {
  const props = fromZero(rawProps);
  const { t, i18n } = useTranslation();
  const locale = i18n.language || "pt-BR";
  const reducedMotion = usePrefersReducedMotion();
  const frame = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [view, setView] = useState<"chart" | "table">("chart");
  const [hiddenKeys, setHiddenKeys] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    const element = frame.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      const measured = entry?.contentRect.width ?? 0;
      if (measured > 0) setWidth(measured);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const capped = useMemo(
    () => capChartData(props.data ?? [], MAX_CHART_POINTS),
    [props.data],
  );

  const xKey = useMemo(() => {
    if (props.xKey) return props.xKey;
    const first = capped.data[0];
    if (!first) return "label";
    return Object.keys(first)[0] ?? "label";
  }, [props.xKey, capped.data]);

  const series = useMemo<NormalizedSeries[]>(() => {
    const list = props.series ?? [];
    if (list.length > 0) {
      return list.map((entry, idx) => {
        if (typeof entry === "string") {
          return {
            key: entry,
            label: readableSeriesLabel(entry),
            color: seriesColour(idx),
          };
        }
        return {
          key: entry.key,
          label: entry.label ?? readableSeriesLabel(entry.key),
          type: entry.type,
          stackId: entry.stackId,
          color: seriesColour(idx),
        };
      });
    }
    const first = capped.data[0];
    if (!first) return [];
    return Object.keys(first)
      .filter((k) => k !== xKey && typeof first[k] === "number")
      .map((k, idx) => ({
        key: k,
        label: readableSeriesLabel(k),
        color: seriesColour(idx),
      }));
  }, [props.series, capped.data, xKey]);

  const visibleSeries = useMemo(
    () => series.filter((s) => !hiddenKeys.has(s.key)),
    [series, hiddenKeys],
  );

  const narrow = width > 0 && width < NARROW;
  const chartType = props.chartType ?? "bar";
  const chartHeight = props.height ?? 280;
  const isAnimated = !reducedMotion;
  const animDuration = isAnimated ? INTERACTIVE_DURATION.chartDrawMs : 0;

  const formatVal = (val: unknown): string =>
    typeof val === "number"
      ? formatInteractiveNumber(val, {
          format: props.format,
          currency: props.currency,
          unit: props.unit,
          locale,
        })
      : String(val ?? "");

  const formatAxis = (val: unknown): string =>
    typeof val === "number"
      ? formatAxisTick(val, {
          format: props.format,
          currency: props.currency,
          unit: props.unit,
          locale,
        })
      : String(val ?? "");

  const toggleSeries = (key: string) => {
    setHiddenKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else if (next.size < series.length - 1) next.add(key);
      return next;
    });
  };

  const handleDownloadCsv = () => {
    const columns = [
      { key: xKey, label: readableSeriesLabel(xKey) },
      ...series.map((s) => ({ key: s.key, label: s.label })),
    ];
    const csv = chartDataToCsv(capped.data, columns);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${(props.title ?? "grafico").toLowerCase().replace(/[^a-z0-9]+/g, "-")}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const displayData = useMemo(() => {
    // Only axis labels need shortening; funnel, radar, pie and horizontal-bar labels sit in
    // their own room and read better whole.
    const shortensCategories =
      chartType === "line" ||
      chartType === "area" ||
      chartType === "bar" ||
      chartType === "stackedBar" ||
      chartType === "composed";
    if (!narrow || !shortensCategories || capped.data.length === 0)
      return capped.data;
    const room = Math.max(
      24,
      Math.floor((width - 96) / Math.max(1, capped.data.length)),
    );
    const shortened = capped.data.map((row) => {
      const value = row[xKey];
      return typeof value === "string"
        ? { ...row, [xKey]: shortenCategory(value, room) }
        : row;
    });
    const unique = new Set(shortened.map((r) => String(r[xKey] ?? "")));
    return unique.size === shortened.length ? shortened : capped.data;
  }, [capped.data, chartType, narrow, width, xKey]);

  const keyedDisplayData = useMemo(
    () => withStableRowKeys(displayData, xKey),
    [displayData, xKey],
  );
  const keyedCappedData = useMemo(
    () => withStableRowKeys(capped.data, xKey),
    [capped.data, xKey],
  );

  const yAxisWidth = useMemo(() => {
    if (props.yAxis?.width !== undefined) return props.yAxis.width;
    const values: number[] = [];
    for (const row of displayData) {
      for (const s of visibleSeries) {
        const v = row[s.key];
        if (typeof v === "number" && Number.isFinite(v)) values.push(v);
      }
    }
    if (typeof props.yAxis?.min === "number") values.push(props.yAxis.min);
    if (typeof props.yAxis?.max === "number") values.push(props.yAxis.max);
    return estimateYAxisWidth(values, (v) =>
      formatAxisTick(v, {
        format: props.format,
        currency: props.currency,
        unit: props.unit,
        locale,
      }),
    );
  }, [
    displayData,
    visibleSeries,
    props.yAxis?.width,
    props.yAxis?.min,
    props.yAxis?.max,
    props.format,
    props.currency,
    props.unit,
    locale,
  ]);

  const tooltipStyle = {
    backgroundColor: "var(--popover)",
    borderColor: "var(--border)",
    color: "var(--popover-foreground)",
    borderRadius: "var(--radius-md)",
    fontSize: "12px",
  };

  const showBrush =
    displayData.length > BRUSH_THRESHOLD &&
    (chartType === "line" ||
      chartType === "area" ||
      chartType === "bar" ||
      chartType === "stackedBar" ||
      chartType === "composed");

  const yDomain: [number | "auto", number | "auto"] = [
    props.yAxis?.min ?? "auto",
    props.yAxis?.max ?? "auto",
  ];

  const primaryKey = visibleSeries[0]?.key ?? series[0]?.key ?? "value";

  const renderChart = () => {
    if (capped.data.length === 0) {
      return (
        <p className="py-8 text-center text-xs text-[var(--muted-foreground)]">
          {t("No data available.")}
        </p>
      );
    }

    if (chartType === "line") {
      return (
        <LineChart data={displayData}>
          <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" />
          <XAxis
            dataKey={xKey}
            stroke="var(--muted-foreground)"
            tick={{ fontSize: 12 }}
          />
          <YAxis
            domain={yDomain}
            stroke="var(--muted-foreground)"
            tick={{ fontSize: 12 }}
            tickFormatter={formatAxis}
            width={yAxisWidth}
          />
          <Tooltip
            contentStyle={tooltipStyle}
            cursor={TOOLTIP_CURSOR}
            formatter={(v) => formatVal(v)}
          />
          {visibleSeries.map((s) => (
            <Line
              animationDuration={animDuration}
              dataKey={s.key}
              dot={displayData.length <= 24}
              isAnimationActive={isAnimated}
              key={s.key}
              name={s.label}
              stroke={s.color}
              strokeWidth={2}
              type="monotone"
            />
          ))}
          {showBrush ? (
            <Brush dataKey={xKey} height={20} stroke="var(--chart-1)" />
          ) : null}
        </LineChart>
      );
    }

    if (chartType === "area") {
      return (
        <AreaChart data={displayData}>
          <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" />
          <XAxis
            dataKey={xKey}
            stroke="var(--muted-foreground)"
            tick={{ fontSize: 12 }}
          />
          <YAxis
            domain={yDomain}
            stroke="var(--muted-foreground)"
            tick={{ fontSize: 12 }}
            tickFormatter={formatAxis}
            width={yAxisWidth}
          />
          <Tooltip
            contentStyle={tooltipStyle}
            cursor={TOOLTIP_CURSOR}
            formatter={(v) => formatVal(v)}
          />
          {visibleSeries.map((s) => (
            <Area
              animationDuration={animDuration}
              dataKey={s.key}
              fill={s.color}
              fillOpacity={0.18}
              isAnimationActive={isAnimated}
              key={s.key}
              name={s.label}
              stackId={props.stacked ? "stack" : s.stackId}
              stroke={s.color}
              strokeWidth={2}
              type="monotone"
            />
          ))}
          {showBrush ? (
            <Brush dataKey={xKey} height={20} stroke="var(--chart-1)" />
          ) : null}
        </AreaChart>
      );
    }

    if (chartType === "pie" || chartType === "donut") {
      return (
        <PieChart>
          <Tooltip
            contentStyle={tooltipStyle}
            cursor={TOOLTIP_CURSOR}
            formatter={(v) => formatVal(v)}
          />
          <Pie
            animationDuration={animDuration}
            cx="50%"
            cy="50%"
            data={displayData}
            dataKey={primaryKey}
            innerRadius={chartType === "donut" ? "52%" : 0}
            isAnimationActive={isAnimated}
            nameKey={xKey}
            outerRadius="80%"
            paddingAngle={chartType === "donut" ? 2 : 0}
          >
            {keyedDisplayData.map((entry) => (
              <Cell
                fill={seriesColour(entry.colorIndex)}
                key={`cell-${entry.key}`}
              />
            ))}
          </Pie>
        </PieChart>
      );
    }

    if (chartType === "gauge") {
      const firstRow = displayData[0] ?? {};
      const current = Number(firstRow[primaryKey] ?? 0);
      const maxVal = Math.max(1, props.maxValue ?? 100);
      const clamped = Math.max(0, Math.min(maxVal, current));
      const gaugeData = [
        { name: visibleSeries[0]?.label ?? "Atual", value: clamped },
        { name: "Restante", value: Math.max(0, maxVal - clamped) },
      ];
      return (
        <PieChart>
          <Tooltip
            contentStyle={tooltipStyle}
            cursor={TOOLTIP_CURSOR}
            formatter={(v) => formatVal(v)}
          />
          <Pie
            animationDuration={animDuration}
            cx="50%"
            cy="78%"
            data={gaugeData}
            dataKey="value"
            endAngle={0}
            innerRadius="62%"
            isAnimationActive={isAnimated}
            outerRadius="92%"
            startAngle={180}
          >
            <Cell fill="var(--chart-1)" />
            <Cell fill="var(--muted)" />
          </Pie>
        </PieChart>
      );
    }

    if (chartType === "scatter") {
      const yKey = visibleSeries[0]?.key ?? "y";
      return (
        <ScatterChart>
          <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" />
          <XAxis
            dataKey={xKey}
            name={xKey}
            stroke="var(--muted-foreground)"
            tick={{ fontSize: 12 }}
            type="number"
          />
          <YAxis
            dataKey={yKey}
            name={visibleSeries[0]?.label ?? yKey}
            stroke="var(--muted-foreground)"
            tick={{ fontSize: 12 }}
            tickFormatter={formatAxis}
            type="number"
            width={yAxisWidth}
          />
          <Tooltip
            contentStyle={tooltipStyle}
            cursor={TOOLTIP_CURSOR}
            formatter={(v) => formatVal(v)}
          />
          <Scatter
            animationDuration={animDuration}
            data={displayData}
            fill="var(--chart-1)"
            isAnimationActive={isAnimated}
            name={visibleSeries[0]?.label ?? yKey}
          />
        </ScatterChart>
      );
    }

    if (chartType === "radar") {
      return (
        <RadarChart cx="50%" cy="50%" data={displayData} outerRadius="75%">
          <PolarGrid stroke="var(--border)" />
          <PolarAngleAxis
            dataKey={xKey}
            tick={{ fill: "var(--muted-foreground)", fontSize: 11 }}
          />
          <PolarRadiusAxis
            tick={{ fill: "var(--muted-foreground)", fontSize: 10 }}
          />
          <Tooltip
            contentStyle={tooltipStyle}
            cursor={TOOLTIP_CURSOR}
            formatter={(v) => formatVal(v)}
          />
          {visibleSeries.map((s) => (
            <Radar
              animationDuration={animDuration}
              dataKey={s.key}
              fill={s.color}
              fillOpacity={0.22}
              isAnimationActive={isAnimated}
              key={s.key}
              name={s.label}
              stroke={s.color}
            />
          ))}
        </RadarChart>
      );
    }

    if (chartType === "funnel") {
      return (
        <FunnelChart>
          <Tooltip
            contentStyle={tooltipStyle}
            cursor={TOOLTIP_CURSOR}
            formatter={(v) => formatVal(v)}
          />
          <Funnel
            animationDuration={animDuration}
            data={displayData}
            dataKey={primaryKey}
            isAnimationActive={isAnimated}
          >
            <LabelList
              dataKey={xKey}
              fill="var(--foreground)"
              position="right"
              stroke="none"
            />
            {keyedDisplayData.map((entry) => (
              <Cell
                fill={seriesColour(entry.colorIndex)}
                key={`funnel-${entry.key}`}
              />
            ))}
          </Funnel>
        </FunnelChart>
      );
    }

    if (chartType === "treemap") {
      return (
        <Treemap
          animationDuration={animDuration}
          data={displayData}
          dataKey={primaryKey}
          fill="var(--chart-1)"
          isAnimationActive={isAnimated}
          nameKey={xKey}
          stroke="var(--card)"
        >
          <Tooltip
            contentStyle={tooltipStyle}
            cursor={TOOLTIP_CURSOR}
            formatter={(v) => formatVal(v)}
          />
        </Treemap>
      );
    }

    if (chartType === "composed") {
      return (
        <ComposedChart data={displayData}>
          <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" />
          <XAxis
            dataKey={xKey}
            stroke="var(--muted-foreground)"
            tick={{ fontSize: 12 }}
          />
          <YAxis
            domain={yDomain}
            stroke="var(--muted-foreground)"
            tick={{ fontSize: 12 }}
            tickFormatter={formatAxis}
            width={yAxisWidth}
          />
          <Tooltip
            contentStyle={tooltipStyle}
            cursor={TOOLTIP_CURSOR}
            formatter={(v) => formatVal(v)}
          />
          {visibleSeries.map((s, idx) =>
            s.type === "line" || (s.type === undefined && idx > 0) ? (
              <Line
                animationDuration={animDuration}
                dataKey={s.key}
                isAnimationActive={isAnimated}
                key={s.key}
                name={s.label}
                stroke={s.color}
                strokeWidth={2}
                type="monotone"
              />
            ) : s.type === "area" ? (
              <Area
                animationDuration={animDuration}
                dataKey={s.key}
                fill={s.color}
                fillOpacity={0.18}
                isAnimationActive={isAnimated}
                key={s.key}
                name={s.label}
                stroke={s.color}
              />
            ) : (
              <Bar
                animationDuration={animDuration}
                dataKey={s.key}
                fill={s.color}
                isAnimationActive={isAnimated}
                key={s.key}
                name={s.label}
                radius={[4, 4, 0, 0]}
              />
            ),
          )}
          {showBrush ? (
            <Brush dataKey={xKey} height={20} stroke="var(--chart-1)" />
          ) : null}
        </ComposedChart>
      );
    }

    // Default: bar / stackedBar / horizontalBar
    const horizontal =
      chartType === "horizontalBar" || props.layout === "vertical";
    const isStacked = chartType === "stackedBar" || Boolean(props.stacked);
    return (
      <BarChart
        data={displayData}
        layout={horizontal ? "vertical" : "horizontal"}
      >
        <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" />
        {horizontal ? (
          <>
            <XAxis
              domain={yDomain}
              stroke="var(--muted-foreground)"
              tick={{ fontSize: 12 }}
              tickFormatter={formatAxis}
              type="number"
            />
            <YAxis
              dataKey={xKey}
              stroke="var(--muted-foreground)"
              tick={{ fontSize: 12 }}
              type="category"
              width={92}
            />
          </>
        ) : (
          <>
            <XAxis
              dataKey={xKey}
              stroke="var(--muted-foreground)"
              tick={{ fontSize: 12 }}
            />
            <YAxis
              domain={yDomain}
              stroke="var(--muted-foreground)"
              tick={{ fontSize: 12 }}
              tickFormatter={formatAxis}
              width={yAxisWidth}
            />
          </>
        )}
        <Tooltip
          contentStyle={tooltipStyle}
          cursor={TOOLTIP_CURSOR}
          formatter={(v) => formatVal(v)}
        />
        {visibleSeries.map((s) => (
          <Bar
            animationDuration={animDuration}
            dataKey={s.key}
            fill={s.color}
            isAnimationActive={isAnimated}
            key={s.key}
            name={s.label}
            radius={isStacked ? [0, 0, 0, 0] : [4, 4, 0, 0]}
            stackId={isStacked ? "stack" : s.stackId}
          />
        ))}
        {showBrush ? (
          <Brush dataKey={xKey} height={20} stroke="var(--chart-1)" />
        ) : null}
      </BarChart>
    );
  };

  return (
    <motion.div
      animate={reducedMotion ? undefined : INTERACTIVE_MOTION.card.animate}
      className="w-full min-w-0 space-y-2"
      initial={reducedMotion ? false : INTERACTIVE_MOTION.card.initial}
      ref={frame}
      transition={INTERACTIVE_MOTION.card.transition}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          {props.title ? (
            <h4 className="text-sm font-semibold text-[var(--foreground)]">
              {props.title}
            </h4>
          ) : null}
          {props.subtitle ? (
            <p className="text-xs text-[var(--muted-foreground)]">
              {props.subtitle}
            </p>
          ) : null}
        </div>
        <div className="flex items-center gap-1">
          <button
            aria-label={
              view === "chart" ? t("Show as table") : t("Show as chart")
            }
            className="inline-flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--background)] px-2 py-1 text-xs text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
            onClick={() => setView((v) => (v === "chart" ? "table" : "chart"))}
            type="button"
          >
            {view === "chart" ? (
              <>
                <TableIcon aria-hidden="true" className="h-3.5 w-3.5" />
                {t("Table")}
              </>
            ) : (
              <>
                <BarChart3 aria-hidden="true" className="h-3.5 w-3.5" />
                {t("Chart")}
              </>
            )}
          </button>
          <button
            aria-label={t("Download CSV")}
            className="inline-flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--background)] px-2 py-1 text-xs text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
            onClick={handleDownloadCsv}
            type="button"
          >
            <Download aria-hidden="true" className="h-3.5 w-3.5" />
            CSV
          </button>
        </div>
      </div>

      {capped.truncated ? (
        <p
          className="rounded-md border border-[var(--border)] bg-[var(--muted)]/50 px-2.5 py-1.5 text-xs text-[var(--muted-foreground)]"
          role="status"
        >
          {t("Showing first {{max}} of {{total}} points.", {
            max: capped.maxPoints,
            total: capped.originalCount,
          })}
        </p>
      ) : null}

      {series.length > 1 && view === "chart" ? (
        <fieldset
          className="flex flex-wrap gap-1.5 border-0 p-0"
          aria-label={t("Toggle series")}
        >
          {series.map((s) => {
            const hidden = hiddenKeys.has(s.key);
            return (
              <button
                aria-pressed={!hidden}
                className={`inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] px-2.5 py-0.5 text-xs transition-opacity ${
                  hidden ? "opacity-45 line-through" : "opacity-100"
                }`}
                key={s.key}
                onClick={() => toggleSeries(s.key)}
                type="button"
              >
                <span
                  aria-hidden="true"
                  className="h-2 w-2 rounded-full"
                  style={{ backgroundColor: s.color }}
                />
                {s.label}
              </button>
            );
          })}
        </fieldset>
      ) : null}

      {view === "chart" ? (
        <div style={{ width: "100%", height: chartHeight }}>
          <ResponsiveContainer height="100%" width="100%">
            {renderChart()}
          </ResponsiveContainer>
        </div>
      ) : (
        <div className="max-h-72 overflow-auto rounded-md border border-[var(--border)]">
          <table className="w-full border-collapse text-left text-xs">
            <thead className="sticky top-0 bg-[var(--muted)] text-[var(--muted-foreground)]">
              <tr>
                <th className="px-2.5 py-1.5 font-medium">
                  {readableSeriesLabel(xKey)}
                </th>
                {series.map((s) => (
                  <th
                    className="px-2.5 py-1.5 text-right font-medium"
                    key={s.key}
                  >
                    {s.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {keyedCappedData.map((entry) => (
                <tr key={entry.key}>
                  <td className="px-2.5 py-1.5 text-[var(--foreground)]">
                    {String(entry.row[xKey] ?? "")}
                  </td>
                  {series.map((s) => (
                    <td
                      className="px-2.5 py-1.5 text-right tabular-nums text-[var(--foreground)]"
                      key={s.key}
                    >
                      {formatVal(entry.row[s.key])}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Visually hidden accessible table for screen readers when in chart view */}
      {view === "chart" && capped.data.length > 0 ? (
        <table className="sr-only">
          <caption>{props.title ?? t("Chart data")}</caption>
          <thead>
            <tr>
              <th>{readableSeriesLabel(xKey)}</th>
              {series.map((s) => (
                <th key={s.key}>{s.label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {keyedCappedData.slice(0, 100).map((entry) => (
              <tr key={entry.key}>
                <td>{String(entry.row[xKey] ?? "")}</td>
                {series.map((s) => (
                  <td key={s.key}>{formatVal(entry.row[s.key])}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </motion.div>
  );
}
