import type { AgentListSection } from "@openbot/shared/agent-list-preferences";
import { AGENT_LIST_SECTION_NAME_MAX } from "@openbot/shared/agent-list-preferences";
import {
  IconArrowDown,
  IconArrowUp,
  IconChevronRight,
} from "@tabler/icons-react";
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import {
  Link,
  type LinkProps,
  useNavigate,
  useRouterState,
} from "@tanstack/react-router";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  Fragment,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { AgentFace } from "@/components/agents/agent-face";
import { STATE_LABELS } from "@/components/agents/turno-face-art";
import { isUnread, pinnedFirst } from "@/components/app-sidebar/app-sidebar";
import { faceStateOf } from "@/components/bot-profile/attention";
import { BrandLogotype, BrandMark } from "@/components/brand/brand-mark";
import { DeleteConversationDialog } from "@/components/channels/delete-conversation-dialog";
import { RenameConversationDialog } from "@/components/channels/rename-conversation-dialog";
import { NavigationTarget } from "@/components/edition/team-features-dialog";
import { useOpenInNewTab } from "@/components/frame/tabs-bar";
import { OpenBotVersion } from "@/components/layout/openbot-version";
import { UpdateDot } from "@/components/layout/update-dot";
import { ProjectsNav } from "@/components/projects/projects-nav";
import { Button } from "@/components/ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Field, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { LoadError, LoadingRows } from "@/components/ui/load-state";
import { QuotaRings } from "@/components/usage/quota-rings";
import i18n from "@/i18n";
import {
  type AgentListEdit,
  type AgentListGroup,
  addAgentSection,
  arrangeAgentList,
  deleteAgentSection,
  moveAgent,
  moveAgentSection,
  moveAgentWithinGroup,
  renameAgentSection,
  sameAgentListEdit,
  setAgentSectionCollapsed,
} from "@/lib/agents/list-layout";
import {
  agentListPreferencesQueryOptions,
  saveAgentListPreferencesMutationOptions,
} from "@/lib/agents/list-preferences";
import { mainChannelOf } from "@/lib/agents/main-channel";
import { setAgentPinnedMutationOptions } from "@/lib/agents/mutations";
import { type AgentProfile, agentListQueryOptions } from "@/lib/agents/queries";
import { agentsInSidebarOrder, groupRoster } from "@/lib/agents/roster";
import { useOpenAgentMain } from "@/lib/agents/use-open-agent-main";
import { useAccountLabel } from "@/lib/auth/account";
import { useAccountAction } from "@/lib/auth/account-action";
import { useLocalEvaluation } from "@/lib/auth/local";
import { signOutMutationOptions } from "@/lib/auth/mutations";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { useSignOutOffered } from "@/lib/auth/sign-out-offered";
import {
  type BotAttention,
  botAttentionQueryOptions,
} from "@/lib/bot-lifecycle/queries";
import { untitledLine } from "@/lib/channels/label";
import { setChannelPinnedMutationOptions } from "@/lib/channels/mutations";
import {
  type ChannelSummary,
  channelListQueryOptions,
} from "@/lib/channels/queries";
import {
  deploymentCapabilitiesQueryOptions,
  workspaceModeOf,
} from "@/lib/deployment/queries";
import { appConfig } from "@/lib/generated/application-config";
import { formatHotkey, getHotkey } from "@/lib/hotkeys/hotkeys";
import { icons } from "@/lib/icons";
import { EASE_OUT } from "@/lib/motion";
import { isNavigationLink, useNavigationItems } from "@/lib/navigation";
import { newId } from "@/lib/new-id";
import type { Place } from "@/lib/place";
import { agoLabel } from "@/lib/relative-time";
import { routinesQueryOptions } from "@/lib/routines/queries";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";
import { BotRowName } from "./bot-row-name";
import { CreateMenu } from "./create-menu";
import { NewSubjectDialog } from "./new-subject-dialog";

/** A sidebar row: a quiet line of text that lights lavender when it is the page. */
export const navItem =
  "flex w-full min-w-0 items-center gap-[11px] rounded-[7px] px-3.5 py-3 text-left text-(length:--app-text-row) leading-snug text-(--app-nav-ink) outline-none transition-colors hover:bg-(--app-hover) focus-visible:ring-2 focus-visible:ring-ring [&_svg.app-icon]:size-5 [&_svg.app-icon]:shrink-0 [&_svg.app-icon]:text-(--icon-ink)";
export const navItemActive =
  "bg-(--app-active) text-(--icon-ink-active) hover:bg-(--app-active) [&_svg.app-icon]:text-(--icon-ink-active)";

/** The small grey heading over a group of rows, with its one or two actions on the right. */
function NavLabel({
  children,
  actions,
  className,
}: {
  children: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "mb-[5px] flex min-h-[26px] items-center justify-between pr-[3px] pl-3.5 text-(length:--app-text-label) font-medium text-(--app-label)",
        className,
      )}
    >
      <span>{children}</span>
      {actions ? (
        <span className="flex items-center gap-0.5">{actions}</span>
      ) : null}
    </div>
  );
}

/** A bare icon button: no frame, a grey glyph, a soft square on hover. */
export function IconAction({
  label,
  children,
  className,
  ...props
}: {
  label: string;
  children: ReactNode;
  className?: string;
} & Omit<React.ComponentProps<typeof Button>, "children">) {
  return (
    <Button
      aria-label={label}
      className={cn(
        "size-7 rounded-[7px] text-(--icon-ink) hover:bg-(--app-hover) hover:text-(--icon-ink-active) [&_svg.app-icon:not([class*='size-'])]:size-4",
        className,
      )}
      size="icon-sm"
      title={label}
      variant="ghost"
      {...props}
    >
      {children}
    </Button>
  );
}

/**
 * The deployment's own name, set in the wordmark type, which is also the way home. The name
 * is `brand.yaml`'s, the same one OpenBot's sidebar header shows; a skin changes the look, never
 * whose product it is.
 */
function Wordmark({
  onNavigate,
  drawer = false,
}: {
  onNavigate: () => void;
  /** The phone drawer has no rail, so the Platform's symbol leads the name here. */
  drawer?: boolean;
}) {
  const productName = appConfig.brand.productName;
  return (
    <Link
      aria-label={`${productName} home`}
      className="mb-[23px] flex h-[22px] min-w-0 items-center gap-2 self-start rounded-lg px-2.5 text-[16px] leading-[18px] font-bold tracking-[-0.5px] text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
      data-testid="app-wordmark"
      onClick={onNavigate}
      to="/"
    >
      {drawer ? <BrandMark size={24} /> : null}
      <BrandLogotype height={20} label={productName} />
    </Link>
  );
}

/**
 * The most recent conversation this person has with one Bot alone, from the roster already loaded.
 * Choosing a Bot reopens where you left off with it, and only starts fresh when there
 * is nowhere to go back to.
 */
export function latestChannelWith(
  channels: ChannelSummary[] | undefined,
  agentId: string,
): ChannelSummary | undefined {
  let latest: ChannelSummary | undefined;
  let latestAt = "";
  for (const channel of channels ?? []) {
    if (channel.agentIds.length !== 1 || channel.agentIds[0] !== agentId)
      continue;
    const at = channel.lastMessageAt ?? channel.createdAt;
    if (at > latestAt) {
      latest = channel;
      latestAt = at;
    }
  }
  return latest;
}

/** The Bots a person can talk to, pinned and assigned first, then their own, then shared ones. */
export function dotOrder(agents: readonly AgentProfile[]): AgentProfile[] {
  const roster = groupRoster(agents);
  return [...roster.pinned, ...roster.yours, ...roster.shared];
}

/**
 * A Bot's conversations: its main one first, always, then the pinned ones, then the newest. The main
 * is first so the list opens on "where this Bot lives" and the subjects hang under it.
 */
export function threadsWith(
  channels: ChannelSummary[] | undefined,
  agentId: string,
  limit = 5,
): ChannelSummary[] {
  const at = (channel: ChannelSummary) =>
    channel.lastMessageAt ?? channel.createdAt;
  const main = mainChannelOf(channels, agentId);
  const mine = (channels ?? [])
    .filter((channel) => channel.agentIds.includes(agentId))
    .filter((channel) => channel !== main)
    .sort((a, b) => (at(a) < at(b) ? 1 : -1));
  return [...(main ? [main] : []), ...pinnedFirst(mine)].slice(0, limit);
}

/**
 * A Bot's own row: its face and name open its MAIN conversation (CEO, 15/11, § CHAT-MAIN), the one
 * it lives in; the chevron lists the others. "More" holds "New subject", the only way to start a
 * second conversation with it on purpose.
 */
