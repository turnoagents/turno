/**
 * What sits on a board (Figma Quadros 05-07): notes, shapes, titles, drawings, the groups an agent
 * makes, and the live cards of the project. The flow's own cards are in `flow-nodes.tsx`.
 */
import type {
  BoardFlowStats,
  BoardLiveNodeKind,
  BoardNode,
  BoardNodeData,
} from "@openbot/shared/boards";
import {
  IconFileText,
  IconLayoutDashboard,
  IconMessageCircle,
  IconPlayerPlay,
  IconRobot,
} from "@tabler/icons-react";
import { Handle, type Node, type NodeProps, Position } from "@xyflow/react";
import { type ReactNode, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { FlowActionKind } from "./flow-nodes";

export type LiveEntityOption = {
  id: string;
  name: string;
  status: string;
  subtitle?: string;
  /** An agent's face and model, for the cards that draw it. */
  avatarSeed?: string;
  avatarImageUrl?: string | null;
  model?: string;
};

export type BoardLiveCatalog = {
  agents: LiveEntityOption[];
  tasks: LiveEntityOption[];
  pages: LiveEntityOption[];
  routines: LiveEntityOption[];
  files: LiveEntityOption[];
};

export type BoardLiveActions = {
  onOpenAgent?: (agentId: string) => void;
  onOpenTask?: (taskId: string) => void;
  onOpenPage?: (pageId: string) => void;
  onRunRoutine?: (routineId: string) => void;
  onOpenFile?: (fileId: string) => void;
};

/** The next step of a flow, picked on the pill after a card. */
export type FlowStepChoice =
  | { kind: "action"; actionKind: FlowActionKind }
  | { kind: "agent"; agentId: string };

export type BoardNodeContext = {
  readOnly: boolean;
  liveCatalog?: BoardLiveCatalog;
  liveActions?: BoardLiveActions;
  onTextChange: (nodeId: string, text: string) => void;
  onDataChange: (nodeId: string, patch: Partial<BoardNodeData>) => void;
  onOpenComment: (nodeId: string) => void;
  /** Open comments of each note, for its badge. */
  commentCounts?: Record<string, number>;
  /** The note whose conversation is open keeps the dark edge. */
  openThreadId?: string | null;
  /** A note just made opens ready to write. */
  editingId?: string | null;
  onEditingChange?: (nodeId: string | null) => void;
  connecting?: boolean;
  projectName?: string;
  flowStats?: BoardFlowStats | null;
  onAddNextStep?: (afterId: string, choice: FlowStepChoice) => void;
  onDuplicate?: (nodeId: string) => void;
  onDelete?: (nodeId: string) => void;
  onRunStep?: (nodeId: string) => void;
  runningStepId?: string | null;
};

export type FlowNodeData = BoardNodeContext & {
  boardNode: BoardNode;
  highlighted: boolean;
  searchMatch: boolean;
  /** The last card of its branch, where "+ Próxima etapa" goes. */
  lastStep?: boolean;
};

type CardProps = NodeProps<Node<FlowNodeData>>;

/**
 * The colours of a note, as the frame draws them in each theme. The dark ones the frame does not
 * show (peach, violet) follow the same recipe: the light hue, deep and quiet.
 */
const NOTE_COLORS: Record<string, string> = {
  mint: "bg-[#d6f2db] dark:bg-[#2b3f2f]",
  amber: "bg-[#ffeda8] dark:bg-[#685c2b]",
  rose: "bg-[#ffd9e0] dark:bg-[#462b31]",
  sky: "bg-[#d4e8ff] dark:bg-[#2b3a4a]",
  peach: "bg-[#ffe1cc] dark:bg-[#4b3628]",
  violet: "bg-[#e6ddfd] dark:bg-[#3a3152]",
  slate: "bg-(--bg-canvas)",
  neutral: "bg-(--bg-canvas)",
};

/** The same colours, for the mini-map and the colour picker. */
export const NOTE_SWATCH: Record<string, string> = {
  amber: "#ffeda8",
  mint: "#d6f2db",
  sky: "#d4e8ff",
  rose: "#ffd9e0",
  peach: "#ffe1cc",
  violet: "#e6ddfd",
};

/** A connection may leave from and arrive at any side; the edge picks the nearest pair. */
const SIDES = [
  ["l", Position.Left],
  ["r", Position.Right],
  ["t", Position.Top],
  ["b", Position.Bottom],
] as const;

function NodeChrome({
  data,
  selected,
  className,
  children,
}: {
  data: FlowNodeData;
  selected?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const { boardNode, highlighted, searchMatch, connecting, readOnly } = data;
  const count = data.commentCounts?.[boardNode.id] ?? 0;
  const open = data.openThreadId === boardNode.id;
  const ring = highlighted
    ? "outline-(--brand-violet)"
    : selected || open
      ? "outline-(--text-strong)"
      : searchMatch
        ? "outline-(--status-info)"
        : "outline-transparent";
  return (
    <div
      className={cn(
        "group relative h-full w-full outline-2 -outline-offset-2 transition-[outline-color] duration-150",
        ring,
        className,
      )}
      data-highlighted={highlighted || undefined}
    >
      {SIDES.map(([id, position]) => (
        <Handle
          className={cn(
            "size-2.5! border-[1.5px]! border-(--border-strong)! bg-(--bg-canvas)! opacity-0 transition-opacity",
            !readOnly && "group-hover:opacity-100",
            connecting && "opacity-100",
          )}
          id={id}
          key={id}
          position={position}
          type="source"
        />
      ))}
      {children}
      {count > 0 ? (
        <button
          aria-label={
            count === 1
              ? t("1 comment")
              : t("{{count}} comments on this note", { count })
          }
          className="nodrag absolute -top-[13px] -right-[13px] z-10 flex size-[26px] items-center justify-center rounded-full bg-(--action-primary) font-semibold text-(--action-on-primary) text-[11.5px] leading-normal"
          data-slot="comment-count"
          onClick={(event) => {
            event.stopPropagation();
            data.onOpenComment(boardNode.id);
          }}
          type="button"
        >
          {count}
        </button>
      ) : (
        <button
          aria-label={t("Comment on this note")}
          className="nodrag absolute -top-[13px] -right-[13px] z-10 flex size-[26px] items-center justify-center rounded-full border border-(--border-default) bg-(--bg-canvas) text-(--text-muted) opacity-0 outline-none transition-opacity hover:text-(--text-strong) focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-(--border-focus) group-hover:opacity-100 max-md:hidden"
          onClick={(event) => {
            event.stopPropagation();
            data.onOpenComment(boardNode.id);
          }}
          type="button"
        >
          <IconMessageCircle className="size-[14px]" />
        </button>
      )}
    </div>
  );
}

/**
 * Text that is read until it is opened: a double click writes, so a drag over the words moves the
 * note instead of fighting the cursor.
 */
function EditableText({
  data,
  label,
  placeholder,
  className,
  startOpen = false,
}: {
  data: FlowNodeData;
  label: string;
  placeholder: string;
  className: string;
  startOpen?: boolean;
}) {
  const { boardNode, readOnly, onTextChange, onEditingChange } = data;
  const [open, setOpen] = useState(startOpen);
  const editing = !readOnly && (open || data.editingId === boardNode.id);
  const text = boardNode.data.text ?? "";
  if (editing)
    return (
      <textarea
        aria-label={label}
        // biome-ignore lint/a11y/noAutofocus: the person just opened this text to write in it.
        autoFocus
        className={cn(
          "nodrag nopan nowheel field-sizing-content block max-h-full w-full resize-none bg-transparent p-0 outline-none placeholder:text-(--text-faint)",
          className,
        )}
        maxLength={5000}
        onBlur={() => {
          setOpen(false);
          onEditingChange?.(null);
        }}
        onChange={(event) => onTextChange(boardNode.id, event.target.value)}
        onFocus={(event) => {
          const end = event.target.value.length;
          event.target.setSelectionRange(end, end);
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") event.currentTarget.blur();
        }}
        placeholder={placeholder}
        value={text}
      />
    );
  return (
    <p
      className={cn(
        "wrap-anywhere max-h-full w-full overflow-hidden whitespace-pre-wrap",
        className,
        !text && "text-(--text-faint)",
      )}
      data-slot="node-text"
      onDoubleClick={(event) => {
        if (readOnly) return;
        event.stopPropagation();
        setOpen(true);
      }}
    >
      {text || (readOnly ? "" : placeholder)}
    </p>
  );
}

function StickyNoteNode({ data, selected }: CardProps) {
  const { t } = useTranslation();
  const color =
    NOTE_COLORS[data.boardNode.data.color ?? "amber"] ?? NOTE_COLORS.amber;
  return (
    <NodeChrome
      className={cn(
        "flex flex-col gap-[6px] rounded-[4px] px-[14px] py-[12px] shadow-[0px_2px_6px_0px_#0000001a]",
        color,
      )}
      data={data}
      selected={selected}
    >
      <div className="min-h-0 flex-1">
        <EditableText
          className="font-medium text-(--text-strong) text-[13px] leading-[19px]"
          data={data}
          label={t("Note text")}
          placeholder={t("Write a note…")}
        />
      </div>
      {data.boardNode.data.author ? (
        <p className="shrink-0 truncate text-[#595959] text-[12px] leading-[15px] dark:text-(--text-muted)">
          {data.boardNode.data.author}
        </p>
      ) : null}
    </NodeChrome>
  );
}

function ShapeNode({ data, selected }: CardProps) {
  const { t } = useTranslation();
  const { shape = "rectangle", title, color } = data.boardNode.data;
  return (
    <NodeChrome
      className={cn(
        "flex flex-col items-center justify-center gap-1 border-[1.5px] border-(--border-strong) px-4 py-3 text-center",
        NOTE_COLORS[color ?? "slate"] ?? NOTE_COLORS.slate,
        shape === "ellipse" ? "rounded-full" : "rounded-[12px]",
        shape === "diamond" && "border-dashed",
      )}
      data={data}
      selected={selected}
    >
      {title ? (
        <p className="w-full shrink-0 truncate text-(--text-muted) text-[12px] leading-[15px]">
          {title}
        </p>
      ) : null}
      <EditableText
        className="text-center font-semibold text-(--text-strong) text-[13.5px] leading-[19px]"
        data={data}
        label={t("Shape text")}
        placeholder={title ? "" : t("Write here…")}
      />
    </NodeChrome>
  );
}

function TextNode({ data, selected }: CardProps) {
  const { t } = useTranslation();
  return (
    <NodeChrome className="rounded-[6px]" data={data} selected={selected}>
      <EditableText
        className="font-semibold text-(--text-strong) text-[14px] leading-[17px]"
        data={data}
        label={t("Text")}
        placeholder={t("Heading or label…")}
      />
    </NodeChrome>
  );
}

function DrawingNode({ data, selected }: CardProps) {
  const { t } = useTranslation();
  const { boardNode } = data;
  const path = (boardNode.data.points ?? [])
    .map((point, index) => `${index === 0 ? "M" : "L"} ${point.x} ${point.y}`)
    .join(" ");
  return (
    <NodeChrome className="rounded-[6px]" data={data} selected={selected}>
      <svg
        aria-label={t("Freehand drawing")}
        className="h-full w-full overflow-visible text-(--text-strong)"
        role="img"
        viewBox={`0 0 ${Math.max(1, boardNode.w)} ${Math.max(1, boardNode.h)}`}
      >
        {path ? (
          <path
            d={path}
            fill="none"
            stroke="currentColor"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={boardNode.data.strokeWidth ?? 2.5}
          />
        ) : null}
      </svg>
    </NodeChrome>
  );
}

/** The dashed frame round the notes an agent put together, its name on the bottom edge. */
function GroupNode({ data, selected }: CardProps) {
  const { label, title } = data.boardNode.data;
  const name = label ?? title;
  return (
    <div
      className={cn(
        "relative h-full w-full rounded-[12px] border-[1.5px] border-(--brand-violet) border-dashed bg-(--brand-violet)/8",
        selected && "border-solid",
      )}
      data-slot="board-group"
    >
      {name ? (
        <span className="absolute bottom-[-11px] left-[9px] max-w-[calc(100%-18px)] truncate rounded-[6px] bg-(--brand-violet) px-[8px] py-[3px] font-medium text-(--brand-on-violet) text-[12px] leading-[15px]">
          {name}
        </span>
      ) : null}
    </div>
  );
}

function LiveEntityNode({ data, selected }: CardProps) {
  const { t } = useTranslation();
  const { boardNode, liveCatalog, liveActions } = data;
  const kind = boardNode.kind as BoardLiveNodeKind;
  const refId = boardNode.data.ref ?? "";

  const entity = useMemo(() => {
    const lists = {
      agent: liveCatalog?.agents,
      task: liveCatalog?.tasks,
      page: liveCatalog?.pages,
      routine: liveCatalog?.routines,
      file: liveCatalog?.files,
    };
    return lists[kind]?.find((item) => item.id === refId);
  }, [kind, liveCatalog, refId]);

  const look = {
    agent: {
      name: t("Agent"),
      action: t("Open conversation"),
      icon: IconRobot,
      run: liveActions?.onOpenAgent,
    },
    task: {
      name: t("Task"),
      action: t("Open card"),
      icon: IconFileText,
      run: liveActions?.onOpenTask,
    },
    page: {
      name: t("Page"),
      action: t("Open in canvas"),
      icon: IconLayoutDashboard,
      run: liveActions?.onOpenPage,
    },
    routine: {
      name: t("Routine"),
      action: t("Run now"),
      icon: IconPlayerPlay,
      run: liveActions?.onRunRoutine,
    },
    file: {
      name: t("File"),
      action: t("Open file"),
      icon: IconFileText,
      run: liveActions?.onOpenFile,
    },
  }[kind];

  return (
    <NodeChrome
      className="flex flex-col justify-between rounded-[12px] border border-(--border-default) bg-(--bg-canvas) px-[14px] py-[12px] shadow-[0px_2px_8px_0px_#0000000f]"
      data={data}
      selected={selected}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-(--text-muted) text-[12px] leading-[15px]">
            <look.icon className="size-3.5" />
            <span>{look.name}</span>
          </div>
          <p className="mt-1 truncate font-semibold text-(--text-strong) text-[13.5px] leading-4">
            {entity?.name ?? refId}
          </p>
        </div>
        <span className="shrink-0 text-(--text-muted) text-[12px] leading-[15px]">
          {entity?.status ?? t("Live")}
        </span>
      </div>
      {entity?.subtitle ? (
        <p className="mt-1 line-clamp-2 text-(--text-muted) text-[12px] leading-[15px]">
          {entity.subtitle}
        </p>
      ) : null}
      <div className="mt-2 flex justify-end">
        <Button
          className="nodrag"
          onClick={(event) => {
            event.stopPropagation();
            if (refId) look.run?.(refId);
          }}
          size="sm"
          type="button"
          variant="outline"
        >
          {kind === "routine" ? <IconPlayerPlay className="size-3.5" /> : null}
          {look.action}
        </Button>
      </div>
    </NodeChrome>
  );
}

export const STATIC_NODE_TYPES = {
  note: StickyNoteNode,
  shape: ShapeNode,
  text: TextNode,
  drawing: DrawingNode,
  // Not "group": React Flow draws its own frame on a node of that name.
  boardGroup: GroupNode,
  agent: LiveEntityNode,
  task: LiveEntityNode,
  page: LiveEntityNode,
  routine: LiveEntityNode,
  file: LiveEntityNode,
};
