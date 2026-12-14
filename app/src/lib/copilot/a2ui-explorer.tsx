/**
 * Interactive `Explorer` component (#798 Phase 1).
 *
 * Lets the person manipulate sliders, numbers, selects, and toggles to recalculate formula-driven
 * outputs and an optional Recharts curve instantaneously in the browser — zero `eval`, zero
 * `Function`, zero model round-trips. Includes an "Ask the agent about this" button that sends
 * the current values back as a visible user message with idempotent `sendId`.
 */
import { formatA2UIActionUserMessage } from "@openbot/shared/a2ui-action";
import {
  currencyFromUnit,
  type ExplorerProps,
  estimateYAxisWidth,
  evaluateExplorer,
  formatAxisTick,
  formatInteractiveNumber,
  MAX_EXPLORER_CONTROLS,
} from "@openbot/shared/interactive-chat";
import { MessageSquarePlus, RotateCcw } from "lucide-react";
import { motion } from "motion/react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ReferenceDot,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { seriesColour } from "@/components/gallery/palette";
import {
  generateA2UISendId,
  isActionSettled,
  markActionSettled,
} from "./a2ui-actions";
import {
  INTERACTIVE_DURATION,
  INTERACTIVE_MOTION,
  usePrefersReducedMotion,
} from "./interactive-motion";

export { explorerProps } from "./a2ui-explorer-schema";

/** The band behind the hovered category: the theme's muted tone, light, never Recharts' grey block. */
const TOOLTIP_CURSOR = {
  fill: "var(--muted)",
  fillOpacity: 0.6,
  stroke: "var(--border)",
};

export type A2UIExplorerComponentProps = ExplorerProps & {
  surfaceId?: string;
  onAskAgent?: (payload: {
    sendId: string;
    message: string;
    values: Record<string, number>;
  }) => void;
};

