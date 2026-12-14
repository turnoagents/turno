/**
 * Interactive Chat Gallery (#798 Phase 1) mounted inside Admin → Playground so design/Atlas
 * can visually inspect every native component and chart type in light/dark mode at 1440px and 390px.
 */
import {
  EXPLORER_EXAMPLES,
  type ExplorerProps,
} from "@openbot/shared/interactive-chat";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  A2UIFilterBar,
  A2UIKpiCard,
  A2UISingleFrameCard,
  A2UISourceNote,
} from "@/lib/copilot/a2ui-bi";
import {
  LazyA2UIChart as A2UIChart,
  LazyA2UIExplorer as A2UIExplorer,
} from "@/lib/copilot/a2ui-charts-lazy";
import { A2UIDiagram } from "@/lib/copilot/a2ui-diagram";
import { A2UIMath } from "@/lib/copilot/a2ui-math";

const MONTHLY_DATA = [
  { mes: "Jan", receita: 32000, custo: 18500, meta: 30000 },
  { mes: "Feb", receita: 36400, custo: 19200, meta: 34000 },
  { mes: "Mar", receita: 41200, custo: 21000, meta: 38000 },
  { mes: "Apr", receita: 39800, custo: 20400, meta: 40000 },
  { mes: "May", receita: 46500, custo: 22100, meta: 44000 },
  { mes: "Jun", receita: 52300, custo: 23800, meta: 48000 },
];

const SHARE_DATA = [
  { canal: "Organic", valor: 42 },
  { canal: "Referral", valor: 28 },
  { canal: "Partners", valor: 19 },
  { canal: "Paid", valor: 11 },
];

const SCATTER_DATA = [
  { preco: 50, vendas: 180 },
  { preco: 80, vendas: 145 },
  { preco: 110, vendas: 120 },
  { preco: 140, vendas: 92 },
  { preco: 170, vendas: 64 },
  { preco: 200, vendas: 40 },
];

const RADAR_DATA = [
  { eixo: "Speed", atual: 88, meta: 80 },
  { eixo: "Quality", atual: 92, meta: 85 },
  { eixo: "Cost", atual: 74, meta: 80 },
  { eixo: "Support", atual: 90, meta: 88 },
  { eixo: "Security", atual: 95, meta: 90 },
];

const FUNNEL_DATA = [
  { etapa: "Visitors", total: 10000 },
  { etapa: "Sign-ups", total: 2600 },
  { etapa: "Active users", total: 1150 },
  { etapa: "Paying customers", total: 380 },
];

const EXPLORER_KEYS = [
  { id: "compoundInterest", label: "Compound interest" },
  { id: "supplyDemand", label: "Supply and demand" },
  { id: "breakEven", label: "Break-even" },
  { id: "marginTax", label: "Margin and tax" },
  { id: "freeFall", label: "Free fall" },
] as const;

/** The built-in examples are English data; the gallery translates their visible words. */
function localizeExplorer(
  example: ExplorerProps,
  t: (key: string) => string,
): ExplorerProps {
  return {
    ...example,
    ...(example.title ? { title: t(example.title) } : {}),
    ...(example.description ? { description: t(example.description) } : {}),
    controls: example.controls.map((control) => ({
      ...control,
      label: t(control.label),
      ...(control.unit ? { unit: t(control.unit) } : {}),
      ...(control.options
        ? {
            options: control.options.map((option) => ({
              ...option,
              label: t(option.label),
            })),
          }
        : {}),
    })),
    outputs: example.outputs.map((output) => ({
      ...output,
      label: t(output.label),
      ...(output.unit ? { unit: t(output.unit) } : {}),
    })),
    ...(example.chart
      ? {
          chart: {
            ...example.chart,
            ...(example.chart.title ? { title: t(example.chart.title) } : {}),
            xLabel: t(example.chart.xLabel),
            series: example.chart.series.map((series) => ({
              ...series,
              label: t(series.label),
            })),
            ...(example.chart.marker
              ? {
                  marker: {
                    ...example.chart.marker,
                    label: t(example.chart.marker.label),
                  },
                }
              : {}),
          },
        }
      : {}),
  };
}

