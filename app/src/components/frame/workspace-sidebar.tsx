import { IconChevronDown, IconChevronUp } from "@tabler/icons-react";
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { Link, type LinkProps, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useWaitingHome } from "@/components/approvals/waiting";
import { BotsNavBadge, waitingOnYou } from "@/components/bot-profile/attention";
import { NavigationTarget } from "@/components/edition/team-features-dialog";
import { CreateMenu } from "@/components/frame/create-menu";
import { ServersMenu } from "@/components/frame/servers-menu";
import { BotsSection, initialsOf } from "@/components/frame/sidebar-nav";
import { WsLabel, wsIconButton } from "@/components/frame/workspace-parts";
import { WaitingSidePanel } from "@/components/home/home-side-panels";
import { OpenBotVersion } from "@/components/layout/openbot-version";
import { ProjectsNav } from "@/components/projects/projects-nav";
import { useOptionalTheme } from "@/components/theme-provider";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Icon } from "@/components/ui/icon";
import { SegmentedControl } from "@/components/ui/segmented-control";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import i18n from "@/i18n";
import { useAccountLabel } from "@/lib/auth/account";
import { useAccountAction } from "@/lib/auth/account-action";
import { useLocalEvaluation } from "@/lib/auth/local";
import { signOutMutationOptions } from "@/lib/auth/mutations";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { useSignOutOffered } from "@/lib/auth/sign-out-offered";
import { boardQueryOptions } from "@/lib/board/queries";
import { botAttentionQueryOptions } from "@/lib/bot-lifecycle/queries";
import { markAllChannelsReadMutationOptions } from "@/lib/channels/mutations";
import {
  type ChannelSummary,
  channelListQueryOptions,
} from "@/lib/channels/queries";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { useAppUpdateAvailable } from "@/lib/desktop/app-update";
import { appConfig } from "@/lib/generated/application-config";
import {
  COMPACT_NAV_HOTKEY,
  formatHotkey,
  getHotkey,
  isMacPlatform,
  matchesHotkey,
} from "@/lib/hotkeys/hotkeys";
import { icons } from "@/lib/icons";
import {
  compactNavigation,
  useCompactNavigation,
} from "@/lib/layout/compact-navigation";
import { isNavigationLink, useNavigationItems } from "@/lib/navigation";
import { type Person, peopleListQueryOptions } from "@/lib/people/queries";
import type { Place } from "@/lib/place";
import { agoLabel } from "@/lib/relative-time";
import { type Surface, workspaceSurfaces } from "@/lib/surfaces";
import { cn } from "@/lib/utils";
import { openingOf } from "@/lib/voice/cut";
import { queryClient } from "@/query-client";

/*
 * UI-V2 (#300): the single workspace sidebar, drawn from the CEO's reference
 * (ui-v2-referencia-ceo.png). It replaces the 48px icon rail and the second column on
 * a desktop window; the phone keeps its drawer. Every measure is in `notas.md` of the delivery and
 * every colour is a `--ws-*` token in `skin.css`.
 *
 * What it keeps from before, so a destination or a feature does not disappear with the rail:
 *  - the list of agents with its sections, dragging and menus (`BotsSection`, `look="workspace"`);
 *  - the projects list (`ProjectsNav`), opened by the chevron of the Projects row;
 *  - the "waiting on you" count (`BotsNavBadge`), the usage rings, the update dot, the sign-out,
 *    and the pages the reference has no row for (Skills, All agents, team features), in the menu of
 *    the person at the foot.
 */

/** Design System v1.1, §1; #692: 248px, ten of padding on each side, rows of 32. */
export const WORKSPACE_SIDEBAR_WIDTH = 248;

/*
 * #692 etapa 2, the reference's place row: 32px tall, a 10px radius, 10px of padding and of gap,
 * a 16px glyph and 13.5px of text. It is the one row the navigation draws in both looks.
 */
const rowBase =
  "flex h-[34px] w-full min-w-0 items-center gap-[10px] rounded-[10px] px-[10px] text-left text-[13.5px] leading-[1.25] font-medium text-(--text-default) outline-none transition-colors hover:bg-(--bg-hover) hover:text-(--text-strong) focus-visible:ring-2 focus-visible:ring-(--border-focus) [&_svg.app-icon]:size-4 [&_svg.app-icon]:shrink-0 [&_svg.app-icon]:text-(--icon-default)";
const rowActive =
  "bg-(--bg-selected) text-(--text-strong) [&_svg.app-icon]:text-(--icon-active)";

/** A control the reference draws that has nothing behind it yet: said so, not hidden. */
function Soon({
  children,
  className,
  label,
}: {
  children: ReactNode;
  className?: string;
  label: string;
}) {
  const { t } = useTranslation();
  /*
   * A CONTROL WITH NOTHING BEHIND IT DOES NOT REACT (#376, D13). It used to take the row's own
   * classes, hover included, so the pointer lit it like a button that works and the press did
   * nothing. A real `disabled` button is the direct answer: no hover background, no pointer cursor,
   * no click, and the tooltip on the wrapper still says why.
   */
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span className={cn("inline-flex", className)}>
            <button
              aria-label={`${label} · ${t("Coming soon")}`}
              className="inline-flex cursor-default items-center gap-2.5 bg-transparent p-0 opacity-45 disabled:opacity-45"
              data-soon=""
              disabled
              type="button"
            >
              {children}
            </button>
          </span>
        }
      />
      <TooltipContent side="right">{t("Coming soon")}</TooltipContent>
    </Tooltip>
  );
}

