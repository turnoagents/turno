import {
  IconAt,
  IconCheck,
  IconPlus,
  IconSearch,
  IconX,
} from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { useIsMobile } from "@/hooks/use-mobile";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import {
  addChannelAgentsMutationOptions,
  removeChannelAgentMutationOptions,
} from "@/lib/channels/mutations";
import {
  addGroupMemberMutationOptions,
  groupKeys,
  groupQueryOptions,
  removeGroupMemberMutationOptions,
  setGroupMentionOnlyMutationOptions,
} from "@/lib/groups";
import { agoLabel } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import { ChannelAvatar } from "./avatar";
import { closeSpaceWork } from "./space-work";

/**
 * Who is in a group, from its top bar: how many people, and a dialog listing them where the creator
 * can take someone out, anyone else can leave, and anyone in it can add a person who has signed in
 * here. Everyone added sees the whole conversation.
 *
 * The dialog is separate from the button (#487 v2) so a phone can open it from the header's only
 * "…" menu instead of a second free-standing control.
 */
/*
 * WHICH SPACE HAS ITS PEOPLE PANEL OPEN (Figma Espaços 5, 208:398820). The button lives in the top
 * bar and the panel beside the transcript, in two different trees, so the one bit they share is
 * kept here. On a phone the same button opens the dialog instead.
 */
let peoplePanelFor: string | null = null;
const peoplePanelListeners = new Set<() => void>();
function setPeoplePanel(channelId: string | null) {
  peoplePanelFor = channelId;
  for (const listener of peoplePanelListeners) listener();
}
function subscribePeoplePanel(listener: () => void) {
  peoplePanelListeners.add(listener);
  return () => peoplePanelListeners.delete(listener);
}
/** Closes the people panel, when the work panel takes its place (Figma Espaços 2). */
export function closeSpacePeoplePanel() {
  if (peoplePanelFor) setPeoplePanel(null);
}
/** Whether this Space's people panel is open on a computer. */
export function useSpacePeoplePanel(channelId: string) {
  const openFor = useSyncExternalStore(
    subscribePeoplePanel,
    () => peoplePanelFor,
    () => null,
  );
  return {
    open: openFor === channelId,
    close: () => setPeoplePanel(null),
    toggle: () => {
      closeSpaceWork();
      setPeoplePanel(openFor === channelId ? null : channelId);
    },
  };
}

export function GroupPeopleButton({ channelId }: { channelId: string }) {
  const group = useQuery(groupQueryOptions(channelId));
  const [open, setOpen] = useState(false);
  const isMobile = useIsMobile();
  const panel = useSpacePeoplePanel(channelId);
  const { t } = useTranslation();
  const people = group.data?.people ?? [];
  if (!group.data) return null;
  const bots = group.data.bots;
  const total = bots.length + people.length;
  const label =
    people.length === 1
      ? t("{{count}} person", { count: people.length })
      : t("{{count}} people", { count: people.length });
  /*
   * WHO IS IN THE SPACE, AS FACES (Figma Espaços 1, 208:395887): up to three Bots overlapping, the
   * first person's initial, and how many are here in all, in one pill that opens the people.
   */
  const faces = bots.slice(0, 3);
  const firstPerson = people[0];
  return (
    <>
      <button
        aria-label={label}
        className="ml-auto inline-flex h-[32px] shrink-0 items-center gap-[8px] rounded-full border border-(--border-default) bg-(--bg-selected) pr-[10px] pl-[6px] outline-none transition-colors hover:bg-(--app-hover) focus-visible:ring-2 focus-visible:ring-ring"
        aria-expanded={isMobile ? undefined : panel.open}
        data-testid="group-people-button"
        onClick={() => (isMobile ? setOpen(true) : panel.toggle())}
        type="button"
      >
        <span aria-hidden className="isolate flex items-center">
          {faces.map((bot, index) => (
            <span
              className="-mr-[7px] relative flex size-[22px] overflow-hidden rounded-full border-[1.5px] border-(--bg-surface) bg-(--bg-surface)"
              key={bot.id}
              style={{ zIndex: faces.length + 1 - index }}
            >
              <ChannelAvatar participantIds={[bot.id]} size={19} />
            </span>
          ))}
          {firstPerson ? (
            <span className="relative z-0 flex size-[22px] items-center justify-center rounded-full border-[1.5px] border-(--bg-surface) bg-(--bg-muted) font-semibold text-(--text-default) text-[10px]">
              {(firstPerson.name || firstPerson.email)
                .trim()
                .charAt(0)
                .toUpperCase()}
            </span>
          ) : null}
        </span>
        <span className="font-medium text-(--text-strong) text-[12.5px] tabular-nums">
          {total}
        </span>
      </button>
      {isMobile ? (
        <GroupPeopleDialog
          channelId={channelId}
          onOpenChange={setOpen}
          open={open}
        />
      ) : null}
    </>
  );
}

