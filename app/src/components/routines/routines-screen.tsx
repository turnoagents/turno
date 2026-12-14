import {
  IconAdjustmentsHorizontal,
  IconAlertTriangle,
  IconChevronDown,
  IconPlus,
  IconRobot,
  IconSearch,
} from "@tabler/icons-react";
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { AgentFace } from "@/components/agents/agent-face";
import { DetailPanel } from "@/components/layout/detail-panel";
import { PageShell } from "@/components/layout/page-shell";
import { RestartDialog } from "@/components/settings/restart-dialog";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { FilterChip } from "@/components/ui/filter-chip";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import { LazyBlockErrorBoundary } from "@/components/ui/lazy-block-error-boundary";
import {
  SegmentedControl,
  type SegmentedOption,
} from "@/components/ui/segmented-control";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast";
import { undoToast } from "@/components/ui/undo-toast";
import { useIsMobile } from "@/hooks/use-mobile";
import { mainChannelOf } from "@/lib/agents/main-channel";
import { type AgentProfile, agentListQueryOptions } from "@/lib/agents/queries";
import {
  channelListQueryOptions,
  mainChannelQueryOptions,
} from "@/lib/channels/queries";
import { useIsSolo } from "@/lib/deployment/use-solo";
import { restartOpenBotMutationOptions } from "@/lib/desktop/mutations";
import { desktopShell } from "@/lib/desktop/shell";
import { appConfig } from "@/lib/generated/application-config";
import { shownRoutineEnabled } from "@/lib/in-background";
import { relativeTime } from "@/lib/relative-time";
import { MAIN_CONVERSATION, type RoutineDraft } from "@/lib/routines/form";
import {
  filterRoutines,
  groupRoutines,
  type RoutineStatusFilter,
  routineCounts,
  routineName,
  STATUS_FILTERS,
} from "@/lib/routines/list";
import {
  deleteRoutineMutationOptions,
  runRoutineNowMutationOptions,
  setRoutineEnabledMutationOptions,
} from "@/lib/routines/mutations";
import {
  nothingIsFiring,
  type RoutineRecord,
  routinesQueryOptions,
} from "@/lib/routines/queries";
import {
  registerUndo,
  unregisterUndo,
  useUndoShortcut,
} from "@/lib/routines/undo";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";
import { EditRoutinePanelContent } from "./edit-routine-panel";
import { NewRoutinePanelContent } from "./new-routine-panel";
import { RoutineListRow } from "./routine-list-row";
import { RoutineMenu } from "./routine-menu";
import { RoutinePanelBody, type RoutinePanelTab } from "./routine-panel";
import {
  RoutinesBulkButton,
  RoutinesBulkProvider,
  useRoutinesBulk,
} from "./routines-bulk";
import { RoutinesEmpty } from "./routines-empty";

/** What the address holds: which routine (or New routine) is in the column, and its tab. */
export type RoutinesSearch = {
  new?: boolean;
  routine?: string;
  /** The routine's column is showing its fields rather than its overview. */
  edit?: boolean;
  /** A Bot a new routine starts for. */
  agentId?: string;
  /** A conversation a new routine was asked from. */
  channelId?: string;
  tab?: RoutinePanelTab;
  /** Phase 2 (#789): switch between classic list and React Flow view. */
  view?: "list" | "flow";
};

const DELETE_HOLD_MS = 6_000;

const LazyRoutineFlowView = lazy(() =>
  import("./routine-flow-view").then((mod) => ({
    default: mod.RoutineFlowView,
  })),
);

function statusLabel(filter: RoutineStatusFilter, t: TFunction): string {
  switch (filter) {
    case "active":
      return t("Active", { context: "routines" });
    case "paused":
      return t("Paused", { context: "routines" });
    case "failed":
      return t("With a failure");
    default:
      return t("All", { context: "routines" });
  }
}

