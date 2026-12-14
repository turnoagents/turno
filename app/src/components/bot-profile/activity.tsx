import {
  IconArrowsExchange,
  type IconBell,
  IconCalendarRepeat,
  IconChecks,
  IconChevronRight,
  IconClockPlay,
  IconHelpCircle,
  IconHistory,
  IconListDetails,
  IconTargetArrow,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment } from "react";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import i18n from "@/i18n";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import {
  cancelFollowUpMutationOptions,
  stopHandoffMutationOptions,
} from "@/lib/bot-lifecycle/mutations";
import type {
  ActivityItem,
  ActivityKind,
  BotActivity,
} from "@/lib/bot-lifecycle/queries";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { relativeTime } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";
import { useBotActivity } from "./use-bot-reads";

const ICONS: Record<ActivityKind, typeof IconBell> = {
  routine: IconCalendarRepeat,
  responsibility: IconTargetArrow,
  handoff: IconArrowsExchange,
  approval: IconChecks,
  question: IconHelpCircle,
  follow_up: IconClockPlay,
};

const KIND_KEY: Record<ActivityKind, string> = {
  routine: "Routine",
  responsibility: "Goal",
  handoff: "Delegated task",
  approval: "Approval",
  question: "Question",
  follow_up: "Follow-up",
};

/** The statuses the server writes into an activity row; any other is shown as it came. */
const KNOWN_STATUS = [
  "scheduled",
  "running",
  "waiting",
  "queued",
  "active",
  "done",
  "waiting for you",
  "completed",
  "failed",
  "cancelled",
  "stopped",
  "delivered",
] as const;

const statusLabel = (status: string): string =>
  (KNOWN_STATUS as readonly string[]).includes(status)
    ? i18n.t(`status.${status}`, { defaultValue: status })
    : status;

/** The kind's name in the person's language, read when drawn so a language switch shows. */
const kindLabel = (kind: ActivityKind): string => i18n.t(KIND_KEY[kind]);

/** Where an item opens: its conversation when it has one, otherwise the screen that owns its kind. */
function linkFor(item: ActivityItem, agentId: string) {
  if (item.channelId)
    return (
      <Link to="/channel/$channelId" params={{ channelId: item.channelId }} />
    );
  switch (item.kind) {
    case "approval":
    case "question":
      return <Link params={{ agentId }} to="/bots/$agentId" />;
    case "responsibility":
      return <Link params={{ agentId }} to="/bots/$agentId/responsibilities" />;
    case "routine":
      return <Link params={{ agentId }} to="/bots/$agentId/routines" />;
    default:
      return null;
  }
}

function ActivityRow({
  agentId,
  item,
  live = false,
}: {
  agentId: string;
  item: ActivityItem;
  /** Under way now: a pulsing dot on its icon, amber when it is waiting on the person. */
  live?: boolean;
}) {
  const stop = useMutation(stopHandoffMutationOptions(queryClient));
  const cancel = useMutation(cancelFollowUpMutationOptions(queryClient));
  const Icon = ICONS[item.kind];
  const link = linkFor(item, agentId);
  const when = relativeTime(item.at);
  const control = item.stoppable ? (
    <Button
      disabled={stop.isPending}
      onClick={() => stop.mutate({ agentId, id: item.id })}
      size="sm"
      variant="outline"
    >
      {stop.isPending ? i18n.t("Stopping…") : i18n.t("Stop")}
    </Button>
  ) : item.cancellable ? (
    <Button
      disabled={cancel.isPending}
      onClick={() => cancel.mutate({ agentId, id: item.id })}
      size="sm"
      variant="outline"
    >
      {cancel.isPending ? i18n.t("Cancelling…") : i18n.t("Cancel")}
    </Button>
  ) : null;
  const content = (
    <>
      <ItemMedia className="relative" variant="icon">
        <Icon />
        {live ? (
          <span
            aria-hidden="true"
            className={cn(
              "absolute -top-0.5 -right-0.5 size-2 animate-pulse rounded-full ring-2 ring-card",
              item.needsYou ? "bg-amber-500" : "bg-emerald-500",
            )}
          />
        ) : null}
      </ItemMedia>
      {/* One line, cut with an ellipsis; the whole title shows on hover. */}
      <ItemContent className="min-w-0">
        <ItemTitle className="block w-auto truncate" title={item.title}>
          {item.title}
        </ItemTitle>
        <ItemDescription>
          {kindLabel(item.kind)} ·{" "}
          {item.needsYou ? i18n.t("needs you") : statusLabel(item.status)}
          {when ? ` · ${when}` : ""}
          {item.detail ? ` · ${item.detail}` : ""}
        </ItemDescription>
      </ItemContent>
    </>
  );
  /*
   * A row with a Stop or Cancel keeps the row itself unlinked, so the button is not nested inside a
   * link; the conversation is still one click away through the title's own link.
   */
  if (control)
    return (
      <Item size="sm">
        {content}
        <ItemActions>
          {link ? (
            <Button render={link} size="sm" variant="ghost">
              {i18n.t("Open")}
            </Button>
          ) : null}
          {control}
        </ItemActions>
      </Item>
    );
  return link ? (
    <Item render={link} size="sm">
      {content}
    </Item>
  ) : (
    <Item size="sm">{content}</Item>
  );
}

