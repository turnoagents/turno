import type { ComponentProps, ReactNode } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import i18n from "@/i18n";
import { cn } from "@/lib/utils";

/** The one question of the screen, in the person's own words. */
export function Title({ children }: { children: ReactNode }) {
  return (
    <h1 className="mb-3 text-[34px] leading-[1.08] font-semibold tracking-[-0.028em] text-balance lg:mb-[18px] lg:text-[54px] lg:leading-[1.05]">
      {children}
    </h1>
  );
}

export function Lede({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <p
      className={cn(
        "mb-5 max-w-[46ch] text-[17px] leading-normal text-pretty text-muted-foreground lg:mb-[30px] lg:text-[19px]",
        className,
      )}
    >
      {children}
    </p>
  );
}

/** What is left after the main action: small, quiet, never a second button of equal weight. */
export function Fine({ children }: { children: ReactNode }) {
  return (
    <p className="mt-3.5 max-w-[52ch] text-sm text-muted-foreground/80 lg:mt-5">
      {children}
    </p>
  );
}

/**
 * The actions of a screen. On a phone they are pinned to the bottom of the copy (`mt-auto`), full
 * width, in the thumb's reach; on a computer they follow the words.
 */
export function Actions({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "mt-auto flex flex-col gap-3 pt-4 lg:mt-2.5 lg:flex-row lg:flex-wrap lg:items-center lg:pt-0 [&>a]:w-full [&>button]:w-full lg:[&>a]:w-auto lg:[&>button]:w-auto",
        className,
      )}
    >
      {children}
    </div>
  );
}

/** The main action. Tall, because it is the thing to press. */
export function Primary({
  className,
  ...props
}: ComponentProps<typeof Button>) {
  return <Button className={className} size="xl" {...props} />;
}

export function Secondary({
  className,
  ...props
}: ComponentProps<typeof Button>) {
  return (
    <Button className={className} size="xl" variant="outline" {...props} />
  );
}

/**
 * A link to the provider's own page, drawn as a button. A real anchor, so it is announced as a link
 * and opens in a new tab, and the page the person is on keeps its place.
 */
export function ExternalLink({
  href,
  tone = "primary",
  children,
}: {
  href: string;
  tone?: "primary" | "secondary";
  children: ReactNode;
}) {
  return (
    <a
      className={cn(
        buttonVariants({
          size: "xl",
          variant: tone === "primary" ? "default" : "outline",
        }),
      )}
      href={href}
      rel="noopener noreferrer"
      target="_blank"
    >
      {children}
    </a>
  );
}

/** A way out that is not the main way: underlined text, not a button. */
export function TextLink({ className, ...props }: ComponentProps<"button">) {
  return (
    <button
      className={cn(
        "rounded-sm px-0.5 py-3 text-base text-muted-foreground underline decoration-border underline-offset-[5px] transition-colors hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none lg:py-2",
        className,
      )}
      data-link=""
      type="button"
      {...props}
    />
  );
}

/** What just happened, in one sentence, with a colour that says whether it went well. */
export function Notice({
  tone,
  children,
}: {
  tone: "ok" | "bad" | "warn";
  children: ReactNode;
}) {
  return (
    <p
      className={cn(
        "mb-[22px] max-w-[46ch] rounded-xl px-4 py-3.5 text-base leading-snug",
        tone === "ok" &&
          "bg-green-600/10 text-green-800 dark:bg-green-400/10 dark:text-green-300",
        tone === "bad" &&
          "bg-destructive/10 text-destructive dark:text-red-300",
        tone === "warn" &&
          "bg-amber-500/15 text-amber-900 dark:bg-amber-400/10 dark:text-amber-200",
      )}
      role={tone === "bad" ? "alert" : "status"}
    >
      {children}
    </p>
  );
}

/** A choice that is a row, not a card: the whole row is the button. */
export function ChoiceRow({
  icon,
  title,
  hint,
  badge,
  onClick,
  disabled,
}: {
  icon?: ReactNode;
  title: string;
  hint?: string;
  /** What kind of sign-in this row takes, read before the person opens it. */
  badge?: ReactNode;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      className="group flex min-h-[68px] w-full items-center gap-4 border-b border-border px-1 py-2.5 text-left transition-[background-color,padding] duration-150 hover:bg-(--brand-accent)/10 hover:pl-3 focus-visible:bg-(--brand-accent)/10 focus-visible:outline-none disabled:opacity-50"
      disabled={disabled}
      onClick={onClick}
      type="button"
    >
      {icon ? (
        <span className="grid size-7 shrink-0 place-items-center">{icon}</span>
      ) : null}
      <span className="min-w-0">
        <b className="block text-lg font-medium tracking-[-0.01em]">{title}</b>
        {hint ? (
          <small className="block text-[15px] leading-snug text-muted-foreground">
            {hint}
          </small>
        ) : null}
      </span>
      <span className="ml-auto flex shrink-0 items-center gap-2">
        {badge}
        <span aria-hidden="true" className="text-xl text-muted-foreground/70">
          ›
        </span>
      </span>
    </button>
  );
}

export function ChoiceList({ children }: { children: ReactNode }) {
  return (
    <div className="mb-3.5 w-full max-w-[480px] border-t border-border">
      {children}
    </div>
  );
}

/** A spot that breathes while something is awaited. */
export function PendingDot({ className }: { className?: string }) {
  return (
    <i
      aria-hidden="true"
      className={cn(
        "fr-pending-dot inline-block size-[9px] rounded-full bg-(--brand-accent)",
        className,
      )}
    />
  );
}

/**
 * The way back, beside the main action.
 *
 * First run kept no way to step back once a screen was answered, so a wrong area or the wrong AI
 * meant finishing the whole flow or leaving it. It is quiet — the same weight as the links beside a
 * button — because going on is still the thing to do.
 */
export function BackLink({
  onClick,
  disabled,
}: {
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      className="rounded-sm px-0.5 py-3 text-base text-muted-foreground underline decoration-border underline-offset-[5px] transition-colors hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-60 lg:py-2"
      disabled={disabled}
      onClick={onClick}
      type="button"
    >
      {i18n.t("Back")}
    </button>
  );
}
