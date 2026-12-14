import { IconBell, IconHash, IconSearch, IconUsers } from "@tabler/icons-react";
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import {
  type LinkProps,
  useNavigate,
  useRouterState,
} from "@tanstack/react-router";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { AiAccountNotice } from "@/components/accounts/ai-account-notice";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { STATE_LABELS } from "@/components/agents/turno-face-art";
import { useWaitingHome } from "@/components/approvals/waiting";
import {
  BotsNavBadge,
  faceStateOf,
  waitingOnYou,
} from "@/components/bot-profile/attention";
import { useConversationMenu } from "@/components/channels/conversation-actions";
import { ConversationHeaderEnd } from "@/components/channels/conversation-header-slot";
import { CoworkerPersona } from "@/components/channels/coworker-persona";
import {
  GroupPeopleButton,
  GroupPeopleDialog,
} from "@/components/channels/group-people";
import { ComputerPane } from "@/components/computer/computer-pane";
import {
  OpenInNewTabProvider,
  useTabs,
  useTabsWide,
} from "@/components/frame/tabs-bar";
import { WaitingSidePanel } from "@/components/home/home-side-panels";
import { InstallHint } from "@/components/layout/install-hint";
import {
  PageTrail,
  TrailInBarContext,
  type TrailLevel,
  trailLevels,
  usePublishedTrail,
} from "@/components/layout/page-trail";
import {
  type PhonePrimaryAction,
  PhonePrimaryActionContext,
} from "@/components/layout/phone-primary-action";
import { UpdateBanner } from "@/components/layout/update-banner";
import { UpdateDot } from "@/components/layout/update-dot";
import { SearchDialog } from "@/components/search/app-search";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useIsMobile } from "@/hooks/use-mobile";
import i18n from "@/i18n";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { setBotPausedMutationOptions } from "@/lib/bot-lifecycle/mutations";
import {
  botAttentionQueryOptions,
  botLifecycleQueryOptions,
} from "@/lib/bot-lifecycle/queries";
import { conversationTitle } from "@/lib/channels/label";
import { lastPanelTab, searchForTab } from "@/lib/channels/panel-tab";
import {
  channelListQueryOptions,
  channelQueryOptions,
} from "@/lib/channels/queries";
import { useChannelEvents } from "@/lib/channels/use-channel-events";
import { useHotkey } from "@/lib/hotkeys/use-hotkey";
import { icons } from "@/lib/icons";
import { botName, type Place, usePlace } from "@/lib/place";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";
import { NavCollapseContext } from "./nav-collapse";
import { WorkspaceSidebar } from "./workspace-sidebar";

/**
 * The phone bar's bell with the pending count. It opens "Pendências" over the page (Figma 199:63380,
 * "aberta pelo sino"): the Home's "Esperando você" side panel, whole screen on a phone.
 */
function PhoneBell({ waitingCount }: { waitingCount: number }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const { entries } = useWaitingHome(undefined);
  const count = Math.max(waitingCount, entries.length);
  return (
    <>
      <button
        aria-expanded={open}
        aria-label={t("Pending")}
        className="relative flex h-[44px] w-[40px] shrink-0 items-center justify-center rounded-full text-(--text-default) outline-none transition-colors hover:bg-(--bg-hover) focus-visible:ring-2 focus-visible:ring-ring"
        data-testid="phone-bell"
        data-tour="bell"
        onClick={() => setOpen(true)}
        type="button"
      >
        <IconBell aria-hidden="true" className="size-[20px]" stroke={1.75} />
        {count > 0 ? (
          <span className="absolute top-[4px] left-[24px] flex items-center rounded-full bg-(--text-danger,#a23d35) px-[5px] py-px font-medium text-[11px] leading-[14px] tracking-[0.22px] text-white tabular-nums">
            {count > 99 ? "99+" : count}
          </span>
        ) : null}
      </button>
      <WaitingSidePanel
        entries={entries}
        onClose={() => setOpen(false)}
        open={open}
      />
    </>
  );
}

/**
 * Pause and resume for the one Bot the page is about. The app pauses each Bot on its own;
 * pauses each Bot on its own, so this is that Bot's switch and only appears where there is one.
 */
