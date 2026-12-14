import { IconChevronDown, IconChevronRight } from "@tabler/icons-react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentFace } from "@/components/agents/agent-face";
import { isUnread } from "@/components/app-sidebar/app-sidebar";
import { faceStateOf } from "@/components/bot-profile/attention";
import { usePhonePrimaryActionSlot } from "@/components/layout/phone-primary-action";
import {
  type AgentListGroup,
  arrangeAgentList,
} from "@/lib/agents/list-layout";
import { agentListPreferencesQueryOptions } from "@/lib/agents/list-preferences";
import { type AgentProfile, agentListQueryOptions } from "@/lib/agents/queries";
import { agentsInSidebarOrder, isPinnedAgent } from "@/lib/agents/roster";
import { botAttentionQueryOptions } from "@/lib/bot-lifecycle/queries";
import {
  type ChannelSummary,
  channelListQueryOptions,
} from "@/lib/channels/queries";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { cn } from "@/lib/utils";

/**
 * Formats the date line above "Conversas" as in Figma 200:327737 ("Sexta, 5 de dezembro" /
 * "Friday, December 5"): weekday without "-feira" in pt-BR, capitalized.
 */
function formatPhoneDate(locale: string): string {
  const now = new Date();
  const isPt = locale.toLowerCase().startsWith("pt");
  if (isPt) {
    const weekday = new Intl.DateTimeFormat("pt-BR", { weekday: "long" })
      .format(now)
      .replace(/-feira$/i, "");
    const dayMonth = new Intl.DateTimeFormat("pt-BR", {
      day: "numeric",
      month: "long",
    }).format(now);
    const cap = weekday.charAt(0).toUpperCase() + weekday.slice(1);
    return `${cap}, ${dayMonth}`;
  }
  const formatted = new Intl.DateTimeFormat("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
  }).format(now);
  return formatted;
}

/** Short timestamp on each conversation row ("agora", "09:00", "ontem", "5 dez"). */
function rowTime(iso: string | null | undefined, locale: string): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date();
  const diffMin = Math.floor((now.getTime() - date.getTime()) / 60_000);
  const isPt = locale.toLowerCase().startsWith("pt");
  if (diffMin < 2) return isPt ? "agora" : "now";
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) {
    return new Intl.DateTimeFormat(isPt ? "pt-BR" : "en-US", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: !isPt,
    }).format(date);
  }
  return new Intl.DateTimeFormat(isPt ? "pt-BR" : "en-US", {
    day: "numeric",
    month: "short",
  })
    .format(date)
    .replace(/\.$/, "");
}

/**
 * Mobile 1st screen: "Conversas" (Figma 200:327737 · Celular · 1ª tela Conversas · refinada · com fixados).
 * Desktop keeps Início (`home-v2`); on a phone (< 768px) the first screen is always Conversas.
 */
