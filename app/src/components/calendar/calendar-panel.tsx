import { IconDots, IconPencil, IconPlayerPlay } from "@tabler/icons-react";
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentFace } from "@/components/agents/agent-face";
import { DetailPanel, PanelHeader } from "@/components/layout/detail-panel";
import { EditRoutinePanelContent } from "@/components/routines/edit-routine-panel";
import { NewRoutinePanelContent } from "@/components/routines/new-routine-panel";
import {
  RoutinePanelBody,
  type RoutinePanelTab,
} from "@/components/routines/routine-panel";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useIsMobile } from "@/hooks/use-mobile";
import { mainChannelOf } from "@/lib/agents/main-channel";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { calendarKeys } from "@/lib/calendar/queries";
import {
  channelListQueryOptions,
  mainChannelQueryOptions,
} from "@/lib/channels/queries";
import { type RoutineDraft, suggestedRoutineName } from "@/lib/routines/form";
import {
  runRoutineNowMutationOptions,
  setRoutineEnabledMutationOptions,
} from "@/lib/routines/mutations";
import { routinesQueryOptions } from "@/lib/routines/queries";
import { queryClient } from "@/query-client";

/**
 * The Calendar's side card (#708), the same shell as the Routines tab: `DetailPanel`, 440 wide,
 * draggable to 720, its own card beside the page card and its own header (⋯, ⤢, ×). The form and
 * the routine body are the Routines ones; only this shell and the data it reads are the Calendar's.
 */
