import {
  IconBolt,
  IconChevronRight,
  IconPlus,
  IconShare,
} from "@tabler/icons-react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { STATE_LABELS } from "@/components/agents/turno-face-art";
import {
  attentionSummary,
  faceStateOf,
  waitingOnYou,
} from "@/components/bot-profile/attention";
import { PageEmpty, PageSection } from "@/components/layout/page-shell";
import { NeedsYouBoard } from "@/components/needs-you/board";
import { DoneTasks, useNeedsYou } from "@/components/needs-you/needs-you";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { KeepHyphenated } from "@/components/ui/keep-hyphenated";
import { LoadError, LoadingRows } from "@/components/ui/load-state";
import i18n from "@/i18n";
import { type AgentProfile, agentListQueryOptions } from "@/lib/agents/queries";
import { groupRoster } from "@/lib/agents/roster";
import {
  type BotAttention,
  botAttentionQueryOptions,
} from "@/lib/bot-lifecycle/queries";
import { channelListQueryOptions } from "@/lib/channels/queries";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";

/**
 * Every Bot the person can reach, in the one place they are listed: what needs the person first,
 * then pinned, then their own, then the ones shared with them, and the ones they hid folded away at
 * the end.
 *
 * Needs you is where the sidebar's badge leads, so it holds everything behind that number in one
 * card: the Bots with a question, an approval or a stalled hand-off (answered on the Bot's page),
 * the tasks started from check-ins, and what every Bot's check-ins found, each row naming its Bot.
 *
 * This replaces three screens (Bots, Agents and Team Bots) that listed the same Bots three ways.
 */
export function BotRoster() {
  const { t } = useTranslation();
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  const agents = useQuery(agentListQueryOptions());
  const hidden = useQuery(agentListQueryOptions(true));
  const attention = useQuery(botAttentionQueryOptions());
  const channels = useInfiniteQuery(channelListQueryOptions());
  const list = useNeedsYou();
  const byId = new Map((attention.data ?? []).map((bot) => [bot.agentId, bot]));
  const workingIds = new Set(
    (channels.data ?? [])
      .filter(
        (channel) => channel.busy === true || (channel.work?.length ?? 0) > 0,
      )
      .flatMap((channel) => channel.agentIds),
  );

  if (agents.isPending) return <LoadingRows className="mt-6 px-0" rows={4} />;
  // Only when nothing ever loaded: a failed background refetch keeps the roster it had.
  if (agents.data === undefined) {
    return (
      <LoadError
        className="mt-6"
        message={t("Couldn't load your agents.")}
        onRetry={() => void agents.refetch()}
        retrying={agents.isFetching}
      />
    );
  }
  // Every Bot stays in its own section; what it waits on is on the board above, by name.
  const { pinned, yours, shared } = groupRoster(agents.data);
  const yoursPinned = pinned.some((agent) => agent.mine);

  return (
    <>
      {/*
       * What waits on the person, each thing under the Bot it came from and decided where it is.
       * A Bot waiting on them stays in its own section below too, with its badge.
       */}
      <NeedsYouBoard />
      {pinned.length ? (
        <PageSection title={t("Pinned")}>
          <RosterRows agents={pinned} byId={byId} workingIds={workingIds} />
        </PageSection>
      ) : null}
      <PageSection title={t("Yours")}>
        {yours.length ? (
          <RosterRows agents={yours} byId={byId} workingIds={workingIds} />
        ) : (
          <PageEmpty
            action={
              yoursPinned ? undefined : (
                <Button
                  render={(props) => (
                    <Link {...props} search={{ new: true }} to="/bots" />
                  )}
                  size="sm"
                  variant="outline"
                >
                  <IconPlus />
                  {t("New agent")}
                </Button>
              )
            }
            icon={IconBolt}
            title={yoursPinned ? t("All pinned") : t("No agents yet")}
          >
            {yoursPinned
              ? t("Your agents are all pinned above.")
              : t("Agents you create show up here.")}
          </PageEmpty>
        )}
      </PageSection>
      {shared.length > 0 || !personal ? (
        <PageSection
          title={
            personal ? i18n.t("Included with OpenBot") : t("Shared with you")
          }
        >
          {shared.length ? (
            <RosterRows agents={shared} byId={byId} workingIds={workingIds} />
          ) : (
            <PageEmpty icon={IconShare} title={t("Nothing shared yet")}>
              {t("Agents somebody shares with you show up here.")}
            </PageEmpty>
          )}
        </PageSection>
      ) : null}
      <DoneTasks done={list.done} />
      {hidden.data?.length ? (
        <HiddenSection
          agents={hidden.data}
          byId={byId}
          personal={personal}
          workingIds={workingIds}
        />
      ) : null}
    </>
  );
}