/**
 * The Routines tab as approved on 04/12: a bar with search, the four situations, an agent filter,
 * Pause all and New routine; a 56px-row list; and a 440px column for New routine or the routine
 * that is open. The column is in the address (`?routine=` / `?new`), so Back closes it and a link
 * opens it.
 *
 * Delete is held for six seconds in this tab. The row leaves at once and a toast offers Undo (⌘Z
 * too); only when the hold ends does the DELETE leave. Closing the tab or reloading kills the
 * timer, which is the safe outcome: the routine stays and no message claims otherwise.
 */
export function RoutinesScreen({
  deleteHoldMs = DELETE_HOLD_MS,
  onSearchChange,
  search,
}: {
  /** How long Delete is held before the request leaves. Six seconds in the app. */
  deleteHoldMs?: number;
  onSearchChange: (search: RoutinesSearch) => void;
  search: RoutinesSearch;
}) {
  const [agentFilter, setAgentFilter] = useState<string | undefined>(undefined);
  return (
    <RoutinesBulkProvider resumeWhenAllPaused>
      <RoutinesScreenBody
        agentFilter={agentFilter}
        deleteHoldMs={deleteHoldMs}
        onAgentFilterChange={setAgentFilter}
        onSearchChange={onSearchChange}
        search={search}
      />
    </RoutinesBulkProvider>
  );
}