/**
 * The bell (Figma Início v2, "Botão · Avisos" 198:61738): a 28 round button with the 7 red dot when
 * something waits on the person. It opens the Home's "Esperando você" side panel (frame 7), the
 * same list the phone's bell opens (frame 10), so a request is decided from wherever the person is.
 * The `BotsNavBadge` stays mounted, hidden, for the browser notices it keeps running.
 */
function NotificationsBell({ onNavigate }: { onNavigate: () => void }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const attention = useQuery(botAttentionQueryOptions());
  const { entries } = useWaitingHome(undefined);
  const bots = attention.data ?? [];
  const waiting =
    entries.length > 0 ||
    bots.reduce((total, bot) => total + waitingOnYou(bot), 0) > 0;
  return (
    <>
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              aria-expanded={open}
              aria-label={t("Notifications")}
              className={cn(wsIconButton, "relative")}
              data-testid="ws-notifications"
              data-tour="bell"
              onClick={() => {
                onNavigate();
                setOpen(true);
              }}
              type="button"
            />
          }
        >
          <icons.workspace.notifications size={16} />
          {waiting ? (
            <span
              aria-hidden
              className="pointer-events-none absolute top-[5px] left-[17px] size-[7px] rounded-full bg-(--ws-badge)"
              data-testid="ws-bell-dot"
            />
          ) : null}
          <span hidden>
            <BotsNavBadge />
          </span>
        </TooltipTrigger>
        <TooltipContent side="bottom">{t("Notifications")}</TooltipContent>
      </Tooltip>
      <WaitingSidePanel
        entries={entries}
        onClose={() => setOpen(false)}
        open={open}
      />
    </>
  );
}

/**
 * The strip at the top of the sidebar: 28px tall, with "Recolher barra" in it. No window buttons are
 * drawn here (CEO, 13/12): the desktop app for macOS has the system's own, over this strip, and the
 * 74px padding keeps their room there. In a browser and on Windows the window draws its own.
 */
function WindowTop({ onCollapse }: { onCollapse: () => void }) {
  const { t } = useTranslation();
  return (
    <div
      className="flex h-7 shrink-0 items-center gap-2 px-1.5 in-data-[desktop-titlebar=overlay]:pl-[74px]"
      data-testid="ws-window-top"
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              aria-controls="app-sidebar-nav"
              aria-expanded
              aria-label={t("Hide navigation")}
              className={wsIconButton}
              data-testid="ws-collapse"
              onClick={onCollapse}
              type="button"
            />
          }
        >
          <icons.sidebar.collapse size={16} />
        </TooltipTrigger>
        <TooltipContent side="right">{t("Hide navigation")}</TooltipContent>
      </Tooltip>
      <span className="min-w-px flex-1" />
    </div>
  );
}

/** The workspace at the top: its mark, name and switcher, then notifications and search. */
function WorkspaceHeader({
  onNavigate,
  onSearch,
}: {
  onNavigate: () => void;
  onSearch: () => void;
}) {
  const { t } = useTranslation();
  // Nothing in OpenBot names a workspace, so it is the product's name, as the browser tab says.
  const name = appConfig.brand.productName;
  const keys = formatHotkey(getHotkey("search").combo);
  const shortcut = keys[0] === "⌘" ? keys.join("") : keys.join(" ");
  return (
    /*
     * 28px logo, the name at 14px semibold, the server as a 24px pill, then the two round
     * controls of 28px. The name is the one thing here that must not be cut: the gap between the
     * controls stays at 2 so a longer product name still fits in 248px.
     */
    <div className="flex shrink-0 items-center gap-2 py-[10px] pr-1 pl-1.5">
      <Link
        aria-label={t("{{product}} home", { product: name })}
        className="flex min-w-0 shrink items-center gap-2 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring"
        data-testid="ws-workspace"
        to="/"
      >
        {/* The app's icon (Figma "Marca · ícone do app", 200:308166): the 3D Turno peeking out of a
            28px rounded tile, white to #dce3ff. The photo's box is the Figma's own crop. */}
        <span
          aria-hidden
          className="relative size-7 shrink-0 overflow-hidden rounded-[6.3px] bg-linear-to-b from-white to-[#dce3ff]"
          data-testid="ws-brand-mark"
        >
          <img
            alt=""
            className="absolute top-[3.69%] -left-[15.57%] h-[184.15%] w-[145.88%] max-w-none object-cover"
            draggable={false}
            src="/brand/turno-espiando.png"
          />
        </span>
        <span className="min-w-0 truncate text-[14px] leading-[1.2] font-semibold text-(--text-strong)">
          {name}
        </span>
      </Link>
      {/*
       * Where the workspace is: the Servers menu takes the switcher's place, because changing the
       * server is changing the workspace. A 24px pill with a 14px glyph and its chevron.
       */}
      <ServersMenu onNavigate={onNavigate} compact />
      <span className="min-w-0 flex-1" />
      <NotificationsBell onNavigate={onNavigate} />
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              aria-label={`${t("Search")} ${shortcut}`}
              className={wsIconButton}
              data-testid="app-search-trigger"
              onClick={onSearch}
              type="button"
            />
          }
        >
          <icons.action.search size={16} />
        </TooltipTrigger>
        <TooltipContent side="bottom">
          {t("Search")} {shortcut}
        </TooltipContent>
      </Tooltip>
    </div>
  );
}

/** A row that goes to a page, lit while it is the page. */
function NavLink({
  children,
  exact = false,
  icon,
  onNavigate,
  to,
  tour,
  trailing,
}: {
  children: ReactNode;
  /** Lit only on this very page: Home is "/", which every page begins with. */
  exact?: boolean;
  icon: Parameters<typeof Icon>[0]["icon"];
  onNavigate: () => void;
  to: LinkProps["to"];
  /** The tour stop this row is, when it is one (#504). */
  tour?: string;
  trailing?: ReactNode;
}) {
  return (
    <Link
      activeOptions={{ exact }}
      activeProps={{ className: rowActive, "aria-current": "page" }}
      className={rowBase}
      data-tour={tour}
      onClick={onNavigate}
      to={to}
    >
      <Icon icon={icon} size={16} />
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {trailing}
    </Link>
  );
}