export function InteractiveChatGallery() {
  const { t } = useTranslation();
  const [explorerKey, setExplorerKey] =
    useState<(typeof EXPLORER_KEYS)[number]["id"]>("compoundInterest");
  const [lastAsk, setLastAsk] = useState<string | null>(null);

  const monthlyData = MONTHLY_DATA.map((row) => ({
    ...row,
    mes: t(row.mes),
  }));
  const shareData = SHARE_DATA.map((row) => ({
    ...row,
    canal: t(row.canal),
  }));
  const radarData = RADAR_DATA.map((row) => ({ ...row, eixo: t(row.eixo) }));
  const funnelData = FUNNEL_DATA.map((row) => ({
    ...row,
    etapa: t(row.etapa),
  }));

  const series = {
    revenue: { key: "receita", label: t("Revenue") },
    cost: { key: "custo", label: t("Cost") },
    target: { key: "meta", label: t("Target value") },
    share: { key: "valor", label: t("Share of total") },
    sales: { key: "vendas", label: t("Sales") },
    current: { key: "atual", label: t("Current") },
    accounts: { key: "total", label: t("Accounts") },
    weight: { key: "valor", label: t("Weight") },
    achievement: { key: "valor", label: t("Achievement") },
  };

  return (
    <div className="mt-6 space-y-6">
      {/* KPIs + FilterBar + SourceNote */}
      <A2UISingleFrameCard
        subtitle={t(
          "KPIs, FilterBar, and SourceNote using Turno theme tokens.",
        )}
        title={t("BI & Summary")}
      >
        <A2UIFilterBar
          filters={[
            {
              id: "period",
              label: t("Period"),
              options: ["7d", "30d", "90d", "12m"],
            },
            {
              id: "region",
              label: t("Region"),
              options: [
                t("All regions"),
                t("South"),
                t("Southeast"),
                t("Northeast"),
                t("Midwest"),
                t("North"),
              ],
            },
          ]}
          title={t("Filters")}
        />
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <A2UIKpiCard
            caption={t("Last 30 days")}
            currency="BRL"
            delta="+12,4%"
            format="currency"
            label={t("Recurring revenue")}
            trend="up"
            value={52300}
          />
          <A2UIKpiCard
            caption={t("vs. 2.5% target")}
            delta="-0,4pp"
            format="percent"
            label={t("Monthly churn")}
            trend="down"
            value={1.8}
          />
          <A2UIKpiCard
            caption={t("Active base")}
            delta={t("Stable")}
            format="number"
            label={t("Active accounts")}
            trend="neutral"
            value={380}
          />
        </div>
        <A2UISourceNote
          text={t("Source: Playground demo data (#798)")}
          updatedAt="2026-12-08"
        />
      </A2UISingleFrameCard>

      {/* Explorer with all 5 worked examples */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {EXPLORER_KEYS.map((item) => (
            <button
              aria-pressed={explorerKey === item.id}
              className={`rounded-md border border-[var(--border)] px-3 py-1 text-xs font-medium transition-colors ${
                explorerKey === item.id
                  ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                  : "bg-[var(--background)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
              }`}
              key={item.id}
              onClick={() => setExplorerKey(item.id)}
              type="button"
            >
              {t(item.label)}
            </button>
          ))}
        </div>
        <A2UIExplorer
          key={explorerKey}
          {...localizeExplorer(EXPLORER_EXAMPLES[explorerKey], t)}
          onAskAgent={({ message }) => setLastAsk(message)}
          surfaceId={`playground-${explorerKey}`}
        />
        {lastAsk ? (
          <p className="text-xs text-[var(--muted-foreground)]" role="status">
            {t("Last message sent by the button: {{message}}", {
              message: lastAsk,
            })}
          </p>
        ) : null}
      </div>

      {/* All 12 Recharts types */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <A2UISingleFrameCard title={t("Bar")}>
          <A2UIChart
            chartType="bar"
            currency="BRL"
            data={monthlyData}
            format="currency"
            series={[series.revenue, series.cost]}
            title={t("Revenue vs. Cost")}
            xKey="mes"
          />
        </A2UISingleFrameCard>
        <A2UISingleFrameCard title={t("Stacked Bar")}>
          <A2UIChart
            chartType="stackedBar"
            data={monthlyData}
            series={[series.revenue, series.cost]}
            title={t("Monthly composition")}
            xKey="mes"
          />
        </A2UISingleFrameCard>
        <A2UISingleFrameCard title={t("Horizontal Bar")}>
          <A2UIChart
            chartType="horizontalBar"
            data={shareData}
            format="percent"
            series={[series.share]}
            title={t("Acquisition channels")}
            xKey="canal"
          />
        </A2UISingleFrameCard>
        <A2UISingleFrameCard title={t("Line")}>
          <A2UIChart
            chartType="line"
            data={monthlyData}
            series={[series.revenue, series.target]}
            title={t("Growth vs. Target")}
            xKey="mes"
          />
        </A2UISingleFrameCard>
        <A2UISingleFrameCard title={t("Area")}>
          <A2UIChart
            chartType="area"
            data={monthlyData}
            series={[series.revenue]}
            title={t("Cumulative growth")}
            xKey="mes"
          />
        </A2UISingleFrameCard>
        <A2UISingleFrameCard title={t("Composed (Bar + Line)")}>
          <A2UIChart
            chartType="composed"
            data={monthlyData}
            series={[
              { ...series.revenue, type: "bar" },
              { ...series.target, type: "line" },
            ]}
            title={t("Actual and target")}
            xKey="mes"
          />
        </A2UISingleFrameCard>
        <A2UISingleFrameCard title={t("Pie & Donut")}>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <A2UIChart
              chartType="pie"
              data={shareData}
              height={220}
              series={[series.share]}
              title={t("Pie")}
              xKey="canal"
            />
            <A2UIChart
              chartType="donut"
              data={shareData}
              height={220}
              series={[series.share]}
              title={t("Donut")}
              xKey="canal"
            />
          </div>
        </A2UISingleFrameCard>
        <A2UISingleFrameCard title={t("Scatter")}>
          <A2UIChart
            chartType="scatter"
            data={SCATTER_DATA}
            series={[series.sales]}
            title={t("Price vs. Volume")}
            xKey="preco"
          />
        </A2UISingleFrameCard>
        <A2UISingleFrameCard title={t("Radar")}>
          <A2UIChart
            chartType="radar"
            data={radarData}
            series={[series.current, series.target]}
            title={t("Operational health")}
            xKey="eixo"
          />
        </A2UISingleFrameCard>
        <A2UISingleFrameCard title={t("Funnel")}>
          <A2UIChart
            chartType="funnel"
            data={funnelData}
            series={[series.accounts]}
            title={t("Conversion funnel")}
            xKey="etapa"
          />
        </A2UISingleFrameCard>
        <A2UISingleFrameCard title={t("Treemap")}>
          <A2UIChart
            chartType="treemap"
            data={shareData}
            series={[series.weight]}
            title={t("Channel distribution")}
            xKey="canal"
          />
        </A2UISingleFrameCard>
        <A2UISingleFrameCard title={t("Gauge")}>
          <A2UIChart
            chartType="gauge"
            data={[{ label: t("Q4 target"), valor: 78 }]}
            format="percent"
            maxValue={100}
            series={[series.achievement]}
            title={t("Quarterly target (78%)")}
            xKey="label"
          />
        </A2UISingleFrameCard>
      </div>

      {/* Diagram + Math */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <A2UIDiagram
          caption={t(
            "Rendered with Mermaid at securityLevel: strict and a sanitized SVG.",
          )}
          code={`flowchart LR\n  A[${t("Request")}] --> B{${t("Approved?")}}\n  B -->|${t("Yes")}| C[${t("Run task")}]\n  B -->|${t("No")}| D[${t("Archive")}]`}
          title={t("Approval flow")}
        />
        <A2UISingleFrameCard title={t("Math (KaTeX)")}>
          <A2UIMath display formula="M = P \left(1 + \frac{r}{n}\right)^{nt}" />
          <A2UIMath
            display
            formula="p^* = \frac{a - c}{b + d}, \quad Q^* = a - b \cdot p^*"
          />
        </A2UISingleFrameCard>
      </div>
    </div>
  );
}
