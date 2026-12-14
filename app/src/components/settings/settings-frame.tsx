import { IconX } from "@tabler/icons-react";
import { useRouter, useRouterState } from "@tanstack/react-router";
import { type ReactNode, useRef, useState, type WheelEvent } from "react";
import { useTranslation } from "react-i18next";
import { ConversationHeaderSlotProvider } from "@/components/channels/conversation-header-slot";
import { AppFrame } from "@/components/frame/app-frame";
import { TrailInBarContext } from "@/components/layout/page-trail";
import { PhoneTabBar } from "@/components/layout/phone-tab-bar";
import {
  SettingsMenu,
  SettingsMenuSearch,
} from "@/components/settings/settings-menu";
import { SettingsWindowContext } from "@/components/settings/settings-window-context";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
} from "@/components/ui/dialog";
import { useIsMobile } from "@/hooks/use-mobile";
import { useWide } from "@/hooks/use-wide";
import { isSettingsPath, settingsReturnHref } from "@/lib/settings-return";

/**
 * Settings inside the app frame (#595, #845).
 *
 * On desktop (>= 1024px), Settings opens as a 1120×800 modal window (16px radius) with a 256px
 * left menu column and a scrollable content area with a 32×32 close button at top-right.
 * On phone, `/settings` renders the full-screen grouped menu with search and a close button, and
 * each item opens as its own screen with a `‹ Configurações` back link.
 */
export function SettingsInFrame({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const isMobile = useIsMobile();
  const wide = useWide(1024);
  const [menuQuery, setMenuQuery] = useState("");
  const router = useRouter();
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const root = pathname.replace(/\/+$/, "") === "/settings";
  const windowMode = wide && isSettingsPath(pathname);

  const onWheel = (event: WheelEvent<HTMLDivElement>) => {
    const target = event.target as Element | null;
    if (
      target?.closest("[data-slot=page-scroller]") ||
      target?.closest("[data-slot=settings-menu]")
    )
      return;
    const scroller = event.currentTarget.querySelector<HTMLElement>(
      "[data-slot=page-scroller]",
    );
    if (scroller) scroller.scrollTop += event.deltaY;
  };
  const closeWindow = () => {
    const returnTo = settingsReturnHref();
    router.history.push(returnTo ?? "/");
  };
  return (
    <ConversationHeaderSlotProvider>
      <AppFrame>
        {windowMode ? (
          <SettingsWindow onClose={closeWindow}>{children}</SettingsWindow>
        ) : isMobile ? (
          root ? (
            <div
              className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto bg-bg-canvas px-4 pt-4 pb-8"
              data-slot="settings-mobile-menu"
            >
              <div className="flex items-center justify-between gap-2">
                <h1 className="font-semibold text-[22px] text-text-strong leading-7">
                  {t("Settings")}
                </h1>
                <Button
                  aria-label={t("Close settings")}
                  className="size-8 rounded-[8px]"
                  onClick={closeWindow}
                  size="icon"
                  type="button"
                  variant="ghost"
                >
                  <IconX className="size-4" />
                </Button>
              </div>
              <SettingsMenuSearch onQuery={setMenuQuery} query={menuQuery} />
              <SettingsMenu className="min-h-0 flex-1" full query={menuQuery} />
            </div>
          ) : (
            children
          )
        ) : (
          <div
            className="flex min-h-0 min-w-0 flex-1"
            data-slot="settings-frame"
            onWheel={onWheel}
          >
            <div className="flex min-h-0 w-full min-w-0">
              <SettingsMenu />
              <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto bg-bg-canvas">
                <TrailInBarContext.Provider value={false}>
                  {children}
                </TrailInBarContext.Provider>
              </div>
            </div>
          </div>
        )}
      </AppFrame>
      <PhoneTabBar />
    </ConversationHeaderSlotProvider>
  );
}

/**
 * The desktop Settings modal window (#595, #845): 1120×800, 16px corner radius, 256px left menu
 * column (`bg-bg-sidebar`), and scrollable content pane with a 32×32 close button at top-right.
 */
export function SettingsWindow({
  children,
  onClose,
}: {
  children: ReactNode;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const windowRef = useRef<HTMLDivElement>(null);
  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      open
    >
      <DialogContent
        aria-modal="true"
        className="h-[min(800px,calc(100dvh-3rem))] w-[min(1120px,calc(100vw-2rem))]! max-h-none! max-w-none! gap-0! overflow-hidden rounded-[16px]! border-border-default bg-bg-canvas p-0! shadow-modal! outline-none"
        data-slot="settings-window"
        initialFocus={windowRef}
        overlayClassName="bg-overlay-scrim! backdrop-blur-none!"
        ref={windowRef}
        showCloseButton={false}
        tabIndex={-1}
      >
        <DialogTitle className="sr-only">{t("Settings")}</DialogTitle>
        <DialogClose
          aria-label={t("Close settings")}
          render={
            <Button
              className="absolute top-4 right-4 z-10 size-8 rounded-[8px] text-icon-default hover:bg-bg-hover hover:text-text-strong"
              size="icon"
              variant="ghost"
            />
          }
        >
          <IconX className="size-4" />
        </DialogClose>
        <div className="flex h-full min-h-0">
          <div className="flex w-[256px] shrink-0 flex-col gap-2 border-border-default border-r bg-bg-sidebar px-3 py-4">
            <SettingsMenuSearch onQuery={setQuery} query={query} />
            <SettingsMenu
              className="min-h-0 flex-1 pb-2"
              inWindow
              query={query}
            />
          </div>
          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto bg-bg-canvas">
            <SettingsWindowContext.Provider value>
              <TrailInBarContext.Provider value={false}>
                <div className="flex min-h-0 w-full flex-1 flex-col">
                  {children}
                </div>
              </TrailInBarContext.Provider>
            </SettingsWindowContext.Provider>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