/**
 * The Bots this person hid, folded until asked for: a way back for somebody who hid something, not
 * a fourth list everybody reads past. A Bot's page is where Unhide lives. The personal edition has
 * nobody else with a list, so it doesn't say only theirs changed.
 */
function HiddenSection({
  agents,
  byId,
  personal,
  workingIds,
}: {
  agents: AgentProfile[];
  byId: Map<string, BotAttention>;
  personal: boolean;
  workingIds: ReadonlySet<string>;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <PageSection
      action={
        <Button onClick={() => setOpen(!open)} size="sm" variant="ghost">
          {open ? t("Hide") : t("Show")}
        </Button>
      }
      description={`${t(agents.length === 1 ? "{{count}} agent you hid." : "{{count}} agents you hid.", { count: agents.length })}${personal ? "" : ` ${t("Only your list changes.")}`}`}
      title={t("Hidden")}
    >
      {open ? (
        <RosterRows agents={agents} byId={byId} workingIds={workingIds} />
      ) : null}
    </PageSection>
  );
}

function RosterRows({
  agents,
  byId,
  workingIds,
}: {
  agents: AgentProfile[];
  byId: Map<string, BotAttention>;
  workingIds: ReadonlySet<string>;
}) {
  /*
   * One card a Bot, two to a row from 1280 px: the list is a collection, and a single column of
   * rows left half a wide screen empty. Each card is its own box, since a divider between two
   * columns of rows would have to go sideways as well as down.
   */
  return (
    <div className="mt-4 grid grid-cols-[repeat(auto-fill,minmax(min(100%,26rem),1fr))] gap-2">
      {agents.map((agent) => (
        <div
          className="overflow-hidden rounded-lg border border-border bg-card dark:border-transparent [&_[data-slot=item]]:rounded-none"
          key={agent.id}
        >
          <RosterRow
            agent={agent}
            state={byId.get(agent.id)}
            working={workingIds.has(agent.id)}
          />
        </div>
      ))}
    </div>
  );
}

/**
 * One Bot, opening its page. The count is everything from it that waits on the person, its
 * check-in items and tasks included, so a Bot whose items are listed under Needs you still says so
 * wherever it sits.
 */
function RosterRow({
  agent,
  state,
  working,
}: {
  agent: AgentProfile;
  state: BotAttention | undefined;
  working: boolean;
}) {
  const summary = state
    ? [state.paused ? i18n.t("Paused") : "", attentionSummary(state)]
        .filter(Boolean)
        .join(" · ")
    : "";
  const waiting = state ? waitingOnYou(state) : 0;
  const faceState = faceStateOf(state, working);
  /*
   * ONE SIGNAL PER ROW (#186, piece 3). When the amber count says something waits on the person, the
   * face does not also wear the waiting bubble: its ring pulses out of the avatar and, drawn at 36px
   * beside the name, landed as a second dot against the text. The count is the signal; a screen
   * reader still hears the state below.
   */
  const shownFace = faceState === "waiting" && waiting > 0 ? "idle" : faceState;
  return (
    <Item
      render={<Link params={{ agentId: agent.id }} to="/bots/$agentId" />}
      size="card"
    >
      <ItemMedia>
        <AbstractAvatar
          imageUrl={agent.avatarImageUrl}
          name={agent.name}
          seed={agent.avatarSeed}
          size={36}
          state={shownFace}
        />
      </ItemMedia>
      <ItemContent className="min-w-0">
        {/* One line, cut with an ellipsis: a long name must not make this card taller than the others. */}
        <ItemTitle className="w-full min-w-0">
          <span className="truncate" title={agent.name}>
            {agent.name}
          </span>
        </ItemTitle>
        <ItemDescription>
          <KeepHyphenated>{summary || agent.title || ""}</KeepHyphenated>
        </ItemDescription>
        {faceState === "idle" ? null : (
          <span className="sr-only">{i18n.t(STATE_LABELS[faceState])}</span>
        )}
      </ItemContent>
      <ItemActions>
        {waiting > 0 ? (
          <Badge count tone="caution">
            {waiting}
          </Badge>
        ) : null}
        <IconChevronRight className="size-4 text-muted-foreground" />
      </ItemActions>
    </Item>
  );
}
