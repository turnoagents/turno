// Ported and adapted from CopilotKit/OpenBot #3117, commit a1e6dc660dacabd20fe886c6b320e39049b8e6cc (MIT).
import type { ActivityMessage, Message } from "@ag-ui/core";
import { IconFileText } from "@tabler/icons-react";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
} from "react";
import { useTranslation } from "react-i18next";
import { readPartsApart } from "@/lib/copilot/surface-lifecycle";
import { useTurnoChatConfiguration } from "@/lib/turno-chat";
/*
 * The `native` entry, not `generative-ui`: the transcript imports this file, and the full entry
 * brings CopilotKit's DOM catalog with it (its Map loads maplibre-gl, which Turno does not ship).
 * What draws the surface is canvas-panel.tsx.
 */
import { useGenerativeUIRuntime } from "@/lib/turno-chat/generative-ui-native";
import { cn } from "@/lib/utils";
import { CANVAS_TARGET, surfaceHasRoot, surfaceTitle } from "./drawn-answers";

export { CANVAS_TARGET };

/**
 * What the model is told the canvas is, and when to use it, as the target's description in the
 * generative UI guide.
 */
export const CANVAS_DESCRIPTION =
  'A canvas that opens beside the conversation, for an answer the person will study and follow up on: an analysis or dashboard with several views together (headline figures, a chart, the table of exact values, where the figures came from), or anything too wide for a chat message. Every data analysis goes here. A quick answer taken in at a glance goes in "chat" instead. One surface per question, with a descriptive surfaceId. Start its root Column with a Title (size "xl") that names the answer; put no Card around the whole surface, the canvas is its frame. For a follow-up that changes the period, grouping or a filter, update the same surface with updateComponents or updateDataModel and target "canvas": never send createSurface again for an id that exists, and never draw the answer twice. If a part was rejected, send the corrected part to the same surface. Keep your reply in the chat to two or three sentences; the figures live in the canvas.';

/** What the rest of the conversation can do with its canvas. */
export type CanvasControls = {
  /** Bring the canvas into view, beside the conversation or over it. */
  open: () => void;
  /** Whether the canvas is on screen now. */
  isOpen?: boolean;
  /** Open a saved Live Page inside the same canvas panel. */
  openSavedPage?: (pageId: string) => void;
  /** Open a Collaborative Board inside the same canvas panel (#789). */
  openBoard?: (boardId: string) => void;
};

/** The canvas of the conversation on screen. Absent where there is none to open (a read-only copy). */
export const CanvasContext = createContext<CanvasControls | null>(null);

type Runtime = NonNullable<ReturnType<typeof useGenerativeUIRuntime>>;
type Surface = NonNullable<ReturnType<Runtime["manager"]["getSurface"]>>;

/** Redraw on every change of the surfaces, as CopilotKit's own surfaces do. */
export function useSurfacesVersion(runtime: Runtime | null): number {
  return useSyncExternalStore(
    runtime ? runtime.manager.subscribe : noSubscription,
    runtime ? runtime.manager.getVersion : zero,
  );
}
const noSubscription = () => () => undefined;
const zero = () => 0;

/** A surface activity's content, when the message is one. */
function surfaceContent(
  message: Message,
): { surfaceId: string; target?: unknown; status?: unknown } | undefined {
  if (message.role !== "activity") return undefined;
  const activity = message as ActivityMessage;
  if (activity.activityType !== "generative-ui-surface") return undefined;
  const content = activity.content as Record<string, unknown> | undefined;
  return typeof content?.surfaceId === "string"
    ? (content as { surfaceId: string })
    : undefined;
}

/** Whether an activity is a surface drawn in the canvas. */
export function isCanvasActivity(message: Message): boolean {
  return surfaceContent(message)?.target === CANVAS_TARGET;
}

/**
 * The newest canvas surface of a conversation that has something to show (its root), if it has one.
 * A surface created with no components draws nothing, so it is not the canvas's answer yet.
 */
export function newestCanvasSurface(
  runtime: Runtime | null,
  threadId: string | undefined,
): Surface | undefined {
  if (!runtime || !threadId) return undefined;
  const surface = runtime.manager.getSurfaceForTarget(CANVAS_TARGET, threadId);
  return surface && hasRoot(surface) ? surface : undefined;
}

function hasRoot(surface: Surface): boolean {
  return surfaceHasRoot({ operations: surface.operations });
}

/** Every part of a surface that couldn't be shown: the runtime's and the browser's. */
export function rejectedParts(surface: Surface | undefined) {
  return surface ? [...surface.serverRejected, ...surface.clientRejected] : [];
}

/**
 * The canvas of one conversation, kept ready while the conversation is on screen. Renders nothing.
 */