function PauseControl({
  botId,
  name,
  channelId,
  panel,
}: {
  botId: string;
  name: string;
  /** The conversation on screen, whose pin and delete share this menu. */
  channelId?: string;
  /**
   * The panel action, inside this menu on a phone (#487): the bar there has one "…" at the right,
   * not a row of separate buttons. Absent on a pointer screen, where the panel keeps its own button.
   */
  panel?: { open: boolean; onToggle: () => void };
}) {
  const lifecycle = useQuery(botLifecycleQueryOptions(botId));
  const setPaused = useMutation(setBotPausedMutationOptions(queryClient));
  const navigate = useNavigate();
  const channel = useQuery({
    ...channelQueryOptions(channelId ?? ""),
    enabled: channelId !== undefined,
  });
  /*
   * What the conversation is called comes from the roster, which is where the sidebar reads it: its
   * `summary`, its opening line until it is named, and only then the Bot's name. Reading `name` here
   * made the delete question ask about the Bot ("Delete Assistant?") for a conversation called
   * something else.
   */
  const roster = useInfiniteQuery(channelListQueryOptions());
  const listed = roster.data?.find((entry) => entry.id === channelId);
  const conversation = useConversationMenu({
    channelId: channelId ?? "",
    leave: () => navigate({ to: "/" }),
    name: channel.data?.name ?? name,
    /*
     * The conversation's own name, never the Bot's: the delete question asks about the right thing.
     * The channel read carries no title of its own (`AgentChannel`), so it comes from the roster,
     * which is where the sidebar reads it; a conversation with no roster entry yet has none.
     */
    title: listed ? conversationTitle(listed) : "",
  });
  if (!lifecycle.data) return null;
  const paused = lifecycle.data.paused;
  /*
   * Pausing stops everything the Bot does for the person, so it is not a one-click button beside
   * the everyday controls: it lives in the "More" menu with its consequence spelt out. A paused
   * Bot still says so in the bar, and Resume is the first thing its menu offers.
   */
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <button
            aria-label={i18n.t("More options for {{name}}", { name })}
            className="inline-flex h-8 items-center gap-[5px] rounded-md px-1.5 text-[12px] text-(--icon-ink) outline-none transition-colors hover:bg-(--app-hover) hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            title={i18n.t("More options")}
            type="button"
          />
        }
      >
        {paused ? (
          <span className="rounded-full bg-amber-500/15 px-2 py-0.5 font-medium text-amber-700 dark:text-amber-300">
            {i18n.t("Paused")}
          </span>
        ) : null}
        <icons.action.more className="size-[18px]" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64 p-1.5" side="bottom">
        {panel ? (
          <DropdownMenuItem onClick={panel.onToggle}>
            <icons.computer.panel />
            <span>
              {panel.open ? i18n.t("Hide panel") : i18n.t("Show panel")}
            </span>
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem
          disabled={setPaused.isPending}
          onClick={() => setPaused.mutate({ agentId: botId, paused: !paused })}
        >
          {paused ? <icons.action.resume /> : <icons.action.pause />}
          <span className="flex flex-col">
            <span>
              {paused
                ? i18n.t("Resume {{name}}", { name })
                : i18n.t("Pause {{name}}", { name })}
            </span>
            <span className="text-balance text-muted-foreground text-xs">
              {paused
                ? i18n.t("{{name}} goes back to work.", { name })
                : i18n.t("Nothing runs for you until you resume it.")}
            </span>
          </span>
        </DropdownMenuItem>
        {channelId ? conversation.items : null}
      </DropdownMenuContent>
      {channelId ? conversation.dialog : null}
    </DropdownMenu>
  );
}

/**
 * A Space's "…" at the end of its bar (Figma Espaços 1 and 5, 208:395900): rename, pin and delete,
 * the same three a one-agent conversation has in its own menu. On a phone, `children` puts the panel
 * and the people first, since the bar there has no room for their buttons.
 */
function SpaceMenu({
  channelId,
  name,
  title,
  children,
}: {
  channelId: string;
  name: string;
  title: string;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const conversation = useConversationMenu({
    channelId,
    leave: () => navigate({ to: "/" }),
    name: title || name,
    title,
  });
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <button
            aria-label={t("More options for {{name}}", { name })}
            className="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-(--icon-ink) outline-none transition-colors hover:bg-(--app-hover) hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            type="button"
          />
        }
      >
        <icons.action.more className="size-[18px]" />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        // With nothing above them, the three actions need no line over the first.
        className="w-64 p-1.5 [&>[data-slot=dropdown-menu-separator]:first-child]:hidden"
        side="bottom"
      >
        {children}
        {conversation.items}
      </DropdownMenuContent>
      {conversation.dialog}
    </DropdownMenu>
  );
}

/**
 * The button that brings the navigation back, drawn at the start of the tab strip (#361 r2). The
 * slot's width eases between 0 and the button's, so the tabs slide over rather than jump, and the
 * strip keeps its height: nothing below it moves. In OpenBot Desktop on macOS the window's buttons
 * end 81px in, so the slot is wider there and the button sits beside them (`data-desktop-titlebar`).
 */
function NavReopen({
  collapsed,
  onToggle,
}: {
  collapsed: boolean;
  onToggle: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div
      className={cn(
        "flex shrink-0 items-center justify-end self-center overflow-hidden transition-[width,opacity] duration-200 ease-out motion-reduce:transition-none",
        collapsed
          ? "w-9 opacity-100 in-data-[desktop-titlebar=overlay]:w-[112px]"
          : // Closed it is 0 wide; the strip's 4px gap would still count it (Figma: 4 to the tab).
            "w-0 opacity-0 md:-ml-1",
      )}
      data-slot="nav-reopen"
      data-state={collapsed ? "open" : "closed"}
    >
      {collapsed ? (
        <button
          aria-controls="app-sidebar-nav"
          aria-expanded={false}
          aria-label={t("Show navigation")}
          className="grid size-7 shrink-0 place-items-center rounded-md text-(--icon-ink) outline-none transition-colors hover:bg-(--app-hover) hover:text-(--icon-ink-active) focus-visible:ring-2 focus-visible:ring-ring [&_svg.app-icon]:size-[18px]"
          onClick={onToggle}
          type="button"
        >
          <icons.sidebar.expand />
        </button>
      ) : null}
    </div>
  );
}