export function GroupPeopleDialog({
  channelId,
  open,
  onOpenChange,
}: {
  channelId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const { t } = useTranslation();
  const group = useQuery(groupQueryOptions(channelId));
  const me = useQuery(currentUserQueryOptions()).data;
  const mentionOnly = useMutation(
    setGroupMentionOnlyMutationOptions(queryClient, channelId),
  );
  const people = group.data?.people ?? [];
  if (!group.data) return null;
  const iCreated = people.some(
    (person) => person.creator && person.userId === me?.id,
  );
  const manyPeople = people.length > 1;
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("People in this space")}</DialogTitle>
          <DialogDescription>
            {manyPeople
              ? t(
                  "Everyone here sees the whole conversation. Agents answer when you @ them.",
                )
              : t(
                  "Everyone here sees the whole conversation. Every agent in it answers you.",
                )}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="mt-4 grid grid-cols-[minmax(0,1fr)] gap-4 overflow-y-auto">
          {manyPeople ? (
            <div className="flex items-start gap-3 rounded-lg border border-border p-3">
              <Switch
                aria-label={t("Agents only reply when mentioned (@)")}
                checked={group.data.mentionOnly}
                disabled={!iCreated || mentionOnly.isPending}
                id={`mention-only-${channelId}`}
                onCheckedChange={(checked) => mentionOnly.mutate(checked)}
              />
              <div className="min-w-0 flex-1">
                <label
                  className="block text-sm font-medium"
                  htmlFor={`mention-only-${channelId}`}
                >
                  {t("Agents only reply when mentioned (@)")}
                </label>
              </div>
              <span
                aria-label={t(
                  "Prevents the agent from joining a conversation between people and spending the model for nothing.",
                )}
                className="grid size-5 shrink-0 cursor-help place-items-center rounded-full border border-border text-xs text-muted-foreground"
                role="img"
                title={t(
                  "Prevents the agent from joining a conversation between people and spending the model for nothing.",
                )}
              >
                ?
              </span>
            </div>
          ) : null}
          <div className="flex flex-col gap-[2px]">
            <span className="px-[6px] font-semibold text-(--text-muted) text-[12px]">
              {t("Agents")}
            </span>
            <SpaceAgentRows
              bots={group.data.bots}
              canManage={iCreated}
              channelId={channelId}
            />
          </div>
          <div className="flex flex-col gap-[2px]">
            <span className="px-[6px] font-semibold text-(--text-muted) text-[12px]">
              {t("People")}
            </span>
            <SpacePeopleRows canManage={iCreated} channelId={channelId} />
          </div>
          {mentionOnly.error ? (
            <p className="text-destructive text-sm" role="alert">
              {mentionOnly.error.message}
            </p>
          ) : null}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}

/** A Space holds up to this many agents (server: POST /api/channels/:id/agents, #743). */
const SPACE_AGENT_LIMIT = 20;

/**
 * Adding and taking out agents in a Space (#743, Figma "Espaços · adicionar e tirar agente" 5b/5c).
 * Only who started the Space may; the server says the same. The group's own read is refreshed after
 * either, because the people list is drawn from it.
 */
function useSpaceAgents(channelId: string) {
  const queryClient = useQueryClient();
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: groupKeys.detail(channelId) });
  const base = addChannelAgentsMutationOptions(queryClient);
  const add = useMutation({
    ...base,
    onSettled: async (...args) => {
      await base.onSettled?.(...args);
      await refresh();
    },
  });
  const baseRemove = removeChannelAgentMutationOptions(queryClient);
  const remove = useMutation({
    ...baseRemove,
    onSettled: async (...args) => {
      await baseRemove.onSettled?.(...args);
      await refresh();
    },
  });
  return { add, remove };
}