function RoutinesScreenBody({
  agentFilter,
  deleteHoldMs,
  onAgentFilterChange,
  onSearchChange,
  search,
}: {
  agentFilter: string | undefined;
  deleteHoldMs: number;
  onAgentFilterChange: (agentId: string | undefined) => void;
  onSearchChange: (search: RoutinesSearch) => void;
  search: RoutinesSearch;
}) {
  const { t } = useTranslation();
  const router = useRouter({ warn: false });
  const mobile = useIsMobile();
  const bulk = useRoutinesBulk();
  const routinesQuery = useQuery({
    ...routinesQueryOptions(),
    /*
     * A run that is open shows "Running…"; the list's snapshot does not move by itself, and without
     * this the row kept saying Running… after the run had finished (#559). Only while something is
     * open is there anything new to read.
     */
    refetchInterval: (query) =>
      (query.state.data?.routines ?? []).some(
        (routine) => routine.lastRun?.status === null,
      )
        ? 5_000
        : false,
  });
  const bots = useQuery(agentListQueryOptions());
  const hiddenBots = useQuery(agentListQueryOptions(true));
  const channels = useInfiniteQuery(channelListQueryOptions());
  const setEnabled = useMutation(setRoutineEnabledMutationOptions(queryClient));
  const runNow = useMutation(runRoutineNowMutationOptions(queryClient));
  const deleteRoutine = useMutation(deleteRoutineMutationOptions(queryClient));
  const solo = useIsSolo();
  const restart = useMutation(restartOpenBotMutationOptions(queryClient));
  const [askingRestart, setAskingRestart] = useState(false);
  const [query, setQuery] = useState("");
  const [agentMenuOpen, setAgentMenuOpen] = useState(false);
  const [status, setStatus] = useState<RoutineStatusFilter>("all");
  const [draft, setDraft] = useState<RoutineDraft | null>(null);
  const [draftKey, setDraftKey] = useState(0);
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const toastIds = useRef(new Map<string, string>());
  const searchInput = useRef<HTMLInputElement>(null);
  useUndoShortcut();

  const allBots = useMemo(() => {
    const byId = new Map<string, AgentProfile>();
    for (const bot of [...(bots.data ?? []), ...(hiddenBots.data ?? [])])
      byId.set(bot.id, bot);
    return byId;
  }, [bots.data, hiddenBots.data]);

  const mainByAgent = useMemo(() => {
    const byAgent = new Map<string, string>();
    for (const bot of allBots.values()) {
      const main = mainChannelOf(channels.data, bot.id);
      if (main) byAgent.set(bot.id, main.id);
    }
    return byAgent;
  }, [allBots, channels.data]);

  const allRoutines = routinesQuery.data?.routines ?? [];
  const visible = allRoutines.filter((routine) => !hidden.has(routine.id));
  const sweep = routinesQuery.data?.sweep;
  const counts = routineCounts(visible);
  const rows = filterRoutines(visible, {
    query,
    status,
    agentId: agentFilter,
    botName: (routine) => allBots.get(routine.agentId)?.name,
  });
  const groups = groupRoutines(rows);
  /* The bulk action is the list's: it sees exactly the rows the filter left (#697 r2). */
  const rowsKey = rows.map((routine) => routine.id).join("\n");
  const filtered =
    query.trim() !== "" || status !== "all" || agentFilter !== undefined;
  const setVisible = bulk?.setVisible;
  useEffect(() => {
    setVisible?.(rowsKey === "" ? [] : rowsKey.split("\n"), filtered);
  }, [rowsKey, filtered, setVisible]);
  const allPaused = visible.length > 0 && visible.every((r) => !r.enabled);
  const noWorker = !allPaused && nothingIsFiring(sweep, visible.length);
  const canRestart = solo && desktopShell() !== null;

  const opened = search.routine
    ? visible.find((routine) => routine.id === search.routine)
    : undefined;
  /*
   * THE MAIN CONVERSATION OF THE OPENED ROUTINE (#697 r2). The roster only carries the pages loaded
   * so far, and a long-lived Bot's main may not be one of them; asking for this one is what makes the
   * destination read as its main rather than as an untitled conversation.
   */
  const openedMain = useQuery({
    ...mainChannelQueryOptions(opened?.agentId ?? ""),
    enabled: opened !== undefined && !mainByAgent.has(opened.agentId),
  });
  const openedMainId = opened
    ? (mainByAgent.get(opened.agentId) ?? openedMain.data?.id)
    : undefined;
  const panelOpen = search.new === true || search.routine !== undefined;

  const closePanel = useCallback(() => {
    onSearchChange({});
  }, [onSearchChange]);

  const openRoutine = useCallback(
    (id: string) => {
      onSearchChange({ routine: id, tab: "overview" });
    },
    [onSearchChange],
  );

  const openNew = useCallback(
    (example: RoutineDraft | null = null) => {
      setDraft(example);
      setDraftKey((key) => key + 1);
      onSearchChange({
        new: true,
        ...(agentFilter ? { agentId: agentFilter } : {}),
      });
    },
    [agentFilter, onSearchChange],
  );

  /* `/` focuses the search, the shortcut the field advertises. */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey)
        return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      )
        return;
      event.preventDefault();
      searchInput.current?.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  /* Esc closes the column; a menu, select or dialog open over it takes Esc first. */
  useEffect(() => {
    if (!panelOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (
        document.querySelector(
          '[data-slot="dropdown-menu-content"],[data-slot="select-content"],[data-slot="dialog-content"],[data-slot="popover-content"]',
        )
      )
        return;
      event.preventDefault();
      closePanel();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [closePanel, panelOpen]);

  /* A hold dies with the tab: clear the timers and the notices, and send no DELETE. */
  useEffect(() => {
    const held = timers.current;
    const shown = toastIds.current;
    return () => {
      const heldIds = [...held.keys()];
      for (const timer of held.values()) clearTimeout(timer);
      held.clear();
      for (const id of shown.values()) undoToast.close(id);
      shown.clear();
      for (const id of heldIds) unregisterUndo(`delete:${id}`);
    };
  }, []);

  const undoDelete = useCallback((id: string) => {
    const timer = timers.current.get(id);
    if (!timer) return;
    clearTimeout(timer);
    timers.current.delete(id);
    const toastId = toastIds.current.get(id);
    if (toastId) undoToast.close(toastId);
    toastIds.current.delete(id);
    unregisterUndo(`delete:${id}`);
    setHidden((current) => {
      const next = new Set(current);
      next.delete(id);
      return next;
    });
  }, []);

  const scheduleDelete = (routine: RoutineRecord) => {
    if (timers.current.has(routine.id)) return;
    if (search.routine === routine.id) closePanel();
    setHidden((current) => new Set(current).add(routine.id));
    const name = routineName(routine);
    const undo = () => undoDelete(routine.id);
    const toastId = undoToast.add({
      title: t("Routine “{{name}}” deleted", { name }),
      timeout: 0,
      actionProps: { onClick: undo },
    });
    toastIds.current.set(routine.id, toastId);
    registerUndo(`delete:${routine.id}`, undo);
    const timer = setTimeout(() => {
      timers.current.delete(routine.id);
      toastIds.current.delete(routine.id);
      undoToast.close(toastId);
      unregisterUndo(`delete:${routine.id}`);
      deleteRoutine.mutate(routine.id, {
        onError: (error) => {
          setHidden((current) => {
            const next = new Set(current);
            next.delete(routine.id);
            return next;
          });
          toast.add({
            title: error.message,
            type: "error",
          });
        },
      });
    }, deleteHoldMs);
    timers.current.set(routine.id, timer);
  };

  const duplicate = (routine: RoutineRecord) => {
    const cadence = routine.cadence;
    setDraft({
      agentId: routine.agentId,
      instruction: routine.instruction,
      title: routine.title
        ? t("Copy of {{name}}", { name: routine.title })
        : "",
      repeat: cadence?.repeat ?? "weekdays",
      time: cadence?.time ?? "09:00",
      weekday: cadence ? String(cadence.weekday) : "1",
      channelId: MAIN_CONVERSATION,
    });
    setDraftKey((key) => key + 1);
    onSearchChange({ new: true });
  };

  const openConversation = (routine: RoutineRecord) => {
    if (routine.channel.gone || !router) return;
    void router.navigate({
      to: "/channel/$channelId",
      params: { channelId: routine.channel.id },
    });
  };

  const menuFor = (routine: RoutineRecord, pending: boolean) => (
    <RoutineMenu
      canDuplicate={routine.cadence !== null && routine.cadence !== undefined}
      onDelete={() => scheduleDelete(routine)}
      onDuplicate={() => duplicate(routine)}
      onEdit={() => onSearchChange({ routine: routine.id, edit: true })}
      onOpenConversation={() => openConversation(routine)}
      onRunNow={() => runNow.mutate(routine.id)}
      onToggleEnabled={() =>
        setEnabled.mutate(
          { id: routine.id, enabled: !routine.enabled },
          { onSuccess: () => bulk?.forget(routine.id) },
        )
      }
      pending={pending}
      routine={routine}
    />
  );

  const statusOptions: SegmentedOption<RoutineStatusFilter>[] =
    STATUS_FILTERS.map((filter) => ({
      id: filter,
      label:
        filter === "active"
          ? t("Active", { context: "routines" })
          : filter === "paused"
            ? t("Paused", { context: "routines" })
            : statusLabel(filter, t),
      count:
        filter === "all"
          ? counts.all
          : filter === "active"
            ? counts.active
            : filter === "paused"
              ? counts.paused
              : counts.failed,
      countTone: filter === "failed" ? "danger" : "muted",
    }));

  const agentItems = [...allBots.values()];
  const filteredAgent = agentFilter ? allBots.get(agentFilter) : undefined;

  const toolbar = (
    <>
      <InputGroup
        className={cn(
          "h-8 shrink-0 border-border bg-card shadow-none transition-[width,color,border-color,box-shadow] duration-200 ease-out max-sm:w-40",
          mobile && !panelOpen && "hidden",
          panelOpen ? "w-[200px]" : "w-60",
        )}
      >
        <InputGroupAddon>
          <IconSearch aria-hidden="true" className="size-4" />
        </InputGroupAddon>
        <InputGroupInput
          aria-label={t("Filter routines")}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t("Filter routines")}
          ref={searchInput}
          value={query}
        />
        <InputGroupAddon align="inline-end">
          <kbd className="rounded-sm border border-border px-[5px] py-px font-medium text-[11px] text-(--text-muted)">
            /
          </kbd>
        </InputGroupAddon>
      </InputGroup>

      {allRoutines.length === 0 ? null : mobile && !panelOpen ? (
        /* Figma 200:108788: on the phone the filters that fit are chips; the rest is in Filters. */
        <div className="flex items-center gap-1.5" data-testid="routine-chips">
          {(["all", "failed"] as const).map((filter) => {
            const on = status === filter;
            return (
              <button
                aria-pressed={on}
                className={cn(
                  "flex h-[34px] shrink-0 items-center gap-1.5 rounded-full px-3",
                  on
                    ? "border border-(--border-focus) bg-(--bg-selected) text-(--text-brand)"
                    : "bg-(--bg-muted) text-(--text-strong)",
                )}
                key={filter}
                onClick={() =>
                  setStatus(on && filter !== "all" ? "all" : filter)
                }
                type="button"
              >
                {filter === "failed" ? (
                  <span
                    aria-hidden="true"
                    className="size-[7px] rounded-full bg-(--text-danger)"
                  />
                ) : null}
                <span className="font-medium text-[13.5px]">
                  {statusLabel(filter, t)}
                </span>
                <span
                  className={cn(
                    "text-[12.5px]",
                    on ? "" : "text-(--text-faint)",
                  )}
                >
                  {filter === "all" ? counts.all : counts.failed}
                </span>
              </button>
            );
          })}
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <button
                  className="flex h-[34px] shrink-0 items-center gap-1.5 rounded-full bg-(--bg-muted) px-3 font-medium text-(--text-strong) text-[13.5px]"
                  type="button"
                >
                  <IconAdjustmentsHorizontal
                    aria-hidden="true"
                    className="size-4"
                    stroke={1.75}
                  />
                  {t("Filters")}
                </button>
              }
            />
            <DropdownMenuContent align="end" className="w-52">
              <DropdownMenuGroup>
                <DropdownMenuLabel>{t("Situation")}</DropdownMenuLabel>
                <DropdownMenuRadioGroup
                  onValueChange={(value) =>
                    setStatus(value as RoutineStatusFilter)
                  }
                  value={status}
                >
                  {STATUS_FILTERS.map((filter) => (
                    <DropdownMenuRadioItem key={filter} value={filter}>
                      {statusLabel(filter, t)}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuGroup>
              <DropdownMenuGroup>
                <DropdownMenuLabel>{t("Agent")}</DropdownMenuLabel>
                <DropdownMenuRadioGroup
                  onValueChange={(value) =>
                    onAgentFilterChange(value === "" ? undefined : value)
                  }
                  value={agentFilter ?? ""}
                >
                  <DropdownMenuRadioItem value="">
                    {t("All agents")}
                  </DropdownMenuRadioItem>
                  {agentItems.map((agent) => (
                    <DropdownMenuRadioItem key={agent.id} value={agent.id}>
                      {agent.name}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      ) : panelOpen || mobile ? (
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <FilterChip
                aria-label={t("Filter by situation")}
                className="h-8"
                type="button"
              >
                {statusLabel(status, t)}
                <IconChevronDown aria-hidden="true" className="size-3.5" />
              </FilterChip>
            }
          />
          <DropdownMenuContent align="start" className="w-44">
            <DropdownMenuRadioGroup
              onValueChange={(value) => setStatus(value as RoutineStatusFilter)}
              value={status}
            >
              {STATUS_FILTERS.map((filter) => (
                <DropdownMenuRadioItem key={filter} value={filter}>
                  {statusLabel(filter, t)}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        <>
          <SegmentedControl
            aria-label={t("Situation")}
            className="shrink-0"
            onValueChange={setStatus}
            options={statusOptions}
            value={status}
          />
          <DropdownMenu onOpenChange={setAgentMenuOpen} open={agentMenuOpen}>
            <DropdownMenuTrigger
              render={
                <FilterChip
                  aria-label={t("Filter by agent")}
                  className="h-8"
                  type="button"
                >
                  <IconRobot aria-hidden="true" className="size-3.5" />
                  {filteredAgent ? filteredAgent.name : t("Agent")}
                  <IconChevronDown aria-hidden="true" className="size-3.5" />
                </FilterChip>
              }
            />
            <DropdownMenuContent align="start" className="min-w-48">
              <DropdownMenuGroup>
                <DropdownMenuLabel>{t("Agent")}</DropdownMenuLabel>
                <DropdownMenuRadioGroup
                  onValueChange={(value) => {
                    onAgentFilterChange(value === "" ? undefined : value);
                    setAgentMenuOpen(false);
                  }}
                  value={agentFilter ?? ""}
                >
                  <DropdownMenuRadioItem value="">
                    {t("All agents")}
                  </DropdownMenuRadioItem>
                  {agentItems.map((agent) => (
                    <DropdownMenuRadioItem
                      className="gap-2"
                      key={agent.id}
                      value={agent.id}
                    >
                      <AgentFace
                        imageUrl={agent.avatarImageUrl}
                        name={agent.name}
                        seed={agent.avatarSeed}
                        size={18}
                      />
                      {agent.name}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      )}
    </>
  );

  const viewMode = search.view === "flow" ? "flow" : "list";
  const viewOptions: SegmentedOption<"list" | "flow">[] = [
    { id: "list", label: t("List") },
    { id: "flow", label: t("Flow") },
  ];

  const action = (
    <>
      {panelOpen ? null : (
        <SegmentedControl
          aria-label={t("View mode")}
          onValueChange={(next) =>
            onSearchChange({
              ...search,
              view: next === "flow" ? "flow" : undefined,
            })
          }
          options={viewOptions}
          value={viewMode}
        />
      )}
      <RoutinesBulkButton />
      <Button onClick={() => openNew()} size="sm" type="button">
        <IconPlus />
        {t("New routine")}
      </Button>
    </>
  );

  const panelTitle =
    search.new === true ? (
      t("New routine")
    ) : search.edit && opened ? (
      t("Edit routine")
    ) : opened ? (
      <span className="flex min-w-0 items-center gap-2">
        {allBots.get(opened.agentId) ? (
          <AgentFace
            imageUrl={allBots.get(opened.agentId)?.avatarImageUrl}
            name={allBots.get(opened.agentId)?.name ?? ""}
            seed={allBots.get(opened.agentId)?.avatarSeed ?? ""}
            size={24}
          />
        ) : null}
        <span className="truncate">{routineName(opened)}</span>
      </span>
    ) : (
      t("Routine")
    );

  const panelActions =
    opened && !search.edit
      ? menuFor(
          opened,
          runNow.isPending && runNow.variables === opened.id
            ? true
            : setEnabled.isPending && setEnabled.variables?.id === opened.id,
        )
      : undefined;

  const detail =
    search.new === true ? (
      <NewRoutinePanelContent
        agentId={search.agentId ?? agentFilter}
        channelId={search.channelId}
        draft={draft}
        key={draftKey}
        onDone={closePanel}
      />
    ) : search.edit && opened ? (
      <EditRoutinePanelContent
        agent={allBots.get(opened.agentId)}
        mainChannelId={openedMainId}
        onCancel={() => onSearchChange({ routine: opened.id, tab: "overview" })}
        onDone={() => onSearchChange({ routine: opened.id, tab: "overview" })}
        routine={opened}
      />
    ) : opened ? (
      <RoutinePanelBody
        bot={allBots.get(opened.agentId)}
        enabledPending={
          bulk?.busy ||
          (setEnabled.isPending && setEnabled.variables?.id === opened.id)
        }
        mainChannelId={openedMainId}
        onEdit={() => onSearchChange({ routine: opened.id, edit: true })}
        onRunNow={() => runNow.mutate(opened.id)}
        onTabChange={(tab) =>
          onSearchChange({ ...search, tab, routine: opened.id })
        }
        onToggle={(next) =>
          setEnabled.mutate(
            { id: opened.id, enabled: next },
            { onSuccess: () => bulk?.forget(opened.id) },
          )
        }
        routine={{
          ...opened,
          enabled: shownRoutineEnabled(opened, setEnabled),
        }}
        runPending={runNow.isPending && runNow.variables === opened.id}
        tab={search.tab ?? "overview"}
      />
    ) : search.routine !== undefined && routinesQuery.isPending ? (
      <div className="flex flex-col gap-3 p-5">
        <Skeleton className="h-8 rounded-md" />
        <Skeleton className="h-24 rounded-md" />
        <Skeleton className="h-24 rounded-md" />
      </div>
    ) : (
      <div className="flex flex-col items-start gap-3 p-5">
        <p className="text-muted-foreground text-sm">
          {t("This routine is no longer here.")}
        </p>
        <Button onClick={closePanel} size="sm" type="button" variant="outline">
          {t("Close")}
        </Button>
      </div>
    );

  return (
    <DetailPanel
      actions={panelActions}
      backOnMobile
      detail={detail}
      detailScroll={false}
      onClose={closePanel}
      open={panelOpen}
      sheetSide="right"
      splitCards
      title={panelTitle}
    >
      <PageShell
        action={action}
        className="flex min-h-0 flex-1 flex-col"
        description={t(
          "Agents do work for you on a schedule and post what they did. Set one up here.",
        )}
        phoneAction={{ label: t("New routine"), onClick: () => openNew() }}
        title={t("Routines")}
        toolbar={toolbar}
      >
        <div className="flex min-h-0 flex-1 flex-col">
          {routinesQuery.error ? (
            <p className="mt-4 text-destructive text-sm" role="alert">
              {t("Couldn't load your routines. Reload the page.")}
            </p>
          ) : null}
          {bulk?.error || setEnabled.error || runNow.error ? (
            <p className="mt-4 text-destructive text-sm" role="alert">
              {bulk?.error ??
                setEnabled.error?.message ??
                runNow.error?.message}
            </p>
          ) : null}

          {allPaused ? (
            <div
              className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2.5"
              role="status"
            >
              <IconAlertTriangle
                aria-hidden="true"
                className="size-4 shrink-0 text-amber-600 dark:text-amber-500"
                stroke={1.75}
              />
              <p className="min-w-0 flex-1 text-muted-foreground text-sm">
                <span className="font-medium text-amber-600 dark:text-amber-500">
                  {t("Routines aren't running.")}
                </span>{" "}
                {visible.length === 1
                  ? t(
                      "The only routine is paused. Nothing runs until you resume it.",
                    )
                  : t(
                      "All {{count}} routines are paused. Nothing runs until you resume them.",
                      { count: visible.length },
                    )}
              </p>
              {bulk?.offer === "resume" ? (
                <Button
                  disabled={bulk.busy}
                  onClick={bulk.run}
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  {t("Resume all")}
                </Button>
              ) : null}
            </div>
          ) : noWorker ? (
            <div
              className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-2"
              role="alert"
            >
              <p className="min-w-0 flex-1 text-muted-foreground text-sm">
                <span className="font-medium text-amber-600 dark:text-amber-500">
                  {t("Routines aren't running.")}
                </span>{" "}
                {sweep?.lastSweptAt
                  ? t(
                      canRestart
                        ? "Turno last checked them {{when}}. None will run until it starts again."
                        : solo
                          ? "Turno last checked them {{when}}. None will run until it starts again. Close and open Turno again."
                          : "OpenBot last checked them {{when}}. None will run until it starts again. Ask an admin if this keeps happening.",
                      { when: relativeTime(sweep.lastSweptAt) },
                    )
                  : t(
                      canRestart
                        ? "Turno hasn't started running routines yet, so none of these will run."
                        : solo
                          ? "Turno hasn't started running routines yet, so none of these will run. Close and open Turno again."
                          : "OpenBot hasn't started running routines yet, so none of these will run. Ask an admin to set this up.",
                    )}
              </p>
              {canRestart ? (
                <Button
                  disabled={restart.isPending}
                  onClick={() => setAskingRestart(true)}
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  {restart.isPending
                    ? t("Restarting…")
                    : t("Restart {{product}}", {
                        product: appConfig.brand.productName,
                      })}
                </Button>
              ) : null}
            </div>
          ) : null}
          <RestartDialog
            onConfirm={() => restart.mutate()}
            onOpenChange={setAskingRestart}
            open={askingRestart}
          />

          <div className="min-w-0 flex-1 pt-1">
            {routinesQuery.isPending ? null : allRoutines.length === 0 ? (
              <RoutinesEmpty onNew={openNew} />
            ) : rows.length === 0 ? (
              <div className="flex flex-col items-center gap-2 py-16 text-center">
                <p className="text-muted-foreground text-sm">
                  {query.trim()
                    ? t("No routines match “{{query}}”.", {
                        query: query.trim(),
                      })
                    : t("No routines match these filters.")}
                </p>
                <Button
                  onClick={() => {
                    setQuery("");
                    setStatus("all");
                    onAgentFilterChange(undefined);
                  }}
                  size="sm"
                  type="button"
                  variant="ghost"
                >
                  {t("Clear filters")}
                </Button>
              </div>
            ) : viewMode === "flow" ? (
              <LazyBlockErrorBoundary
                className="min-h-[240px]"
                message={t("Couldn't load the flow view.")}
              >
                <Suspense
                  fallback={
                    <Skeleton className="h-[480px] w-full rounded-lg" />
                  }
                >
                  <LazyRoutineFlowView
                    bots={allBots}
                    onOpenRoutine={openRoutine}
                    onRunNow={(routineId) => runNow.mutate(routineId)}
                    routines={rows}
                    runningRoutineId={
                      runNow.isPending ? (runNow.variables ?? null) : null
                    }
                  />
                </Suspense>
              </LazyBlockErrorBoundary>
            ) : (
              <div className="flex flex-col gap-2 pb-6">
                {groups.map((group) => (
                  <section key={group.kind}>
                    <h2 className="flex h-6 items-center gap-1.5 px-3 font-semibold text-(--text-muted) text-xs">
                      {group.title}
                      <span className="font-normal text-(--text-faint)">
                        {group.routines.length}
                      </span>
                    </h2>
                    <ul className="flex flex-col">
                      {group.routines.map((routine) => {
                        const bot = allBots.get(routine.agentId);
                        const mainId = mainByAgent.get(routine.agentId);
                        return (
                          <RoutineListRow
                            bot={bot}
                            compact={panelOpen}
                            enabledPending={
                              bulk?.busy ||
                              (setEnabled.isPending &&
                                setEnabled.variables?.id === routine.id)
                            }
                            key={routine.id}
                            menu={menuFor(
                              routine,
                              runNow.isPending &&
                                runNow.variables === routine.id,
                            )}
                            onEnabledChange={(next) =>
                              setEnabled.mutate(
                                { id: routine.id, enabled: next },
                                { onSuccess: () => bulk?.forget(routine.id) },
                              )
                            }
                            onOpen={() => openRoutine(routine.id)}
                            onRunNow={() => runNow.mutate(routine.id)}
                            open={search.routine === routine.id}
                            routine={{
                              ...routine,
                              enabled: shownRoutineEnabled(routine, setEnabled),
                            }}
                            runPending={
                              runNow.isPending &&
                              runNow.variables === routine.id
                            }
                            showConversation={
                              mainId !== undefined &&
                              routine.channel.id !== mainId &&
                              !routine.dedicatedChannel
                            }
                          />
                        );
                      })}
                    </ul>
                  </section>
                ))}
              </div>
            )}
          </div>
        </div>
      </PageShell>
    </DetailPanel>
  );
}
