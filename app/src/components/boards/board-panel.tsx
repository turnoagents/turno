import type { BoardDocument } from "@openbot/shared/boards";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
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
import { useNavCollapse } from "@/components/frame/nav-collapse";
import { usePageAuthors } from "@/components/pages/page-history";
import { VersionRows } from "@/components/pages/version-rows";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { LazyBlockErrorBoundary } from "@/components/ui/lazy-block-error-boundary";
import { LoadError, LoadingRows } from "@/components/ui/load-state";
import { toast } from "@/components/ui/toast";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { useBoardCollab } from "@/lib/boards/collab";
import {
  addBoardCommentMutationOptions,
  askBoardAgent,
  BoardApiError,
  boardDetailQueryOptions,
  boardFlowStatsQueryOptions,
  boardListQueryOptions,
  boardVersionsQueryOptions,
  resolveBoardCommentMutationOptions,
  restoreBoardVersionMutationOptions,
  runBoardFlowStep,
  saveBoardMutationOptions,
  stopBoardAgentRun,
} from "@/lib/boards/queries";
import { pageListQueryOptions } from "@/lib/pages";
import { boardVersionTitle, versionAuthor } from "@/lib/pages/present";
import {
  projectDetailQueryOptions,
  projectFilesQueryOptions,
} from "@/lib/projects/queries";
import { runRoutineNowMutationOptions } from "@/lib/routines/mutations";
import { routinesQueryOptions } from "@/lib/routines/queries";
import { modelName } from "@/lib/routines/row";
import { whenLabel } from "@/lib/when-label";
import { queryClient } from "@/query-client";
import type { BoardLiveCatalog } from "./board-canvas";

const LazyBoardCanvas = lazy(() =>
  import("./board-canvas").then((mod) => ({ default: mod.BoardCanvas })),
);

/**
 * Connected Collaborative Board container usable both fullscreen (`/projects/:projectId/boards/:boardId`)
 * and inside the conversation side Canvas panel (`?board=<boardId>`).
 */