function ActivitySection({
  agentId,
  empty,
  items,
  live = false,
  title,
}: {
  agentId: string;
  empty: string;
  items: ActivityItem[];
  live?: boolean;
  title: string;
}) {
  return (
    <PageSection title={title}>
      {items.length === 0 ? (
        <PageEmpty icon={IconHistory}>{empty}</PageEmpty>
      ) : (
        <PageRows>
          {items.map((item, index) => (
            <Fragment key={item.id}>
              {index > 0 ? <Separator /> : null}
              <ActivityRow agentId={agentId} item={item} live={live} />
            </Fragment>
          ))}
        </PageRows>
      )}
    </PageSection>
  );
}

/** How many running or scheduled items the Bot's page shows before "All activity". */
const GLANCE = 3;

/**
 * Running work first, then what is lined up, then the goals that wait to be asked, as many as the
 * Bot's page shows.
 */
function upcomingOf(activity: BotActivity | undefined) {
  return activity
    ? [
        ...activity.inProgress.map((item) => ({ item, live: true })),
        ...activity.scheduled.map((item) => ({ item, live: false })),
        ...(activity.onDemand ?? []).map((item) => ({ item, live: false })),
      ].slice(0, GLANCE)
    : [];
}

/**
 * The Bot page's view of its activity: what is under way and what is lined up, so either is seen
 * without opening anything, then a row to the full lists. Running work comes first, with its dot.
 *
 * Only when there is something running or lined up. With nothing to show, a whole section for one
 * row to the full lists is a heading over nothing; that row joins "For you" instead, through
 * `BotActivityRow`.
 *
 * The full lists used to sit here and ran on for screens; finished work is the long part and the
 * least urgent, so it lives only on the Activity page.
 */
export function BotActivityGlance({ agentId }: { agentId: string }) {
  const activity = useBotActivity(agentId);
  const upcoming = upcomingOf(activity.data);
  if (activity.isPending || upcoming.length === 0) return null;
  return (
    <PageSection title={i18n.t("Activity")}>
      <PageRows>
        {upcoming.map(({ item, live }) => (
          <Fragment key={item.id}>
            <ActivityRow agentId={agentId} item={item} live={live} />
            <Separator />
          </Fragment>
        ))}
        <AllActivityItem activity={activity.data} agentId={agentId} />
      </PageRows>
    </PageSection>
  );
}

/**
 * The row to a Bot's activity, inside "For you", for when nothing is running or lined up and
 * `BotActivityGlance` draws no section of its own. Starts with a separator, because it follows the
 * card's other rows.
 */
export function BotActivityRow({ agentId }: { agentId: string }) {
  const activity = useBotActivity(agentId);
  if (activity.isPending || upcomingOf(activity.data).length > 0) return null;
  return (
    <>
      <Separator />
      <AllActivityItem
        activity={activity.data}
        agentId={agentId}
        title={i18n.t("Activity")}
        withIcon
      />
    </>
  );
}

