import {
  IconAdjustmentsHorizontal,
  IconDots,
  IconEyeOff,
  IconFlag,
  IconFolder,
  IconLayoutKanban,
  IconList,
  IconMessage,
  IconPlus,
  IconSearch,
  IconStack2,
  IconTag,
  IconUser,
  IconX,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import {
  type CSSProperties,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { COLUMN_GUTTER } from "@/components/layout/page-parts";
import { PageShell } from "@/components/layout/page-shell";
import { ProjectIconMark } from "@/components/projects/project-icon";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { FilterChip } from "@/components/ui/filter-chip";
import { Input } from "@/components/ui/input";
import { LoadError, LoadingRows } from "@/components/ui/load-state";
import { SegmentedControl } from "@/components/ui/segmented-control";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toast } from "@/components/ui/toast";
import { agentListQueryOptions } from "@/lib/agents/queries";
import {
  type Assignee,
  archiveCardMutationOptions,
  type BoardCard,
  CARD_PRIORITIES,
  CARD_STATUSES,
  type CardStatus,
  cardsQueryOptions,
  createCardMutationOptions,
  deleteCardMutationOptions,
  moveCardMutationOptions,
  PRIORITY_NAME,
  STATUS_NAME,
  startCardMutationOptions,
  waitsForYou,
} from "@/lib/board/cards";
import {
  type BoardFilters,
  canHideStatus,
  hideStatus,
  PROJECT_ALL,
  PROJECT_NONE,
  toggleHiddenStatus,
  visibleStatuses,
} from "@/lib/board/filter";
import {
  deploymentCapabilitiesQueryOptions,
  workspaceModeOf,
} from "@/lib/deployment/queries";
import { icons } from "@/lib/icons";
import { projectListQueryOptions } from "@/lib/projects/queries";
import { queryClient } from "@/query-client";
import { AssigneeAvatar } from "./assignee-avatar";
import { BoardCardView } from "./board-card";
import { PriorityIcon, StatusIcon } from "./board-icons";
import { CardPanel } from "./card-panel";
import { NewTaskPanel } from "./new-task-panel";
import { reportMoveError } from "./report";
import { TaskListView } from "./task-list-view";

const keyOf = (assignee: Pick<Assignee, "kind" | "id">) =>
  `${assignee.kind}:${assignee.id}`;
const UNASSIGNED = "none";

/** How long the undo notice holds a destructive card action before it is sent. */
const UNDO_MS = 6000;
/** How many cards the Done column draws before "Show more". */
const DONE_PREVIEW = 3;

/**
 * The card under the pointer leans 3°, as the drawing has it (Figma 143:47557). The browser takes its
 * picture from a copy placed off the screen, which is gone on the next frame.
 */
function tiltDragImage(event: React.DragEvent) {
  const card = (event.currentTarget as HTMLElement).closest<HTMLElement>(
    "[data-card]",
  );
  if (!card || typeof event.dataTransfer.setDragImage !== "function") return;
  const box = card.getBoundingClientRect();
  const stage = document.createElement("div");
  stage.style.cssText = `position:fixed;top:-1000px;left:0;padding:16px;width:${box.width + 32}px`;
  const copy = card.cloneNode(true) as HTMLElement;
  // A copy, not a card: the board's movement reads cards by these names.
  copy.removeAttribute("data-card-id");
  copy.removeAttribute("data-card");
  copy.style.transform = "rotate(3deg)";
  copy.style.boxShadow = "0 12px 32px rgb(26 26 38 / 0.14)";
  stage.append(copy);
  document.body.append(stage);
  try {
    event.dataTransfer.setDragImage(
      stage,
      event.clientX - box.left + 16,
      event.clientY - box.top + 16,
    );
  } catch {
    // No picture of our own: the browser's is drawn, and the drag goes on.
  }
  requestAnimationFrame(() => stage.remove());
}

/** One set of checkbox values inside the Filtros menu. */
function FilterGroup({
  icon,
  label,
  options,
  selected,
  onToggle,
  summary,
}: {
  icon: React.ReactNode;
  label: string;
  options: {
    value: string;
    node: React.ReactNode;
    disabled?: boolean;
    title?: string;
  }[];
  selected: Set<string>;
  onToggle: (value: string) => void;
  /** Optional override for the submenu trigger badge (used by Status to show hidden count). */
  summary?: string | null;
}) {
  const { t } = useTranslation();
  const countLabel =
    summary !== undefined
      ? summary
      : selected.size > 0
        ? t("{{count}} selected", { count: selected.size })
        : null;
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        {icon}
        {label}
        {countLabel ? (
          <span className="ms-auto text-muted-foreground text-xs tabular-nums">
            {countLabel}
          </span>
        ) : null}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="min-w-52">
        {options.length === 0 ? (
          <p className="px-2 py-1.5 text-sm text-muted-foreground">
            {t("Nothing to choose yet.")}
          </p>
        ) : (
          options.map((option) => (
            <DropdownMenuCheckboxItem
              checked={selected.has(option.value)}
              disabled={option.disabled}
              key={option.value}
              onCheckedChange={() => onToggle(option.value)}
              title={option.title}
            >
              {option.node}
            </DropdownMenuCheckboxItem>
          ))
        )}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

/** "+ Nova tarefa" at the foot of a column: one line, Enter adds it, Esc leaves. */
function NewCard({
  status,
  assignee,
  projectId,
  open,
  onOpenChange,
  quiet = false,
}: {
  status: CardStatus;
  assignee: Assignee | null;
  projectId: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** In the Assignee view the empty cells only show the button when they are pointed at. */
  quiet?: boolean;
}) {
  const { t } = useTranslation();
  const create = useMutation(createCardMutationOptions(queryClient));
  const setOpen = onOpenChange;
  const [title, setTitle] = useState("");
  const submit = () => {
    const clean = title.trim();
    if (!clean || create.isPending) return;
    create.mutate(
      {
        title: clean,
        status,
        projectId,
        assignee: assignee ? { kind: assignee.kind, id: assignee.id } : null,
      },
      {
        onSuccess: () => {
          setTitle("");
          setOpen(false);
        },
        onError: reportMoveError,
      },
    );
  };
  if (!open)
    return (
      <Button
        className={`w-full justify-start text-muted-foreground ${
          quiet
            ? "opacity-0 focus-visible:opacity-100 group-hover/cell:opacity-100"
            : ""
        }`}
        onClick={() => setOpen(true)}
        size="sm"
        variant="ghost"
      >
        <IconPlus />
        {t("New task")}
      </Button>
    );
  return (
    <Input
      aria-label={t("Title of the new task")}
      autoFocus
      className="h-8"
      disabled={create.isPending}
      maxLength={200}
      onBlur={() => !title.trim() && setOpen(false)}
      onChange={(event) => setTitle(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter") submit();
        if (event.key === "Escape") {
          setTitle("");
          setOpen(false);
        }
      }}
      placeholder={t("Title of the new task")}
      value={title}
    />
  );
}

/**
 * The board (#229) in the Routines shell (#702): the 56px bar with search, the Board | List switch,
 * the waiting chip and Filtros; the five status columns, one card for agents and people alike; the
 * 440 panels of a new task and of an open card. Dragging a card changes its column; the menu does
 * the same for the keyboard. Both offer the undo.
 */
export function BoardView({
  filters,
  onFiltersChange,
  undoMs = UNDO_MS,
}: {
  filters: BoardFilters;
  onFiltersChange: (next: BoardFilters) => void;
  /** How long Undo holds an archive or a delete. Tests pass 0; the app keeps the six seconds. */
  undoMs?: number;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { project = PROJECT_ALL, card: openId } = useSearch({
    strict: false,
  }) as { project?: string; card?: string };
  const agents = useQuery(agentListQueryOptions());
  const projects = useQuery(projectListQueryOptions());
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  // Undefined until the deployment says which it is: the "Private" label waits instead of flashing.
  const workspace = capabilities.data
    ? workspaceModeOf(capabilities.data)
    : undefined;
  const data = useQuery({
    ...cardsQueryOptions(project, agents.data ?? []),
    enabled: !agents.isPending,
  });
  const move = useMutation(moveCardMutationOptions(queryClient));
  const start = useMutation(startCardMutationOptions(queryClient));
  const archive = useMutation(archiveCardMutationOptions(queryClient));
  const remove = useMutation(deleteCardMutationOptions(queryClient));
  /** The cards on their way out: archived or deleted, inside the undo window or being sent. */
  const [leaving, setLeaving] = useState<ReadonlySet<string>>(() => new Set());
  /** Starting a card puts its agent to work and opens the conversation that follows. */
  const startCard = (id: string) =>
    start.mutate(id, {
      onError: reportMoveError,
      onSuccess: (result) => {
        if (result.channelId)
          void navigate({
            to: "/channel/$channelId",
            params: { channelId: result.channelId },
          });
      },
    });
  const {
    group,
    hiddenStatuses,
    labels,
    people,
    priorities,
    search,
    view,
    waiting,
  } = filters;
  const shownStatuses = visibleStatuses(hiddenStatuses);
  const hiddenCount = hiddenStatuses.size;
  const activeFilterCount =
    priorities.size + labels.size + people.size + hiddenCount;
  const update = (patch: Partial<BoardFilters>) =>
    onFiltersChange({ ...filters, ...patch });
  const [adding, setAdding] = useState<string | null>(null);
  const [newTaskStatus, setNewTaskStatus] = useState<CardStatus | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [overCard, setOverCard] = useState<string | null>(null);
  const [showAllDone, setShowAllDone] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  /*
   * THE UNDO OF A DESTRUCTIVE ACTION IS A DELAY (#702). Archiving and deleting raise the notice with
   * Undo and hold the request for six seconds; Undo cancels it, and so does leaving the screen, which
   * is the safe side: a card nobody watched leave is better than one gone while the notice still
   * said it could come back. Moving is immediate, and its undo moves it back.
   */
  const timers = useRef(new Map<string, number>());
  const cancelLater = (key: string) => {
    const timer = timers.current.get(key);
    if (timer !== undefined) window.clearTimeout(timer);
    timers.current.delete(key);
  };
  useEffect(
    () => () => {
      for (const timer of timers.current.values()) window.clearTimeout(timer);
      timers.current.clear();
    },
    [],
  );
  const later = (key: string, send: () => void) => {
    cancelLater(key);
    timers.current.set(
      key,
      window.setTimeout(() => {
        timers.current.delete(key);
        send();
      }, undoMs),
    );
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.isContentEditable;
      if (event.key === "/" && !typing) {
        event.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const allCards = (data.data?.cards ?? []).filter(
    (card) => !leaving.has(card.id),
  );
  const waitingCount = allCards.filter(waitsForYou).length;
  const visible = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return allCards
      .filter((card) => {
        if (hiddenStatuses.has(card.status)) return false;
        if (
          project !== PROJECT_ALL &&
          (project === PROJECT_NONE
            ? card.projectId !== null
            : card.projectId !== project)
        )
          return false;
        if (waiting && !waitsForYou(card)) return false;
        if (
          needle &&
          !`${card.code} ${card.title}`.toLowerCase().includes(needle)
        )
          return false;
        if (priorities.size > 0 && !priorities.has(card.priority)) return false;
        if (labels.size > 0 && !card.labels.some((label) => labels.has(label)))
          return false;
        if (
          people.size > 0 &&
          !people.has(card.assignee ? keyOf(card.assignee) : UNASSIGNED)
        )
          return false;
        return true;
      })
      .sort((a, b) => a.position - b.position);
  }, [
    allCards,
    hiddenStatuses,
    search,
    priorities,
    labels,
    people,
    project,
    waiting,
  ]);

  const byStatus = (status: CardStatus) =>
    visible.filter((card) => card.status === status);
  const order = shownStatuses.flatMap(byStatus);
  const openCard = order.find((card) => card.id === openId) ?? null;
  const open = (id: string | undefined) =>
    void navigate({
      to: "/tasks/board",
      search: (previous: Record<string, unknown>) => ({
        ...previous,
        card: id,
      }),
      replace: true,
    } as never);

  const filterProject = (value: string | undefined) =>
    void navigate({
      to: "/tasks/board",
      search: (previous: Record<string, unknown>) => ({
        ...previous,
        project: value,
      }),
    } as never);
  /** One project on view: its chip says so and takes it off (Figma 208:392963). */
  const chosenProject = projects.data?.find((item) => item.id === project);

  // The column the open card is in comes into view: beside the panel the board shows three of five.
  const openStatus = openCard?.status;
  useEffect(() => {
    if (!openId || !openStatus) return;
    const timer = setTimeout(
      () =>
        document
          .querySelector(`[data-card="${CSS.escape(openId)}"]`)
          ?.scrollIntoView?.({ block: "nearest", inline: "center" }),
      // After the panel has taken its width (200 ms).
      240,
    );
    return () => clearTimeout(timer);
  }, [openId, openStatus]);

  const loadError = agents.error ?? data.error;
  const board = data.data;
  const rows = rowsFor(board, visible);
  const toggle =
    (key: "priorities" | "labels" | "people") => (value: string) => {
      const next = new Set(filters[key]);
      if (next.has(value)) next.delete(value);
      else next.add(value);
      update({ [key]: next } as Partial<BoardFilters>);
    };
  const newProject =
    project === PROJECT_ALL || project === PROJECT_NONE ? null : project;

  const moveCard = (id: string, status: CardStatus, before?: string | null) => {
    const card = allCards.find((candidate) => candidate.id === id);
    if (!card) return;
    if (card.status === status && !before) return;
    const previous = card.status;
    move.mutate(
      { id, status, ...(before ? { beforeId: before } : {}) },
      {
        onError: reportMoveError,
        onSuccess: () => {
          if (previous === status) return;
          toast.add({
            title: t("Moved to {{status}}.", {
              status: t(STATUS_NAME[status]),
            }),
            timeout: undoMs,
            actionProps: {
              children: t("Undo"),
              onClick: () =>
                move.mutate(
                  { id, status: previous },
                  { onError: reportMoveError },
                ),
            },
          });
        },
      },
    );
  };
  /*
   * Archive and Delete wait for the undo window before they reach the server, but the card leaves
   * the board at once (CEO 14/12: it stayed until the page was opened again). Undo, or a refusal
   * from the server, brings it back.
   */
  const leave = (id: string, gone: boolean) =>
    setLeaving((current) => {
      const next = new Set(current);
      if (gone) next.add(id);
      else next.delete(id);
      return next;
    });
  const sendLater = (
    key: string,
    card: BoardCard,
    action: typeof archive | typeof remove,
  ) => {
    leave(card.id, true);
    if (card.id === openId) open(undefined);
    later(key, () =>
      action.mutate(card.id, {
        onError: (error) => {
          leave(card.id, false);
          reportMoveError(error);
        },
      }),
    );
  };
  const undoLater = (key: string, id: string) => {
    cancelLater(key);
    leave(id, false);
  };
  const archiveCard = (card: BoardCard) => {
    sendLater(`archive:${card.id}`, card, archive);
    toast.add({
      title: t("{{code}} archived.", { code: card.code }),
      timeout: undoMs,
      actionProps: {
        children: t("Undo"),
        onClick: () => undoLater(`archive:${card.id}`, card.id),
      },
    });
  };
  const deleteCard = (card: BoardCard) => {
    sendLater(`delete:${card.id}`, card, remove);
    toast.add({
      title: t("{{code}} deleted.", { code: card.code }),
      timeout: undoMs,
      actionProps: {
        children: t("Undo"),
        onClick: () => undoLater(`delete:${card.id}`, card.id),
      },
    });
  };

  const drop = (status: CardStatus, assignee: Assignee | null | undefined) => {
    const id = dragId;
    setDragId(null);
    setOver(null);
    const before = overCard;
    setOverCard(null);
    if (!id) return;
    const dragged = allCards.find((card) => card.id === id);
    if (!dragged) return;
    const sameAssignee =
      assignee === undefined ||
      (assignee ? keyOf(assignee) : UNASSIGNED) ===
        (dragged.assignee ? keyOf(dragged.assignee) : UNASSIGNED);
    if (dragged.status === status && sameAssignee && !before) return;
    move.mutate(
      {
        id,
        status,
        ...(assignee === undefined
          ? {}
          : {
              assignee: assignee
                ? { kind: assignee.kind, id: assignee.id }
                : null,
            }),
        beforeId: before && before !== id ? before : null,
      },
      {
        onError: reportMoveError,
        onSuccess: () => {
          if (dragged.status === status) return;
          toast.add({
            title: t("Moved to {{status}}.", {
              status: t(STATUS_NAME[status]),
            }),
            timeout: undoMs,
            actionProps: {
              children: t("Undo"),
              onClick: () =>
                move.mutate(
                  { id, status: dragged.status },
                  { onError: reportMoveError },
                ),
            },
          });
        },
      },
    );
  };

  const draggedStatus = allCards.find((card) => card.id === dragId)?.status;
  const cell = (
    status: CardStatus,
    cellKey: string,
    cards: BoardCard[],
    assignee?: Assignee | null,
    /** What closes the column under its cards: "Show more N" on Done (Figma 143:42587). */
    footer?: ReactNode,
  ) => (
    <section
      aria-label={t(STATUS_NAME[status])}
      className="group/cell flex min-h-24 flex-1 flex-col gap-1.5 rounded-[12px] bg-(--bg-sunken) p-1.5"
      data-column={status}
      key={cellKey}
      onDragLeave={() => setOver((old) => (old === cellKey ? null : old))}
      onDragOver={(event) => {
        if (!dragId) return;
        event.preventDefault();
        setOver(cellKey);
      }}
      onDrop={(event) => {
        event.preventDefault();
        drop(status, assignee);
      }}
    >
      {cards.map((card) => (
        // biome-ignore lint/a11y/noStaticElementInteractions: the card is a drop target for ordering; its own button is the control.
        <div key={card.id} onDragOver={() => dragId && setOverCard(card.id)}>
          <BoardCardView
            workspace={workspace}
            active={card.id === openId}
            card={card}
            dragging={card.id === dragId}
            onDragEnd={() => {
              setDragId(null);
              setOver(null);
              setOverCard(null);
            }}
            onDragStart={(event) => {
              event.dataTransfer.setData("text/plain", card.id);
              event.dataTransfer.effectAllowed = "move";
              tiltDragImage(event);
              setDragId(card.id);
            }}
            actions={{
              onOpen: () => open(card.id),
              onStart: () => startCard(card.id),
              onMove: (next) => moveCard(card.id, next),
              onArchive: () => archiveCard(card),
              onDelete: () => deleteCard(card),
            }}
          />
        </div>
      ))}
      {/* Where the card lands, said in words while it is held over the column (Figma 143:47557). */}
      {over === cellKey && draggedStatus && draggedStatus !== status ? (
        <p
          className="grid h-14 shrink-0 place-items-center rounded-[10px] border border-(--text-strong) border-dashed bg-(--bg-selected) px-2 text-center font-medium text-(--text-brand) text-[12.5px] leading-4"
          data-slot="drop-here"
        >
          {t("Drop in {{status}}", { status: t(STATUS_NAME[status]) })}
        </p>
      ) : null}
      {chosenProject &&
      assignee === undefined &&
      cards.length === 0 &&
      over !== cellKey ? (
        <p className="px-2 pt-1.5 text-center text-(--text-muted) text-[12px] leading-4">
          {t("Nothing from this project here")}
        </p>
      ) : null}
      {/*
       * THE STATUS BOARD ADDS FROM THE COLUMN'S "+" (Figma 143:42587): an empty column says nothing.
       * The rows by assignee keep the quiet add under each cell, the only one they have.
       */}
      {assignee !== undefined ? (
        <NewCard
          assignee={assignee ?? null}
          onOpenChange={(value) => setAdding(value ? cellKey : null)}
          open={adding === cellKey}
          projectId={newProject}
          quiet
          status={status}
        />
      ) : null}
      {footer}
    </section>
  );

  const filterMenu = (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <FilterChip
            aria-label={
              activeFilterCount > 0
                ? t("Filters, {{count}} selected", {
                    count: activeFilterCount,
                  })
                : t("Filters")
            }
          />
        }
      >
        <IconAdjustmentsHorizontal />
        {t("Filters")}
        {activeFilterCount > 0 ? (
          <Badge count size="sm" tone="neutral">
            {activeFilterCount}
          </Badge>
        ) : null}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-52">
        <FilterGroup
          icon={<IconStack2 />}
          label={t("Status")}
          onToggle={(value) =>
            update({
              hiddenStatuses: toggleHiddenStatus(
                hiddenStatuses,
                value as CardStatus,
              ),
            })
          }
          options={CARD_STATUSES.map((value) => {
            const isLastVisible =
              !hiddenStatuses.has(value) &&
              !canHideStatus(hiddenStatuses, value);
            return {
              value,
              disabled: isLastVisible,
              title: isLastVisible
                ? t("At least one column stays visible")
                : undefined,
              node: (
                <span className="flex items-center gap-2">
                  <StatusIcon className="size-3.5" status={value} />
                  {t(STATUS_NAME[value])}
                </span>
              ),
            };
          })}
          selected={new Set(shownStatuses)}
          summary={
            hiddenCount > 0
              ? t("{{count}} hidden", { count: hiddenCount })
              : null
          }
        />
        <FilterGroup
          icon={<IconFlag />}
          label={t("Priority")}
          onToggle={toggle("priorities")}
          options={CARD_PRIORITIES.map((value) => ({
            value,
            node: (
              <span className="flex items-center gap-2">
                <PriorityIcon priority={value} />
                {t(PRIORITY_NAME[value])}
              </span>
            ),
          }))}
          selected={priorities}
        />
        <FilterGroup
          icon={<IconTag />}
          label={t("Labels")}
          onToggle={toggle("labels")}
          options={(board?.labels ?? []).map((value) => ({
            value,
            node: value,
          }))}
          selected={labels}
        />
        <FilterGroup
          icon={<IconUser />}
          label={t("Assignee")}
          onToggle={toggle("people")}
          options={[
            ...(board?.assignees ?? []).map((item) => ({
              value: keyOf(item),
              node: (
                <span className="flex items-center gap-2">
                  <AssigneeAvatar assignee={item} size={18} />
                  {item.name}
                </span>
              ),
            })),
            { value: UNASSIGNED, node: t("No one") },
          ]}
          selected={people}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  );

  const hiddenColumnsPill =
    hiddenCount > 0 ? (
      <button
        aria-label={t("Show all columns")}
        className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-border bg-card px-2.5 text-[13px] font-medium text-foreground transition-colors hover:bg-muted"
        data-slot="hidden-columns-pill"
        onClick={() => update({ hiddenStatuses: new Set() })}
        title={t("Show all columns")}
        type="button"
      >
        <IconEyeOff
          aria-hidden="true"
          className="size-3.5 text-muted-foreground"
        />
        {t(
          hiddenCount === 1
            ? "{{count}} hidden column"
            : "{{count}} hidden columns",
          { count: hiddenCount },
        )}
      </button>
    ) : null;

  const toolbar = (
    <div className="flex min-w-0 flex-1 flex-nowrap items-center gap-2">
      <div className="relative w-40 shrink-0 sm:w-56">
        <IconSearch
          aria-hidden="true"
          className="pointer-events-none absolute top-2 left-2.5 size-4 text-muted-foreground"
        />
        <Input
          aria-label={t("Filter tasks")}
          className="h-8 pr-8 pl-8"
          onChange={(event) => update({ search: event.target.value })}
          placeholder={t("Filter tasks")}
          ref={searchRef}
          value={search}
        />
        <kbd className="pointer-events-none absolute top-2 right-2 hidden rounded border border-border px-1.5 text-xs text-muted-foreground sm:block">
          /
        </kbd>
      </div>
      <SegmentedControl
        aria-label={t("View")}
        className="shrink-0"
        onValueChange={(value) =>
          update({ view: value === "list" ? "list" : "board" })
        }
        options={[
          { id: "board", icon: IconLayoutKanban, label: t("Board") },
          { id: "list", icon: IconList, label: t("List") },
        ]}
        value={view}
      />
      <button
        aria-pressed={waiting}
        className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-[13px] font-medium transition-colors ${
          waiting
            ? "border-(--text-warning)/40 bg-(--tint-warning) text-foreground"
            : "border-border bg-card text-foreground hover:bg-muted"
        }`}
        onClick={() => update({ waiting: !waiting })}
        type="button"
      >
        <span
          aria-hidden="true"
          className="size-[7px] rounded-full bg-(--ws-away)"
        />
        {t("Waiting for you")}
        <span className="text-muted-foreground text-xs tabular-nums">
          {waitingCount}
        </span>
      </button>
      {/* Beside an open card the bar keeps the search, the views and what waits (Figma 143:44441). */}
      {openCard ? null : chosenProject ? (
        <FilterChip
          aria-label={t("Stop filtering by {{name}}", {
            name: chosenProject.name,
          })}
          className="hidden max-w-48 border-transparent bg-(--bg-muted) lg:inline-flex"
          onClick={() => filterProject(undefined)}
        >
          <IconFolder />
          <span className="truncate">{chosenProject.name}</span>
          <IconX className="size-3.5 text-muted-foreground" />
        </FilterChip>
      ) : null}
      {openCard ? null : (
        <>
          <div className="hidden sm:contents">{filterMenu}</div>
          <div className="hidden sm:contents">{hiddenColumnsPill}</div>
        </>
      )}
      {!openCard &&
      !chosenProject &&
      projects.data &&
      projects.data.length > 0 ? (
        <Select
          onValueChange={(value) =>
            filterProject(!value || value === PROJECT_ALL ? undefined : value)
          }
          value={project}
        >
          <SelectTrigger
            aria-label={t("Project")}
            className="hidden h-8 w-40 lg:flex"
          >
            <SelectValue>
              {project === PROJECT_ALL
                ? t("All projects")
                : project === PROJECT_NONE
                  ? t("No project")
                  : (projects.data.find((candidate) => candidate.id === project)
                      ?.name ?? t("Project"))}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={PROJECT_ALL}>{t("All projects")}</SelectItem>
            <SelectItem value={PROJECT_NONE}>{t("No project")}</SelectItem>
            {projects.data.map((candidate) => (
              <SelectItem key={candidate.id} value={candidate.id}>
                <span className="[&_svg]:size-4">
                  <ProjectIconMark icon={candidate.icon} />
                </span>
                {candidate.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : null}
    </div>
  );

  const content = loadError ? (
    <LoadError
      message={t("Couldn't load tasks.")}
      onRetry={() => {
        if (agents.error) void agents.refetch();
        if (data.error) void data.refetch();
      }}
      retrying={agents.isFetching || data.isFetching}
    />
  ) : data.isPending ? (
    <LoadingRows rows={4} />
  ) : view === "list" ? (
    <TaskListView
      onNew={(status) => setNewTaskStatus(status)}
      cards={visible}
      assignees={board?.assignees ?? []}
      filters={filters}
      onFiltersChange={onFiltersChange}
      onMove={(id, status) => moveCard(id, status)}
      onOpen={(id) => open(id)}
      onArchive={(id) => {
        const card = allCards.find((candidate) => candidate.id === id);
        if (card) archiveCard(card);
      }}
      onDelete={(id) => {
        const card = allCards.find((candidate) => candidate.id === id);
        if (card) deleteCard(card);
      }}
    />
  ) : (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      {board?.source === "example" ? (
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <Badge>{t("Example data")}</Badge>
          {t("Made-up tasks for the test environment.")}
        </p>
      ) : null}
      {visible.length === 0 &&
      (search ||
        priorities.size ||
        labels.size ||
        people.size ||
        hiddenCount ||
        waiting) ? (
        <p className="text-sm text-muted-foreground" role="status">
          {t("No task matches these filters.")}
        </p>
      ) : null}
      <div
        className="flex min-w-0 flex-wrap items-center gap-2 sm:hidden"
        data-slot="board-filters-mobile"
      >
        {filterMenu}
        {hiddenColumnsPill}
      </div>
      {group === "status" ? (
        <div className="relative flex min-h-0 flex-1">
          <div
            className={`${grid} ${fill}`}
            style={
              {
                "--board-cols": String(shownStatuses.length),
              } as CSSProperties
            }
          >
            {shownStatuses.map((status) => {
              const cards = byStatus(status);
              const shown =
                status === "done" && !showAllDone
                  ? cards.slice(0, DONE_PREVIEW)
                  : cards;
              const hidden = cards.length - shown.length;
              const canHide = canHideStatus(hiddenStatuses, status);
              return (
                <div
                  className="flex min-h-0 min-w-0 flex-col gap-2"
                  data-column={status}
                  key={status}
                >
                  <div className="group/column flex h-7 items-center gap-2 pr-1 pl-1.5 font-semibold text-[13px] text-(--text-strong) leading-4">
                    <StatusIcon className="size-3.5" status={status} />
                    <span className="min-w-0 truncate">
                      {t(STATUS_NAME[status])}
                    </span>
                    <span className="font-normal text-(--text-faint) text-[12px] tabular-nums leading-[15px]">
                      {cards.length > 99 ? "99+" : cards.length}
                    </span>
                    <div className="ml-auto flex items-center gap-0.5">
                      <Button
                        aria-label={t("New task in {{status}}", {
                          status: t(STATUS_NAME[status]),
                        })}
                        className="size-6 rounded-[8px] text-(--text-muted) [&_svg]:size-4!"
                        onClick={() => setNewTaskStatus(status)}
                        size="icon-xs"
                        variant="ghost"
                      >
                        <IconPlus />
                      </Button>
                      <DropdownMenu>
                        <DropdownMenuTrigger
                          render={
                            <Button
                              aria-label={t("Column actions for {{status}}", {
                                status: t(STATUS_NAME[status]),
                              })}
                              // The drawing has the "+" alone: the rest of the column's actions come with the pointer.
                              className="hidden size-6 rounded-[8px] text-(--text-muted) group-focus-within/column:inline-flex group-hover/column:inline-flex aria-expanded:inline-flex max-md:inline-flex [&_svg]:size-4!"
                              size="icon-xs"
                              variant="ghost"
                            />
                          }
                        >
                          <IconDots />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem
                            disabled={!canHide}
                            onClick={() =>
                              update({
                                hiddenStatuses: hideStatus(
                                  hiddenStatuses,
                                  status,
                                ),
                              })
                            }
                            title={
                              !canHide
                                ? t("At least one column stays visible")
                                : undefined
                            }
                          >
                            <IconEyeOff />
                            <span className="whitespace-nowrap">
                              {t("Hide column")}
                            </span>
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  </div>
                  {cell(
                    status,
                    status,
                    shown,
                    undefined,
                    hidden > 0 ? (
                      <button
                        className="flex h-[30px] w-full shrink-0 items-center justify-center rounded-[8px] font-medium text-(--text-muted) text-[12.5px] transition-colors hover:bg-(--bg-hover) hover:text-(--text-strong)"
                        onClick={() => setShowAllDone(true)}
                        type="button"
                      >
                        {t("Show more {{count}}", { count: hidden })}
                      </button>
                    ) : null,
                  )}
                </div>
              );
            })}
          </div>
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 right-0 w-8 bg-gradient-to-l from-background to-transparent lg:hidden"
            data-slot="board-scroll-fade"
          />
        </div>
      ) : (
        <div className="min-h-0 flex-1 space-y-4 overflow-auto pb-3">
          {rows.map((row) => (
            <div className="space-y-2" key={row.key}>
              <div className="flex items-center gap-2 px-4 text-sm font-medium">
                {row.assignee ? (
                  <AssigneeAvatar assignee={row.assignee} size={20} />
                ) : null}
                {row.assignee?.name ?? t("No one")}
                <span className="text-muted-foreground tabular-nums">
                  {
                    visible.filter((card) =>
                      row.assignee
                        ? card.assignee && keyOf(card.assignee) === row.key
                        : !card.assignee,
                    ).length
                  }
                </span>
              </div>
              <div
                className={`${grid} !overflow-visible pb-0`}
                style={
                  {
                    "--board-cols": String(shownStatuses.length),
                  } as CSSProperties
                }
              >
                {shownStatuses.map((status) =>
                  cell(
                    status,
                    `${row.key}/${status}`,
                    byStatus(status).filter((card) =>
                      row.assignee
                        ? card.assignee && keyOf(card.assignee) === row.key
                        : !card.assignee,
                    ),
                    row.assignee,
                  ),
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );

  /*
   * The empty board is quadro 9 (Figma 145:11850): no toolbar (there is nothing to filter yet),
   * the tasks mark in a soft tile, two ways out, in the middle of the page.
   */
  const empty =
    !loadError &&
    !data.isPending &&
    allCards.length === 0 &&
    view === "board" ? (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 pb-32 text-center">
        <span
          aria-hidden
          className="mb-2 grid size-10 place-items-center rounded-[10px] bg-(--bg-muted) text-muted-foreground"
        >
          <icons.navigation.tasks className="size-5" />
        </span>
        <h2 className="font-semibold text-(--text-strong) text-[17px] leading-6">
          {t("No tasks yet")}
        </h2>
        <p className="max-w-[400px] text-[13px] text-muted-foreground leading-5 text-balance">
          {t(
            "Create a task and choose who does it: you or an agent. The agent lets you know here when it needs you.",
          )}
        </p>
        <div className="mt-3 flex items-center gap-2">
          <Button onClick={() => setNewTaskStatus("todo")} size="sm">
            <IconPlus />
            {t("New task")}
          </Button>
          <Button
            onClick={() =>
              void navigate({
                to: "/",
              })
            }
            size="sm"
            variant="outline"
          >
            <IconMessage />
            {t("Ask an agent", { context: "tasks" })}
          </Button>
        </div>
      </div>
    ) : null;

  const index = order.findIndex((card) => card.id === openId);
  return (
    <CardPanel
      assignees={board?.assignees ?? []}
      card={openCard}
      onArchive={(card) => {
        archiveCard(card);
        open(undefined);
      }}
      onClose={() => open(undefined)}
      onDelete={(card) => {
        deleteCard(card);
        open(undefined);
      }}
      onStart={() => openCard && startCard(openCard.id)}
      onStep={(direction) => {
        const next = order[index + direction];
        if (next) open(next.id);
      }}
      position={index + 1}
      total={order.length}
      workspace={workspace}
    >
      <PageShell
        className="max-[899px]:pt-3"
        action={
          <Button
            className="h-8"
            onClick={() => setNewTaskStatus("todo")}
            size="sm"
          >
            <IconPlus />
            {t("New task")}
          </Button>
        }
        description={
          allCards.length > 0
            ? t("{{count}} tasks", { count: allCards.length })
            : t("What each agent is doing, and what it expects from you.")
        }
        phoneAction={{
          label: t("New task"),
          onClick: () => setNewTaskStatus("todo"),
        }}
        flush
        title={t("Tasks")}
        titleIcon={icons.navigation.tasks}
        toolbar={empty ? undefined : toolbar}
        view={
          empty || openCard ? undefined : (
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <FilterChip aria-label={t("Group by")} className="shrink-0" />
                }
              >
                <IconStack2 />
                {group === "status" ? t("Group: Status") : t("Group: Assignee")}
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem
                  onClick={() => {
                    setShowAllDone(false);
                    update({ group: "status" });
                  }}
                >
                  {t("Status")}
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() => {
                    setShowAllDone(false);
                    update({ group: "assignee" });
                  }}
                >
                  {t("Assignee")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )
        }
        width="board"
      >
        <div
          className={`flex min-h-0 flex-1 flex-col gap-4 pb-3 ${COLUMN_GUTTER}`}
        >
          {empty ?? content}
          <NewTaskPanel
            assignees={board?.assignees ?? []}
            labels={board?.labels ?? []}
            onOpenChange={(next) => {
              if (!next) setNewTaskStatus(null);
            }}
            open={newTaskStatus !== null}
            projectId={newProject}
            status={newTaskStatus ?? "todo"}
          />
        </div>
      </PageShell>
    </CardPanel>
  );
}

const grid =
  "grid grid-flow-col auto-cols-[18.75rem] gap-3 overflow-x-auto pb-3 md:auto-cols-[minmax(12.25rem,1fr)] md:grid-cols-[repeat(var(--board-cols),minmax(12.25rem,1fr))]";
const fill = "min-h-0 flex-1";

const rowsFor = (
  board: { assignees: Assignee[] } | undefined,
  visible: BoardCard[],
) => [
  ...(board?.assignees ?? [])
    .filter((item) =>
      visible.some(
        (card) => card.assignee && keyOf(card.assignee) === keyOf(item),
      ),
    )
    .map((item) => ({ key: keyOf(item), assignee: item })),
  ...(visible.some((card) => !card.assignee)
    ? [{ key: UNASSIGNED, assignee: null }]
    : []),
];