import {
  type NavEntry,
  type NavSection,
  navigationSections,
} from "@/components/frame/workspace-nav";

export { type NavEntry, type NavSection, navigationSections };

/**
 * The places (#692 etapa 2). The reference's rows are 32px with a 10px radius; Projects is folded
 * until its chevron opens it; Tasks carries its open count in a pill. In the compact look the same
 * places become one horizontal row of 24×28 icon tiles, with "Mostrar nomes" at its end.
 */
function Navigation({
  compact,
  onNavigate,
  onShowNames,
  onCompact,
  surfaces,
}: {
  compact: boolean;
  onCompact: () => void;
  onNavigate: () => void;
  onShowNames: () => void;
  surfaces: readonly Surface[];
}) {
  const { t } = useTranslation();
  const items = useNavigationItems().filter(isNavigationLink);
  /*
   * EVERYBODY'S PLUGINS ROW OPENS CONNECTIONS (CEO, #333). The admin-only Plugins page under
   * Settings is still reachable from the Connections page's own "Add a custom app" action; the
   * row a person follows from the sidebar always lands on their connections.
   */
  const sections = navigationSections(
    t,
    (id) => items.find((item) => item.id === id)?.to,
  );
  /*
   * The Tasks row carries the open count and nothing else does. The board is already in the
   * query cache for the Tasks page, so the sidebar adds no request of its own.
   */
  const board = useQuery(boardQueryOptions("all"));
  const openTasks = board.data
    ? (board.data.backlog?.length ?? 0) +
      (board.data.tasks ?? []).filter((task) => task.status !== "resolved")
        .length
    : 0;
  /*
   * Projects is folded until asked (#692 etapa 2, the reference). The choice is the visit's: the
   * list opening is a passing look, not a setting.
   */
  const [projectsOpen, setProjectsOpen] = useState(false);
  const projectsEnabled =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.projects === true;
  /*
   * ONE 24PX SLOT FOR EVERY CHEVRON. Projects toggles an absolute button at the row's right edge;
   * every other foldable row draws its chevron inside. The slot ends at the row edge (the row's
   * own padding is cancelled by the negative margin), so all chevrons share one column.
   */
  const chevron = (
    <span className="-mr-2.5 grid w-6 shrink-0 place-items-center text-(--text-muted)">
      <icons.action.expand className="size-4 [--icon-stroke:2]" size={16} />
    </span>
  );
  const count = (value: number) => (
    <span
      className="shrink-0 rounded-full bg-(--bg-muted) px-[6px] py-px text-[11px] leading-[1.5] tabular-nums text-(--text-muted)"
      data-testid="ws-tasks-count"
    >
      {/* Figma 🧱 casos extremos 12: Tarefas na navegação vai até 999+, o resto até 99+. */}
      {value > 999 ? "999+" : value}
    </span>
  );
  const row = (entry: NavEntry) => {
    if (entry.kind === "link") {
      return (
        <NavLink
          icon={entry.icon}
          key={entry.id}
          exact={entry.exact}
          onNavigate={onNavigate}
          to={entry.to}
          tour={entry.tour}
          trailing={
            entry.id === "tasks" && openTasks > 0 ? count(openTasks) : null
          }
        >
          {entry.label}
        </NavLink>
      );
    }
    if (entry.kind === "soon") {
      return (
        <Soon className={rowBase} key={entry.id} label={entry.label}>
          <Icon icon={entry.icon} size={16} />
          <span className="min-w-0 flex-1 truncate text-left">
            {entry.label}
          </span>
          {entry.expandable ? chevron : null}
        </Soon>
      );
    }
    /*
     * Projects: the row opens the panel; its chevron folds the recent list out (#692 etapa 2).
     * With the capability off the row is drawn as before and the "soon" card stands in its place.
     */
    if (!projectsEnabled) {
      return (
        <div key={entry.id}>
          <NavLink icon={entry.icon} onNavigate={onNavigate} to={entry.to}>
            {entry.label}
          </NavLink>
          <div className="mb-1">
            <ProjectsNav onNavigate={onNavigate} />
          </div>
        </div>
      );
    }
    return (
      <div className="relative" key={entry.id}>
        <NavLink icon={entry.icon} onNavigate={onNavigate} to={entry.to}>
          {entry.label}
        </NavLink>
        <button
          aria-expanded={projectsOpen}
          aria-label={projectsOpen ? t("Hide projects") : t("Show projects")}
          className="absolute inset-y-0 right-1 grid w-6 place-items-center rounded-md text-(--icon-default) outline-none hover:text-(--text-strong) focus-visible:ring-2 focus-visible:ring-ring"
          data-testid="ws-projects-toggle"
          onClick={() => setProjectsOpen((open) => !open)}
          type="button"
        >
          <IconChevronDown
            aria-hidden
            className={cn(
              "size-3 transition-transform",
              !projectsOpen && "-rotate-90",
            )}
            size={12}
          />
        </button>
        {projectsOpen ? (
          <div className="mb-1 pt-px">
            <ProjectsNav onNavigate={onNavigate} />
          </div>
        ) : null}
      </div>
    );
  };
  if (compact) {
    return (
      <nav
        aria-label={t("Workspace")}
        className="flex shrink-0 items-center gap-[1.5px] pt-0.5 pb-1"
        data-testid="ws-compact-nav"
      >
        {sections
          .flatMap((section) => section.entries)
          .filter((entry) => entry.kind !== "soon")
          .map((entry) => (
            <CompactNavLink
              entry={entry}
              key={entry.id}
              onNavigate={onNavigate}
            />
          ))}
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                aria-label={t("Show names")}
                className="grid h-7 w-6 shrink-0 place-items-center rounded-[8px] text-(--icon-default) outline-none transition-colors hover:bg-(--bg-hover) hover:text-(--text-strong) focus-visible:ring-2 focus-visible:ring-ring"
                data-testid="ws-show-names"
                onClick={onShowNames}
                type="button"
              />
            }
          >
            <IconChevronDown aria-hidden size={14} />
          </TooltipTrigger>
          <TooltipContent side="bottom">{t("Show names")}</TooltipContent>
        </Tooltip>
      </nav>
    );
  }
  return (
    <nav
      aria-label={t("Workspace")}
      className="group/nav relative -mt-[13px] grid shrink-0 gap-0"
      data-testid="ws-places-nav"
    >
      {sections.map((section) =>
        section.label ? (
          <section aria-label={section.label} key={section.id}>
            <WsLabel>{section.label}</WsLabel>
            {section.entries.map(row)}
          </section>
        ) : (
          <div className="grid gap-0" key={section.id}>
            {section.entries.map(row)}
          </div>
        ),
      )}
      <BusinessNav onNavigate={onNavigate} surfaces={surfaces} />
      <div className="absolute right-0 bottom-0 flex h-6 items-center justify-end">
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                aria-label={t("Icons only")}
                className="grid size-[22px] place-items-center rounded-full bg-(--bg-hover) text-(--icon-default) opacity-0 outline-none transition-opacity hover:text-(--text-strong) focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring group-hover/nav:opacity-100"
                data-testid="ws-compact"
                onClick={onCompact}
                type="button"
              />
            }
          >
            <IconChevronUp aria-hidden size={12} />
          </TooltipTrigger>
          <TooltipContent side="right">
            {t("Icons only")}
            {isMacPlatform
              ? ` · ${formatHotkey(COMPACT_NAV_HOTKEY).join("")}`
              : ""}
          </TooltipContent>
        </Tooltip>
      </div>
    </nav>
  );
}

