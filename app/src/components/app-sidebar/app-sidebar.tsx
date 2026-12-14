import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link, type LinkOptions, useParams } from "@tanstack/react-router";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import type * as React from "react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChannelAvatar } from "@/components/channels/avatar";
import { initialsOf } from "@/components/frame/sidebar-nav";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Icon } from "@/components/ui/icon";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  useSidebar,
} from "@/components/ui/sidebar";
import { useAccountLabel } from "@/lib/auth/account";
import { useAccountAction } from "@/lib/auth/account-action";
import { useLocalEvaluation } from "@/lib/auth/local";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { useSignOutOffered } from "@/lib/auth/sign-out-offered";
import { untitledLine } from "@/lib/channels/label";
import {
  type ChannelSearchResult,
  type ChannelSummary,
  channelListQueryOptions,
  channelSearchQueryOptions,
} from "@/lib/channels/queries";
import { useChannelEvents } from "@/lib/channels/use-channel-events";
import { appConfig } from "@/lib/generated/application-config";
import { icons } from "@/lib/icons";
import { EASE_OUT, ENTRANCE_SECONDS } from "@/lib/motion";
import { isNavigationLink, useNavigationItems } from "@/lib/navigation";
import { relativeTimeShort } from "@/lib/relative-time";
import {
  type MessageListEmphasis,
  useMessageListEmphasis,
} from "@/lib/settings/message-list";
import { BotsNavBadge } from "../bot-profile/attention";
import { BrowserNavItem } from "../browser/browser-nav-item";
import { navigationRender } from "../edition/team-features-dialog";
import { OpenBotVersion } from "../layout/openbot-version";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { Channel } from "./channel";
import { ChannelPagination } from "./channel-pagination";
import { useSignOut } from "./use-sign-out";

const appLinkOptions = { to: "/" } satisfies LinkOptions;

const userMenuItemClassName = "gap-2 px-2 py-1.5";

function UserAvatar() {
  const { t } = useTranslation();
  const { data: currentUser } = useQuery(currentUserQueryOptions());
  // The account's initials, not the server's own person: with a Turno account linked, the name
  // beside this circle is the account's, and a "D" from `dev@openbot.local` next to "Ana do Ensaio"
  // is the defect the CEO saw (#391).
  const thisMac = useAccountLabel(currentUser, t("This computer"));
  const local = useLocalEvaluation();
  const person = local
    ? { name: thisMac.label, email: thisMac.label }
    : currentUser;
  const initials = initialsOf(person ?? { email: "" });

  return (
    <div className="size-[28px] shrink-0 bg-muted-foreground/10 text-foreground/70 rounded-full flex items-center justify-center text-xs overflow-hidden">
      {initials}
    </div>
  );
}

/**
 * Cap layout animation because `layout` measures every animated row on each reorder.
 */
const MAX_ANIMATED_ROWS = 60;

/**
 * The roster, narrowed to what the person typed.
 *
 * Matches the channel's name, its summary, its opening and the last message, because those are the
 * things the row can actually show — searching against something invisible returns results a person
 * cannot account for. The opening and the last message are included because one of them is what the
 * second line draws until the conversation has been named. Message history beyond that line is not
 * here to search: it lives in the thread store, and reaching for it is a server endpoint rather than
 * a filter.
 *
 * An empty query returns the input array unchanged rather than a copy, so typing and clearing does
 * not hand `AnimatePresence` a new array identity and restage the whole list.
 */
export function matchingChannels(
  channels: ChannelSummary[] | undefined,
  query: string,
): ChannelSummary[] {
  if (!channels) {
    return [];
  }
  const needle = query.trim().toLowerCase();
  if (!needle) {
    return channels;
  }
  return channels.filter((channel) =>
    [channel.name, channel.summary, channel.opening, channel.lastMessage].some(
      (field) => field?.toLowerCase().includes(needle),
    ),
  );
}

/**
 * Pinned channels first, everything else after, newest activity first within each group.
 *
 * The mirror of a server rule, not the rule itself: the roster query orders pinned-first and its
 * cursor carries the pin, so a pinned channel arrives on page one however long ago it was last
 * spoken in. Sorting here as well is for what happens between refetches — the socket patches a pin
 * onto a loaded row without moving it, and re-sorts a page by recency alone — which is the same
 * reason `byRecency` in use-channel-events.ts mirrors the recency rule. A stable partition, so the
 * recency order inside each group is whatever arrived.
 */