export function BoardPanel({
  boardId,
  compact = false,
  withTrail = false,
  onOpenPageInCanvas,
}: {
  boardId: string;
  compact?: boolean;
  /** Fullscreen page: the bar reads "Projeto / Quadros / <quadro> ˅" (Figma Quadros). */
  withTrail?: boolean;
  onOpenPageInCanvas?: (pageId: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const authors = usePageAuthors();
  const navigate = useNavigate();
  const boardQuery = useQuery(boardDetailQueryOptions(boardId));
  const versionsQuery = useQuery(boardVersionsQueryOptions(boardId));
  const saveMutation = useMutation(
    saveBoardMutationOptions(queryClient, boardId),
  );
  const restoreMutation = useMutation(
    restoreBoardVersionMutationOptions(queryClient, boardId),
  );
  const commentMutation = useMutation(
    addBoardCommentMutationOptions(queryClient, boardId),
  );
  const resolveMutation = useMutation(
    resolveBoardCommentMutationOptions(queryClient, boardId),
  );
  const hasFlow = Boolean(
    boardQuery.data?.document.nodes.some((node) => node.kind === "trigger"),
  );
  const flowStats = useQuery({
    ...boardFlowStatsQueryOptions(boardId),
    enabled: hasFlow,
    refetchInterval: 30_000,
  });
  const runRoutineMutation = useMutation(
    runRoutineNowMutationOptions(queryClient),
  );

  const projectId = boardQuery.data?.projectId ?? "";
  const agentsQuery = useQuery(agentListQueryOptions());
  const projectQuery = useQuery({
    ...projectDetailQueryOptions(projectId),
    enabled: Boolean(projectId),
  });
  const me = useQuery(currentUserQueryOptions());
  const nav = useNavCollapse();
  const boardsQuery = useQuery({
    ...boardListQueryOptions(projectId),
    enabled: withTrail && Boolean(projectId),
  });
  const pagesQuery = useQuery(pageListQueryOptions(projectId || undefined));
  const routinesQuery = useQuery(routinesQueryOptions());
  const filesQuery = useQuery({
    ...projectFilesQueryOptions(projectId),
    enabled: Boolean(projectId),
  });

  const [localDoc, setLocalDoc] = useState<BoardDocument | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (boardQuery.data) {
      setLocalDoc(boardQuery.data.document);
    }
  }, [boardQuery.data]);

  const handleRemoteDocument = useCallback((doc: BoardDocument) => {
    setLocalDoc(doc);
  }, []);

  const collab = useBoardCollab({
    boardId,
    enabled: Boolean(boardQuery.data),
    onRemoteDocument: handleRemoteDocument,
  });

  const handleChangeDocument = useCallback(
    (next: BoardDocument, reason?: string) => {
      setLocalDoc(next);
      collab.pushDocument(next);

      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      /*
       * The REST version and the live room's version can be a beat apart: a save made here bumps
       * the row before the room's snapshot message reaches this tab. The row is the source of
       * truth for `expectedVersion`, so take the newer of the two instead of letting a stale
       * `liveVersion` turn the next edit into a 409.
       */
      const expectedVersion = Math.max(
        collab.liveVersion ?? 0,
        boardQuery.data?.currentVersion ?? 0,
        1,
      );
      saveTimerRef.current = setTimeout(() => {
        saveMutation.mutate(
          {
            expectedVersion,
            document: next,
            reason,
          },
          {
            onError: (err) => {
              if (err instanceof BoardApiError && err.status === 409) {
                toast.add({
                  title: t(
                    "Board updated elsewhere; reloading latest version.",
                  ),
                  type: "warning",
                });
                void boardQuery.refetch();
              } else {
                toast.add({ title: err.message, type: "error" });
              }
            },
          },
        );
      }, 650);
    },
    [boardQuery, collab, saveMutation, t],
  );

  useEffect(() => {
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    };
  }, []);

  const liveCatalog: BoardLiveCatalog = useMemo(
    () => ({
      agents: (agentsQuery.data ?? []).map((a) => ({
        id: a.id,
        name: a.name,
        status: t("Active"),
        subtitle: a.title ?? undefined,
        avatarSeed: a.avatarSeed,
        avatarImageUrl: a.avatarImageUrl,
        model: a.model?.model ? modelName(a.model.model) : undefined,
      })),
      tasks: [],
      pages: (pagesQuery.data ?? []).map((p) => ({
        id: p.id,
        name: p.title,
        status: `v${p.currentVersion}`,
      })),
      routines: (routinesQuery.data?.routines ?? []).map((r) => ({
        id: r.id,
        name: r.title || r.instruction.slice(0, 48),
        status: r.enabled ? t("Active") : t("Paused"),
        subtitle: r.cron,
      })),
      files: (filesQuery.data?.files ?? []).map((f) => ({
        id: f.id,
        name: f.name,
        status: f.channelName,
      })),
    }),
    [
      agentsQuery.data,
      filesQuery.data?.files,
      pagesQuery.data,
      routinesQuery.data?.routines,
      t,
    ],
  );

  // "Expandir" hides the sidebar for this board only: leaving the board gives it back.
  const [expanded, setExpanded] = useState(false);
  const setNavCollapsed = nav?.setCollapsed;
  useEffect(() => {
    if (!expanded || !setNavCollapsed) return;
    setNavCollapsed(true);
    return () => setNavCollapsed(false);
  }, [expanded, setNavCollapsed]);

  const fail = (error: unknown, fallback: string) =>
    toast.add({
      title: error instanceof Error && error.message ? error.message : fallback,
      type: "error",
    });

  if (boardQuery.isPending) {
    return <LoadingRows className="p-6" rows={4} />;
  }

  if (boardQuery.error || !boardQuery.data) {
    return (
      <div className="p-6">
        <LoadError
          message={t("Couldn't load this board.")}
          onRetry={() => void boardQuery.refetch()}
          retrying={boardQuery.isFetching}
        />
      </div>
    );
  }

  const board = boardQuery.data;
  const activeDocument = localDoc ?? board.document;
  const projectAgents = (projectQuery.data?.agents ?? []).map((agent) => ({
    id: agent.id,
    name: agent.name,
    title: agent.title,
    avatarSeed: agent.avatarSeed,
    avatarImageUrl: agent.avatarImageUrl,
  }));
  const displayVersion = collab.liveVersion ?? board.currentVersion;

  return (
    <>
      <LazyBlockErrorBoundary
        className="m-6 min-h-[240px]"
        message={t("Couldn't load this board.")}
      >
        <Suspense
          fallback={
            <div className="flex h-full min-h-[360px] items-center justify-center text-muted-foreground text-sm">
              {t("Loading board…")}
            </div>
          }
        >
          <LazyBoardCanvas
            agentHighlight={collab.agentHighlight}
            compact={compact}
            document={activeDocument}
            liveActions={{
              onOpenAgent: (agentId) => {
                void navigate({
                  to: "/agents",
                  search: { agent: agentId } as never,
                });
              },
              onOpenTask: () => {
                void navigate({ to: "/tasks/board" });
              },
              onOpenPage: (pageId) => {
                if (onOpenPageInCanvas) onOpenPageInCanvas(pageId);
              },
              onRunRoutine: (routineId) => {
                runRoutineMutation.mutate(routineId, {
                  onSuccess: () =>
                    toast.add({
                      title: t("Routine run requested."),
                    }),
                  onError: (err) =>
                    toast.add({ title: err.message, type: "error" }),
                });
              },
              onOpenFile: (fileId) => {
                window.open(
                  `/api/attachments/${encodeURIComponent(fileId)}`,
                  "_blank",
                  "noopener,noreferrer",
                );
              },
            }}
            liveCatalog={liveCatalog}
            onChangeDocument={handleChangeDocument}
            onCursorMove={(cursor) => collab.sendCursor(cursor)}
            onOpenHistory={() => setHistoryOpen(true)}
            trail={
              withTrail && projectId
                ? {
                    projectName: projectQuery.data?.name ?? t("Project"),
                    onOpenProject: () =>
                      void navigate({
                        to: "/projects/$projectId",
                        params: { projectId },
                      }),
                    onOpenBoards: () =>
                      void navigate({
                        to: "/projects/$projectId",
                        params: { projectId },
                        search: { tab: "boards" } as never,
                      }),
                    boardId,
                    boards: (boardsQuery.data ?? []).map((item) => ({
                      id: item.id,
                      title: item.title,
                    })),
                    onSwitchBoard: (nextId) =>
                      void navigate({
                        to: "/projects/$projectId/boards/$boardId",
                        params: { projectId, boardId: nextId },
                      }),
                  }
                : undefined
            }
            agents={projectAgents}
            comments={board.comments}
            expanded={expanded}
            flowStats={flowStats.data ?? null}
            liveRun={collab.agentRun}
            me={
              me.data
                ? {
                    id: me.data.id,
                    name: me.data.name || me.data.email || t("You"),
                  }
                : undefined
            }
            onAskAgent={async ({ instruction, agentId, nodeIds }) => {
              try {
                const { run } = await askBoardAgent(boardId, {
                  instruction,
                  agentId,
                  ...(nodeIds.length > 0 ? { selection: { nodeIds } } : {}),
                });
                return run;
              } catch (error) {
                fail(error, t("Couldn't send the request."));
                return null;
              }
            }}
            onResolveComments={async (commentIds) => {
              try {
                for (const commentId of commentIds)
                  await resolveMutation.mutateAsync({
                    commentId,
                    resolved: true,
                  });
              } catch (error) {
                fail(error, t("Couldn't resolve this conversation."));
              }
            }}
            onRunStep={async (nodeId) => {
              try {
                const { result } = await runBoardFlowStep(boardId, nodeId);
                toast.add({ title: result.summary });
              } catch (error) {
                fail(error, t("Couldn't run this step."));
              }
              await queryClient.invalidateQueries({
                queryKey: ["boards", "flow", boardId],
              });
            }}
            onStopAgent={async (runId) => {
              try {
                return (await stopBoardAgentRun(boardId, runId)).run;
              } catch (error) {
                fail(error, t("Couldn't stop the agent."));
                return null;
              }
            }}
            onSubmitComment={async (input) => {
              try {
                const saved = await commentMutation.mutateAsync(input);
                if (saved.agentFailed)
                  toast.add({
                    title: t(
                      "Your comment is saved, but the agent couldn't answer.",
                    ),
                    type: "warning",
                  });
              } catch (error) {
                // A refused answer still leaves the comment on the note.
                void boardQuery.refetch();
                fail(error, t("Couldn't send the comment."));
              }
            }}
            onToggleExpanded={
              withTrail && nav ? () => setExpanded((now) => !now) : undefined
            }
            participants={collab.participants}
            title={board.title}
            version={displayVersion}
          />
        </Suspense>
      </LazyBlockErrorBoundary>

      <Dialog onOpenChange={setHistoryOpen} open={historyOpen}>
        <DialogContent className="sm:max-w-[440px]">
          <DialogHeader>
            <DialogTitle>{t("Board history")}</DialogTitle>
          </DialogHeader>
          <DialogBody className="mt-3 max-h-[60vh] space-y-2 overflow-y-auto">
            {versionsQuery.isPending ? (
              <LoadingRows className="px-0" rows={3} />
            ) : versionsQuery.error ? (
              <LoadError
                message={t("Couldn't load versions.")}
                onRetry={() => void versionsQuery.refetch()}
                retrying={versionsQuery.isFetching}
              />
            ) : (versionsQuery.data ?? []).length === 0 ? (
              <p className="text-muted-foreground text-sm">
                {t("No versions yet.")}
              </p>
            ) : (
              <ul>
                <VersionRows
                  onRestore={(version) =>
                    restoreMutation.mutate(version, {
                      onSuccess: () => {
                        toast.add({
                          title: t("Restored version v{{version}}", {
                            version,
                          }),
                        });
                        setHistoryOpen(false);
                      },
                      onError: (err) => {
                        toast.add({
                          title:
                            err instanceof Error
                              ? err.message
                              : t("Couldn't restore version."),
                          type: "error",
                        });
                      },
                    })
                  }
                  restoring={restoreMutation.isPending}
                  rows={(versionsQuery.data ?? []).map((v, index, all) => ({
                    id: v.id,
                    version: v.version,
                    current: v.version === displayVersion,
                    title: boardVersionTitle(
                      (key, values) => t(key, values ?? {}),
                      v,
                      all[index + 1],
                    ),
                    details: [
                      versionAuthor(
                        (key, values) => t(key, values ?? {}),
                        {
                          source: v.authorKind === "agent" ? "agent" : "person",
                          actorId: v.authorId,
                        },
                        authors,
                      ),
                      whenLabel(v.createdAt, i18n.language),
                    ].join(" · "),
                  }))}
                />
              </ul>
            )}
          </DialogBody>
        </DialogContent>
      </Dialog>
    </>
  );
}