/** One 24×28 tile of the compact row: the place's glyph, its name in the tooltip. */
function CompactNavLink({
  entry,
  onNavigate,
}: {
  entry: NavEntry;
  onNavigate: () => void;
}) {
  if (entry.kind === "soon") return null;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Link
            activeOptions={{ exact: entry.kind === "link" && entry.exact }}
            activeProps={{
              className: "bg-(--bg-selected) text-(--icon-active)",
              "aria-current": "page",
            }}
            aria-label={entry.label}
            className="grid h-7 w-6 shrink-0 place-items-center rounded-[8px] text-(--icon-default) outline-none transition-colors hover:bg-(--bg-hover) hover:text-(--text-strong) focus-visible:ring-2 focus-visible:ring-ring [&_svg.app-icon]:size-4"
            onClick={onNavigate}
            to={entry.to}
          />
        }
      >
        <Icon icon={entry.icon} size={16} />
      </TooltipTrigger>
      <TooltipContent side="bottom">{entry.label}</TooltipContent>
    </Tooltip>
  );
}

/**
 * What each Space is called in the list, never the same twice. A named one keeps its name; one
 * nobody named is its participants. When two read alike, what each was last about tells them
 * apart, and a number is the last resort, so no two rows are identical.
 */
export function spaceLabels(
  channels: readonly ChannelSummary[],
): Map<string, string> {
  const base = (channel: ChannelSummary) =>
    channel.summary?.trim() || channel.name;
  const seen = new Map<string, number>();
  for (const channel of channels)
    seen.set(base(channel), (seen.get(base(channel)) ?? 0) + 1);
  const taken = new Set<string>();
  const labels = new Map<string, string>();
  for (const channel of channels) {
    let label = base(channel);
    if ((seen.get(label) ?? 0) > 1) {
      const subject = openingOf(
        (channel.opening || channel.lastMessage || "").trim(),
        18,
      );
      if (subject) label = `${label} · ${subject}`;
    }
    let unique = label;
    for (let n = 2; taken.has(unique); n += 1) unique = `${label} (${n})`;
    taken.add(unique);
    labels.set(channel.id, unique);
  }
  return labels;
}

/**
 * Business, under Projects (Figma 200:337894 / 201:382625): always visible as a plain navigation
 * row with a building icon and no chevron or subitems. When no area is configured yet, it opens
 * the Business preview ("O Business abre junto com a gente").
 */
function BusinessNav({
  onNavigate,
}: {
  onNavigate: () => void;
  surfaces: readonly Surface[];
}) {
  const { t } = useTranslation();
  return (
    <div data-testid="ws-business">
      <NavLink
        icon={icons.workspace.business}
        onNavigate={onNavigate}
        to="/business"
        tour="business"
      >
        {t("Business")}
      </NavLink>
    </div>
  );
}

