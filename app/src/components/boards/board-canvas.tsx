import "@xyflow/react/dist/style.css";
import {
  arrangeBoardNodes,
  type BoardAgentHighlight,
  type BoardCommentRecord,
  type BoardDocument,
  type BoardEdge,
  type BoardFlowStats,
  type BoardLiveNodeKind,
  type BoardNode,
  type BoardNodeData,
  type BoardPresenceParticipant,
  type BoardShapeVariant,
  type BoardStrokePoint,
  simplifyStrokePoints,
} from "@openbot/shared/boards";
import { IconCopy, IconMessageCircle, IconTrash } from "@tabler/icons-react";
import {
  Background,
  BackgroundVariant,
  type Connection,
  ConnectionMode,
  type Edge,
  type EdgeChange,
  MarkerType,
  MiniMap,
  type Node,
  type NodeChange,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  ViewportPortal,
} from "@xyflow/react";
import {
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { useIsMobile } from "@/hooks/use-mobile";
import type { BoardLiveRun } from "@/lib/boards/collab";
import { cn } from "@/lib/utils";
import { AddNodeMenu } from "./add-node-menu";
import {
  BoardAskDock,
  BoardAskForm,
  BoardRunCard,
  type BoardRunView,
} from "./board-ask";
import {
  type BoardAgent,
  BoardBar,
  BoardPhoneBar,
  type BoardTrail,
} from "./board-bar";
import {
  type BoardLiveActions,
  type BoardLiveCatalog,
  type BoardNodeContext,
  type FlowNodeData,
  type FlowStepChoice,
  NOTE_SWATCH,
  STATIC_NODE_TYPES,
} from "./board-nodes";
import { BoardThreadPopover } from "./board-thread";
import {
  BoardSearch,
  type BoardToolMode,
  BoardTools,
  BoardZoom,
} from "./board-tools";
import {
  ActionFlowNode,
  AgentFlowNode,
  FLOW_ACTION_KINDS,
  type FlowActionKind,
  flowAgentStepIds,
  flowNodeSize,
  TriggerFlowNode,
} from "./flow-nodes";

export type { BoardTrail } from "./board-bar";
export type {
  BoardLiveActions,
  BoardLiveCatalog,
  LiveEntityOption,
} from "./board-nodes";

const isFlowStep = (node: BoardNode, agentSteps: ReadonlySet<string>) =>
  node.kind === "trigger" || node.kind === "action" || agentSteps.has(node.id);

export function boardDocToFlowNodes(
  doc: BoardDocument,
  ctx: BoardNodeContext,
  highlightSet: ReadonlySet<string>,
  searchQuery: string,
  selected?: ReadonlySet<string>,
): Node<FlowNodeData>[] {
  const needle = searchQuery.trim().toLowerCase();
  const agentSteps = flowAgentStepIds(doc);
  const leaving = new Set(doc.edges.map((edge) => edge.from));
  return doc.nodes.map((node) => {
    const agentStep = agentSteps.has(node.id);
    const flowStep = isFlowStep(node, agentSteps);
    // Flow nodes (#789 + #684) have the Figma size, not the stored one: their height follows the
    // fields the chosen trigger or action shows.
    const size = flowStep
      ? flowNodeSize(node, agentStep, Boolean(ctx.flowStats?.lastRun))
      : { w: node.w, h: node.h };
    return {
      id: node.id,
      type: agentStep
        ? "flowAgent"
        : node.kind === "group"
          ? "boardGroup"
          : node.kind,
      position: { x: node.x, y: node.y },
      /*
       * THE SIZE IS ON THE NODE, NOT ONLY IN ITS STYLE (#789). React Flow measures a node after it
       * renders, but the minimap reads the dimensions it was given: with only `style`, its node
       * rectangles had no size and the mini-map was an empty grey box. `style` still draws the
       * node; `width`/`height` are what the minimap, `fitView` and the export read.
       */
      width: size.w,
      height: size.h,
      style: { width: size.w, height: size.h },
      // A group is the ground its notes stand on.
      ...(node.kind === "group" ? { zIndex: -1 } : {}),
      ...(selected ? { selected: selected.has(node.id) } : {}),
      data: {
        ...ctx,
        boardNode: node,
        highlighted: highlightSet.has(node.id),
        searchMatch: Boolean(needle && nodeText(node).includes(needle)),
        lastStep:
          flowStep &&
          !leaving.has(node.id) &&
          (node.kind !== "trigger" || Boolean(node.data.triggerType)),
      },
    };
  });
}

const nodeText = (node: BoardNode) =>
  [node.data.title, node.data.text, node.data.label, node.data.author]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();

/** The pair of sides that face each other; a flow always reads left to right. */
export function edgeSides(
  from: BoardNode,
  to: BoardNode,
  flow: boolean,
): { sourceHandle: string; targetHandle: string } {
  if (flow) return { sourceHandle: "r", targetHandle: "l" };
  const dx = to.x + to.w / 2 - (from.x + from.w / 2);
  const dy = to.y + to.h / 2 - (from.y + from.h / 2);
  // The distance between the edges, not the centres: two wide notes one over the other are stacked.
  const gapX = Math.abs(dx) - (from.w + to.w) / 2;
  const gapY = Math.abs(dy) - (from.h + to.h) / 2;
  if (gapX >= gapY)
    return dx >= 0
      ? { sourceHandle: "r", targetHandle: "l" }
      : { sourceHandle: "l", targetHandle: "r" };
  return dy >= 0
    ? { sourceHandle: "b", targetHandle: "t" }
    : { sourceHandle: "t", targetHandle: "b" };
}

export function boardDocToFlowEdges(doc: BoardDocument): Edge[] {
  const byId = new Map(doc.nodes.map((node) => [node.id, node]));
  const agentSteps = flowAgentStepIds(doc);
  return doc.edges.flatMap((edge) => {
    const from = byId.get(edge.from);
    const to = byId.get(edge.to);
    if (!from || !to) return [];
    const flow = isFlowStep(from, agentSteps) && isFlowStep(to, agentSteps);
    return [
      {
        id: edge.id,
        source: edge.from,
        target: edge.to,
        ...edgeSides(from, to, flow),
        label: edge.label,
        // Under the cards and the name of a group, as the frame draws it.
        zIndex: -2,
        style: { strokeWidth: 1.5, stroke: "var(--border-strong)" },
        ...(flow
          ? {}
          : {
              markerEnd: {
                type: MarkerType.Arrow,
                color: "var(--border-strong)",
                width: 18,
                height: 18,
              },
            }),
      },
    ];
  });
}

/*
 * NO "React Flow" BADGE ON THE BOARD. The library draws its name in a white box in the corner; on the
 * phone in dark mode it read as a stray light square over the canvas (10/12 captures). React Flow is
 * MIT and allows hiding it; the credit stays in THIRD_PARTY_NOTICES.md.
 */
const FLOW_PRO_OPTIONS = { hideAttribution: true } as const;

const NODE_TYPES = {
  ...STATIC_NODE_TYPES,
  trigger: TriggerFlowNode,
  action: ActionFlowNode,
  flowAgent: AgentFlowNode,
};

const NONE: never[] = [];

export type BoardCanvasProps = {
  title: string;
  version: number;
  document: BoardDocument;
  onChangeDocument: (next: BoardDocument, reason?: string) => void;
  participants?: BoardPresenceParticipant[];
  agentHighlight?: BoardAgentHighlight | null;
  onCursorMove?: (cursor: { x: number; y: number } | null) => void;
  liveCatalog?: BoardLiveCatalog;
  liveActions?: BoardLiveActions;
  onOpenHistory?: () => void;
  /** Figma "Barra do quadro": "Projeto / Quadros / <quadro> ˅" in place of the bare title. */
  trail?: BoardTrail;
  /** The project's agents: who can be asked, and whose faces the bar shows. */
  agents?: BoardAgent[];
  /** Who signs the notes written here. */
  me?: { id: string; name: string };
  comments?: BoardCommentRecord[];
  /** Resolves when the comment, and the answer of the agent it calls, are in. */
  onSubmitComment?: (input: {
    nodeId: string;
    text: string;
    parentId: string | null;
    agentId?: string;
  }) => Promise<void>;
  onResolveComments?: (commentIds: string[]) => void;
  /** Starts a request; null when it could not start. */
  onAskAgent?: (input: {
    instruction: string;
    agentId: string;
    nodeIds: string[];
  }) => Promise<BoardLiveRun | null>;
  onStopAgent?: (runId: string) => Promise<BoardLiveRun | null>;
  liveRun?: BoardLiveRun | null;
  flowStats?: BoardFlowStats | null;
  onRunStep?: (nodeId: string) => Promise<void>;
  expanded?: boolean;
  onToggleExpanded?: () => void;
  compact?: boolean;
};

let made = 0;
/** Two cards made in the same millisecond must not share an id. */
const newId = (kind: string) => {
  made += 1;
  return `${kind}-${Date.now().toString(36)}${made.toString(36)}`;
};

function BoardCanvasInner({
  title,
  document,
  onChangeDocument,
  participants = NONE,
  agentHighlight = null,
  onCursorMove,
  liveCatalog,
  liveActions,
  onOpenHistory,
  trail,
  agents = NONE,
  me,
  comments = NONE,
  onSubmitComment,
  onResolveComments,
  onAskAgent,
  onStopAgent,
  liveRun = null,
  flowStats = null,
  onRunStep,
  expanded,
  onToggleExpanded,
  compact = false,
}: BoardCanvasProps) {
  const { t } = useTranslation();
  const isMobile = useIsMobile();
  const readOnly = isMobile;
  const reactFlow = useReactFlow();

  const canvasRef = useRef<HTMLDivElement | null>(null);
  const [mode, setMode] = useState<BoardToolMode>("select");
  const [width, setWidth] = useState(0);
  const [miniMapAsked, setMiniMapAsked] = useState(true);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [threadId, setThreadId] = useState<string | null>(null);
  const [answering, setAnswering] = useState<BoardAgent | null>(null);
  const [sendingComment, setSendingComment] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [connectFrom, setConnectFrom] = useState<string | null>(null);
  const [runningStepId, setRunningStepId] = useState<string | null>(null);
  const [menu, setMenu] = useState<{
    x: number;
    y: number;
    nodeId: string;
  } | null>(null);
  const [draftStroke, setDraftStroke] = useState<BoardStrokePoint[] | null>(
    null,
  );

  // The request to an agent: the form, then the run this browser started or is watching.
  const [asking, setAsking] = useState(false);
  const [sendingAsk, setSendingAsk] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [ownRun, setOwnRun] = useState<BoardRunView | null>(null);
  const [closedRunId, setClosedRunId] = useState<string | null>(null);
  const run = useMemo((): BoardRunView | null => {
    const live =
      liveRun &&
      liveRun.runId !== closedRunId &&
      ownRun?.runId !== liveRun.runId
        ? liveRun
        : null;
    if (ownRun) {
      // What the room says is newer than the answer to the request, never the other way round.
      if (liveRun?.runId === ownRun.runId && ownRun.status === "running")
        return { ...ownRun, ...liveRun };
      return ownRun;
    }
    return live?.status === "running" ? live : null;
  }, [closedRunId, liveRun, ownRun]);

  const startAsk = useCallback(
    async (instruction: string, agentId: string) => {
      if (!onAskAgent) return;
      setSendingAsk(true);
      const started = await onAskAgent({
        instruction,
        agentId,
        nodeIds: selectedIds,
      });
      setSendingAsk(false);
      if (!started) return;
      setOwnRun({ ...started, instruction });
      setAsking(false);
    },
    [onAskAgent, selectedIds],
  );

  const stopRun = useCallback(async () => {
    if (!run || !onStopAgent) return;
    setStopping(true);
    const stopped = await onStopAgent(run.runId);
    setStopping(false);
    if (stopped) setOwnRun({ ...run, ...stopped });
  }, [onStopAgent, run]);

  const closeRun = useCallback(() => {
    if (run) setClosedRunId(run.runId);
    setOwnRun(null);
    setAsking(false);
  }, [run]);

  // Local undo/redo stacks
  const undoStackRef = useRef<BoardDocument[]>([]);
  const redoStackRef = useRef<BoardDocument[]>([]);

  const commitLocal = useCallback(
    (next: BoardDocument, reason?: string) => {
      if (readOnly) return;
      undoStackRef.current.push(document);
      if (undoStackRef.current.length > 50) undoStackRef.current.shift();
      redoStackRef.current = [];
      onChangeDocument(next, reason);
    },
    [document, onChangeDocument, readOnly],
  );

  const handleUndo = useCallback(() => {
    if (readOnly) return;
    const prev = undoStackRef.current.pop();
    if (!prev) return;
    redoStackRef.current.push(document);
    onChangeDocument(prev, "desfazer");
  }, [document, onChangeDocument, readOnly]);

  const handleRedo = useCallback(() => {
    if (readOnly) return;
    const next = redoStackRef.current.pop();
    if (!next) return;
    undoStackRef.current.push(document);
    onChangeDocument(next, "refazer");
  }, [document, onChangeDocument, readOnly]);

  /** Where a new card goes: the middle of what the person is looking at, one step off the last. */
  const freeSpot = useCallback(
    (w: number, h: number) => {
      const box = canvasRef.current?.getBoundingClientRect();
      const center = box
        ? reactFlow.screenToFlowPosition({
            x: box.left + box.width / 2,
            y: box.top + box.height / 2,
          })
        : { x: 240, y: 200 };
      let x = Math.round(center.x - w / 2);
      let y = Math.round(center.y - h / 2);
      while (
        document.nodes.some(
          (node) => Math.abs(node.x - x) < 12 && Math.abs(node.y - y) < 12,
        )
      ) {
        x += 24;
        y += 24;
      }
      return { x, y };
    },
    [document.nodes, reactFlow],
  );

  const addNode = useCallback(
    (node: BoardNode, reason: string, edge?: BoardEdge) => {
      if (readOnly) return;
      commitLocal(
        {
          ...document,
          nodes: [...document.nodes, node],
          edges: edge ? [...document.edges, edge] : document.edges,
        },
        reason,
      );
      setSelectedIds([node.id]);
      setMode("select");
    },
    [commitLocal, document, readOnly],
  );

  const addStaticNode = useCallback(
    (
      kind: "note" | "shape" | "text",
      shape: BoardShapeVariant = "rectangle",
    ) => {
      const size =
        kind === "note"
          ? { w: 200, h: 120 }
          : kind === "text"
            ? { w: 200, h: 24 }
            : shape === "ellipse"
              ? { w: 160, h: 100 }
              : { w: 300, h: 60 };
      const id = newId(kind);
      addNode(
        {
          id,
          kind,
          ...freeSpot(size.w, size.h),
          ...size,
          data:
            kind === "shape"
              ? { shape, color: "slate", text: "" }
              : kind === "note"
                ? {
                    color: "amber",
                    text: "",
                    ...(me?.name ? { author: me.name } : {}),
                  }
                : { text: "" },
        },
        `adição de ${kind}`,
      );
      setEditingId(id);
    },
    [addNode, freeSpot, me?.name],
  );

  const addLiveNode = useCallback(
    (kind: BoardLiveNodeKind, refId: string) =>
      addNode(
        {
          id: newId(kind),
          kind,
          ...freeSpot(270, 132),
          w: 270,
          h: 132,
          data: { ref: refId },
        },
        `adição de nó vivo (${kind})`,
      ),
    [addNode, freeSpot],
  );

  const stepNode = useCallback(
    (
      choice: FlowStepChoice | { kind: "trigger" },
      at?: { x: number; y: number },
    ): BoardNode => {
      if (choice.kind === "trigger")
        return {
          id: newId("trigger"),
          kind: "trigger",
          ...(at ?? freeSpot(320, 141)),
          w: 320,
          h: 141,
          data: {
            triggerType: null,
            enabled: true,
            filters: [],
            automationId: null,
          },
        };
      if (choice.kind === "agent")
        return {
          id: newId("agent"),
          kind: "agent",
          ...(at ?? freeSpot(340, 297)),
          w: 340,
          h: 297,
          data: { ref: choice.agentId, text: "" },
        };
      return {
        id: newId("action"),
        kind: "action",
        ...(at ?? freeSpot(320, 222)),
        w: 320,
        h: 222,
        data: {
          actionKind: choice.actionKind ?? FLOW_ACTION_KINDS[0],
          actionConfig: {},
        },
      };
    },
    [freeSpot],
  );

  const addNextStep = useCallback(
    (afterId: string, choice: FlowStepChoice) => {
      const after = document.nodes.find((node) => node.id === afterId);
      if (!after) return;
      const size = flowNodeSize(
        after,
        after.kind === "agent",
        Boolean(flowStats?.lastRun),
      );
      const node = stepNode(choice, {
        x: after.x + size.w + 130,
        y: after.y,
      });
      addNode(node, "próxima etapa do fluxo", {
        id: newId("edge"),
        from: afterId,
        to: node.id,
      });
    },
    [addNode, document.nodes, flowStats?.lastRun, stepNode],
  );

  const removeNodes = useCallback(
    (ids: readonly string[]) => {
      if (readOnly || ids.length === 0) return;
      const remove = new Set(ids);
      setSelectedIds((now) => now.filter((id) => !remove.has(id)));
      commitLocal(
        {
          schemaVersion: 1,
          nodes: document.nodes.filter((node) => !remove.has(node.id)),
          edges: document.edges.filter(
            (edge) => !remove.has(edge.from) && !remove.has(edge.to),
          ),
        },
        "remoção de nós",
      );
    },
    [commitLocal, document, readOnly],
  );

  const duplicateNode = useCallback(
    (nodeId: string) => {
      const node = document.nodes.find((each) => each.id === nodeId);
      if (!node) return;
      addNode(
        {
          ...node,
          id: newId(node.kind),
          x: node.x + 24,
          y: node.y + 24,
          // A copied trigger starts its own flow: sharing the automation would run it twice.
          data:
            node.kind === "trigger"
              ? { ...node.data, automationId: null }
              : { ...node.data },
        },
        "duplicação de nó",
      );
    },
    [addNode, document.nodes],
  );

  const handleTextChange = useCallback(
    (nodeId: string, text: string) => {
      if (readOnly) return;
      const nextNodes = document.nodes.map((n) =>
        n.id === nodeId ? { ...n, data: { ...n.data, text } } : n,
      );
      onChangeDocument({ ...document, nodes: nextNodes }, "edição de texto");
    },
    [document, onChangeDocument, readOnly],
  );

  const handleDataChange = useCallback(
    (nodeId: string, patch: Partial<BoardNodeData>) => {
      if (readOnly) return;
      commitLocal(
        {
          ...document,
          nodes: document.nodes.map((n) =>
            n.id === nodeId ? { ...n, data: { ...n.data, ...patch } } : n,
          ),
        },
        "edição do fluxo",
      );
    },
    [commitLocal, document, readOnly],
  );

  const runStep = useCallback(
    async (nodeId: string) => {
      if (!onRunStep) return;
      setRunningStepId(nodeId);
      await onRunStep(nodeId);
      setRunningStepId(null);
    },
    [onRunStep],
  );

  const isFlowBoard = useMemo(
    () => document.nodes.some((node) => node.kind === "trigger"),
    [document.nodes],
  );

  // Keyboard shortcuts: V, H, N, T, L, P, Delete, Cmd+Z, Cmd+Shift+Z
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target;
      const isEditing =
        target instanceof HTMLElement &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable ||
          target.closest('[role="menu"],[role="dialog"]') !== null);
      if (isEditing || readOnly) return;

      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") {
        event.preventDefault();
        if (event.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      // ⌘N, ⌘T and the others belong to the system.
      if (event.metaKey || event.ctrlKey || event.altKey) return;

      const key = event.key.toLowerCase();
      if (key === "v") setMode("select");
      else if (key === "h") setMode("hand");
      else if (key === "p") setMode("pencil");
      else if (key === "l") setMode("connect");
      else if (key === "escape") {
        setMode("select");
        setConnectFrom(null);
      } else if (key === "n" || key === "t") {
        // The letter must not land in the note it opens.
        event.preventDefault();
        addStaticNode(key === "n" ? "note" : "text");
      } else if (key === "delete" || key === "backspace") {
        if (selectedIds.length > 0) {
          event.preventDefault();
          removeNodes(selectedIds);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    addStaticNode,
    handleRedo,
    handleUndo,
    readOnly,
    removeNodes,
    selectedIds,
  ]);

  const highlightSet = useMemo(
    () =>
      new Set([
        ...(agentHighlight?.nodeIds ?? []),
        ...(connectFrom ? [connectFrom] : []),
      ]),
    [agentHighlight, connectFrom],
  );

  const openComments = useMemo(
    () => comments.filter((comment) => !comment.resolvedAt),
    [comments],
  );
  const commentCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const comment of openComments)
      counts[comment.nodeId] = (counts[comment.nodeId] ?? 0) + 1;
    return counts;
  }, [openComments]);
  const thread = useMemo(
    () =>
      openComments
        .filter((comment) => comment.nodeId === threadId)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
    [openComments, threadId],
  );
  const people = useMemo(() => {
    const names = new Map(
      participants
        .filter((person) => person.kind === "person")
        .map((person) => [person.id, person.name]),
    );
    if (me) names.set(me.id, me.name);
    return names;
  }, [me, participants]);

  const openThread = useCallback(
    (nodeId: string) => {
      if (onSubmitComment) setThreadId(nodeId);
    },
    [onSubmitComment],
  );

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const flowNodes = useMemo(
    () =>
      boardDocToFlowNodes(
        document,
        {
          readOnly,
          liveCatalog,
          liveActions,
          onTextChange: handleTextChange,
          onDataChange: handleDataChange,
          onOpenComment: openThread,
          commentCounts,
          openThreadId: threadId,
          editingId,
          onEditingChange: setEditingId,
          connecting: mode === "connect",
          projectName: trail?.projectName,
          flowStats,
          onAddNextStep: addNextStep,
          onDuplicate: duplicateNode,
          onDelete: (id) => removeNodes([id]),
          onRunStep: onRunStep ? (id) => void runStep(id) : undefined,
          runningStepId,
        },
        highlightSet,
        searchQuery,
        selectedSet,
      ),
    [
      addNextStep,
      commentCounts,
      document,
      duplicateNode,
      editingId,
      flowStats,
      handleDataChange,
      handleTextChange,
      highlightSet,
      liveActions,
      liveCatalog,
      mode,
      onRunStep,
      openThread,
      readOnly,
      removeNodes,
      runStep,
      runningStepId,
      searchQuery,
      selectedSet,
      threadId,
      trail?.projectName,
    ],
  );
  const found = searchQuery.trim()
    ? flowNodes.filter((node) => node.data.searchMatch).length
    : 0;

  const flowEdges = useMemo(() => boardDocToFlowEdges(document), [document]);

  /*
   * FIT THE BOARD TO THE CANVAS IT IS IN (#789). React Flow's own `fitView` reads the size it
   * measured when the canvas mounted; inside the conversation the panel is laid out narrower
   * afterwards, and its measurement stays at the window's size, so the outer nodes were cut off.
   * This computes the fit from the canvas box and the document's bounds. It never goes over 100%:
   * three notes blown up to twice their size are not "the whole board". A phone opens at 100% from
   * the board's corner and is dragged sideways, as the frame says.
   */
  const fitToCanvas = useCallback(
    (whole = false) => {
      const element = canvasRef.current;
      if (!element || flowNodes.length === 0) return;
      const box = element.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) return;
      let minX = Number.POSITIVE_INFINITY;
      let minY = Number.POSITIVE_INFINITY;
      let maxX = Number.NEGATIVE_INFINITY;
      let maxY = Number.NEGATIVE_INFINITY;
      for (const node of flowNodes) {
        minX = Math.min(minX, node.position.x);
        minY = Math.min(minY, node.position.y);
        // "+ Próxima etapa" stands after the last card and has to fit too.
        maxX = Math.max(
          maxX,
          node.position.x +
            (node.width ?? 0) +
            (node.data.lastStep && !readOnly ? 160 : 0),
        );
        maxY = Math.max(maxY, node.position.y + (node.height ?? 0));
      }
      if (isMobile && !whole) {
        void reactFlow.setViewport({ x: 20 - minX, y: 20 - minY, zoom: 1 });
        return;
      }
      const pad = 24;
      // The tools and the mini-map float over the foot of the canvas.
      const foot = 82;
      const boundsWidth = Math.max(1, maxX - minX);
      const boundsHeight = Math.max(1, maxY - minY);
      const roomHeight = box.height - pad - foot;
      const zoom = Math.max(
        0.1,
        Math.min(
          1,
          (box.width - pad * 2) / boundsWidth,
          roomHeight / boundsHeight,
        ),
      );
      void reactFlow.setViewport({
        x: (box.width - boundsWidth * zoom) / 2 - minX * zoom,
        y: pad + (roomHeight - boundsHeight * zoom) / 2 - minY * zoom,
        zoom,
      });
    },
    [flowNodes, isMobile, reactFlow, readOnly],
  );

  const fitRef = useRef(fitToCanvas);
  fitRef.current = fitToCanvas;
  const touchedRef = useRef(false);

  useEffect(() => {
    const element = canvasRef.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    let timer = 0;
    let last = 0;
    const observer = new ResizeObserver((entries) => {
      const next = Math.round(entries[0]?.contentRect.width ?? 0);
      if (!next || next === last) return;
      const first = last === 0;
      last = next;
      setWidth(next);
      // The person's own view is theirs: after a drag or a zoom only they move the board.
      if (touchedRef.current) return;
      window.clearTimeout(timer);
      if (first) fitRef.current();
      // The panel learns its width after React Flow's first measurement; fit once it has.
      timer = window.setTimeout(() => fitRef.current(), 250);
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      window.clearTimeout(timer);
    };
  }, []);
  // The width of a phone is known only after the first paint, and it opens in another place.
  // biome-ignore lint/correctness/useExhaustiveDependencies: refits when the layout changes kind.
  useEffect(() => {
    if (!touchedRef.current) fitRef.current();
  }, [isMobile]);

  const handleNodesChange = useCallback(
    (changes: NodeChange[]) => {
      const nextSelected = new Set(selectedIds);
      let moved = false;
      let nextNodes = document.nodes;
      const dragged = new Set(
        changes.flatMap((change) =>
          change.type === "position" ? [change.id] : [],
        ),
      );

      for (const change of changes) {
        if (change.type === "select") {
          if (change.selected) nextSelected.add(change.id);
          else nextSelected.delete(change.id);
        } else if (!readOnly && change.type === "position" && change.position) {
          const x = Math.round(change.position.x);
          const y = Math.round(change.position.y);
          const node = nextNodes.find((each) => each.id === change.id);
          if (!node || (node.x === x && node.y === y)) continue;
          moved = true;
          const dx = x - node.x;
          const dy = y - node.y;
          // A group takes its notes along, unless they are already being dragged with it.
          const along = new Set(
            node.kind === "group"
              ? (node.data.childIds ?? []).filter((id) => !dragged.has(id))
              : [],
          );
          nextNodes = nextNodes.map((each) =>
            each.id === change.id
              ? { ...each, x, y }
              : along.has(each.id)
                ? { ...each, x: each.x + dx, y: each.y + dy }
                : each,
          );
        }
      }

      if (
        nextSelected.size !== selectedIds.length ||
        selectedIds.some((id) => !nextSelected.has(id))
      )
        setSelectedIds([...nextSelected]);
      if (moved)
        onChangeDocument(
          { schemaVersion: 1, nodes: nextNodes, edges: document.edges },
          "movimentação de nós",
        );
    },
    [document, onChangeDocument, readOnly, selectedIds],
  );

  const handleEdgesChange = useCallback(
    (changes: EdgeChange[]) => {
      if (readOnly) return;
      const removed = new Set(
        changes.filter((c) => c.type === "remove").map((c) => c.id),
      );
      if (removed.size === 0) return;
      commitLocal(
        {
          ...document,
          edges: document.edges.filter((e) => !removed.has(e.id)),
        },
        "remoção de conexões",
      );
    },
    [commitLocal, document, readOnly],
  );

  const connect = useCallback(
    (from: string | null, to: string | null) => {
      if (readOnly || !from || !to || from === to) return;
      if (document.edges.some((edge) => edge.from === from && edge.to === to))
        return;
      commitLocal(
        {
          ...document,
          edges: [...document.edges, { id: newId("edge"), from, to }],
        },
        "conexão de nós",
      );
    },
    [commitLocal, document, readOnly],
  );

  // Pencil freehand capture
  const onPointerDownCanvas = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (readOnly || mode !== "pencil") return;
    if ((e.target as Element).closest("button,[role=toolbar],input")) return;
    const pt = reactFlow.screenToFlowPosition({ x: e.clientX, y: e.clientY });
    setDraftStroke([pt]);
  };

  const onPointerMoveCanvas = (e: ReactPointerEvent<HTMLDivElement>) => {
    const pt = reactFlow.screenToFlowPosition({ x: e.clientX, y: e.clientY });
    onCursorMove?.(pt);
    if (draftStroke && mode === "pencil") {
      setDraftStroke((prev) => (prev ? [...prev, pt] : [pt]));
    }
  };

  const onPointerUpCanvas = () => {
    if (!draftStroke || draftStroke.length < 2) {
      setDraftStroke(null);
      return;
    }
    const simplified = simplifyStrokePoints(draftStroke, 2.5);
    const minX = Math.min(...simplified.map((p) => p.x));
    const minY = Math.min(...simplified.map((p) => p.y));
    const maxX = Math.max(...simplified.map((p) => p.x));
    const maxY = Math.max(...simplified.map((p) => p.y));
    const relative = simplified.map((p) => ({
      x: Math.round((p.x - minX) * 10) / 10,
      y: Math.round((p.y - minY) * 10) / 10,
    }));
    setDraftStroke(null);
    commitLocal(
      {
        ...document,
        nodes: [
          ...document.nodes,
          {
            id: newId("draw"),
            kind: "drawing",
            x: Math.round(minX),
            y: Math.round(minY),
            w: Math.max(40, Math.round(maxX - minX) + 8),
            h: Math.max(32, Math.round(maxY - minY) + 8),
            data: { points: relative, strokeWidth: 2.5 },
          },
        ],
      },
      "desenho livre",
    );
  };

  const agentOf = (id: string): BoardAgent | undefined => {
    const own = agents.find((agent) => agent.id === id);
    if (own) return own;
    const live = liveCatalog?.agents.find((agent) => agent.id === id);
    return live
      ? {
          id,
          name: live.name,
          avatarSeed: live.avatarSeed ?? id,
          avatarImageUrl: live.avatarImageUrl,
        }
      : undefined;
  };

  const canAsk = Boolean(onAskAgent);
  const dock = canAsk && (asking || Boolean(run));
  const form = (
    <BoardAskForm
      agents={agents}
      key={run?.runId ?? "new"}
      onClose={() => setAsking(false)}
      onSend={(text, agentId) => void startAsk(text, agentId)}
      selected={selectedIds.length}
      sending={sendingAsk}
    />
  );
  const card =
    run && !asking ? (
      <BoardRunCard
        agent={agentOf(run.agentId)}
        onAgain={() => {
          setClosedRunId(run.runId);
          setOwnRun(null);
          setAsking(true);
        }}
        onClose={closeRun}
        onStop={() => void stopRun()}
        run={run}
        stopping={stopping}
      />
    ) : (
      form
    );
  // Both floats need the middle of the canvas free; a narrow panel stacks or drops them.
  const roomForMap = !compact && !isMobile && !isFlowBoard && width >= 904;
  const narrow = !isMobile && width > 0 && width < 766;
  const showMiniMap = roomForMap && miniMapAsked && !dock;
  const doing = run?.steps.findLast((step) => step.status !== "pending")?.label;
  const menuNode = menu
    ? document.nodes.find((node) => node.id === menu.nodeId)
    : undefined;

  const bar = {
    agents,
    asking: dock,
    expanded,
    onArrange: () =>
      commitLocal(
        arrangeBoardNodes(document, isFlowBoard ? "flow" : "grid"),
        "organização dos nós",
      ),
    onAsk: canAsk ? () => setAsking(true) : undefined,
    onOpenHistory,
    onToggleExpanded,
    participants,
    readOnly,
    title,
    trail,
  };

  return (
    <div
      className="relative flex h-full min-h-0 w-full flex-col overflow-hidden bg-(--bg-canvas)"
      data-slot="collaborative-board"
      data-testid="collaborative-board"
    >
      {isMobile ? <BoardPhoneBar {...bar} /> : <BoardBar {...bar} />}

      {/* React Flow Canvas */}
      <div
        className="relative min-h-0 flex-1 bg-(--bg-sunken)"
        onPointerDown={onPointerDownCanvas}
        ref={canvasRef}
        onPointerLeave={() => onCursorMove?.(null)}
        onPointerMove={onPointerMoveCanvas}
        onPointerUp={onPointerUpCanvas}
      >
        <ReactFlow
          className={cn(
            "bg-transparent!",
            (mode === "pencil" || mode === "connect") &&
              "[&_.react-flow__node]:cursor-crosshair! [&_.react-flow__pane]:cursor-crosshair!",
          )}
          connectionMode={ConnectionMode.Loose}
          deleteKeyCode={null}
          edges={flowEdges}
          elementsSelectable={!readOnly}
          maxZoom={2}
          minZoom={0.1}
          nodes={flowNodes}
          nodesConnectable={!readOnly && mode !== "hand" && mode !== "pencil"}
          nodesDraggable={!readOnly && mode === "select"}
          nodeTypes={NODE_TYPES}
          onConnect={(connection: Connection) =>
            connect(connection.source, connection.target)
          }
          onEdgesChange={handleEdgesChange}
          onMoveStart={(event) => {
            if (event) touchedRef.current = true;
          }}
          onNodeClick={(_, node) => {
            if (readOnly) {
              openThread(node.id);
              return;
            }
            if (mode !== "connect") return;
            if (!connectFrom) setConnectFrom(node.id);
            else {
              connect(connectFrom, node.id);
              setConnectFrom(null);
            }
          }}
          onNodeContextMenu={(event, node) => {
            if (readOnly) return;
            event.preventDefault();
            setMenu({ x: event.clientX, y: event.clientY, nodeId: node.id });
          }}
          onNodesChange={handleNodesChange}
          onPaneClick={() => setConnectFrom(null)}
          panOnDrag={readOnly || mode === "hand" ? true : [1, 2]}
          panOnScroll
          proOptions={FLOW_PRO_OPTIONS}
          selectionOnDrag={!readOnly && mode === "select"}
          zoomOnDoubleClick={false}
        >
          <Background
            color="var(--border-strong)"
            gap={24}
            size={2}
            variant={BackgroundVariant.Dots}
          />
          {showMiniMap ? (
            <MiniMap
              className="right-4! bottom-4! m-0! overflow-hidden rounded-[10px] border border-(--border-default) shadow-[0px_4px_16px_0px_#00000014]"
              maskColor="transparent"
              maskStrokeColor="var(--brand-violet)"
              maskStrokeWidth={1.5}
              nodeBorderRadius={4}
              nodeColor={(node) => {
                const data = (node as Node<FlowNodeData>).data.boardNode;
                if (data.kind === "group") return "transparent";
                return (
                  (data.kind === "note" &&
                    NOTE_SWATCH[data.data.color ?? "amber"]) ||
                  "#d9d9d9"
                );
              }}
              nodeStrokeWidth={0}
              pannable
              style={{
                width: 200,
                height: 132,
                backgroundColor: "var(--bg-canvas)",
              }}
              zoomable
            />
          ) : null}

          <ViewportPortal>
            {draftStroke && draftStroke.length > 1 ? (
              <svg
                aria-hidden
                className="pointer-events-none absolute top-0 left-0 size-px overflow-visible text-(--text-strong)"
              >
                <path
                  d={draftStroke
                    .map((p, i) => `${i === 0 ? "M" : "L"} ${p.x} ${p.y}`)
                    .join(" ")}
                  fill="none"
                  stroke="currentColor"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2.5}
                />
              </svg>
            ) : null}
            {/* Remote cursors (people + agent), in the board's own coordinates. */}
            {participants
              .filter(
                (person) => person.cursor !== null && person.id !== me?.id,
              )
              .map((person) => (
                <RemoteCursor
                  key={`cursor:${person.kind}:${person.id}`}
                  label={
                    person.kind === "agent" && doing
                      ? `${person.name} · ${doing}`
                      : person.name
                  }
                  person={person}
                />
              ))}
          </ViewportPortal>
        </ReactFlow>

        {document.nodes.length === 0 ? (
          <p className="pointer-events-none absolute inset-x-6 top-1/3 text-center text-(--text-muted) text-[13px] leading-[19px]">
            {readOnly
              ? t("This board is still empty.")
              : t("Press N to write the first note, or ask the agent.")}
          </p>
        ) : null}

        <BoardZoom
          miniMap={miniMapAsked}
          onFit={() => fitToCanvas(true)}
          onMiniMap={
            roomForMap ? () => setMiniMapAsked((shown) => !shown) : undefined
          }
          raised={narrow && !dock}
        />

        {searchOpen && !dock ? (
          <BoardSearch
            found={found}
            onClose={() => {
              setSearchQuery("");
              setSearchOpen(false);
            }}
            onQuery={setSearchQuery}
            query={searchQuery}
          />
        ) : null}

        {!readOnly && !dock ? (
          <BoardTools
            mode={mode}
            onMode={(next) => {
              setMode(next);
              setConnectFrom(null);
            }}
            onNote={() => addStaticNode("note")}
            onSearch={() => {
              if (searchOpen) setSearchQuery("");
              setSearchOpen(!searchOpen);
            }}
            onShape={(shape) => addStaticNode("shape", shape)}
            onText={() => addStaticNode("text")}
            searching={searchOpen}
          >
            {/* "+ Adicionar nó" by context: flow steps or live cards (Figma Quadros 12 e 13) */}
            <AddNodeMenu
              isFlow={isFlowBoard}
              liveCatalog={liveCatalog}
              onAddAction={(actionKind: FlowActionKind) =>
                addNode(
                  stepNode({ kind: "action", actionKind }),
                  "adição de nó do fluxo (action)",
                )
              }
              onAddAgentStep={(agentId) =>
                addNode(
                  stepNode({ kind: "agent", agentId }),
                  "adição de etapa com agente",
                )
              }
              onAddLive={addLiveNode}
              onStartFlow={() =>
                addNode(
                  stepNode({ kind: "trigger" }),
                  "adição de nó do fluxo (trigger)",
                )
              }
            />
          </BoardTools>
        ) : null}

        {dock && !isMobile ? <BoardAskDock>{card}</BoardAskDock> : null}
        {isMobile && canAsk ? (
          <>
            <Button
              className="absolute right-4 bottom-[17px] z-10 h-11 rounded-[10px] px-[14px] text-[14px]"
              onClick={() => setAsking(true)}
              type="button"
            >
              {t("Ask the agent", { context: "board" })}
            </Button>
            <Sheet
              onOpenChange={(open) => {
                if (open) return;
                if (run && !asking) closeRun();
                setAsking(false);
              }}
              open={dock}
            >
              <SheetContent
                className="gap-0 rounded-t-[16px] bg-(--bg-canvas) pb-[max(12px,env(safe-area-inset-bottom))] dark:bg-(--bg-surface)"
                showCloseButton={false}
                side="bottom"
              >
                <SheetTitle className="sr-only">
                  {t("Ask the agent", { context: "board" })}
                </SheetTitle>
                {card}
              </SheetContent>
            </Sheet>
          </>
        ) : null}

        {threadId && onSubmitComment ? (
          <BoardThreadPopover
            agents={agents}
            anchor={
              canvasRef.current?.querySelector(
                `.react-flow__node[data-id="${CSS.escape(threadId)}"]`,
              ) ?? null
            }
            answering={answering}
            comments={thread}
            key={threadId}
            onClose={() => setThreadId(null)}
            onResolve={() => {
              onResolveComments?.(thread.map((comment) => comment.id));
              setThreadId(null);
            }}
            onSend={async (text, agentId) => {
              setSendingComment(true);
              setAnswering(
                agents.find((agent) => agent.id === agentId) ?? null,
              );
              await onSubmitComment({
                nodeId: threadId,
                text,
                parentId: thread[0]?.id ?? null,
                agentId,
              });
              setSendingComment(false);
              setAnswering(null);
            }}
            people={people}
            sending={sendingComment}
          />
        ) : null}

        <DropdownMenu
          onOpenChange={(open) => (open ? undefined : setMenu(null))}
          open={Boolean(menu)}
        >
          <DropdownMenuTrigger
            render={
              <span
                aria-hidden
                className="pointer-events-none fixed size-px"
                style={{ left: menu?.x ?? 0, top: menu?.y ?? 0 }}
              />
            }
            nativeButton={false}
            tabIndex={-1}
          />
          <DropdownMenuContent className="w-52">
            {menuNode?.kind === "note" ? (
              <>
                <div className="flex justify-between gap-1 px-1.5 py-1.5">
                  {Object.entries(NOTE_SWATCH).map(([color, swatch]) => (
                    <button
                      aria-label={t(COLOR_NAME[color] ?? "Note color")}
                      aria-pressed={(menuNode.data.color ?? "amber") === color}
                      className="size-6 rounded-[6px] border border-black/10 outline-none focus-visible:ring-2 focus-visible:ring-(--border-focus) aria-pressed:ring-2 aria-pressed:ring-(--text-strong)"
                      key={color}
                      onClick={() => {
                        handleDataChange(menuNode.id, { color });
                        setMenu(null);
                      }}
                      style={{ backgroundColor: swatch }}
                      type="button"
                    />
                  ))}
                </div>
                <DropdownMenuSeparator />
              </>
            ) : null}
            {menuNode && menuNode.kind !== "group" && onSubmitComment ? (
              <DropdownMenuItem onClick={() => openThread(menuNode.id)}>
                <IconMessageCircle />
                {t("Comment")}
              </DropdownMenuItem>
            ) : null}
            {menuNode ? (
              <>
                <DropdownMenuItem onClick={() => duplicateNode(menuNode.id)}>
                  <IconCopy />
                  {t("Duplicate")}
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() =>
                    removeNodes(
                      selectedSet.has(menuNode.id)
                        ? selectedIds
                        : [menuNode.id],
                    )
                  }
                  variant="destructive"
                >
                  <IconTrash />
                  {t("Delete")}
                </DropdownMenuItem>
              </>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}

