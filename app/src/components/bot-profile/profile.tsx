import {
  IconBell,
  IconChevronRight,
  IconMessage,
  IconPlayerPause,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import type * as React from "react";
import { useTranslation } from "react-i18next";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { AppearanceButton } from "@/components/agents/appearance-dialog";
import { STATE_LABELS } from "@/components/agents/turno-face-art";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { BotNeedsYou } from "@/components/needs-you/board";
import { DoneTasks, useNeedsYou } from "@/components/needs-you/needs-you";
import { SharedAppNotice } from "@/components/plugins/shared-app-notice";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import type { AgentProfile } from "@/lib/agents/queries";
import {
  setBotNotifyMutationOptions,
  setBotPausedMutationOptions,
} from "@/lib/bot-lifecycle/mutations";
import {
  type BotNotify,
  botAttentionQueryOptions,
  botLifecycleQueryOptions,
} from "@/lib/bot-lifecycle/queries";
import { useOpenMainConversation } from "@/lib/channels/start";
import {
  requestNotificationPermission,
  useNotificationPermission,
} from "@/lib/notifications/permission";
import { queryClient } from "@/query-client";
import { BotActivityGlance, BotActivityRow } from "./activity";
import { faceStateOf } from "./attention";
import { BotPausedBanner } from "./pause-banner";

const NOTIFY_LABEL: Record<BotNotify, string> = {
  all: "Everything",
  needs_input: "Only when it needs me",
  none: "Nothing (badges only)",
};

/** The labels in the person's language; the select's `items` map needs them as plain strings. */
function useNotifyLabels(): Record<BotNotify, string> {
  const { t } = useTranslation();
  return {
    all: t("Everything"),
    needs_input: t("Only when it needs me"),
    none: t("Nothing (badges only)"),
  };
}

/**
 * A Bot's own page: what it needs from you, its state for you, what it is doing, the tasks you marked
 * done this week, its settings, and what can be done to it.
 */
export function BotProfile({
  agent,
  apps,
  settings,
  manage,
}: {
  agent: AgentProfile;
  /** The apps this Bot uses that are not connected yet; a section of the right column when given. */
  apps?: React.ReactNode;
  /** The "Settings for this Bot" card. */
  settings?: React.ReactNode;
  /** Pin, hide, duplicate, reset, delete. */
  manage?: React.ReactNode;
}) {
  const openMain = useOpenMainConversation();
  const lifecycle = useQuery(botLifecycleQueryOptions(agent.id));
  const attention = useQuery(botAttentionQueryOptions());
  const attentionFor = (attention.data ?? []).find(
    (bot) => bot.agentId === agent.id,
  );
  const faceState = faceStateOf(attentionFor, false);
  const { done } = useNeedsYou(agent.id);
  const pause = useMutation(setBotPausedMutationOptions(queryClient));
  const notify = useMutation(setBotNotifyMutationOptions(queryClient));
  // The browser's answer, shared with the prompt a conversation offers, so a yes there shows here.
  const permission = useNotificationPermission();
  const { t } = useTranslation();
  const notifyLabel = useNotifyLabels();

  const state = lifecycle.isPending ? (
    <LoadingRows rows={3} />
  ) : lifecycle.error ? (
    <LoadError
      className="mt-4"
      message={t("Couldn't load this agent's settings.")}
      onRetry={() => void lifecycle.refetch()}
      retrying={lifecycle.isFetching}
    />
  ) : (
    <PageRows>
      <Item size="sm">
        <ItemMedia variant="icon">
          <IconPlayerPause />
        </ItemMedia>
        <ItemContent>
          {/* On means working, the way a responsibility's Active switch reads: titled "Paused",
                    the row showed the word "Paused" beside a switch that was off for a running Bot. */}
          <ItemTitle>{t("Active")}</ItemTitle>
          <ItemDescription>
            {lifecycle.data.paused
              ? t("Paused. Nothing runs for you until you turn it back on.")
              : t(
                  "Works on its goals, routines, hand-offs and follow-ups for you.",
                )}
          </ItemDescription>
        </ItemContent>
        <ItemActions>
          <Switch
            aria-label={t("Active")}
            checked={!lifecycle.data.paused}
            disabled={pause.isPending}
            onCheckedChange={(active) =>
              pause.mutate({ agentId: agent.id, paused: !active })
            }
          />
        </ItemActions>
      </Item>
      <Separator />
      {/*
        THE BOT'S OWN CONVERSATION, NOT A NEW ONE (#458). "Message <name>" is how a person returns to
        this Bot, and it used to link to `/channel/new`: every visit created another conversation,
        because that route makes a channel on its first message and nothing marked it as the Bot's.
        It now asks the same find-or-create the sidebar's Bot row asks, so the visit lands in the
        conversation that already exists — and stays there.
      */}
      <Item
        onClick={() => void openMain(agent.id)}
        render={<button type="button" />}
        size="sm"
      >
        <ItemMedia variant="icon">
          <IconMessage />
        </ItemMedia>
        {/* Ported from CopilotKit/OpenBot, #2843 (MIT): an 80-character name with no space stays
            inside the row instead of running past the card on a 390px window. */}
        <ItemContent className="min-w-0">
          <ItemTitle className="max-w-full">
            <span className="min-w-0 truncate">
              {t("Message {{name}}", { name: agent.name })}
            </span>
          </ItemTitle>
          <ItemDescription>{t("Start a conversation.")}</ItemDescription>
        </ItemContent>
        <ItemActions>
          <IconChevronRight className="size-4 text-muted-foreground" />
        </ItemActions>
      </Item>
      <BotActivityRow agentId={agent.id} />
    </PageRows>
  );

  return (
    <div className="mt-6 grid items-start gap-x-10 gap-y-8 lg:grid-cols-[minmax(0,340px)_minmax(0,1fr)]">
      {/* Who it is and what it is doing for you now: the face, the pause switch, the shortcuts. */}
      <aside className="flex min-w-0 flex-col gap-4 lg:sticky lg:top-8">
        <div className="flex items-center gap-4 lg:flex-col lg:items-start">
          <AbstractAvatar
            imageUrl={agent.avatarImageUrl}
            name={agent.name}
            seed={agent.avatarSeed}
            size={96}
            state={faceState}
          />
          {faceState === "idle" ? null : (
            <span className="sr-only">{t(STATE_LABELS[faceState])}</span>
          )}
          {/* The text column takes the aside's width (`lg:self-stretch`): under `items-start` a clamped paragraph
              is measured at its longest line and WebKit, which the Mac app is, let it run over the column beside. */}
          <div className="min-w-0 lg:self-stretch">
            {agent.title && (
              <p className="break-words font-medium">{agent.title}</p>
            )}
            <p className="mt-1 line-clamp-4 break-words text-muted-foreground text-sm">
              <KeepHyphenated>{agent.roleDescription}</KeepHyphenated>
            </p>
          </div>
        </div>
        <AppearanceButton agent={agent} />
        <BotPausedBanner agentId={agent.id} />
        {pause.error ? (
          <p
            className="text-destructive text-sm"
            data-slot="bot-pause-error"
            role="alert"
          >
            {pause.error.message}
          </p>
        ) : null}
        {state}
      </aside>

      <div className="min-w-0 [&>section:first-child]:mt-0">
        {/* Its questions and approvals, its tasks, and what its check-ins found, in one card. */}
        <BotNeedsYou agentId={agent.id} />

        {apps}

        <PageSection title={t("For you")}>
          {/* Whether this Bot's Shared-app calls are being refused right now, with the button that
              asks an administrator. About its present reach, so it lives here, not only where
              publishing happens. */}
          {agent.canManage ? (
            <SharedAppNotice botId={agent.id} reason="publish" />
          ) : null}
          {notify.error ? (
            <p
              className="mt-3 text-destructive text-sm"
              data-slot="bot-notify-error"
              role="alert"
            >
              {notify.error.message}
            </p>
          ) : null}
          {lifecycle.isPending || lifecycle.error ? null : (
            <PageRows>
              <Item size="sm">
                <ItemMedia variant="icon">
                  <IconBell />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{t("Notifications")}</ItemTitle>
                  <ItemDescription>
                    {notifyLabel[lifecycle.data.notify]}.{" "}
                    {t("Sidebar badges always show.")}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <Select
                    disabled={notify.isPending}
                    // The label map, so the closed trigger says "Everything" rather than the raw value.
                    items={notifyLabel}
                    onValueChange={(next) => {
                      if (next === lifecycle.data.notify) return;
                      notify.mutate({
                        agentId: agent.id,
                        notify: next as BotNotify,
                      });
                    }}
                    value={lifecycle.data.notify}
                  >
                    <SelectTrigger aria-label={t("Notifications")}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {(Object.keys(NOTIFY_LABEL) as BotNotify[]).map(
                        (value) => (
                          <SelectItem key={value} value={value}>
                            {notifyLabel[value]}
                          </SelectItem>
                        ),
                      )}
                    </SelectContent>
                  </Select>
                </ItemActions>
              </Item>
              {permission === "default" ? (
                <>
                  <Separator />
                  <Item size="sm">
                    <ItemMedia variant="icon">
                      <IconBell />
                    </ItemMedia>
                    <ItemContent>
                      <ItemTitle>{t("Browser notifications")}</ItemTitle>
                      <ItemDescription>
                        {t(
                          "Off in this browser. Turn them on to hear when an agent needs you.",
                        )}
                      </ItemDescription>
                    </ItemContent>
                    <ItemActions>
                      <Button
                        onClick={() => void requestNotificationPermission()}
                        size="sm"
                        variant="outline"
                      >
                        {t("Turn on")}
                      </Button>
                    </ItemActions>
                  </Item>
                </>
              ) : null}
            </PageRows>
          )}
        </PageSection>

        <BotActivityGlance agentId={agent.id} />
        <DoneTasks done={done} />
        {settings}
        {manage}
      </div>
    </div>
  );
}