/** The group conversations, called Spaces: "# name" and when it last moved, newest first. */
/** The spaces list, shown by the CHAT filter's # segment: no section wrapper of its own. */
function SpacesList({
  channels,
  onNavigate,
  place,
}: {
  channels: readonly ChannelSummary[];
  onNavigate: () => void;
  place: Place;
}) {
  const { t } = useTranslation();
  const spaces = channels.filter((channel) => channel.agentIds.length > 1);
  const labels = spaceLabels(spaces);
  if (spaces.length === 0)
    return (
      <p className="px-2.5 py-1.5 text-[12px] leading-relaxed text-(--ws-muted)">
        {t("No spaces yet.")}
      </p>
    );
  return (
    <div className="grid gap-0" data-testid="ws-spaces">
      {spaces.map((channel) => {
        const open = place.channelId === channel.id;
        const when = channel.lastMessageAt ?? channel.createdAt;
        // A dot, not a badge: brand/violet, 6px, only while there is something newer than the read.
        const unread =
          !open &&
          channel.lastMessageAt != null &&
          (channel.lastReadAt == null ||
            channel.lastReadAt < channel.lastMessageAt);
        return (
          <Link
            aria-current={open ? "page" : undefined}
            className={cn(rowBase, open && rowActive)}
            data-testid="ws-space"
            title={labels.get(channel.id)}
            key={channel.id}
            onClick={onNavigate}
            params={{ channelId: channel.id }}
            to="/group/$channelId"
          >
            <icons.workspace.channels size={16} />
            <span className="min-w-0 flex-1 truncate">
              {labels.get(channel.id)}
            </span>
            {unread ? (
              <span
                aria-label={t("Unread")}
                className="size-1.5 shrink-0 rounded-full bg-(--brand-violet)"
                data-testid="ws-space-unread"
                role="img"
              />
            ) : null}
            <span className="shrink-0 text-[11px] whitespace-nowrap text-(--text-muted) tabular-nums">
              {agoLabel(when)}
            </span>
          </Link>
        );
      })}
    </div>
  );
}

/**
 * "Read all" (#461): in the Chat header, just before "+", only while a conversation is unread. The
 * result shows at once and there is nothing to undo or confirm. Check-in findings (`bot.items`) are
 * not messages and keep their dot, so the wording is about conversations.
 */
function MarkAllRead({
  channels,
}: {
  channels: readonly ChannelSummary[] | undefined;
}) {
  const { t } = useTranslation();
  const attention = useQuery(botAttentionQueryOptions());
  const markAll = useMutation(markAllChannelsReadMutationOptions(queryClient));
  const unread =
    (attention.data ?? []).some((bot) => bot.unread > 0) ||
    (channels ?? []).some(
      (channel) =>
        channel.lastMessageAt != null &&
        (channel.lastReadAt == null ||
          channel.lastReadAt < channel.lastMessageAt),
    );
  if (!unread) return null;
  return (
    <button
      aria-label={t("Mark all conversations as read")}
      className={cn(roundButton, "disabled:opacity-50")}
      data-testid="ws-mark-all-read"
      disabled={markAll.isPending}
      onClick={() => markAll.mutate()}
      type="button"
    >
      <icons.action.markRead size={14} />
      {/* The reference draws the glyph alone; the words stay for a screen reader and the test. */}
      <span className="sr-only">{t("Read all")}</span>
    </button>
  );
}

type ChatTab = "agents" | "spaces";

/** The segments under CHAT: the agents, or the spaces they share (#324, the CEO's revision). */
const CHAT_TABS: {
  id: ChatTab;
  label: string;
  icon: Parameters<typeof Icon>[0]["icon"];
}[] = [
  { id: "agents", label: "Agents", icon: icons.navigation.bots },
  { id: "spaces", label: "Spaces", icon: icons.workspace.channels },
];

/** One person of the workspace: their mark, name, role and when they last came in. */
function PersonRow({ person }: { person: Person }) {
  const { t } = useTranslation();
  const name = person.name?.trim() || person.email;
  return (
    <div
      className="flex h-8 min-w-0 items-center gap-2 px-2.5"
      data-testid="ws-person"
      title={person.email}
    >
      <span
        aria-hidden
        className="grid size-5 shrink-0 place-items-center rounded-full border border-(--ws-line) text-[8px] leading-none font-medium text-(--ws-muted) uppercase"
      >
        {initialsOf(person)}
      </span>
      <span className="min-w-0 flex-1 truncate text-[12.5px] leading-[1.3] text-(--ws-ink)">
        {name}
      </span>
      <span className="flex shrink-0 items-center gap-1.5 text-[10.5px] leading-none text-(--ws-muted)">
        {person.role === "admin" ? <span>{t("Admin")}</span> : null}
        {person.lastSignedInAt ? (
          <span className="min-w-[24px] text-right whitespace-nowrap tabular-nums">
            {agoLabel(person.lastSignedInAt)}
          </span>
        ) : null}
      </span>
    </div>
  );
}

/**
 * The people of this workspace. Only an administrator may read the list (`/api/admin/people`, the
 * one Admin › People uses), so for anybody else the section is not drawn rather than drawn empty.
 */
function People() {
  const { t } = useTranslation();
  const user = useQuery(currentUserQueryOptions());
  const admin = user.data?.role === "admin";
  /*
   * ONE PERSON RUNNING OPENBOT ALONE HAS NO PEOPLE ROUTES. Their user is an administrator, so
   * `admin` alone asked `/api/admin/people` on every page and took a 404 in the personal edition;
   * the capability says whether the prefix exists.
   */
  const provisioning = useQuery(deploymentCapabilitiesQueryOptions()).data
    ?.peopleProvisioning;
  const people = useInfiniteQuery({
    ...peopleListQueryOptions(),
    enabled: admin && provisioning === true,
  });
  if (!admin || provisioning !== true || people.isPending || people.isError)
    return null;
  const list = (people.data?.pages ?? [])
    .flatMap((page) => page.people)
    .filter((person) => !person.revoked && person.id !== user.data?.id);
  if (list.length === 0) return null;
  return (
    <section aria-label={t("People")} data-testid="ws-people">
      <WsLabel>{t("People")}</WsLabel>
      <div className="grid max-h-[128px] min-h-0 gap-0 overflow-y-auto overscroll-contain [scrollbar-width:thin]">
        {list.slice(0, 20).map((person) => (
          <PersonRow key={person.id} person={person} />
        ))}
      </div>
    </section>
  );
}

