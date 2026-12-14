import { IconChevronRight, IconSearch } from "@tabler/icons-react";
import { Link, useRouter } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { appConfig } from "@/lib/generated/application-config";
import { cn } from "@/lib/utils";
import { filterSettingsPages } from "./settings-pages";
import { useSettingsPagesNav } from "./settings-sidebar";

/** The count at the end of a row, in the small label style. Never drawn for zero. */
function Count({ children }: { children: number }) {
  return (
    <span
      aria-hidden="true"
      className="ml-auto text-[11.5px] text-text-muted leading-4"
    >
      {children}
    </span>
  );
}

/**
 * THE FLAT SETTINGS MENU (#845, CEO 14/12): 5 groups, 21 items.
 *
 * Desktop: 256px sidebar column with compact 26px rows, 16px icons, 11.5px uppercase group labels,
 * and keyword search.
 * Phone (`full`): full-width screen where each group sits in a rounded 12px card with 44px rows
 * and a right chevron.
 */
export function SettingsMenu({
  className,
  full = false,
  inWindow = false,
  query = "",
}: {
  className?: string;
  /** The phone's list: the whole width, grouped cards, rows of 44px with chevrons. */
  full?: boolean;
  /** Inside the desktop Settings window: sidebar padding/border are provided by the window column. */
  inWindow?: boolean;
  /** Search query matching item titles, descriptions and section keywords. */
  query?: string;
}) {
  const { t } = useTranslation();
  const product = appConfig.brand.productName;
  const { groups: allGroups, toFix } = useSettingsPagesNav();

  const labelForPage = (page: { title: string; usesProduct?: boolean }) =>
    page.usesProduct ? t(page.title, { product }) : t(page.title);

  const labelForGroup = (group: {
    label: string;
    context?: string;
    usesProduct?: boolean;
  }) => {
    if (group.usesProduct) return t(group.label, { product });
    if (group.context) return t(group.label, { context: group.context });
    return t(group.label);
  };

  const trimmed = query.trim();
  const filteredGroups = trimmed
    ? allGroups
        .map((group) => {
          const candidates = group.items.map((page) => ({
            page,
            title: `${labelForPage(page)} ${page.title}`,
            description: `${t(page.description, { product })} ${page.description}`,
            keywords: page.keywords,
          }));
          return {
            ...group,
            items: filterSettingsPages(candidates, trimmed).map((c) => c.page),
          };
        })
        .filter((group) => group.items.length > 0)
    : allGroups;

  return (
    <nav
      aria-label={t("Settings")}
      className={cn(
        "flex shrink-0 flex-col gap-1 overflow-y-auto",
        full
          ? "w-full gap-4"
          : inWindow
            ? "w-full p-0"
            : "w-[256px] border-border-default border-r bg-bg-sidebar px-3 py-4",
        className,
      )}
      data-slot="settings-menu"
    >
      {filteredGroups.map((group) => (
        <section
          className={cn("flex flex-col", full && "gap-1.5")}
          data-group={group.id}
          key={group.id}
        >
          <h2
            className={cn(
              "font-medium text-[11.5px] text-text-faint uppercase tracking-wide leading-4",
              full ? "px-1 pt-1" : "px-2 pt-3 pb-1",
            )}
          >
            {labelForGroup(group)}
          </h2>
          <ul
            className={cn(
              "flex flex-col",
              full &&
                "divide-y divide-border-default overflow-hidden rounded-[12px] border border-border-default bg-bg-surface",
            )}
          >
            {group.items.map((page) => {
              const count = page.setup && toFix > 0 ? toFix : 0;
              const label = labelForPage(page);
              return (
                <li key={page.id}>
                  <Link
                    activeOptions={{ exact: false }}
                    activeProps={{
                      className: full
                        ? "bg-bg-selected font-medium text-text-strong [&>svg:first-child]:text-icon-active"
                        : "bg-bg-selected font-medium text-text-strong [&>svg:first-child]:text-icon-active",
                      "aria-current": "page",
                    }}
                    className={cn(
                      "flex items-center gap-2.5 text-[13.5px] text-text-default leading-5 outline-none transition-colors hover:bg-bg-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                      full
                        ? "min-h-11 px-3.5 py-2.5"
                        : "h-[26px] rounded-[7px] px-2 py-0",
                    )}
                    to={page.path}
                  >
                    <page.icon className="size-4 shrink-0 text-icon-default" />
                    <span className="min-w-0 flex-1 truncate">{label}</span>
                    {count > 0 ? <Count>{count}</Count> : null}
                    {full ? (
                      <IconChevronRight
                        aria-hidden="true"
                        className="size-4 shrink-0 text-text-faint"
                      />
                    ) : null}
                  </Link>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      {trimmed.length > 0 && filteredGroups.length === 0 ? (
        <p className="px-2 pt-3 text-[13px] text-text-muted">
          {t("Nothing in Settings matches “{{query}}”.", {
            query: trimmed,
          })}
        </p>
      ) : null}
    </nav>
  );
}

/**
 * Search bar at the top of the Settings menu: filters items by title, description and keywords.
 * Pressing "/" anywhere in the window focuses it; Enter opens the first match; Escape clears it.
 */
export function SettingsMenuSearch({
  query,
  onQuery,
}: {
  query: string;
  onQuery: (query: string) => void;
}) {
  const { t } = useTranslation();
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey)
        return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable=true]"))
        return;
      event.preventDefault();
      input.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return (
    <label className="flex h-8 shrink-0 items-center gap-2 rounded-[8px] border border-border-default bg-bg-surface px-2.5 text-[13px] focus-within:ring-2 focus-within:ring-ring">
      <IconSearch
        aria-hidden
        className="size-3.5 shrink-0 text-text-faint"
        stroke={1.75}
      />
      <input
        aria-label={t("Search settings")}
        className="min-w-0 flex-1 appearance-none bg-transparent text-text-strong outline-none placeholder:text-text-faint [&::-webkit-search-cancel-button]:hidden [&::-webkit-search-decoration]:hidden"
        onChange={(event) => onQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && query) {
            event.preventDefault();
            event.stopPropagation();
            onQuery("");
          }
          if (event.key === "Enter") {
            const first = event.currentTarget
              .closest(
                "[data-slot=settings-window], [data-slot=settings-mobile-menu], [data-slot=settings-frame]",
              )
              ?.querySelector<HTMLAnchorElement>(
                "[data-slot=settings-menu] a[href]",
              );
            const href = first?.getAttribute("href");
            if (href) {
              event.preventDefault();
              router.history.push(href);
            }
          }
        }}
        placeholder={t("Search settings")}
        ref={input}
        type="search"
        value={query}
      />
      {query ? null : (
        <kbd className="rounded border border-border-default px-1.5 font-sans text-[11px] text-text-faint leading-4">
          /
        </kbd>
      )}
    </label>
  );
}
