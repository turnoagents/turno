import { useQuery } from "@tanstack/react-query";
import { useRouter, useRouterState } from "@tanstack/react-router";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useTranslation } from "react-i18next";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { Icon } from "@/components/ui/icon";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { icons } from "@/lib/icons";
import { isNavigationLink, useNavigationItems } from "@/lib/navigation";
import { isSettingsPath } from "@/lib/settings-return";
import {
  activateTab,
  activeTab,
  arriveHome,
  closeTab,
  HOME_HREF,
  initialTabs,
  loadTabs,
  moveTab,
  neighbourId,
  openTab,
  saveTabs,
  type Tab,
  type TabIcon,
  type TabsState,
  tabIdForDigit,
  updateActive,
} from "@/lib/tabs";

/** Set once the first frame of this page load has put Home on screen. */
let restoredThisLoad = false;

/** A test draws a page; the next one is another page load, not the same one. */
export function forgetTabsRestoreForTests(): void {
  restoredThisLoad = false;
}

import { IconChevronLeft, IconChevronRight } from "@tabler/icons-react";
import { navigationSections } from "@/components/frame/workspace-nav";
import { HeaderQuotaRings } from "@/components/usage/quota-rings";
import type { Place } from "@/lib/place";
import { cn } from "@/lib/utils";

/*
 * Tabs on top, as in a browser (#307). `lib/tabs.ts` holds the rules; this file is the screen and
 * the glue: the active tab mirrors the route, a tab's href is a navigation back, and the keyboard
 * and the sidebar can open a page in a new tab.
 */

/** Tabs only from here up: a phone (and a narrow window) has no strip. */
export const TABS_MIN_WIDTH = 900;

const wideQuery = `(min-width: ${TABS_MIN_WIDTH}px)`;

/** Whether the window is wide enough for tabs, following a resize. */
export function useTabsWide(): boolean {
  const subscribe = useCallback((notify: () => void) => {
    const list = window.matchMedia?.(wideQuery);
    list?.addEventListener("change", notify);
    window.addEventListener("resize", notify);
    return () => {
      list?.removeEventListener("change", notify);
      window.removeEventListener("resize", notify);
    };
  }, []);
  return useSyncExternalStore(
    subscribe,
    () => window.innerWidth >= TABS_MIN_WIDTH,
    () => false,
  );
}

/** What the sidebar asks of the tabs: open this page in a new one. Null where there are no tabs. */
const OpenInNewTabContext = createContext<((href: string) => void) | null>(
  null,
);

export function useOpenInNewTab(): ((href: string) => void) | null {
  return useContext(OpenInNewTabContext);
}

type Controller = {
  state: TabsState;
  go: (id: string) => void;
  open: (href: string) => void;
  close: (id: string) => void;
  move: (id: string, beforeId: string | null) => void;
};

/**
 * The tabs of the person on screen, kept in step with the router. The first time the list is
 * there, an app that opens on Home stays on Home, beside the tabs left open; any other address (a
 * link, a reload) is the current tab's new page.
 */