const COLOR_NAME: Record<string, string> = {
  amber: "Yellow",
  mint: "Green",
  sky: "Blue",
  rose: "Pink",
  peach: "Orange",
  violet: "Purple",
};

/** A pointer and its name (Figma "Cursor · Vega"): the agent's is violet, a person's is theirs. */
function RemoteCursor({
  person,
  label,
}: {
  person: BoardPresenceParticipant;
  label: string;
}) {
  const color = person.kind === "agent" ? "var(--brand-violet)" : person.color;
  return (
    <div
      className="pointer-events-none absolute top-0 left-0 z-20 flex flex-col items-start gap-[2px] transition-transform duration-100 ease-linear motion-reduce:transition-none"
      data-slot="board-cursor"
      style={{
        transform: `translate(${person.cursor?.x ?? 0}px, ${person.cursor?.y ?? 0}px)`,
      }}
    >
      <svg aria-hidden height="15" viewBox="0 0 14 15" width="14">
        <path
          d="M1 1 13 6 7.6 7.9 5.2 13.4Z"
          fill={color}
          stroke="white"
          strokeLinejoin="round"
          strokeWidth="1.4"
        />
      </svg>
      <span
        className="max-w-[260px] truncate rounded-full px-[8px] py-[4px] font-medium text-[12px] text-white leading-[15px]"
        style={{ backgroundColor: color }}
      >
        {label}
      </span>
    </div>
  );
}

export function BoardCanvas(props: BoardCanvasProps) {
  return (
    <ReactFlowProvider>
      <BoardCanvasInner {...props} />
    </ReactFlowProvider>
  );
}