export function MobileConversationsHome() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const setPhoneAction = usePhonePrimaryActionSlot()?.setAction;

  useEffect(() => {
    if (!setPhoneAction) return;
    setPhoneAction({
      label: t("New chat"),
      onClick: () => void navigate({ to: "/channel/new" }),
    });
    return () => setPhoneAction(null);
  }, [navigate, setPhoneAction, t]);

  const agentsQuery = useQuery(agentListQueryOptions());
  const channelsQuery = useInfiniteQuery(channelListQueryOptions());
  const attentionQuery = useQuery(botAttentionQueryOptions());
  const edition = useQuery(deploymentCapabilitiesQueryOptions()).data?.edition;
  const workspace: "company" | "solo" =
    edition === "personal" ? "solo" : "company";
  const preferencesQuery = useQuery(
    agentListPreferencesQueryOptions(workspace),
  );

  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  const channels = channelsQuery.data ?? [];
  const agents = agentsQuery.data ?? [];
  const attentionList = attentionQuery.data ?? [];

  // Latest direct channel per agent.
  const latestByAgent = useMemo(() => {
    const map = new Map<string, ChannelSummary>();
    for (const ch of channels) {
      if (ch.agentIds.length !== 1) continue;
      const agentId = ch.agentIds[0];
      if (!agentId) continue;
      const prev = map.get(agentId);
      const chTime = Date.parse(ch.lastMessageAt ?? ch.createdAt) || 0;
      const prevTime = prev
        ? Date.parse(prev.lastMessageAt ?? prev.createdAt) || 0
        : -1;
      if (!prev || chTime > prevTime) map.set(agentId, ch);
    }
    return map;
  }, [channels]);

  const unreadByAgent = useMemo(() => {
    const map = new Map<string, number>();
    for (const ch of channels) {
      if (ch.agentIds.length !== 1) continue;
      const agentId = ch.agentIds[0];
      if (!agentId) continue;
      if (isUnread(ch, undefined)) {
        map.set(agentId, (map.get(agentId) ?? 0) + 1);
      }
    }
    return map;
  }, [channels]);

  const attentionByAgent = useMemo(
    () => new Map(attentionList.map((entry) => [entry.agentId, entry])),
    [attentionList],
  );

  const ordered = useMemo(
    () => (agents.length > 0 ? agentsInSidebarOrder(agents, channels) : []),
    [agents, channels],
  );

  const pinnedAgents = useMemo(
    () => ordered.filter((agent) => isPinnedAgent(agent)),
    [ordered],
  );

  const groups: AgentListGroup[] = useMemo(() => {
    const saved = preferencesQuery.data;
    const effective =
      saved && saved.sections.length === 0 && saved.order.length === 0
        ? { ...saved, sections: [], order: ordered.map((a) => a.id) }
        : saved;
    return arrangeAgentList(ordered, effective).filter(
      (g) => g.agents.length > 0,
    );
  }, [ordered, preferencesQuery.data]);

  const openAgent = (agent: AgentProfile) => {
    const ch = latestByAgent.get(agent.id);
    if (ch) {
      void navigate({
        to: "/channel/$channelId",
        params: { channelId: ch.id },
      });
    } else {
      void navigate({
        to: "/channel/new",
        search: { agent: agent.id },
      });
    }
  };

  const toggleGroup = (key: string) =>
    setCollapsed((prev) => ({ ...prev, [key]: !prev[key] }));

  return (
    <div
      className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain bg-(--bg-canvas) pb-6"
      data-testid="mobile-conversations-home"
    >
      {/* Título (Figma 200:327901) */}
      <div className="flex shrink-0 flex-col gap-[2px] px-[20px] pt-[4px] pb-[14px]">
        <p className="font-medium text-[13px] leading-normal text-(--text-muted)">
          {formatPhoneDate(i18n.language)}
        </p>
        <h1 className="font-bold text-[30px] leading-[1.15] tracking-[-0.6px] text-(--text-strong)">
          {t("Conversations")}
        </h1>
      </div>

      {/* Fixados (Figma 200:327916) */}
      {pinnedAgents.length > 0 ? (
        <div
          className="flex shrink-0 items-start gap-2 overflow-x-auto px-[12px] pt-[2px] pb-[14px] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          data-testid="mobile-pinned-agents"
        >
          {pinnedAgents.map((agent) => {
            const ch = latestByAgent.get(agent.id);
            const unread = unreadByAgent.get(agent.id) ?? 0;
            const working = (ch?.busy ?? false) || (ch?.work?.length ?? 0) > 0;
            const faceState = faceStateOf(
              attentionByAgent.get(agent.id),
              working,
            );
            return (
              <button
                className="flex w-[80px] shrink-0 flex-col items-center gap-[6px] outline-none focus-visible:ring-2 focus-visible:ring-ring"
                key={agent.id}
                onClick={() => openAgent(agent)}
                type="button"
              >
                <span className="relative flex size-[60px] items-center justify-center">
                  {working ? (
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-0 animate-spin rounded-full border-2 border-[#7f65e8]/25 border-t-[#7f65e8]"
                    />
                  ) : null}
                  <AgentFace
                    imageUrl={agent.avatarImageUrl}
                    name={agent.name}
                    seed={agent.avatarSeed}
                    size={52}
                    state={faceState}
                  />
                  {unread > 0 ? (
                    <span className="absolute -top-[2px] left-[42px] flex size-[20px] items-center justify-center rounded-[10px] border-2 border-(--bg-canvas) bg-[#7f65e8] font-bold text-[11px] leading-none text-white">
                      {unread > 99 ? "99" : unread}
                    </span>
                  ) : null}
                </span>
                <span className="w-full truncate text-center font-medium text-[12px] leading-normal text-(--text-default)">
                  {agent.name}
                </span>
              </button>
            );
          })}
        </div>
      ) : null}

      {/* Grupos e linhas de conversa (Figma 200:327942 + 200:327946) */}
      {ordered.length === 0 && !agentsQuery.isPending ? (
        <div className="flex flex-1 flex-col items-center justify-center px-8 py-16 text-center">
          <p className="font-semibold text-[15px] text-(--text-strong)">
            {t("No agents yet")}
          </p>
          <p className="mt-1.5 text-[13.5px] text-(--text-muted)">
            {t(
              "Tap + above to start a conversation or create your first agent.",
            )}
          </p>
        </div>
      ) : (
        <div className="flex flex-col">
          {groups.map((group) => {
            const key = group.id ?? "__loose__";
            const isCollapsed = collapsed[key] ?? group.collapsed;
            const showHeader = groups.length > 1 || Boolean(group.name);
            const sectionLabel = group.name || t("No section");
            return (
              <div className="flex flex-col" key={key}>
                {showHeader ? (
                  <button
                    aria-expanded={!isCollapsed}
                    className="flex w-full items-center gap-[6px] px-[20px] pt-[8px] pb-[6px] text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    onClick={() => toggleGroup(key)}
                    type="button"
                  >
                    <span className="min-w-0 flex-1 truncate font-semibold text-[11px] tracking-[0.66px] text-(--text-muted) uppercase">
                      {sectionLabel}
                    </span>
                    <span className="shrink-0 font-medium text-[11px] text-(--text-faint) tabular-nums">
                      {group.agents.length}
                    </span>
                    {isCollapsed ? (
                      <IconChevronRight
                        aria-hidden="true"
                        className="size-3.5 shrink-0 text-(--text-faint)"
                      />
                    ) : (
                      <IconChevronDown
                        aria-hidden="true"
                        className="size-3.5 shrink-0 text-(--text-faint)"
                      />
                    )}
                  </button>
                ) : null}
                {!isCollapsed ? (
                  <div className="flex flex-col">
                    {group.agents.map((agent) => {
                      const ch = latestByAgent.get(agent.id);
                      const unread = unreadByAgent.get(agent.id) ?? 0;
                      const working =
                        (ch?.busy ?? false) || (ch?.work?.length ?? 0) > 0;
                      const att = attentionByAgent.get(agent.id);
                      const faceState = faceStateOf(att, working);
                      const failed = faceState === "error";
                      const timeText = rowTime(
                        ch?.lastMessageAt ?? ch?.createdAt,
                        i18n.language,
                      );
                      const preview = working
                        ? `${t("Working")}${ch?.summary ? ` · ${ch.summary}` : ""}`
                        : ch?.lastMessage
                          ? ch.lastMessageAgentId
                            ? ch.lastMessage
                            : `${t("You")}: ${ch.lastMessage}`
                          : agent.title || t("Start a conversation");
                      return (
                        <button
                          className="flex w-full items-start gap-[12px] px-[20px] pt-[10px] text-left outline-none active:bg-(--bg-hover) focus-visible:ring-2 focus-visible:ring-ring"
                          key={agent.id}
                          onClick={() => openAgent(agent)}
                          type="button"
                        >
                          <span className="relative flex size-[48px] shrink-0 items-center justify-center">
                            {working ? (
                              <span
                                aria-hidden="true"
                                className="pointer-events-none absolute inset-0 animate-spin rounded-full border-2 border-[#7f65e8]/25 border-t-[#7f65e8]"
                              />
                            ) : null}
                            <AgentFace
                              imageUrl={agent.avatarImageUrl}
                              name={agent.name}
                              seed={agent.avatarSeed}
                              size={42}
                              state={faceState}
                            />
                          </span>
                          <span className="flex min-w-0 flex-1 flex-col gap-[3px] border-b border-(--border-default) pt-[2px] pb-[12px]">
                            <span className="flex w-full items-baseline gap-[6px]">
                              <span
                                className={cn(
                                  "shrink-0 text-[15px] leading-snug text-(--text-strong)",
                                  unread > 0 ? "font-semibold" : "font-medium",
                                )}
                              >
                                {agent.name}
                              </span>
                              {agent.title ? (
                                <span className="min-w-0 flex-1 truncate font-normal text-[12px] text-(--text-faint)">
                                  {agent.title}
                                </span>
                              ) : (
                                <span className="flex-1" />
                              )}
                              {timeText ? (
                                <span
                                  className={cn(
                                    "shrink-0 text-[12px] tabular-nums",
                                    unread > 0
                                      ? "font-semibold text-(--text-brand,#596aa9)"
                                      : "font-normal text-(--text-faint)",
                                  )}
                                >
                                  {timeText}
                                </span>
                              ) : null}
                            </span>
                            <span className="flex w-full items-center gap-[8px]">
                              <span
                                className={cn(
                                  "min-w-0 flex-1 truncate text-[13.5px] leading-snug",
                                  failed
                                    ? "font-medium text-(--text-danger,#a23d35)"
                                    : working
                                      ? "font-normal text-(--text-brand,#596aa9)"
                                      : unread > 0
                                        ? "font-medium text-(--text-strong)"
                                        : "font-normal text-(--text-muted)",
                                )}
                              >
                                {preview}
                              </span>
                              {unread > 0 ? (
                                <span className="flex size-[20px] shrink-0 items-center justify-center rounded-[10px] bg-[#7f65e8] font-bold text-[11px] leading-none text-white tabular-nums">
                                  {unread > 99 ? "99" : unread}
                                </span>
                              ) : null}
                            </span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
