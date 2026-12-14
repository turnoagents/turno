import type { DeliveredFilePart } from "@openbot/shared/delivered-file";
import { IconSettings } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link, Navigate } from "@tanstack/react-router";
import { motion, useReducedMotion } from "motion/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import type { FaceState } from "@/components/agents/turno-face-art";
import { ConversationApprovals } from "@/components/approvals/inline-approval";
import { BotPausedBanner } from "@/components/bot-profile/pause-banner";
import { ChannelAvatar } from "@/components/channels/avatar";
import {
  CanvasContext,
  type CanvasControls,
} from "@/components/channels/canvas";
import {
  CanvasActions,
  CanvasTitle,
} from "@/components/channels/canvas-header";
import { CanvasPanel } from "@/components/channels/canvas-panel";
import { ChannelChat } from "@/components/channels/channel-chat";
import { ConversationHeaderEnd } from "@/components/channels/conversation-header-slot";
import {
  PanelBody,
  PanelTabs,
  useOfferedTabs,
} from "@/components/channels/conversation-panel";
import { surfaceToPageDocument } from "@/components/channels/drawn-answers";
import { ComputerChatControls } from "@/components/computer/computer-controls";
import { useAutoWatchScreen } from "@/components/computer/use-auto-watch-screen";
import { DeliveryWindowBanner } from "@/components/delivery/window-banner";
import { DeliveredFilePanel } from "@/components/files/delivered-file-panel";
import { HostFilePreview } from "@/components/files/host-file-preview";
import { DetailPanel } from "@/components/layout/detail-panel";
import { SidebarToggle } from "@/components/layout/sidebar-toggle";
import { SavePageDialog } from "@/components/pages/save-page-dialog";
import { Button } from "@/components/ui/button";
import { approvalInboxOptions } from "@/lib/approvals";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { useMarkOpenChannelRead } from "@/lib/channels/mark-read";
import {
  type PanelTab,
  panelTabSchema,
  rememberPanelTab,
  searchForTab,
  tabFromSearch,
} from "@/lib/channels/panel-tab";
import { type AgentChannel, channelQueryOptions } from "@/lib/channels/queries";
import { useUnreadAsked } from "@/lib/channels/unread-asked";
import {
  CANVAS_PANE_MAX,
  COMPUTER_PANE_DEFAULT,
  COMPUTER_PANE_MAX,
  COMPUTER_PANE_MIN,
  useComputerPaneWidth,
} from "@/lib/computers/pane-width";
import {
  onComputerViewRequest,
  type PanelView,
  takeRequestedView,
} from "@/lib/computers/panel-view";
import { useNoBotComputers } from "@/lib/deployment/queries";
import type { HostFileTarget } from "@/lib/files/host-file";
import { pageDetailQueryOptions } from "@/lib/pages";

const chatSearchSchema = z.object({
  settings: z.boolean().optional(),
  /** Opens the panel on the Bot's screen. Links that predate the tabs mean this. */
  watch: z.boolean().optional(),
  /** The tab the panel is open on. Absent with the panel closed. */
  panel: panelTabSchema.optional(),
  /**
   * A file a Bot delivered, open in the panel instead of a tab.
   *
   * IN THE URL FOR THE SAME REASON THE TAB IS: opening a file is a navigation that survives a
   * reload, can be linked to, and closes with Back. The card holds the file's name and size, which
   * makes the panel draw instantly; a panel opened cold has only this id and asks the server.
   */
  file: z.string().optional(),
  /** A message to scroll to and mark, from search. */
  message: z.string().optional(),
  /** Opens the side-by-side Canvas panel (#3117). */
  canvas: z.boolean().optional(),
  /** Opens a saved Live Page inside the Canvas panel (#774). */
  page: z.string().optional(),
  /** Opens a Collaborative Board inside the Canvas panel (#789). */
  board: z.string().optional(),
});

const EASE_OUT = [0.23, 1, 0.32, 1] as const;

const HEADING_ENTRANCE_SECONDS = 0.18;
const HEADING_ENTRANCE_OFFSET = "translateY(4px)";

export const Route = createFileRoute("/_authed/_app/channel/$channelId")({
  validateSearch: chatSearchSchema,
  component: RouteComponent,
});