export function CalendarPanel({
  children,
  draft,
  onClose,
  onCreated,
  open,
  routineId,
}: {
  /** The calendar page, the main pane the card sits beside. */
  children: ReactNode;
  /** What the form opens with, when a slot or the bar opened it. */
  draft: RoutineDraft | null;
  onClose: () => void;
  /** The server confirmed a new routine: the grid can read it again. */
  onCreated: () => void;
  open: boolean;
  /** The routine an event opened; null on the New routine side. */
  routineId: string | null;
}) {
  const { t } = useTranslation();
  const mobile = useIsMobile();
  const reduceMotion = useReducedMotion();
  const [detailWidth, setDetailWidth] = useState(440);
  const routines = useQuery(routinesQueryOptions());
  const agents = useQuery(agentListQueryOptions());
  const channels = useInfiniteQuery(channelListQueryOptions());
  const [editing, setEditing] = useState(false);
  const [tab, setTab] = useState<RoutinePanelTab>("overview");
  const routine = routineId
    ? (routines.data?.routines.find((row) => row.id === routineId) ?? null)
    : null;
  const runNow = useMutation(runRoutineNowMutationOptions(queryClient));
  const setEnabled = useMutation(setRoutineEnabledMutationOptions(queryClient));
  const mainByAgent = new Map<string, string>();
  for (const bot of agents.data ?? []) {
    const main = mainChannelOf(channels.data, bot.id);
    if (main) mainByAgent.set(bot.id, main.id);
  }
  /*
   * THE ROUTINE'S MAIN CONVERSATION (#697 P1 again): the roster only carries the pages loaded so
   * far, so the calendar asks for this one when the map does not have it. Otherwise a routine that
   * posts in its Bot's main reads as an untitled conversation.
   */
  const mainLookup = useQuery({
    ...mainChannelQueryOptions(routine?.agentId ?? ""),
    enabled: routine !== null && !mainByAgent.has(routine?.agentId ?? ""),
  });
  /*
   * A routine created with no channel posts in its Bot's main. When neither the roster nor the
   * lookup named it, the routine's own channel is that main (#708 r2): show the place by its role,
   * never "Untitled conversation".
   */
  const looksLikeMain =
    routine !== null &&
    routine.dedicatedChannel === false &&
    (routine.channel.title === null ||
      routine.channel.title === "New conversation");
  const mainChannelId = routine
    ? looksLikeMain
      ? routine.channel.id
      : (mainByAgent.get(routine.agentId) ?? mainLookup.data?.id)
    : undefined;
  const refreshCalendar = () =>
    void queryClient.invalidateQueries({ queryKey: calendarKeys.all });
  const agent = routine
    ? agents.data?.find((bot) => bot.id === routine.agentId)
    : undefined;

  const content =
    editing && routine ? (
      <EditRoutinePanelContent
        agent={agent}
        mainChannelId={mainChannelId}
        onCancel={() => setEditing(false)}
        onDone={() => {
          setEditing(false);
          refreshCalendar();
        }}
        routine={routine}
      />
    ) : routine ? (
      <RoutinePanelBody
        bot={agent}
        enabledPending={
          setEnabled.isPending && setEnabled.variables?.id === routine.id
        }
        mainChannelId={mainChannelId}
        onEdit={() => setEditing(true)}
        onRunNow={() =>
          runNow.mutate(routine.id, { onSettled: refreshCalendar })
        }
        onTabChange={setTab}
        onToggle={(next) =>
          setEnabled.mutate(
            { id: routine.id, enabled: next },
            { onSettled: refreshCalendar },
          )
        }
        routine={routine}
        runPending={runNow.isPending && runNow.variables === routine.id}
        tab={tab}
      />
    ) : routineId ? (
      <div className="flex flex-col items-start gap-3 p-5">
        <p className="text-muted-foreground text-sm">
          {t("This routine is no longer here.")}
        </p>
        <Button onClick={onClose} size="sm" type="button" variant="outline">
          {t("Close")}
        </Button>
      </div>
    ) : (
      <NewRoutinePanelContent
        agentId={draft?.agentId}
        channelId={draft?.channelId}
        draft={draft ?? undefined}
        onDone={() => {
          refreshCalendar();
          onCreated();
        }}
      />
    );

  const title = routine ? (
    <span className="flex min-w-0 items-center gap-2">
      <AgentFace
        imageUrl={agent?.avatarImageUrl}
        name={routine.title ?? t("Routine")}
        seed={routine.agentId}
        size={24}
      />
      <span className="truncate">
        {routine.title ??
          suggestedRoutineName(routine.instruction) ??
          t("Routine")}
      </span>
    </span>
  ) : (
    t("New routine")
  );

  const actions =
    routine && !editing ? (
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              aria-label={t("Actions for {{title}}", {
                title: routine.title ?? t("Routine"),
              })}
              size="icon-sm"
              variant="ghost"
            />
          }
        >
          <IconDots />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onClick={() => runNow.mutate(routine.id)}>
            <IconPlayerPlay />
            {t("Run now")}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => setEditing(true)}>
            <IconPencil />
            {t("Edit")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    ) : undefined;

  if (mobile) {
    return (
      <>
        {children}
        <AnimatePresence>
          {open ? (
            <>
              <motion.div
                animate={{ opacity: 1 }}
                aria-hidden="true"
                className="fixed inset-0 z-40 bg-(--overlay-scrim)"
                exit={{ opacity: 0 }}
                initial={{ opacity: 0 }}
                onClick={onClose}
                transition={{ duration: reduceMotion ? 0.1 : 0.2 }}
              />
              <motion.aside
                animate={{ y: 0, opacity: 1 }}
                className="fixed inset-x-0 top-[100px] bottom-0 z-50 flex flex-col overflow-hidden rounded-t-[16px] border border-(--border-default) bg-(--bg-canvas) shadow-[0_1px_3px_rgba(26,26,38,0.05)]"
                data-testid="calendar-mobile-sheet"
                exit={{
                  y: "100%",
                  opacity: 0,
                  transition: {
                    duration: reduceMotion ? 0.15 : 0.2,
                    ease: [0.4, 0, 1, 1],
                  },
                }}
                initial={{ y: "100%", opacity: reduceMotion ? 0 : 1 }}
                transition={{
                  y: {
                    duration: reduceMotion ? 0 : 0.25,
                    ease: [0.2, 0, 0, 1],
                  },
                  opacity: { duration: 0.07 },
                }}
              >
                <div
                  aria-hidden="true"
                  className="absolute top-[5px] left-1/2 h-[4px] w-[36px] -translate-x-1/2 rounded-[2px] bg-(--border-strong)"
                />
                <PanelHeader
                  actions={actions}
                  className="pr-2"
                  onClose={onClose}
                  title={title}
                />
                <div className="flex min-h-0 flex-1 flex-col">{content}</div>
              </motion.aside>
            </>
          ) : null}
        </AnimatePresence>
      </>
    );
  }

  return (
    <DetailPanel
      actions={actions}
      backOnMobile={false}
      detail={content}
      detailScroll={false}
      detailWidth={detailWidth}
      onClose={onClose}
      onDetailWidthChange={setDetailWidth}
      open={open}
      pageFadesItself
      splitCards
      title={title}
    >
      {children}
    </DetailPanel>
  );
}