/** A project's page and board draw the whole bar themselves, back button included. */
const OWN_BAR = /^\/projects\/[^/]+\/(pages|boards)\/[^/]+$/;

/**
 * A page whose own name is the whole trail. The two tab paths with a second segment are still
 * first-level pages; everything else deeper than one segment is a sub-page from the first paint,
 * even before its PageShell has published the trail ("Connections › Notion"). The top bar and the
 * phone's floating menu button both read this one answer: two lists had drifted, and an open
 * collection drew the menu twice, one over the other (CEO, 11/12).
 */
function isFirstLevelPage(cleanPath: string, place: Place): boolean {
  return (
    cleanPath === "/" ||
    cleanPath === "/tasks/board" ||
    cleanPath === "/knowledge/memory" ||
    cleanPath === "/knowledge/documents" ||
    // An open collection is still the Knowledge page with a row picked on its rail: the Figma
    // (163:377445, 188:331978) has no bar above it.
    cleanPath.startsWith("/knowledge/documents/") ||
    // A project's page and board draw their own trail (Figma 354:42635, 354:36345).
    OWN_BAR.test(cleanPath) ||
    // Settings and Admin draw their own trail in the page bar, beside the page's actions (#338).
    cleanPath.startsWith("/settings") ||
    cleanPath.startsWith("/admin") ||
    (!place.crumb &&
      !place.detail &&
      cleanPath.split("/").filter(Boolean).length <= 1)
  );
}

/**
 * The phone bar's sidebar mark, drawn on a 20 px grid. The 24 px icon scaled to 20 put its edges
 * and its inner line on fractions of a pixel, and on a 1x screen they blurred into three bars
 * (CEO, 11/12).
 */
function PhoneMenuMark() {
  return (
    <svg
      aria-hidden="true"
      className="size-[20px]"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth={1.5}
      viewBox="0 0 20 20"
    >
      <rect height="12.5" rx="2.25" width="14.5" x="2.75" y="3.75" />
      <path d="M7.75 3.75v12.5" />
    </svg>
  );
}