function RouteComponent() {
  const { t } = useTranslation();
  const { channelId } = Route.useParams();
  const search = Route.useSearch();
  const currentUser = useQuery(currentUserQueryOptions());
  const computerPane = useComputerPaneWidth(currentUser.data?.id);
  const canvasPane = useComputerPaneWidth(currentUser.data?.id, "canvas");
  const channel = useQuery(channelQueryOptions(channelId));
  const inbox = useQuery(approvalInboxOptions());
  const navigate = Route.useNavigate();
  const prefersReducedMotion = useReducedMotion();
  /** Channel routing currently supports one coworker. */
  const agentId = channel.data?.agentIds[0];
  const noComputers = useNoBotComputers() === true;
  const offered = useOfferedTabs(agentId);
  const requested = tabFromSearch(search);
  const fileId = search.file;
  /**
   * What the card already told the panel about this file, so it draws at once.
   *
   * Kept in memory rather than in the URL: a name and a size are display facts, and a URL carrying
   * them would let anyone author a sentence in this app's voice. Opening a file cold draws the
   * skeleton and asks the server instead.
   */
  const [openFiles, setOpenFiles] = useState<DeliveredFilePart[]>([]);
  const openFile = fileId
    ? openFiles.find((file) => file.fileId === fileId)
    : undefined;
  /** The host file the person opened from the work block (#664); kept out of the URL. */
  const [openHostFile, setOpenHostFile] = useState<HostFileTarget | null>(null);
  const [saveDialog, setSaveDialog] = useState<{
    open: boolean;
    title: string;
    content: unknown;
  }>({ open: false, title: "", content: null });
  const canvasOpen =
    search.canvas === true || Boolean(search.page) || Boolean(search.board);
  // On a narrower window the page gives up width before it would cover the conversation.
  const roomForPage = window.innerWidth - 680;
  const pane = !canvasOpen
    ? computerPane
    : roomForPage < COMPUTER_PANE_DEFAULT
      ? canvasPane
      : { ...canvasPane, width: Math.min(canvasPane.width, roomForPage) };
  const savedPageId = search.page ?? null;
  const boardId = search.board ?? null;
  // A draft already kept as a page is moved into the project; an answer still drawn makes a new one.
  const openPage = useQuery({
    ...pageDetailQueryOptions(savedPageId ?? ""),
    enabled: savedPageId !== null,
  }).data;
  const draftPage = openPage?.status === "draft" ? openPage : undefined;
  const saveDocument = useMemo(
    () =>
      saveDialog.content
        ? surfaceToPageDocument(saveDialog.content)
        : (draftPage?.document ?? null),
    [saveDialog.content, draftPage],
  );
  const isOpen =
    canvasOpen ||
    openHostFile !== null ||
    fileId !== undefined ||
    (requested !== null && agentId !== undefined);
  const canvasControls: CanvasControls = {
    open: () => {
      setOpenHostFile(null);
      void navigate({
        search: (previous) => ({
          ...previous,
          ...searchForTab(null),
          file: undefined,
          canvas: true,
        }),
      });
    },
    isOpen: canvasOpen,
    openSavedPage: (pageId) => {
      setOpenHostFile(null);
      void navigate({
        search: (previous) => ({
          ...previous,
          ...searchForTab(null),
          file: undefined,
          canvas: true,
          page: pageId,
          board: undefined,
        }),
      });
    },
    openBoard: (nextBoardId) => {
      setOpenHostFile(null);
      void navigate({
        search: (previous) => ({
          ...previous,
          ...searchForTab(null),
          file: undefined,
          canvas: true,
          page: undefined,
          board: nextBoardId,
        }),
      });
    },
  };
  const rememberFile = (file: DeliveredFilePart) => {
    setOpenFiles((previous) =>
      previous.some((open) => open.fileId === file.fileId)
        ? previous
        : [...previous, file],
    );
  };
  const openFilePanel = (file: DeliveredFilePart) => {
    setOpenHostFile(null);
    rememberFile(file);
    if (agentId) rememberPanelTab("files");
    void navigate({
      search: (previous) => ({
        ...previous,
        ...searchForTab("files"),
        file: file.fileId,
      }),
    });
  };
  /** Back from one file to the conversation's files, still in the Files tab. */
  const closeFile = () => {
    void navigate({
      search: (previous) => ({
        ...previous,
        ...searchForTab("files"),
        file: undefined,
      }),
    });
  };
  /** The chip's x: drop that file, and open the last remaining one when it was on screen. */
  const closeOpenFile = (closedId: string) => {
    const index = openFiles.findIndex((file) => file.fileId === closedId);
    const remaining = openFiles.filter((file) => file.fileId !== closedId);
    setOpenFiles(remaining);
    if (fileId !== closedId) return;
    // The neighbour after the one closed, or the one before when it was the last.
    const next =
      remaining[Math.min(Math.max(index, 0), remaining.length - 1)] ??
      remaining.at(-1);
    void navigate({
      search: (previous) => ({
        ...previous,
        ...searchForTab("files"),
        file: next?.fileId,
      }),
    });
  };
  const openHostFilePanel = (file: HostFileTarget) => {
    setOpenHostFile(file);
  };
  /** A pending approval in this conversation is the person's turn, not the Bot's. */
  const waiting = (inbox.data?.requests ?? []).some(
    (request) =>
      request.status === "pending" &&
      request.action.threadId === channel.data?.threadId,
  );
  const busy = (channel.data?.work?.length ?? 0) > 0;
  /** A turn that just ended leaves a short "finished" face, which then goes back to rest. */
  const [settled, setSettled] = useState<FaceState>("idle");
  const [runState, setRunState] = useState<FaceState>("idle");
  const wasBusy = useRef(false);
  useEffect(() => {
    if (wasBusy.current && !busy) {
      wasBusy.current = busy;
      setSettled("done");
      const timer = setTimeout(() => setSettled("idle"), 2400);
      return () => clearTimeout(timer);
    }
    wasBusy.current = busy;
  }, [busy]);
  const faceState: FaceState =
    runState !== "idle"
      ? runState
      : waiting
        ? "waiting"
        : busy
          ? "working"
          : settled;
  /** A terminal the computer does not offer falls back to the screen rather than an error. */
  const tab: PanelTab = fileId
    ? "files"
    : requested === null
      ? "activity"
      : offered.includes(requested)
        ? requested
        : "browser";

  /*
   * A DELIBERATE "UNREAD" IS NOT UNDONE BY THE SCREEN THAT ASKED FOR IT (#474): the marking effect
   * stands off until the next message, which is when "unread" is true on its own terms again.
   */
  useMarkOpenChannelRead(channelId, {
    standAside: useUnreadAsked(channelId, channel.data?.lastMessageAt ?? null),
  });

  /**
   * Opens a tab, or closes the panel for null. A tab the person picks is what the panel opens on
   * next time; one the Bot opens (its browser starting) is not their pick, and closes back to what
   * was showing when the Bot is done.
   */
  const show = (next: PanelTab | null, byPerson = true) => {
    if (byPerson) {
      // Leaving the screen for something else dismisses the auto-open for the rest of this run.
      if (next !== "browser" && isOpen && tab === "browser")
        autoWatch.dismiss();
      if (next) rememberPanelTab(next);
    }
    return navigate({
      search: (previous) => ({
        ...previous,
        ...searchForTab(next),
        // A file is a detail of the Files tab; any other tab leaves it.
        file: next === "files" ? previous.file : undefined,
      }),
    });
  };

  // Browser activity switches the panel to the screen once per run unless this run was dismissed.
  const before = useRef<PanelTab | null>(null);
  const autoWatch = useAutoWatchScreen({
    botId: agentId,
    watching: isOpen && tab === "browser",
    busy: isOpen && tab === "agent",
    open: () => {
      before.current = isOpen ? tab : null;
      void show("browser", false);
    },
    close: () => {
      const back = before.current;
      before.current = null;
      void show(back, false);
    },
  });

  // A command in the chat clicked opens the panel on that view of the computer.
  const latestShow = useRef(show);
  latestShow.current = show;
  useEffect(() => {
    if (!agentId) return;
    const tabOf = (view: PanelView): PanelTab =>
      view === "terminal" ? "terminal" : view === "files" ? "files" : "browser";
    const asked = takeRequestedView(agentId);
    if (asked) void latestShow.current(tabOf(asked));
    return onComputerViewRequest((request) => {
      if (request.computerId !== agentId) return;
      takeRequestedView(agentId);
      void latestShow.current(tabOf(request.view));
    });
  }, [agentId]);

  const closePanel = () => {
    setOpenFiles([]);
    setOpenHostFile(null);
    void navigate({
      search: (previous) => ({
        ...previous,
        ...searchForTab(null),
        file: undefined,
        canvas: undefined,
        page: undefined,
        board: undefined,
      }),
    });
  };

  return (
    <CanvasContext.Provider value={canvasControls}>
      <DetailPanel
        onClose={closePanel}
        open={isOpen}
        detailWidth={pane.width}
        maxDetailWidth={canvasOpen ? CANVAS_PANE_MAX : COMPUTER_PANE_MAX}
        minDetailWidth={COMPUTER_PANE_MIN}
        onDetailWidthChange={pane.setWidth}
        resizeLabel={t("Resize panel")}
        hideHeaderOnMobile={
          fileId !== undefined && !openHostFile && !canvasOpen
        }
        title={
          canvasOpen && channel.data ? (
            <CanvasTitle
              isBoard={boardId !== null}
              savedPageId={savedPageId}
              threadId={channel.data.threadId}
            />
          ) : openHostFile || agentId === undefined ? undefined : (
            <PanelTabs onTab={(next) => show(next)} tab={tab} tabs={offered} />
          )
        }
        actions={
          canvasOpen && boardId === null && channel.data ? (
            <CanvasActions
              onSave={(content, title) =>
                setSaveDialog({ open: true, title, content })
              }
              savedPageId={savedPageId}
              threadId={channel.data.threadId}
            />
          ) : undefined
        }
        detailScroll={!savedPageId}
        waiting={
          canvasOpen || openHostFile || fileId ? null : channel.data ? (
            <ConversationApprovals threadId={channel.data.threadId} />
          ) : null
        }
        detail={
          canvasOpen && channel.data ? (
            <CanvasPanel
              agentId={agentId}
              boardId={boardId}
              onOpenPage={(pageId) => canvasControls.openSavedPage?.(pageId)}
              savedPageId={savedPageId}
              threadId={channel.data.threadId}
            />
          ) : openHostFile ? (
            <div className="px-4 pb-6">
              <HostFilePreview
                file={openHostFile}
                key={`${openHostFile.botId}:${openHostFile.grantId}:${openHostFile.path}`}
              />
            </div>
          ) : fileId ? (
            <motion.section
              animate={{ opacity: 1, y: 0 }}
              aria-label={t("Files")}
              className="min-h-full"
              initial={{ opacity: 0, y: prefersReducedMotion ? 0 : 4 }}
              key={fileId}
              transition={{
                duration: prefersReducedMotion ? 0 : 0.18,
                ease: EASE_OUT,
              }}
            >
              <DeliveredFilePanel
                channelId={channelId}
                fileId={fileId}
                known={openFile}
                onBack={closeFile}
                onCloseFile={closeOpenFile}
                onLoaded={rememberFile}
                onOpenFile={openFilePanel}
                openFiles={openFiles}
              />
            </motion.section>
          ) : agentId === undefined ? null : (
            <PanelBody
              agentId={agentId}
              channelId={channelId}
              name={channel.data?.name}
              onOpenFile={openFilePanel}
              tab={tab}
              threadId={channel.data?.threadId}
            />
          )
        }
      >
        <div className="flex flex-col">
          <div
            className="min-h-12 border-b border-border sticky top-0 flex flex-row flex-wrap items-center justify-between px-3 py-2 gap-2"
            data-slot="conversation-header"
          >
            {/* Keyed on the displayed name so cold channel loads animate the resolved name, not the id. */}
            <div className="flex min-w-0 items-center gap-1.5">
              <SidebarToggle />
              <motion.div
                animate={{ opacity: 1 }}
                className="shrink-0"
                initial={{ opacity: 0 }}
                key={`avatar:${channel.data?.name ?? channelId}`}
                transition={{
                  duration: HEADING_ENTRANCE_SECONDS,
                  ease: EASE_OUT,
                }}
              >
                <ChannelAvatar
                  participantIds={channel.data?.agentIds ?? []}
                  size={24}
                  state={faceState}
                />
              </motion.div>
              <motion.span
                animate={
                  prefersReducedMotion
                    ? { opacity: 1 }
                    : { opacity: 1, transform: "translateY(0px)" }
                }
                className="min-w-0 text-sm tracking-tight truncate"
                initial={
                  prefersReducedMotion
                    ? { opacity: 0 }
                    : { opacity: 0, transform: HEADING_ENTRANCE_OFFSET }
                }
                key={`name:${channel.data?.name ?? channelId}`}
                transition={{
                  duration: HEADING_ENTRANCE_SECONDS,
                  ease: EASE_OUT,
                }}
              >
                {channel.data?.name ?? t("Conversation")}
              </motion.span>
            </div>
            {/*
             * THE RIGHT END MAY SHRINK (#151). Without `min-w-0` a flex item is as wide as its
             * contents, so the model's own button could not give way on a phone and the bar ran past
             * the edge instead. The buttons inside stay `shrink-0`; only the model is allowed to.
             */}
            <div className="flex min-w-0 shrink flex-row items-center gap-1.5">
              <ComputerChatControls
                computerId={agentId}
                noComputers={noComputers}
                open={isOpen && tab === "browser"}
                onOpenChange={(open) => show(open ? "browser" : null)}
              />
              <Button
                aria-label={t("This conversation's agent")}
                aria-pressed={isOpen && tab === "agent"}
                className={
                  isOpen && tab === "agent" ? "bg-foreground/5" : undefined
                }
                disabled={agentId === undefined}
                onClick={() => show(isOpen && tab === "agent" ? null : "agent")}
                variant="ghost"
                size="icon"
              >
                <IconSettings className="size-4.5" />
              </Button>
              {/* The model, last: the bar's right end (CEO, 13/11). The chat draws it here. */}
              <ConversationHeaderEnd />
            </div>
          </div>
        </div>
        {channel.data?.delivery ? (
          <DeliveryWindowBanner delivery={channel.data.delivery} />
        ) : null}
        {agentId && channel.data?.agentIds.length === 1 ? (
          <BotPausedBanner agentId={agentId} />
        ) : null}
        <ChannelBody
          channel={channel.data}
          focusMessageId={search.message}
          hasError={Boolean(channel.error)}
          isPending={channel.isPending}
          onFaceState={setRunState}
          onOpenFile={openFilePanel}
          onOpenHostFile={openHostFilePanel}
        />
      </DetailPanel>
      <SavePageDialog
        agentId={agentId}
        defaultProjectId={channel.data?.projectId}
        defaultTitle={saveDialog.title}
        document={saveDocument}
        draftId={draftPage?.id}
        onOpenChange={(open) => setSaveDialog((prev) => ({ ...prev, open }))}
        onSaved={(pageId) => canvasControls.openSavedPage?.(pageId)}
        open={saveDialog.open}
      />
    </CanvasContext.Provider>
  );
}