function useTabsController(place: Place, enabled: boolean): Controller | null {
  const router = useRouter();
  const { t } = useTranslation();
  const href = useRouterState({ select: (s) => s.location.href });
  // A page the sidebar lists is called what the sidebar calls it ("Files", not "Knowledge").
  const navItems = useNavigationItems().filter(isNavigationLink);
  const navLabels = useMemo(
    () => [
      ...navigationSections(
        t,
        (id) => navItems.find((item) => item.id === id)?.to,
      )
        .flatMap((section) => section.entries)
        .flatMap((entry) =>
          entry.kind === "link" || entry.kind === "projects"
            ? [{ to: String(entry.to), label: entry.label }]
            : [],
        ),
      // Business is a row of its own in the sidebar, not a `navigationSections` entry.
      { to: "/business", label: t("Business") },
      // The servers menu's two pages, which are no sidebar row either (CEO, 13/12).
      { to: "/servers/add", label: t("Add server") },
      { to: "/servers", label: t("Turno Cloud") },
    ],
    [t, navItems],
  );
  const user = useQuery({ ...currentUserQueryOptions(), enabled });
  const userId = user.data?.id;
  const [state, setState] = useState<TabsState | null>(null);
  const restored = useRef(false);
  // The page a tab change is about to open: until the router is there, the route is not the tab's.
  const pending = useRef<string | null>(null);

  // The saved tabs, once we know whose they are.
  useEffect(() => {
    if (!enabled || !userId) return;
    setState(
      (current) =>
        current ??
        loadTabs(userId, window.localStorage) ??
        initialTabs(Date.now()),
    );
  }, [enabled, userId]);

  useEffect(() => {
    if (userId && state) saveTabs(userId, state, window.localStorage);
  }, [userId, state]);

  const push = useCallback(
    (target: string) => {
      pending.current = target === href ? null : target;
      if (target !== href) router.history.push(target);
    },
    [href, router],
  );

  // The route into the active tab: its address, its name and its kind of page.
  const path = href.split(/[?#]/)[0] || HOME_HREF;
  /*
   * SETTINGS IS A WINDOW, NOT A TAB (#595). On a desktop it opens over the page the person was on,
   * so the strip keeps that page's tab: a "Configurações" tab would be a second place for the same
   * window, and closing it would take the person nowhere.
   */
  const inSettings = isSettingsPath(path);
  // Exactly the page the sidebar lists, or the page that is the list's own section (Files opens on
  // `/knowledge/documents`); a page inside it (a project, a document) keeps its own name.
  const navLabel = navLabels.find(
    (entry) =>
      entry.to === path ||
      (entry.to !== HOME_HREF &&
        path.startsWith(`${entry.to}/`) &&
        place.crumb === undefined),
  )?.label;
  const title = navLabel ?? place.label;
  const botId = place.botId;
  useEffect(() => {
    if (!enabled || !state) return;
    if (inSettings) return;
    if (!restored.current) {
      restored.current = true;
      // Only on the first arrival of a page load: coming back home later ("Back to app" from
      // Settings remounts the frame) keeps the tab the person is on.
      const firstArrival = !restoredThisLoad;
      restoredThisLoad = true;
      if (firstArrival && href === HOME_HREF) {
        const next = arriveHome(state, Date.now());
        if (next !== state) {
          setState(next);
          return;
        }
      }
    }
    if (pending.current !== null) {
      if (href !== pending.current) return;
      pending.current = null;
    }
    const icon: TabIcon | undefined = botId
      ? { kind: "agent", botId }
      : { kind: "place", section: place.section };
    setState((current) =>
      current ? updateActive(current, { href, title, icon }) : current,
    );
  }, [enabled, href, title, botId, place.section, state, inSettings]);

  const go = useCallback(
    (id: string) => {
      const target = state?.tabs.find((tab) => tab.id === id);
      if (!state || !target || id === state.activeId) return;
      setState(activateTab(state, id, Date.now()));
      push(target.href);
    },
    [state, push],
  );

  const open = useCallback(
    (target: string) => {
      if (!state) return;
      setState(openTab(state, { href: target }, Date.now()));
      push(target);
    },
    [state, push],
  );

  const close = useCallback(
    (id: string) => {
      if (!state) return;
      const next = closeTab(state, id, Date.now());
      setState(next);
      const now = activeTab(next);
      if (now && next.activeId !== state.activeId) push(now.href);
      else if (now && state.tabs.length === 1) push(now.href);
    },
    [state, push],
  );

  const move = useCallback((id: string, beforeId: string | null) => {
    setState((current) => (current ? moveTab(current, id, beforeId) : current));
  }, []);

  return useMemo(
    () => (enabled && state ? { state, go, open, close, move } : null),
    [enabled, state, go, open, close, move],
  );
}

const isMac =
  typeof navigator !== "undefined" &&
  /Mac|iPhone|iPad/.test(navigator.platform);

/** Cmd (Ctrl) + W, 1 to 9 and Shift+[ ]: close, go straight to, and step to the neighbour. */
function useTabKeys(controller: Controller | null) {
  const ref = useRef(controller);
  ref.current = controller;
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const current = ref.current;
      if (!current) return;
      const mod = isMac ? event.metaKey : event.ctrlKey;
      const other = isMac ? event.ctrlKey : event.metaKey;
      if (!mod || other || event.altKey) return;
      if (!event.shiftKey && event.code === "KeyW") {
        event.preventDefault();
        if (current.state.activeId) current.close(current.state.activeId);
        return;
      }
      if (!event.shiftKey && /^[1-9]$/.test(event.key)) {
        const id = tabIdForDigit(current.state, Number(event.key));
        if (id) {
          event.preventDefault();
          current.go(id);
        }
        return;
      }
      if (
        event.shiftKey &&
        (event.code === "BracketLeft" || event.code === "BracketRight")
      ) {
        const id = neighbourId(
          current.state,
          event.code === "BracketRight" ? 1 : -1,
        );
        if (id) {
          event.preventDefault();
          current.go(id);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}

/** The icon of a kind of page, from its address. */
function placeIcon(href: string) {
  const path = href.split(/[?#]/)[0] ?? "/";
  if (path === "/" || path === "") return icons.workspace.home;
  if (path.startsWith("/tasks")) return icons.workspace.tasks;
  if (path.startsWith("/routines")) return icons.workspace.routines;
  if (path.startsWith("/calendar")) return icons.workspace.calendar;
  if (path.startsWith("/library")) return icons.workspace.folder;
  if (path.startsWith("/knowledge")) return icons.navigation.knowledge;
  // The agents section's own mark, not the generic page. `/admin/plugins` keeps the Plugins mark.
  if (path.startsWith("/bots")) return icons.navigation.bots;
  if (path.startsWith("/connections") || path.startsWith("/admin/plugins"))
    return icons.navigation.connections;
  if (path.startsWith("/projects")) return icons.workspace.projects;
  if (path.startsWith("/business")) return icons.workspace.business;
  if (path.startsWith("/group") || path.startsWith("/channel"))
    return icons.workspace.channels;
  if (path.startsWith("/settings") || path.startsWith("/admin/"))
    return icons.navigation.settings;
  if (path === "/admin") return icons.navigation.settings;
  return icons.computer.file;
}

function TabMark({
  tab,
  agents,
}: {
  tab: Tab;
  agents: Map<string, { name: string; seed: string; imageUrl?: string | null }>;
}) {
  const agent =
    tab.icon?.kind === "agent" ? agents.get(tab.icon.botId) : undefined;
  if (agent) {
    return (
      <span aria-hidden className="flex size-[18px] shrink-0">
        <AbstractAvatar
          imageUrl={agent.imageUrl}
          name={agent.name}
          seed={agent.seed}
          size={18}
        />
      </span>
    );
  }
  return (
    <span aria-hidden className="flex size-4 shrink-0 text-(--ws-icon)">
      <Icon icon={placeIcon(tab.href)} size={16} />
    </span>
  );
}

function TabsStrip({
  controller,
  leading,
}: {
  controller: Controller;
  /** Drawn before the first tab: the frame's way back to a hidden sidebar. */
  leading?: ReactNode;
}) {
  const { t } = useTranslation();
  const router = useRouter();
  const { state } = controller;
  const agentList = useQuery(agentListQueryOptions());
  const agents = useMemo(
    () =>
      new Map(
        (agentList.data ?? []).map((agent) => [
          agent.id,
          {
            name: agent.name,
            seed: agent.avatarSeed,
            imageUrl: agent.avatarImageUrl,
          },
        ]),
      ),
    [agentList.data],
  );
  const scroller = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<{ id: string; before: boolean } | null>(
    null,
  );

  // Figma 🧱 casos extremos 4: when the tabs overflow, the edge that hides tabs fades
  // instead of cutting one in half.
  const [fade, setFade] = useState({ left: false, right: false });
  const measureFade = useCallback(() => {
    const box = scroller.current;
    if (!box) return;
    const left = box.scrollLeft > 1;
    const right = box.scrollLeft + box.clientWidth < box.scrollWidth - 1;
    setFade((f) =>
      f.left === left && f.right === right ? f : { left, right },
    );
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a tab added or closed is a new child to observe.
  useEffect(() => {
    const box = scroller.current;
    if (!box) return;
    measureFade();
    const ro = new ResizeObserver(measureFade);
    ro.observe(box);
    for (const child of Array.from(box.children)) ro.observe(child);
    return () => ro.disconnect();
  }, [measureFade, state.tabs.length]);

  // The tab on screen stays in view when there are more tabs than room.
  // biome-ignore lint/correctness/useExhaustiveDependencies: moves only when the active tab or their number changes.
  useEffect(() => {
    const box = scroller.current;
    const tab = box?.querySelector<HTMLElement>('[data-tab-active="true"]');
    if (!box || !tab) return;
    const b = box.getBoundingClientRect();
    const r = tab.getBoundingClientRect();
    if (r.left < b.left + 24) box.scrollLeft -= b.left + 24 - r.left;
    else if (r.right > b.right - 24) box.scrollLeft += r.right - (b.right - 24);
    measureFade();
  }, [state.activeId, state.tabs.length]);

  const finishDrag = () => {
    setDragging(null);
    setOver(null);
  };

  return (
    <div
      className="flex h-9 shrink-0 items-end gap-0.5 border-b border-(--ws-line) bg-(--ws-sidebar) pt-1 pr-2 pl-2 md:h-12 md:items-center md:gap-1 md:border-b-0 md:pt-0 md:pr-1.5 md:pl-1"
      data-testid="tabs-bar"
    >
      <div className="flex shrink-0 items-center gap-0.5 pr-1 md:gap-1 md:pr-0">
        <button
          aria-label={t("Back")}
          className="grid size-7 place-items-center rounded-full text-(--ws-icon) outline-none transition-colors hover:bg-(--ws-hover) hover:text-(--ws-ink) focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => router.history.back()}
          type="button"
        >
          <IconChevronLeft aria-hidden size={18} stroke={1.75} />
        </button>
        <button
          aria-label={t("Forward")}
          className="grid size-7 place-items-center rounded-full text-(--ws-icon) outline-none transition-colors hover:bg-(--ws-hover) hover:text-(--ws-ink) focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => router.history.forward()}
          type="button"
        >
          <IconChevronRight aria-hidden size={18} stroke={1.75} />
        </button>
      </div>
      {leading}
      <div
        aria-label={t("Tabs")}
        className="flex min-w-0 items-end gap-0.5 overflow-x-auto [scrollbar-width:none] md:items-center md:gap-1 [&::-webkit-scrollbar]:hidden"
        onScroll={measureFade}
        ref={scroller}
        style={
          fade.left || fade.right
            ? {
                maskImage: `linear-gradient(to right, ${fade.left ? "transparent" : "#000"}, #000 24px, #000 calc(100% - 24px), ${fade.right ? "transparent" : "#000"})`,
                WebkitMaskImage: `linear-gradient(to right, ${fade.left ? "transparent" : "#000"}, #000 24px, #000 calc(100% - 24px), ${fade.right ? "transparent" : "#000"})`,
              }
            : undefined
        }
        role="tablist"
      >
        {state.tabs.map((tab, index) => {
          const active = tab.id === state.activeId;
          const name = tab.title || t("Untitled tab");
          return (
            // biome-ignore lint/a11y/noStaticElementInteractions: the wrapper is the drag source and drop target; the tab button and the close button are the controls.
            <div
              data-tab-active={active ? "true" : undefined}
              className={cn(
                "group/tab relative flex h-8 w-auto min-w-[96px] max-w-[200px] shrink items-center rounded-t-lg border border-b-0 border-transparent text-[13px] leading-[1.35] transition-[width,background-color,border-color,color] md:h-[34px] md:rounded-[12px] md:border-b",
                // Figma 🧱 (casca): a tab is as wide as its mark and name, up to 200; they shrink to 96
                // before the strip scrolls, so many pages never push the rings off the right edge.
                // The tab on screen never shrinks: it keeps its whole name, up to 200 (casos extremos 4).
                active && "shrink-0",
                active
                  ? "border-(--ws-line) bg-(--app-topbar) text-(--ws-ink) md:border-(--border-default) md:bg-(--bg-canvas) md:shadow-[0_1px_1.5px_rgba(26,26,38,0.05)]"
                  : "text-(--ws-nav) hover:bg-(--ws-hover) hover:text-(--ws-ink) md:border-transparent",
                dragging === tab.id && "opacity-40",
              )}
              data-testid="tab"
              draggable
              key={tab.id}
              onAuxClick={(event) => {
                if (event.button !== 1) return;
                event.preventDefault();
                controller.close(tab.id);
              }}
              onDragEnd={finishDrag}
              onDragOver={(event) => {
                if (!dragging || dragging === tab.id) return;
                event.preventDefault();
                if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
                const box = event.currentTarget.getBoundingClientRect();
                setOver({
                  id: tab.id,
                  before: event.clientX < box.left + box.width / 2,
                });
              }}
              onDrop={(event) => {
                event.preventDefault();
                if (dragging && over) {
                  const at = state.tabs.findIndex((c) => c.id === over.id);
                  const beforeId = over.before
                    ? over.id
                    : (state.tabs[at + 1]?.id ?? null);
                  controller.move(dragging, beforeId);
                }
                finishDrag();
              }}
              onDragStart={(event) => {
                event.dataTransfer?.setData("text/plain", tab.id);
                if (event.dataTransfer)
                  event.dataTransfer.effectAllowed = "move";
                setDragging(tab.id);
              }}
              onMouseDown={(event) => {
                // A middle click closes: without this the browser starts its own scroll cursor.
                if (event.button === 1) event.preventDefault();
              }}
            >
              {over?.id === tab.id && dragging && dragging !== tab.id ? (
                <span
                  aria-hidden
                  className={cn(
                    "pointer-events-none absolute inset-y-1 z-10 w-0.5 rounded-full bg-primary",
                    over.before ? "-left-px" : "-right-px",
                  )}
                />
              ) : null}
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      aria-controls="app-main"
                      aria-selected={active}
                      className={cn(
                        "flex h-full min-w-0 flex-1 items-center gap-2 rounded-t-lg py-0.5 pl-2 text-left leading-[1.35] outline-none focus-visible:ring-2 focus-visible:ring-ring md:rounded-[12px]",
                        // Figma: 8 between the name and the 13 px close mark, 10 to the edge.
                        active ? "pr-[31px]" : "pr-2.5",
                      )}
                      data-testid="tab-button"
                      onClick={() => controller.go(tab.id)}
                      role="tab"
                      tabIndex={active ? 0 : -1}
                      type="button"
                    />
                  }
                >
                  <TabMark agents={agents} tab={tab} />
                  <span className="min-w-0 flex-1 truncate">{name}</span>
                </TooltipTrigger>
                <TooltipContent side="bottom">
                  {name}
                  {index < 8 ? ` · ${isMac ? "⌘" : "Ctrl+"}${index + 1}` : ""}
                </TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      aria-label={t("Close tab")}
                      className={cn(
                        /*
                         * 20x20 WAS A FINGER TARGET ON A TABLET (#378b, D12). The strip only draws at
                         * 900px and up, so this is a pointer or a large touch screen: it keeps its
                         * 20px look and gains a 24px box — the minimum the E2E asks for — with the
                         * glyph centred. `max-[899px]` never applies, the strip is not drawn there.
                         */
                        "absolute right-[4px] grid size-5 min-h-6 min-w-6 place-items-center rounded-md text-(--ws-icon) outline-none transition-opacity hover:bg-(--ws-hover) hover:text-(--ws-ink) focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-[13px]",
                        active
                          ? "opacity-100"
                          : "opacity-0 group-hover/tab:opacity-100",
                      )}
                      data-testid="tab-close"
                      onClick={() => controller.close(tab.id)}
                      type="button"
                    />
                  }
                >
                  <icons.action.close />
                </TooltipTrigger>
                <TooltipContent side="bottom">
                  {t("Close tab")} · {isMac ? "⌘W" : "Ctrl+W"}
                </TooltipContent>
              </Tooltip>
            </div>
          );
        })}
      </div>
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              aria-label={t("Open a new tab")}
              className="mb-1 grid size-6 shrink-0 place-items-center rounded-md text-(--ws-icon) outline-none transition-colors hover:bg-(--ws-hover) hover:text-(--ws-ink) focus-visible:ring-2 focus-visible:ring-ring md:mb-0 md:size-7 md:rounded-full [&_svg]:size-4"
              data-testid="tab-new"
              onClick={() => controller.open(HOME_HREF)}
              type="button"
            />
          }
        >
          <icons.action.new />
        </TooltipTrigger>
        <TooltipContent side="bottom">{t("Open a new tab")}</TooltipContent>
      </Tooltip>
      <span aria-hidden className="min-w-4 flex-1" />
      <div className="flex shrink-0 items-center">
        <HeaderQuotaRings top />
      </div>
    </div>
  );
}

/**
 * Wraps the frame: owns the tabs and offers "open in a new tab" to what is inside it. `strip` is
 * the bar itself, drawn by the frame above the page's header; `sidebarProps` go on the sidebar's
 * element so that Cmd/Ctrl+click and a middle click on one of its links open a new tab.
 */
export function useTabs(place: Place) {
  const wide = useTabsWide();
  const controller = useTabsController(place, wide);
  useTabKeys(controller);
  const open = controller?.open;
  const openRef = useRef(open);
  openRef.current = open;
  const openInNewTab = useMemo(
    () => (open ? (href: string) => openRef.current?.(href) : null),
    [open],
  );
  // Always drawn, with a single tab too (the CEO's choice, #307).
  const showStrip = controller !== null;

  const linkOf = (event: { target: EventTarget | null }): string | null => {
    const link = (event.target as HTMLElement | null)?.closest?.("a[href]");
    const target = link?.getAttribute("href") ?? null;
    return target?.startsWith("/") && !target.startsWith("//") ? target : null;
  };
  const sidebarProps = {
    onClickCapture: (event: React.MouseEvent) => {
      if (!openRef.current || event.button !== 0) return;
      if (!(isMac ? event.metaKey : event.ctrlKey)) return;
      const target = linkOf(event);
      if (!target) return;
      event.preventDefault();
      event.stopPropagation();
      openRef.current(target);
    },
    onAuxClickCapture: (event: React.MouseEvent) => {
      if (!openRef.current || event.button !== 1) return;
      const target = linkOf(event);
      if (!target) return;
      event.preventDefault();
      event.stopPropagation();
      openRef.current(target);
    },
  };

  return {
    openInNewTab,
    sidebarProps,
    stripWith: (leading?: ReactNode) =>
      showStrip && controller ? (
        <TabsStrip controller={controller} leading={leading} />
      ) : null,
  };
}

export function OpenInNewTabProvider({
  value,
  children,
}: {
  value: ((href: string) => void) | null;
  children: ReactNode;
}) {
  return (
    <OpenInNewTabContext.Provider value={value}>
      {children}
    </OpenInNewTabContext.Provider>
  );
}