/** The list under "Add agent": the person's own agents not here yet, each with Add. */
function AddAgentPicker({
  channelId,
  inSpace,
  onClose,
}: {
  channelId: string;
  inSpace: string[];
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const agents = useQuery(agentListQueryOptions()).data ?? [];
  const { add } = useSpaceAgents(channelId);
  const [query, setQuery] = useState("");
  const [added, setAdded] = useState<string[]>([]);
  const search = useRef<HTMLInputElement>(null);
  // The picker opens on a click, so typing a name can start right away.
  useEffect(() => search.current?.focus(), []);
  const needle = query.trim().toLowerCase();
  const choices = agents.filter(
    (agent) =>
      (!inSpace.includes(agent.id) || added.includes(agent.id)) &&
      (!needle ||
        agent.name.toLowerCase().includes(needle) ||
        (agent.title ?? "").toLowerCase().includes(needle)),
  );
  const full = inSpace.length >= SPACE_AGENT_LIMIT;
  return (
    <div
      className="my-[4px] flex flex-col gap-[4px] rounded-[12px] border border-(--border-default) bg-(--bg-sunken) px-[8px] pt-[8px] pb-[10px]"
      data-testid="space-add-agent"
    >
      <div className="flex items-center gap-[8px] py-[2px] pr-[2px] pl-[6px]">
        <span className="min-w-0 flex-1 font-semibold text-(--text-strong) text-[12.5px]">
          {t("Add agent")}
        </span>
        <button
          aria-label={t("Close")}
          className="flex size-[24px] items-center justify-center rounded-full text-(--text-muted) outline-none hover:bg-(--app-hover) focus-visible:ring-2 focus-visible:ring-ring"
          onClick={onClose}
          type="button"
        >
          <IconX className="size-3.5" />
        </button>
      </div>
      <label className="flex h-[32px] items-center gap-[6px] rounded-full border border-(--border-default) bg-(--bg-surface) px-[10px] focus-within:ring-2 focus-within:ring-ring">
        <IconSearch aria-hidden className="size-3.5 text-(--text-faint)" />
        <input
          aria-label={t("Search agents")}
          ref={search}
          className="min-w-0 flex-1 bg-transparent text-(--text-strong) text-[12.5px] outline-none placeholder:text-(--text-faint)"
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t("Search agents")}
          value={query}
        />
      </label>
      {choices.length ? (
        choices.map((agent) => {
          const done = added.includes(agent.id);
          return (
            <div
              className="flex h-[44px] items-center gap-[10px] rounded-[10px] pr-[8px] pl-[6px]"
              key={agent.id}
            >
              <ChannelAvatar participantIds={[agent.id]} size={28} />
              <div className="flex min-w-0 flex-1 flex-col gap-px leading-normal">
                <span className="truncate font-medium text-(--text-strong) text-[13.5px]">
                  {agent.name}
                </span>
                {agent.title ? (
                  <span className="truncate text-(--text-muted) text-[12px]">
                    {agent.title}
                  </span>
                ) : null}
              </div>
              {done ? (
                <span className="flex shrink-0 items-center gap-1 font-medium text-(--text-success) text-[12px]">
                  <IconCheck aria-hidden className="size-3.5" />
                  {t("Added")}
                </span>
              ) : (
                <button
                  aria-label={t("Add {{name}}", { name: agent.name })}
                  className="h-[28px] shrink-0 rounded-full bg-(--action-primary) px-[10px] font-medium text-(--action-on-primary) text-[12px] outline-none hover:bg-(--action-primary-hover) focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                  disabled={full || add.isPending}
                  onClick={() =>
                    add.mutate(
                      { channelId, agentIds: [agent.id] },
                      {
                        onSuccess: () =>
                          setAdded((list) => [...list, agent.id]),
                      },
                    )
                  }
                  type="button"
                >
                  {t("Add")}
                </button>
              )}
            </div>
          );
        })
      ) : (
        <p className="px-[6px] py-[8px] text-(--text-muted) text-[12.5px]">
          {needle
            ? t("No agent with that name.")
            : t("All your agents are already here.")}
        </p>
      )}
      <p className="px-[6px] pt-[4px] text-(--text-faint) text-[11.5px]">
        {full
          ? t("This space already has 20 agents.")
          : t("Only agents you use. Up to 20 per space.")}
      </p>
      {add.error ? (
        <p className="px-[6px] text-destructive text-[12px]" role="alert">
          {add.error.message}
        </p>
      ) : null}
    </div>
  );
}

