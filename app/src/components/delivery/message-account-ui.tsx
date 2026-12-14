import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { AgentFace } from "@/components/agents/agent-face";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toast } from "@/components/ui/toast";
import { GONE_BOT } from "@/lib/agents/bot-names";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { conversationTitle } from "@/lib/channels/label";
import {
  type ChannelSummary,
  channelListQueryOptions,
} from "@/lib/channels/queries";
import { deliveryKey } from "@/lib/delivery";
import { retargetDeliveryAccount } from "@/lib/delivery-accounts";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";

/*
 * The pieces Conexões › Mensagens draws twice, with the measures of the Figma code (200:342204 for
 * Você, 200:343073 for Empresa): the card, the title, the tag, the 32 px button and the two pickers.
 */
export const CARD =
  "w-full overflow-hidden rounded-[14px] border border-(--border-default) bg-(--bg-canvas)";
export const ACTION = "h-8 shrink-0 rounded-[8px] px-3 text-[13px]";
export const CONNECT = "h-8 shrink-0 rounded-[8px] pr-3 pl-2.5 text-[13px]";

const TAG = {
  success: "bg-(--tint-success) text-(--text-success)",
  warning: "bg-(--tint-warning) text-(--text-warning)",
  danger: "bg-(--tint-danger) text-(--text-danger)",
  neutral: "bg-(--bg-muted) text-(--text-muted)",
} as const;

export function Tag({
  tone,
  children,
}: {
  tone: keyof typeof TAG;
  children: React.ReactNode;
}) {
  return (
    <span
      className={cn(
        "shrink-0 rounded-full px-2 py-0.5 font-medium text-[11.5px] leading-[normal]",
        TAG[tone],
      )}
    >
      {children}
    </span>
  );
}

export const statusTag = {
  connected: "success",
  pairing: "warning",
  action_required: "warning",
  error: "danger",
  disabled: "neutral",
} as const;

export function SectionTitle({
  title,
  description,
}: {
  title: string;
  description: string;
}) {
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-[3px] leading-[normal]">
      <h2 className="font-semibold text-(--text-strong) text-[15px]">
        {title}
      </h2>
      <p className="text-(--text-muted) text-[12.5px]">{description}</p>
    </div>
  );
}

/** The conversations an account can write in, and the one an agent gets when nobody picks. */
export function useAnswering() {
  const channels = useInfiniteQuery(channelListQueryOptions());
  const list = (channels.data ?? []).filter(
    // A customer's conversation is that customer's: it is never where a number starts writing.
    (channel) => channel.active && !channel.delivery,
  );
  const conversationsOf = (agentId: string) =>
    list.filter((channel) => channel.agentIds.includes(agentId));
  return {
    conversationsOf,
    /** The agent's own conversation before any space it shares. */
    defaultFor: (agentId: string) => {
      const own = conversationsOf(agentId);
      return own.find((channel) => channel.agentIds.length === 1) ?? own[0];
    },
    reachable: new Set(list.flatMap((channel) => channel.agentIds)),
  };
}

export function useRetarget() {
  const { t } = useTranslation();
  return useMutation({
    mutationFn: retargetDeliveryAccount,
    onError: () =>
      toast.add({
        title: t("Couldn't change who answers. Try again."),
        type: "error",
      }),
    // "delivery" is the first part of both lists' keys, the person's and the company's.
    onSettled: () => queryClient.invalidateQueries({ queryKey: deliveryKey }),
  });
}

const TRIGGER =
  "h-8 gap-1.5 rounded-[8px] border-(--border-default) bg-(--bg-canvas) px-2.5 py-0 font-medium text-(--text-strong) text-[13px] data-[size=default]:h-8 dark:bg-(--bg-canvas) [&>svg:last-child]:size-3.5 [&>svg:last-child]:text-(--text-strong)";

export function AgentSelect({
  value,
  fallbackName,
  reachable,
  disabled,
  onChange,
  className,
}: {
  value: string | null | undefined;
  /** What the server calls the agent, for one this person does not have in their list. */
  fallbackName?: string | null | undefined;
  reachable: Set<string>;
  disabled?: boolean;
  onChange: (agentId: string) => void;
  className?: string;
}) {
  const { t } = useTranslation();
  const agents = useQuery(agentListQueryOptions());
  const hidden = useQuery(agentListQueryOptions(true));
  const all = [...(agents.data ?? []), ...(hidden.data ?? [])];
  const current = all.find((agent) => agent.id === value);
  const choices = (agents.data ?? []).filter(
    (agent) => agent.id === value || reachable.has(agent.id),
  );
  const name =
    current?.name ??
    fallbackName ??
    (value ? (agents.isPending ? "" : t(GONE_BOT)) : t("Choose an agent"));
  return (
    <Select
      disabled={disabled}
      onValueChange={(next) => {
        if (next && next !== value) onChange(next);
      }}
      value={value ?? null}
    >
      <SelectTrigger
        aria-label={t("Which agent answers?")}
        className={cn(TRIGGER, className)}
      >
        <SelectValue>
          {() => (
            <span className="flex min-w-0 items-center gap-1.5">
              {current ? (
                <AgentFace
                  imageUrl={current.avatarImageUrl}
                  name={current.name}
                  seed={current.avatarSeed}
                  size={18}
                />
              ) : null}
              <span className="truncate">{name}</span>
            </span>
          )}
        </SelectValue>
      </SelectTrigger>
      <SelectContent
        align="start"
        alignItemWithTrigger={false}
        className="min-w-52"
      >
        {choices.map((agent) => (
          <SelectItem key={agent.id} value={agent.id}>
            <AgentFace
              imageUrl={agent.avatarImageUrl}
              name={agent.name}
              seed={agent.avatarSeed}
              size={18}
            />
            <span className="truncate">{agent.name}</span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function ConversationSelect({
  value,
  agentName,
  conversations,
  disabled,
  onChange,
  className,
}: {
  value: string;
  agentName: string;
  conversations: ChannelSummary[];
  disabled?: boolean;
  onChange: (channelId: string) => void;
  className?: string;
}) {
  const { t } = useTranslation();
  const label = (channel: ChannelSummary) =>
    conversationTitle(channel) ||
    (channel.agentIds.length > 1
      ? channel.name
      : t("Conversation with {{name}}", { name: agentName }));
  const current = conversations.find((channel) => channel.id === value);
  return (
    <Select
      disabled={disabled}
      onValueChange={(next) => {
        if (next && next !== value) onChange(next);
      }}
      value={value}
    >
      <SelectTrigger
        aria-label={t("Appears in")}
        className={cn(TRIGGER, className)}
      >
        <SelectValue>
          {() => (
            <span className="truncate">
              {current ? label(current) : t("Main conversation")}
            </span>
          )}
        </SelectValue>
      </SelectTrigger>
      <SelectContent
        align="end"
        alignItemWithTrigger={false}
        className="max-w-80 min-w-52"
      >
        {conversations.map((channel) => (
          <SelectItem key={channel.id} value={channel.id}>
            <span className="max-w-64 truncate">{label(channel)}</span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