/**
 * The two segments under CHAT (#324, the CEO's revision): the agents, and the spaces they share.
 * Tasks and routines left the filter because they already have their own entries in the bar and
 * always run in the agent's main conversation. The active segment keeps the pill; the other stays
 * as its mark, with the name for a screen reader and on hover.
 */
function ChatSegments({
  onChange,
  view,
}: {
  onChange: (view: ChatTab) => void;
  view: ChatTab;
}) {
  const { t } = useTranslation();
  return (
    <div className="mt-1 px-1">
      <SegmentedControl
        aria-label={t("Chat")}
        dense
        onValueChange={onChange}
        options={CHAT_TABS.map((tab) => ({
          id: tab.id,
          label: t(tab.label),
          icon: tab.icon,
        }))}
        stretch
        value={view}
      />
    </div>
  );
}

/**
 * CONVERSAS (#692 etapa 2): the reference's header — 12px faint label, the two 24px round buttons
 * ("Ler todas" and "Nova conversa") — over the Agentes · Espaços control, then the one list the
 * active segment chooses (#324). A screen reader still hears "Chat", the name #324 gave it.
 */
function Chat({
  channels,
  compact,
  newChat,
  onFocus,
  onNavigate,
  onSearch,
  onView,
  place,
  view,
}: {
  channels: ChannelSummary[] | undefined;
  compact: boolean;
  /** "Foco" (Figma 241:410807): fold the places to icons so the agents take the column. */
  onFocus: () => void;
  onView: (view: ChatTab) => void;
  view: ChatTab;
  newChat: LinkProps;
  onNavigate: () => void;
  onSearch: () => void;
  place: Place;
}) {
  const { t } = useTranslation();
  return (
    <div
      className={cn("flex min-h-0 flex-1 flex-col", compact ? "mt-0" : "mt-3")}
      data-testid="ws-chat"
    >
      <div className="flex h-7 shrink-0 items-center gap-0.5 pr-1 pl-2.5">
        <p className="min-w-0 flex-1 truncate text-[12px] leading-[1.2] font-medium text-(--text-faint)">
          {t("Conversations")}
          <span className="sr-only">Chat</span>
        </p>
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                aria-label={t("Focus")}
                aria-pressed={compact}
                className={roundButton}
                data-testid="ws-focus"
                onClick={onFocus}
                type="button"
              />
            }
          >
            <icons.sidebar.focus size={14} />
          </TooltipTrigger>
          <TooltipContent side="bottom">
            {t("Focus")}
            {isMacPlatform ? (
              <span className="ml-1.5 text-(--text-faint)">⌘⇧B</span>
            ) : null}
          </TooltipContent>
        </Tooltip>
        <MarkAllRead channels={channels} />
        {view === "spaces" ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <Link
                  aria-label={t("New space")}
                  className={roundButton}
                  data-testid="ws-new-space"
                  onClick={onNavigate}
                  to="/channel/new"
                />
              }
            >
              <icons.action.new size={14} />
            </TooltipTrigger>
            <TooltipContent side="bottom">{t("New space")}</TooltipContent>
          </Tooltip>
        ) : (
          <CreateMenu
            iconSize={14}
            newChat={newChat}
            onNavigate={onNavigate}
            side="right"
            trigger={{ className: roundButton }}
          />
        )}
      </div>
      <ChatSegments onChange={onView} view={view} />
      <div className="mt-1.5 flex min-h-0 flex-1 flex-col" id="ws-chat-rows">
        {view === "agents" ? (
          <div
            className="flex min-h-0 flex-1 flex-col"
            data-testid="ws-agents"
            data-tour="agents"
          >
            <BotsSection
              channels={channels}
              compact={compact}
              drawer={false}
              look="workspace"
              newChat={newChat}
              onNavigate={onNavigate}
              onSearch={onSearch}
              place={place}
            />
          </div>
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain [scrollbar-width:thin]">
            <SpacesList
              channels={channels ?? []}
              onNavigate={onNavigate}
              place={place}
            />
          </div>
        )}
      </div>
    </div>
  );
}

/** The 24px round button of the Conversations header (#692 etapa 2). */
const roundButton =
  "grid size-6 shrink-0 place-items-center rounded-full text-(--icon-default) outline-none transition-colors hover:bg-(--bg-hover) hover:text-(--text-strong) focus-visible:ring-2 focus-visible:ring-ring [&_svg.app-icon]:size-3.5";