function Topbar({
  place,
  navCollapsed,
  onToggleNav,
  onOpenMobileMenu,
  onOpenSearch,
  mobileOpen,
  computerOpen,
  onToggleComputer,
  phoneAction,
}: {
  place: Place;
  navCollapsed: boolean;
  onToggleNav: () => void;
  onOpenMobileMenu: () => void;
  onOpenSearch: () => void;
  mobileOpen: boolean;
  computerOpen: boolean;
  onToggleComputer: () => void;
  phoneAction: PhonePrimaryAction | null;
}) {
  const { t } = useTranslation();
  const isMobile = useIsMobile();
  const [groupPeopleOpen, setGroupPeopleOpen] = useState(false);
  const tabsWide = useTabsWide();
  const agents = useQuery(agentListQueryOptions());
  const channels = useInfiniteQuery(channelListQueryOptions());
  const attention = useQuery(botAttentionQueryOptions());
  const name = botName(agents.data, place.botId);
  const bot = agents.data?.find((agent) => agent.id === place.botId);
  /*
   * In a conversation the face belongs beside its name: The frame's one bar is the conversation's
   * header, so this is where the person sees who they are talking to and what it is doing.
   */
  const inConversation = place.section === "chat" && place.botId !== undefined;
  const conversation = inConversation
    ? (channels.data ?? []).find(
        (channel) =>
          channel.agentIds.length === 1 && channel.agentIds[0] === place.botId,
      )
    : undefined;
  const working =
    (conversation?.busy ?? false) || (conversation?.work?.length ?? 0) > 0;
  const attentionFor = (attention.data ?? []).find(
    (entry) => entry.agentId === place.botId,
  );
  const faceState = faceStateOf(attentionFor, working);
  const phoneConversation = isMobile && inConversation;
  const groupConversation =
    place.section === "chat" && !place.botId ? place.channelId : undefined;
  const groupChannel = groupConversation
    ? (channels.data ?? []).find((channel) => channel.id === groupConversation)
    : undefined;
  // A sub-page that names its parent shows "Parent › Page"; the paths that already carry a trail keep it.
  const published = usePublishedTrail();
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  /*
   * #333: a first-level page has nothing to say above it. The tab strip already names it, so the
   * bar goes away on a desktop window; a phone has no tab strip, and there it stays as the app's
   * only top bar. A sub-page keeps the bar with its trail, and so does a conversation, whose
   * model, panel and pause controls live in it.
   */
  /*
   * A page whose own name is the whole trail. The two tab paths with a second segment are still
   * first-level pages; everything else deeper than one segment is a sub-page from the first paint,
   * even before its PageShell has published the trail ("Connections › Notion").
   */
  const cleanPath = pathname.replace(/\/+$/, "") || "/";
  const firstLevel = isFirstLevelPage(cleanPath, place);
  const crumbTo =
    place.section === "projects"
      ? "/projects"
      : place.section === "routines"
        ? "/routines"
        : "/bots";
  const face = inConversation ? (
    <span className="shrink-0">
      <AbstractAvatar
        imageUrl={bot?.avatarImageUrl}
        name={bot?.name ?? place.label}
        seed={bot?.avatarSeed ?? String(place.botId)}
        size={24}
        state={faceState}
      />
    </span>
  ) : undefined;
  /*
   * ONE trail format everywhere, "Agentes › Assistente › Acesso": the sub-page's own parent when it
   * names one, otherwise the section the route sits in.
   */
  let levels: TrailLevel[];
  /*
   * #263: the ready-made agent's page publishes "Agentes prontos › <agent>" with `?tab=ready`, but
   * the route also carries a static "Agentes" crumb. The static trail wins below, and its link has
   * no search, so the trail went to the default Bots tab. On that page the published trail is the
   * one that knows where the person came from; everywhere else the longer static trail stays.
   */
  const readyAgentPage =
    typeof window !== "undefined" &&
    window.location.pathname.startsWith("/bots/ready/");
  if (published && (readyAgentPage || (!place.crumb && !place.detail))) {
    levels = trailLevels(published);
  } else {
    levels = [];
    if (place.crumb) {
      levels.push({ label: place.crumb, linkProps: { to: crumbTo } });
    }
    levels.push({
      label: place.label,
      leading: face,
      testId: "app-crumb",
      linkProps:
        place.detail && place.botId
          ? ({ to: `/bots/${place.botId}` } as LinkProps)
          : undefined,
    });
    if (place.detail) levels.push({ label: place.detail });
  }
  // A project names itself and its parent in its own header (Figma 350:41591).
  const inProject = /^\/projects\/[^/]+$/.test(cleanPath);
  if (OWN_BAR.test(cleanPath)) return null;
  if ((firstLevel || inProject) && tabsWide) {
    /*
     * No bar here, open or closed (#361 r2). The sidebar's way back lives in the tab strip
     * (`NavReopen`), whose height does not change, so the page does not move when the navigation
     * closes; a second row of 52px used to appear for that one button and push the page down.
     */
    return null;
  }

  /*
   * Mobile first-level header (Figma 200:327737, 143:41169, 200:108788, 157:345055, 200:333605,
   * 209:441522): layout-sidebar trigger + bold 22px title (omitted on `/` where "Conversas" sits
   * below) on the left; search, bell with pending count, and circular 44px primary "+" on the right.
   */
  if (isMobile && firstLevel && !phoneConversation && !groupConversation) {
    const waitingCount = (attention.data ?? []).reduce(
      (total, entry) => total + waitingOnYou(entry),
      0,
    );
    return (
      <header
        className="flex h-[56px] shrink-0 items-center gap-[4px] bg-(--bg-canvas) px-[16px] pt-[4px] pb-[8px]"
        data-app-chrome
        data-desktop-drag="deep"
        data-phone-solid={cleanPath === "/" ? "yes" : undefined}
        data-slot="phone-bar"
      >
        <button
          aria-expanded={mobileOpen}
          aria-label={i18n.t("Open navigation")}
          className="relative flex size-[40px] shrink-0 items-center justify-center rounded-full text-(--text-strong) outline-none transition-colors hover:bg-(--bg-hover) focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-[20px]"
          data-app-chrome
          data-slot="phone-menu"
          data-tour="menu"
          onClick={onOpenMobileMenu}
          type="button"
        >
          <PhoneMenuMark />
          <UpdateDot className="absolute right-1 bottom-1 ring-2 ring-(--bg-canvas)" />
        </button>
        {cleanPath !== "/" ? (
          <span className="ml-1 min-w-0 truncate font-bold text-[22px] leading-tight tracking-[-0.44px] text-(--text-strong)">
            {place.label}
          </span>
        ) : null}
        <div className="min-w-0 flex-1" />
        <button
          aria-label={t("Search")}
          className="flex h-[44px] w-[40px] shrink-0 items-center justify-center rounded-full text-(--text-default) outline-none transition-colors hover:bg-(--bg-hover) focus-visible:ring-2 focus-visible:ring-ring"
          onClick={onOpenSearch}
          type="button"
        >
          <IconSearch
            aria-hidden="true"
            className="size-[20px]"
            stroke={1.75}
          />
        </button>
        <PhoneBell waitingCount={waitingCount} />
        {phoneAction ? (
          <button
            aria-label={phoneAction.label}
            className="ml-0.5 flex size-[44px] shrink-0 items-center justify-center rounded-full bg-(--action-primary,#242424) text-(--action-on-primary,white) outline-none transition-colors hover:bg-(--action-primary-hover) focus-visible:ring-2 focus-visible:ring-(--border-focus)"
            data-slot="phone-primary-action"
            data-tour="new"
            onClick={phoneAction.onClick}
            type="button"
          >
            <icons.action.new size={20} />
          </button>
        ) : null}
      </header>
    );
  }

  return (
    /*
     * The bar is the window's title bar in OpenBot Desktop on macOS: a press anywhere on it but a
     * button moves the window (`data-desktop-drag`, read by the desktop on macOS only).
     */
    <header
      data-desktop-drag="deep"
      data-app-chrome
      data-phone-conversation={place.channelId ? "yes" : undefined}
      data-phone-parent={published ? "yes" : "no"}
      data-phone-solid={cleanPath === "/" ? "yes" : undefined}
      data-slot="phone-bar"
      className={cn(
        "flex h-[52px] shrink-0 items-center gap-4 border-b border-(--app-line) bg-(--app-topbar) px-[22px] max-md:pr-[15px] max-md:pl-14",
        /*
         * In OpenBot Desktop on macOS the window's buttons sit over the page's top-left corner,
         * ending 81px in (`data-desktop-titlebar`, macOS only). With the sidebar hidden the bar
         * starts beside the 48px rail, so its first control moves to 88px in; on a narrow window
         * the menu button moves there, and the bar starts after it.
         */
        "max-md:in-data-[desktop-titlebar=overlay]:pl-[136px]",
        navCollapsed && "md:in-data-[desktop-titlebar=overlay]:pl-10",
      )}
    >
      {/*
       * The sidebar's own collapse button is in its header (UI-V2, #300); the bar draws the one that
       * brings it back, and only while it is away.
       */}
      {navCollapsed ? (
        <button
          aria-controls="app-sidebar-nav"
          aria-expanded={!navCollapsed}
          aria-label={
            navCollapsed ? t("Show navigation") : t("Hide navigation")
          }
          className="grid size-10 shrink-0 place-items-center rounded-lg text-(--icon-ink) outline-none transition-colors hover:bg-(--app-hover) hover:text-(--icon-ink-active) focus-visible:ring-2 focus-visible:ring-ring max-md:hidden [&_svg.app-icon]:size-[18px]"
          onClick={onToggleNav}
          type="button"
        >
          {navCollapsed ? <icons.sidebar.expand /> : <icons.sidebar.collapse />}
        </button>
      ) : null}
      {groupConversation && isMobile ? (
        /* Figma Espaços 6 (209:435047): "#", the Space's name, and the faces on the right. */
        <div
          className="flex min-w-0 flex-1 items-center gap-[10px]"
          data-testid="space-title"
        >
          <span
            aria-hidden
            className="flex size-[28px] shrink-0 items-center justify-center rounded-[8px] bg-(--bg-muted) text-(--text-default)"
          >
            <IconHash className="size-[15px]" stroke={1.75} />
          </span>
          <span className="min-w-0 truncate font-semibold text-(--text-strong) text-[15px]">
            {groupChannel?.name ?? place.label}
          </span>
        </div>
      ) : groupConversation ? (
        /*
         * A SPACE NAMES ITSELF (Figma Espaços 1, 208:395881): "#" in a quiet square, the Space's name
         * and what it is for, in place of the "Agents › Conversation" trail.
         */
        <div
          className="flex min-w-0 flex-1 items-center gap-[10px]"
          data-testid="space-title"
        >
          <span
            aria-hidden
            className="flex size-[28px] shrink-0 items-center justify-center rounded-[8px] bg-(--bg-muted) text-(--text-default)"
          >
            <IconHash className="size-[15px]" stroke={1.75} />
          </span>
          <span className="min-w-0 shrink-0 truncate font-semibold text-(--text-strong) text-[14px]">
            {groupChannel?.name ?? place.label}
          </span>
          {groupChannel?.summary ? (
            <span className="min-w-0 truncate text-(--text-muted) text-[13px]">
              {groupChannel.summary}
            </span>
          ) : null}
        </div>
      ) : phoneConversation ? (
        <div className="flex min-w-0 flex-1 items-center gap-[7px]">
          {face}
          <div className="flex min-w-0 flex-col">
            <span className="min-w-0 truncate font-semibold text-sm tracking-tight">
              {place.label}
            </span>
            <ConversationHeaderEnd
              className="flex min-w-0 max-w-full items-center empty:hidden [&_[data-slot=conversation-model]]:relative [&_[data-slot=conversation-model]]:h-5 [&_[data-slot=conversation-model]]:max-w-full [&_[data-slot=conversation-model]]:gap-1 [&_[data-slot=conversation-model]]:px-0 [&_[data-slot=conversation-model]]:font-normal [&_[data-slot=conversation-model]]:text-muted-foreground [&_[data-slot=conversation-model]]:text-xs [&_[data-slot=conversation-model]]:after:absolute [&_[data-slot=conversation-model]]:after:-inset-3 [&_[data-slot=conversation-model]]:after:content-['']"
              priority={1}
            />
            {faceState === "idle" ? null : (
              <span className="sr-only">{t(STATE_LABELS[faceState])}</span>
            )}
          </div>
        </div>
      ) : (
        <PageTrail
          after={
            inConversation && faceState !== "idle" ? (
              <span className="sr-only">{t(STATE_LABELS[faceState])}</span>
            ) : null
          }
          className="min-w-0 flex-1 gap-[13px] text-(length:--app-text-row) text-(--app-crumb) max-md:gap-[7px] hover:[&_a]:text-(--app-crumb-ink) [&_strong]:text-(--app-crumb-ink)"
          levels={levels}
          phone={inConversation ? "current" : "parent"}
        />
      )}
      {/*
       * ONE BAR. A conversation used to stack this bar, its own header row and a floating model
       * button. Its controls now live here, in reading order: the conversation's model, the panel
       * and a "More" menu with pause (CEO, 15/11; on 13/11 the model was last, and it was never to
       * be beside Send or over the thread). This bar replaces the page's own header, so it
       * publishes the place the model goes with a higher priority.
       */}
      <div className="flex min-w-0 shrink items-center gap-1.5 max-md:gap-1">
        {/*
         * Reading order, left to right (CEO, 15/11): the conversation's model, then the panel, then
         * "More". The model leads because it is what changes how the next answer comes, and the two
         * buttons that follow it are about the page around the conversation.
         */}
        {/*
         * THE MODEL GIVES WAY FIRST (#151). It sits at the start of the right group and is the one
         * thing there that may shrink; the two icon buttons keep their size. Given a fixed
         * `shrink-0` slot the model kept its full width on a phone and squeezed the conversation's
         * own name down to a letter.
         */}
        {phoneConversation ? null : (
          <ConversationHeaderEnd
            className="flex min-w-0 shrink items-center empty:hidden"
            priority={1}
          />
        )}
        {/*
         * UI-POLISH: the panel belongs to every conversation, not only one that already has a
         * history. It used to appear with `ownsWatch` alone, which `place.ts` gives `/channel/<id>`
         * — so a new chat (`/channel/new`) and a group (`/group/<id>`) had no way to open it. With
         * no content yet it opens on the pane's own empty state.
         *
         * The icon says what it is, and a tip says it in words: the word "Panel" beside it took the
         * room of a button's worth of bar on a phone and said nothing the icon did not.
         */}
        {groupConversation && !isMobile ? (
          <GroupPeopleButton channelId={groupConversation} />
        ) : null}
        {!isMobile && (place.ownsWatch || place.section === "chat") ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  aria-expanded={computerOpen}
                  aria-label={computerOpen ? t("Hide panel") : t("Show panel")}
                  className={cn(
                    "inline-flex size-8 items-center justify-center rounded-md text-(--icon-ink) outline-none transition-colors hover:bg-(--app-hover) hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-[18px]",
                    computerOpen && "bg-(--app-tab) text-foreground",
                  )}
                  data-testid="app-panel-toggle"
                  onClick={onToggleComputer}
                  type="button"
                />
              }
            >
              <icons.computer.panel />
            </TooltipTrigger>
            <TooltipContent side="bottom">
              {computerOpen ? t("Hide panel") : t("Show panel")}
            </TooltipContent>
          </Tooltip>
        ) : null}

        {groupConversation ? (
          <>
            {isMobile ? (
              <GroupPeopleButton channelId={groupConversation} />
            ) : null}
            <SpaceMenu
              channelId={groupConversation}
              key={groupConversation}
              name={groupChannel?.name ?? place.label}
              title={groupChannel ? conversationTitle(groupChannel) : ""}
            >
              {isMobile ? (
                <>
                  <DropdownMenuItem onClick={onToggleComputer}>
                    <icons.computer.panel />
                    <span>
                      {computerOpen ? t("Hide panel") : t("Show panel")}
                    </span>
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => setGroupPeopleOpen(true)}>
                    <IconUsers aria-hidden className="size-4" />
                    <span>{t("People")}</span>
                  </DropdownMenuItem>
                </>
              ) : null}
            </SpaceMenu>
            {isMobile ? (
              <GroupPeopleDialog
                channelId={groupConversation}
                onOpenChange={setGroupPeopleOpen}
                open={groupPeopleOpen}
              />
            ) : null}
          </>
        ) : null}
        {place.botId && name ? (
          <PauseControl
            botId={place.botId}
            channelId={place.ownsWatch ? place.channelId : undefined}
            name={name}
            panel={
              phoneConversation
                ? { open: computerOpen, onToggle: onToggleComputer }
                : undefined
            }
          />
        ) : null}
      </div>
      {phoneAction ? (
        <button
          aria-label={phoneAction.label}
          className="ml-2 grid size-8 shrink-0 place-items-center rounded-md bg-(--action-primary) text-(--action-on-primary) outline-none transition-colors hover:bg-(--action-primary-hover) focus-visible:ring-2 focus-visible:ring-(--border-focus)"
          data-slot="phone-primary-action"
          onClick={phoneAction.onClick}
          type="button"
        >
          <icons.action.new size={16} />
        </button>
      ) : null}
    </header>
  );
}

