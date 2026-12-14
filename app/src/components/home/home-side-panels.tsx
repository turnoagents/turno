import { useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import type { WaitingHomeEntry } from "@/components/approvals/waiting";
import { ChannelAvatar } from "@/components/channels/avatar";
import { PanelSheet } from "@/components/layout/detail-panel";
import { Button } from "@/components/ui/button";
import { useIsMobile } from "@/hooks/use-mobile";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { decideApprovalMutationOptions } from "@/lib/approvals";
import { alwaysAllowLabel } from "@/lib/approvals/standing";
import { untitledLine } from "@/lib/channels/label";
import type { ChannelSummary } from "@/lib/channels/queries";
import { stopCarriedTurn } from "@/lib/copilot/carried-turn";
import { relativeTime } from "@/lib/relative-time";
import { runRoutineNowMutationOptions } from "@/lib/routines/mutations";
import {
  type RoutineRecord,
  routinesQueryOptions,
} from "@/lib/routines/queries";
import type { BotTask } from "@/lib/tasks/queries";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";

/*
 * THE HOME'S SIDE PANELS (Figma Início v2, frames 7 198:62394, 8 198:63296 and 9 198:64175).
 *
 * "Ver todos", "Ver tudo" and "Agentes" on the Home's blocks open the whole list over the page, in
 * the 440 column every right-hand detail uses: a 52 header with the count and the close, the filter
 * chips, the rows grouped by when, and on each row the decisions that are safe from here. Closed by
 * the X or Esc; on a phone it is the whole screen with a "‹".
 */

const HOUR_MS = 60 * 60 * 1000;

/**
 * "Anel · trabalhando" (Figma 198:64175 and 198:55331): a whole 1.5 brand ring 3 out from a working
 * face, on the Home's block and in its side panel.
 */
export function WorkingRing({ children }: { children: ReactNode }) {
  return (
    <span className="relative inline-flex shrink-0" data-testid="working-ring">
      {children}
      <span
        aria-hidden
        className="pointer-events-none absolute -inset-[3px] rounded-full border-[1.5px] border-(--ws-brand)"
      />
    </span>
  );
}

/** The floating card of the frames: 8 from the edges, under the tab bar, 12 corners, soft shadow. */
const FLOATING =
  "bg-(--bg-canvas) data-[side=right]:sm:top-12 data-[side=right]:sm:right-2 data-[side=right]:sm:bottom-2 data-[side=right]:sm:h-auto sm:rounded-[12px] sm:border sm:border-border sm:shadow-[0px_8px_32px_0px_#0000001a]";

function SidePanel({
  children,
  count,
  onClose,
  open,
  testId,
  title,
}: {
  children: ReactNode;
  count?: number;
  onClose: () => void;
  open: boolean;
  testId: string;
  title: string;
}) {
  return (
    <PanelSheet
      className={FLOATING}
      headerTitle={
        <span className="flex items-center gap-2" data-testid={testId}>
          <span className="truncate font-medium text-(--text-strong) text-[14px] leading-[22px] tracking-[-0.07px]">
            {title}
          </span>
          {count !== undefined ? (
            <span className="shrink-0 rounded-full bg-(--bg-muted) px-1.5 py-px font-medium text-[11px] text-muted-foreground tabular-nums leading-[14px] tracking-[0.22px]">
              {count}
            </span>
          ) : null}
        </span>
      }
      onClose={onClose}
      open={open}
      title={title}
    >
      {children}
    </PanelSheet>
  );
}

/** Filter chips of the frames: the chosen one filled, the others outlined, each with its count. */
function Chips<K extends string>({
  chips,
  onChange,
  value,
}: {
  chips: { key: K; label: string; count: number }[];
  onChange: (key: K) => void;
  value: K;
}) {
  return (
    <div
      className="flex shrink-0 items-center gap-1.5 overflow-x-auto px-4 pt-3 pb-2 [scrollbar-width:none] max-sm:gap-1"
      role="toolbar"
    >
      {chips.map((chip) => {
        const on = chip.key === value;
        return (
          <button
            aria-pressed={on}
            className={cn(
              "flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-[5px] font-medium text-[12px] leading-4 max-sm:gap-1 max-sm:px-2",
              on
                ? "border-transparent bg-(--bg-selected) text-(--text-strong)"
                : "border-border text-(--text-default) hover:bg-(--bg-hover)",
            )}
            key={chip.key}
            onClick={() => onChange(chip.key)}
            type="button"
          >
            {chip.label}
            <span className="text-muted-foreground tabular-nums">
              {chip.count}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function GroupLabel({ children }: { children: ReactNode }) {
  return (
    <p className="px-4 pt-3 pb-1 font-medium text-[12px] text-muted-foreground leading-4">
      {children}
    </p>
  );
}

/** One row of a panel: face, title, one line on it, who and when, then its buttons. */
function PanelRow({
  actions,
  face,
  meta,
  note,
  testId,
  title,
  error,
}: {
  actions?: ReactNode;
  face: ReactNode;
  meta: string;
  note?: string | null;
  testId: string;
  title: string;
  error?: string | null;
}) {
  return (
    <div
      className="flex min-w-0 items-start gap-3 px-4 py-3"
      data-testid={testId}
    >
      <span className="shrink-0">{face}</span>
      <div className="flex min-w-0 flex-1 flex-col gap-[3px]">
        <p className="break-words font-medium text-(--text-strong) text-[14px] leading-5">
          {title}
        </p>
        {note ? (
          <p className="break-words text-(--text-default) text-[13px] leading-5">
            {note}
          </p>
        ) : null}
        <p className="text-[12px] text-muted-foreground leading-4">{meta}</p>
        {error ? (
          <p className="text-destructive text-xs" role="alert">
            {error}
          </p>
        ) : null}
        {actions ? (
          <div className="flex flex-wrap items-center gap-1.5 pt-1.5">
            {actions}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return (
    <p className="px-4 py-6 text-center text-[13px] text-muted-foreground">
      {children}
    </p>
  );
}

function Scroll({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain pt-1 pb-2 [scrollbar-width:thin]">
      {children}
    </div>
  );
}

/* ---------------------------------------------------------------- 7 · Esperando você */

function WaitingRow({ entry }: { entry: WaitingHomeEntry }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const decision = useMutation(decideApprovalMutationOptions(queryClient));
  const open = () => {
    if (entry.channelId)
      void navigate({
        to: "/channel/$channelId",
        params: { channelId: entry.channelId },
      });
    else void navigate({ to: "/tasks/board" });
  };
  const busy = decision.isPending;
  const decide = (choice: "allow_once" | "allow_always" | "deny" | "handled") =>
    decision.mutate({ id: entry.id, choice });
  /*
   * THE SAME DECISIONS AS THE BOARD'S CARD, NO MORE (#628). Sending, paying and deleting are seen
   * whole in the conversation: here they get "See" and "Deny" only. "Always allow here" only where
   * the card offers it too.
   */
  const actions =
    entry.kind === "question" ? (
      <Button onClick={open} size="sm" variant="secondary">
        {t("Answer")}
      </Button>
    ) : entry.handOff ? (
      <>
        <Button disabled={busy} onClick={() => decide("handled")} size="sm">
          {t("I did it myself")}
        </Button>
        <Button onClick={open} size="sm" variant="secondary">
          {t("See")}
        </Button>
        <Button
          disabled={busy}
          onClick={() => decide("deny")}
          size="sm"
          variant="ghost"
        >
          {t("Don't do it")}
        </Button>
      </>
    ) : (
      <>
        {entry.choice === "allow_once" ? (
          <Button
            disabled={busy}
            onClick={() => decide("allow_once")}
            size="sm"
          >
            {t("Allow once")}
          </Button>
        ) : null}
        {entry.standing ? (
          <Button
            disabled={busy}
            onClick={() => decide("allow_always")}
            size="sm"
            variant="secondary"
          >
            {alwaysAllowLabel(entry.botName, (key, options) =>
              String(t(key, options as never)),
            )}
          </Button>
        ) : (
          <Button onClick={open} size="sm" variant="secondary">
            {t("See")}
          </Button>
        )}
        <Button
          disabled={busy}
          onClick={() => decide("deny")}
          size="sm"
          variant="ghost"
        >
          {t("Decline")}
        </Button>
      </>
    );
  return (
    <PanelRow
      actions={actions}
      error={decision.error?.message}
      face={
        <AbstractAvatar
          imageUrl={entry.avatarImageUrl}
          name={entry.botName}
          seed={entry.avatarSeed}
          size={28}
          {...(entry.kind === "question" ? { state: "waiting" as const } : {})}
        />
      }
      meta={[
        t("Conversation with {{name}}", { name: entry.botName }),
        relativeTime(entry.createdAt),
      ].join(" · ")}
      note={entry.note}
      testId={`home-side-waiting-${entry.kind}`}
      title={entry.title}
    />
  );
}

/** "Now" is the last hour, everything older is "Earlier", newest first in each (Figma 198:62419 and 198:62541). */
export function splitByHour<T extends { createdAt: string }>(
  items: readonly T[],
  now = Date.now(),
) {
  const recent: T[] = [];
  const older: T[] = [];
  for (const item of items) {
    const at = Date.parse(item.createdAt);
    (Number.isFinite(at) && now - at <= HOUR_MS ? recent : older).push(item);
  }
  // Newest first in each group, whatever order the Home's block keeps (questions before requests).
  const newest = (a: T, b: T) =>
    (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0);
  return { recent: recent.sort(newest), older: older.sort(newest) };
}

/**
 * A routine whose last run failed, as the phone's Pendências draws it (Figma 199:63380): the
 * title in red, the cause, when, and the two ways on: run it again, or open it to read the error.
 */
function AlertRow({ routine }: { routine: RoutineRecord }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const run = useMutation(runRoutineNowMutationOptions(queryClient));
  const name = routine.title || routine.schedule;
  return (
    <div
      className="flex min-w-0 items-start gap-3 px-4 py-3"
      data-testid="home-side-waiting-alert"
    >
      <span className="shrink-0">
        <ChannelAvatar participantIds={[routine.agentId]} size={28} />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-[3px]">
        <p className="break-words font-medium text-[14px] text-destructive leading-5">
          {t("The routine {{name}} failed", { name })}
        </p>
        {routine.lastRun?.summary ? (
          <p className="break-words text-(--text-default) text-[13px] leading-5">
            {routine.lastRun.summary}
          </p>
        ) : null}
        {routine.lastRun?.at ? (
          <p className="text-[12px] text-muted-foreground leading-4">
            {relativeTime(routine.lastRun.at)}
          </p>
        ) : null}
        {run.error ? (
          <p className="text-destructive text-xs" role="alert">
            {run.error.message}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-1.5 pt-1.5">
          <Button
            disabled={run.isPending}
            onClick={() => run.mutate(routine.id)}
            size="sm"
          >
            {t("Try again", { context: "routine" })}
          </Button>
          <Button
            onClick={() =>
              void navigate({
                to: "/routines",
                search: { routine: routine.id },
              })
            }
            size="sm"
            variant="secondary"
          >
            {t("See the error")}
          </Button>
        </div>
      </div>
    </div>
  );
}

export function WaitingSidePanel({
  entries,
  onClose,
  open,
}: {
  entries: WaitingHomeEntry[];
  onClose: () => void;
  open: boolean;
}) {
  const { t } = useTranslation();
  const isMobile = useIsMobile();
  const [filter, setFilter] = useState<
    "all" | "approvals" | "access" | "questions"
  >("all");
  /*
   * ON A PHONE THIS IS "PENDÊNCIAS" (Figma 199:63380): the requests and the routines that failed,
   * under All · Requests · Alerts. The computer's panel keeps the four request filters.
   */
  const routines = useQuery({ ...routinesQueryOptions(), enabled: isMobile });
  const alerts = isMobile
    ? (routines.data?.routines ?? []).filter(
        (routine) => routine.enabled && routine.lastRun?.status === "failed",
      )
    : [];
  const [phoneFilter, setPhoneFilter] = useState<"all" | "requests" | "alerts">(
    "all",
  );
  if (isMobile) {
    const showRequests = phoneFilter !== "alerts";
    const showAlerts = phoneFilter !== "requests";
    const sorted = [...entries].sort(
      (a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0),
    );
    const nothing =
      (!showRequests || sorted.length === 0) &&
      (!showAlerts || alerts.length === 0);
    return (
      <SidePanel
        count={entries.length + alerts.length}
        onClose={onClose}
        open={open}
        testId="home-side-waiting"
        title={t("Pending", { context: "phone" })}
      >
        <Chips
          chips={[
            {
              key: "all",
              label: t("All"),
              count: entries.length + alerts.length,
            },
            { key: "requests", label: t("Requests"), count: entries.length },
            { key: "alerts", label: t("Alerts"), count: alerts.length },
          ]}
          onChange={setPhoneFilter}
          value={phoneFilter}
        />
        <Scroll>
          {nothing ? <Empty>{t("Nothing here.")}</Empty> : null}
          <div className="flex flex-col divide-y divide-(--border-default)">
            {showAlerts
              ? alerts.map((routine) => (
                  <AlertRow key={routine.id} routine={routine} />
                ))
              : null}
            {showRequests
              ? sorted.map((entry) => (
                  <WaitingRow entry={entry} key={entry.key} />
                ))
              : null}
          </div>
        </Scroll>
      </SidePanel>
    );
  }
  const count = (group: WaitingHomeEntry["group"]) =>
    entries.filter((entry) => entry.group === group).length;
  const shown =
    filter === "all"
      ? entries
      : entries.filter((entry) => entry.group === filter);
  const { recent, older } = splitByHour(shown);
  return (
    <SidePanel
      count={entries.length}
      onClose={onClose}
      open={open}
      testId="home-side-waiting"
      title={t("Waiting for you")}
    >
      <Chips
        chips={[
          { key: "all", label: t("All"), count: entries.length },
          {
            key: "approvals",
            label: t("Approvals"),
            count: count("approvals"),
          },
          {
            key: "access",
            label: t("Access", { context: "filter" }),
            count: count("access"),
          },
          {
            key: "questions",
            label: t("Questions"),
            count: count("questions"),
          },
        ]}
        onChange={setFilter}
        value={filter}
      />
      <Scroll>
        {shown.length === 0 ? <Empty>{t("Nothing here.")}</Empty> : null}
        {recent.length > 0 ? <GroupLabel>{t("Now")}</GroupLabel> : null}
        {recent.map((entry) => (
          <WaitingRow entry={entry} key={entry.key} />
        ))}
        {older.length > 0 ? <GroupLabel>{t("Earlier")}</GroupLabel> : null}
        {older.map((entry) => (
          <WaitingRow entry={entry} key={entry.key} />
        ))}
      </Scroll>
    </SidePanel>
  );
}

/* ---------------------------------------------------------------- 8 · Prontos para você ver */

function dayOf(iso: string) {
  const date = new Date(iso);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

export function ReadySidePanel({
  onClose,
  open,
  tasks,
}: {
  onClose: () => void;
  open: boolean;
  tasks: BotTask[];
}) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const agents = useQuery(agentListQueryOptions());
  const [filter, setFilter] = useState<"all" | "review" | "done">("all");
  const byId = new Map((agents.data ?? []).map((agent) => [agent.id, agent]));
  const inReview = tasks.filter((task) => task.status === "ready_for_review");
  const shown =
    filter === "all"
      ? tasks
      : filter === "review"
        ? inReview
        : tasks.filter((task) => task.status !== "ready_for_review");
  const today = dayOf(new Date().toISOString());
  const yesterday = today - 24 * HOUR_MS;
  const groups = new Map<number, BotTask[]>();
  for (const task of shown) {
    const day = dayOf(task.resolvedAt ?? task.updatedAt);
    groups.set(day, [...(groups.get(day) ?? []), task]);
  }
  const dayLabel = (day: number) =>
    day === today
      ? t("Today")
      : day === yesterday
        ? t("Yesterday")
        : new Intl.DateTimeFormat(i18n.language, {
            weekday: "long",
            day: "numeric",
            month: "long",
          }).format(new Date(day));
  const when = (task: BotTask, day: number) => {
    const iso = task.resolvedAt ?? task.updatedAt;
    return day === today
      ? relativeTime(iso)
      : new Intl.DateTimeFormat(i18n.language, {
          hour: "2-digit",
          minute: "2-digit",
        }).format(new Date(iso));
  };
  return (
    <SidePanel
      count={tasks.length}
      onClose={onClose}
      open={open}
      testId="home-side-ready"
      title={t("Ready for you to see")}
    >
      <Chips
        chips={[
          { key: "all", label: t("All"), count: tasks.length },
          { key: "review", label: t("In review"), count: inReview.length },
          {
            key: "done",
            label: t("Done", { context: "filter" }),
            count: tasks.length - inReview.length,
          },
        ]}
        onChange={setFilter}
        value={filter}
      />
      <Scroll>
        {shown.length === 0 ? <Empty>{t("Nothing here.")}</Empty> : null}
        {[...groups.entries()]
          .sort(([a], [b]) => b - a)
          .map(([day, list]) => (
            <div key={day}>
              <GroupLabel>
                <span className="inline-block first-letter:uppercase">
                  {dayLabel(day)}
                </span>
              </GroupLabel>
              {list.map((task) => {
                const agent = byId.get(task.agentId);
                const review = task.status === "ready_for_review";
                const state = review
                  ? t("Waiting for your review.")
                  : t("Done.", { context: "task" });
                const openConversation = () =>
                  void navigate({
                    to: "/channel/$channelId",
                    params: { channelId: task.channelId },
                  });
                return (
                  <PanelRow
                    actions={
                      <>
                        {review ? (
                          <Button
                            onClick={() =>
                              void navigate({
                                to: "/tasks/board",
                                search: { card: task.id },
                              })
                            }
                            size="sm"
                          >
                            {t("Review")}
                          </Button>
                        ) : null}
                        <Button
                          onClick={openConversation}
                          size="sm"
                          variant="secondary"
                        >
                          {t("Open")}
                        </Button>
                      </>
                    }
                    face={
                      <AbstractAvatar
                        imageUrl={agent?.avatarImageUrl}
                        name={agent?.name || task.title}
                        seed={agent?.avatarSeed || task.agentId}
                        size={28}
                      />
                    }
                    key={task.id}
                    meta={[t("Task"), agent?.name, when(task, day)]
                      .filter(Boolean)
                      .join(" · ")}
                    note={task.next ? `${state} ${task.next}` : state}
                    testId="home-side-ready-row"
                    title={task.title}
                  />
                );
              })}
            </div>
          ))}
      </Scroll>
    </SidePanel>
  );
}

/* ---------------------------------------------------------------- 9 · Trabalhando agora */

function WorkingRow({ channel }: { channel: ChannelSummary }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const agents = useQuery(agentListQueryOptions());
  const solo = channel.agentIds.length === 1 ? channel.agentIds[0] : undefined;
  const name =
    (solo && agents.data?.find((agent) => agent.id === solo)?.name) ||
    channel.name;
  /*
   * "Parar" is the conversation's own server stop (the one its Stop button sends when the server
   * carries the turn). Only a conversation with one agent has one agent to stop.
   */
  const stop = useMutation({
    mutationFn: () => stopCarriedTurn(solo ?? "", channel.threadId),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["channels"] }),
  });
  return (
    <PanelRow
      actions={
        <>
          <Button
            onClick={() =>
              void navigate({
                to: solo ? "/channel/$channelId" : "/group/$channelId",
                params: { channelId: channel.id },
              })
            }
            size="sm"
            variant="secondary"
          >
            {t("Open conversation")}
          </Button>
          {solo && channel.threadId ? (
            <Button
              disabled={stop.isPending || stop.isSuccess}
              onClick={() => stop.mutate()}
              size="sm"
              variant="ghost"
            >
              {stop.isPending ? t("Stopping…") : t("Stop")}
            </Button>
          ) : null}
        </>
      }
      error={stop.error ? t("Couldn't stop the Bot. Try again.") : null}
      face={
        <WorkingRing>
          <ChannelAvatar
            participantIds={channel.agentIds}
            size={28}
            state="working"
          />
        </WorkingRing>
      }
      meta={t("Conversation with {{name}}", { name })}
      note={channel.summary || untitledLine(channel) || t("New conversation")}
      testId="home-side-working-row"
      title={name}
    />
  );
}

export function WorkingSidePanel({
  channels,
  onClose,
  open,
}: {
  channels: ChannelSummary[];
  onClose: () => void;
  open: boolean;
}) {
  const { t } = useTranslation();
  return (
    <SidePanel
      count={channels.length}
      onClose={onClose}
      open={open}
      testId="home-side-working"
      title={t("Working now")}
    >
      <Scroll>
        {channels.length === 0 ? (
          <Empty>{t("Nobody is working right now.")}</Empty>
        ) : (
          <GroupLabel>{t("Now")}</GroupLabel>
        )}
        {channels.map((channel) => (
          <WorkingRow channel={channel} key={channel.id} />
        ))}
      </Scroll>
    </SidePanel>
  );
}
