/**
 * Declarative block renderers for Live Pages (#774) and the expanded A2UI 1.0 catalog:
 * - PageForm (text, number, date, select; submit becomes agent request or approval)
 * - Timeline (Calendar/Timeline with date & duration)
 * - Board (read-only Kanban columns with cards)
 * - Calculator (numeric inputs + safe formula evaluator via `@openbot/shared/formula-eval`)
 * - ProgressGoals (progress bar, target, deadline)
 *
 * Keeps visuals simple and functional using existing Turno tokens and UI primitives.
 */

import { evaluateFormula } from "@openbot/shared/formula-eval";
import type {
  BoardProps,
  CalculatorProps,
  PageFormProps,
  ProgressGoalsProps,
  TimelineProps,
} from "@openbot/shared/page-blocks";
import type {
  PageApprovalItem,
  PageBlock,
  PageBlockSource,
} from "@openbot/shared/pages";
import { IconCalendar, IconClock, IconShieldCheck } from "@tabler/icons-react";
import { type CSSProperties, type ReactNode, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { SERIES_COLOURS } from "@/components/gallery/palette";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  A2UIFilterBar,
  A2UIKpiCard,
  A2UISourceNote,
} from "@/lib/copilot/a2ui-bi";
import {
  LazyA2UIChart,
  LazyA2UIExplorer,
} from "@/lib/copilot/a2ui-charts-lazy";
import { A2UIDiagram } from "@/lib/copilot/a2ui-diagram";
import { cn } from "@/lib/utils";
import { EmptyChart, PageBars, plainBars } from "./page-bars";
import { PageTableBlock } from "./page-table";

/** Same chart palette as PRODUCT_UI_THEME in `a2ui.ts` so canvas and saved pages match (#774). */
const SAVED_PAGE_CHART_STYLE = {
  "--a2ui-chart-1": SERIES_COLOURS[0],
  "--a2ui-chart-2": SERIES_COLOURS[1],
  "--a2ui-chart-3": SERIES_COLOURS[2],
  "--a2ui-chart-4": SERIES_COLOURS[3],
  "--a2ui-chart-5": SERIES_COLOURS[4],
  "--a2ui-chart-6": SERIES_COLOURS[5],
} as CSSProperties;

export function formatCalculatorOutput(
  value: number,
  options: {
    format?: "number" | "currency" | "percent";
    currency?: string;
    unit?: string;
    decimals?: number;
  },
): string {
  const decimals = options.decimals ?? (options.format === "currency" ? 2 : 2);
  if (options.format === "currency") {
    try {
      return new Intl.NumberFormat(undefined, {
        style: "currency",
        currency: options.currency || "BRL",
        maximumFractionDigits: decimals,
      }).format(value);
    } catch {
      return `${options.currency || "R$"} ${value.toFixed(decimals)}`;
    }
  }
  if (options.format === "percent") {
    return `${value.toFixed(decimals)}%`;
  }
  const formatted = new Intl.NumberFormat(undefined, {
    maximumFractionDigits: decimals,
  }).format(value);
  return options.unit ? `${formatted} ${options.unit}` : formatted;
}

