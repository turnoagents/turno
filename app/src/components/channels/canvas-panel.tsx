// Ported and adapted from CopilotKit/OpenBot #3117, commit a1e6dc660dacabd20fe886c6b320e39049b8e6cc (MIT).
import { IconAlertTriangle } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { lazy, Suspense } from "react";
import { useTranslation } from "react-i18next";
import { PageBody } from "@/components/pages/page-body";

/*
 * React Flow and Yjs are the board's weight, and a conversation without a board should never pay
 * for them: the panel is split out and only fetched when `boardId` is set.
 */
const BoardPanel = lazy(async () => {
  const module = await import("@/components/boards/board-panel");
  return { default: module.BoardPanel };
});

import { LoadError, LoadingRows } from "@/components/ui/load-state";
import { pageDetailQueryOptions } from "@/lib/pages";
import {
  GenerativeUISurface,
  useGenerativeUIRuntime,
} from "@/lib/turno-chat/generative-ui-native";
import {
  CANVAS_DESCRIPTION,
  CANVAS_TARGET,
  newestCanvasSurface,
  rejectedParts,
  useSurfacesVersion,
} from "./canvas";

/**
 * What the canvas holds: either a saved Live Page (`pageId`) or the conversation's newest canvas
 * answer, drawn as it streams with `SurfaceView`, and what of it couldn't be shown.
 */
export function CanvasPanel({
  threadId,
  savedPageId,
  boardId,
  agentId,
  onOpenPage,
}: {
  threadId: string;
  savedPageId?: string | null;
  boardId?: string | null;
  agentId?: string;
  onOpenPage?: (pageId: string) => void;
}) {
  const { t } = useTranslation();
  const runtime = useGenerativeUIRuntime();
  useSurfacesVersion(runtime);

  if (boardId) {
    return (
      <div
        className="flex h-full min-h-[540px] flex-col bg-background"
        data-slot="canvas"
        data-state="board"
      >
        <Suspense
          fallback={
            <div className="grid h-full place-items-center text-muted-foreground text-sm">
              {t("Loading board…")}
            </div>
          }
        >
          <BoardPanel
            boardId={boardId}
            compact
            onOpenPageInCanvas={onOpenPage}
          />
        </Suspense>
      </div>
    );
  }

  if (savedPageId) return <SavedPage agentId={agentId} pageId={savedPageId} />;

  const surface = newestCanvasSurface(runtime, threadId);
  const rejected = rejectedParts(surface);

  return (
    <div
      className="flex min-h-full flex-col gap-4 bg-(--bg-canvas) px-4 py-5 sm:px-10 sm:py-8"
      data-slot="canvas"
      data-state={surface?.status === "streaming" ? "streaming" : "ready"}
    >
      {surface ? (
        <GenerativeUISurface
          autoScroll={false}
          className="flex min-w-0 flex-col"
          description={CANVAS_DESCRIPTION}
          id={CANVAS_TARGET}
        />
      ) : (
        <p className="py-8 text-center text-muted-foreground text-sm">
          {t(
            "Nothing in the canvas yet. When an agent draws an analysis, it opens here.",
          )}
        </p>
      )}
      {rejected.length > 0 ? <CouldNotShow reasons={rejected} /> : null}
    </div>
  );
}

/** A page already kept as data, beside the conversation; its header is the panel's. */
function SavedPage({ pageId, agentId }: { pageId: string; agentId?: string }) {
  const { t } = useTranslation();
  const detail = useQuery(pageDetailQueryOptions(pageId));
  return (
    <div
      className="flex h-full min-h-0 flex-col bg-(--bg-canvas)"
      data-slot="canvas"
      data-state="saved-page"
    >
      {detail.isPending ? (
        <LoadingRows className="px-10 pt-8 max-sm:px-4" rows={5} />
      ) : detail.data ? (
        <PageBody agentId={agentId} key={pageId} page={detail.data} />
      ) : (
        <div className="p-6">
          <LoadError
            message={t("Couldn't load this page.")}
            onRetry={() => void detail.refetch()}
            retrying={detail.isFetching}
          />
        </div>
      )}
    </div>
  );
}

/** One line that part of the answer is missing, with the reasons one press away. */
function CouldNotShow({ reasons }: { reasons: readonly { reason: string }[] }) {
  const { t } = useTranslation();
  return (
    <div
      className="flex items-start gap-2 rounded-lg border border-border border-dashed p-3 text-muted-foreground text-sm"
      data-slot="canvas-rejected"
      role="note"
    >
      <IconAlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />
      <div className="min-w-0 flex-1">
        <p>
          {reasons.length === 1
            ? t(
                "One part of this answer couldn't be shown. The agent is told what went wrong and can fix it.",
              )
            : t(
                "{{count}} parts of this answer couldn't be shown. The agent is told what went wrong and can fix them.",
                { count: reasons.length },
              )}
        </p>
        <details className="mt-1 text-xs">
          <summary className="cursor-pointer select-none">
            {t("Details")}
          </summary>
          <ul className="mt-1 list-disc space-y-0.5 pl-4 break-words">
            {reasons.map((each, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: the list is rebuilt whole, in order.
              <li key={index}>{each.reason}</li>
            ))}
          </ul>
        </details>
      </div>
    </div>
  );
}