/** Taking one agent out asks on its own row: what ends, what stays, and the two answers. */
function RemoveAgentConfirm({
  channelId,
  agent,
  onDone,
}: {
  channelId: string;
  agent: { id: string; name: string };
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const { remove } = useSpaceAgents(channelId);
  return (
    <div
      className="my-[4px] flex flex-col gap-[8px] rounded-[12px] border border-(--border-default) bg-(--bg-sunken) p-[12px]"
      data-testid="space-remove-agent"
    >
      <div className="flex items-center gap-[10px]">
        <ChannelAvatar participantIds={[agent.id]} size={28} />
        <span className="min-w-0 flex-1 font-semibold text-(--text-strong) text-[13px]">
          {t("Remove {{name}} from the space?", { name: agent.name })}
        </span>
      </div>
      <p className="text-(--text-muted) text-[12px] leading-4">
        {t(
          "Its questions, handoffs and approvals here end. What it already said stays in the conversation.",
        )}
      </p>
      <div className="flex justify-end gap-[6px]">
        <button
          className="h-[28px] rounded-full border border-(--border-default) bg-(--bg-surface) px-[10px] font-medium text-(--text-strong) text-[12px] outline-none hover:bg-(--app-hover) focus-visible:ring-2 focus-visible:ring-ring"
          onClick={onDone}
          type="button"
        >
          {t("Cancel")}
        </button>
        <button
          className="h-[28px] rounded-full bg-(--status-danger) px-[10px] font-medium text-[12px] text-(--text-inverse) outline-none hover:bg-(--status-danger)/90 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
          disabled={remove.isPending}
          onClick={() =>
            remove.mutate(
              { channelId, agentId: agent.id },
              { onSuccess: onDone },
            )
          }
          type="button"
        >
          {t("Remove from space")}
        </button>
      </div>
      {remove.error ? (
        <p className="text-destructive text-[12px]" role="alert">
          {remove.error.message}
        </p>
      ) : null}
    </div>
  );
}

/**
 * The agents of a Space as rows, with Add agent and Remove for the person who started it. Shared by
 * the computer's panel and the phone's dialog so both do the same thing.
 */
function SpaceAgentRows({
  channelId,
  bots,
  canManage,
  meta,
}: {
  channelId: string;
  bots: { id: string; name: string }[];
  canManage: boolean;
  meta?: (botId: string) => React.ReactNode;
}) {
  const { t } = useTranslation();
  const agents = useQuery(agentListQueryOptions()).data;
  const [picking, setPicking] = useState(false);
  const [confirming, setConfirming] = useState<string | null>(null);
  return (
    <>
      {bots.map((bot) => {
        if (confirming === bot.id)
          return (
            <RemoveAgentConfirm
              agent={bot}
              channelId={channelId}
              key={bot.id}
              onDone={() => setConfirming(null)}
            />
          );
        const title = agents?.find((agent) => agent.id === bot.id)?.title;
        // The last agent stays: a Space with none has nobody to answer.
        const removable = canManage && bots.length > 1;
        return (
          <div
            className="group/agent flex h-[44px] items-center gap-[10px] rounded-[10px] pr-[8px] pl-[6px] hover:bg-(--bg-hover)"
            data-testid="space-agent-row"
            key={bot.id}
          >
            <ChannelAvatar participantIds={[bot.id]} size={28} />
            <div className="flex min-w-0 flex-1 flex-col gap-px leading-normal">
              <span className="truncate font-medium text-(--text-strong) text-[13.5px]">
                {bot.name}
              </span>
              {title ? (
                <span className="truncate text-(--text-muted) text-[12px]">
                  {title}
                </span>
              ) : null}
            </div>
            {meta ? (
              <span
                className={cn(
                  "shrink-0",
                  removable &&
                    "group-focus-within/agent:hidden group-hover/agent:hidden",
                )}
              >
                {meta(bot.id)}
              </span>
            ) : null}
            {removable ? (
              <button
                aria-label={t("Remove {{name}}", { name: bot.name })}
                className="hidden h-[28px] shrink-0 rounded-full border border-(--border-default) bg-(--bg-surface) px-[10px] font-medium text-(--text-strong) text-[12px] outline-none hover:bg-(--app-hover) focus-visible:flex focus-visible:items-center focus-visible:ring-2 focus-visible:ring-ring group-focus-within/agent:flex group-focus-within/agent:items-center group-hover/agent:flex group-hover/agent:items-center max-md:flex max-md:items-center"
                onClick={() => {
                  setPicking(false);
                  setConfirming(bot.id);
                }}
                type="button"
              >
                {t("Remove")}
              </button>
            ) : null}
          </div>
        );
      })}
      {canManage ? (
        picking ? (
          <AddAgentPicker
            channelId={channelId}
            inSpace={bots.map((bot) => bot.id)}
            onClose={() => setPicking(false)}
          />
        ) : (
          <button
            className="flex h-[36px] items-center gap-[8px] rounded-[10px] px-[8px] text-(--text-muted) text-[13px] outline-none hover:bg-(--app-hover) hover:text-(--text-strong) focus-visible:ring-2 focus-visible:ring-ring"
            data-testid="space-add-agent-button"
            onClick={() => {
              setConfirming(null);
              setPicking(true);
            }}
            type="button"
          >
            <IconPlus aria-hidden className="size-4" />
            {t("Add agent")}
          </button>
        )
      ) : null}
    </>
  );
}

/**
 * The people of a Space as rows, with Remove or Leave, and adding someone by e-mail. Shared by the
 * computer's panel and the phone's dialog, like the agents above.
 */
function SpacePeopleRows({
  channelId,
  canManage,
}: {
  channelId: string;
  canManage: boolean;
}) {
  const queryClient = useQueryClient();
  const { t } = useTranslation();
  const people = useQuery(groupQueryOptions(channelId)).data?.people ?? [];
  const me = useQuery(currentUserQueryOptions()).data;
  const add = useMutation(
    addGroupMemberMutationOptions(queryClient, channelId),
  );
  const remove = useMutation(
    removeGroupMemberMutationOptions(queryClient, channelId),
  );
  const [email, setEmail] = useState("");
  return (
    <>
      {people.map((person) => {
        const self = person.userId === me?.id;
        const removable = self ? !person.creator : canManage;
        const shown = person.name ?? person.email;
        return (
          <div
            className="group/person flex h-[44px] items-center gap-[10px] rounded-[10px] pr-[8px] pl-[6px]"
            key={person.userId}
          >
            <span
              aria-hidden
              className="flex size-[28px] shrink-0 items-center justify-center rounded-full bg-(--bg-muted) font-semibold text-(--text-default) text-[12px]"
            >
              {shown.trim().charAt(0).toUpperCase()}
            </span>
            <div className="flex min-w-0 flex-1 flex-col gap-px leading-normal">
              <span className="truncate font-medium text-(--text-strong) text-[13.5px]">
                {self ? t("{{name}} (you)", { name: shown }) : shown}
              </span>
              <span className="truncate text-(--text-muted) text-[12px]">
                {person.creator ? t("Started this space") : person.email}
              </span>
            </div>
            {removable ? (
              <button
                aria-label={
                  self
                    ? t("Leave this space")
                    : `${t("Remove")} ${person.email}`
                }
                className="h-[28px] shrink-0 rounded-full border border-(--border-default) px-[10px] font-medium text-(--text-strong) text-[12px] opacity-0 outline-none max-md:opacity-100 transition-opacity hover:bg-(--app-hover) focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring group-hover/person:opacity-100 disabled:opacity-50"
                disabled={remove.isPending}
                onClick={() => remove.mutate(person.userId)}
                type="button"
              >
                {self ? t("Leave") : t("Remove")}
              </button>
            ) : null}
          </div>
        );
      })}
      <form
        className="flex items-center gap-[6px] pt-[6px]"
        onSubmit={(event) => {
          event.preventDefault();
          add.mutate(email.trim(), { onSuccess: () => setEmail("") });
        }}
      >
        <input
          aria-label={t("Their email")}
          className="h-[34px] min-w-0 flex-1 rounded-full border border-(--border-default) bg-(--bg-canvas) px-[12px] text-(--text-strong) text-[12.5px] outline-none placeholder:text-(--text-muted) focus-visible:ring-2 focus-visible:ring-ring"
          onChange={(event) => setEmail(event.target.value)}
          placeholder={t("Add someone by email")}
          type="email"
          value={email}
        />
        <button
          className="h-[34px] shrink-0 rounded-full bg-(--bg-muted) px-[12px] font-medium text-(--text-strong) text-[12.5px] outline-none hover:bg-(--app-hover) focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
          disabled={!email.trim() || add.isPending}
          type="submit"
        >
          {t("Add")}
        </button>
      </form>
      {add.error || remove.error ? (
        <p className="px-[6px] pt-[6px] text-destructive text-sm" role="alert">
          {(add.error ?? remove.error)?.message}
        </p>
      ) : null}
    </>
  );
}

/**
 * The people panel beside a Space on a computer (Figma Espaços 5, 208:398820): its Bots with their
 * cargo, its people, adding someone by e-mail, and the @-only switch at the foot. The same actions
 * as the phone's dialog, from the same mutations.
 */
export function GroupPeoplePanel({ channelId }: { channelId: string }) {
  const queryClient = useQueryClient();
  const { t } = useTranslation();
  const panel = useSpacePeoplePanel(channelId);
  const group = useQuery(groupQueryOptions(channelId));
  const me = useQuery(currentUserQueryOptions()).data;
  const mentionOnly = useMutation(
    setGroupMentionOnlyMutationOptions(queryClient, channelId),
  );
  // Leaving the Space closes its panel, so the next Space opens on its transcript alone.
  useEffect(
    () => () => {
      if (peoplePanelFor === channelId) setPeoplePanel(null);
    },
    [channelId],
  );
  if (!panel.open || !group.data) return null;
  const { bots, people } = group.data;
  const iCreated = people.some(
    (person) => person.creator && person.userId === me?.id,
  );
  const manyPeople = people.length > 1;
  const section = (label: string, count: number) => (
    <div className="flex items-center gap-[6px] px-[6px] pt-[10px] pb-[4px]">
      <span className="font-semibold text-(--text-muted) text-[12px]">
        {label}
      </span>
      <span className="rounded-full bg-(--bg-muted) px-[6px] py-px font-medium text-(--text-muted) text-[11px] tabular-nums">
        {count}
      </span>
    </div>
  );
  return (
    <aside
      aria-label={t("People in this space")}
      className="my-2 mr-2 flex w-[320px] shrink-0 flex-col overflow-hidden rounded-[12px] border border-(--border-default) bg-(--bg-surface) shadow-[0px_1px_3px_0px_#0000000d] max-md:hidden"
      data-testid="space-people-panel"
    >
      <div className="flex h-[56px] shrink-0 items-center gap-[8px] border-(--border-default) border-b pr-[12px] pl-[16px]">
        <h2 className="min-w-0 flex-1 truncate font-semibold text-(--text-strong) text-[14px]">
          {t("People in this space")}
        </h2>
        <button
          aria-label={t("Close")}
          className="flex size-[30px] items-center justify-center rounded-full text-(--text-muted) outline-none hover:bg-(--app-hover) focus-visible:ring-2 focus-visible:ring-ring"
          onClick={panel.close}
          type="button"
        >
          <IconX className="size-4" />
        </button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-[2px] overflow-y-auto px-[10px] py-[12px]">
        {section(t("Agents"), bots.length)}
        <SpaceAgentRows
          bots={bots}
          canManage={iCreated}
          channelId={channelId}
          meta={(botId) => {
            const busy = group.data.working?.some(
              (item) => item.agentId === botId,
            );
            // The last thing it said here, or now while it works (Figma 208:398837).
            const spokeAt = group.data.messages.findLast(
              (message) => message.agentId === botId,
            )?.createdAt;
            return busy || spokeAt ? (
              <span className="text-(--text-muted) text-[11.5px] tabular-nums">
                {busy ? t("now") : agoLabel(spokeAt ?? "").toLowerCase()}
              </span>
            ) : null;
          }}
        />
        {section(t("People"), people.length)}
        <SpacePeopleRows canManage={iCreated} channelId={channelId} />
        {mentionOnly.error ? (
          <p
            className="px-[6px] pt-[6px] text-destructive text-sm"
            role="alert"
          >
            {mentionOnly.error.message}
          </p>
        ) : null}
      </div>
      {manyPeople ? (
        <div className="flex shrink-0 items-center gap-[10px] border-(--border-default) border-t px-[16px] py-[12px]">
          <IconAt aria-hidden className="size-4 shrink-0 text-(--text-muted)" />
          <label
            className="min-w-0 flex-1 text-balance text-(--text-default) text-[12.5px] leading-snug"
            htmlFor={`space-mention-only-${channelId}`}
            title={t(
              "Prevents the agent from joining a conversation between people and spending the model for nothing.",
            )}
          >
            {t("Agents only reply when mentioned (@)")}
          </label>
          <Switch
            aria-label={t("Agents only reply when mentioned (@)")}
            checked={group.data.mentionOnly}
            disabled={!iCreated || mentionOnly.isPending}
            id={`space-mention-only-${channelId}`}
            onCheckedChange={(checked) => mentionOnly.mutate(checked)}
          />
        </div>
      ) : null}
    </aside>
  );
}