export function PageFormBlock({
  title,
  description,
  submitLabel,
  submitMode = "agent_request",
  fields,
  onSubmitRequest,
}: PageFormProps & {
  onSubmitRequest?: (payload: {
    submitMode: "agent_request" | "approval";
    values: Record<string, string | number>;
  }) => void;
}) {
  const { t } = useTranslation();
  const formId = useId();
  const [values, setValues] = useState<Record<string, string | number>>(() => {
    const initial: Record<string, string | number> = {};
    for (const field of fields ?? []) {
      if (field.defaultValue !== undefined) {
        initial[field.id] = field.defaultValue;
      } else if (field.type === "select" && field.options?.[0]) {
        initial[field.id] = field.options[0];
      } else {
        initial[field.id] = "";
      }
    }
    return initial;
  });
  const [submitted, setSubmitted] = useState(false);

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    setSubmitted(true);
    onSubmitRequest?.({ submitMode, values });
  };

  return (
    <form
      className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4"
      data-block-type="PageForm"
      onSubmit={handleSubmit}
    >
      {title ? <h3 className="font-medium text-sm">{title}</h3> : null}
      {description ? (
        <p className="text-muted-foreground text-xs">{description}</p>
      ) : null}
      <div className="grid gap-3">
        {(fields ?? []).map((field) => (
          <label
            className="flex flex-col gap-1 text-xs"
            htmlFor={`${formId}-${field.id}`}
            key={field.id}
          >
            <span className="font-medium text-foreground">
              {field.label}
              {field.required ? " *" : ""}
            </span>
            {field.type === "select" ? (
              <select
                className="h-9 rounded-md border border-input bg-background px-2.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                id={`${formId}-${field.id}`}
                onChange={(e) =>
                  setValues((prev) => ({ ...prev, [field.id]: e.target.value }))
                }
                required={field.required}
                value={String(values[field.id] ?? "")}
              >
                {(field.options ?? []).map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
            ) : (
              <Input
                id={`${formId}-${field.id}`}
                onChange={(e) =>
                  setValues((prev) => ({
                    ...prev,
                    [field.id]:
                      field.type === "number" && e.target.value !== ""
                        ? Number(e.target.value)
                        : e.target.value,
                  }))
                }
                placeholder={field.placeholder}
                required={field.required}
                type={field.type}
                value={String(values[field.id] ?? "")}
              />
            )}
          </label>
        ))}
      </div>
      <div className="flex items-center justify-between gap-2 pt-1">
        <span className="text-muted-foreground text-xs">
          {submitMode === "approval"
            ? t("Submitting creates an approval request.")
            : t("Submitting sends a request to the agent.")}
        </span>
        <Button size="sm" type="submit">
          {submitLabel ||
            (submitMode === "approval"
              ? t("Request approval")
              : t("Send to agent"))}
        </Button>
      </div>
      {submitted ? (
        <p className="text-muted-foreground text-xs" role="status">
          {submitMode === "approval"
            ? t("Approval request prepared.")
            : t("Request sent to the agent.")}
        </p>
      ) : null}
    </form>
  );
}