/** Who is signed in, the theme and Settings at the foot, and the menu of the rest. */
function Footer({ onNavigate }: { onNavigate: () => void }) {
  const { t } = useTranslation();
  const user = useQuery(currentUserQueryOptions());
  const navigate = useNavigate();
  const signOut = useMutation(signOutMutationOptions(queryClient));
  const signOutOffered = useSignOutOffered();
  const theme = useOptionalTheme();
  const updateWaiting = useAppUpdateAvailable();
  const items = useNavigationItems();
  const thisMac = useAccountLabel(user.data, t("This computer"));
  const account = useAccountAction(thisMac.linked);
  const local = useLocalEvaluation();
  if (!user.data) return null;
  /*
   * On a single-person install the account is the Mac, not the development e-mail the local server
   * uses internally (#387, #391): it says "Este Mac" until a Turno account is linked, and the
   * account's own name from then on. The release number leaves the menu with it; About has it.
   */
  const name = local
    ? thisMac.label
    : user.data.name?.trim() || user.data.email;
  const subtitle = local
    ? t("{{product}} on this computer", {
        product: appConfig.brand.productName,
      })
    : user.data.email;
  const initial = initialsOf(
    local ? { name: thisMac.label, email: thisMac.label } : user.data,
  ).charAt(0);
  const settings = items
    .filter(isNavigationLink)
    .find((i) => i.id === "settings");
  const extras = items.filter(
    (item) =>
      item.kind === "dialog" || item.id === "skills" || item.id === "bots",
  );
  return (
    <div
      className="relative mt-3 shrink-0 border-t border-(--border-default) pt-2 pb-2.5"
      data-testid="ws-footer"
    >
      {/* The list keeps its 12px margin, and fades into it (#692 etapa 2). */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 -top-7 h-7 bg-linear-to-b from-transparent to-(--bg-sidebar)"
      />
      <div className="flex h-11 items-center gap-0.5 pr-1">
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <button
                aria-label={t("Account")}
                className="flex min-w-0 flex-1 items-center gap-2 rounded-[10px] px-1.5 py-1 text-left outline-none transition-colors hover:bg-(--bg-hover) aria-expanded:bg-(--bg-hover) focus-visible:ring-2 focus-visible:ring-ring"
                data-testid="ws-account"
                type="button"
              />
            }
          >
            <span
              aria-hidden
              className="grid size-[30px] shrink-0 place-items-center rounded-full border border-(--border-default) bg-(--bg-muted) text-[12.5px] leading-none font-medium text-(--text-default)"
            >
              {/* The account's initial, beside the account's name (#391): the server's own person
                is `dev@openbot.local`, and a "D" next to "Ana do Ensaio" is exactly what the CEO
                saw. */}
              {initial}
            </span>
            <span className="flex min-w-0 flex-1 flex-col leading-none">
              <span className="min-w-0 truncate text-[13px] leading-[1.35] font-medium text-(--text-strong)">
                {name}
              </span>
              <span className="min-w-0 truncate text-[11.5px] leading-[1.35] font-normal text-(--text-faint)">
                {subtitle}
              </span>
            </span>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="start"
            className="w-[232px] rounded-xl border border-(--border-default) bg-popover p-1.5 shadow-lg ring-0"
            side="top"
            sideOffset={8}
          >
            <DropdownMenuGroup>
              <DropdownMenuLabel className="flex items-center gap-2.5 px-2 py-1.5 font-normal">
                <span
                  aria-hidden
                  className="grid size-8 shrink-0 place-items-center rounded-full border border-(--border-default) bg-(--bg-muted) text-[13px] leading-none font-medium text-(--text-default)"
                >
                  {initial}
                </span>
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="truncate text-[13px] leading-tight font-semibold text-(--text-strong)">
                    {name}
                  </span>
                  <span className="truncate text-[11.5px] leading-tight text-(--text-faint)">
                    {subtitle}
                  </span>
                  <OpenBotVersion className="text-[10px] leading-3 text-(--text-faint)/80" />
                </span>
              </DropdownMenuLabel>
            </DropdownMenuGroup>
            {extras.length > 0 ? (
              <DropdownMenuSeparator className="-mx-1.5 my-1.5 bg-(--border-default)" />
            ) : null}
            {extras.map((item) =>
              isNavigationLink(item) ? (
                <DropdownMenuItem
                  className="h-8 gap-2.5 rounded-lg px-2.5 text-[13px] font-medium text-(--text-default) [&_svg.app-icon]:size-4 [&_svg.app-icon]:text-(--icon-default) focus:[&_svg.app-icon]:text-(--text-strong)"
                  key={item.id}
                  onClick={onNavigate}
                  render={(props) => <Link {...props} to={item.to} />}
                >
                  <Icon icon={item.icon} size={16} />
                  {item.id === "bots" ? t("All agents") : t(item.label)}
                </DropdownMenuItem>
              ) : (
                <NavigationTarget
                  className="flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-[13px] font-medium text-(--text-default) transition-colors hover:bg-accent hover:text-accent-foreground [&_svg.app-icon]:size-4 [&_svg.app-icon]:text-(--icon-default)"
                  item={item}
                  key={item.id}
                  onClick={onNavigate}
                >
                  <Icon icon={item.icon} size={16} />
                  {t(item.label)}
                </NavigationTarget>
              ),
            )}
            {signOutOffered ? (
              <>
                <DropdownMenuSeparator className="-mx-1.5 my-1.5 bg-(--border-default)" />
                <DropdownMenuItem
                  className="h-8 gap-2.5 rounded-lg px-2.5 text-[13px] font-medium"
                  disabled={signOut.isPending}
                  onClick={async () => {
                    const { leaving } = await signOut.mutateAsync();
                    // A connected app's window goes to the desktop's setup, not to the web sign-in.
                    if (!leaving) await navigate({ to: "/sign" });
                  }}
                  variant="destructive"
                >
                  <icons.action.signOut size={16} />
                  {i18n.t("Sign out")}
                </DropdownMenuItem>
              </>
            ) : local ? (
              /*
               * A single-person install has no sign-in to end, so Sign out was hidden and the person
               * was left with no way to reach their own Turno account (#387). This is that way: the
               * browser sign-in to the account, and the same workspace and data as the web app. Once
               * the account is linked, the same row is how it is left (#391, block 5).
               */
              <>
                <DropdownMenuSeparator className="-mx-1.5 my-1.5 bg-(--border-default)" />
                <DropdownMenuItem
                  className="h-8 gap-2.5 rounded-lg px-2.5 text-[13px] font-medium"
                  data-testid={
                    account.linked
                      ? "ws-account-sign-out"
                      : "ws-account-sign-in"
                  }
                  disabled={account.pending}
                  onClick={() => account.run()}
                  variant={account.linked ? "destructive" : undefined}
                >
                  {account.linked ? (
                    <icons.action.signOut size={16} />
                  ) : (
                    <icons.action.signIn size={16} />
                  )}
                  {account.linked
                    ? i18n.t("Sign out")
                    : i18n.t("Sign in to your {{product}} account", {
                        product: appConfig.brand.productName,
                      })}
                </DropdownMenuItem>
              </>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
        {theme ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  aria-label={
                    theme.dark
                      ? t("Switch to light theme")
                      : t("Switch to dark theme")
                  }
                  className={wsIconButton}
                  data-testid="ws-theme"
                  onClick={() => theme.setDark(!theme.dark)}
                  type="button"
                />
              }
            >
              {theme.dark ? (
                <icons.workspace.light size={16} />
              ) : (
                <icons.workspace.dark size={16} />
              )}
            </TooltipTrigger>
            <TooltipContent side="top">
              {theme.dark ? t("Light theme") : t("Dark theme")}
            </TooltipContent>
          </Tooltip>
        ) : null}
        {settings ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <Link
                  aria-label={t(settings.label)}
                  className={cn(wsIconButton, "relative")}
                  data-testid="ws-settings"
                  onClick={onNavigate}
                  to={settings.to}
                />
              }
            >
              <icons.navigation.settings size={16} />
              {updateWaiting ? (
                <span
                  aria-hidden
                  className="pointer-events-none absolute top-0.5 right-0.5 size-1.5 rounded-full bg-primary"
                  data-testid="settings-update-dot"
                />
              ) : null}
            </TooltipTrigger>
            <TooltipContent side="top">{t(settings.label)}</TooltipContent>
          </Tooltip>
        ) : null}
      </div>
    </div>
  );
}