export function CanvasHost({
  threadId,
  agentId,
  messages,
  live,
  onOpen,
}: {
  threadId: string;
  agentId: string | undefined;
  messages: readonly Message[];
  /** The Bot is working on a turn now, not replaying one that is over. */
  live: boolean;
  onOpen: () => void;
}): null {
  const runtime = useGenerativeUIRuntime();
  if (runtime) readPartsApart(runtime.manager);

  useLayoutEffect(() => {
    if (!runtime) return;
    return runtime.manager.registerTarget(CANVAS_TARGET, {
      description: CANVAS_DESCRIPTION,
    });
  }, [runtime]);

  useLayoutEffect(() => {
    if (!runtime) return;
    const { manager } = runtime;
    const hold = () => {
      if (manager.getActiveThread() !== threadId)
        manager.setActiveThread(threadId);
    };
    hold();
    return manager.subscribe(hold);
  }, [runtime, threadId]);

  // Every render, as the transcript reads its messages: the agent changes its list in place.
  useLayoutEffect(() => {
    if (!runtime) return;
    for (const message of messages) {
      const content = surfaceContent(message);
      if (content?.target === CANVAS_TARGET)
        runtime.manager.ingest(threadId, agentId, content as never);
    }
  });

  const liveRef = useRef(live);
  liveRef.current = live;
  const openRef = useRef(onOpen);
  openRef.current = onOpen;
  useEffect(() => {
    if (!runtime) return;
    const { manager } = runtime;
    const seen = new Map<string, boolean>();
    const watch = () => {
      const surface = manager.getSurfaceForTarget(CANVAS_TARGET, threadId);
      if (!surface) return;
      const drawing = surface.status === "streaming" && hasRoot(surface);
      const before = seen.get(surface.key) ?? false;
      seen.set(surface.key, drawing);
      if (drawing && !before && liveRef.current) openRef.current();
    };
    watch();
    return manager.subscribe(watch);
  }, [runtime, threadId]);

  return null;
}

/** The canvas's answer and its name, once it has finished drawing. */
export function useCanvasDraft(threadId: string | undefined) {
  const runtime = useGenerativeUIRuntime();
  useSurfacesVersion(runtime);
  const surface = newestCanvasSurface(runtime, threadId);
  if (!surface) return null;
  const content = { operations: surface.operations };
  return {
    content,
    title: surfaceTitle(content),
    ready: surface.status !== "streaming",
  };
}

/**
 * An answer drawn in the canvas, as it sits in the conversation: its heading and what state it is
 * in. Pressing it opens the canvas.
 */
export function CanvasCard({ message }: { message: ActivityMessage }) {
  const { t } = useTranslation();
  const runtime = useGenerativeUIRuntime();
  useSurfacesVersion(runtime);
  const canvas = useContext(CanvasContext);
  const chat = useTurnoChatConfiguration();
  const threadId = chat?.threadId;
  const agentId = chat?.agentId;
  const content = message.content as {
    surfaceId: string;
    status?: string;
    operations?: unknown[];
  };
  useLayoutEffect(() => {
    if (!runtime || !threadId) return;
    readPartsApart(runtime.manager);
    runtime.manager.ingest(threadId, agentId, message.content as never);
  }, [runtime, threadId, agentId, message.content]);

  const surface =
    runtime && threadId
      ? runtime.manager.getSurface(threadId, content.surfaceId)
      : undefined;
  const newest = newestCanvasSurface(runtime, threadId);
  const replaced =
    newest !== undefined && newest.surfaceId !== content.surfaceId;
  const streaming = content.status === "streaming";
  const rejected = rejectedParts(surface).length;
  const title = surfaceTitle(content) ?? t("Analysis");

  const state: ReactNode = streaming ? (
    <span className="tool-line-running">{t("Drawing the page…")}</span>
  ) : replaced ? (
    t("Replaced by a newer answer in the canvas")
  ) : rejected > 0 ? (
    t("Page · part of it couldn't be shown")
  ) : canvas?.isOpen ? (
    t("Page · draft · open at the side")
  ) : (
    t("Page · draft")
  );

  // Figma Páginas 03, "Página entregue": the whole card opens the page; saving lives in its header.
  const inside = (
    <>
      <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-(--bg-muted) text-(--text-default)">
        <IconFileText aria-hidden className="size-4" />
      </span>
      <span className="min-w-0">
        <span
          className="block truncate font-medium text-(--text-strong) text-[13px] leading-4"
          title={title}
        >
          {title}
        </span>
        <span className="mt-px block truncate text-(--text-muted) text-[11.5px] leading-[14px]">
          {state}
        </span>
      </span>
    </>
  );
  const card =
    "my-2 flex min-h-11 w-fit max-w-full items-center gap-2.5 rounded-[10px] border border-(--border-default) bg-(--bg-surface) py-1.5 pr-3 pl-[7px] text-left";
  const marks = {
    "data-slot": "canvas-card",
    "data-state": streaming ? "streaming" : replaced ? "replaced" : "ready",
  };
  return canvas && !replaced ? (
    <button
      aria-label={t("Open {{name}}", { name: title })}
      className={cn(
        card,
        "outline-none transition-colors hover:bg-(--app-hover) focus-visible:ring-2 focus-visible:ring-(--border-focus)",
      )}
      onClick={canvas.open}
      type="button"
      {...marks}
    >
      {inside}
    </button>
  ) : (
    <div className={card} {...marks}>
      {inside}
    </div>
  );
}
