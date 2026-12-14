import { IconChevronLeft, IconChevronRight } from "@tabler/icons-react";
import { Link, type LinkProps } from "@tanstack/react-router";
import * as React from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";

/**
 * The trail of a sub-page: the page it belongs to (a link) and its own name, "Conexões › Gmail".
 *
 * A sub-page used to carry its own "← voltar" button above the title, on some pages and not on
 * others, and the title sat lower where it did. Now no page draws one: the page states its parent
 * once (`PageShell`'s `backButton`) and the trail is shown where the app shows where you are, the
 * top bar, or in the band above the title where a screen has no bar (Settings, Admin). On a phone
 * only the level before is shown, with "‹", because the whole trail does not fit.
 */
export type Trail = {
  parent: { label: string; linkProps: LinkProps };
  title: string;
};

let current: Trail | null = null;
const listeners = new Set<() => void>();

function publish(next: Trail | null) {
  current = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The trail the page on screen has published, or null for a first-level page. */
export function usePublishedTrail(): Trail | null {
  return React.useSyncExternalStore(
    subscribe,
    () => current,
    () => null,
  );
}

/** Publishes the page's trail while it is mounted. */
export function usePublishTrail(trail: Trail | null) {
  const key = trail
    ? `${trail.parent.label}\u0000${trail.title}\u0000${JSON.stringify(trail.parent.linkProps)}`
    : "";
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for the whole trail.
  React.useEffect(() => {
    if (!trail) return;
    const mine = { ...trail };
    publish(mine);
    return () => {
      if (current === mine) publish(null);
    };
  }, [key]);
}

/** True inside a frame whose top bar draws the trail, so the page does not draw it a second time. */
export const TrailInBarContext = React.createContext(false);

/** One level of a trail: a link to a page above this one, or the page itself (no link). */
export type TrailLevel = {
  label: string;
  linkProps?: LinkProps;
  /** Drawn before the label, such as an agent's face. */
  leading?: React.ReactNode;
  testId?: string;
};

export function trailLevels(trail: Trail): TrailLevel[] {
  return [
    { label: trail.parent.label, linkProps: trail.parent.linkProps },
    { label: trail.title },
  ];
}

/**
 * The ONE trail of the app, "Agentes › Assistente › Acesso": every level but the last is a link and
 * the separator is always "›". On a phone only the level before the last is shown, as "‹ Pai"
 * (`phone="parent"`); a conversation keeps its face and name instead (`phone="current"`), because
 * there the bar is who you are talking to.
 */
export function PageTrail({
  className,
  levels,
  phone = "parent",
  after,
}: {
  className?: string;
  levels: TrailLevel[];
  phone?: "parent" | "current";
  /** Extra content after the last level, inside the same nav. */
  after?: React.ReactNode;
}) {
  const { t } = useTranslation();
  const last = levels.length - 1;
  const parentOnPhone = phone === "parent" && last > 0;
  return (
    <nav
      aria-label={t("Breadcrumb")}
      className={cn(
        "flex min-w-0 items-center gap-2 text-muted-foreground text-sm",
        className,
      )}
      data-slot="page-trail"
    >
      {levels.map((level, index) => {
        const isLast = index === last;
        const onPhone = parentOnPhone ? index === last - 1 : isLast;
        const hide = onPhone ? undefined : "max-md:hidden";
        const body = (
          <>
            {parentOnPhone && onPhone ? (
              <IconChevronLeft
                aria-hidden="true"
                className="size-4 md:hidden"
              />
            ) : null}
            {level.leading}
            <span className="min-w-0 truncate">{level.label}</span>
          </>
        );
        return (
          <React.Fragment
            key={levels
              .slice(0, index + 1)
              .map((entry) => entry.label)
              .join("\u0000")}
          >
            {index > 0 ? (
              <IconChevronRight
                aria-hidden="true"
                className="size-4 shrink-0 max-md:hidden"
              />
            ) : null}
            {level.linkProps && !isLast ? (
              <Link
                {...level.linkProps}
                className={cn(
                  /*
                   * A FINGER NEEDS 24px, AND THE TEXT WAS 22 (#378b, D12). The trail is a link on a
                   * phone — a phone shows one level, "‹ Connections" — and its text alone measured 22px
                   * tall. `min-h-11 md:min-h-0` gives the phone a 44px box and leaves the pointer
                   * screen exactly as it was, where the bar is 56px and the trail is a wayfinding
                   * label rather than a target. `-my-2 md:my-0` keeps the taller box from growing the
                   * bar on a phone: the extra height is padding, not layout.
                   */
                  "inline-flex min-h-11 min-w-0 shrink-0 items-center gap-1 rounded-sm outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring md:min-h-0",
                  hide,
                )}
                data-testid={level.testId}
              >
                {body}
              </Link>
            ) : (
              <strong
                aria-current={isLast ? "page" : undefined}
                className={cn(
                  "inline-flex min-h-11 min-w-0 items-center gap-2 font-medium text-foreground md:min-h-0",
                  hide,
                )}
                data-testid={level.testId}
              >
                {body}
              </strong>
            )}
          </React.Fragment>
        );
      })}
      {after}
    </nav>
  );
}