function AllActivityItem({
  activity,
  agentId,
  title = i18n.t("All activity"),
  withIcon = false,
}: {
  activity: BotActivity | undefined;
  agentId: string;
  title?: string;
  withIcon?: boolean;
}) {
  return (
    <Item
      render={<Link params={{ agentId }} to="/bots/$agentId/activity" />}
      size="sm"
    >
      {withIcon ? (
        <ItemMedia variant="icon">
          <IconHistory />
        </ItemMedia>
      ) : null}
      <ItemContent>
        <ItemTitle>{title}</ItemTitle>
        <ItemDescription>
          {activity
            ? activitySummary(activity)
            : i18n.t("Couldn't load this agent's activity.")}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        <IconChevronRight className="size-4 text-muted-foreground" />
      </ItemActions>
    </Item>
  );
}

/**
 * The Bot page's one line about its activity: what is running, what is lined up and which goals
 * wait to be asked. Finished work is only counted when there is nothing else to say. A goal that
 * runs only when asked is never "scheduled": it was, and a Bot with one routine read "2 scheduled".
 */
export function activitySummary(activity: BotActivity): string {
  const onDemand = activity.onDemand?.length ?? 0;
  const parts = [
    activity.inProgress.length
      ? i18n.t("{{count}} in progress", { count: activity.inProgress.length })
      : null,
    activity.scheduled.length
      ? i18n.t("{{count}} scheduled", { count: activity.scheduled.length })
      : null,
    onDemand ? i18n.t("{{count}} on demand", { count: onDemand }) : null,
  ].filter(Boolean);
  if (parts.length) return parts.join(" · ");
  return activity.completed.length
    ? i18n.t("Nothing running or scheduled")
    : i18n.t("No tasks, routines or goals yet");
}

/** In progress, Scheduled and Completed, read from the ledgers the work already lives in. */
export function BotActivitySections({ agentId }: { agentId: string }) {
  const activity = useBotActivity(agentId);
  if (activity.isPending) return null;
  if (activity.error)
    return (
      <PageSection title={i18n.t("Activity")}>
        <p className="mt-4 text-destructive text-sm" role="alert">
          {i18n.t("Couldn't load this agent's activity. Reload the page.")}
        </p>
      </PageSection>
    );
  return (
    <>
      <ActivitySection
        agentId={agentId}
        empty={i18n.t("Nothing is running or waiting on you.")}
        items={activity.data.inProgress}
        live
        title={i18n.t("In progress")}
      />
      <ActivitySection
        agentId={agentId}
        empty={i18n.t("Nothing is scheduled.")}
        items={activity.data.scheduled}
        title={i18n.t("Scheduled")}
      />
      {/* Only when there is one: most Bots have no goal waiting to be asked. */}
      {activity.data.onDemand?.length ? (
        <ActivitySection
          agentId={agentId}
          empty=""
          items={activity.data.onDemand}
          title={i18n.t("On demand")}
        />
      ) : null}
      <ActivitySection
        agentId={agentId}
        empty={i18n.t("No tasks, routines or goals have finished yet.")}
        items={activity.data.completed}
        title={i18n.t("Completed")}
      />
      <BotActionsSection agentId={agentId} />
    </>
  );
}

/**
 * Where this Bot's actions are: the audit trail, narrowed to it.
 *
 * The lists above are tasks, routines and goals. A file saved, a page opened or an app called in a
 * conversation is none of those, so a Bot could work all day and this page said nothing had
 * finished. Those actions are recorded once, in the trail, with whether each was allowed, blocked
 * or did not happen; this links there rather than keeping a second copy here. Only for someone who
 * can open the trail: Settings › Activity in the personal edition, Admin › Audit for an admin.
 */
function BotActionsSection({ agentId }: { agentId: string }) {
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  const admin = useQuery(currentUserQueryOptions()).data?.role === "admin";
  if (!personal && !admin) return null;
  return (
    <PageSection title={i18n.t("Actions")}>
      <PageRows>
        <Item
          render={
            personal ? (
              <Link search={{ bot: agentId }} to="/settings/activity" />
            ) : (
              <Link search={{ bot: agentId }} to="/admin/audit" />
            )
          }
          size="sm"
        >
          <ItemMedia variant="icon">
            <IconListDetails />
          </ItemMedia>
          <ItemContent>
            <ItemTitle>{i18n.t("Every action this agent took")}</ItemTitle>
            <ItemDescription>
              {i18n.t(
                "See the files, pages and apps it used, and which were allowed, blocked or didn't happen.",
              )}
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <IconChevronRight className="size-4 text-muted-foreground" />
          </ItemActions>
        </Item>
      </PageRows>
    </PageSection>
  );
}