/**
 * The whole sidebar. Only the part between the workspace and the foot scrolls, so the places, the
 * workspace and the person are always on screen.
 */
export function WorkspaceSidebar({
  newChat,
  onCollapse,
  onNavigate,
  onSearch,
  place,
  surfaces = workspaceSurfaces,
}: {
  newChat: LinkProps;
  onCollapse: () => void;
  onNavigate: () => void;
  onSearch: () => void;
  place: Place;
  surfaces?: readonly Surface[];
}) {
  const channels = useInfiniteQuery(channelListQueryOptions()).data;
  /*
   * ONE LIST, TWO SEGMENTS (#324): the agents by default, the spaces when the person chooses.
   * The choice is kept for the next visit, like a folded section's state.
   */
  const [view, setView] = useState<ChatTab>(() => {
    try {
      return window.localStorage.getItem("ws-chat-view") === "spaces"
        ? "spaces"
        : "agents";
    } catch {
      return "agents";
    }
  });
  const changeView = (next: ChatTab) => {
    setView(next);
    try {
      window.localStorage.setItem("ws-chat-view", next);
    } catch {
      // Private mode: the choice holds for this visit only.
    }
  };
  const [compact, setCompact] = useCompactNavigation();
  /*
   * ⌘⇧B on a Mac (#692 etapa 2): the same switch as the "Só ícones" button. It is not in the
   * app-wide registry because only a Mac has the ⌘ key the reference names.
   */
  useEffect(() => {
    if (!isMacPlatform) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!matchesHotkey(event, COMPACT_NAV_HOTKEY)) return;
      event.preventDefault();
      setCompact(!compactNavigation());
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [setCompact]);
  return (
    /*
     * In OpenBot Desktop on macOS the window's buttons sit over the sidebar's top-left corner
     * (`data-desktop-titlebar`, macOS only), on the strip's own row, 24px down (`TRAFFIC_LIGHTS` in
     * the desktop's main.rs), and the window moves by holding it (`data-desktop-drag`).
     */
    <div
      className="flex h-full min-h-0 flex-col gap-[2px] px-2.5 pt-2.5 pb-0.5 [font-optical-sizing:none] [--icon-stroke:1.75]"
      data-desktop-drag=""
      data-testid="ws-sidebar"
    >
      <WindowTop onCollapse={onCollapse} />
      <WorkspaceHeader onNavigate={onNavigate} onSearch={onSearch} />
      {/*
       * The places never leave the screen; only the middle (the CHAT list) gives way when the
       * window is short. Under 600px tall nothing else fits, so the whole column scrolls, and the
       * account and People stay put.
       */}
      <div
        className="mt-3 flex min-h-0 flex-1 flex-col [@media(max-height:600px)]:overflow-y-auto"
        data-testid="ws-scroll"
      >
        <Navigation
          compact={compact}
          onCompact={() => setCompact(true)}
          onNavigate={onNavigate}
          onShowNames={() => setCompact(false)}
          surfaces={surfaces}
        />
        {compact ? (
          <div
            aria-hidden
            className="shrink-0 px-1.5 pt-1 pb-0.5"
            data-testid="ws-compact-divider"
          >
            <div className="h-px w-full bg-(--border-default)" />
          </div>
        ) : null}
        <div
          className="flex min-h-0 flex-1 flex-col overflow-hidden [@media(max-height:600px)]:flex-none [@media(max-height:600px)]:overflow-y-auto [@media(max-height:600px)]:[scrollbar-width:thin]"
          data-testid="ws-middle"
        >
          <Chat
            channels={channels}
            compact={compact}
            newChat={newChat}
            onFocus={() => setCompact(!compactNavigation())}
            onNavigate={onNavigate}
            onSearch={onSearch}
            onView={changeView}
            place={place}
            view={view}
          />
        </div>
      </div>
      {/* Outside the column that scrolls: People and the account are always whole, one over the other. */}
      {view === "agents" ? (
        <div className="mt-3 shrink-0 empty:hidden">
          <People />
        </div>
      ) : null}
      <Footer onNavigate={onNavigate} />
    </div>
  );
}