export function pinnedFirst(channels: ChannelSummary[]): ChannelSummary[] {
  return [...channels].sort((a, b) => Number(b.pinned) - Number(a.pinned));
}

/**
 * Whether a Bot has said something this member has not had on screen yet.
 *
 * A Bot's message, and only a Bot's: your own message carries a null agent id and reading your own
 * words needs no marker. ISO-8601 strings compare correctly as strings, which is the same bet the
 * server's recency sort already makes.
 */
export function hasUnseenActivity(channel: ChannelSummary): boolean {
  if (channel.lastMessageAgentId === null || channel.lastMessageAt === null) {
    return false;
  }
  return (
    channel.lastReadAt === null || channel.lastMessageAt > channel.lastReadAt
  );
}

/** Unseen activity somewhere you are not looking. The open channel never shows the dot. */
export function isUnread(
  channel: ChannelSummary,
  openChannelId: string | undefined,
): boolean {
  return channel.id !== openChannelId && hasUnseenActivity(channel);
}

/**
 * A roster row that can animate.
 *
 * Two movements only: a channel that did not exist fades in, and a channel that was just spoken in
 * moves to the top. Nothing else animates, a roster that reacts to being read is a roster that
 * moves under the cursor.
 */
function ChannelRow({
  channel,
  animateOrder,
  emphasis,
}: {
  channel: ChannelSummary;
  animateOrder: boolean;
  emphasis: MessageListEmphasis;
}) {
  const shouldReduceMotion = useReducedMotion();
  // Whether this row is unread, as a boolean, for the same reason `Channel` computes `isOpen`
  // that way: navigating re-renders the rows whose answer changed, not the whole roster.
  const unread = useParams({
    strict: false,
    select: (params) =>
      isUnread(channel, (params as { channelId?: string }).channelId),
  });
  return (
    <motion.div
      animate={{ opacity: 1, transform: "translateY(0px)" }}
      initial={{
        opacity: 0,
        transform: shouldReduceMotion ? "none" : "translateY(-8px)",
      }}
      exit={{ opacity: 0 }}
      layout={animateOrder && !shouldReduceMotion ? "position" : false}
      transition={{ duration: ENTRANCE_SECONDS, ease: EASE_OUT }}
    >
      <Channel
        emphasis={emphasis}
        channelId={channel.id}
        participantIds={channel.agentIds}
        name={channel.name}
        summary={channel.summary ?? undefined}
        untitled={untitledLine(channel)}
        lastMessageAt={
          channel.lastMessageAt
            ? relativeTimeShort(channel.lastMessageAt)
            : undefined
        }
        pinned={channel.pinned}
        canRename={channel.canRename ?? false}
        unread={unread}
        // A turn running, or work the conversation waits on between turns: a hop, a routine.
        busy={(channel.busy ?? false) || (channel.work?.length ?? 0) > 0}
      />
    </motion.div>
  );
}

/**
 * Customer conversations are a different audience: the admin reads them, the customer writes. The
 * server marks them (`delivery`); everything else is a conversation of the person's own.
 */
export function splitClientChannels(channels: ChannelSummary[]) {
  const clients: ChannelSummary[] = [];
  const own: ChannelSummary[] = [];
  for (const channel of channels)
    (channel.delivery ? clients : own).push(channel);
  return { clients, own };
}

/**
 * A message result from the server search: the conversation, the matching words and when.
 *
 * The `[[` / `]]` markers are the server's, not HTML; splitting here keeps the snippet plain text
 * and lets React put the emphasis on the matched words.
 */
