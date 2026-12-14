/**
 * BI components ported from CopilotKit/OpenBot #3116 (commit 527c4024, MIT) and single-frame
 * Card from #2966 (commit ca5ccda0, MIT), adapted to Turno's CSS theme tokens and motion rules.
 */
import { formatInteractiveNumber } from "@openbot/shared/interactive-chat";
import {
  ArrowDownRight,
  ArrowUpRight,
  ExternalLink,
  Minus,
} from "lucide-react";
import { motion } from "motion/react";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import {
  INTERACTIVE_MOTION,
  useCountUp,
  usePrefersReducedMotion,
} from "./interactive-motion";

// ---------------------------------------------------------------------------
// KpiCard
// ---------------------------------------------------------------------------

export const kpiCardProps = z.object({
  label: z.string(),
  value: z.union([z.string(), z.number()]),
  delta: z.string().optional(),
  trend: z.enum(["up", "down", "neutral"]).optional(),
  caption: z.string().optional(),
  format: z.enum(["number", "currency", "percent", "compact"]).optional(),
  currency: z.string().optional(),
  unit: z.string().optional(),
});

export type KpiCardProps = z.infer<typeof kpiCardProps>;

export function A2UIKpiCard({
  label,
  value,
  delta,
  trend,
  caption,
  format,
  currency,
  unit,
  plain = false,
}: KpiCardProps & {
  /** A page's number (Figma Páginas 03): still, 80 high, beside its neighbours. */
  plain?: boolean;
}) {
  const { i18n } = useTranslation();
  const locale = i18n.language || "pt-BR";
  const reducedMotion = usePrefersReducedMotion();
  const numericTarget = typeof value === "number" ? value : null;
  const animated = useCountUp(numericTarget, reducedMotion);

  const displayValue =
    numericTarget !== null && animated !== null
      ? formatInteractiveNumber(animated, { format, currency, unit, locale })
      : String(value);

  if (plain)
    return (
      <div className="flex h-full min-h-20 flex-col rounded-xl border border-(--border-default) bg-(--bg-surface) px-[17px] pt-[15px] pb-3">
        <span className="text-(--text-default) text-[12.5px] leading-[15px]">
          {label}
        </span>
        <span className="mt-0.5 flex flex-wrap items-baseline gap-x-2">
          <span className="font-semibold text-(--text-strong) text-[26px] leading-[31px] tabular-nums">
            {numericTarget === null
              ? String(value)
              : formatInteractiveNumber(numericTarget, {
                  format,
                  currency,
                  unit,
                  locale,
                })}
          </span>
          {delta ? (
            <span className="text-(--text-muted) text-[12px]">{delta}</span>
          ) : null}
        </span>
        {caption ? (
          <span className="mt-1 text-(--text-muted) text-[12px] leading-[15px]">
            {caption}
          </span>
        ) : null}
      </div>
    );

  const trendClass =
    trend === "up"
      ? "text-[var(--success)]"
      : trend === "down"
        ? "text-[var(--destructive)]"
        : "text-[var(--muted-foreground)]";

  return (
    <motion.div
      animate={reducedMotion ? undefined : INTERACTIVE_MOTION.card.animate}
      className="rounded-lg border border-[var(--border)] bg-[var(--card)] p-4 text-[var(--card-foreground)]"
      initial={reducedMotion ? false : INTERACTIVE_MOTION.card.initial}
      transition={INTERACTIVE_MOTION.card.transition}
    >
      <div className="text-xs font-medium text-[var(--muted-foreground)]">
        {label}
      </div>
      <div className="mt-1 flex items-baseline gap-2">
        <span className="text-2xl font-semibold tracking-tight tabular-nums text-[var(--foreground)]">
          {displayValue}
        </span>
        {delta ? (
          <span
            className={`inline-flex items-center gap-0.5 text-xs font-medium ${trendClass}`}
          >
            {trend === "up" ? (
              <ArrowUpRight aria-hidden="true" className="h-3.5 w-3.5" />
            ) : trend === "down" ? (
              <ArrowDownRight aria-hidden="true" className="h-3.5 w-3.5" />
            ) : (
              <Minus aria-hidden="true" className="h-3.5 w-3.5" />
            )}
            {delta}
          </span>
        ) : null}
      </div>
      {caption ? (
        <p className="mt-1.5 text-xs text-[var(--muted-foreground)]">
          {caption}
        </p>
      ) : null}
    </motion.div>
  );
}

// ---------------------------------------------------------------------------
// FilterBar
// ---------------------------------------------------------------------------

const filterOptionSchema = z.union([
  z.string(),
  z.object({ label: z.string(), value: z.string() }),
]);

export const filterBarProps = z.object({
  title: z.string().optional(),
  filters: z.array(
    z.object({
      id: z.string(),
      label: z.string(),
      value: z.string().optional(),
      options: z.array(filterOptionSchema),
    }),
  ),
});

