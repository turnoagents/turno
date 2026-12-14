import { IconAlertTriangle } from "@tabler/icons-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * Standardized building blocks for the Settings template (#845, CEO 14/12).
 *
 * Every Settings page uses these primitives so spacing, borders, icon boxes, typography and states
 * (loading, empty, error) stay uniform across all 21 items in both light and dark themes.
 */

export function SettingsSection({
  id,
  title,
  description,
  action,
  children,
  className,
}: {
  id?: string;
  title: string;
  description?: string;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      className={cn("scroll-mt-6", className)}
      data-slot="settings-section"
      id={id}
    >
      <div className="mb-2.5 flex items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <h2 className="font-semibold text-[14px] text-text-strong leading-5">
            {title}
          </h2>
          {description ? (
            <p className="mt-0.5 text-[12.5px] text-text-muted leading-[17px] text-pretty">
              {description}
            </p>
          ) : null}
        </div>
        {action ? <div className="shrink-0">{action}</div> : null}
      </div>
      {children}
    </section>
  );
}

export function SettingsCard({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "divide-y divide-border-default overflow-hidden rounded-[12px] border border-border-default bg-bg-surface",
        className,
      )}
      data-slot="settings-card"
    >
      {children}
    </div>
  );
}

export function SettingsRow({
  icon,
  title,
  description,
  action,
  onClick,
  tone = "default",
  className,
}: {
  icon?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  onClick?: () => void;
  tone?: "default" | "danger";
  className?: string;
}) {
  const iconBox = icon ? (
    <span
      aria-hidden="true"
      className={cn(
        "grid size-8 shrink-0 place-items-center rounded-[8px] [&>svg]:size-4",
        tone === "danger"
          ? "bg-tint-danger text-text-danger"
          : "bg-bg-muted text-icon-default",
      )}
    >
      {icon}
    </span>
  ) : null;

  const body = (
    <>
      {iconBox}
      <div className="min-w-0 flex-1 text-left">
        <div className="font-medium text-[13.5px] text-text-strong leading-5">
          {title}
        </div>
        {description ? (
          <div className="text-[12.5px] text-text-muted leading-[17px] text-pretty">
            {description}
          </div>
        ) : null}
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </>
  );

  if (onClick && !action) {
    return (
      <button
        className={cn(
          "flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          className,
        )}
        data-slot="settings-row"
        onClick={onClick}
        type="button"
      >
        {body}
      </button>
    );
  }

  return (
    <div
      className={cn("flex items-center gap-3 px-4 py-3", className)}
      data-slot="settings-row"
    >
      {body}
    </div>
  );
}

export function SettingsLoading({
  rows = 2,
  label,
  className,
}: {
  rows?: number;
  label?: string;
  className?: string;
}) {
  const { t } = useTranslation();
  return (
    <div
      aria-busy="true"
      className={cn(
        "divide-y divide-border-default overflow-hidden rounded-[12px] border border-border-default bg-bg-surface",
        className,
      )}
      data-slot="settings-loading"
    >
      <span className="sr-only">{label ?? t("Loading…")}</span>
      {Array.from({ length: rows }, (_, index) => (
        <div
          aria-hidden="true"
          className="flex animate-pulse items-center gap-3 px-4 py-3"
          // biome-ignore lint/suspicious/noArrayIndexKey: fixed-size placeholder skeleton rows.
          key={index}
        >
          <div className="size-8 shrink-0 rounded-[8px] bg-bg-muted" />
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <div className="h-3 w-36 max-w-full rounded bg-bg-muted" />
            <div className="h-2.5 w-56 max-w-full rounded bg-bg-muted/70" />
          </div>
          <div className="h-[30px] w-20 shrink-0 rounded-[8px] bg-bg-muted" />
        </div>
      ))}
    </div>
  );
}

export function SettingsEmpty({
  icon,
  title,
  description,
  action,
  className,
}: {
  icon: ReactNode;
  title: string;
  description?: string;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-col items-center rounded-[12px] border border-border-default bg-bg-surface px-6 py-10 text-center",
        className,
      )}
      data-slot="settings-empty"
    >
      <span
        aria-hidden="true"
        className="mb-3 grid size-10 place-items-center rounded-[10px] bg-bg-muted text-icon-default [&>svg]:size-5"
      >
        {icon}
      </span>
      <p className="font-semibold text-[14px] text-text-strong leading-5">
        {title}
      </p>
      {description ? (
        <p className="mt-1 max-w-[42ch] text-[13px] text-text-muted leading-5 text-pretty">
          {description}
        </p>
      ) : null}
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}

export function SettingsError({
  title,
  description,
  onRetry,
  retryLabel,
  retrying = false,
  className,
}: {
  title: string;
  description?: string;
  onRetry?: () => void;
  retryLabel?: string;
  retrying?: boolean;
  className?: string;
}) {
  const { t } = useTranslation();
  return (
    <div
      className={cn(
        "flex items-center gap-3 rounded-[12px] border border-border-default bg-bg-surface px-4 py-3",
        className,
      )}
      data-slot="settings-error"
      role="alert"
    >
      <span
        aria-hidden="true"
        className="grid size-8 shrink-0 place-items-center rounded-[8px] bg-tint-danger text-text-danger"
      >
        <IconAlertTriangle className="size-4" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="font-medium text-[13.5px] text-text-strong leading-5">
          {title}
        </p>
        {description ? (
          <p className="text-[12.5px] text-text-muted leading-[17px] text-pretty">
            {description}
          </p>
        ) : null}
      </div>
      {onRetry ? (
        <Button
          className="h-[30px] shrink-0 rounded-[8px] text-[13px] font-medium"
          disabled={retrying}
          onClick={onRetry}
          size="sm"
          type="button"
          variant="secondary"
        >
          {retryLabel ?? t("Retry")}
        </Button>
      ) : null}
    </div>
  );
}