function SearchResultRow({
  result,
  participantIds,
}: {
  result: ChannelSearchResult;
  participantIds: string[];
}) {
  const to =
    result.kind === "group" ? "/group/$channelId" : "/channel/$channelId";
  return (
    <Link
      className="flex min-w-0 items-start gap-2 rounded-lg px-2 py-1.5 hover:bg-foreground/5"
      data-message-id={result.messageId}
      data-testid="search-result"
      params={{ channelId: result.channelId }}
      search={{ message: result.messageId }}
      to={to}
    >
      {participantIds.length > 0 ? (
        <span aria-hidden className="shrink-0 pt-0.5">
          <ChannelAvatar participantIds={participantIds} size={22} />
        </span>
      ) : null}
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-start gap-2">
          <span className="min-w-0 flex-1 break-words font-medium text-[13px]">
            {result.channelName}
          </span>
          <span className="shrink-0 pt-0.5 text-[11px] text-muted-foreground">
            {relativeTimeShort(result.createdAt)}
          </span>
        </span>
        <span className="line-clamp-2 text-muted-foreground text-xs">
          <SearchSnippet snippet={result.snippet} />
        </span>
      </span>
    </Link>
  );
}

export function SearchSnippet({ snippet }: { snippet: string }) {
  const parts = snippet.split(/(\[\[.*?\]\])/g);
  let occurrence = 0;
  return (
    <>
      {parts.map((part) => {
        const key = `${occurrence++}:${part}`;
        return part.startsWith("[[") && part.endsWith("]]") ? (
          <mark
            className="rounded-sm bg-amber-200/70 px-0.5 text-foreground dark:bg-amber-400/30"
            key={key}
          >
            {part.slice(2, -2)}
          </mark>
        ) : (
          <span key={key}>{part}</span>
        );
      })}
    </>
  );
}