export type FilterBarProps = z.infer<typeof filterBarProps> & {
  onChange?: (values: Record<string, string>) => void;
};

export function A2UIFilterBar({ title, filters, onChange }: FilterBarProps) {
  const [selected, setSelected] = useState<Record<string, string>>(() => {
    const initial: Record<string, string> = {};
    for (const f of filters) {
      const first = f.options[0];
      const fallback = typeof first === "string" ? first : (first?.value ?? "");
      initial[f.id] = f.value ?? fallback;
    }
    return initial;
  });

  const handleSelect = (id: string, nextValue: string) => {
    setSelected((prev) => {
      const updated = { ...prev, [id]: nextValue };
      onChange?.(updated);
      return updated;
    });
  };

  return (
    <div className="flex flex-wrap items-center gap-3 rounded-lg border border-[var(--border)] bg-[var(--muted)]/40 px-3 py-2">
      {title ? (
        <span className="text-xs font-medium text-[var(--muted-foreground)]">
          {title}
        </span>
      ) : null}
      {filters.map((filter) => {
        const normalized = filter.options.map((opt) =>
          typeof opt === "string" ? { label: opt, value: opt } : opt,
        );
        const current = selected[filter.id] ?? "";
        if (normalized.length <= 4) {
          return (
            <fieldset
              className="inline-flex items-center gap-1.5 border-0 p-0 text-xs text-[var(--foreground)]"
              key={filter.id}
            >
              <legend className="sr-only">{filter.label}</legend>
              <span
                aria-hidden="true"
                className="text-[var(--muted-foreground)]"
              >
                {filter.label}
              </span>
              <span className="inline-flex rounded-md border border-[var(--border)] bg-[var(--background)] p-0.5">
                {normalized.map((opt) => {
                  const active = current === opt.value;
                  return (
                    <button
                      aria-pressed={active}
                      className={`rounded px-2 py-0.5 text-xs font-medium transition-colors ${
                        active
                          ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                          : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                      }`}
                      key={opt.value}
                      onClick={() => handleSelect(filter.id, opt.value)}
                      type="button"
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </span>
            </fieldset>
          );
        }
        return (
          <label
            className="inline-flex items-center gap-1.5 text-xs text-[var(--foreground)]"
            key={filter.id}
          >
            <span className="text-[var(--muted-foreground)]">
              {filter.label}
            </span>
            <select
              aria-label={filter.label}
              className="rounded-md border border-[var(--input)] bg-[var(--background)] px-2 py-1 text-xs text-[var(--foreground)] focus:outline-none focus:ring-2 focus:ring-[var(--ring)]"
              onChange={(event) => handleSelect(filter.id, event.target.value)}
              value={current}
            >
              {normalized.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------
// SourceNote
// ---------------------------------------------------------------------------

export const sourceNoteProps = z.object({
  text: z.string(),
  updatedAt: z.string().optional(),
  href: z.string().optional(),
  linkLabel: z.string().optional(),
});

export type SourceNoteProps = z.infer<typeof sourceNoteProps>;

export function A2UISourceNote({
  text,
  updatedAt,
  href,
  linkLabel,
}: SourceNoteProps) {
  const safeHref =
    href && /^https?:\/\//i.test(href.trim()) ? href.trim() : undefined;

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] pt-2 text-xs text-[var(--muted-foreground)]">
      <span>{text}</span>
      <span className="inline-flex items-center gap-2">
        {updatedAt ? <time>{updatedAt}</time> : null}
        {safeHref ? (
          <a
            className="inline-flex items-center gap-1 underline decoration-[var(--border)] underline-offset-2 hover:text-[var(--foreground)]"
            href={safeHref}
            rel="noopener noreferrer"
            target="_blank"
          >
            {linkLabel ?? safeHref}
            <ExternalLink aria-hidden="true" className="h-3 w-3" />
          </a>
        ) : null}
      </span>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Single-frame Card (#2966, commit ca5ccda0)
// ---------------------------------------------------------------------------

export function A2UISingleFrameCard({
  title,
  subtitle,
  children,
  child,
}: {
  title?: string;
  subtitle?: string;
  children?: ReactNode;
  /** The A2UI `Card` catalog passes its resolved fenced child as `child`. */
  child?: ReactNode;
}) {
  return (
    <section className="rounded-lg border border-[var(--border)] bg-[var(--card)] p-4 text-[var(--card-foreground)]">
      {title || subtitle ? (
        <header className="mb-3">
          {title ? (
            <h3 className="text-sm font-semibold text-[var(--foreground)]">
              {title}
            </h3>
          ) : null}
          {subtitle ? (
            <p className="mt-0.5 text-xs text-[var(--muted-foreground)]">
              {subtitle}
            </p>
          ) : null}
        </header>
      ) : null}
      <div className="space-y-3">{children ?? child}</div>
    </section>
  );
}
