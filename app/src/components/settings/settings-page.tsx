import { IconChevronLeft } from "@tabler/icons-react";
import { Link, type LinkProps, useRouter } from "@tanstack/react-router";
import * as React from "react";
import { useTranslation } from "react-i18next";
import type { ShellWidth } from "@/components/layout/page-parts";
import { PageShell } from "@/components/layout/page-shell";
import {
  resolveLegacySettingsRedirect,
  SETTINGS_PAGE_BY_ID,
} from "@/components/settings/settings-pages";
import { SettingsRedirect } from "@/components/settings/settings-redirect";
import { settingsIconFor } from "@/components/settings/settings-sidebar";
import { useSettingsWindow } from "@/components/settings/settings-window-context";
import { useIsMobile } from "@/hooks/use-mobile";
import { appConfig } from "@/lib/generated/application-config";
import { icons } from "@/lib/icons";
import { cn } from "@/lib/utils";

/**
 * THE ONE WIDTH every Settings page uses (except wide tables like Activity).
 */
export const SETTINGS_WIDTH = "narrow" as const;

const EmbeddedSettingsPage = React.createContext(false);

export function EmbeddedSettings({ children }: { children: React.ReactNode }) {
  return (
    <EmbeddedSettingsPage.Provider value>
      {children}
    </EmbeddedSettingsPage.Provider>
  );
}

export function useEmbeddedSettings(): boolean {
  return React.useContext(EmbeddedSettingsPage);
}

const NO_SEARCH: Record<string, unknown> = {};

function useRouterLocation() {
  const router = useRouter({ warn: false });
  const subscribe = React.useCallback(
    (notify: () => void) => {
      if (!router) return () => {};
      const stops = [
        router.subscribe("onResolved", notify),
        router.subscribe("onLoad", notify),
      ];
      return () => {
        for (const stop of stops) stop();
      };
    },
    [router],
  );
  const read = () => router?.state.location;
  return {
    router,
    location: React.useSyncExternalStore(subscribe, read, read),
  };
}

/** The `?…` of the address, kept current across navigations. */
export function useSettingsSearch(): Record<string, unknown> {
  const { location } = useRouterLocation();
  return (location?.search as Record<string, unknown> | undefined) ?? NO_SEARCH;
}

function useLocation() {
  const { router, location } = useRouterLocation();
  const pathname = location?.pathname ?? "";
  const hash = location?.hash ?? "";
  const search =
    (location?.search as Record<string, unknown> | undefined) ?? NO_SEARCH;
  return { router, pathname, hash, search };
}

/**
 * Standardized Settings page shell (#845, CEO 14/12).
 *
 * - Zero tab strip and zero "You | Company" scope switch.
 * - Left-aligned 640px max-width column (or full width for wide tables like Activity), with desktop
 *   padding 36px top / 56px sides / 40px bottom and 32px gap between sections.
 * - On phone, renders a `‹ Configurações` back link above the title.
 * - Automatically redirects legacy `?tab=` / `?scope=` URLs to their canonical item + `#section`
 *   and scrolls to `#section-id` when a hash is present.
 */
export function SettingsPage({
  action,
  backButton,
  children,
  className,
  description,
  hideDescription = false,
  title,
  titleIcon,
  width = SETTINGS_WIDTH,
  pageId,
}: {
  action?: React.ReactNode;
  backButton?: {
    linkProps: LinkProps;
    label: string;
  };
  children: React.ReactNode;
  className?: string;
  description?: React.ReactNode;
  hideDescription?: boolean;
  title: string;
  titleIcon?: React.ComponentType<{ className?: string }>;
  width?: ShellWidth;
  pageId?: string;
}) {
  const embedded = React.useContext(EmbeddedSettingsPage);
  const { router, pathname, hash, search } = useLocation();
  const { t } = useTranslation();
  const inWindow = useSettingsWindow();
  const phone = useIsMobile();
  const product = appConfig.brand.productName;
  const page = pageId ? SETTINGS_PAGE_BY_ID.get(pageId) : undefined;

  // Scroll to `#section-id` when navigating with a hash (e.g. from a legacy redirect).
  React.useEffect(() => {
    const id = hash.replace(/^#/, "");
    if (!id) return;
    const target = document.getElementById(id);
    if (target) {
      target.scrollIntoView?.({ block: "start", behavior: "smooth" });
    }
  }, [hash]);

  if (embedded) {
    return (
      <>
        {action ? <div className="flex justify-end pb-3">{action}</div> : null}
        {children}
      </>
    );
  }

  // Redirect legacy `?tab=` / `?scope=` URLs on any Settings page to the new flat item + `#hash`.
  if (page && router) {
    const legacy = resolveLegacySettingsRedirect(pathname, search);
    if (legacy) {
      return (
        <SettingsRedirect
          hash={legacy.hash}
          search={legacy.search}
          to={legacy.to}
        />
      );
    }
  }

  if (page) {
    const resolvedTitle = page.usesProduct
      ? t(page.title, { product })
      : t(page.title);
    const resolvedDescription = hideDescription
      ? undefined
      : description !== undefined
        ? description
        : t(page.description, { product });
    const wide = width === "wide" || width === "full";

    return (
      <div
        className={cn(
          "settings-page flex min-h-0 flex-1 flex-col overflow-y-auto",
          className,
        )}
        data-page-width={width}
        data-slot="page-scroller"
      >
        <div
          className={cn(
            "w-full",
            wide ? "max-w-none" : "max-w-[752px]",
            phone ? "px-4 pt-4 pb-8" : "px-14 pt-9 pb-10",
          )}
          data-slot="settings-page"
        >
          <div className={cn("w-full", !wide && "max-w-[640px]")}>
            {phone ? (
              <Link
                className="mb-3 inline-flex items-center gap-1 font-medium text-[13px] text-text-muted transition-colors hover:text-text-strong"
                data-slot="settings-mobile-back"
                to="/settings"
              >
                <IconChevronLeft aria-hidden="true" className="size-4" />
                {t("Settings")}
              </Link>
            ) : null}
            <header
              className="flex items-start justify-between gap-4"
              data-slot="page-header"
            >
              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                <h1
                  className="font-semibold text-[22px] text-text-strong leading-7 tracking-tight wrap-break-word"
                  data-slot="page-title"
                >
                  {resolvedTitle}
                </h1>
                {resolvedDescription ? (
                  <p className="text-[13.5px] text-text-muted leading-5 text-pretty">
                    {resolvedDescription}
                  </p>
                ) : null}
              </div>
              {action ? <div className="shrink-0">{action}</div> : null}
            </header>
            <div
              className="mt-8 flex min-w-0 flex-col gap-8 [&>div:first-child>section:first-child]:mt-0! [&>section:first-child]:mt-0!"
              data-slot="settings-page-body"
            >
              {children}
            </div>
          </div>
        </div>
      </div>
    );
  }

  const icon =
    titleIcon ?? settingsIconFor(pathname) ?? icons.navigation.settings;
  return (
    <PageShell
      action={action}
      backButton={backButton}
      className={cn("settings-page", className)}
      data-slot="settings-page"
      description={description}
      inWindow={inWindow}
      title={title}
      titleIcon={icon}
      width={width}
    >
      {children}
    </PageShell>
  );
}