export function AppSidebar({ ...props }: React.ComponentProps<typeof Sidebar>) {
  const { t } = useTranslation();
  const emphasis = useMessageListEmphasis();
  const { data: currentUser } = useQuery(currentUserQueryOptions());
  const signOut = useSignOut();
  const signOutOffered = useSignOutOffered();
  // A single-person install names the Mac, and offers the Turno account instead of Sign out
  // (#387): there is no local sign-in to end.
  const local = useLocalEvaluation();
  const thisMac = useAccountLabel(currentUser, t("This computer"));
  const account = useAccountAction(thisMac.linked);
  const channels = useInfiniteQuery(channelListQueryOptions());
  // One socket for the app, opened where the roster is kept live.
  useChannelEvents();
  const [search, setSearch] = useState("");
  /*
   * The roster filter is immediate; the message index is a server read and waits a beat, so typing
   * does not send one query per letter. A clear empties both at once.
   */
  const [debouncedSearch, setDebouncedSearch] = useState("");
  useEffect(() => {
    const timer = window.setTimeout(
      () => setDebouncedSearch(search.trim()),
      250,
    );
    return () => window.clearTimeout(timer);
  }, [search]);
  const messageSearch = useQuery(channelSearchQueryOptions(debouncedSearch));
  const scrollRoot = useRef<HTMLDivElement>(null);
  const searching = search.trim().length > 0;
  const visibleChannels = pinnedFirst(matchingChannels(channels.data, search));
  const messageResults = debouncedSearch
    ? (messageSearch.data?.results ?? [])
    : [];
  const searchingMessages =
    searching && messageSearch.isPending && debouncedSearch === search.trim();
  const noSearchMatch =
    searching &&
    visibleChannels.length === 0 &&
    messageResults.length === 0 &&
    !searchingMessages;
  const { clients: clientChannels, own: ownChannels } =
    splitClientChannels(visibleChannels);
  const split = !searching && clientChannels.length > 0;
  /*
   * FILTERING DOES NOT ANIMATE. Rows exit and relayout on every keystroke otherwise, which is a
   * list thrashing under somebody who is still typing — and the moving target is the very thing
   * they are trying to read. Order animation is for a channel that was just spoken in, which is
   * occasional; this is not.
   */
  const animateOrder =
    !searching && (channels.data?.length ?? 0) <= MAX_ANIMATED_ROWS;
  const navigation = useNavigationItems();
  const { setOpenMobile } = useSidebar();

  return (
    <Sidebar variant="inset" {...props}>
      <SidebarHeader className="h-12 p-2">
        <SidebarMenu>
          <SidebarMenuItem className="flex flex-row gap-1.5">
            {/* The same hover as every other row in the sidebar, not the menu button's accent tint. */}
            <SidebarMenuButton
              className="font-semibold text-[14px] tracking-tighter h-full leading-tight hover:bg-foreground/5 hover:text-sidebar-foreground active:bg-foreground/5 active:text-sidebar-foreground"
              render={(props) => (
                <Link {...appLinkOptions} {...props}>
                  {appConfig.brand.productName}
                </Link>
              )}
            />
            {/* Square, as tall as the name beside it, with the sidebar's hover rather than `muted`, which
                is nearly the sidebar's own colour. */}
            <Button
              aria-label={t("New conversation")}
              className="aspect-square h-full w-auto hover:bg-foreground/5 dark:hover:bg-foreground/5"
              size="icon"
              variant="ghost"
              render={(props) => (
                <Link
                  {...props}
                  to="/channel/new"
                  activeProps={{
                    className: "bg-foreground/5",
                  }}
                />
              )}
            >
              <Icon
                className="text-(--icon-ink)"
                icon={icons.action.new}
                size={20}
              />
            </Button>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent ref={scrollRoot} className="scroll-fade-b">
        <SidebarMenu>
          <SidebarGroup className="gap-px">
            <SidebarMenuItem>
              <InputGroup className="bg-background text-sm rounded-lg h-9">
                <InputGroupInput
                  aria-label={t("Search conversations")}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder={t("Search…")}
                  value={search}
                />
                <InputGroupAddon>
                  <Icon
                    className="text-(--icon-ink)"
                    icon={icons.action.search}
                    size={20}
                  />
                </InputGroupAddon>
              </InputGroup>
            </SidebarMenuItem>
            <div className="w-full h-2" />
            {searching ? (
              <div className="flex flex-col gap-0.5 pb-1">
                <SidebarGroupLabel className="px-2">
                  {t("Messages")}
                </SidebarGroupLabel>
                {searchingMessages ? (
                  <p className="px-2 py-1 text-muted-foreground text-xs">
                    {t("Searching…")}
                  </p>
                ) : messageResults.length > 0 ? (
                  messageResults.map((result) => {
                    const conversation = channels.data?.find(
                      (channel) => channel.id === result.channelId,
                    );
                    const participants =
                      conversation?.agentIds ??
                      (result.agentId ? [result.agentId] : []);
                    return (
                      <SearchResultRow
                        key={`${result.channelId}:${result.messageId}`}
                        participantIds={participants}
                        result={result}
                      />
                    );
                  })
                ) : (
                  <p className="px-2 py-1 text-muted-foreground text-xs">
                    {t("No messages match your search.")}
                  </p>
                )}
              </div>
            ) : null}
            {/*
             * TWO DIFFERENT NOTHINGS, AND SAYING THE WRONG ONE IS ALARMING. A roster nobody has
             * used yet needs telling how to start. A roster that simply does not match what is in
             * the box has to say so and quote it back — told "you don't have channels yet" while
             * holding a typo, a person reads their conversations as gone.
             */}
            {noSearchMatch ? (
              <div className="py-4">
                <Empty className="border border-dashed min-h-[40dvh]">
                  <EmptyHeader>
                    <EmptyTitle>
                      {channels.hasNextPage
                        ? t("No loaded conversations match your search")
                        : t("No conversations match your search")}
                    </EmptyTitle>
                    <EmptyDescription className="text-pretty">
                      {channels.hasNextPage
                        ? t(
                            "Load older conversations to search more of your history.",
                          )
                        : t(
                            "No conversation has “{{search}}” in its name or latest message.",
                            { search: search.trim() },
                          )}
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
              </div>
            ) : null}
            {!searching && channels.data?.length === 0 ? (
              <div className="py-4">
                <Empty className="border border-dashed min-h-[40dvh]">
                  <EmptyHeader>
                    <EmptyTitle>{t("No conversations yet")}</EmptyTitle>
                    <EmptyDescription className="text-pretty">
                      {t(
                        "Start a conversation with an agent and it shows up here.",
                      )}
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
              </div>
            ) : null}
            {split ? (
              <SidebarGroupLabel className="px-2">
                {t("Clients")}
              </SidebarGroupLabel>
            ) : null}
            <AnimatePresence initial={false}>
              {(split ? clientChannels : []).map((channel) => (
                <ChannelRow
                  emphasis={emphasis}
                  key={channel.id}
                  animateOrder={animateOrder}
                  channel={channel}
                />
              ))}
            </AnimatePresence>
            {split ? (
              <SidebarGroupLabel className="px-2">
                {t("Conversations")}
              </SidebarGroupLabel>
            ) : null}
            <AnimatePresence initial={false}>
              {(split ? ownChannels : visibleChannels).map((channel) => (
                <ChannelRow
                  emphasis={emphasis}
                  key={channel.id}
                  animateOrder={animateOrder}
                  channel={channel}
                />
              ))}
            </AnimatePresence>
            <ChannelPagination
              query={channels}
              scrollRoot={scrollRoot}
              searching={searching}
            />
          </SidebarGroup>
        </SidebarMenu>
      </SidebarContent>
      <SidebarFooter>
        <SidebarMenu className="gap-px">
          {navigation
            .filter(isNavigationLink)
            .filter((item) => item.section === "primary")
            .map((item) => (
              <SidebarMenuItem key={item.id}>
                <SidebarMenuButton
                  className="hover:bg-foreground/5 h-10"
                  render={(props) => (
                    <Link
                      {...props}
                      to={item.to}
                      activeProps={{
                        className:
                          "bg-foreground/5 [&_svg]:text-(--icon-ink-active)",
                      }}
                    />
                  )}
                >
                  <div className="size-[28px] flex items-center justify-center">
                    <item.icon />
                  </div>
                  <span className="text-sm">{t(item.label)}</span>
                  {/* What waits on you across every Bot; Bots lists them first. */}
                  {item.id === "bots" ? <BotsNavBadge /> : null}
                </SidebarMenuButton>
              </SidebarMenuItem>
            ))}
          {/* Your own browser, with the Recorder in it. Drawn only where OpenBot can run one for you. */}
          <BrowserNavItem />
          <SidebarMenuItem>
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <SidebarMenuButton className="hover:bg-foreground/5 h-10" />
                }
              >
                <UserAvatar />
                {/* The name and the release the server runs, side by side: 80/20 of the row. */}
                <span className="grid min-w-0 flex-1 grid-cols-[4fr_1fr] items-center gap-2">
                  <span className="truncate text-sm trackint-tight">
                    {local
                      ? thisMac.label
                      : currentUser?.name || currentUser?.email}
                  </span>
                  <OpenBotVersion className="text-right text-[10px] leading-3 text-muted-foreground" />
                </span>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="start"
                className="p-1.5"
                side="top"
                sideOffset={8}
              >
                {navigation
                  .filter((item) => item.section === "account")
                  .map((item) => (
                    <DropdownMenuItem
                      className={userMenuItemClassName}
                      key={item.id}
                      nativeButton={item.kind === "dialog"}
                      // A link closes a narrow window's sheet as it is followed; a dialog has to
                      // close it itself, or the sheet waits behind the dialog.
                      render={navigationRender(
                        item,
                        item.kind === "dialog"
                          ? { onClick: () => setOpenMobile(false) }
                          : {},
                      )}
                    >
                      <Icon
                        className="text-(--icon-ink)"
                        icon={item.icon}
                        size={20}
                      />
                      {t(item.label)}
                    </DropdownMenuItem>
                  ))}
                {signOutOffered ? (
                  <DropdownMenuItem
                    className={userMenuItemClassName}
                    disabled={signOut.pending}
                    onClick={signOut.run}
                    variant="destructive"
                  >
                    <icons.action.signOut />
                    {t("Sign out")}
                  </DropdownMenuItem>
                ) : local ? (
                  <DropdownMenuItem
                    className={userMenuItemClassName}
                    data-testid={
                      account.linked ? "account-sign-out" : "account-sign-in"
                    }
                    disabled={account.pending}
                    onClick={() => account.run()}
                  >
                    {account.linked ? (
                      <icons.action.signOut />
                    ) : (
                      <icons.action.signIn />
                    )}
                    {account.linked
                      ? t("Sign out")
                      : t("Sign in to your {{product}} account", {
                          product: appConfig.brand.productName,
                        })}
                  </DropdownMenuItem>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}