/**
 * The frame around every page: the icon rail, the agents sidebar, a top bar with
 * breadcrumbs and the computer toggle, and the computer pane on the right. The page itself, chat
 * included, is OpenBot's own and renders as `children`.
 */
export function AppFrame({ children }: { children: ReactNode }) {
  // One socket for the app, opened where the roster is kept live, as OpenBot's own sidebar does.
  useChannelEvents();
  const place = usePlace();
  const navigate = useNavigate();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [navCollapsed, setNavCollapsed] = useState(false);
  const navCollapse = useMemo(
    () => ({ collapsed: navCollapsed, setCollapsed: setNavCollapsed }),
    [navCollapsed],
  );
  const [paneOpen, setPaneOpen] = useState(false);
  /*
   * The side panel eases its width (#361), so its content stays mounted for the length of the close
   * (200ms) and goes once the edge has arrived.
   */
  const [paneMounted, setPaneMounted] = useState(false);
  useEffect(() => {
    if (paneOpen) {
      setPaneMounted(true);
      return;
    }
    const timer = window.setTimeout(() => setPaneMounted(false), 200);
    return () => window.clearTimeout(timer);
  }, [paneOpen]);
  // The page's one primary, drawn as a 32px plus on the phone's 52px top bar (Design System v1.1).
  const [phonePrimary, setPhonePrimary] = useState<PhonePrimaryAction | null>(
    null,
  );
  const phoneSlot = useMemo(
    () => ({ action: phonePrimary, setAction: setPhonePrimary }),
    [phonePrimary],
  );
  // The search window, from the bar in the second column or from the keyboard (⌘K / Ctrl+K).
  const [searchOpen, setSearchOpen] = useState(false);
  useHotkey("search", () => setSearchOpen((open) => !open));
  const href = useRouterState({ select: (state) => state.location.href });
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  // Tabs on top, from 900px wide up (#307).
  const tabs = useTabs(place);

  // OpenBot's own breakpoint, so the drawer and OpenBot's pages agree about what a phone is.
  const isMobile = useIsMobile();

  // A page chosen from the drawer replaces it, as tapping a row in the drawer does.
  // biome-ignore lint/correctness/useExhaustiveDependencies: closing on every navigation is the point.
  useEffect(() => {
    setMobileOpen(false);
  }, [href]);

  /** New chat is with the Bot on screen when there is one. */
  const newChat: LinkProps =
    place.section === "chat" && place.botId
      ? { to: "/channel/new", search: { agent: place.botId } }
      : { to: "/channel/new" };

  /*
   * A conversation draws OpenBot's own Computer pane, opened by its `?watch` flag, and opens it by
   * itself when the Bot starts using the browser. The toggle drives that pane there rather than
   * opening a second screen beside it; everywhere else it opens the frame's own.
   */
  const computerOpen = place.ownsWatch ? place.watching : paneOpen;
  const toggleComputer = () => {
    if (!place.ownsWatch) {
      setPaneOpen((open) => !open);
      return;
    }
    // One button for the whole panel: it comes back to the tab the person used last.
    void navigate({
      to: ".",
      search: (previous: Record<string, unknown>) => ({
        ...previous,
        ...searchForTab(place.watching ? null : lastPanelTab()),
      }),
    });
  };

  return (
    <OpenInNewTabProvider value={tabs.openInNewTab}>
      {/* Square and edge to edge: this is the window itself, and full screen has no corners to round. */}
      <div
        className="flex h-svh overflow-hidden bg-background text-foreground md:bg-(--bg-sidebar)"
        data-app-frame
      >
        {isMobile ? (
          <>
            {/* On conversations and sub-pages where the Figma first-level mobile bar is not active, keep the drawer trigger accessible. */}
            {!isFirstLevelPage(pathname.replace(/\/+$/, "") || "/", place) ? (
              <button
                aria-expanded={mobileOpen}
                aria-label={i18n.t("Open navigation")}
                className="fixed top-2 left-2.5 z-20 grid size-9 place-items-center rounded-lg text-(--app-menu-ink) outline-none focus-visible:ring-2 focus-visible:ring-ring in-data-[desktop-titlebar=overlay]:left-[88px] [&_svg]:size-[20px]"
                data-app-chrome
                data-slot="phone-menu"
                data-tour="menu"
                onClick={() => setMobileOpen(true)}
                type="button"
              >
                <PhoneMenuMark />
                <span className="pointer-events-none absolute top-0.5 right-0.5 flex">
                  <BotsNavBadge overlay />
                </span>
                <UpdateDot className="absolute right-1 bottom-1 ring-2 ring-(--app-menu-bg,var(--background))" />
              </button>
            ) : null}
            {/* OpenBot's own sheet: it traps focus, closes on Escape and on the scrim. */}
            <Sheet onOpenChange={setMobileOpen} open={mobileOpen}>
              <SheetContent
                className="w-[252px] max-w-[85vw] gap-0 border-(--ws-line) bg-(--ws-sidebar) p-0 text-foreground"
                data-app-chrome
                showCloseButton={false}
                side="left"
              >
                <SheetTitle className="sr-only">Navigation</SheetTitle>
                {/* The phone's drawer is the desktop sidebar: the same places, spaces, agents and people. */}
                <WorkspaceSidebar
                  newChat={newChat}
                  onCollapse={() => setMobileOpen(false)}
                  onNavigate={() => setMobileOpen(false)}
                  onSearch={() => {
                    setMobileOpen(false);
                    setSearchOpen(true);
                  }}
                  place={place}
                />
              </SheetContent>
            </Sheet>
          </>
        ) : (
          <aside
            aria-label={i18n.t("Sidebar")}
            /*
             * The width eases between 216 and 0 (#361). The content keeps its own 216 so it does not
             * reflow while the edge moves; `inert` takes a closed sidebar out of the tab order and
             * the reading order, which `hidden` used to do.
             */
            className={cn(
              "shrink-0 overflow-hidden bg-(--bg-sidebar) transition-[width] duration-200 ease-out motion-reduce:transition-none",
              navCollapsed ? "w-0" : "w-[248px] border-r-0",
            )}
            data-app-chrome
            data-state={navCollapsed ? "closed" : "open"}
            id="app-sidebar-nav"
            inert={navCollapsed}
            {...tabs.sidebarProps}
          >
            <div className="h-full w-[248px]">
              <WorkspaceSidebar
                newChat={newChat}
                onCollapse={() => setNavCollapsed(true)}
                onNavigate={() => setMobileOpen(false)}
                onSearch={() => setSearchOpen(true)}
                place={place}
              />
            </div>
          </aside>
        )}
        <div className="flex min-w-0 flex-1 flex-col md:pb-2 md:pr-2">
          {tabs.stripWith(
            <NavReopen
              collapsed={navCollapsed}
              onToggle={() => setNavCollapsed((collapsed) => !collapsed)}
            />,
          )}
          <UpdateBanner />
          <InstallHint />
          <div className="relative flex min-h-0 flex-1 md:gap-2">
            <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden md:rounded-[12px] md:border md:border-(--border-default) md:bg-(--bg-canvas) md:shadow-[0_1px_3px_rgba(26,26,38,0.05)]">
              <Topbar
                computerOpen={computerOpen}
                mobileOpen={mobileOpen}
                navCollapsed={navCollapsed}
                onOpenMobileMenu={() => setMobileOpen(true)}
                onOpenSearch={() => setSearchOpen(true)}
                onToggleComputer={toggleComputer}
                onToggleNav={() => setNavCollapsed((collapsed) => !collapsed)}
                phoneAction={phonePrimary}
                place={place}
              />
              <main
                className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
                data-page
                id="app-page"
              >
                {pathname.replace(/\/+$/, "") === "/settings/ai" ? null : (
                  <AiAccountNotice variant="banner" />
                )}
                <TrailInBarContext.Provider value>
                  <PhonePrimaryActionContext.Provider value={phoneSlot}>
                    <NavCollapseContext.Provider value={navCollapse}>
                      {children}
                    </NavCollapseContext.Provider>
                  </PhonePrimaryActionContext.Provider>
                </TrailInBarContext.Provider>
                {place.coworkerHome && place.botId ? (
                  <CoworkerPersona botId={place.botId} />
                ) : null}
              </main>
            </div>
            {paneMounted && !place.ownsWatch ? (
              <div
                data-app-chrome
                data-state={paneOpen ? "open" : "closed"}
                inert={!paneOpen}
                className={cn(
                  "shrink-0 overflow-hidden border-l border-border md:rounded-[12px] md:border md:border-(--border-default) md:border-l md:bg-(--bg-canvas) min-[1101px]:transition-[width] min-[1101px]:duration-200 min-[1101px]:ease-out motion-reduce:transition-none max-[1100px]:fixed max-[1100px]:top-16 max-[1100px]:right-0 max-[1100px]:bottom-0 max-[1100px]:z-[15] max-[1100px]:w-[min(440px,100vw)] max-[1100px]:shadow-lg max-sm:inset-0 max-sm:z-50 max-sm:w-full max-sm:border-0 max-sm:shadow-none",
                  paneOpen ? "w-[440px]" : "w-0 max-[1100px]:hidden",
                )}
              >
                <div className="h-full w-[440px] max-[1100px]:w-full">
                  <ComputerPane
                    defaultBotId={place.botId}
                    onClose={() => setPaneOpen(false)}
                  />
                </div>
              </div>
            ) : null}
          </div>
        </div>
        <SearchDialog onOpenChange={setSearchOpen} open={searchOpen} />
      </div>
    </OpenInNewTabProvider>
  );
}