export function TimelineBlock({ title, events }: TimelineProps) {
  const { t } = useTranslation();
  const ordered = [...(events ?? [])].sort((a, b) =>
    a.date.localeCompare(b.date),
  );
  const statusLabel: Record<string, string> = {
    planned: t("Planned"),
    in_progress: t("In progress"),
    done: t("Done"),
    blocked: t("Blocked"),
  };

  return (
    <div
      className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4"
      data-block-type="Timeline"
    >
      {title ? <h3 className="font-medium text-sm">{title}</h3> : null}
      {ordered.length === 0 ? (
        <p className="text-muted-foreground text-xs">{t("No events yet.")}</p>
      ) : (
        <ol className="flex flex-col gap-2.5 border-border border-l pl-4">
          {ordered.map((event) => (
            <li className="relative flex flex-col gap-0.5" key={event.id}>
              <span
                aria-hidden
                className="absolute top-1.5 -left-[21px] size-2 rounded-full bg-primary"
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium text-sm">{event.title}</span>
                {event.status ? (
                  <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
                    {statusLabel[event.status] ?? event.status}
                  </span>
                ) : null}
              </div>
              <div className="flex flex-wrap items-center gap-3 text-muted-foreground text-xs">
                <span className="inline-flex items-center gap-1">
                  <IconCalendar aria-hidden className="size-3.5" />
                  {event.date}
                  {event.endDate ? ` → ${event.endDate}` : ""}
                </span>
                {event.durationMinutes !== undefined ? (
                  <span className="inline-flex items-center gap-1">
                    <IconClock aria-hidden className="size-3.5" />
                    {event.durationMinutes >= 60
                      ? `${Math.floor(event.durationMinutes / 60)}h${event.durationMinutes % 60 ? ` ${event.durationMinutes % 60}m` : ""}`
                      : `${event.durationMinutes}m`}
                  </span>
                ) : null}
                {event.owner ? <span>{event.owner}</span> : null}
              </div>
              {event.note ? (
                <p className="text-muted-foreground text-xs">{event.note}</p>
              ) : null}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

export function BoardBlock({ title, columns }: BoardProps) {
  const { t } = useTranslation();
  return (
    <div
      className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4"
      data-block-type="Board"
    >
      <div className="flex items-center justify-between gap-2">
        {title ? <h3 className="font-medium text-sm">{title}</h3> : null}
        <span className="text-muted-foreground text-[11px]">
          {t("Read-only")}
        </span>
      </div>
      {(columns ?? []).length === 0 ? (
        <p className="text-muted-foreground text-xs">{t("No columns yet.")}</p>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {(columns ?? []).map((column) => (
            <div
              className="flex flex-col gap-2 rounded-md border border-border bg-muted/30 p-2.5"
              key={column.id}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-xs">{column.title}</span>
                <span className="text-muted-foreground text-[11px] tabular-nums">
                  {column.cards.length}
                </span>
              </div>
              {column.cards.length === 0 ? (
                <p className="text-muted-foreground text-xs">—</p>
              ) : (
                <ul className="flex flex-col gap-1.5">
                  {column.cards.map((card) => (
                    <li
                      className="rounded-md border border-border bg-background p-2 text-xs"
                      key={card.id}
                    >
                      <p className="font-medium">{card.title}</p>
                      {card.subtitle ? (
                        <p className="mt-0.5 text-muted-foreground">
                          {card.subtitle}
                        </p>
                      ) : null}
                      {card.tag || card.owner ? (
                        <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                          {card.tag ? (
                            <span className="rounded bg-muted px-1.5 py-0.5">
                              {card.tag}
                            </span>
                          ) : null}
                          {card.owner ? <span>{card.owner}</span> : null}
                        </div>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function CalculatorBlock({ title, inputs, outputs }: CalculatorProps) {
  const { t } = useTranslation();
  const calculatorId = useId();
  const [values, setValues] = useState<Record<string, number>>(() => {
    const init: Record<string, number> = {};
    for (const inp of inputs ?? []) {
      init[inp.id] = Number.isFinite(inp.defaultValue) ? inp.defaultValue : 0;
    }
    return init;
  });

  return (
    <div
      className="flex flex-col gap-4 rounded-lg border border-border bg-card p-4"
      data-block-type="Calculator"
    >
      {title ? <h3 className="font-medium text-sm">{title}</h3> : null}
      <div className="grid gap-3 sm:grid-cols-2">
        {(inputs ?? []).map((inp) => (
          <label
            className="flex flex-col gap-1 text-xs"
            htmlFor={`${calculatorId}-${inp.id}`}
            key={inp.id}
          >
            <span className="font-medium">
              {inp.label}
              {inp.unit ? ` (${inp.unit})` : ""}
            </span>
            <Input
              id={`${calculatorId}-${inp.id}`}
              max={inp.max}
              min={inp.min}
              onChange={(e) => {
                const n = Number(e.target.value);
                setValues((prev) => ({
                  ...prev,
                  [inp.id]: Number.isFinite(n) ? n : 0,
                }));
              }}
              step={inp.step ?? "any"}
              type="number"
              value={values[inp.id] ?? 0}
            />
          </label>
        ))}
      </div>
      <div className="grid gap-2 border-border border-t pt-3 sm:grid-cols-2">
        {(outputs ?? []).map((out) => {
          const result = evaluateFormula(out.formula, values);
          return (
            <div
              className="flex flex-col gap-0.5 rounded-md bg-muted/40 p-2.5"
              data-calc-output={out.id}
              key={out.id}
            >
              <span className="text-muted-foreground text-xs">{out.label}</span>
              {result.ok ? (
                <span className="font-semibold text-base tabular-nums">
                  {formatCalculatorOutput(result.value, out)}
                </span>
              ) : (
                <span className="text-destructive text-xs" role="status">
                  {result.code === "division_by_zero"
                    ? t("Division by zero")
                    : t("Invalid formula")}
                </span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function ProgressGoalsBlock({ title, goals }: ProgressGoalsProps) {
  const { t } = useTranslation();
  return (
    <div
      className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4"
      data-block-type="ProgressGoals"
    >
      {title ? <h3 className="font-medium text-sm">{title}</h3> : null}
      {(goals ?? []).length === 0 ? (
        <p className="text-muted-foreground text-xs">{t("No goals yet.")}</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {(goals ?? []).map((goal) => {
            const ratio =
              goal.target > 0
                ? Math.max(0, Math.min(100, (goal.current / goal.target) * 100))
                : 0;
            return (
              <li className="flex flex-col gap-1" key={goal.id}>
                <div className="flex items-baseline justify-between gap-2 text-xs">
                  <span className="font-medium">{goal.label}</span>
                  <span className="text-muted-foreground tabular-nums">
                    {goal.current} / {goal.target}
                    {goal.unit ? ` ${goal.unit}` : ""} ({Math.round(ratio)}%)
                  </span>
                </div>
                <div
                  aria-valuemax={goal.target}
                  aria-valuemin={0}
                  aria-valuenow={goal.current}
                  className="h-2 w-full overflow-hidden rounded-full bg-muted"
                  role="progressbar"
                >
                  <div
                    className={cn(
                      "h-full rounded-full transition-all",
                      goal.status === "at_risk"
                        ? "bg-amber-500"
                        : goal.status === "completed" || ratio >= 100
                          ? "bg-emerald-600"
                          : "bg-primary",
                    )}
                    style={{ width: `${ratio}%` }}
                  />
                </div>
                {goal.deadline ? (
                  <span className="text-muted-foreground text-[11px]">
                    {t("Deadline")}: {goal.deadline}
                  </span>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export function BlockSourcesFooter({
  sources,
}: {
  sources: readonly PageBlockSource[];
}) {
  const { t } = useTranslation();
  if (sources.length === 0) return null;
  const uniqueSources = Array.from(
    new Map(
      sources.map((src) => [`${src.kind}:${src.ref}:${src.fetchedAt}`, src]),
    ).values(),
  );
  return (
    <footer
      className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 border-border/60 border-t pt-1.5 text-[11px] text-muted-foreground"
      data-slot="block-sources"
    >
      {uniqueSources.map((src) => (
        <span
          key={`${src.kind}:${src.ref}:${src.fetchedAt}`}
          title={`${src.kind} · ${src.ref} · ${src.fetchedAt}`}
        >
          {t("Source")}: {src.label} ·{" "}
          {new Date(src.fetchedAt).toLocaleString()}
        </span>
      ))}
    </footer>
  );
}

/**
 * One `PageBlock` as the page draws it: its body, the blocks inside it and where its data came from.
 * Marking and asking for changes belong to `PageBody`.
 */
export function PageBlockView({
  block,
  approvals = [],
  body,
  onFormSubmit,
  onExplorerAsk,
}: {
  block: PageBlock;
  approvals?: readonly PageApprovalItem[];
  /** Drawn in place of the block's own body, e.g. a table whose rows can be marked. */
  body?: ReactNode;
  onFormSubmit?: (payload: {
    blockId: string;
    submitMode: "agent_request" | "approval";
    values: Record<string, string | number>;
  }) => void;
  onExplorerAsk?: (payload: {
    blockId: string;
    sendId: string;
    message: string;
    values: Record<string, number>;
  }) => void;
}) {
  const { t } = useTranslation();

  const renderBody = () => {
    switch (block.component) {
      case "PageForm":
        return (
          <PageFormBlock
            {...(block.props as unknown as PageFormProps)}
            onSubmitRequest={(payload) =>
              onFormSubmit?.({ blockId: block.id, ...payload })
            }
          />
        );
      case "Timeline":
        return <TimelineBlock {...(block.props as unknown as TimelineProps)} />;
      case "Board":
        return <BoardBlock {...(block.props as unknown as BoardProps)} />;
      case "Calculator":
        return (
          <CalculatorBlock {...(block.props as unknown as CalculatorProps)} />
        );
      case "ProgressGoals":
        return (
          <ProgressGoalsBlock
            {...(block.props as unknown as ProgressGoalsProps)}
          />
        );
      case "KpiCard":
        return (
          <A2UIKpiCard
            {...(block.props as unknown as Parameters<typeof A2UIKpiCard>[0])}
            plain
          />
        );
      case "FilterBar":
        return (
          <A2UIFilterBar
            {...(block.props as unknown as Parameters<typeof A2UIFilterBar>[0])}
          />
        );
      case "SourceNote":
        return (
          <A2UISourceNote
            {...(block.props as unknown as Parameters<
              typeof A2UISourceNote
            >[0])}
          />
        );
      case "Explorer":
        return (
          <LazyA2UIExplorer
            {...(block.props as unknown as Parameters<
              typeof LazyA2UIExplorer
            >[0])}
            onAskAgent={
              onExplorerAsk
                ? (payload) => onExplorerAsk({ blockId: block.id, ...payload })
                : undefined
            }
            surfaceId={block.id}
          />
        );
      case "Diagram":
        return (
          <A2UIDiagram
            {...(block.props as unknown as Parameters<typeof A2UIDiagram>[0])}
          />
        );
      case "Chart": {
        const bars = plainBars(block);
        if (bars) return <PageBars bars={bars} title={block.props.title} />;
        if (Array.isArray(block.props.data) && block.props.data.length === 0)
          return <EmptyChart title={block.props.title} />;
        return (
          <div
            className="rounded-xl border border-(--border-default) bg-(--bg-surface) p-4 max-sm:overflow-x-auto"
            data-block-type="Chart"
            style={SAVED_PAGE_CHART_STYLE}
          >
            <LazyA2UIChart
              {...(block.props as unknown as Parameters<
                typeof LazyA2UIChart
              >[0])}
            />
          </div>
        );
      }
      case "ApprovalsBlock":
        return (
          <div
            className="flex flex-col gap-2 rounded-lg border border-border bg-card p-4"
            data-block-type="ApprovalsBlock"
          >
            <div className="flex items-center gap-2">
              <IconShieldCheck aria-hidden className="size-4 text-primary" />
              <h3 className="font-medium text-sm">
                {block.title || t("Needs your OK")}
              </h3>
            </div>
            {approvals.length === 0 ? (
              <p className="text-muted-foreground text-xs">
                {t("No pending approvals.")}
              </p>
            ) : (
              <ul className="flex flex-col gap-1.5 text-xs">
                {approvals.map((item) => (
                  <li
                    className="flex items-center justify-between gap-2 rounded border border-border px-2.5 py-1.5"
                    key={item.id}
                  >
                    <span className="truncate font-medium">{item.toolRef}</span>
                    <span className="shrink-0 text-muted-foreground">
                      {item.effect}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        );
      case "Title":
        return (
          <h2 className="font-semibold text-(--text-strong) text-[17px] leading-[21px]">
            {String(block.props.text ?? block.title ?? "")}
          </h2>
        );
      case "Text":
      case "Markdown":
        return (
          <p className="whitespace-pre-wrap text-(--text-strong) text-[14px] leading-5">
            {String(block.props.text ?? block.props.content ?? "")}
          </p>
        );
      case "Table":
        return <PageTableBlock block={block} />;
      default:
        return (
          <div className="rounded-lg border border-border bg-card p-3 text-sm">
            {block.title ? (
              <p className="mb-1 font-medium">{block.title}</p>
            ) : null}
            {typeof block.props.text === "string" ? (
              <p className="whitespace-pre-wrap">{block.props.text}</p>
            ) : (
              <p className="text-muted-foreground text-xs">{block.component}</p>
            )}
          </div>
        );
    }
  };

  return (
    <>
      {block.component === "Table" && block.title ? (
        <h3 className="mb-2.5 font-semibold text-(--text-strong) text-[13px] leading-4">
          {block.title}
        </h3>
      ) : null}
      {body ?? renderBody()}
      {block.children?.length ? (
        <div className="mt-3 flex flex-col gap-3">
          {block.children.map((child) => (
            <PageBlockView
              approvals={approvals}
              block={child}
              key={child.id}
              onExplorerAsk={onExplorerAsk}
              onFormSubmit={onFormSubmit}
            />
          ))}
        </div>
      ) : null}
      {block.sources?.length ? (
        <BlockSourcesFooter sources={block.sources} />
      ) : null}
    </>
  );
}