export function A2UIExplorer(props: A2UIExplorerComponentProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language || "pt-BR";
  const reducedMotion = usePrefersReducedMotion();

  const [overrides, setOverrides] = useState<Record<string, number | boolean>>(
    {},
  );
  const actionKey = `explorer:${props.surfaceId ?? props.title ?? "default"}`;
  const [askedMessage, setAskedMessage] = useState<string | null>(() =>
    isActionSettled(actionKey),
  );

  const result = useMemo(
    () => evaluateExplorer(props, overrides, locale),
    [props, overrides, locale],
  );

  const setControl = (id: string, value: number | boolean) => {
    setOverrides((prev) => ({ ...prev, [id]: value }));
  };

  const reset = () => setOverrides({});

  const handleAskAgent = () => {
    const label = props.askLabel ?? t("Ask the agent about this");
    const valuesForMessage: Record<string, unknown> = {};
    for (const c of result.controls) {
      const option = c.options?.find(
        (entry) => entry.value === result.values[c.id],
      );
      valuesForMessage[c.label] =
        option?.label ??
        formatInteractiveNumber(result.values[c.id] ?? 0, {
          unit: c.unit,
          locale,
        });
    }
    for (const o of result.outputs) {
      if (!o.error) valuesForMessage[o.label] = o.formatted;
    }
    const message = formatA2UIActionUserMessage(
      {
        label: props.title ? `${label} (${props.title})` : label,
        values: valuesForMessage,
        declaredFields: Object.keys(valuesForMessage),
      },
      locale,
    );
    const sendId = generateA2UISendId(actionKey);
    markActionSettled(actionKey, message);
    setAskedMessage(message);
    props.onAskAgent?.({ sendId, message, values: result.values });
  };

  const chartType = props.chart?.chartType ?? "line";
  const chartCurrency =
    props.outputs.find((o) => o.currency)?.currency ??
    currencyFromUnit(props.chart?.yUnit) ??
    (locale.startsWith("pt") ? "BRL" : "USD");
  const formatAxis = (value: number) =>
    formatAxisTick(value, {
      format: props.chart?.yFormat,
      currency: chartCurrency,
      unit: props.chart?.yUnit,
      locale,
    });
  const formatTooltip = (value: unknown) =>
    typeof value === "number"
      ? formatInteractiveNumber(value, {
          format: props.chart?.yFormat,
          currency: chartCurrency,
          unit: props.chart?.yUnit,
          locale,
        })
      : String(value ?? "");
  const yAxisWidth = useMemo(() => {
    if (!props.chart || result.chartData.length === 0) return 56;
    const values: number[] = [];
    for (const row of result.chartData) {
      for (const s of props.chart.series) {
        const v = row[s.id];
        if (typeof v === "number" && Number.isFinite(v)) values.push(v);
      }
    }
    return estimateYAxisWidth(values, (v) =>
      formatAxisTick(v, {
        format: props.chart?.yFormat,
        currency: chartCurrency,
        unit: props.chart?.yUnit,
        locale,
      }),
    );
  }, [props.chart, result.chartData, chartCurrency, locale]);
  const animDuration = reducedMotion ? 0 : INTERACTIVE_DURATION.explorerValueMs;
  const tooltipStyle = {
    backgroundColor: "var(--popover)",
    borderColor: "var(--border)",
    color: "var(--popover-foreground)",
    borderRadius: "var(--radius-md)",
    fontSize: "12px",
  };

  return (
    <motion.section
      animate={reducedMotion ? undefined : INTERACTIVE_MOTION.card.animate}
      className="space-y-4 text-[var(--card-foreground)]"
      initial={reducedMotion ? false : INTERACTIVE_MOTION.card.initial}
      transition={INTERACTIVE_MOTION.card.transition}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          {props.title ? (
            <h3 className="text-sm font-semibold text-[var(--foreground)]">
              {props.title}
            </h3>
          ) : null}
          {props.description ? (
            <p className="mt-0.5 text-xs text-[var(--muted-foreground)]">
              {props.description}
            </p>
          ) : null}
        </div>
        <button
          className="inline-flex items-center gap-1 rounded-md border border-[var(--border)] px-2 py-1 text-xs text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
          onClick={reset}
          type="button"
        >
          <RotateCcw aria-hidden="true" className="h-3 w-3" />
          {t("Reset")}
        </button>
      </div>

      {result.truncatedControls ? (
        <p
          className="rounded-md border border-[var(--border)] bg-[var(--muted)]/50 px-2.5 py-1.5 text-xs text-[var(--muted-foreground)]"
          role="status"
        >
          {t("Showing the first {{max}} controls.", {
            max: MAX_EXPLORER_CONTROLS,
          })}
        </p>
      ) : null}

      {/* Controls */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {result.controls.map((control) => {
          const current = result.values[control.id] ?? 0;
          if (control.type === "toggle") {
            const checked = current >= 1;
            return (
              <label
                className="flex items-center justify-between gap-2 rounded-md border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-xs"
                key={control.id}
              >
                <span className="font-medium text-[var(--foreground)]">
                  {control.label}
                </span>
                <input
                  checked={checked}
                  className="h-4 w-4 accent-[var(--primary)]"
                  onChange={(event) =>
                    setControl(control.id, event.target.checked)
                  }
                  type="checkbox"
                />
              </label>
            );
          }

          if (control.type === "select" && control.options?.length) {
            return (
              <label className="space-y-1 text-xs" key={control.id}>
                <span className="block font-medium text-[var(--foreground)]">
                  {control.label}
                </span>
                <select
                  className="w-full rounded-md border border-[var(--input)] bg-[var(--background)] px-2.5 py-1.5 text-xs text-[var(--foreground)] focus:outline-none focus:ring-2 focus:ring-[var(--ring)]"
                  onChange={(event) =>
                    setControl(control.id, Number(event.target.value))
                  }
                  value={current}
                >
                  {control.options.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>
            );
          }

          if (control.type === "number") {
            return (
              <label className="space-y-1 text-xs" key={control.id}>
                <span className="flex items-center justify-between font-medium text-[var(--foreground)]">
                  <span>{control.label}</span>
                  {control.unit ? (
                    <span className="text-[var(--muted-foreground)]">
                      {control.unit}
                    </span>
                  ) : null}
                </span>
                <input
                  className="w-full rounded-md border border-[var(--input)] bg-[var(--background)] px-2.5 py-1.5 text-xs tabular-nums text-[var(--foreground)] focus:outline-none focus:ring-2 focus:ring-[var(--ring)]"
                  max={control.max}
                  min={control.min}
                  onChange={(event) =>
                    setControl(control.id, Number(event.target.value))
                  }
                  step={control.step ?? 1}
                  type="number"
                  value={current}
                />
              </label>
            );
          }

          // Slider
          return (
            <label className="space-y-1 text-xs" key={control.id}>
              <span className="flex items-center justify-between font-medium text-[var(--foreground)]">
                <span>{control.label}</span>
                <span className="tabular-nums text-[var(--muted-foreground)]">
                  {formatInteractiveNumber(current, {
                    unit: control.unit,
                    locale,
                  })}
                </span>
              </span>
              <input
                className="w-full accent-[var(--primary)]"
                max={control.max ?? 100}
                min={control.min ?? 0}
                onChange={(event) =>
                  setControl(control.id, Number(event.target.value))
                }
                step={control.step ?? 1}
                type="range"
                value={current}
              />
            </label>
          );
        })}
      </div>

      {/* Live Outputs */}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {result.outputs.map((out) => (
          <motion.div
            animate={
              reducedMotion ? undefined : INTERACTIVE_MOTION.readout.animate
            }
            className={`rounded-md border px-3 py-2 ${
              out.error
                ? "border-[var(--destructive)]/40 bg-[var(--destructive)]/10"
                : "border-[var(--border)] bg-[var(--muted)]/30"
            }`}
            initial={reducedMotion ? false : INTERACTIVE_MOTION.readout.initial}
            key={`${out.id}:${out.formatted}`}
            transition={INTERACTIVE_MOTION.readout.transition}
          >
            <div className="text-xs text-[var(--muted-foreground)]">
              {out.label}
            </div>
            {out.error ? (
              <p
                className="mt-0.5 text-xs text-[var(--destructive)]"
                role="alert"
              >
                {out.error}
              </p>
            ) : (
              <div
                className={`mt-0.5 text-lg tabular-nums text-[var(--foreground)] ${
                  out.highlight ? "font-bold" : "font-semibold"
                }`}
              >
                {out.formatted}
              </div>
            )}
          </motion.div>
        ))}
      </div>

      {/* Optional formula-driven chart */}
      {props.chart && result.chartErrors.length > 0 ? (
        <div
          className="rounded-md border border-[var(--destructive)]/30 bg-[var(--destructive)]/10 px-3 py-2 text-xs text-[var(--destructive)]"
          role="alert"
        >
          {result.chartErrors.join(" · ")}
        </div>
      ) : null}

      {props.chart && result.chartData.length > 0 ? (
        <div className="space-y-1.5">
          {props.chart.title ? (
            <div className="text-xs font-medium text-[var(--muted-foreground)]">
              {props.chart.title}
            </div>
          ) : null}
          <div style={{ width: "100%", height: 220 }}>
            <ResponsiveContainer height="100%" width="100%">
              {chartType === "area" ? (
                <AreaChart data={result.chartData}>
                  <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" />
                  <XAxis
                    dataKey={props.chart.xVar}
                    minTickGap={14}
                    stroke="var(--muted-foreground)"
                    tick={{ fontSize: 11 }}
                  />
                  <YAxis
                    stroke="var(--muted-foreground)"
                    tick={{ fontSize: 11 }}
                    tickFormatter={formatAxis}
                    width={yAxisWidth}
                  />
                  <Tooltip
                    contentStyle={tooltipStyle}
                    cursor={TOOLTIP_CURSOR}
                    formatter={(v) => formatTooltip(v)}
                  />
                  {props.chart.series.map((s, idx) => (
                    <Area
                      animationDuration={animDuration}
                      dataKey={s.id}
                      fill={seriesColour(idx)}
                      fillOpacity={0.18}
                      isAnimationActive={!reducedMotion}
                      key={s.id}
                      name={s.label}
                      stroke={seriesColour(idx)}
                      strokeWidth={2}
                      type="monotone"
                    />
                  ))}
                  {result.marker ? (
                    <ReferenceDot
                      fill="var(--destructive)"
                      label={{
                        value: result.marker.label,
                        position: "top",
                        fontSize: 11,
                      }}
                      r={5}
                      x={result.marker.x}
                      y={result.marker.y}
                    />
                  ) : null}
                </AreaChart>
              ) : chartType === "bar" ? (
                <BarChart data={result.chartData}>
                  <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" />
                  <XAxis
                    dataKey={props.chart.xVar}
                    minTickGap={14}
                    stroke="var(--muted-foreground)"
                    tick={{ fontSize: 11 }}
                  />
                  <YAxis
                    stroke="var(--muted-foreground)"
                    tick={{ fontSize: 11 }}
                    tickFormatter={formatAxis}
                    width={yAxisWidth}
                  />
                  <Tooltip
                    contentStyle={tooltipStyle}
                    cursor={TOOLTIP_CURSOR}
                    formatter={(v) => formatTooltip(v)}
                  />
                  {props.chart.series.map((s, idx) => (
                    <Bar
                      animationDuration={animDuration}
                      dataKey={s.id}
                      fill={seriesColour(idx)}
                      isAnimationActive={!reducedMotion}
                      key={s.id}
                      name={s.label}
                      radius={[4, 4, 0, 0]}
                    />
                  ))}
                </BarChart>
              ) : (
                <LineChart data={result.chartData}>
                  <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" />
                  <XAxis
                    dataKey={props.chart.xVar}
                    minTickGap={14}
                    stroke="var(--muted-foreground)"
                    tick={{ fontSize: 11 }}
                  />
                  <YAxis
                    stroke="var(--muted-foreground)"
                    tick={{ fontSize: 11 }}
                    tickFormatter={formatAxis}
                    width={yAxisWidth}
                  />
                  <Tooltip
                    contentStyle={tooltipStyle}
                    cursor={TOOLTIP_CURSOR}
                    formatter={(v) => formatTooltip(v)}
                  />
                  {props.chart.series.map((s, idx) => (
                    <Line
                      animationDuration={animDuration}
                      dataKey={s.id}
                      dot={false}
                      isAnimationActive={!reducedMotion}
                      key={s.id}
                      name={s.label}
                      stroke={seriesColour(idx)}
                      strokeWidth={2}
                      type="monotone"
                    />
                  ))}
                  {result.marker ? (
                    <ReferenceDot
                      fill="var(--destructive)"
                      label={{
                        value: result.marker.label,
                        position: "top",
                        fontSize: 11,
                      }}
                      r={5}
                      x={result.marker.x}
                      y={result.marker.y}
                    />
                  ) : null}
                </LineChart>
              )}
            </ResponsiveContainer>
          </div>
        </div>
      ) : null}

      {/* Action footer: only show "Ask the agent" when an agent handler is wired */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] pt-3">
        {askedMessage ? (
          <span
            className="text-xs text-[var(--muted-foreground)]"
            role="status"
          >
            {t("Sent to agent")}: {askedMessage}
          </span>
        ) : (
          <span className="text-xs text-[var(--muted-foreground)]">
            {t("Adjust values above — everything recalculates locally.")}
          </span>
        )}
        {props.onAskAgent ? (
          <button
            className="inline-flex items-center gap-1.5 rounded-md bg-[var(--primary)] px-3 py-1.5 text-xs font-medium text-[var(--primary-foreground)] hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
            disabled={Boolean(askedMessage)}
            onClick={handleAskAgent}
            type="button"
          >
            <MessageSquarePlus aria-hidden="true" className="h-3.5 w-3.5" />
            {props.askLabel ?? t("Ask the agent about this")}
          </button>
        ) : null}
      </div>
    </motion.section>
  );
}