function BotRow({
  agent,
  active,
  channels,
  open,
  onToggle,
  place,
  onNavigate,
  attention,
  sections,
  groupId,
  canMoveUp,
  canMoveDown,
  onReorder,
  onMoveToSection,
  look = "classic",
}: {
  /** `workspace` is the UI-V2 sidebar's row (#300): avatar, name, time. */
  look?: "classic" | "workspace";
  agent: AgentProfile;
  active: boolean;
  channels: ChannelSummary[] | undefined;
  open: boolean;
  onToggle: () => void;
  place: Place;
  onNavigate: () => void;
  /** What the Bot waits on, for its face's state. */
  attention: BotAttention | undefined;
  /** The person's named sections, for the "Move to" menu. */
  sections: AgentListSection[];
  /** The section this row is in; null for "Sem seção". */
  groupId: string | null;
  canMoveUp: boolean;
  canMoveDown: boolean;
  onReorder: (direction: -1 | 1) => void;
  onMoveToSection: (sectionId: string | null) => void;
}) {
  const { t } = useTranslation();
  // The Bot's main conversation, when the roster already has it. Until then the first click asks the
  // server for it (which also makes it), so a row never opens "a new conversation" by accident.
  const main = mainChannelOf(channels, agent.id);
  const openInNewTab = useOpenInNewTab();
  const {
    linkProps: mainLink,
    onClick: openMainClick,
    problem,
  } = useOpenAgentMain(agent, { onNavigate });
  const [naming, setNaming] = useState(false);
  // Working: a conversation with this Bot has a turn running, as the roster shows it.
  const working = (channels ?? []).some(
    (channel) =>
      channel.agentIds.includes(agent.id) &&
      (channel.busy === true || (channel.work?.length ?? 0) > 0),
  );
  const state = faceStateOf(attention, working);
  const workspace = look === "workspace";
  // When something was last said with this agent, for the workspace row's time (#300).
  const lastAt = (() => {
    const last = latestChannelWith(channels, agent.id);
    return last ? (last.lastMessageAt ?? last.createdAt) : null;
  })();
  const threads = open ? threadsWith(channels, agent.id) : [];
  const setPinned = useMutation(setAgentPinnedMutationOptions(queryClient));
  const pinned = agent.pinned === true;
  const pinLabel = pinned
    ? t("Unpin {{name}}", { name: agent.name })
    : t("Pin {{name}}", { name: agent.name });
  /*
   * The row's one action: "More", with everything else inside its menu (CEO, 15/11, as on the
   * phone). At desktop width it is drawn over the row's right end while the row is pointed at,
   * focused or has the menu open, with a fade from the row's own colour, so it never takes the
   * name's width: the name and title keep the whole column and only slip under the fade, and the
   * full text is the row's `title`. On a phone there is no hover, so it stays in the row.
   */
  const actions = cn(
    "flex shrink-0 items-center md:absolute md:inset-y-0 md:right-0 md:rounded-r-[7px] md:pr-0.5 md:pl-6 md:opacity-0 md:transition-opacity md:group-hover/bot:opacity-100 md:group-focus-within/bot:opacity-100 md:has-[[aria-expanded=true]]:opacity-100",
    // The fade is the colour of the row under it, so it reads as part of the row and not a patch.
    workspace
      ? active
        ? "md:bg-linear-to-l md:from-(--ws-row-active) md:from-55% md:to-transparent"
        : "md:bg-linear-to-l md:from-(--ws-hover) md:from-55% md:to-transparent"
      : active
        ? "md:bg-linear-to-l md:from-(--app-active) md:from-55% md:to-transparent"
        : "md:bg-linear-to-l md:from-(--app-hover) md:from-55% md:to-transparent",
  );
  return (
    // min-w-0: a grid item, so a long conversation title truncates instead of running off the edge.
    <div className="min-w-0">
      <div className="group/bot relative flex items-center gap-0.5">
        <Link
          aria-current={active ? "page" : undefined}
          className={cn(
            workspace
              ? // #692 etapa 2: 40px, a 26px face, the name at 13.5 and the hour at 11.5.
                "flex h-10 w-full min-w-0 items-center gap-[10px] rounded-[10px] px-2 text-left text-[13.5px] leading-[1.25] font-semibold text-(--text-strong) outline-none transition-colors hover:bg-(--bg-hover) focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-full"
              : [
                  navItem,
                  "min-h-11 gap-2.5 px-2.5 py-1 text-(length:--app-text-row) text-(--app-dot-ink) hover:bg-(--app-hover)",
                  // The row's drawings are the avatar, which keeps its own size, and the pin, which is small.
                  "[&_svg]:size-full",
                ],
            active &&
              (workspace
                ? "bg-(--bg-hover) hover:bg-(--bg-hover)"
                : "bg-(--app-active) hover:bg-(--app-active)"),
            // With its menu open the row stays lit, so the menu reads as the row's.
            !active &&
              (workspace
                ? "group-has-[[aria-expanded=true]]/bot:bg-(--bg-hover)"
                : "group-has-[[aria-expanded=true]]/bot:bg-(--app-hover)"),
          )}
          data-testid="app-bot"
          title={agent.title ? `${agent.name} — ${agent.title}` : agent.name}
          onClick={openMainClick}
          {...mainLink}
        >
          {/* The Bot's own avatar; hidden so the row is named once. */}
          {workspace ? (
            <>
              {/*
               * UI-V2: an 18px avatar with the status dot of what the agent is doing. The face's
               * own badges are drawn at 28px and more; at this size one dot says it, in the
               * colour of the state (the words are for a screen reader, below).
               */}
              <span aria-hidden className="relative flex size-[26px] shrink-0">
                <AgentFace
                  imageUrl={agent.avatarImageUrl}
                  name={agent.name}
                  seed={agent.avatarSeed}
                  size={26}
                />
                {/*
                 * #679: a working Bot is ringed. An arc in the brand colour turns around the whole
                 * face, seen at a glance down the list and unlike anything else in a row (three dots
                 * by the time read as the row's "…" menu on a phone, a larger dot was too quiet).
                 * Reduced motion draws the whole ring, still. The dot keeps saying the state.
                 */}
                {state === "working" && !attention?.paused ? (
                  <span
                    className="pointer-events-none absolute -inset-[3px] rounded-full border-2 border-(--ws-brand)/20 border-t-(--ws-brand) border-r-(--ws-brand) motion-safe:animate-spin motion-safe:[animation-duration:1.2s] motion-reduce:border-(--ws-brand)"
                    data-testid="ws-bot-working"
                  />
                ) : null}
                {/*
                 * THE RING IS THE ONLY MARK OF WORK (CEO, 04/12). A working Bot gets the brand arc
                 * and nothing else; waiting and error keep their point because they say something
                 * the person must act on; an idle Bot has no mark at all.
                 */}
                {attention?.paused ||
                state === "waiting" ||
                state === "error" ? (
                  <span
                    className={cn(
                      "absolute -top-[1.5px] -right-[1.5px] size-[6px] rounded-full ring-[1.5px] ring-(--ws-sidebar)",
                      active && "ring-(--ws-row-active)",
                      attention?.paused
                        ? "bg-(--ws-offline)"
                        : state === "waiting"
                          ? "bg-(--ws-away)"
                          : "bg-(--destructive)",
                    )}
                    data-state={state}
                    data-testid="ws-bot-dot"
                  />
                ) : null}
              </span>
              <BotRowName name={agent.name} title={agent.title} />
              {working ? (
                <span className="sr-only">{t("Working…")}</span>
              ) : null}
              {lastAt ? (
                <span
                  className="shrink-0 text-[11.5px] font-normal whitespace-nowrap text-(--text-faint) tabular-nums"
                  data-testid="ws-bot-time"
                >
                  {agoLabel(lastAt).toLocaleLowerCase(i18n.language)}
                </span>
              ) : null}
            </>
          ) : (
            <>
              <span aria-hidden className="contents">
                <AgentFace
                  imageUrl={agent.avatarImageUrl}
                  name={agent.name}
                  seed={agent.avatarSeed}
                  size={28}
                  state={state}
                />
              </span>
              {/*
               * The name, and under it what the Bot is for (its title: "CTO", "Frontend & UI/UX"). Two
               * lines rather than one, because the column is 220px and a name and a title side by side
               * cut both. A Bot with no title is the one-line row it was.
               */}
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate">{agent.name}</span>
                {agent.title ? (
                  <span
                    className="truncate text-[11px] leading-[1.3] text-(--app-faint)"
                    data-testid="app-bot-title"
                  >
                    {agent.title}
                  </span>
                ) : null}
              </span>
            </>
          )}
          {/* The "Pinned" group above says it, so the row draws no marker; a screen reader still hears it. */}
          {pinned ? <span className="sr-only">{t("Pinned")}</span> : null}
          {state === "idle" ? null : (
            <span className="sr-only">{t(STATE_LABELS[state])}</span>
          )}
        </Link>
        <div className={actions}>
          <DropdownMenu>
            <DropdownMenuTrigger
              render={(props) => (
                <IconAction
                  {...props}
                  data-testid="app-bot-more"
                  label={t("Options for {{name}}", { name: agent.name })}
                >
                  <icons.action.more size={15} />
                </IconAction>
              )}
            />
            <DropdownMenuContent
              align="end"
              className="w-60 p-1.5"
              side="bottom"
            >
              <DropdownMenuItem
                className="gap-2.5 px-2.5 py-2"
                data-testid="app-bot-new-subject"
                onClick={() => setNaming(true)}
              >
                <icons.action.newChat size={16} />
                {t("New subject")}
              </DropdownMenuItem>
              {/* Another tab (#307): the agent's conversation, beside the page on screen. */}
              {openInNewTab ? (
                <DropdownMenuItem
                  className="gap-2.5 px-2.5 py-2"
                  data-testid="app-bot-new-tab"
                  onClick={() =>
                    openInNewTab(
                      main
                        ? `/channel/${main.id}`
                        : `/channel/new?agent=${encodeURIComponent(agent.id)}`,
                    )
                  }
                >
                  <icons.action.new size={16} />
                  {t("Open in new tab")}
                </DropdownMenuItem>
              ) : null}
              {/* Pin or let go, and fold the Bot's conversations: items here, not buttons in the row. */}
              <DropdownMenuItem
                aria-label={pinLabel}
                className="gap-2.5 px-2.5 py-2"
                data-testid="app-bot-pin"
                disabled={setPinned.isPending}
                onClick={() =>
                  setPinned.mutate({ agentId: agent.id, pinned: !pinned })
                }
              >
                {pinned ? (
                  <icons.action.unpin size={16} />
                ) : (
                  <icons.action.pin size={16} />
                )}
                {/* The menu is the row's, so it says "Pin"; the name stays in the accessible name. */}
                {pinned ? t("Unpin") : t("Pin")}
              </DropdownMenuItem>
              <DropdownMenuItem
                className="gap-2.5 px-2.5 py-2"
                data-testid="app-bot-threads"
                onClick={onToggle}
              >
                <icons.action.expand
                  className={cn(open && "rotate-90")}
                  size={16}
                />
                {open ? t("Hide conversations") : t("Show conversations")}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuLabel>{t("List order")}</DropdownMenuLabel>
                <DropdownMenuItem
                  className="gap-2.5 px-2.5 py-2"
                  data-testid="app-bot-move-up"
                  disabled={!canMoveUp}
                  onClick={() => onReorder(-1)}
                >
                  <IconArrowUp aria-hidden size={16} />
                  {t("Move up")}
                </DropdownMenuItem>
                <DropdownMenuItem
                  className="gap-2.5 px-2.5 py-2"
                  data-testid="app-bot-move-down"
                  disabled={!canMoveDown}
                  onClick={() => onReorder(1)}
                >
                  <IconArrowDown aria-hidden size={16} />
                  {t("Move down")}
                </DropdownMenuItem>
              </DropdownMenuGroup>
              {sections.length > 0 ? (
                <DropdownMenuGroup>
                  <DropdownMenuLabel>{t("Move to")}</DropdownMenuLabel>
                  <DropdownMenuItem
                    className="gap-2.5 px-2.5 py-2"
                    data-testid="app-bot-move-none"
                    disabled={groupId === null}
                    onClick={() => onMoveToSection(null)}
                  >
                    <icons.navigation.bots size={16} />
                    {t("No section")}
                  </DropdownMenuItem>
                  {sections.map((section) => (
                    <DropdownMenuItem
                      className="gap-2.5 px-2.5 py-2"
                      data-testid="app-bot-move-section"
                      disabled={groupId === section.id}
                      key={section.id}
                      onClick={() => onMoveToSection(section.id)}
                    >
                      <icons.navigation.projects size={16} />
                      <span className="min-w-0 flex-1 truncate">
                        {section.name}
                      </span>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuGroup>
              ) : null}
              <DropdownMenuSeparator />
              <DropdownMenuItem
                aria-label={t("Open {{name}}'s settings", { name: agent.name })}
                className="gap-2.5 px-2.5 py-2"
                onClick={onNavigate}
                render={(props) => (
                  <Link
                    {...props}
                    params={{ agentId: agent.id }}
                    to="/bots/$agentId"
                  />
                )}
              >
                <icons.navigation.settings size={16} />
                {t("Open settings")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      {problem ? (
        <p className="px-3 pb-1 text-[11px] text-destructive" role="alert">
          {problem}
        </p>
      ) : null}
      <NewSubjectDialog
        agent={agent}
        onDone={onNavigate}
        onOpenChange={setNaming}
        open={naming}
      />
      {open ? (
        <div className="mt-0.5 mb-1.5 ml-[22px] border-l border-(--app-line) pl-2">
          {threads.length === 0 ? (
            <p className="px-2.5 py-1.5 text-[12px] text-(--app-faint)">
              {t("No conversations yet.")}
            </p>
          ) : (
            threads.map((channel) => (
              <ThreadRow
                channel={channel}
                key={channel.id}
                main={channel === main}
                onNavigate={onNavigate}
                open={place.channelId === channel.id}
              />
            ))
          )}
        </div>
      ) : null}
    </div>
  );
}

/**
 * The second column's one list: the Bots a person works with. Conversations are not listed for
 * everybody here; each Bot opens its latest one and unfolds the rest on request.
 */
/**
 * The "Buscar" bar at the top of the second column (CEO, 15/11), where the section's heading was.
 * It is a button that opens the search window, drawn like a field so it reads as one; the shortcut
 * is on it so it is learned from the place it is used.
 */
function SearchBar({
  onSearch,
  children,
}: {
  onSearch: () => void;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  // The same combo the listener matches, spelled the way this keyboard spells it: ⌘K or Ctrl K.
  const keys = formatHotkey(getHotkey("search").combo);
  const shortcut = keys[0] === "⌘" ? keys.join("") : keys.join(" ");
  return (
    <div className="mb-3 flex items-center gap-1">
      <button
        className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-[7px] border border-(--app-line) px-2.5 text-left text-(length:--app-text-row) text-(--app-faint) outline-none transition-colors hover:bg-(--app-hover) hover:text-(--app-nav-ink) focus-visible:ring-2 focus-visible:ring-ring"
        data-testid="app-search-trigger"
        onClick={onSearch}
        type="button"
      >
        <icons.action.search aria-hidden className="size-4 shrink-0" />
        <span className="min-w-0 flex-1 truncate">{t("Search")}</span>
        <kbd className="shrink-0 font-sans text-[11px] max-md:hidden">
          {shortcut}
        </kbd>
      </button>
      {children}
    </div>
  );
}

/**
 * The agents' list of the UI-V2 sidebar (#300). It has no box of its own: Spaces and Agents are one
 * area that scrolls (`ws-middle`), under the places, which never leave the screen, and over People
 * and the account, which are always whole. The "Agents" title sticks to the top of the area.
 *
 *  - a soft fade on the bottom edge only while there is more below;
 *  - on opening, and when another agent becomes the page, the row of the agent on screen (or, with
 *    none, of one that is working) is scrolled into view;
 *  - dragging near an edge scrolls the area (the browser does it for a page, not for a box in one),
 *    so the drag that reorders (#295) reaches every row.
 */
const FADE = 22;
/** The sticky "Agents" title the rows slide under. */
const STICKY = 30;

/** What scrolls around the list: the middle area, or the whole column on a very short window. */
function scrollerOf(el: HTMLElement): HTMLElement | null {
  // The workspace list is its own scroller (#324): the agent rows move inside it, while Spaces
  // above and the profile below stay where they are.
  if (el.scrollHeight > el.clientHeight + 1) return el;
  const middle = el.closest<HTMLElement>('[data-testid="ws-middle"]');
  if (middle && middle.scrollHeight > middle.clientHeight + 1) return middle;
  return el.closest<HTMLElement>('[data-testid="ws-scroll"]') ?? middle;
}

function AgentListFrame({
  workspace,
  focusKey,
  children,
}: {
  workspace: boolean;
  /** Changes when the agent to keep in view changes. */
  focusKey: string;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  // The person has scrolled or pressed in the area themselves: what they did stands.
  const touched = useRef(false);
  // A working agent has been brought into view once (there was none on screen to follow).
  const placed = useRef(false);
  const [edges, setEdges] = useState({ top: false, bottom: false });
  const measure = () => {
    const el = box.current;
    const scroller = el ? scrollerOf(el) : null;
    if (!scroller) return;
    const top = scroller.scrollTop > 1;
    const bottom =
      scroller.scrollTop + scroller.clientHeight < scroller.scrollHeight - 1;
    setEdges((current) =>
      current.top === top && current.bottom === bottom
        ? current
        : { top, bottom },
    );
  };
  // Another agent to follow: the person's hold on the scroll is let go.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `focusKey` stands for "another agent to keep in view".
  useEffect(() => {
    touched.current = false;
  }, [focusKey]);
  /*
   * After every render, because rows come and go as agents load, and an arrangement that arrives
   * late reorders them, and again when the area is resized (the window, the title bar): the agent
   * on screen (or, with none, one that is working) is kept whole in the area until the person
   * scrolls by themselves.
   */
  const place = (onNavigation = false) => {
    const el = box.current;
    if (!workspace || !el) return;
    const scroller = scrollerOf(el);
    const rowOf = (node: Element | null) =>
      node?.closest('[data-testid="app-bot"]') ?? null;
    const active = el.querySelector(
      '[data-testid="app-bot"][aria-current="page"]',
    );
    const working = placed.current
      ? null
      : rowOf(
          el.querySelector('[data-testid="ws-bot-dot"][data-state="working"]'),
        );
    const target = active ?? working;
    if (target && scroller && !touched.current) {
      const area = scroller.getBoundingClientRect();
      const row = target.getBoundingClientRect();
      // Whole row, clear of the sticky title above (when the middle is the scroller) and of the
      // fade below. The agent list is its own scroller now, and its title is outside it.
      const top = area.top + (scroller === el ? 0 : STICKY);
      const bottom = area.bottom - FADE - 2;
      if (row.top < top || row.bottom > bottom) {
        const wanted =
          scroller.scrollTop +
          (row.top < top ? row.top - top - 4 : row.bottom - bottom + 4);
        // Scrolling down never stops in the middle of Spaces (its title cut): it goes to where
        // "Agents" begins, so a section title is either whole or gone.
        const section = el.closest("section");
        const begins = section
          ? section.getBoundingClientRect().top - area.top + scroller.scrollTop
          : 0;
        scroller.scrollTop =
          wanted > scroller.scrollTop ? Math.max(wanted, begins) : wanted;
      }
      if (!active) placed.current = true;
    }
    // A page with no agent in it (and no one working to follow): the sidebar is as on a first
    // visit, at its top, not wherever the last page left it.
    if (onNavigation && !target && scroller) {
      scroller.scrollTop = 0;
      const column = el.closest<HTMLElement>('[data-testid="ws-scroll"]');
      if (column) column.scrollTop = 0;
    }
    measure();
  };
  const placeNow = useRef(place);
  placeNow.current = place;
  const href = useRouterState({ select: (state) => state.location.href });
  const lastHref = useRef(href);
  useLayoutEffect(() => {
    const navigated = lastHref.current !== href;
    lastHref.current = href;
    // Another page (also another tab): the person's hold on the scroll is let go, as on any
    // navigation, and the sidebar is placed again: at the top, or as little as shows the agent.
    if (navigated) {
      touched.current = false;
      placed.current = false;
    }
    place(navigated);
  });
  // The area's height follows the window's, so the fade is measured again when it resizes, and a
  // hand on the scroll (wheel, touch, keys, pointer) is the person's to keep.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `measure` only reads the area.
  useEffect(() => {
    const el = box.current;
    if (!workspace || !el) return;
    const middle = el.closest<HTMLElement>('[data-testid="ws-middle"]');
    const column = el.closest<HTMLElement>('[data-testid="ws-scroll"]');
    const hold = () => {
      touched.current = true;
    };
    const targets = [el, middle, column].filter(Boolean) as HTMLElement[];
    for (const target of targets) {
      for (const name of ["wheel", "touchstart", "pointerdown", "keydown"])
        target.addEventListener(name, hold, { passive: true });
      target.addEventListener("scroll", measure, { passive: true });
    }
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(() => placeNow.current());
    if (middle) observer?.observe(middle);
    return () => {
      for (const target of targets) {
        for (const name of ["wheel", "touchstart", "pointerdown", "keydown"])
          target.removeEventListener(name, hold);
        target.removeEventListener("scroll", measure);
      }
      observer?.disconnect();
    };
  }, [workspace]);
  if (!workspace) return <>{children}</>;
  return (
    <div
      className="mt-0.5 min-h-0 flex-1 overflow-y-auto overscroll-contain [scrollbar-width:thin]"
      data-fade-bottom={edges.bottom ? "" : undefined}
      data-fade-top={edges.top ? "" : undefined}
      data-testid="ws-agent-list"
      onDragOverCapture={(event) => {
        // Rows stop the event for their own drop target, so this listens before them.
        const el = box.current;
        const scroller = el ? scrollerOf(el) : null;
        if (!scroller) return;
        const rect = scroller.getBoundingClientRect();
        if (event.clientY < rect.top + 28 + STICKY) scroller.scrollTop -= 12;
        else if (event.clientY > rect.bottom - 28) scroller.scrollTop += 12;
      }}
      ref={box}
    >
      {children}
      {edges.bottom ? (
        <div
          aria-hidden="true"
          className="pointer-events-none sticky inset-x-0 bottom-0 z-10 -mt-5 h-5 bg-gradient-to-t from-(--app-sidebar) to-transparent"
          data-testid="ws-agent-list-fade-bottom"
        />
      ) : null}
    </div>
  );
}

export function BotsSection({
  place,
  channels,
  onNavigate,
  newChat,
  drawer,
  onSearch,
  look = "classic",
  compact = false,
}: {
  /** `workspace` is the UI-V2 sidebar's list (#300): no search bar here, its rows are the new ones. */
  look?: "classic" | "workspace";
  /** The compact "em foco" look shows more rows before the fold. */
  compact?: boolean;
  onSearch: () => void;
  place: Place;
  channels: ChannelSummary[] | undefined;
  onNavigate: () => void;
  newChat: LinkProps;
  drawer: boolean;
}) {
  const agents = useQuery(agentListQueryOptions());
  const attention = useQuery(botAttentionQueryOptions());
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  const workspace = workspaceModeOf(capabilities.data);
  const preferences = useQuery({
    ...agentListPreferencesQueryOptions(workspace),
    enabled: capabilities.isSuccess,
  });
  const save = useMutation(
    saveAgentListPreferencesMutationOptions(queryClient, workspace),
  );
  const attentionById = new Map(
    (attention.data ?? []).map((bot) => [bot.agentId, bot]),
  );
  const { t } = useTranslation();
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(new Set());
  /*
   * #692 etapa 2: an open section shows five rows, then "Mostrar mais N"; each press adds twenty.
   * A list that never grows past the fold keeps the person's whole workspace one glance long.
   */
  const [shown, setShown] = useState<Readonly<Record<string, number>>>({});
  const visibleOf = (id: string) => shown[id] ?? (compact ? 9 : 4);
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<DragTarget | null>(null);
  const [sectionDialog, setSectionDialog] = useState<SectionDialogState>(null);
  /*
   * #679: the pinned ones first, in their own order, then everyone else by when it was last
   * answered. The arrangement saved by hand still wins (`arrangeAgentList`), and this is the order
   * it starts from and the one a Bot joins at the end.
   */
  const dots = agents.data ? agentsInSidebarOrder(agents.data, channels) : [];
  // How many lead the list as "pinned" (what the roster calls pinned, assigned Bots included).
  const pinnedCount = agents.data ? groupRoster(agents.data).pinned.length : 0;
  const saved = preferences.data;
  /*
   * With no saved arrangement the skin keeps its roster order — pinned first, then yours, then
   * shared — rather than the order the server happened to list. The server still sends an order so
   * the response is complete, and the person's first drag writes this one down.
   */
  const effective =
    saved?.isDefault === true
      ? { ...saved, sections: [], order: dots.map((agent) => agent.id) }
      : saved;
  const groups = arrangeAgentList(dots, effective);
  const customSections = effective?.sections ?? [];
  const hasSections = customSections.length > 0;
  const looseCount =
    groups.find((candidate) => candidate.id === null)?.agents.length ?? 0;
  const [looseCollapsed, setLooseCollapsed] = useLooseCollapsed();
  const defaultOrder = effective === undefined || effective.isDefault;
  const canArrange = saved !== undefined && !save.isPending;
  const bots = useNavigationItems()
    .filter(isNavigationLink)
    .find((item) => item.id === "bots");
  const toggle = (id: string) =>
    setUnfolded((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const persist = (edit: AgentListEdit) => {
    if (
      !effective ||
      !canArrange ||
      sameAgentListEdit(edit, {
        sections: effective.sections,
        order: effective.order,
      })
    )
      return;
    save.mutate({
      workspace,
      sections: edit.sections,
      order: edit.order,
    });
  };
  const apply = (edit: AgentListEdit | undefined) => {
    if (edit) persist(edit);
  };
  const drop = (target: DragTarget) => {
    if (!dragging || !effective) return;
    const next = moveAgent(
      effective,
      dragging,
      target.groupId,
      target.beforeId,
    );
    setDragging(null);
    setOver(null);
    persist(next);
  };
  const dropTargetProps = (groupId: string | null) => ({
    onDragOver: (event: React.DragEvent) => {
      if (!dragging) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
      setOver({ groupId, beforeId: null });
    },
    onDrop: (event: React.DragEvent) => {
      event.preventDefault();
      drop({ groupId, beforeId: null });
    },
  });
  const isOver = (groupId: string | null, beforeId: string | null) =>
    over?.groupId === groupId && over.beforeId === beforeId;

  const row = (agent: AgentProfile, group: AgentListGroup, index: number) => {
    const canMoveUp = index > 0;
    const canMoveDown = index < group.agents.length - 1;
    return (
      // biome-ignore lint/a11y/noStaticElementInteractions: the wrapper is the drop target for ordering; the row's link and menu are the controls.
      <div
        className={cn(
          "group/bot relative min-w-0 cursor-grab active:cursor-grabbing",
          dragging === agent.id && "opacity-40",
        )}
        data-agent-id={agent.id}
        data-dragging={dragging === agent.id ? "" : undefined}
        data-testid="app-bot-drag"
        draggable={canArrange}
        key={agent.id}
        onDragEnd={() => {
          setDragging(null);
          setOver(null);
        }}
        onDragOver={(event) => {
          if (!canArrange || !dragging || dragging === agent.id) return;
          event.preventDefault();
          event.stopPropagation();
          if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
          setOver({ groupId: group.id, beforeId: agent.id });
        }}
        onDrop={(event) => {
          event.preventDefault();
          event.stopPropagation();
          drop({ groupId: group.id, beforeId: agent.id });
        }}
        onDragStart={(event) => {
          if (!canArrange) return;
          event.dataTransfer?.setData("text/plain", agent.id);
          if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
          setDragging(agent.id);
        }}
      >
        {isOver(group.id, agent.id) ? (
          <span
            aria-hidden
            className="pointer-events-none absolute inset-x-2 -top-0.5 z-10 h-0.5 rounded-full bg-primary"
          />
        ) : null}
        <BotRow
          active={place.section === "chat" && place.botId === agent.id}
          agent={agent}
          attention={attentionById.get(agent.id)}
          canMoveDown={canMoveDown && canArrange}
          canMoveUp={canMoveUp && canArrange}
          channels={channels}
          groupId={group.id}
          look={look}
          onNavigate={onNavigate}
          onReorder={(direction) =>
            apply(
              moveAgentWithinGroup(
                effective ?? { sections: [], order: [] },
                group,
                agent.id,
                direction,
              ),
            )
          }
          onMoveToSection={(sectionId) =>
            apply(
              moveAgent(
                effective ?? { sections: [], order: [] },
                agent.id,
                sectionId,
              ),
            )
          }
          onToggle={() => toggle(agent.id)}
          open={unfolded.has(agent.id)}
          place={place}
          sections={customSections}
        />
      </div>
    );
  };

  const rows = (group: AgentListGroup, limit?: number) => (
    <>
      {group.agents.slice(0, limit).map((agent, index) => (
        <Fragment key={agent.id}>
          {!hasSections && defaultOrder && index === 0 && pinnedCount > 0 ? (
            <p
              className="px-2.5 pt-0.5 pb-1 text-(length:--app-text-label) font-medium text-(--app-label)"
              data-testid="app-pinned-label"
            >
              {t("Pinned agents")}
            </p>
          ) : null}
          {!hasSections &&
          defaultOrder &&
          index === pinnedCount &&
          pinnedCount > 0 ? (
            <div
              aria-hidden
              className="mt-2 border-t border-(--app-line) pt-2"
            />
          ) : null}
          {row(agent, group, index)}
        </Fragment>
      ))}
    </>
  );

  return (
    <section
      aria-label={t("Agents")}
      className={
        look === "workspace"
          ? "group/agents flex min-h-0 flex-1 flex-col"
          : undefined
      }
    >
      {look === "workspace" ? null : (
        <SearchBar onSearch={onSearch}>
          {drawer ? null : (
            /*
             * The one "+" of the desktop frame (CEO, 15/11: it left the rail, "it is already in the
             * second column"), beside the search. It is the whole menu — a chat, a Bot, a project —
             * because the rail's was the one that offered the rest. The phone's drawer has its own
             * beside "New chat", so none is drawn twice.
             */
            <CreateMenu
              newChat={newChat}
              onNavigate={onNavigate}
              side="bottom"
              trigger={{
                className:
                  "grid size-9 shrink-0 place-items-center rounded-[7px] text-(--icon-ink) outline-none hover:bg-(--app-hover) hover:text-(--icon-ink-active) focus-visible:ring-2 focus-visible:ring-ring [&_svg.app-icon]:size-4",
              }}
            />
          )}
        </SearchBar>
      )}
      <AgentListFrame
        focusKey={`${place.botId ?? ""}:${dots.length}`}
        workspace={look === "workspace"}
      >
        {agents.isPending ? (
          <LoadingRows />
        ) : agents.error && agents.data === undefined ? (
          <LoadError
            className="px-3.5 py-1.5"
            message={t("Couldn't load your agents.")}
            onRetry={() => void agents.refetch()}
            retrying={agents.isFetching}
          />
        ) : dots.length === 0 ? (
          <p className="px-3.5 py-1.5 text-[12px] leading-relaxed text-(--app-faint)">
            {t("No agents yet. Use + to create one.")}
          </p>
        ) : (
          <nav
            aria-label={t("Your agents")}
            className={cn(
              // minmax(0, 1fr): a folded header's faces and count must not widen the column (#843).
              "grid grid-cols-[minmax(0,1fr)]",
              look === "workspace" ? "gap-0.5" : "gap-[3px]",
            )}
          >
            {hasSections
              ? customSections.map((section) => {
                  const group =
                    groups.find((candidate) => candidate.id === section.id) ??
                    ({
                      id: section.id,
                      name: section.name,
                      collapsed: section.collapsed,
                      agents: [],
                    } satisfies AgentListGroup);
                  return (
                    <section
                      aria-label={section.name}
                      className={cn(
                        "mt-2 rounded-[7px]",
                        isOver(section.id, null) && "bg-(--app-hover)",
                      )}
                      data-section-id={section.id}
                      data-testid="app-agent-section"
                      key={section.id}
                      {...dropTargetProps(section.id)}
                    >
                      <SectionHeader
                        agents={group.agents}
                        canMoveDown={
                          canArrange && customSections.at(-1)?.id !== section.id
                        }
                        canMoveUp={
                          canArrange && customSections[0]?.id !== section.id
                        }
                        count={group.agents.length}
                        onDelete={() =>
                          effective &&
                          apply(deleteAgentSection(effective, section.id))
                        }
                        onMove={(direction) =>
                          effective &&
                          apply(
                            moveAgentSection(effective, section.id, direction),
                          )
                        }
                        onRename={() =>
                          setSectionDialog({ mode: "rename", section })
                        }
                        look={look}
                        onToggle={() =>
                          effective &&
                          apply(
                            setAgentSectionCollapsed(
                              effective,
                              section.id,
                              !section.collapsed,
                            ),
                          )
                        }
                        section={section}
                      />
                      <SectionBody open={!section.collapsed}>
                        <div className="grid grid-cols-[minmax(0,1fr)] gap-0">
                          {rows(group, visibleOf(section.id))}
                          {group.agents.length > visibleOf(section.id) ? (
                            <ShowMore
                              onClick={() =>
                                setShown((current) => ({
                                  ...current,
                                  [section.id]: visibleOf(section.id) + 20,
                                }))
                              }
                              remaining={
                                group.agents.length - visibleOf(section.id)
                              }
                            />
                          ) : null}
                          {group.agents.length === 0 ? (
                            <p className="px-3 py-1.5 text-[11px] text-(--app-faint)">
                              {t("Drag an agent here.")}
                            </p>
                          ) : null}
                        </div>
                      </SectionBody>
                    </section>
                  );
                })
              : null}
            {hasSections ? (
              <section
                aria-label={t("No section")}
                className={cn(
                  "mt-3 rounded-[7px]",
                  isOver(null, null) && "bg-(--app-hover)",
                )}
                data-testid="app-agent-loose"
                {...dropTargetProps(null)}
              >
                <SectionHeader
                  agents={
                    groups.find((candidate) => candidate.id === null)?.agents ??
                    []
                  }
                  count={looseCount}
                  look={look}
                  onToggle={() => setLooseCollapsed(!looseCollapsed)}
                  section={{ name: t("No section"), collapsed: looseCollapsed }}
                />
                <SectionBody open={!looseCollapsed}>
                  <div className="grid grid-cols-[minmax(0,1fr)] gap-0">
                    {rows(
                      groups.find((candidate) => candidate.id === null) ?? {
                        id: null,
                        name: "",
                        collapsed: false,
                        agents: [],
                      },
                      visibleOf("loose"),
                    )}
                    {looseCount > visibleOf("loose") ? (
                      <ShowMore
                        onClick={() =>
                          setShown((current) => ({
                            ...current,
                            loose: visibleOf("loose") + 20,
                          }))
                        }
                        remaining={looseCount - visibleOf("loose")}
                      />
                    ) : null}
                    {looseCount === 0 ? (
                      <p className="px-3 py-1.5 text-[11px] text-(--app-faint)">
                        {t("Drag an agent here.")}
                      </p>
                    ) : null}
                  </div>
                </SectionBody>
              </section>
            ) : (
              /*
               * A list with no sections keeps every row: it is the whole roster, and the column
               * already scrolls inside itself. The five-row fold belongs to the named sections
               * below, where the reference draws it (#692 etapa 2).
               */
              rows(
                groups[0] ?? {
                  id: null,
                  name: "",
                  collapsed: false,
                  agents: dots,
                },
              )
            )}
          </nav>
        )}
        {saved !== undefined && dots.length > 0 ? (
          <button
            className={cn(
              navItem,
              "mt-1 gap-1.5 px-2.5 py-1 text-[12px] text-(--text-faint)",
            )}
            data-testid="app-agent-new-section"
            disabled={!canArrange}
            onClick={() => setSectionDialog({ mode: "create" })}
            type="button"
          >
            <icons.action.new className="size-4" />
            <span className="min-w-0 flex-1 truncate">{t("New section")}</span>
          </button>
        ) : null}
      </AgentListFrame>
      {preferences.isError ? (
        <p className="px-3 pb-1 text-[11px] text-destructive" role="alert">
          {t("Couldn't load the order of your agents.")}
        </p>
      ) : null}
      {save.error ? (
        <p className="px-3 pb-1 text-[11px] text-destructive" role="alert">
          {save.error instanceof Error
            ? save.error.message
            : t("Couldn't save the order of your agents.")}
        </p>
      ) : null}
      {bots && drawer ? (
        // The Bots destination, from the shared list, closing the list of Bots above it. Only the
        // phone's drawer draws it: at desktop width Agents is the rail's first place (CEO, 15/11),
        // and the row repeated it.
        <Link
          activeOptions={{ exact: true }}
          activeProps={{ className: navItemActive, "aria-current": "page" }}
          className={cn(navItem, "mt-[3px] py-2.5 text-(--app-dot-ink)")}
          onClick={onNavigate}
          to={bots.to}
        >
          <bots.icon />
          <span className="min-w-0 flex-1 truncate">{t("All agents")}</span>
        </Link>
      ) : null}
      <SectionNameDialog
        initialName={
          sectionDialog?.mode === "rename" ? sectionDialog.section.name : ""
        }
        key={
          sectionDialog?.mode === "rename"
            ? `rename-${sectionDialog.section.id}`
            : "new"
        }
        onOpenChange={(open) => {
          if (!open) setSectionDialog(null);
        }}
        onSubmit={(name) => {
          if (!effective) return;
          if (sectionDialog?.mode === "rename") {
            apply(
              renameAgentSection(effective, sectionDialog.section.id, name),
            );
          } else {
            apply(
              addAgentSection(effective, {
                id: newId(),
                name,
                collapsed: false,
                agentIds: [],
              }),
            );
          }
          setSectionDialog(null);
        }}
        open={sectionDialog !== null}
        title={
          sectionDialog?.mode === "rename"
            ? t("Rename section")
            : t("New section")
        }
      />
    </section>
  );
}

/** Where "No section" remembers that it is folded (it has no row on the server, unlike a named section). */
export const LOOSE_COLLAPSED_KEY = "turno.sidebar.looseCollapsed";

/**
 * Whether "No section" is folded, remembered across reloads. It starts open: only the stored `1`
 * folds it, so a missing, unreadable or foreign value never hides the agents.
 */
function useLooseCollapsed() {
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return window.localStorage.getItem(LOOSE_COLLAPSED_KEY) === "1";
    } catch {
      return false;
    }
  });
  const set = (next: boolean) => {
    setCollapsed(next);
    try {
      window.localStorage.setItem(LOOSE_COLLAPSED_KEY, next ? "1" : "0");
    } catch {
      // Storage unavailable (private mode): it still folds for this visit.
    }
  };
  return [collapsed, set] as const;
}

type DragTarget = {
  groupId: string | null;
  beforeId: string | null;
};

type SectionDialogState =
  | { mode: "create" }
  | { mode: "rename"; section: AgentListSection }
  | null;

/**
 * The header of a folder in the agent list: the arrow, the name and the count, with the section's
 * "…" menu. "No section" is the same header without the menu (it can't be renamed, moved or
 * deleted), so the menu's callbacks are all optional and the menu is drawn only when they are given.
 */
/** "Mostrar mais N" under an open section (#692 etapa 2): 28px, indented to the row's text. */
function ShowMore({
  onClick,
  remaining,
}: {
  onClick: () => void;
  remaining: number;
}) {
  const { t } = useTranslation();
  return (
    <button
      className="flex h-7 w-full items-center pr-2 pl-[44px] text-left text-[12px] font-medium text-(--text-faint) outline-none transition-colors hover:text-(--text-strong) focus-visible:ring-2 focus-visible:ring-ring"
      data-testid="ws-show-more"
      onClick={onClick}
      type="button"
    >
      {t("Show more")} {remaining > 99 ? "99+" : remaining}
    </button>
  );
}

/**
 * A section's rows, opening and closing by height (#843): the same curve as the conversation's
 * panel, short, no bounce. Reduced motion shows and hides at once.
 */
function SectionBody({
  open,
  children,
}: {
  open: boolean;
  children: ReactNode;
}) {
  const reduce = useReducedMotion();
  /*
   * The rows grow by grid track (0fr → 1fr), not to a measured "auto": the rows settle a few
   * pixels taller after their first paint, and a height read at the start left a 16 px jump at
   * the end of the opening. The track follows the content the whole way.
   */
  return (
    <AnimatePresence initial={false}>
      {open ? (
        <motion.div
          animate={{ gridTemplateRows: "1fr", opacity: 1 }}
          className="grid"
          exit={{ gridTemplateRows: "0fr", opacity: 0 }}
          initial={{ gridTemplateRows: "0fr", opacity: 0 }}
          key="body"
          transition={
            reduce
              ? { duration: 0 }
              : {
                  gridTemplateRows: { duration: 0.24, ease: EASE_OUT },
                  opacity: { duration: 0.18, ease: EASE_OUT },
                }
          }
        >
          <div className="min-h-0 overflow-hidden">{children}</div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}

function SectionHeader({
  section,
  count,
  agents = [],
  canMoveUp = false,
  canMoveDown = false,
  look = "classic",
  onToggle,
  onRename,
  onMove,
  onDelete,
}: {
  section: Pick<AgentListSection, "name" | "collapsed">;
  count: number;
  /** The section's Bots, for the stacked faces of the folded header (#692 etapa 2). */
  agents?: readonly AgentProfile[];
  canMoveUp?: boolean;
  canMoveDown?: boolean;
  look?: "classic" | "workspace";
  onToggle: () => void;
  onRename?: () => void;
  onMove?: (direction: -1 | 1) => void;
  onDelete?: () => void;
}) {
  const { t } = useTranslation();
  const workspace = look === "workspace";
  const label = count > 99 ? "99+" : count;
  const menu =
    onRename && onMove && onDelete ? (
      <DropdownMenu>
        <DropdownMenuTrigger
          render={(props) => (
            <IconAction
              {...props}
              className={workspace ? "size-[22px] shrink-0" : undefined}
              data-testid="app-agent-section-menu"
              label={t("Options for {{name}}", { name: section.name })}
            >
              <icons.action.more size={14} />
            </IconAction>
          )}
        />
        <DropdownMenuContent align="end" className="w-56 p-1.5" side="bottom">
          <DropdownMenuItem className="gap-2.5 px-2.5 py-2" onClick={onRename}>
            <icons.action.rename size={16} />
            {t("Rename section")}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            className="gap-2.5 px-2.5 py-2"
            disabled={!canMoveUp}
            onClick={() => onMove?.(-1)}
          >
            <IconArrowUp aria-hidden size={16} />
            {t("Move section up")}
          </DropdownMenuItem>
          <DropdownMenuItem
            className="gap-2.5 px-2.5 py-2"
            disabled={!canMoveDown}
            onClick={() => onMove?.(1)}
          >
            <IconArrowDown aria-hidden size={16} />
            {t("Move section down")}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            className="gap-2.5 px-2.5 py-2"
            onClick={onDelete}
            variant="destructive"
          >
            <icons.action.remove size={16} />
            {t("Delete section")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    ) : (
      // No menu here (the loose group): keep the button's width so the counts line up.
      <span
        aria-hidden
        className={workspace ? "size-[22px] shrink-0" : "size-7 shrink-0"}
        data-testid="app-agent-section-menu-gap"
      />
    );

  if (workspace)
    return (
      <div
        className={cn(
          "group/section flex h-[30px] items-center gap-1 rounded-[8px] pr-1.5 pl-2",
          // The open header is the reference's grey band; a folded one sits on the sidebar.
          !section.collapsed && "bg-(--bg-hover)",
        )}
        data-testid="ws-section-header"
      >
        <button
          aria-expanded={!section.collapsed}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
          data-testid="app-agent-section-toggle"
          onClick={onToggle}
          type="button"
        >
          <IconChevronRight
            aria-hidden
            className={cn(
              "size-3 shrink-0 text-(--icon-default) transition-transform duration-200 ease-out motion-reduce:transition-none",
              !section.collapsed && "rotate-90",
            )}
            size={12}
          />
          <span className="min-w-0 flex-1 truncate text-[12.5px] leading-[18px] font-semibold text-(--text-muted)">
            {section.name}
          </span>
          {section.collapsed && agents.length > 0 ? (
            <span className="flex shrink-0 items-center">
              {agents.slice(0, 3).map((agent, index) => (
                <span
                  className={cn(
                    "relative flex size-4 shrink-0",
                    index < Math.min(agents.length, 3) - 1 && "mr-[-5px]",
                  )}
                  key={agent.id}
                >
                  <AgentFace
                    imageUrl={agent.avatarImageUrl}
                    name={agent.name}
                    seed={agent.avatarSeed}
                    size={16}
                  />
                </span>
              ))}
              {agents.length > 3 ? (
                <span className="ml-1 text-[10.5px] leading-none tabular-nums text-(--text-faint)">
                  +{agents.length - 3}
                </span>
              ) : null}
            </span>
          ) : null}
          <span
            className="shrink-0 rounded-full bg-(--bg-muted) px-[6px] py-px text-[11px] leading-[1.5] tabular-nums text-(--text-muted)"
            data-testid="ws-section-count"
          >
            {label}
          </span>
        </button>
        {menu}
      </div>
    );

  return (
    <div className="group/section mb-[5px] flex min-h-[26px] items-center justify-between gap-1 pr-[3px] pl-1.5">
      <button
        aria-expanded={!section.collapsed}
        className="flex min-w-0 flex-1 items-center gap-1.5 rounded-[6px] px-1 py-0.5 text-left text-(length:--app-text-label) font-medium text-(--app-label) outline-none hover:text-(--app-nav-ink) focus-visible:ring-2 focus-visible:ring-ring"
        data-testid="app-agent-section-toggle"
        onClick={onToggle}
        type="button"
      >
        <icons.action.expand
          aria-hidden
          className={cn(
            "size-3.5 shrink-0 transition-transform duration-200 ease-out motion-reduce:transition-none",
            !section.collapsed && "rotate-90",
          )}
        />
        <span className="min-w-0 flex-1 truncate">{section.name}</span>
        <span className="text-(--app-faint) text-[10px] tabular-nums">
          {count}
        </span>
      </button>
      {menu}
    </div>
  );
}

function SectionNameDialog({
  open,
  onOpenChange,
  onSubmit,
  initialName,
  title,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (name: string) => void;
  initialName: string;
  title: string;
}) {
  const { t } = useTranslation();
  const formId = useId();
  const [name, setName] = useState(initialName);
  useEffect(() => {
    if (open) setName(initialName);
  }, [open, initialName]);
  const trimmed = name.trim();
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent data-testid="app-agent-section-dialog">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {t(
              "Sections keep your agents together in the sidebar. You can rename or remove one at any time.",
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="mt-4">
          <form
            id={formId}
            onSubmit={(event) => {
              event.preventDefault();
              if (trimmed) onSubmit(trimmed);
            }}
          >
            <Field>
              <FieldLabel htmlFor={`${formId}-name`}>
                {t("Section name")}
              </FieldLabel>
              <Input
                autoComplete="off"
                id={`${formId}-name`}
                maxLength={AGENT_LIST_SECTION_NAME_MAX}
                onChange={(event) => setName(event.target.value)}
                placeholder={t("Product, Sales…")}
                required
                value={name}
              />
            </Field>
          </form>
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button onClick={() => onOpenChange(false)} variant="ghost">
            {t("Cancel")}
          </Button>
          <Button disabled={!trimmed} form={formId} type="submit">
            {t("Save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Customer conversations, apart from the Bots' own. Only an administrator of a company workspace
 * has customers here; solo and personal hide the whole section, as they hide the company pages.
 */
function ClientsSection({
  channels,
  place,
  onNavigate,
}: {
  channels: ChannelSummary[] | undefined;
  place: Place;
  onNavigate: () => void;
}) {
  const { t } = useTranslation();
  const user = useQuery(currentUserQueryOptions());
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  const clients = (channels ?? []).filter((channel) => channel.delivery);
  if (
    user.data?.role !== "admin" ||
    workspaceModeOf(capabilities.data) !== "company" ||
    clients.length === 0
  )
    return null;
  return (
    <section aria-label={t("Clients")} className="mt-5">
      <NavLabel>{t("Clients")}</NavLabel>
      <nav aria-label={t("Customer conversations")} className="grid gap-[3px]">
        {clients.map((channel) => (
          <ThreadRow
            channel={channel}
            key={channel.id}
            onNavigate={onNavigate}
            open={place.channelId === channel.id}
          />
        ))}
      </nav>
    </section>
  );
}

/**
 * Projects in the second column. The list itself is a component so the phone drawer draws exactly
 * the same rows; the section owns only the heading and spacing.
 */
function ProjectsSection({ onNavigate }: { onNavigate: () => void }) {
  const { t } = useTranslation();
  return (
    <section
      aria-label={t("Projects")}
      className="mt-5"
      data-testid="app-projects"
    >
      <NavLabel>{t("Projects")}</NavLabel>
      <ProjectsNav onNavigate={onNavigate} />
    </section>
  );
}

export function ThreadRow({
  channel,
  names,
  open,
  onNavigate,
  main = false,
}: {
  channel: ChannelSummary;
  names?: string;
  open: boolean;
  onNavigate: () => void;
  /** This is the Bot's main conversation: marked ↻, the one "+" and the Bot's row open. */
  main?: boolean;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const setPinned = useMutation(setChannelPinnedMutationOptions(queryClient));
  const [confirming, setConfirming] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [pinProblem, setPinProblem] = useState<string | null>(null);
  const unread = isUnread(channel, open ? channel.id : undefined);
  const title = channel.summary || untitledLine(channel) || channel.name;
  const link: LinkProps =
    channel.agentIds.length > 1
      ? { to: "/group/$channelId", params: { channelId: channel.id } }
      : { to: "/channel/$channelId", params: { channelId: channel.id } };
  return (
    <>
      <ContextMenu>
        <ContextMenuTrigger>
          <Link
            {...link}
            aria-current={open ? "page" : undefined}
            className={cn(
              navItem,
              "mb-0.5 gap-2 px-2.5 py-1.5 text-[13px] text-(--app-nav-ink)",
              open && navItemActive,
            )}
            data-testid="app-thread"
            onClick={onNavigate}
          >
            {/* Nested under its Bot, a conversation needs no chat icon: the title gets the room. */}
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="truncate">{title}</span>
              {names ? (
                <small className="truncate bg-(--app-tag) text-[11px] leading-[1.4] text-(--app-tag-ink)">
                  {names}
                </small>
              ) : null}
            </span>
            {main ? (
              /*
               * ↻, not a pin: a pin is what the person fixed, and the main is the Bot's. It comes
               * back to the same place, which is what the arrow says (CEO, 15/11).
               */
              <icons.action.main
                aria-label={i18n.t("Main conversation")}
                className="size-3.5! text-(--icon-ink-active)"
                data-testid="app-thread-main"
                role="img"
              />
            ) : null}
            {channel.pinned ? (
              <icons.action.pin
                aria-label={i18n.t("Pinned")}
                className="size-3.5! text-(--icon-ink)"
                role="img"
              />
            ) : null}
            {unread ? (
              <span
                aria-label={i18n.t("Unread")}
                className="size-1.5 shrink-0 rounded-full bg-(--app-teal)"
                role="img"
              />
            ) : null}
          </Link>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuItem
            onClick={() => {
              setPinProblem(null);
              setPinned.mutate(
                { channelId: channel.id, pinned: !channel.pinned },
                { onError: (thrown) => setPinProblem(thrown.message) },
              );
            }}
          >
            {channel.pinned ? <icons.action.unpin /> : <icons.action.pin />}
            {channel.pinned ? t("Unpin conversation") : t("Pin conversation")}
          </ContextMenuItem>
          <ContextMenuItem onClick={() => setRenaming(true)}>
            <icons.action.rename />
            {t("Rename conversation")}
          </ContextMenuItem>
          <ContextMenuItem
            onClick={() => setConfirming(true)}
            variant="destructive"
          >
            <icons.action.remove />
            {t("Delete conversation…")}
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
      {pinProblem ? (
        <p className="px-3 pb-1 text-[11px] text-destructive" role="alert">
          {pinProblem}
        </p>
      ) : null}
      <RenameConversationDialog
        channelId={channel.id}
        title={channel.name}
        onOpenChange={setRenaming}
        open={renaming}
      />
      <DeleteConversationDialog
        channelId={channel.id}
        leave={open ? () => navigate({ to: "/" }) : undefined}
        onOpenChange={setConfirming}
        open={confirming}
        title={channel.summary || untitledLine(channel) || ""}
      />
    </>
  );
}

function Count({ value }: { value: number | undefined }) {
  if (!value) return null;
  return (
    <small className="bg-(--app-tag) text-[10px] text-(--app-tag-ink) tabular-nums">
      {value}
    </small>
  );
}

function WorkspaceLinks({
  place,
  onNavigate,
}: {
  place: Place;
  onNavigate: () => void;
}) {
  const { t } = useTranslation();
  const routines = useQuery(routinesQueryOptions());
  // These rows keep the chrome's olive ink; the row you are on only gains the tint.
  const row = (section: string) =>
    cn(
      navItem,
      "text-(--app-dot-ink)",
      place.section === section &&
        "bg-(--app-active) text-(--icon-ink-active) hover:bg-(--app-active) [&_svg.app-icon]:text-(--icon-ink-active)",
    );
  const current = (section: Place["section"]) =>
    place.section === section ? ("page" as const) : undefined;
  /*
   * These rows are the phone drawer's alone. At desktop width every one of them is a button in the
   * rail, and the second column is only the Bots; the drawer has no rail, so it carries them.
   * Bots is the row under the list of Bots above.
   */
  // Routines has its own row above, so the shared list's entry is not drawn twice.
  const navigation = useNavigationItems().filter(
    (item) => item.id !== "bots" && item.id !== "routines",
  );
  return (
    <nav
      aria-label={i18n.t("Workspace")}
      className="mt-auto border-t border-(--app-line) bg-(--app-sidebar) pt-2.5"
    >
      {/*
       * A phone has no rail, and the rail is the only place the usage rings live. The drawer carries
       * them above the workspace rows, so a narrow window can still see the account's quota.
       */}
      <div className="flex min-h-8 items-center gap-2 bg-(--app-sidebar) px-3 py-2 empty:hidden">
        <QuotaRings variant="drawer" />
      </div>
      <Link
        aria-current={current("routines")}
        className={row("routines")}
        onClick={onNavigate}
        to="/routines"
      >
        <Icon icon={icons.navigation.routines} size={20} />
        <span className="min-w-0 flex-1 truncate">{t("Routines")}</span>
        <Count value={routines.data?.routines.length} />
      </Link>
      {/*
       * Projects live in the list above, under the Bots, where a phone's short window folds them
       * away behind a scroll. The drawer names the page as a row of its own, so they can be found.
       */}
      <Link
        aria-current={current("projects")}
        className={row("projects")}
        onClick={onNavigate}
        to="/projects"
      >
        <Icon icon={icons.navigation.projects} size={20} />
        <span className="min-w-0 flex-1 truncate">{t("Projects")}</span>
      </Link>
      {/* OpenBot's own destinations, from the one list every frame reads. */}
      {navigation.map((item) => (
        <NavigationTarget
          aria-current={place.section === item.id ? "page" : undefined}
          className={row(item.id)}
          item={item}
          key={item.id}
          onClick={onNavigate}
        >
          <Icon icon={item.icon} size={20} />
          <span className="min-w-0 flex-1 truncate">{t(item.label)}</span>
          {item.id === "settings" ? <UpdateDot /> : null}
        </NavigationTarget>
      ))}
      <UserRow />
    </nav>
  );
}

export function initialsOf(user: { name?: string | null; email: string }) {
  return (
    user.name
      ?.trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase())
      .join("") || user.email.slice(0, 2).toUpperCase()
  );
}

/** Who is signed in, and the way out. OpenBot's sidebar keeps this in its user menu. */
function UserRow() {
  const user = useQuery(currentUserQueryOptions());
  const navigate = useNavigate();
  const signOut = useMutation(signOutMutationOptions(queryClient));
  const signOutOffered = useSignOutOffered();
  const local = useLocalEvaluation();
  const thisMac = useAccountLabel(user.data, i18n.t("This computer"));
  const account = useAccountAction(thisMac.linked);
  if (!user.data) return null;
  // A single-person install names the Mac, not the development e-mail inside the server (#387).
  const name = local
    ? thisMac.label
    : user.data.name?.trim() || user.data.email;
  const initials = initialsOf(
    local ? { name: thisMac.label, email: thisMac.label } : user.data,
  );
  return (
    <div className="mt-1.5 flex items-center gap-2.5 px-2.5 pt-1.5 md:hidden">
      <span
        aria-hidden
        className="grid size-[29px] shrink-0 place-items-center rounded-full border border-(--app-avatar-line) bg-(--app-avatar) text-[10px] text-(--app-avatar-ink)"
      >
        {initials}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-[12px] text-(--app-muted)">{name}</span>
        <OpenBotVersion className="text-[10px] leading-3 text-(--app-icon)" />
      </span>
      {signOutOffered ? (
        <IconAction
          disabled={signOut.isPending}
          label={i18n.t("Sign out")}
          onClick={async () => {
            const { leaving } = await signOut.mutateAsync();
            // A connected app's window goes to the desktop's setup, not to the web sign-in.
            if (!leaving) await navigate({ to: "/sign" });
          }}
        >
          <Icon icon={icons.action.signOut} size={16} />
        </IconAction>
      ) : local ? (
        <IconAction
          disabled={account.pending}
          label={
            account.linked
              ? i18n.t("Sign out")
              : i18n.t("Sign in to your {{product}} account", {
                  product: appConfig.brand.productName,
                })
          }
          onClick={() => account.run()}
        >
          <Icon
            icon={account.linked ? icons.action.signOut : icons.action.signIn}
            size={16}
          />
        </IconAction>
      ) : null}
    </div>
  );
}

/**
 * The second column: the Bots a person works with and a place for Projects. At desktop width
 * that is all it is; Routines, Memories, Admin and Settings are in the rail. The phone drawer has
 * no rail, so with `drawer` it also starts a chat and carries those destinations.
 */
export function AppSidebarNav({
  place,
  newChat,
  onNavigate,
  onSearch,
  drawer = false,
}: {
  place: Place;
  newChat: LinkProps;
  onNavigate: () => void;
  /** Opens the search window; the second column's first row is the bar that does. */
  onSearch: () => void;
  drawer?: boolean;
}) {
  const { t } = useTranslation();
  const channels = useInfiniteQuery(channelListQueryOptions());
  return (
    /*
     * In OpenBot Desktop on macOS the window's buttons sit over the sidebar's top-left corner
     * (`data-desktop-titlebar`, macOS only), so it then starts 32px lower, below them, level with
     * the rail beside it, and that strip moves the window, as the rail's does (`data-desktop-drag`).
     * The drawer a narrow window opens is this sidebar too.
     */
    <div
      data-desktop-drag=""
      className="flex h-full min-h-0 flex-col px-3 pt-[23px] pb-3 max-md:overflow-y-auto in-data-[desktop-titlebar=overlay]:pt-[55px]"
    >
      <Wordmark drawer={drawer} onNavigate={onNavigate} />
      {drawer ? (
        <div className="mb-[26px] flex items-center gap-1">
          <Link
            {...newChat}
            className={cn(
              navItem,
              "flex-1 text-(--app-new-chat-ink) hover:bg-(--app-hover)",
            )}
            onClick={onNavigate}
          >
            <Icon icon={icons.action.newChat} size={20} />
            <span>{t("New chat")}</span>
          </Link>
          <CreateMenu
            newChat={newChat}
            onNavigate={onNavigate}
            side="bottom"
            trigger={{
              className:
                "grid size-9 shrink-0 place-items-center rounded-lg text-(--icon-ink) outline-none hover:bg-(--app-hover) hover:text-(--icon-ink-active) focus-visible:ring-2 focus-visible:ring-ring",
            }}
          />
        </div>
      ) : null}
      <div
        className={cn(
          "min-h-0 flex-1 overflow-y-auto",
          /*
           * On a phone the list ran under "Routines" and cut the last Bot in half. It scrolls, and
           * its foot fades out over the last 28px, with that much room left under the last row so
           * a short list is never faded and a long one can be scrolled clear (CEO, 15/11).
           */
          drawer &&
            "pb-7 [mask-image:linear-gradient(to_bottom,#000_calc(100%-28px),transparent)]",
        )}
        data-testid="app-sidebar-scroll"
      >
        <BotsSection
          channels={channels.data}
          drawer={drawer}
          newChat={newChat}
          onNavigate={onNavigate}
          onSearch={onSearch}
          place={place}
        />
        <ClientsSection
          channels={channels.data}
          onNavigate={onNavigate}
          place={place}
        />
        <ProjectsSection onNavigate={onNavigate} />
      </div>
      {drawer ? <WorkspaceLinks onNavigate={onNavigate} place={place} /> : null}
    </div>
  );
}