/**
 * A channel with exactly one coworker is its CopilotKit chat. One with several is a group, which
 * redirects to its shared transcript at `/group/$channelId`.
 */
function ChannelBody({
  channel,
  focusMessageId,
  isPending,
  hasError,
  onFaceState,
  onOpenFile,
  onOpenHostFile,
}: {
  channel: AgentChannel | undefined;
  /** A message from a search result, to scroll to and mark. */
  focusMessageId?: string;
  isPending: boolean;
  hasError: boolean;
  onFaceState: (state: FaceState) => void;
  /** Opens the panel on a file the Bot delivered. */
  onOpenFile: (file: DeliveredFilePart) => void;
  /** Opens the person's preview of a host file from the work block (#664). */
  onOpenHostFile: (file: HostFileTarget) => void;
}) {
  const { t } = useTranslation();
  // Nothing while the channel loads: a placeholder inside a local round-trip is a flicker.
  if (isPending) return null;
  if (hasError || !channel) {
    /*
     * A CONVERSATION THAT IS NOT THERE IS NOT A PAGE TO RELOAD (#376, D22). The old sentence said
     * "reload the page", which never helped: the conversation had been deleted or was never this
     * person's. It says what is true and offers the way back.
     */
    return (
      <div
        className="mx-auto flex min-h-[50dvh] max-w-sm flex-col items-center justify-center gap-3 px-6 text-center"
        data-testid="conversation-unavailable"
        role="alert"
      >
        <p className="font-medium">{t("This conversation isn't available")}</p>
        <p className="text-muted-foreground text-sm">
          {t("It may have been deleted, or it isn't yours.")}
        </p>
        <Button render={<Link to="/" />} size="sm" variant="outline">
          {t("Go to the start")}
        </Button>
      </div>
    );
  }

  const runtimeAgentId =
    channel.agentIds.length === 1 ? channel.agentIds[0] : undefined;
  // Two or more Bots is a group conversation, with its own shared transcript. Every link to a
  // channel lands here, so this is the one redirect they all need.
  if (!runtimeAgentId) {
    return (
      <Navigate
        params={{ channelId: channel.id }}
        replace
        to="/group/$channelId"
      />
    );
  }

  // Remount on channel changes so CopilotKit agent/thread state cannot leak between channels.
  return (
    <ChannelChat
      channel={channel}
      focusMessageId={focusMessageId}
      key={channel.id}
      onOpenFile={onOpenFile}
      onOpenHostFile={onOpenHostFile}
      onFaceState={onFaceState}
      runtimeAgentId={runtimeAgentId}
    />
  );
}
