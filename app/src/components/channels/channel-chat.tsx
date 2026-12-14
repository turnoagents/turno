import { EventType, type Message } from "@ag-ui/core";
import {
  type Attachment,
  CopilotChatConfigurationProvider,
  UseAgentUpdate,
  useAgent,
  useCopilotKit,
} from "@copilotkit/react-core/v2";
import type { DeliveredFilePart } from "@openbot/shared/delivered-file";
import { isInternalMessageId } from "@openbot/shared/handoff-markers";
import {
  type AssistantMessagePhase,
  messagePhaseSignal,
  withMessagePhases,
} from "@openbot/shared/interim-progress";
import { finishCheckSignal } from "@openbot/shared/run-notices";
import { IconX } from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import type { FaceState } from "@/components/agents/turno-face-art";
import {
  askedSinceLastMessage,
  conversationQuestion,
  QuestionNotice,
  shownAnswer,
} from "@/components/approvals/question-notice";
import { CanvasContext, CanvasHost } from "@/components/channels/canvas";
import {
  askRunOrHostApproval,
  authoredComponents,
  CARRY_ON,
  type ChannelActivitySignature,
  channelHistoryNotice,
  composerIsBusy,
  composerStoppable,
  conversationOfThread,
  FILE_RETRY_DELAYS_MS,
  HISTORY_BEFORE_SEND_MS,
  historyIsLoading,
  isCutOffNotice,
  JOIN_DEADLINE_MS,
  JOIN_LIVENESS_MS,
  LAG_RETRY_DELAYS_MS,
  NEWS_RETRY_DELAYS_MS,
  NOT_SENT,
  quoteOf,
  rosterSaysWorking,
  SEND_WITHOUT_RUNTIME_AFTER_MS,
  STOP_FAILED,
  sameActivity,
  takeQuote,
  VOICE_WAIT_MS,
} from "@/components/channels/channel-chat-helpers";
import {
  deliveredFileIds,
  describeAttachments,
  holdsWhole,
  lastConversationalMessage,
  mergeStoredMessages,
  READ_BACK_DELAYS_MS,
  restoreDroppedHead,
  restorePersonLines,
  toMessageContent,
} from "@/components/channels/channel-history-merge";
import { ChannelWorkRows } from "@/components/channels/channel-work";
import {
  type ComposerDraft,
  toAgentOptions,
} from "@/components/channels/composer";
import { StillWorkingError } from "@/components/channels/composer/queue";
import { ConversationIntro } from "@/components/channels/conversation-intro";
import { ConversationModelMenu } from "@/components/channels/conversation-model-menu";
import { ConversationView } from "@/components/channels/conversation-view";
import { MainRunsBar } from "@/components/channels/main-runs-bar";
import { ProgressRow } from "@/components/channels/progress-row";
import { RunStatusRow } from "@/components/channels/run-status";
import {
  seedMessage,
  takeFirstMessage,
  transcriptMessages,
} from "@/components/channels/transcript-messages";
import {
  ApprovalWaitNotice,
  useChannelApprovals,
} from "@/components/channels/use-channel-approvals";
import { useChannelReactions } from "@/components/channels/use-channel-reactions";
import { useChannelRemoteOutbox } from "@/components/channels/use-channel-remote-outbox";
import { useChannelVoice } from "@/components/channels/use-channel-voice";
import { VoiceCallWidget } from "@/components/channels/voice-call-widget";
import { HandoffResumeNotice } from "@/components/computer/handoff-resume-notice";
import { RemoteOutboxTray } from "@/components/remote/outbox-tray";
import { RoutineFailureNotice } from "@/components/routines/routine-failure-notice";
import { StarterSuggestions } from "@/components/starter-tour/starter-suggestions";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import i18n from "@/i18n";
import { useConversationTimeline } from "@/lib/activity/timeline";
import { updateAgentRoutingMutationOptions } from "@/lib/agents/mutations";
import { agentListQueryOptions, agentQueryOptions } from "@/lib/agents/queries";
import {
  approvalInboxOptions,
  carryingOnAfterApproval,
  leftAnswers,
  pendingApprovalForThread,
} from "@/lib/approvals";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import {
  setBotPausedMutationOptions,
  stopHandoffMutationOptions,
} from "@/lib/bot-lifecycle/mutations";
import { botLifecycleQueryOptions } from "@/lib/bot-lifecycle/queries";
import {
  recordChannelActivityMutationOptions,
  setChannelBusy,
} from "@/lib/channels/mutations";
import { noteOwnBusy } from "@/lib/channels/own-busy";
import {
  type AgentChannel,
  type ChannelSummary,
  channelKeys,
  channelQueryOptions,
  conversationWorkNow,
} from "@/lib/channels/queries";
import { withQuote } from "@/lib/channels/quote";
import { runReply } from "@/lib/channels/run-reply";
import { turnDidWork } from "@/lib/channels/turn-did-work";
import {
  forgetTurnStart,
  rememberTurnStart,
  restoredTurnStart,
} from "@/lib/channels/turn-start";
import {
  onTurnFinishedAway,
  onTurnsAwayChanged,
  runStartedAway,
  turnFinishedAway,
  turnsGoingAway,
  turnsLeftRunning,
  turnsNoLongerAway,
} from "@/lib/channels/turns-finished-away";
import { isTurnWorking } from "@/lib/channels/working";
import { useConversationActivity } from "@/lib/computers/activity";
import { channelAgentId, useActiveBot } from "@/lib/copilot/active-bot";
import {
  observeApprovalAgent,
  whileObserved,
} from "@/lib/copilot/approval-context";
import { approvalWaitEvent, approvalWaitOf } from "@/lib/copilot/approval-wait";
import { offerItsOwnTools } from "@/lib/copilot/bot-offer";
import { isBrokenStream, STREAM_BROKE } from "@/lib/copilot/broken-stream";
import { noteRunStarted, noteToolCallStarted } from "@/lib/copilot/call-runs";
import {
  endsOnStep,
  followCarriedRun,
  followServerTurn,
  isLiveTurnWork,
  isTurnWork,
  serverCarriesTurn,
  stopCarriedTurn,
  turnAnswered,
  waitsOnPerson,
} from "@/lib/copilot/carried-turn";
import { ConversationProvider } from "@/lib/copilot/conversation";
import {
  carriesOwnWords,
  takeBackAttemptLine,
  withFollowingPreview,
} from "@/lib/copilot/follow-preview";
import { HermesApproval } from "@/lib/copilot/hermes-approval";
import {
  type HermesRunStatus,
  useHermesRunStatus,
  visibleHermesRunStatus,
  visibleTurnFailure,
} from "@/lib/copilot/hermes-run-status";
import { afterMs, joinWithin } from "@/lib/copilot/join-thread";
import { letGoHere } from "@/lib/copilot/let-go";
import {
  forgetSettled,
  holdLiveWindow,
  onSettled,
  settledCount,
  settleOlderPage,
  withSettled,
} from "@/lib/copilot/live-window";
import {
  isModelRefusalCode,
  providerRefusal,
  proxyRefusal,
  refetchCatalogueAfter,
  refusalTracker,
} from "@/lib/copilot/provider-refusal";
import {
  askRunGoing,
  type QuietEnding,
  quietRunPeriod,
  RUN_ENDED_UNHEARD,
  RUN_UNREACHABLE,
  SILENT_AFTER_ASKS,
  startedRunId,
  watchQuietRun,
} from "@/lib/copilot/quiet-run";
import {
  repairUnansweredToolCalls,
  unansweredToolCalls,
  withStoredAnswers,
} from "@/lib/copilot/repair-history";
import { rebuildsReplayedMessages } from "@/lib/copilot/replay-rebuilds";
import { uniqueCallIds } from "@/lib/copilot/reused-call-ids";
import { accountSwitchNotice } from "@/lib/copilot/run-fallback-notice";
import { holdPartOfHistory } from "@/lib/copilot/run-parts";
import {
  releaseServerOwnedInterrupts,
  serverOwnedInterrupt,
} from "@/lib/copilot/server-owned-interrupts";
import {
  billingFailureIsShown,
  followLastRun,
  isModelMissing,
  laterRunFailure,
  offersCarryOn,
  STOPPED_WITHOUT_REASON,
  stoppedReason,
} from "@/lib/copilot/stopped-turn";
import {
  streamUnderLease,
  trackStreamUnderLease,
  useStreamLeaseRegain,
} from "@/lib/copilot/stream-lease";
import {
  HISTORY_READ_CEILING_MS,
  RECENT_MESSAGES_PAGES,
  readOpeningThread,
  readRecentPages,
  readShare,
  readThreadMessages,
  type StoredThread,
  THREAD_MESSAGES_PAGE_SIZE,
  withCurrentA2uiVersions,
} from "@/lib/copilot/thread-messages";
import {
  type CachedTranscript,
  peekCachedTranscript,
  readCachedTranscript,
  saveCachedTranscript,
  transcriptForCache,
} from "@/lib/copilot/transcript-cache";
import { useFollowTurn } from "@/lib/copilot/use-follow-turn";
import { handWaitingCallsOver } from "@/lib/copilot/waiting-calls";
import {
  type DeploymentCapabilities,
  deploymentKeys,
} from "@/lib/deployment/queries";
import type { HostFileTarget } from "@/lib/files/host-file";
import type { LearningEvent } from "@/lib/learning/events";
import { useLearningEvents } from "@/lib/learning/use-learning-events";
import {
  conversationShownPick,
  type ModelPick,
  optionFor,
} from "@/lib/models/effort";
import { modelCatalogueQueryOptions, modelKeys } from "@/lib/models/queries";
import { useConversationModel } from "@/lib/models/run-model";
import { useSkillCommandsState } from "@/lib/plugins/skill-commands";
import { shouldAnswer } from "@/lib/reactions";
import {
  readRemoteTranscript,
  saveRemoteTranscript,
} from "@/lib/remote/offline-cache";
import {
  getRemoteOfflineScope,
  isRemoteComputerAsleep,
  isRemoteOnline,
} from "@/lib/remote/session";
import { messageText, withVoiceContext } from "@/lib/voice/agent-bridge";
import {
  cachedVoiceArchive,
  loadVoiceArchive,
  voiceArchiveContext,
  voiceContextFailureNotice,
  withVoiceChats,
} from "@/lib/voice/archive";
import { queryClient } from "@/query-client";
import { newId } from "../../lib/new-id";

const EMPTY_LEARNING_EVENTS: readonly LearningEvent[] = [];

export {
  channelHistoryNotice,
  composerIsBusy,
  composerStoppable,
  historyIsLoading,
  mergeStoredMessages,
  NEWS_RETRY_DELAYS_MS,
  quoteOf,
  restoreDroppedHead,
  restorePersonLines,
  takeQuote,
  toMessageContent,
  turnAnswered,
  VOICE_WAIT_MS,
};

export function ChannelChat({
  channel,
  focusMessageId,
  runtimeAgentId,
  onFaceState,
  onOpenFile,
  onOpenHostFile,
}: {
  channel: AgentChannel;
  /** A message from a search result, to scroll to and mark. */
  focusMessageId?: string;
  runtimeAgentId: string;
  /** The conversation's state, for the face in the screen's header. */
  onFaceState?: (state: FaceState) => void;
  /** Opens the panel on a file the Bot delivered in this conversation. */
  onOpenFile?: (file: DeliveredFilePart) => void;
  /** Opens the person's preview of a host file from the work block (#664). */
  onOpenHostFile?: (file: HostFileTarget) => void;
}) {
  // The core attaches the frontend tool registry; direct agent runs do not.
  const { copilotkit } = useCopilotKit();
  // Another page needed the stream slot: this page joins again when it comes forward (#699).
  const leaseRegain = useStreamLeaseRegain();
  // The "+" in the model picker's account column leads to where an account is added.
  const navigate = useNavigate();
  // Mentions are scoped to the channel's permitted agents.
  const { data: agentProfiles } = useQuery(agentListQueryOptions());
  const botProfile = agentProfiles?.find(
    (profile) => profile.id === runtimeAgentId,
  );
  /*
   * A CLAUDE PLAN RUNS THE WHOLE AGENT (#365). Its models are in the picker, but the server runs a
   * plan through the official CLI per Bot, never through one conversation's route (and refuses a
   * conversation pick of one). So that pick is saved on the agent, the same PATCH its own screen
   * makes, and the person is told it changed the agent.
   */
  const agentRouting = useMutation(
    updateAgentRoutingMutationOptions(useQueryClient()),
  );
  /*
   * THE PICKER SHOWS THE MODEL THE RUN WILL USE (#370, #544 r3): the conversation's pick, else the
   * agent's own model for any provider, else the catalogue default. It is read from the agent's own
   * record: the list of agents does not carry each Bot's model.
   */
  const agentDetail = useQuery(agentQueryOptions(runtimeAgentId));
  const chooseModel = (pick: ModelPick) => {
    /*
     * THE REFUSAL WAS ABOUT THE MODEL THAT JUST LOST ITS PLACE (#720). A model or key refusal is
     * answered by choosing another model, so the notice about the old one goes with the pick.
     * Only a provider refusal: a cut-off turn keeps its Carry on across a pick.
     */
    if (isModelRefusalCode(runErrorCode)) {
      setRunError(null);
      setRunErrorCode(null);
      setRunErrorAccounts(false);
      setRunErrorWait(null);
      setRunErrorStarted(false);
      turnFailure.current = null;
    }
    const option = models.data?.models.find(
      (model) =>
        model.id === pick.model &&
        (!pick.accountId || model.account?.id === pick.accountId),
    );
    if (option?.provider !== "claude-code") {
      /*
       * THE PICK IS THE AGENT'S, FOR ANY ACCOUNT THAT MAY EDIT IT (#458).
       *
       * The picker's own words are "Escolher um muda o modelo deste agente", and people read it that
       * way: they choose a model once and expect every conversation with that agent to use it. This
       * used to save on the conversation alone, so leaving the chat and coming back — which opens a
       * new conversation — showed the catalogue default again, and the choice looked forgotten.
       * Saving on the agent is the same `PATCH` a Claude plan already made, and the server's `choose`
       * reads the agent before any conversation, so a new conversation inherits it. The conversation
       * keeps the pick too: an existing channel with its own choice is an explicit override.
       *
       * ONLY SOMEBODY WHO MAY EDIT THIS AGENT WRITES TO IT. The route refuses with 403 for anybody
       * else — a person on a shared server whose Bot belongs to another owner, and the deployment's
       * own Bot — and the toast read "Não deu para trocar o modelo deste agente" after every pick,
       * although the conversation had saved correctly. `canManage` is the server's own authorization
       * fact (`owner or administrator`), the same rule the route applies, so the two cannot disagree.
       * Without it the pick is the conversation's alone, which is what the picker's text says.
       */
      const mayEditAgent = agentDetail.data?.canManage === true;
      if (option && mayEditAgent) {
        agentRouting.mutate(
          {
            agentId: runtimeAgentId,
            model: {
              provider: option.provider ?? models.data?.provider ?? "",
              model: pick.model,
              accountId: pick.accountId ?? option.account?.id ?? null,
              effort: pick.effort,
            },
          },
          {
            onError: () =>
              toast.add({
                title: i18n.t("Couldn't change this agent's model."),
                type: "error",
              }),
          },
        );
      }
      runModel.choose(pick);
      return;
    }
    agentRouting.mutate(
      {
        agentId: runtimeAgentId,
        model: {
          provider: "claude-code",
          model: pick.model,
          accountId: pick.accountId ?? option.account?.id ?? null,
          effort: pick.effort,
        },
      },
      {
        // No success toast: the switch already shows in the picker (#399). Only a failure speaks.
        onError: () =>
          toast.add({
            title: i18n.t("Couldn't switch this agent to your Claude plan."),
            type: "error",
          }),
      },
    );
  };
  const localAgentId = channelAgentId(channel.id);
  const { agent, isReady } = useAgent({
    agentId: localAgentId,
    runtimeAgentId,
    threadId: channel.threadId,
    updates: [
      UseAgentUpdate.OnMessagesChanged,
      UseAgentUpdate.OnRunStatusChanged,
    ],
  });
  /*
   * A REPLY A JOIN REPLAYS ONTO A COPY THE STORE ALREADY PUT HERE IS REBUILT, NOT APPENDED TO.
   * `replay-rebuilds.ts` has why this lives on the agent rather than in the order of the reads and
   * joins: a stored answer read before a replay used to be drawn twice in one bubble.
   */
  useEffect(() => rebuildsReplayedMessages(agent), [agent]);
  /** The Hermes bridge's own run status for this conversation, when it reports one. */
  const hermesRunStatus = useHermesRunStatus(agent);
  /**
   * A stop the person pressed, before the bridge's own cancelled status can arrive: an abort closes
   * the browser's stream, so the terminal status may never be read here. The row says Cancelled at
   * once, and the abort's own failure line is kept out of the transcript; both clear on the next
   * send or the next running status.
   */
  const [stoppedByPerson, setStoppedByPerson] = useState(false);
  const stoppedByPersonRef = useRef(false);
  /**
   * The turns this screen stopped, by the id the server named them with (#454). A Stop with no id
   * to match falls back to `stoppedByPerson` above, which is the rule a boolean server leaves.
   */
  const [stoppedTurns, setStoppedTurns] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  /** The turn this screen opened the busy announcement with, so its end names the same turn. */
  const busyTurnId = useRef<string | null>(null);
  const hermesRunStatusRef = useRef<HermesRunStatus | null>(null);
  hermesRunStatusRef.current = hermesRunStatus;
  useEffect(() => {
    if (hermesRunStatus === "running") {
      stoppedByPersonRef.current = false;
      setStoppedByPerson(false);
    }
  }, [hermesRunStatus]);
  /*
   * FOR THE AGENT'S TURNS, NOT THE SCREEN'S. A turn goes on after the person leaves this
   * conversation, and a step a rule asks about is still sent to the gate with this conversation,
   * which needs the run's input captured. Leaving lets the observer go, and it stops once the last
   * turn started here (`whileObserved`, below) is over. It used to stop on leaving, and a run that
   * started after that went to the gate under the previous run's id.
   *
   * And the agent is given its own Bot's offer as it is made, so its runs, here or after the person
   * has left, are offered this Bot's tools and never the screen's (`bot-offer.ts`).
   */
  const queries = useQueryClient();
  useEffect(() => {
    offerItsOwnTools(agent, runtimeAgentId, queries);
    uniqueCallIds(agent);
    return observeApprovalAgent(agent);
  }, [agent, runtimeAgentId, queries]);

  /**
   * First-message seed from the compose screen. It is taken once per mount and retained until the
   * agent has its own messages because joining a fresh thread can temporarily empty the agent.
   */
  const [first] = useState(() => {
    const pending = takeFirstMessage(channel.id);
    return pending
      ? {
          attachments: pending.attachments ?? [],
          seed: seedMessage(pending.text, newId()),
        }
      : null;
  });
  const seed = first?.seed ?? null;

  const {
    replyTo,
    setReplyTo,
    replyToMessage,
    markedMessageId,
    handleMarkUnread,
    reactions,
    onReact,
    actionsPending,
    answerReaction,
    decidingReaction,
  } = useChannelReactions({
    channelId: channel.id,
    threadId: channel.threadId,
    lastMessageAt: channel.lastMessageAt,
  });

  /** Cleared by the send-on-mount effect without restarting it. */
  const seedRef = useRef(first);

  /** Promise gate for ordering every send after any in-flight thread join (#299). */
  const openJoinGate = useRef<() => void>(() => {});
  const joinGate = useRef<Promise<void> | null>(null);
  if (joinGate.current === null) {
    joinGate.current = new Promise<void>((resolve) => {
      openJoinGate.current = resolve;
    });
  }
  const armJoinGate = useCallback(() => {
    const previous = openJoinGate.current;
    joinGate.current = new Promise<void>((resolve) => {
      openJoinGate.current = resolve;
    });
    previous();
  }, []);
  const releaseJoinGate = useCallback(() => {
    openJoinGate.current();
  }, []);
  const waitForJoinGate = useCallback(async () => {
    while (joinGate.current) {
      const currentGate = joinGate.current;
      await currentGate;
      if (joinGate.current === currentGate) break;
    }
  }, []);

  /**
   * Opened once the join has replayed the thread, or given up, and before history is read. Every
   * read of the store waits for it; see `pull` below.
   */
  const openJoined = useRef<() => void>(() => {});
  const joinedGate = useRef<Promise<void> | null>(null);
  if (joinedGate.current === null) {
    joinedGate.current = new Promise<void>((resolve) => {
      openJoined.current = resolve;
    });
  }
  const joinedPromise = joinedGate.current;

  /**
   * Opened when the mount history read has finished (or there was none). The initial activity pull
   * waits for it, so opening the send gate at the join does not start a second read beside it.
   */
  const openHistoryGate = useRef<() => void>(() => {});
  const historyGate = useRef<Promise<void> | null>(null);
  if (historyGate.current === null) {
    historyGate.current = new Promise<void>((resolve) => {
      openHistoryGate.current = resolve;
    });
  }
  const historyGatePromise = historyGate.current;

  /** Promise gate so messages typed before runtime readiness wait instead of being discarded. */
  const openReadyGate = useRef<() => void>(() => {});
  const readyGate = useRef<Promise<void> | null>(null);
  if (readyGate.current === null) {
    readyGate.current = new Promise<void>((resolve) => {
      openReadyGate.current = resolve;
    });
  }
  const readyGatePromise = readyGate.current;
  const isReadyRef = useRef(isReady);
  isReadyRef.current = isReady;

  /*
   * THE AGENT IS READ WHEN IT IS USED, NEVER CAPTURED BEFORE A WAIT. `useAgent` hands back a
   * provisional agent until the proxied one is registered, and a different object afterwards. The
   * stale one still runs and still reaches the thread, so the answer is stored and shows up on the
   * next reload while the rendered agent sits empty. `say` waits, so it spans that swap.
   */
  const agentRef = useRef(agent);
  agentRef.current = agent;
  /* Authoritative once this screen unmounts, where `setTurnsInFlight` becomes a no-op. */
  const turnsRef = useRef(0);
  const stopEpoch = useRef(0);
  /* The read below, for a turn that ends without the roster saying so: see `carryingOn`. */
  const pullHistoryRef = useRef<
    | ((asked?: {
        opening?: boolean;
        expectNewFile?: boolean;
      }) => Promise<void>)
    | null
  >(null);
  const sayRef = useRef<
    (
      text: string,
      attachments?: Attachment[],
      sent?: Message,
      quoted?: { messageId: string; text: string },
      options?: {
        messageId?: string;
        onAccepted?: () => void;
        reuseLastUserMessage?: boolean;
      },
    ) => Promise<string>
  >(async () => "");
  /** The user message this tab just added; the history merge places older rows before it. */
  const sentMessageId = useRef<string | null>(null);
  /**
   * The reads of this conversation's history that share one request while it is on its way: the
   * opening's, the one after a slow join and the refreshes (`HISTORY_READ_CEILING_MS`).
   */
  const [historyShare] = useState(readShare);
  /**
   * The opening's own read, taken before the join so a long history builds while the thread
   * replays. The refresh after the join waits for THIS answer instead of asking again, which would
   * have the store build the same history a second time.
   */
  const openingRead = useRef<Promise<StoredThread> | null>(null);
  /*
   * THE OPENING READ STARTS WITH THE CONVERSATION, NOT WITH THE AGENT (#610 r2).
   *
   * The runtime agent is a slower request than the channel itself (~580 ms on the real app), and
   * the history used to wait for it: the page sat on a skeleton while a request that does not need
   * the agent had not even begun. It needs only the thread id and the agent id in the URL, both in
   * the channel the person clicked; starting it here lets it run beside the agent, and the join
   * still waits for it before merging (`pull`), so the order that kept a reply from doubling is
   * untouched.
   */
  useEffect(() => {
    if (seed !== null || openingRead.current) return;
    openingRead.current ??= readOpeningThread(
      channel.threadId,
      runtimeAgentId,
      {
        share: historyShare,
        deadlineMs: HISTORY_READ_CEILING_MS,
        limit: THREAD_MESSAGES_PAGE_SIZE,
      },
    );
  }, [channel.threadId, runtimeAgentId, historyShare, seed]);

  const currentUser = useQuery(currentUserQueryOptions());
  const {
    remoteAsleep,
    remoteScope,
    remoteOutbox,
    remoteOutboxError,
    enqueueWhileAsleep,
    editRemoteOutbox,
    removeRemoteOutbox,
    retryRemoteOutbox,
  } = useChannelRemoteOutbox(channel.id, queries);
  /** The last lines the browser kept, painted until the server's page is in the agent (#610 r2). */
  const [cachedTranscript, setCachedTranscript] =
    useState<CachedTranscript | null>(() =>
      seed === null
        ? peekCachedTranscript(channel.threadId, currentUser.data?.id ?? "")
        : null,
    );
  const [historyApplied, setHistoryApplied] = useState(false);
  /** The person sent from this screen since the conversation opened: the preview steps aside. */
  const [sentHere, setSentHere] = useState(false);
  /*
   * Paint the cached tail at once, then let the server replace it. `fresh` keeps a late cache read
   * from putting stale lines over an answer that already arrived; the cache is written from every
   * ready page, so it is the same transcript a moment old.
   */
  useEffect(() => {
    const userId = currentUser.data?.id ?? "";
    setCachedTranscript(
      seed === null ? peekCachedTranscript(channel.threadId, userId) : null,
    );
    setHistoryApplied(false);
    setSentHere(false);
    if (seed !== null) return;
    let cancelled = false;
    let fresh = false;
    void readCachedTranscript(channel.threadId, userId).then((cached) => {
      if (!cancelled && !fresh && cached) setCachedTranscript(cached);
    });
    if (remoteScope) {
      void readRemoteTranscript(remoteScope, channel.id).then((remote) => {
        if (!cancelled && !fresh && remote) {
          setCachedTranscript(transcriptForCache(remote.messages, {}));
          if (isRemoteComputerAsleep()) {
            setRestoring(false);
          }
        }
      });
    }
    const opening = openingRead.current;
    if (opening)
      void opening.then((stored) => {
        if (cancelled || stored.availability !== "ready") return;
        fresh = true;
        setCachedTranscript(
          transcriptForCache(stored.messages, stored.messageTimes ?? {}),
        );
        void saveCachedTranscript(
          channel.threadId,
          userId,
          stored.messages,
          stored.messageTimes ?? {},
        );
        if (remoteScope && isRemoteOnline()) {
          void saveRemoteTranscript(
            remoteScope,
            channel.id,
            channel.threadId,
            stored.messages,
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [channel.id, channel.threadId, currentUser.data?.id, remoteScope, seed]);
  /**
   * History has been asked for and has not arrived. True for a channel opened from the roster, where
   * an empty transcript is also a real answer; false for one started from the compose screen, which
   * already has the message that started it.
   */
  const [restoring, setRestoring] = useState(seed === null);
  const {
    voiceArchive,
    voiceContextNotice,
    setVoiceContextNotice,
    voiceWaitedOut,
    call,
    voiceCallProp,
  } = useChannelVoice({
    channelId: channel.id,
    active: channel.active,
    restoring,
    seeded: seed !== null,
    agentRef,
    turnsRef,
    stopEpochRef: stopEpoch,
    sayRef,
  });
  const {
    approvalWait,
    setApprovalWait,
    carryingOn,
    question,
    waitingQuestion,
    answer,
    answerTo,
    readingAnswer,
    reviewApproval,
  } = useChannelApprovals({
    channelId: channel.id,
    threadId: channel.threadId,
    agent,
    agentRef,
    turnsRef,
    sayRef,
    pullHistoryRef,
  });
  /**
   * The join is replaying the thread's history, and has not found a turn still going in it.
   *
   * `connectAgent` holds `agent.isRunning` true for the whole replay whether or not anything is
   * running, so a Stop drawn from it showed for as long as a conversation took to load, with no run
   * for it to reach. Cleared when the join turns out to carry the Bot's answer (`onAnswering`), which
   * is a run Stop does reach, and when the join is over.
   *
   * Ported from CopilotKit/OpenBot, #1535 (MIT); see NOTICE and LICENSE-MIT-COPILOTKIT.
   */
  const [replaying, setReplaying] = useState(false);
  /**
   * How many stored turns this app could not read.
   *
   * Held rather than derived, because the transcript is the running agent's once history is handed
   * over: `agent.messages` is what was restored, and what was dropped on the way in is not
   * recoverable from it.
   */
  const [unreadable, setUnreadable] = useState(0);
  const [messageTimes, setMessageTimes] = useState<
    Readonly<Record<string, string>>
  >({});
  const [historyAvailability, setHistoryAvailability] = useState<
    "ready" | "unavailable"
  >("ready");
  const [historyReadFailed, setHistoryReadFailed] = useState(false);
  /**
   * Every try at reading what's new failed, with the history on screen: said over the bottom of the
   * view with Try again (`newsRetry`), never as earlier messages lost. See `pull`.
   */
  const [newerReadFailed, setNewerReadFailed] = useState(false);
  const newsRetry = useRef<(() => void) | null>(null);
  /** The person pressed the notice's retry; the button says so and stays disabled until it ends. */
  const [historyRetrying, setHistoryRetrying] = useState(false);
  const [historyRetryFailed, setHistoryRetryFailed] = useState(false);
  /**
   * The oldest message loaded, when older ones remain on the server (#610). Null means the opening
   * page reached the beginning. Kept on a ref as well, because two reads can land in one commit.
   */
  const [earlierCursor, setEarlierCursor] = useState<string | null>(null);
  const earlierCursorRef = useRef<string | null>(null);
  /**
   * This screen, as the one holding part of the conversation's history (CopilotKit/OpenBot #3080):
   * while older messages remain on the server, its runs carry only the newest page and name the
   * first message, so the server puts the stored history back in front (see `run-parts.ts`).
   */
  const [historyHolder] = useState(() => ({}));
  useEffect(() => {
    holdPartOfHistory(channel.threadId, earlierCursor !== null, historyHolder);
    return () => holdPartOfHistory(channel.threadId, false, historyHolder);
  }, [channel.threadId, earlierCursor, historyHolder]);
  useEffect(
    () =>
      holdLiveWindow(agent, {
        allowed: () =>
          queries.getQueryData<DeploymentCapabilities>(
            deploymentKeys.capabilities(),
          )?.runHistoryByReference === true,
        threadId: channel.threadId,
        agentId: runtimeAgentId,
      }),
    [agent, channel.threadId, queries, runtimeAgentId],
  );
  // The steps settled off the agent are let go once this screen closes.
  useEffect(() => () => forgetSettled(channel.threadId), [channel.threadId]);
  /**
   * The run the opening's page was cut from (#670): every "carregar anteriores" page is read from
   * it, so a run ending between pages cannot lose the cursor.
   */
  const earlierSnapshotRef = useRef<number | null>(null);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const loadingEarlierRef = useRef(false);
  const [earlierError, setEarlierError] = useState(false);
  /**
   * Why the last run ended without an answer, drawn under the transcript.
   *
   * Set by a turn of this mount that fails, and on joining the thread when the history it replays
   * ends in a failed run (`followLastRun`), so the failure is still there after a reload. Cleared by
   * the next turn.
   */
  const [runError, setRunError] = useState<string | null>(null);
  /** The notice belongs to a turn the server accepted, so it can offer Carry on (#707). */
  const [runErrorStarted, setRunErrorStarted] = useState(false);
  const [runErrorCode, setRunErrorCode] = useState<string | null>(null);
  const [runErrorAccounts, setRunErrorAccounts] = useState(false);
  /** Which model and account answered after a billing switch (#558), shown under the turn. */
  const [runNotice, setRunNotice] = useState<string | null>(null);
  /**
   * The run's one finish check is in flight (#608 r2). A message sent in this window is the person
   * moving on: it ends the check instead of waiting behind an answer nobody asked for any more.
   */
  const [finishChecking, setFinishChecking] = useState(false);

  // The conversation the agent waits on for an approval, when the run was refused for that reason.
  const [runErrorWait, setRunErrorWait] = useState<{
    channelId: string;
    name: string;
  } | null>(null);
  // Mount reads and Bot refreshes share one ordering: only the newest read owns the notice.
  const historyReadVersion = useRef(0);
  useEffect(() => {
    if (isReady) openReadyGate.current();
  }, [isReady]);

  /**
   * A SNAPSHOT THAT DROPS THE PERSON'S LINE IS PUT BACK AT ONCE (#720 r4; see `restorePersonLines`).
   * The runtime applies a join's replay over `agent.messages` itself, so this watches the list the
   * screen draws and repairs the one thing the replay can lose while the turn is this screen's own.
   */
  const keptTranscript = useRef<readonly Message[] | null>(null);
  const keptAt = useRef(0);
  /** Person rows this screen removed on purpose (a send that never left), never to be put back. */
  const takenBackLines = useRef(new Set<string>());
  /*
   * The ids in order are the row signal: a snapshot can replace the list with one of the same
   * length (two older rows out, two newer rows in), which a length alone never sees.
   */
  const rowSignature = agent.messages.map((message) => message.id).join("\n");
  // biome-ignore lint/correctness/useExhaustiveDependencies: `useAgent` mutates in place; the ids are the row signal.
  useLayoutEffect(() => {
    const messages = agent.messages;
    const kept = keptTranscript.current;
    // A minute covers a join replay and a turn; older rows are the store's to bring back.
    const fresh = kept !== null && Date.now() - keptAt.current <= 60_000;
    if (fresh && kept !== null) {
      const head = restoreDroppedHead(messages, kept, takenBackLines.current);
      // Only a list whose Bot turn is there: a screen emptied on purpose is not repaired.
      const withLines =
        head.at(-1)?.role === "assistant"
          ? restorePersonLines(head, kept, takenBackLines.current)
          : head;
      if (withLines !== messages) {
        agent.setMessages(withLines as Message[]);
        return;
      }
    }
    const person = messages.some(
      (message) => message.role === "user" && !isInternalMessageId(message.id),
    );
    if (person) {
      keptTranscript.current = [...messages];
      keptAt.current = Date.now();
    }
  }, [agent, rowSignature]);
  // Join the gateway socket, restore durable history, then release the first-message gate.
  useEffect(() => {
    // The lease epoch is read here so coming forward joins again when this page had no stream (#699).
    void leaseRegain;
    if (!isReady) return;
    let current = true;
    /*
     * A conversation created from the compose screen has a seed and a thread with nothing in it:
     * there is no replay and no history to restore. Joining it would make the first message wait
     * for a round trip that can only return the seed it already holds. Open both gates and let the
     * seed run; the run endpoint is the stream.
     */
    if (seed !== null) {
      openJoined.current();
      releaseJoinGate();
      openHistoryGate.current();
      return () => {
        current = false;
      };
    }
    // Re-arm the join gate so sends wait for re-joins (e.g. leaseRegain) too (#299).
    armJoinGate();
    // Before the connect: it is handed the subscribers the agent has when it starts.
    const lastRun = followLastRun(agent);
    setReplaying(true); /*
     * THE OPENING'S HISTORY IS ASKED FOR NOW, not after the join. A long history takes the store
     * seconds to build; started here it builds while the thread replays, and the refresh after the
     * join joins this same request (`HISTORY_READ_CEILING_MS`).
     */
    openingRead.current ??= readOpeningThread(
      channel.threadId,
      runtimeAgentId,
      {
        share: historyShare,
        deadlineMs: HISTORY_READ_CEILING_MS,
        limit: THREAD_MESSAGES_PAGE_SIZE,
      },
    );

    void (async () => {
      let joined: "connected" | "deadline" | "gave up" = "deadline";
      // Ended at the deadline with a run the replay had open and none going on the server.
      let replayOpenButOver = false;
      // How a kept join's turn was found to have ended, and how to stop watching it.
      let keptEnded: QuietEnding | null = null;
      let stopKept = () => {};
      try {
        /*
         * A JOIN THAT WENT SILENT IS JOINED AGAIN (#585). The service that carries a run's events
         * can stop sending them without closing the join: the runtime says the run is going, and
         * nothing more arrives. The quiet watch ends `silent` and the thread is joined again, which
         * replays what this screen missed and streams the rest in, while the run still works.
         */
        for (let silent = true; silent; ) {
          silent = false;
          keptEnded = null;
          stopKept = () => {};
          // Bounded, and finished when it returns; `join-thread.ts` has why that matters.
          joined = await joinWithin({
            // A turn too: restoring a thread can run the calls it left unanswered.
            connect: whileObserved(agent, () =>
              streamUnderLease(agent, () => copilotkit.connectAgent({ agent })),
            ),
            deadline: afterMs(JOIN_DEADLINE_MS),
            detach: () => agent.detachActiveRun(),
            /*
             * A Bot still answering keeps the join, which streams the rest of its reply in. Heard from
             * the replay, or from the roster when the replay is slower than the deadline: a step of
             * 20 lookups replays its calls and the answers so far, and ended at the deadline, the 9
             * still running never reached this screen, the composer sent the next message at once,
             * and it went out saying those 9 had been interrupted. The gateway ends the join itself
             * once the thread's run is over, so a roster that is late to clear cannot hold it open.
             */
            answering: () => lastRun.running() || rosterSaysWorking(channel.id),
            /*
             * A turn the replay has carried is being heard. One only the roster knows of is checked
             * with the runtime, which is asked the way a quiet run is: when it cannot answer, nothing
             * is coming down this join, and keeping it kept the conversation shut for good.
             *
             * Ported from CopilotKit/OpenBot, #2782 (MIT); see NOTICE and LICENSE-MIT-COPILOTKIT.
             *
             * A RUN THE REPLAY HAS OPEN MAY BE HISTORY STILL ON ITS WAY. In a long turn the deadline
             * can arrive while the gateway is part way through one of its old runs; the join then
             * took it for the Bot still answering, took the stored copy off the screen, and went on
             * replaying the rest for minutes, AG-UI copying the whole thread at every event. The
             * server is asked even then: with no run going, the join ends at the deadline and the
             * history read takes its place.
             */
            reachable: async () => {
              const replayOpen = lastRun.running();
              const answer = await askRunOrHostApproval(
                runtimeAgentId,
                channel.threadId,
                { answerMs: JOIN_LIVENESS_MS },
              );
              if (
                replayOpen &&
                answer.outcome === "over" &&
                !rosterSaysWorking(channel.id)
              ) {
                replayOpenButOver = true;
                return false;
              }
              return replayOpen || answer.outcome !== "unreachable";
            },
            onAnswering: () => {
              if (current) {
                setRestoring(false);
                setReplaying(false);
              }
            },
            /*
             * A turn kept for is watched as a turn sent from here is: gone quiet, the runtime is asked
             * whether the conversation still has a run, and a run that is over, or a runtime that can't
             * say, ends the join with a notice. A run still going that this join cannot hear ends it
             * `silent`, and the loop above joins the thread again. See `keptUntil`.
             */
            keptUntil: () => {
              let quiet: ReturnType<typeof watchQuietRun> | null = null;
              const watch = watchQuietRun({
                ask: async () => {
                  const answer = await askRunOrHostApproval(
                    runtimeAgentId,
                    channel.threadId,
                  );
                  setApprovalWait(answer.waiting);
                  // A native approval is a live turn waiting on the person, not a stream gone
                  // missing: the ask is not taken as silence.
                  if (answer.waiting) quiet?.heard();
                  return answer.outcome;
                },
                quietMs: quietRunPeriod.ms,
                silentAfter: SILENT_AFTER_ASKS,
              });
              quiet = watch;
              const hearing = agent.subscribe({
                onEvent: ({ event }) => {
                  if (approvalWaitEvent(event) === "clear")
                    setApprovalWait(null);
                  if (
                    event.type === "RUN_FINISHED" ||
                    event.type === "RUN_ERROR"
                  )
                    quiet?.rest();
                  else quiet?.heard();
                },
              });
              stopKept = () => {
                watch.stop();
                hearing.unsubscribe();
              };
              return watch.over.then((outcome) => {
                keptEnded = outcome;
                hearing.unsubscribe();
              });
            },
          });
          stopKept();
          if (keptEnded === "silent") silent = true;
        }
      } catch {
        /*
         * A join that throws is a join that is over. It must not take the gate with it: everything
         * typed afterwards waits on that gate, so a throw here would silence the conversation
         * rather than degrade it. History is restored below either way.
         */
      } finally {
        stopKept();
        lastRun.stop();
        if (current) setReplaying(false);
        openJoined.current();
        /*
         * An existing conversation still waits for the history read below before it sends (Atlas,
         * #275 A10): the run's context is the browser's `input.messages` (server copilot.ts), so a
         * message sent ahead of the stored rows would reach the model without them. Only a brand-new
         * conversation (a seed) skips the wait, since it has no history to miss.
         */
      }
      /*
       * A JOIN ENDED WITH A RUN THE REPLAY HAD OPEN AND NONE GOING ON THE SERVER: HISTORY, OR A RUN
       * THAT WILL NEVER END. The stored history tells them apart: where its turn has its answer, the
       * replay was only part way through the thread's past. Where it has none, the run stopped under
       * its server and it is said so exactly as a join kept for it says once its quiet watch finds
       * it over.
       */
      if (replayOpenButOver && keptEnded === null) {
        const stored = openingRead.current ? await openingRead.current : null;
        if (!stored) keptEnded = "over" as QuietEnding;
        else if (
          stored.availability !== "ready" ||
          !turnAnswered(stored.messages)
        )
          keptEnded = "over" as QuietEnding;
      }
      // The turn the join was kept for had ended without a word reaching here: say so.
      if (
        keptEnded !== null &&
        keptEnded !== "silent" &&
        current &&
        turnsRef.current === 0
      ) {
        setRestoring(false);
        setRunError(
          i18n.t(keptEnded === "over" ? RUN_ENDED_UNHEARD : RUN_UNREACHABLE),
        );
        setRunErrorStarted(true);
        setRunErrorCode(null);
        setRunErrorAccounts(false);
      }
      /*
       * The last run failed, so say so again, as the turn did when it failed. Only from a replay
       * that finished: one ended at the deadline may stop short of the run that answered. Not over
       * a turn already waiting to go, which clears it the moment it starts.
       */
      const failed = joined === "connected" ? lastRun.failure() : null;
      if (failed !== null && current && turnsRef.current === 0) {
        setRunError((shown) => shown ?? failed);
        setRunErrorStarted(true);
        setRunErrorCode(lastRun.code());
        setRunErrorAccounts(lastRun.accounts());
      }

      /*
       * THE SEND GATE OPENS NOW, BEFORE THE HISTORY IS IN. The 1.5 seconds a message waiting to be
       * sent can afford is not the time a long history takes to build; the history read is the
       * refresh's, which joins the request started above and may wait up to
       * `HISTORY_READ_CEILING_MS`. The placeholder stays until that read answers.
       */
      openHistoryGate.current();
      releaseJoinGate();
      if (current) {
        const opening = pullHistoryRef.current;
        if (opening) void opening({ opening: true });
        else setRestoring(false);
      }
    })();

    return () => {
      current = false;
    };
  }, [
    copilotkit,
    agent,
    isReady,
    channel.id,
    channel.threadId,
    runtimeAgentId,
    seed,
    armJoinGate,
    releaseJoinGate,
    historyShare,
    leaseRegain,
    setApprovalWait,
  ]);

  /*
   * A turn nobody here streamed, surfaced while the channel is open.
   *
   * A relayed handoff answer runs on the server and lands in this thread with no browser attached.
   * The roster hears about it — the activity socket patches the channel-list cache — but this
   * transcript restores history once, on mount, and would show the new turn only after leaving and
   * coming back. So it watches that same cache: when this channel's `lastMessageAt` advances to a
   * moment a Bot authored, the durable history is read again. Riding the roster's own cache rather
   * than a second subscription means "the sidebar updated" and "the transcript refreshes" are the
   * one signal, and cannot drift apart.
   *
   * The same merge as mount places a recovered durable prefix before its shared local anchors,
   * preserving current content and local-only messages in both the transcript and the next run.
   *
   * Retried briefly, because the roster is patched when the turn is on record with the runner and
   * the platform's read of the thread can be a beat behind it.
   */

  useEffect(() => {
    const authoredActivity = (): ChannelActivitySignature | null => {
      const cache = queryClient.getQueryData<{
        pages: { channels: ChannelSummary[] }[];
      }>(channelKeys.list());
      const listed = cache?.pages
        .flatMap((page) => page.channels)
        .find((row) => row.id === channel.id);
      const detail = queryClient.getQueryData<AgentChannel>(
        channelKeys.detail(channel.id),
      );
      const summary = listed ?? detail;
      if (
        !summary ||
        summary.lastMessageAt == null ||
        summary.lastMessage == null
      ) {
        return null;
      }
      return {
        agentId: summary.lastMessageAgentId ?? null,
        at: summary.lastMessageAt,
        text: summary.lastMessage,
      };
    };

    const initialActivity = authoredActivity();
    let lastSeen = initialActivity;
    let cancelled = false;
    /*
     * The opening's history, kept after the opening's own read has taken it: a read of what's new
     * that starts before it lands joins it rather than asking the store for the same page again.
     */
    const openingHistory = openingRead.current;
    let openingPending = openingHistory !== null;
    if (openingHistory)
      void openingHistory.then(
        () => {
          openingPending = false;
        },
        () => {
          openingPending = false;
        },
      );
    /*
     * NEWS HEARD BEFORE THE OPENING IS OVER IS THE OPENING'S TO BRING IN. On a reload the conversation
     * list loads a moment after the conversation opens, and the Bot's last line it carries looked
     * like news: a second read of the same newest page went out beside the opening's, and took the
     * history over from it, so the opening dropped its loading state with nothing to show (an empty
     * conversation for seconds on a long one). So anything heard before the opening is over waits for
     * it, the newest of it kept, and is read for only if the opening didn't bring it.
     *
     * Ported from CopilotKit/OpenBot #3872 (MIT).
     */
    let openingOver = false;
    let heardWhileOpening: ChannelActivitySignature | null = initialActivity;
    let finishedAwayWhileOpening = false;

    /**
     * Whether the transcript's newest Bot line is the one the list announced. The list keeps a reply
     * as plain text on one line, cut at 200 characters; the two are compared by their letters and
     * digits after whitespace is collapsed.
     */
    const holdsLine = (activity: ChannelActivitySignature) => {
      const said = activity.text.replace(/\s+/g, " ").trim();
      if (!said) return false;
      if (activity.agentId === null) {
        const messages = agentRef.current.messages;
        for (let i = messages.length - 1; i >= 0; i -= 1) {
          const msg = messages[i];
          if (msg?.role !== "user") continue;
          const text =
            typeof msg.content === "string"
              ? msg.content
              : Array.isArray(msg.content)
                ? msg.content
                    .map((part) =>
                      part && typeof part === "object" && "text" in part
                        ? String(part.text ?? "")
                        : "",
                    )
                    .join(" ")
                : "";
          const normalized = text.replace(/\s+/g, " ").trim();
          // The roster may store a cut preview, so a prefix counts; a loose "contains" does not:
          // a new "ok" from the phone is not the older line here that happens to have "ok" in it.
          return normalized !== "" && normalized.startsWith(said);
        }
        return false;
      }
      const reply =
        runReply(agentRef.current.messages, new Set(), authoredComponents())
          ?.text.replace(/\s+/g, " ")
          .trim() ?? "";
      return reply.includes(said) || said.includes(reply);
    };

    /*
     * `opening`: read for the opening, whose own read may still be on its way and is joined. Any
     * other read is for news (a Bot's turn, a turn finished away, OpenBot answering again), which a
     * read begun before it may not hold, so it asks the store again.
     *
     * `expectNewFile`: the turn shared a file, and the store writes the `file` part after the words
     * (#546). While the transcript lacks that id, a read that brought only words is asked again
     * inside the same shared read, rather than ending on a message that promises an attachment with
     * nothing to open.
     */
    const pull = ({
      opening = false,
      expectNewFile: askedForFile = false,
      news,
    }: {
      opening?: boolean;
      expectNewFile?: boolean;
      news?: ChannelActivitySignature;
    } = {}) => {
      const version = ++historyReadVersion.current;
      const isCurrent = () =>
        !cancelled && version === historyReadVersion.current;
      /*
       * A TURN THAT SHARED A FILE IS NOT FINISHED WHEN ITS WORDS ARRIVE (#546). The store writes the
       * answer first and the `file` part that draws the card later in the same turn, so a read can
       * bring more words and still no card. Today that read merged, stopped, and the message
       * promised an attachment with nothing to open until a reload. Keep reading until a file id
       * that was not on screen before appears, then merge.
       */
      const expectNewFile = askedForFile || pendingSharedFile.current;
      const knownFiles = expectNewFile
        ? deliveredFileIds(agentRef.current.messages)
        : undefined;
      return (async () => {
        try {
          await refresh();
        } finally {
          /*
           * The placeholder an opening left up for this read comes down with it, whatever it found:
           * an empty transcript must not keep promising messages. A later read that took over takes
           * it down itself (`isCurrent`).
           */
          if (isCurrent()) {
            setRestoring(false);
            // The server did not answer: the cached tail was the best this open could show.
            setHistoryApplied(true);
          }
        }
      })();
      async function refresh() {
        /*
         * NOT BEFORE THE JOIN HAS REPLAYED THE THREAD. The join (above) rebuilds the transcript by
         * replaying the thread's events onto the messages the agent holds when it starts, and a Bot's
         * reply is built there by adding each piece of text to the message of its id. A read merged in
         * first put that reply on the agent whole, so the replay added it again behind itself: "...
         * I'll wait for your answer.I've asked: ... I'll wait for your answer." in one bubble, until a
         * reload. The roster can announce a Bot's turn at any moment, the moment the conversation
         * opens included, so every read waits for the join to be over.
         */
        await joinedPromise;
        // Nor while a run of a turn going on in a chat that closed is joined: see `rejoining`.
        await rejoining.current;
        if (!isCurrent()) return;
        /*
         * A READ FOR WHAT'S NEW, WITH THE HISTORY ON SCREEN ALREADY, THAT FAILS IS TRIED AGAIN BY
         * ITSELF. Found on a 3,300-message conversation: a reply sent from another tab came in only
         * through this read, the store was busy and gave no answer in its 15 seconds, and the
         * conversation said "Couldn't load earlier messages" under a working history, never read
         * again, and the reply never showed. Nothing earlier was missing: what failed was the read
         * of what's new. So it is tried again after a wait that doubles each time
         * ({@link NEWS_RETRY_DELAYS_MS}), as a query is and as Claude Code retries a request that
         * dropped, and only once every try has failed does the conversation say so, in its own words
         * and with Try again (`newerReadFailed`), floating over the view so no row moves. A read with
         * nothing on screen yet is the opening's: said as the history it is, as before.
         *
         * Ported from CopilotKit/OpenBot #3872 (MIT).
         */
        const forNews = !opening && agentRef.current.messages.length > 0;
        let sawReady = false;
        let delayMs = 0;
        let fileTry = 0;
        let failures = 0;
        let lagTry = 0;
        for (;;) {
          if (delayMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, delayMs));
          }
          if (!isCurrent()) return;
          /*
           * A share_file read asks the store again (#546): the opening's read began before the
           * turn and cannot hold the `file` part it is waiting for.
           */
          const joinedOpening =
            delayMs === 0 && !expectNewFile
              ? (openingRead.current ??
                (forNews && openingPending ? openingHistory : null))
              : null;
          if (joinedOpening && opening) openingRead.current = null;
          const stored = joinedOpening
            ? await joinedOpening
            : await readThreadMessages(channel.threadId, runtimeAgentId, {
                share: historyShare,
                fresh: !opening,
                deadlineMs: HISTORY_READ_CEILING_MS,
                limit: THREAD_MESSAGES_PAGE_SIZE,
              });
          if (!isCurrent()) return;
          if (stored.availability === "unavailable") {
            if (forNews && !sawReady) {
              const wait = NEWS_RETRY_DELAYS_MS[failures];
              failures += 1;
              if (wait !== undefined) {
                delayMs = wait;
                continue;
              }
              // Every try failed: said over the view, with Try again, and asked again on reconnect.
              newsRetry.current = () => pull(news ? { news } : {});
              setNewerReadFailed(true);
              return;
            }
            // Only an exhausted refresh with no successful read is a failure to announce. Keep the
            const lastTry = lagTry >= LAG_RETRY_DELAYS_MS.length;
            if ((lastTry || stored.noAnswer) && !sawReady && !forNews) {
              setHistoryAvailability("unavailable");
              setHistoryReadFailed(true);
              /*
               * THE PAGE IT DID GET IS STILL THE RECORD (#670). A page of steps with no words draws
               * nothing on its own, but hiding it would leave a blank conversation under the notice;
               * drawn with the notice and its Try again, it says what the server has.
               */
              if (stored.messages.length > 0) {
                setUnreadable(stored.unreadable);
                setMessageTimes((current) => ({
                  ...current,
                  ...(stored.messageTimes ?? {}),
                }));
                const current = agentRef.current;
                const messages = mergeStoredMessages(
                  withCurrentA2uiVersions(current.messages),
                  stored.messages,
                );
                if (messages !== current.messages)
                  current.setMessages(messages);
              }
            }
            if (stored.noAnswer || lastTry) return;
            delayMs = LAG_RETRY_DELAYS_MS[lagTry] ?? 0;
            lagTry += 1;
            continue;
          }
          sawReady = true;
          // A ready read owns the notice even when every readable id is already on screen.
          setUnreadable(stored.unreadable);
          setMessageTimes((current) => ({
            ...current,
            ...(stored.messageTimes ?? {}),
          }));
          /*
           * The first page names where older history begins. A later refresh only has the newest
           * page again, and must not move the cursor back over pages already loaded.
           */
          if (earlierCursorRef.current === null) {
            earlierCursorRef.current = stored.nextCursor ?? null;
            setEarlierCursor(earlierCursorRef.current);
            earlierSnapshotRef.current = stored.snapshot ?? null;
          }
          setHistoryAvailability("ready");
          setHistoryReadFailed(false);
          setNewerReadFailed(false);
          /*
           * THE HISTORY IS HERE, so the opening's placeholder comes down now, not after the
           * retries below: a read that is ready but stale is asked again to pick up a turn stored a
           * beat late, and the transcript must not stay hidden while that happens.
           */
          setRestoring(false);
          setHistoryApplied(true);
          void saveCachedTranscript(
            channel.threadId,
            currentUser.data?.id ?? "",
            stored.messages,
            stored.messageTimes ?? {},
          );
          const scope = getRemoteOfflineScope();
          if (scope && isRemoteOnline()) {
            void saveRemoteTranscript(
              scope,
              channel.id,
              channel.threadId,
              stored.messages,
            );
          }
          const current = agentRef.current;
          const messages = mergeStoredMessages(
            withCurrentA2uiVersions(current.messages),
            stored.messages,
          );
          const changed = messages !== current.messages;
          if (changed) {
            current.setMessages(messages);
            /*
             * A call the newest turn left waiting on the person reaches its card, whether the join
             * finished (the SDK has handed it over already, and nothing is done twice) or was ended
             * at its deadline and the store's copy took its place. See `waiting-calls.ts`.
             */
            handWaitingCallsOver(copilotkit, current);
          }
          if (knownFiles !== undefined) {
            const hasNewFile = [...deliveredFileIds(stored.messages)].some(
              (fileId) => !knownFiles.has(fileId),
            );
            if (hasNewFile) pendingSharedFile.current = false;
            // The store can answer with the answer but not yet the card. Keep waiting; the merge
            // above already drew anything new, so a later read only adds the file part.
            if (!hasNewFile) {
              const wait = FILE_RETRY_DELAYS_MS[fileTry];
              fileTry += 1;
              if (wait !== undefined) {
                delayMs = wait;
                continue;
              }
              pendingSharedFile.current = false;
            }
          }
          if (!changed) {
            // Nothing new, and the line it was for is on screen already: nothing more to read.
            if (news && holdsLine(news)) return;
            // The store can be a beat behind the list: asked again, a little later, twice.
            if (lagTry >= LAG_RETRY_DELAYS_MS.length) return;
            delayMs = LAG_RETRY_DELAYS_MS[lagTry] ?? 0;
            lagTry += 1;
            continue;
          }
          return;
        }
      }
    };

    const hear = (activity: ChannelActivitySignature) => {
      if (sameActivity(selfReportedBotActivity.current, activity)) return;
      if (!openingOver) heardWhileOpening = activity;
      else pull({ news: activity });
    };
    const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
      if (event.query.queryKey[0] !== channelKeys.all[0]) return;
      const activity = authoredActivity();
      if (activity && !sameActivity(activity, lastSeen)) {
        lastSeen = activity;
        hear(activity);
      }
    });
    /*
     * A turn of this channel that outlived the chat it was started in, finished now. Its reply was stored and never
     * streamed here, so it is read: see `turns-finished-away.ts`.
     */
    const offFinishedAway = onTurnFinishedAway(channel.id, () => {
      if (!openingOver) finishedAwayWhileOpening = true;
      else pull();
    });
    pullHistoryRef.current = pull;
    void (async () => {
      await historyGatePromise;
      if (cancelled) return;
      openingOver = true;
      const heard = heardWhileOpening;
      if (
        heard &&
        !sameActivity(selfReportedBotActivity.current, heard) &&
        !holdsLine(heard)
      ) {
        pull({ opening: true, news: heard });
      } else if (finishedAwayWhileOpening) {
        pull({ opening: true });
      }
    })();
    return () => {
      cancelled = true;
      unsubscribe();
      offFinishedAway();
      pullHistoryRef.current = null;
    };
  }, [
    channel.id,
    channel.threadId,
    currentUser.data?.id,
    copilotkit,
    historyGatePromise,
    joinedPromise,
    runtimeAgentId,
    historyShare,
  ]);

  /**
   * Older history, asked for when the reader reaches the top (#610). The cursor is the oldest
   * message on screen; the page goes before it, and the scroller keeps the reader's place while
   * the transcript grows above. A page that fails leaves the cursor where it was, so the next
   * scroll or the notice's retry asks again.
   */
  const loadEarlier = useCallback(async () => {
    const cursor = earlierCursorRef.current;
    if (cursor === null || loadingEarlierRef.current) return;
    loadingEarlierRef.current = true;
    setLoadingEarlier(true);
    setEarlierError(false);
    try {
      const stored = await readThreadMessages(
        channel.threadId,
        runtimeAgentId,
        {
          limit: THREAD_MESSAGES_PAGE_SIZE,
          cursor,
          deadlineMs: HISTORY_READ_CEILING_MS,
          ...(earlierSnapshotRef.current !== null
            ? { snapshot: earlierSnapshotRef.current }
            : {}),
        },
      );
      /*
       * THE SNAPSHOT IS GONE (#670): the pages already loaded were cut from a run the store no
       * longer has. Start the conversation's history again from page 1 rather than retrying a
       * cursor that cannot resolve.
       */
      if (stored.retry) {
        earlierCursorRef.current = null;
        setEarlierCursor(null);
        earlierSnapshotRef.current = null;
        void pullHistoryRef.current?.();
        return;
      }
      if (stored.availability === "unavailable") {
        setEarlierError(true);
        return;
      }
      earlierCursorRef.current = stored.nextCursor ?? null;
      setEarlierCursor(earlierCursorRef.current);
      setMessageTimes((current) => ({
        ...current,
        ...(stored.messageTimes ?? {}),
      }));
      setUnreadable((current) => current + stored.unreadable);
      const target = agentRef.current;
      /*
       * AN OLDER PAGE READ AFTER THE OLDER STEPS SETTLED GOES IN FRONT OF THEM, not on the agent,
       * which no longer holds the beginning of what is drawn (`live-window.ts`, `settleOlderPage`).
       */
      if (settleOlderPage(channel.threadId, stored.messages)) {
        return;
      }
      /*
       * AN EARLIER PAGE HAS NO SHARED ANCHOR. The store's pages meet without overlapping (the
       * cursor is the first message of the newer page), so `mergeStoredMessages` had nothing to
       * insert the page before and appended it after the newest messages. Naming the oldest message
       * on screen puts the page where it belongs, above everything already drawn.
       */
      const oldest = target.messages[0]?.id;
      const messages = mergeStoredMessages(
        withCurrentA2uiVersions(target.messages),
        stored.messages,
        oldest !== undefined ? { before: oldest } : undefined,
      );
      if (messages !== target.messages) target.setMessages(messages);
    } catch {
      setEarlierError(true);
    } finally {
      loadingEarlierRef.current = false;
      setLoadingEarlier(false);
    }
  }, [channel.threadId, runtimeAgentId]);
  const handleLoadEarlier = useCallback(() => {
    void loadEarlier();
  }, [loadEarlier]);

  /*
   * A TURN ANOTHER DEVICE STARTED IN THIS CONVERSATION, STREAMED HERE AS IT GOES (#489). The join
   * above carries a run only if one was live on the thread when the conversation opened; a
   * conversation already on screen learned about the next one only when its reply was stored. The
   * hook watches the roster for a turn that is not this tab's own and joins the same thread, with
   * the one join slot the history read waits on — so the replay adds the person's message once.
   */
  const rejoining = useRef<Promise<void>>(Promise.resolve());
  /*
   * A person's line shown from the roster's preview before the thread store has it. The store only
   * writes the user message with the run's record on some paths, so waiting for it hid the line for
   * the whole turn; the roster's own preview is the same words, already here. It is a local row
   * until the real one arrives, then removed — never two of the same message.
   */
  const [followingPreview, setFollowingPreview] = useState<Message | null>(
    null,
  );
  /** The messages already in the agent when the local preview was born: a new "ok" is not an old one. */
  const followingBaseIds = useRef<Set<string>>(new Set());
  /**
   * A PERSON'S LINE THE SCREEN IS SHOWING THAT THE AGENT DOES NOT HOLD YET, normalised.
   *
   * The visual preview is cleared two seconds after the turn stops working, and the thread store can
   * still be behind at that point. A turn started from here would then carry an input without the
   * person's line, and the runner journals that input as the thread: the other device's message
   * vanishes from the conversation. This survives the preview on purpose, so `deliver` can read the
   * thread again and merge the line before the run.
   */
  const unconfirmedPerson = useRef<string | null>(null);
  /** The same line as a message, for the run when the thread store never confirms it in time. */
  const unconfirmedMessage = useRef<Message | null>(null);
  /**
   * THIS SCREEN JOINED A TURN ANOTHER DEVICE STARTED (#489). Only then does a send read the thread
   * before it: the join's replay is what may have left the line out, and the read is what keeps the
   * run's input from journaling a thread without it.
   */
  const followedTurn = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `useAgent` mutates `messages` in place; the length is the only signal that a row was added.
  useEffect(() => {
    if (!followingPreview) return;
    const wanted = messageText(followingPreview)
      .replace(/\s+/g, " ")
      .slice(0, 80);
    const real = agent.messages.some(
      (message) =>
        message.role === "user" &&
        !isInternalMessageId(message.id) &&
        message.id !== followingPreview.id &&
        messageText(message).replace(/\s+/g, " ").includes(wanted),
    );
    // The preview goes when the agent has a real line. `unconfirmedPerson` stays until the THREAD
    // confirms it: a join can hand the agent a copy the store never wrote, and that copy is gone
    // when the next run replaces the transcript.
    if (!real) return;
    setFollowingPreview(null);
  }, [agent, agent.messages, agent.messages.length, followingPreview]);

  const showPersonMessage = useCallback(
    async (preview: string): Promise<boolean> => {
      try {
        const wanted = preview.replace(/\s+/g, " ").trim().slice(0, 80);
        /*
         * THE LINE IS RECENT, SO THE NEWEST PAGE IS READ FIRST. The roster's preview is for a
         * message a turn just stored; reading the whole conversation to find its opening words was
         * one of the reads that could download 109 MB. Only a page that does not hold the line
         * walks back, under a small ceiling, and the preview stands if it is not found.
         */
        const stored = await readRecentPages(channel.threadId, runtimeAgentId, {
          pageSize: THREAD_MESSAGES_PAGE_SIZE,
          maxPages: RECENT_MESSAGES_PAGES,
          until: (messages) =>
            messages.some(
              (message) =>
                message.role === "user" &&
                messageText(message).replace(/\s+/g, " ").includes(wanted),
            ),
        });
        const person = stored.messages.filter(
          (message) => message.role === "user",
        );
        const found = person.find((message) =>
          messageText(message).replace(/\s+/g, " ").includes(wanted),
        );
        if (found) {
          unconfirmedPerson.current = null;
          unconfirmedMessage.current = null;
          setFollowingPreview(null);
          const current = agentRef.current;
          const messages = mergeStoredMessages(
            withCurrentA2uiVersions(current.messages),
            person,
          );
          if (messages !== current.messages) current.setMessages(messages);
          return true;
        }
        /*
         * A LINE THIS SCREEN ALREADY HOLDS IS NOT A PREVIEW (#489 deletion). When B parks a
         * message while A's turn runs, the roster echoes B's own message back; without this check
         * that echo became a `following-` preview of B's own words, `deliver` carried it into the
         * run's input, and the server journaled the same message twice. If a real row with these
         * words is already here, the preview adds nothing. A carried row of the same words is the
         * same preview — leave it, do not open a second one.
         */
        const alreadyOnScreen = agentRef.current.messages.find(
          (message) =>
            message.role === "user" &&
            messageText(message).replace(/\s+/g, " ").trim().includes(wanted),
        );
        if (alreadyOnScreen) {
          if (!alreadyOnScreen.id.startsWith("following-")) {
            unconfirmedPerson.current = null;
            unconfirmedMessage.current = null;
            setFollowingPreview(null);
          }
          return true;
        }
        // The store is behind. Say the same words from the roster now, above the composer, until
        // the real row is in the transcript; this is not handed to the agent, so no run sees a
        // message the person did not send in this tab.
        if (!wanted) return false;
        followingBaseIds.current = new Set(
          agentRef.current.messages.map((message) => message.id),
        );
        unconfirmedPerson.current = wanted;
        const previewMessage = {
          content: preview.trim(),
          id: `following-${newId()}`,
          role: "user",
        } as Message;
        unconfirmedMessage.current = previewMessage;
        setFollowingPreview((shown) => shown ?? previewMessage);
        return true;
      } catch {
        // The join still carries the message; this was only the early line.
        return false;
      }
    },
    [channel.threadId, runtimeAgentId],
  );
  useFollowTurn({
    agent,
    after: joinedPromise,
    ask: () => askRunOrHostApproval(runtimeAgentId, channel.threadId),
    channelId: channel.id,
    joining: rejoining,
    onEnd: () => {
      void pullHistoryRef.current?.();
    },
    onFollow: () => {
      followedTurn.current = true;
    },
    onPerson: showPersonMessage,
    ownsTurn: () => turnsRef.current > 0,
  });

  // Tool calls from this conversation act on this coworker's own computer.
  useActiveBot(runtimeAgentId);
  // And what they did there is what the Activity pane beside its screen lists, whichever way they ran.
  useConversationActivity(
    runtimeAgentId,
    withSettled(channel.threadId, agent.messages),
  );
  /*
   * ITS OLDER STEPS SETTLE OFF THE AGENT once a turn has made many of them, and are drawn in front of
   * what the agent holds (`live-window.ts`, `withSettled`): drawn again when they change, and let go
   * when this screen closes.
   */
  const settledVersion = useSyncExternalStore(onSettled, settledCount);
  // The Activity tab's timeline reads the same messages, and the hours this page watched each call start.
  useConversationTimeline(
    channel.threadId,
    agent.messages,
    agent.isRunning && !replaying,
  );

  /*
   * THE `/` MENU IS READ WHEN IT IS OPENED (#2513). A conversation opening does not need the
   * skills of a menu nobody asked for; the composer reports the first `/` and only then does the
   * read start. The Bot id is remembered so a different conversation does not inherit the flag.
   */
  /*
   * THE `/` MENU IS READ WHEN THE COMPOSER TAKES THE CARET, NOT WHEN THE CONVERSATION MOUNTS
   * (#2513 r4). Mounting a conversation must not read lists (`list-reads-per-mount`), and the menu
   * must not open empty either: focus starts the read once per agent, the query keeps the answer,
   * and a `/` typed before it returns shows "Loading skills…" instead of an empty list.
   */
  const [skillsWantedFor, setSkillsWantedFor] = useState<string | null>(null);
  const wantSkills = useCallback(
    () => setSkillsWantedFor(runtimeAgentId),
    [runtimeAgentId],
  );
  const { commands: skillCommands, loading: skillCommandsLoading } =
    useSkillCommandsState(runtimeAgentId, skillsWantedFor === runtimeAgentId);
  /*
   * The model this conversation's Bot answers on. Only a Bot that runs inside OpenBot uses OpenBot's
   * model, so only it gets a picker; a Bot on its own framework picks its own model.
   */
  const models = useQuery({
    ...modelCatalogueQueryOptions(),
    enabled: botProfile?.runsOnOpenBotModel === true,
  });
  /*
   * Whose credential serves those models now comes from the account behind each model, which the
   * catalogue names (`ModelOption.account`, #90). The per-model origin is what the picker's account
   * column shows, so this route's own answer is no longer read here.
   */
  const runModel = useConversationModel(
    channel.id,
    botProfile?.runsOnOpenBotModel ? models.data : undefined,
  );
  /**
   * What the picker shows: the model this conversation's next run will use, resolved against the
   * catalogue in the server's own order (conversation, agent, default).
   */
  const shownModel = conversationShownPick(
    runModel.saved,
    agentDetail.data?.model,
    models.data,
  );
  /** The catalogue entry behind the pick: its vendor and window feed the context pill (#802). */
  const shownOption = optionFor(
    models.data,
    shownModel?.model,
    shownModel?.accountId,
  );
  /*
   * History is the snapshot, the stored thread AND the voice archive. The transcript shows none of
   * it until all three are in, so it lands once at the bottom instead of drawing the conversation
   * and then splicing call cards into it; the notice waits for the same moment, so it appears in
   * the commit that shows the history rather than a render later, shrinking the view under it.
   */

  const historyLoading = historyIsLoading({
    restoring,
    seeded: seed !== null,
    voicePending: voiceArchive.pending,
    voiceWaitedOut,
  });
  const historyNotice = channelHistoryNotice({
    restoring: historyLoading || (remoteAsleep && cachedTranscript !== null),
    messageCount: agent.messages.length,
    lastMessageAt: channel.lastMessageAt,
    historyAvailability,
    historyReadFailed,
    unreadable,
  });
  /*
   * The notice's retry (#578). The same read the refresh uses, so a conversation that comes back
   * with the server lands in the transcript without leaving the channel or reloading the page.
   */
  const retryHistory = useCallback(() => {
    const pull = pullHistoryRef.current;
    if (!pull || historyRetrying) return;
    setHistoryRetrying(true);
    setHistoryRetryFailed(false);
    void pull()
      .then(() => setHistoryRetryFailed(false))
      .catch(() => setHistoryRetryFailed(true))
      .finally(() => setHistoryRetrying(false));
  }, [historyRetrying]);

  const awaitingReply = useRef(false);
  /**
   * WHY THIS TURN ENDED WITHOUT AN ANSWER, KEPT WHERE `deliver` CAN STILL SEE IT — because the one
   * thing that knows is a subscriber, and the one thing that has to act on it is an `await`.
   *
   * `copilotkit.runAgent` DOES NOT REJECT ON A FAILED RUN. `CopilotKitCore.runAgent` catches
   * everything the agent throws, reports it through `emitError` as `AGENT_RUN_FAILED`, and returns
   * `{ result: undefined, newMessages: [] }` — a value indistinguishable from a run that finished
   * with nothing to say. So a gateway 503, a stream that dies, a model that refuses the request:
   * every one of them arrived here as a resolved promise, and `say` reported success for a turn
   * that never reached the server.
   *
   * WHAT THAT COST, WHICH IS THE REASON THIS EXISTS. `say` resolving is what every caller reads as
   * "it went". The composer clears the box and gives up the chips it was riding; the queue empties
   * into a draft nothing retries; `conversation-view.tsx` never runs either of the failure paths it
   * has written for exactly this. The person is left with the failed turn in the transcript and a
   * notice under it, the words unretryable, and the files behind them staged rows that nothing on
   * any screen points at any more. The notice is honest and everything under it was not.
   *
   * READ OFF THE SAME `fail` THE NOTICE IS, and deliberately not from a second subscription of its
   * own. `fail` already answers the one question a separate subscriber would get wrong: a turn the
   * PERSON stopped also reaches `onRunFailed`, with an abort, and `onStop` clears `awaitingReply`
   * before it — so Stop is not a failure here and nothing restores a draft somebody chose to end.
   *
   * ONE SLOT FOR ONE TURN AT A TIME, the same assumption `awaitingReply` beside it already makes.
   * Two overlapping turns — a component button pressed during a composer send — would have the
   * second clear the first's reason, which reports the earlier turn as successful. That is the
   * pre-existing shape of `awaitingReply`, not a new one, and narrowing it means giving a run a
   * handle that `copilotkit.runAgent` does not hand back.
   */
  const turnFailure = useRef<string | null>(null);
  /**
   * THE SERVER STILL HOLDS THE THREAD'S RUN. A drained message starts the moment the joined run
   * stops reaching this tab, and the gateway's own launch of it can still be in flight for a beat:
   * the runner refuses the new run with `THREAD_ALREADY_RUNNING`. That is the same fact as
   * `StillWorkingError` one layer down — the turn is not free yet, wait and go again — so the queue
   * must retry, not hold the message back for good. See `deliver`'s throw below.
   */
  const threadBusy = useRef(false);
  /** A run of the turn going here failed because its stream reached this browser out of shape. */
  const streamBroke = useRef(false);
  /**
   * A run of this turn delivered a file with `share_file` (#559). The card is a `file` part the
   * server writes on the stored turn, not on the live message: once this turn is over, the history
   * has to be read again or the file stays only in the panel. One flag for one turn, like the
   * failure slot above.
   */
  const turnSharedFile = useRef(false);
  /**
   * A share_file turn whose card has not been read back yet (#546).
   *
   * `turnSharedFile` says the turn shared something; this says the transcript still lacks the
   * `file` part. A roster refresh can start a read of its own after the turn and cancel the one the
   * turn itself started (`historyReadVersion`); while this is set, every read waits for the part,
   * so whichever read wins cannot stop at the answer before the card.
   */
  const pendingSharedFile = useRef(false);
  /** The person stopped the turn going here (Stop, or Send now): a run it aborted is not a failure. */
  const stoppedHere = useRef(false);
  const assistantMessagesBeforeRun = useRef<Set<string>>(new Set());
  /** The reply this turn last told the roster about, so a later run of the turn says only what's new. */
  const reportedReply = useRef<string | null>(null);

  /*
   * TWO DIFFERENT FACTS ABOUT ONE TURN, AND NEITHER OF THEM IS `agent.isRunning`.
   *
   * `turnsInFlight` counts what a person would call the Bot having the turn: from the moment `say`
   * is entered until the whole thing has come back, browser actions in the middle included. It is
   * what decides whether the next thing typed is sent or parked, and what tells the queue its wait
   * is over.
   *
   * `runsInFlight` counts what Stop can actually reach: the run `copilotkit.runAgent` opens, and
   * nothing before it. A turn can be in flight for a second and a half before that, while `say`
   * waits for the runtime agent, and a Stop drawn in that window aborts a controller nobody has
   * made yet.
   *
   * `agent.isRunning` looks like both and is neither. It reports the run on the wire, and a turn
   * that touches the browser is several runs in a row: the Bot asks for a click, the run ENDS so
   * the browser can answer it, and another run starts carrying the answer. The agent reports itself
   * idle in every one of those gaps — the truth about the wire and a lie about the turn. OpenBot
   * registers every computer tool as a frontend tool, so the gaps open on ordinary work rather than
   * on some edge case, and anything keyed on the turn ending fires in the middle of one instead.
   *
   * Counters rather than booleans because nothing stops a second turn being started from a
   * component button while the first is still going, and two overlapping turns must not have the
   * first one to finish declare the conversation idle.
   */
  const [turnsInFlight, setTurnsInFlight] = useState(0);

  /** When this screen's own turn started, for the live line (#454). A ref: no render on send. */
  const turnStartedAt = useRef<number | null>(null);
  /** The start read once from this tab's memory for a turn this screen is re-entering. */
  const [restoredStart, setRestoredStart] = useState<number | null>(null);
  const restoredOnce = useRef(false);
  /** Whether this chat is still on screen, for a turn that finishes after it closed. */
  const onScreen = useRef(true);
  /** This chat's turns still going, each its own token, for the chat open next (`turns-finished-away.ts`). */
  const turnTokens = useRef(new Set<object>());
  useEffect(() => {
    onScreen.current = true;
    // Back on screen before its turns ended: React runs a chat's effects twice in development.
    turnsNoLongerAway(channel.id, turnTokens.current);
    return () => {
      onScreen.current = false;
      turnsLeftRunning(channel.id, turnTokens.current);
    };
  }, [channel.id]);
  /**
   * Turns of this conversation still going in a chat that has closed: this conversation, opened again before they
   * ended. The Bot is working on them, so this chat says so and holds what is typed until they are over, as it does
   * for its own.
   */
  const turnsAway = useSyncExternalStore(
    useCallback(
      (changed: () => void) => onTurnsAwayChanged(channel.id, changed),
      [channel.id],
    ),
    () => turnsGoingAway(channel.id),
  );
  const [runsInFlight, setRunsInFlight] = useState(0);

  /*
   * THE FOURTH: THE SERVER IS CARRYING THE PERSON'S TURN ON, between one run and the next too. It
   * hands a long turn to a fresh run when the server running it leaves, and in the moment between
   * the two no run is going, so a page that asked then heard "no run" and its turn ended: no working
   * dot, and a page that slept through it said "The Bot stopped before it finished". The
   * conversation's work says so the whole time (`turn`, `carried-turn.ts`), so while it does the
   * conversation reads as working, Stop is up, and the next run is joined as it appears by
   * `useFollowTurn`, which already follows a roster that says work.
   */
  const [stoppedCarried, setStoppedCarried] = useState<string | null>(null);
  const carriedByServer = serverCarriesTurn(
    channel.work?.filter((entry) => entry.key !== stoppedCarried),
  );
  const runAway =
    channel.work?.some(
      (entry) => isLiveTurnWork(entry) && entry.key !== stoppedCarried,
    ) ?? false;
  const carriedByServerRef = useRef(carriedByServer);
  carriedByServerRef.current = carriedByServer;
  /*
   * WHETHER THIS PAGE IS STILL ASKING IF THE SERVER HOLDS A TURN JUST CUT OFF. A cut-off is heard the
   * moment the run's stream says so ("Runner connection dropped"), and whether the server still holds
   * the turn only once the conversation is read afresh. Found in the two-server kill journey, in
   * WebKit: for the 50 ms between the two, the notice and its Carry on were on the screen over a
   * turn the other server went on to answer. A dropped connection is a disconnect, not a failed
   * turn: the leaders' chat clients resume a stream before they say anything failed (the AI SDK's
   * `useChat` treats a dropped connection as a disconnect and resumes; TanStack AI retries from the
   * last offset). So a cut-off's Carry on waits for that read: shown when the server does not hold
   * the turn, and, when it does, left to the turn's own wait on it. `heldAsk` counts the asks, so an
   * answer that lands after that wait has ended changes nothing.
   */
  const [askingHeld, setAskingHeld] = useState(false);
  const heldAsk = useRef(0);
  const runsInFlightRef = useRef(runsInFlight);
  runsInFlightRef.current = runsInFlight;
  /** The ask is over: what was cut off is said, unless the server carries the turn on. */
  const doneAskingHeld = useCallback(() => {
    heldAsk.current += 1;
    setAskingHeld(false);
  }, []);
  // And once nothing of the turn is in flight here, nothing is left to wait for.
  useEffect(() => {
    if (runsInFlight === 0) doneAskingHeld();
  }, [runsInFlight, doneAskingHeld]);
  /**
   * Ask whether the turn cut off in run `cut` goes on without the person: the server holds it, a
   * run is going in the conversation, or a newer run than `cut` has already carried it and ended.
   * See `askingHeld`.
   */
  const askHeld = useCallback(
    (cut: string | null) => {
      const ask = ++heldAsk.current;
      setAskingHeld(true);
      void Promise.all([
        conversationWorkNow(channel.id),
        askRunGoing(runtimeAgentId, channel.threadId).catch(() => null),
      ]).then(([now, going]) => {
        if (heldAsk.current !== ask) return;
        const goesOn =
          (now?.some(isTurnWork) ?? false) ||
          going?.liveness === "live" ||
          (cut !== null && going?.runId !== null && going?.runId !== cut);
        // With the turn still in flight here, its own wait on it says when it is over.
        if (goesOn && runsInFlightRef.current > 0) return;
        doneAskingHeld();
      });
    },
    [channel.id, channel.threadId, runtimeAgentId, doneAskingHeld],
  );
  /*
   * THE NOTICE OF A TURN CUT OFF HERE IS PUT AWAY WHILE THE SERVER CARRIES IT ON, and comes back only
   * if the carried turn ends without finishing. Found on OpenBot Cloud: the notice stayed over a
   * working conversation, and its Carry on, sent while the server had the turn, did nothing. The
   * turn is judged by the thread once the server is done.
   *
   * Ported from CopilotKit/OpenBot, #2810 (MIT).
   */
  const wasCarriedByServer = useRef(carriedByServer);
  useEffect(() => {
    const was = wasCarriedByServer.current;
    wasCarriedByServer.current = carriedByServer;
    if (!was || carriedByServer) return;
    let current = true;
    /*
     * THE ANSWER IS THE NEWEST THING IN THE THREAD. One page holds it; `turnAnswered` reads the
     * last message, so a whole-history read here only paid for the thread's size.
     */
    void readThreadMessages(channel.threadId, runtimeAgentId, {
      limit: THREAD_MESSAGES_PAGE_SIZE,
      deadlineMs: HISTORY_READ_CEILING_MS,
    }).then((stored) => {
      if (!current || stored.availability !== "ready") return;
      if (!turnAnswered(stored.messages)) return;
      setRunError((shown) =>
        shown !== null && isCutOffNotice(shown) ? null : shown,
      );
    });
    return () => {
      current = false;
    };
  }, [carriedByServer, channel.threadId, runtimeAgentId]);

  /**
   * The thread being replayed to learn how a turn this browser stopped hearing went on: a run that
   * failed along the way is not the turn's last word, and is not said as one (see `fail`).
   */
  const quietReplay = useRef(false);

  /**
   * Tell the roster what was just said. Failures here must not block the conversation.
   */
  const recordActivity = useMutation(recordChannelActivityMutationOptions());
  const selfReportedBotActivity = useRef<ChannelActivitySignature | null>(null);

  const report = (text: string, agentId: string | null) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    const at = new Date().toISOString();
    selfReportedBotActivity.current = { agentId, at, text: trimmed };
    recordActivity.mutate({
      agentId,
      at,
      channelId: channel.id,
      text: trimmed,
    });
  };
  const reportRef = useRef(report);
  reportRef.current = report;

  /**
   * Read a run whose stream broke here back from the stored thread, and say whether it was there.
   *
   * The server's run goes on after the browser's copy of it fails, so the store can be a moment
   * behind: read again, a little later each time, until it holds every Bot message this turn drew
   * and none of them shorter than drawn here. A read that never gets there still merges what it has.
   */
  const readBackFromThread = async (
    target: typeof agent,
    before: ReadonlySet<string>,
  ): Promise<boolean> => {
    for (const delayMs of READ_BACK_DELAYS_MS) {
      await afterMs(delayMs);
      /*
       * THE STORED COPY OF WHAT THIS STREAM DREW IS AT THE END OF THE THREAD. The newest page is
       * read first; only a turn that drew more than a page walks back, and only until every drawn
       * reply is held whole. Four retries of the whole thread used to download 109 MB when one
       * page was enough.
       */
      const drawn = target.messages.filter(
        (message) => message.role === "assistant" && !before.has(message.id),
      );
      const stored = await readRecentPages(channel.threadId, runtimeAgentId, {
        pageSize: THREAD_MESSAGES_PAGE_SIZE,
        maxPages: RECENT_MESSAGES_PAGES,
        until: (messages) =>
          drawn.every((message) => holdsWhole(messages, message)),
      });
      if (stored.availability !== "ready") continue;
      const merged = mergeStoredMessages(target.messages, stored.messages, {
        readBack: true,
      });
      if (merged !== target.messages) target.setMessages(merged);
      const storedDrawn = merged.filter(
        (message) => message.role === "assistant" && !before.has(message.id),
      );
      if (storedDrawn.every((message) => holdsWhole(stored.messages, message)))
        return true;
    }
    return false;
  };

  /** The reply a read-back put right, for the roster, as a run's end would have told it. */
  const reportReadBack = (target: typeof agent) => {
    const reply = runReply(
      target.messages,
      assistantMessagesBeforeRun.current,
      authoredComponents(),
    );
    if (!reply || reply.id === reportedReply.current) return;
    reportedReply.current = reply.id;
    reportRef.current(reply.text, runtimeAgentId);
  };

  /**
   * Everything `say` does once it has something worth sending, split out so the counter it is
   * wrapped in covers every way out of here, a throw included.
   */
  const deliver = async (
    trimmed: string,
    attachments: Attachment[],
    sent?: Message,
    /**
     * THE QUOTE THIS MESSAGE ANSWERS, captured when it was submitted (#474 review).
     *
     * It travels with the message and not through a ref read here, because this runs AFTER the gates
     * and after a queued drain: a ref would hold whatever the draft was by then, which is how a
     * message queued as a reply to A went out quoting B. `undefined` is a message that answers
     * nothing.
     */
    quoted?: { messageId: string; text: string },
    /** #720 r3: use the person's last unanswered message instead of appending another one. */
    options: {
      reuseLastUserMessage?: boolean;
      messageId?: string;
      onAccepted?: () => void;
    } = {},
  ) => {
    /*
     * The voice history is an independent read, so it starts with the waits below instead of behind
     * them. A person typing in a cold conversation pays one network round trip less before their
     * message leaves; the result and its timeout stay exactly where they were.
     */
    const voiceP = loadVoiceArchive(channel.id);
    // Keep a rejection from being unhandled while the gates run; the race below still sees it.
    void voiceP.catch(() => undefined);

    // Wait briefly for the runtime agent instance before adding the message.
    if (!isReadyRef.current) {
      await Promise.race([
        readyGatePromise,
        afterMs(SEND_WITHOUT_RUNTIME_AFTER_MS),
      ]);
    }

    /*
     * EVERY TURN WAITS FOR THE JOIN, not just the first of a new channel: a message added while the
     * connect is in flight is erased by it either way. Unbounded only in appearance — the join
     * effect bounds itself and opens this gate from a `finally`. If that effect never ran there is
     * no runtime agent, and no connect in flight to wait on.
     */
    if (isReadyRef.current) {
      await waitForJoinGate();
    }
    /*
     * A SHORT HISTORY IS WAITED FOR, A LONG ONE IS NOT. The opening's read may still be on its way;
     * the message goes after the same 1.5 s it always could afford, and the read carries on to
     * `HISTORY_READ_CEILING_MS` and is merged when it lands.
     */
    const openingHistory = openingRead.current;
    if (openingHistory) {
      await Promise.race([openingHistory, afterMs(HISTORY_BEFORE_SEND_MS)]);
    }
    /*
     * Sent while a long history is still on its way: the turn shows rather than waiting behind the
     * placeholder, and the history is merged when the read answers.
     */
    setRestoring(false);

    // Every wait is behind us, so this is the agent the screen is actually rendering. Read once and
    // used throughout, so the message, the repair and the run cannot land on two different agents.
    // Give initial voice history time to restore, while keeping ordinary chat usable on failure.
    setVoiceContextNotice(null);
    let voiceHistoryTimer: ReturnType<typeof setTimeout> | undefined;
    const priorCalls = await Promise.race([
      voiceP,
      new Promise<never>((_resolve, reject) => {
        voiceHistoryTimer = setTimeout(
          () => reject(new Error("Voice history timed out")),
          2000,
        );
      }),
    ])
      .catch(() => {
        const cached = cachedVoiceArchive(channel.id);
        // No call, no lost context, no notice. See `voiceContextFailureNotice`.
        setVoiceContextNotice(voiceContextFailureNotice(cached));
        return cached;
      })
      .finally(() => clearTimeout(voiceHistoryTimer));
    const target = agentRef.current;
    /*
     * A call this screen holds no answer for is answered from the stored thread first, so the repair
     * further down only ever explains a call nothing answered. Before this message is added, so each
     * answer goes in beside its call rather than after the person's words. See `withStoredAnswers`.
     */
    const unansweredNow = unansweredToolCalls(target.messages);
    if (unansweredNow.size > 0) {
      /*
       * THE ANSWERS FOLLOW THEIR CALLS, AT THE END OF THE THREAD. Read the newest page and walk
       * back only while a call this screen holds is still unanswered: a run that sent twenty
       * lookups answered most of them, and the thread already has every answer. Reading all of it
       * for a handful of rows was the whole-history path this replaces.
       */
      const stored = await readRecentPages(channel.threadId, runtimeAgentId, {
        pageSize: THREAD_MESSAGES_PAGE_SIZE,
        maxPages: RECENT_MESSAGES_PAGES,
        until: (messages) => {
          const answered = new Set<string>();
          for (const message of messages)
            if (message.role === "tool") answered.add(message.toolCallId);
          return [...unansweredNow].every((id) => answered.has(id));
        },
      }).catch(() => null);
      if (stored?.availability === "ready") {
        const answered = withStoredAnswers(target.messages, stored.messages);
        if (answered !== target.messages) target.setMessages(answered);
      }
    }
    /*
     * A TURN MUST CARRY THE THREAD'S PEOPLE, NOT ONLY THIS TAB'S. B followed A's turn with the
     * person's line as a local preview; if it is still unconfirmed here, read the thread again
     * (bounded) and merge it before the run. The runner journals this run's input as the thread, so
     * starting without the line is what made it disappear from both screens.
     */
    /*
     * THE THREAD IS READ BEFORE EVERY TURN THAT MAY HAVE BEEN FOLLOWED (#489). The runner journals
     * this run's input as the thread, so starting without a line another device stored erases it
     * from both screens. One read is cheap; the unconfirmed block below waits when it has to.
     */
    const unconfirmed = unconfirmedPerson.current;
    const hasLine = (messages: readonly Message[] | null) =>
      (messages ?? []).some(
        (message) =>
          message.role === "user" &&
          messageText(message)
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, 80)
            .includes(unconfirmed ?? ""),
      );
    const readOnce = async () => {
      /*
       * THE LINE THIS READ IS FOR WAS STORED MOMENTS AGO, by another device during the turn this
       * screen followed. The newest page holds it in the ordinary case; only a turn that stored
       * more than a page after it walks back, and only until the line is found. Reading the whole
       * conversation for it was one durable read of everything on every followed send.
       */
      const stored = await readRecentPages(channel.threadId, runtimeAgentId, {
        pageSize: THREAD_MESSAGES_PAGE_SIZE,
        maxPages: RECENT_MESSAGES_PAGES,
        ...(unconfirmed !== null
          ? { until: (messages: readonly Message[]) => hasLine(messages) }
          : {}),
      }).catch(() => null);
      if (stored?.availability !== "ready") return null;
      const merged = mergeStoredMessages(
        withCurrentA2uiVersions(target.messages),
        stored.messages,
      );
      if (merged !== target.messages) target.setMessages(merged);
      return stored.messages;
    };
    /*
     * ONLY A TURN IN A CONVERSATION THIS SCREEN FOLLOWED PAYS FOR THE READ (#489). The runner
     * journals this run's input as the thread, so the line another device stored has to be in it;
     * an ordinary send has nothing to catch up on. Unconditional, it was one extra durable read per
     * message — the cost the history-refresh suite counts — and five of its tests caught it.
     */
    const firstStored =
      followedTurn.current || unconfirmed ? await readOnce() : null;
    if (unconfirmed) {
      let found = hasLine(firstStored);
      let settled = firstStored?.at(-1)?.role === "assistant";
      const fallback = unconfirmedMessage.current;
      const fallbackText = fallback ? messageText(fallback).trim() : "";
      const truncated = fallbackText.endsWith("…");
      /*
       * THE STORE STILL DOES NOT HOLD THE LINE, AND THIS RUN'S INPUT WILL BECOME THE THREAD. The
       * roster preview is that person's own message, already on screen: carrying it into the run
       * keeps it from being erased. `mergeStoredMessages` swaps it for the stored copy when the
       * store catches up, so the same words never draw twice. A TRUNCATED preview is never final:
       * the review is explicit about the 200-grapheme line, so that one waits for the whole words.
       *
       * BUT THE JOIN OR THE SOCKET CAN ALREADY HAVE THE REAL LINE while the store read still
       * misses it. Adding the preview then drew the same words twice, the real row first. When a
       * person's line with these words is on screen under any other id, there is nothing to carry.
       */
      const lineOnScreen =
        fallback !== null &&
        target.messages.some(
          (message) =>
            message.role === "user" &&
            message.id !== fallback.id &&
            messageText(message).replace(/\s+/g, " ").trim() ===
              fallbackText.replace(/\s+/g, " ").trim(),
        );
      /*
       * THE ECHO OF THIS SEND IS NOT A CARRIED LINE (#489, the double write). A refused attempt
       * reports its words to the roster before the run; the echo can open a preview of them after
       * the attempt's own row was taken back. Carrying that preview here would put the words in the
       * run twice — the preview and `outgoing`, added below — and the runner journals the run's
       * input as the thread. The preview is for the other device's line; when it is this send's own
       * words, `found` is already true: the run carries them in the line it is about to add.
       */
      const sentHere =
        fallback !== null && carriesOwnWords(fallbackText, trimmed);
      if (!found && sentHere) found = true;
      if (
        !found &&
        !truncated &&
        fallback &&
        !lineOnScreen &&
        !target.messages.some((message) => message.id === fallback.id)
      ) {
        target.setMessages([...target.messages, fallback]);
        found = true;
      }
      /*
       * THE TURN'S ANSWER IS PART OF THE THREAD THIS RUN IS ABOUT TO REPLACE. A store that has the
       * person's line but not the Bot's reply makes this run's input the thread: the reply another
       * device watched would be missing here and on a reload. Wait for the reply, not only the line.
       *
       * A LINE THIS SEND IS ADDING IS ALREADY FOUND, in every read: waiting for the store to hold
       * words that have not been sent yet is waiting for the run to send them.
       */
      if (!settled) {
        const waits = truncated
          ? ([400, 800, 1_500, 3_000, 6_000, 6_000] as const)
          : ([400, 800, 1_500, 3_000, 6_000] as const);
        for (const waitMs of waits) {
          await new Promise((done) => setTimeout(done, waitMs));
          const messages = await readOnce();
          if (!messages) continue;
          found = sentHere || hasLine(messages);
          settled = messages.at(-1)?.role === "assistant";
          if (found && settled) break;
        }
      }
      unconfirmedPerson.current = null;
      unconfirmedMessage.current = null;
      setFollowingPreview(null);
    }
    const existingMessageIds = new Set(
      target.messages.map((message) => message.id),
    );

    setRunError(null);
    setRunErrorStarted(false);
    setRunErrorCode(null);
    setRunErrorAccounts(false);
    setRunNotice(null);
    setFinishChecking(false);
    turnFailure.current = null;
    threadBusy.current = false;
    stoppedHere.current = false;
    reportedReply.current = null;
    assistantMessagesBeforeRun.current = new Set(
      target.messages
        .filter((message) => message.role === "assistant")
        .map((message) => message.id),
    );
    awaitingReply.current = true;

    /*
     * NO SKILL ROW. A `/` skill stays at the start of the person's words as `/<command>`, and the
     * server gives the Bot that skill's stored instructions in the instructions it writes for the run
     * (server/src/plugins/picked-skill.ts). A system row added here never reached a Bot as an
     * instruction: a built-in Bot's runtime drops it, and every harness reads one the browser wrote
     * as conversation data.
     */

    const voiceHistory = voiceArchiveContext(priorCalls);
    // Older development calls used a system row, which built-in agents discard.
    const previousVoiceContextId = `voice-history:${channel.id}`;
    if (
      target.messages.some((message) => message.id === previousVoiceContextId)
    )
      target.setMessages(
        target.messages.filter(
          (message) => message.id !== previousVoiceContextId,
        ),
      );

    /*
     * THE QUOTE TRAVELS IN THE TEXT, AND ONLY IN THE TEXT THE BOT READS. The message the person sees
     * is their own words: the transcript cuts the quote out by its markers and draws it above them,
     * so the bubble never shows the sentence written for the model.
     */
    /*
     * A RETRY RUNS THE TURN AGAIN, IT DOES NOT SAY IT AGAIN (#720 r3). The refused turn's line is
     * already on the server and comes back in the history; adding it here made the retry leave two
     * identical messages for ever. When asked to reuse, the run's input is the message that is
     * already on the thread: nothing is appended and nothing is reported twice.
     */
    const reused =
      options.reuseLastUserMessage === true && sent === undefined
        ? [...target.messages]
            .reverse()
            .find(
              (message) =>
                message.role === "user" &&
                !isInternalMessageId(message.id) &&
                messageText(message).trim(),
            )
        : undefined;
    const outgoing = reused ??
      sent ?? {
        content: toMessageContent(
          withQuote(trimmed, quoteOf(quoted)),
          attachments,
        ),
        id: options.messageId ?? newId(),
        role: "user",
      };
    sentMessageId.current = outgoing.id;
    if (reused === undefined) {
      target.addMessage(outgoing);
      report(trimmed || describeAttachments(attachments), null);
    }
    options.onAccepted?.();

    // Providers reject later turns if prior tool calls have no result; repair before sending.
    const repaired = repairUnansweredToolCalls(
      target.messages,
      undefined,
      leftAnswers(queryClient.getQueryData(approvalInboxOptions().queryKey)),
    );
    if (repaired !== target.messages) {
      target.setMessages(repaired as typeof target.messages);
    }

    // A wait the server already answered must not hold this message back. See the module.
    releaseServerOwnedInterrupts(target);
    /*
     * Whether the run got past the agent's own checks and left the browser. One refused there (an
     * interrupt something else still waits on) never reaches a subscriber's `onRunFailed`, and
     * `copilotkit.runAgent` resolves as if it had answered, so without this the message was counted
     * as sent: the box emptied, and the words were gone on the next reload.
     */
    let started = false;
    const watching = target.subscribe({
      onRunInitialized: () => {
        started = true;
      },
      onEvent: ({ event }) => {
        if (
          event.type === "TOOL_CALL_START" &&
          /(?:^|[/._-])share_file$/.test(
            String((event as { toolCallName?: unknown }).toolCallName ?? ""),
          )
        )
          turnSharedFile.current = true;
      },
      // Live on the thread now: if this chat has closed, the one open for this conversation joins the run.
      onRunStartedEvent: () => {
        if (!onScreen.current) runStartedAway(channel.id);
      },
    });
    streamBroke.current = false;
    setRunsInFlight((count) => count + 1);
    try {
      /*
       * A RUN WHOSE STREAM BROKE HERE IS READ BACK FROM THE THREAD, AND CARRIED ON ONCE. The run
       * went fine on the server and the thread holds it whole; only what reached this browser was
       * out of shape (`broken-stream.ts`). Its reply drew with pieces missing, and the browser steps
       * it asked for were never taken, so the turn stopped on "Not completed" with nothing said.
       * The stored copy puts the reply right, and steps never taken are answered as not run and the
       * Bot asked again, as a person typing "carry on" did. Never more than once: a second break
       * says so under the turn rather than looping.
       */
      /*
       * What carries the turn here: the run this browser starts, and after a silent stream, the
       * join that takes over from it (#585). Kept across the loop so each attempt races the watch
       * against the one thing bringing the run's events.
       */
      const startRun = () =>
        withVoiceContext(copilotkit, target.agentId, voiceHistory, () =>
          whileObserved(target, () =>
            trackStreamUnderLease(target, () =>
              copilotkit.runAgent({ agent: target }),
            ),
          ),
        );
      let following: Promise<unknown> | null = null;
      for (let carriedOn = false; ; ) {
        /*
         * A RUN WHOSE STREAM GOES QUIET IS ASKED ABOUT (#1593, #1958). A run that ends without its
         * last event looks exactly like one that is thinking, so after a quiet period the runtime is
         * asked whether the conversation still has one; only its answer ends the turn, with a
         * notice. See `watchQuietRun`.
         *
         * A RUN STILL GOING THAT THIS BROWSER CANNOT HEAR IS JOINED AGAIN (#585): the service that
         * carries a run's events can stop sending them without closing the stream. The watch ends
         * `silent`, this browser lets go of the run without stopping the server's, and the thread
         * is joined again: what was missed is replayed and the rest streams in.
         */
        // The run this browser last heard start, to tell the server's next run from its own.
        let heardRunId: string | null = null;
        // A run the server carries this turn on in, found going while this one had gone quiet.
        let carried: string | null = null;
        let quiet: ReturnType<typeof watchQuietRun> | null = null;
        const watch = watchQuietRun({
          ask: async () => {
            const answer = await askRunOrHostApproval(
              runtimeAgentId,
              channel.threadId,
            );
            setApprovalWait(answer.waiting);
            // A native approval is a live turn waiting on the person, not a stream gone missing:
            // the ask is not taken as silence.
            if (answer.waiting) quiet?.heard();
            /*
             * A RUN GOING THAT IS NOT THE ONE HEARD HERE is the server carrying the turn on in a run
             * of its own (`carried-turn.ts`). This run's stream won't bring it, so the watch ends and
             * the turn follows that run below.
             */
            if (
              answer.outcome === "live" &&
              answer.runId &&
              heardRunId !== null &&
              answer.runId !== heardRunId
            ) {
              carried = answer.runId;
              return "over";
            }
            return answer.outcome;
          },
          quietMs: quietRunPeriod.ms,
          silentAfter: SILENT_AFTER_ASKS,
        });
        quiet = watch;
        const hearing = target.subscribe({
          /*
           * The browser starting the turn's next run (with a step's result) ends the rest, before a
           * word of it arrives. Found on WebKit with the server killed right after the next run was
           * sent: nothing of it ever came, the watch was still resting from the run before, and the
           * server saying it had no run going read as the step still being taken. "Thinking" for good.
           */
          onRunInitialized: () => {
            // A new run: how the last one ended says nothing about this one.
            heardRunId = null;
            setApprovalWait(null);
            quiet?.heard();
          },
          onEvent: ({ event }) => {
            if (event.type === EventType.RUN_STARTED) {
              const runId = (event as { runId?: unknown }).runId;
              if (typeof runId === "string" && runId) heardRunId = runId;
            }
            // Only the server's own ask puts the line up (see `approvalWaitEvent`); a result or
            // the end of the run takes it down.
            if (approvalWaitEvent(event) === "clear") setApprovalWait(null);
            // Between the server's runs the turn is this browser's (a step it takes, a card the
            // person answers), and quiet there is not a run gone missing.
            if (event.type === "RUN_FINISHED" || event.type === "RUN_ERROR")
              quiet?.rest();
            else quiet?.heard();
          },
        });
        let outcome: QuietEnding | "ran";
        following ??= startRun();
        try {
          outcome = await Promise.race([
            following.then(() => "ran" as const),
            watch.over,
          ]);
        } finally {
          watch.stop();
          hearing.unsubscribe();
        }
        if (outcome !== "ran") {
          /*
           * The turn going here, not only its open run: a run that went silent after a browser
           * step has already taken `awaitingReply` down, and the turn is still this person's.
           */
          const turnGoing = awaitingReply.current || turnsRef.current > 0;
          // Something here stopped it, or the turn already ended: nothing to say.
          if (stoppedByPersonRef.current || !turnGoing) break;
          if (outcome === "silent") {
            /*
             * Not stopped: the server's run goes on. Let go of this browser's copy of it, so the
             * steps it asked here are not taken twice and no second run starts beside the server's,
             * then join the thread again. The join replays what this browser missed and streams
             * the rest of the run in.
             */
            letGoHere(copilotkit, target);
            await target.detachActiveRun().catch(() => undefined);
            following = whileObserved(target, () =>
              copilotkit.connectAgent({ agent: target }),
            ).catch(() => undefined);
            continue;
          }
          /*
           * A RUN THAT FINISHED ON A STEP THIS BROWSER NEVER HEARD IS CARRIED ON, ONCE. The phone's
           * web view was not listening when the run ended on a command for the Bot's computer; the
           * quiet watch hears no run and used to end the turn with the notice and Carry on. The
           * stored thread tells a finished turn from a stopped one: read it back, and a reply that
           * holds every step already is finished, while a step nothing answered is answered as not
           * run and the Bot asked again, as the person pressing Carry on did. A second time in the
           * same turn keeps the notice.
           *
           * Ported from CopilotKit/OpenBot, #2278 (MIT); see NOTICE and LICENSE-MIT-COPILOTKIT.
           */
          if (outcome === "over") {
            const detached = target.detachActiveRun().catch(() => undefined);
            /*
             * A TURN THE SERVER IS CARRYING ON IS FOLLOWED FROM HERE. The server runs a Bot's
             * computer steps and carries a turn on in runs of its own (past a run's step limit or
             * deadline, or on another server after the one running it stopped). The run heard here
             * ended before it, and this stream won't bring it: what ran meanwhile is replayed, and
             * its answer is what the turn reads. Ported from CopilotKit/OpenBot, #2287 (MIT).
             */
            if (carried !== null || !turnAnswered(target.messages)) {
              await detached;
              let last: string | null = carried;
              quietReplay.current = true;
              try {
                const replayed = await followCarriedRun({
                  agent: target,
                  join: () =>
                    whileObserved(target, () =>
                      copilotkit.connectAgent({ agent: target }),
                    ),
                  agentId: runtimeAgentId,
                  threadId: channel.threadId,
                  quietMs: quietRunPeriod.ms,
                });
                last = replayed.runId ?? last;
                if (
                  replayed.ended === "joined" &&
                  !turnAnswered(target.messages)
                )
                  last =
                    (await followServerTurn({
                      agent: target,
                      agentId: runtimeAgentId,
                      threadId: channel.threadId,
                      heard: last ?? heardRunId,
                      join: () =>
                        whileObserved(target, () =>
                          copilotkit.connectAgent({ agent: target }),
                        ),
                      quietMs: quietRunPeriod.ms,
                      stopped: () => stoppedByPersonRef.current,
                    })) ?? last;
              } catch {
                // A follow that fails is over; what the thread stored is read back below.
              } finally {
                quietReplay.current = false;
              }
            }
            const whole = await readBackFromThread(target, existingMessageIds);
            if (whole) reportReadBack(target);
            const unrun = unansweredToolCalls(target.messages).size > 0;
            if (whole && !unrun) {
              try {
                copilotkit.stopAgent({ agent: target });
              } catch {
                // Nothing left to stop.
              }
              break;
            }
            if (whole && unrun && !carriedOn) {
              await detached;
              const answered = repairUnansweredToolCalls(target.messages);
              if (answered !== target.messages)
                target.setMessages(answered as typeof target.messages);
              carriedOn = true;
              following = null;
              continue;
            }
          }
          /*
           * Nor while the server says it is still carrying the turn on, between one run and the next:
           * the conversation follows its next run as it appears (`carriedByServer`).
           */
          if (carriedByServerRef.current) break;
          /*
           * THE RUN MAY HAVE FINISHED AND ONLY THIS BROWSER LOST IT (#707). An unreachable runtime
           * says nothing about the thread: the answer can be stored. Read it back with the same
           * delays a broken stream uses; when it is whole, the turn is answered, not stopped, and
           * no notice is drawn. A run that did not finish stores no answer, and the notice stands.
           */
          if (outcome === "unreachable" && !turnAnswered(target.messages)) {
            const whole = await readBackFromThread(target, existingMessageIds);
            /*
             * `whole` only says every assistant message already drawn is stored. A run that never
             * answered draws none, and the check then passes over nothing (#707, seen in the r10
             * trace): with no answer in the store either, the turn is cut off and must say so.
             * The read-back has merged the stored rows, so the answer is what `turnAnswered` reads.
             */
            if (
              whole &&
              turnAnswered(target.messages) &&
              unansweredToolCalls(target.messages).size === 0
            ) {
              reportReadBack(target);
              try {
                copilotkit.stopAgent({ agent: target });
              } catch {
                // Nothing left to stop.
              }
              break;
            }
          }
          /*
           * The runtime has no run going, or cannot say: the turn is over here, and it is said.
           * Stopping the agent first is what takes the Stop button down and lets the notice own
           * the line.
           */
          try {
            copilotkit.stopAgent({ agent: target });
          } catch {
            // Nothing left to stop.
          }
          const said =
            outcome === "over"
              ? i18n.t(RUN_ENDED_UNHEARD)
              : i18n.t(RUN_UNREACHABLE);
          turnFailure.current = said;
          setRunError(said);
          setRunErrorStarted(true);
          break;
        }
        /*
         * A STREAM LOST HERE IS NOT A TURN THAT FAILED while the server still has a run going. A
         * phone's connection drops, or the server the run's events came through leaves, and this
         * run's stream ends in an error while the run goes on, or another server carries the turn on
         * in a run of its own. When the server says a run is going, the failure is not said: the turn
         * rejoins the thread and follows that run, and its own end says how the turn went.
         */
        if (
          turnFailure.current !== null &&
          !stoppedByPersonRef.current &&
          (await askRunGoing(runtimeAgentId, channel.threadId)).liveness ===
            "live"
        ) {
          const lost = turnFailure.current;
          turnFailure.current = null;
          awaitingReply.current = false;
          setRunError((shown) => (shown === lost ? null : shown));
          await followServerTurn({
            agent: target,
            agentId: runtimeAgentId,
            threadId: channel.threadId,
            heard: null,
            join: () =>
              whileObserved(target, () =>
                copilotkit.connectAgent({ agent: target }),
              ),
            quietMs: quietRunPeriod.ms,
            stopped: () => stoppedByPersonRef.current,
          });
        }
        /*
         * A RUN THAT ENDED BEFORE THE BOT ANSWERED MAY NOT BE THE END OF THE TURN. The server carries
         * a turn on in a run of its own when the server running it leaves, and this run's stream ends
         * without it, on the last step it answered. The turn follows that run here, the working dot
         * staying on, its steps and its answer streaming in. Not a turn waiting on the person, whose
         * next run starts only when they answer. Asked once, at once: a turn that ended without words
         * is not held up waiting to see whether one comes.
         */
        if (
          endsOnStep(target.messages) &&
          !streamBroke.current &&
          turnFailure.current === null &&
          !stoppedByPersonRef.current &&
          !waitsOnPerson(target)
        ) {
          await followServerTurn({
            agent: target,
            agentId: runtimeAgentId,
            threadId: channel.threadId,
            heard: heardRunId,
            join: () =>
              whileObserved(target, () =>
                copilotkit.connectAgent({ agent: target }),
              ),
            quietMs: quietRunPeriod.ms,
            stopped: () => stoppedByPersonRef.current,
          });
        }
        if (!streamBroke.current || turnFailure.current !== null) break;
        streamBroke.current = false;
        awaitingReply.current = false;
        /*
         * The server may still be running the run whose stream broke here, or carrying the turn on
         * in its next one: followed to its end before the thread is read back, so a turn still going
         * is not answered as cut off and asked again beside the server's own run.
         */
        await followServerTurn({
          agent: target,
          agentId: runtimeAgentId,
          threadId: channel.threadId,
          heard: null,
          join: () =>
            whileObserved(target, () =>
              copilotkit.connectAgent({ agent: target }),
            ),
          quietMs: quietRunPeriod.ms,
          stopped: () => stoppedByPersonRef.current,
        });
        const whole = await readBackFromThread(target, existingMessageIds);
        if (whole) reportReadBack(target);
        const unrun = unansweredToolCalls(target.messages).size > 0;
        if (whole && !unrun) break;
        if (whole && !carriedOn) {
          const answered = repairUnansweredToolCalls(target.messages);
          if (answered !== target.messages)
            target.setMessages(answered as typeof target.messages);
          carriedOn = true;
          // The turn's next run starts in the next pass, after its watch is listening.
          following = null;
          continue;
        }
        setRunError(i18n.t(STREAM_BROKE));
        setRunErrorStarted(true);
        break;
      }
    } finally {
      watching.unsubscribe();
      setRunsInFlight((count) => count - 1);
    }
    /*
     * THE THREAD WAS NOT FREE YET. Delivered nothing, and the line this attempt added is not a
     * message: take it back before retrying, or the queue's second attempt would leave the person's
     * words on screen twice. The queue restores and retries on `StillWorkingError`.
     */
    /*
     * THE THREAD WAS NOT FREE YET. Delivered nothing, and the line this attempt added is not a
     * message: take it back before retrying, or the queue's second attempt would leave the person's
     * words on screen twice. ONLY THAT LINE: the join can have put the other device's message here
     * with a new id while this attempt was refused, and that row is not this attempt's to remove.
     */
    if (threadBusy.current) {
      threadBusy.current = false;
      awaitingReply.current = false;
      if (reused === undefined) {
        takenBackLines.current.add(outgoing.id);
        target.setMessages(
          takeBackAttemptLine(
            target.messages,
            outgoing.id,
          ) as typeof target.messages,
        );
      }
      setRunError(null);
      setRunErrorCode(null);
      setRunNotice(null);
      setFinishChecking(false);
      throw new StillWorkingError();
    }
    if (!started && turnFailure.current === null && awaitingReply.current) {
      awaitingReply.current = false;
      // It never left this browser, so it is not part of the conversation: the words go back in the box.
      for (const message of target.messages) {
        if (message.role === "user" && !existingMessageIds.has(message.id))
          takenBackLines.current.add(message.id);
      }
      target.setMessages(
        target.messages.filter((message) => existingMessageIds.has(message.id)),
      );
      turnFailure.current = NOT_SENT;
      setRunError(NOT_SENT);
      setRunErrorStarted(false);
    }

    /*
     * A TURN THAT DID NOT HAPPEN FAILS THE SEND, which is the only way anything upstream can tell.
     * See `turnFailure` for why the resolved promise above says nothing about that.
     *
     * AFTER the `finally`, not inside the `try`: the run is over either way, so the counter that
     * draws the Stop button must come down before this throws. Throwing from inside would leave
     * `runsInFlight` high for a run that has already ended.
     *
     * WHAT THE THROW REACHES, so it is clear this is a message and not a crash. The composer's
     * `catch` puts the words and the chips back; `conversation-view.tsx` puts a drained queue back
     * as retryable entries carrying their files. Nothing here reports the failure — `runError` was
     * already set from the same `fail` that set this, and the transcript already draws it — so this
     * adds a retry, not a second sentence.
     *
     * THE MESSAGE STAYS ON SCREEN. `deliver` added it above and nothing takes it away: it is what
     * the failed turn WAS, it is what the notice under it is about, and removing it would delete a
     * partial answer that a mid-stream failure had already produced. The restored draft beside it
     * is the retry, the same way a failed composer send has always put its words back while the
     * transcript kept the turn.
     */
    /*
     * EXCEPT A TURN THAT HAD ALREADY DONE SOMETHING. Its message was sent and acted on, so it is
     * not handed back to be sent again: run again, it would repeat what already ran. The notice
     * under it says what went wrong. See `turnDidWork`.
     */
    if (
      turnFailure.current !== null &&
      !turnDidWork(target.messages, existingMessageIds)
    ) {
      throw new Error(turnFailure.current);
    }
    return target.messages
      .filter(
        (message) =>
          message.role === "assistant" && !existingMessageIds.has(message.id),
      )
      .map(messageText)
      .filter(Boolean)
      .join("\n\n");
  };

  /**
   * Send a user turn through the channel, including activity reporting and history repair.
   *
   * Every user turn in this channel goes through here — what the composer sends, the seed from the
   * compose screen, and a button inside a rendered component. That is what makes the counter worth
   * keeping here rather than in the view: the view sees only the turns it started itself, and a
   * queue that drains on the wrong one of those posts a correction into the middle of an answer.
   */
  const say = async (
    text: string,
    attachments: Attachment[] = [],
    /** The message to send for `text`, when it is more than the words: an answer to a question. */
    sent?: Message,
    /** The quote this message answers, captured when it was submitted (#474 review). */
    quoted?: { messageId: string; text: string },
    /**
     * Run the turn over the message already on the thread, without adding a second copy of it
     * (#720 r3). Used by Retry after a refusal, where the person's line is still there unanswered.
     */
    options: {
      reuseLastUserMessage?: boolean;
      messageId?: string;
      onAccepted?: () => void;
    } = {},
  ) => {
    const trimmed = text.trim();
    // A pasted screenshot with no caption is still a message to send: `canSendDraft` already
    // unlocks the button for exactly this case, so refusing it here would leave the button
    // enabled and inert.
    if (!trimmed && attachments.length === 0) return "";

    // Voice and typed requests share this turn boundary, including gaps between frontend tools.
    if (
      turnsRef.current > 0 ||
      agentRef.current.isRunning ||
      turnsGoingAway(channel.id) > 0 ||
      // And while the server carries the last turn on: the next message waits for it to be over.
      carriedByServerRef.current
    ) {
      // Its own kind, so a drained queue tries again once the agent is free (`StillWorkingError`).
      throw new StillWorkingError();
    }

    stoppedByPersonRef.current = false;
    setStoppedByPerson(false);
    setStoppedTurns(new Set());
    setSentHere(true);
    const turn = {};
    turnTokens.current.add(turn);
    turnsRef.current += 1;
    setTurnsInFlight(turnsRef.current);
    if (turnsRef.current === 1) {
      const turnId = newId();
      busyTurnId.current = turnId;
      turnStartedAt.current = Date.now();
      /*
       * DEFERRED PAST THE FRAME THE COMPOSER CLEARS IN. The write is synchronous storage and was
       * landing between the send and the editor's own re-measure, letting the pill keep its grown
       * row for a frame and moving the footer by 8 px (#454d CLS). The memory does not need to be
       * there before the paint; it needs to be there before the turn can be left.
       */
      const startedAt = turnStartedAt.current;
      const messageId = sentMessageId.current;
      window.setTimeout(
        () => rememberTurnStart(channel.id, startedAt, messageId, turnId),
        0,
      );
      noteOwnBusy(channel.id, true);
      void setChannelBusy({ channelId: channel.id, busy: true, turnId });
    }
    try {
      const reply = await deliver(trimmed, attachments, sent, quoted, options);
      /*
       * The person left while this turn was running (holding control of the Bot's browser, say) and the turn went on
       * without this screen. The run-finished subscription that tells the roster what the Bot said went with it, so the
       * reply is reported here.
       */
      if (!onScreen.current) {
        // A turn that said nothing and drew its answer is reported by what it drew.
        const drawn = runReply(
          agentRef.current.messages,
          assistantMessagesBeforeRun.current,
          authoredComponents(),
        );
        reportRef.current(reply || (drawn?.text ?? ""), runtimeAgentId);
      }
      return reply;
    } finally {
      turnsRef.current -= 1;
      setTurnsInFlight(turnsRef.current);
      // Sent from here rather than from an effect on `turnsInFlight`: this runs after unmount, that
      // does not, and the last turn out is what takes the roster's working indicator down.
      if (turnsRef.current === 0) {
        const turnId = busyTurnId.current;
        busyTurnId.current = null;
        turnStartedAt.current = null;
        window.setTimeout(() => forgetTurnStart(channel.id, turnId), 0);
        noteOwnBusy(channel.id, false);
        void setChannelBusy({
          channelId: channel.id,
          busy: false,
          ...(turnId === null ? {} : { turnId }),
        });
      }
      turnTokens.current.delete(turn);
      /*
       * And the conversation open now, if the person came back, reads what this turn stored.
       *
       * A TURN THAT SHARED A FILE READS IT TOO (#559). The live message carries the words and the
       * tool steps; the `file` part that draws the download card is written when the turn is
       * journaled, so without this read the card only appeared after a reload. One read per file
       * turn, not one per turn.
       */
      if (!onScreen.current) {
        turnsNoLongerAway(channel.id, [turn]);
        turnFinishedAway(channel.id);
      } else if (turnSharedFile.current) {
        pendingSharedFile.current = true;
        pullHistoryRef.current?.({ expectNewFile: true });
      }
      turnSharedFile.current = false;
    }
  };

  useEffect(() => {
    /*
     * `laterRun` is a RUN_ERROR from a run of a turn still going here after its first run has
     * finished. A turn that touches the browser is several runs, and `awaitingReply` comes down when
     * the first one ends on its browser step, so a Bot that failed in the run after it (out of time
     * nine steps into a form) ended the turn with its steps on screen and nothing said. Only a
     * RUN_ERROR counts there: the Bot said it failed, where a Stop ends a run as finished, cancelled.
     */
    // The run this page last heard start, live: a run newer than it carried a turn cut off in it on.
    let lastStarted: string | null = null;
    const fail = (message: string, laterRun = false, force = false) => {
      // A run that failed while a carried turn was being replayed is not the turn's last word.
      if (quietReplay.current) return;
      /*
       * A Stop reached `onStop` first and the abort follows; on a reload there is no Stop to see,
       * only the stored abort of a Hermes run. Neither is a sentence the transcript should draw:
       * the run-status row already says Cancelled.
       */
      if (
        /abort/i.test(message) &&
        (stoppedByPersonRef.current || hermesRunStatusRef.current !== null)
      )
        return false;
      /*
       * A BILLING REFUSAL IS THE TURN'S ANSWER (#558): the model was never called, so there is no
       * reply and no other row that would explain the silence. It is shown even when the turn's
       * local bookkeeping has already closed, which is how the out-of-credit run the person saw
       * ended with nothing under their message.
       */
      if (
        !force &&
        !awaitingReply.current &&
        !(laterRun && turnsRef.current > 0)
      )
        return false;
      awaitingReply.current = false;
      // Both halves of one fact: the sentence the transcript shows, and the reason `deliver` throws
      // so the draft behind the turn is restored rather than counted as sent. See `turnFailure`.
      turnFailure.current = message;
      // A turn cut off may be one the server still holds: asked before its Carry on is shown.
      if (isCutOffNotice(message)) askHeld(lastStarted);
      setRunError(message);
      setRunErrorStarted(true);
      return true;
    };
    const tracker = refusalTracker();
    const subscription = agent.subscribe?.({
      onRunStartedEvent: ({ event }) => {
        tracker.reset();
        setRunErrorCode(null);
        noteRunStarted(event.runId);
        if (!quietReplay.current)
          lastStarted = startedRunId(event) ?? lastStarted;
      },
      // The run each call is made in, so a call id a later run reuses is not read as the first one's.
      onToolCallStartEvent: ({ event }) =>
        noteToolCallStarted(event.parentMessageId, event.toolCallId),
      onCustomEvent: ({ event }) => {
        tracker.onCustom(event);
        const phaseSignal = messagePhaseSignal(event);
        if (phaseSignal) {
          const phases = new Map<string, AssistantMessagePhase>([
            [phaseSignal.messageId, phaseSignal.phase],
          ]);
          const next = withMessagePhases(agentRef.current.messages, phases);
          if (next !== agentRef.current.messages) {
            agentRef.current.setMessages(next);
          }
          return;
        }
        const check = finishCheckSignal(event);
        if (check) {
          setFinishChecking(check.checking);
          // A check that also came back empty is this turn's ending; the transcript draws its
          // no-answer notice rather than leaving only the tool call (#608 r2, case 4).
          if (check.empty) setRunError(i18n.t(STOPPED_WITHOUT_REASON));
          return;
        }
        if (event.name !== "openbot.model_fallback") return;
        const notice = accountSwitchNotice(event.value);
        if (notice) setRunNotice(notice);
      },
      // Both surfaces fall back to the same sentence, from the same place, so a person who uses
      // both is not told two different things about the same silence.
      onRunErrorEvent: ({ event }) => {
        setFinishChecking(false);
        const code = (event as { code?: unknown })?.code;
        // A paused Bot's refusal arrives as a run error too, because the run never started; the code
        // is what the transcript draws its sentence and Resume button from (#377, D19).
        const coded =
          typeof code === "string" &&
          (code.startsWith("spending_limit_") || code === "agent_paused")
            ? code === "agent_paused"
              ? { code: "agent_paused", message: "", accounts: false }
              : providerRefusal({ code, message: event?.message })
            : null;
        const refusal = tracker.take() ?? coded;
        /*
         * A RUN THE SERVER REFUSED BECAUSE THE THREAD'S PREVIOUS ONE IS STILL LETTING GO. It did
         * nothing, so there is nothing to report: the message has to go again shortly, and the
         * queue owns that wait. Reporting it as a failed turn held the queue back for ever.
         */
        if (code === "THREAD_ALREADY_RUNNING" && awaitingReply.current) {
          threadBusy.current = true;
          return;
        }
        const waiting = approvalWaitOf(event?.message);
        const row = waiting
          ? conversationOfThread(waiting.threadId)
          : undefined;
        if (
          fail(
            row
              ? i18n.t("He's waiting for your approval in {{name}}", {
                  name: row.name,
                })
              : (refusal?.message ?? stoppedReason(event?.message)),
            true,
            billingFailureIsShown(refusal?.code),
          )
        ) {
          setRunErrorCode(refusal?.code ?? null);
          setRunErrorAccounts(
            refusal?.accounts ?? isModelMissing(event?.message),
          );
          setRunErrorWait(row ? { channelId: row.id, name: row.name } : null);
          /*
           * THE CATALOGUE ALREADY KNOWS, AND THE MENU DOES NOT (#381 N4). A plan refusal is the
           * one signal that a model the picker lists cannot be run, and the server writes it into
           * the account's cooldowns. Read again now, so the row gains "Fora do seu plano" in the
           * session that was refused — not only after a reload.
           */
          if (refetchCatalogueAfter(refusal))
            void queryClient.invalidateQueries({
              queryKey: modelKeys.catalogue,
            });
        }
      },
      onRunFailed: ({ error }) => {
        /*
         * Not the Bot failing: the run's stream reached this browser out of shape, in any run of a
         * turn going here. The turn reads it back from the thread once its runs are over (`deliver`).
         * Passed to `fail` it was the AG-UI rule's own words under the turn, and in a run after the
         * turn's first, nothing at all.
         */
        if (
          isBrokenStream(error) &&
          (awaitingReply.current || turnsRef.current > 0)
        ) {
          streamBroke.current = true;
          return;
        }
        /*
         * A LATER RUN OF A TURN STILL GOING HERE, started from this browser with a step's result (a
         * file it saved). Its failure used to be dropped as if it were Stop, so a turn whose back end
         * stopped answering part way ended with nothing said. Said now, unless the person stopped it.
         * See `laterRunFailure`.
         */
        if (!awaitingReply.current && turnsRef.current > 0) {
          if (stoppedHere.current) return;
          const said = laterRunFailure(error);
          if (said) fail(said, true);
          return;
        }
        const refusal = proxyRefusal(error);
        const waiting = approvalWaitOf(error);
        const row = waiting
          ? conversationOfThread(waiting.threadId)
          : undefined;
        if (
          fail(
            row
              ? i18n.t("He's waiting for your approval in {{name}}", {
                  name: row.name,
                })
              : (refusal?.message ?? stoppedReason(error)),
            false,
            billingFailureIsShown(refusal?.code),
          )
        ) {
          setRunErrorCode(refusal?.code ?? null);
          setRunErrorAccounts(refusal?.accounts ?? isModelMissing(error));
          setRunErrorWait(row ? { channelId: row.id, name: row.name } : null);
        }
      },
      onRunFinishedEvent: ({ event }) => {
        setFinishChecking(false);
        /*
         * A run the server stopped to ask the person (an app's call OpenBot asks about) draws its
         * card now, not on the inbox's next poll, as a computer step's does.
         */
        if (
          (event as { outcome?: { type?: unknown } } | undefined)?.outcome
            ?.type === "interrupt" ||
          // And a run that ended on a question to the person, the same way.
          askedSinceLastMessage(agent.messages)
        )
          void queryClient.invalidateQueries({ queryKey: ["approvals"] });
        const wasOurs = awaitingReply.current;
        awaitingReply.current = false;
        /*
         * EVERY RUN OF A TURN STILL GOING HERE, not only its first. A turn that touches the browser
         * is several runs: the first ends on the call the browser answers (a click, a card waiting on
         * the person) and has said nothing yet, and the answer comes in a later run of the same turn.
         * Told only about the first, the roster kept the person's message as the last thing said, and
         * a task's list read their own words as its outcome.
         */
        if (!wasOurs && turnsRef.current === 0) return;

        // Its words, or what it drew when it said nothing: a drawn answer is a reply too.
        const reply = runReply(
          agent.messages,
          assistantMessagesBeforeRun.current,
          authoredComponents(),
        );
        if (!reply || reply.id === reportedReply.current) return;
        reportedReply.current = reply.id;
        reportRef.current(reply.text, runtimeAgentId);
      },
    });
    return () => subscription?.unsubscribe();
  }, [agent, runtimeAgentId, askHeld]);

  /** Stable reference for effects and component callbacks. */
  const botName = botProfile?.name ?? channel.name;
  const botSeed = botProfile?.avatarSeed || runtimeAgentId;

  sayRef.current = say;

  /** Try the last turn again through the same send path the composer uses. */
  /*
   * Whether the Bot is paused, for the retry line (#384, N9): a paused Bot cannot run, so "Try
   * again" would only take a 409. The same cache entry the strip above reads.
   */
  const pausedBot = useQuery(botLifecycleQueryOptions(runtimeAgentId));
  /*
   * WHO THIS CONVERSATION'S BOT IS WAITING FOR (#473), read rather than taken from the route's
   * snapshot: `channel` is a prop, so its `work` is whatever the page load found. The hop queue
   * moves while the person watches, and a hop settled across a reload is the ordinary case.
   */
  const conversation = useQuery({
    ...channelQueryOptions(channel.id),
    refetchInterval: (query) =>
      (query.state.data?.work?.length ?? 0) > 0 ? 2_000 : false,
  });
  const resumeBot = useMutation(setBotPausedMutationOptions(queryClient));
  /*
   * The hops this conversation is waiting on (#602). The person's Stop used to reach only the
   * asking run; the helper kept working out of sight and its answer — and the raw stop result the
   * harness printed — landed after they asked for silence. One Stop now ends each queued or running
   * hop too.
   */
  const stopHop = useMutation(stopHandoffMutationOptions(queryClient));
  /** The last thing the person asked, which is what Retry repeats (#720). */
  const lastRequestText = useCallback((): string | null => {
    const lastUser = [...agentRef.current.messages]
      .reverse()
      .find(
        (message) =>
          message.role === "user" &&
          !isInternalMessageId(message.id) &&
          messageText(message).trim(),
      );
    return lastUser ? messageText(lastUser) : null;
  }, []);
  const retryLastTurn = useCallback(() => {
    if (turnsRef.current > 0 || agentRef.current.isRunning) return;
    const last = lastRequestText();
    if (!last) return;
    /*
     * THE REFUSED TURN LEFT THE PERSON'S LINE UNANSWERED ON THE THREAD (#720 r3). Running the turn
     * again over it is the retry; appending the same words would keep a second copy in the history.
     * A turn that did say something after the request (an error, a partial answer) is the old path:
     * there the request is already answered on screen and repeating it is a new message.
     */
    const reuseLastUserMessage = !turnAnswered(agentRef.current.messages);
    void sayRef
      .current(last, [], undefined, undefined, { reuseLastUserMessage })
      .catch(() => undefined);
  }, [lastRequestText]);

  const stopTask = () => {
    awaitingReply.current = false;
    stoppedHere.current = true;
    stopEpoch.current++;
    stoppedByPersonRef.current = true;
    setStoppedByPerson(true);
    /*
     * One Stop is the whole turn, including what it handed to another Bot (#602). The server route
     * marks the queue row and aborts the addressed Bot's running turn on this replica; another
     * replica's renewal sees the row gone. The row's own Stop button remains for a single hop.
     */
    for (const hop of conversation.data?.work ?? channel.work ?? []) {
      if (hop.kind === "handoff" && hop.state !== "failed") {
        stopHop.mutate({ agentId: runtimeAgentId, id: hop.key });
      }
    }
    const turnId = busyTurnId.current;
    if (turnId !== null) {
      // Bounded like the server's set: a screen left open for days must not grow for ever.
      setStoppedTurns((previous) => {
        const next = new Set(previous).add(turnId);
        return next.size <= 32 ? next : new Set([...next].slice(-32));
      });
    }
    copilotkit.stopAgent({ agent });
    /*
     * A TURN THE SERVER IS CARRYING ON IS STOPPED WHEREVER IT IS. Between one run and the next no run
     * is going, so the Stop above reaches nothing, and the turn would go on with the person having
     * pressed Stop. The server's stop for the thread takes it off its queue, and reaches a run going
     * too. The conversation stops reading as working at once; a Stop the server refused says so.
     */
    const carried = channel.work?.find(
      (entry) => isTurnWork(entry) && entry.key !== stoppedCarried,
    );
    const stopKey = carried?.key ?? null;
    if (stopKey === null || !agent.threadId) return;
    setStoppedCarried(stopKey);
    const routed =
      (agent as { runtimeAgentId?: string }).runtimeAgentId ?? agent.agentId;
    if (!routed) return;
    // The runtime's refusal is written for a program ("Thread access denied"): a person reads theirs.
    stopCarriedTurn(routed, agent.threadId).catch(() => {
      setStoppedCarried((stopped) => (stopped === stopKey ? null : stopped));
      setRunError(STOP_FAILED);
    });
  };

  /**
   * Component buttons speak as user turns without forcing every transcript card to re-render.
   *
   * The rejection is swallowed HERE rather than left to the void, and that is not a style choice:
   * `say` throws on a failed turn now (see `turnFailure`), and a voided promise with nothing on the
   * end of it is an unhandled rejection — in this repository's test runner, a failure attributed to
   * whichever test happened to be running when it surfaced. There is nothing to restore for this
   * caller either way: the words came from a button inside a rendered card, not from a box somebody
   * is still holding, and the failed turn is already reported by `runError` under the transcript.
   */
  const askFromComponent = useCallback((text: string) => {
    void sayRef.current(text).catch(() => undefined);
  }, []);

  /**
   * Send the create-channel seed once. No waiting of its own: `say` owns that for every turn, and a
   * second copy of the ordering here was the one that could disagree with it.
   */
  useEffect(() => {
    const pending = seedRef.current;
    if (!pending) return;
    seedRef.current = null;

    // Swallowed for the reason `askFromComponent` above records: `say` throws on a failed turn, and
    // the seed has no box to go back into — it was typed on a screen that has already navigated
    // away. The transcript keeps the seeded message and the notice under it says what happened.
    // A `/` skill is still at the start of its words, where the server finds it.
    void sayRef
      .current(
        typeof pending.seed.content === "string" ? pending.seed.content : "",
        pending.attachments,
      )
      .catch(() => undefined);

    // Keep `seed` in state; transcriptMessages gives it up once the agent holds a user turn.
  }, []);

  const visibleRunStatus = visibleHermesRunStatus(
    stoppedByPerson,
    hermesRunStatus,
  );
  const visibleRunError = visibleTurnFailure(runError, visibleRunStatus);
  /**
   * What the face in the header should say: the run's own status wins over the roster, a question
   * or approval is the person's turn, and a turn that just ended holds "finished" for a moment.
   */
  /*
   * A TURN CUT OFF PART WAY IS NOT STILL WORKING (#422). The notice says the runtime has no run
   * going, and the agent's own `isRunning` can stay true while a stream that will never answer is
   * still open; the composer's "… is working" line and the Stop beside it would both be about work
   * that has already stopped. `visibleRunError` is what the transcript draws, so it is what decides.
   *
   * Set before `visibleRunError` is used, and only for the notices that say the turn is over: a
   * refusal leaves the person's own message unsent and has its own line.
   */
  /*
   * NOT A TURN CUT OFF HERE WHILE THE SERVER CARRIES IT ON: the conversation reads as working, with
   * no Carry on, and the notice returns only if the carried turn ends without finishing. Nor while
   * this page is still asking whether the server holds the turn just cut off (`askingHeld`).
   */
  const cutOffWhileCarried =
    visibleRunError !== null &&
    (carriedByServer || askingHeld) &&
    isCutOffNotice(visibleRunError);
  const shownRunError = cutOffWhileCarried ? null : visibleRunError;
  const cutOff = isCutOffNotice(shownRunError);
  /*
   * WHETHER SOMETHING IS ACTUALLY RUNNING, as opposed to merely holding the queue (#465).
   *
   * `agent.isRunning` is true for the whole replay of a thread's history — `connectAgent` sets it
   * for the join, not for a run — so a conversation opened with nothing in flight has it true from
   * the first pulse to the join's deadline. Drawing "… is working" from that showed the line on
   * every open, for a run that did not exist; the face and the learning events were reading the
   * same false signal.
   *
   * `replaying` is the door the Stop already uses for exactly this (`channel-chat.tsx`, ported from
   * CopilotKit/OpenBot #1535): true while the join reconstructs history and finds no turn going, and
   * cleared by `onAnswering` the moment the join turns out to carry the Bot's answer — so a
   * conversation where the agent IS answering lights the line as soon as its first event lands.
   *
   * The composer's own `pending` keeps the older, wider value on purpose: it gates sending while the
   * join runs, which is a different question from what to show.
   */
  const busyTurns = conversation.data?.busyTurns ?? [];
  const working = isTurnWorking({
    cutOff,
    activeTurnIds: busyTurns,
    stoppedTurnIds: stoppedTurns,
    stoppedWithoutId: stoppedByPerson,
    busyWithoutId: conversation.data?.busy === true && busyTurns.length === 0,
    agentRunning: agent.isRunning === true,
    replaying,
    turnsInFlight,
    turnsAway,
    carryingOn,
  });
  /*
   * A local preview is never the final transcript: once the turn is no longer working, it goes. The
   * real line, when it came, is already in the agent and the render above has already dropped the
   * preview; this only clears the state.
   */
  useEffect(() => {
    if (!followingPreview || working) return;
    const timer = window.setTimeout(() => setFollowingPreview(null), 2_000);
    return () => window.clearTimeout(timer);
  }, [followingPreview, working]);
  const learning = useLearningEvents(channel.threadId, working);
  const [justFinished, setJustFinished] = useState(false);
  const wasWorking = useRef(working);
  useEffect(() => {
    if (wasWorking.current && !working && !visibleRunError) {
      wasWorking.current = working;
      setJustFinished(true);
      const timer = setTimeout(() => setJustFinished(false), 2400);
      return () => clearTimeout(timer);
    }
    wasWorking.current = working;
  }, [working, visibleRunError]);
  /*
   * READ THE TAB'S OWN MEMORY ONCE, for the turn this screen is re-entering. The local turn keeps
   * the ref above and never touches this state, so the send does not add a render mid-submit; the
   * ref is what draws the clock while this device's turn runs.
   */
  useEffect(() => {
    if (restoredOnce.current) return;
    /*
     * A LOCAL TURN KEEPS THE REF; it must not also set this state. The restored clock has nothing
     * to add while the ref already knows the start, and the send must not gain a render on the way.
     */
    if (turnsInFlight > 0 || turnStartedAt.current !== null) {
      restoredOnce.current = true;
      return;
    }
    const lastUserId =
      agent.messages.findLast(
        (message) =>
          message.role === "user" && !isInternalMessageId(message.id),
      )?.id ?? null;
    const activeTurnIds = conversation.data?.busyTurns ?? [];
    if (!lastUserId && activeTurnIds.length === 0) return;
    restoredOnce.current = true;
    const restored = restoredTurnStart(channel.id, {
      messageId: lastUserId,
      activeTurnIds,
    });
    if (restored !== null) setRestoredStart(restored);
  }, [agent.messages, channel.id, conversation.data?.busyTurns, turnsInFlight]);
  /*
   * THE RESTORED START BELONGS TO THE TURN IT WAS READ FOR. Once the line is down, the next turn —
   * this device's or another's, which has no start of its own — must not inherit the old clock.
   */
  useEffect(() => {
    if (!working) setRestoredStart(null);
  }, [working]);
  const faceState: FaceState =
    visibleRunStatus === "waiting_approval" || question || carryingOn
      ? "waiting"
      : visibleRunError ||
          visibleRunStatus === "failed" ||
          visibleRunStatus === "timeout"
        ? "error"
        : working
          ? "working"
          : justFinished
            ? "done"
            : "idle";
  const reportFaceState = useRef(onFaceState);
  reportFaceState.current = onFaceState;
  useEffect(() => {
    reportFaceState.current?.(faceState);
  }, [faceState]);

  /*
   * WHAT A STORED 👍 OR ✅ DOES, from the conversation as it stands at that moment (#481).
   *
   * THE LAST THING SAID, not merely the last row in the agent's array: a turn leaves activity,
   * reasoning and tool rows behind it, and those are not a message a person reacts to. The last
   * conversational row is what decides; a tool call or a person's later words still sit there and
   * still block the turn. `replaying` is a busy state of its own here: during the join the agent
   * reports itself running and a turn started then would race the history coming in.
   *
   * THE WAITING SIDE HAS TWO SOURCES, and the split is the review's (#481 v2):
   *   - the inbox is the truth for the approvals the SERVER answers. Its Bot stops on an interrupt
   *     that stays on the agent after the person decides, so `pendingInterrupts` cannot say whether
   *     one still waits; `pendingApprovalForThread` and `conversationQuestion` read the request.
   *   - any interrupt that is NOT server-owned is a wait the agent itself holds (the Hermes card);
   *     `serverOwnedInterrupt` is what tells them apart, and the server-owned ones are ignored here
   *     precisely because they stay pending after they are answered.
   * `askedSinceLastMessage` is the second half of `waitingQuestion`: the inbox polls, and a Bot that
   * just asked must not be sent a turn as if it had asked nothing.
   *
   * THE INBOX IS READ AGAIN BEFORE THE TURN. It polls every 10 s, and the person can decide or be
   * asked inside that window; a decision on what the screen happened to hold would open a turn on a
   * card that is still open. A read that fails opens nothing. Everything is read again after the
   * await, because the conversation can have moved while the request was in flight.
   */
  const reactionGate = useRef({
    turnsAway,
    carryingOn,
    replaying,
    visibleRunStatus,
  });
  reactionGate.current = { turnsAway, carryingOn, replaying, visibleRunStatus };
  answerReaction.current = async (messageId, emoji, stored) => {
    /*
     * A READ-ONLY CONVERSATION IS NOT ANSWERED (#481). A customer conversation draws the transcript
     * and no composer; a 👍 there is a remark on somebody's message, not the operator joining in.
     * The reaction is still stored by the route above; only the turn is refused.
     */
    if (!channel.active || channel.delivery) return;
    if (decidingReaction.current) return;
    const busyNow = () => {
      const gate = reactionGate.current;
      return (
        turnsRef.current > 0 ||
        (agentRef.current.isRunning && !gate.replaying) ||
        gate.turnsAway > 0 ||
        gate.carryingOn ||
        gate.replaying
      );
    };
    /*
     * THE CHEAP GATES FIRST, so a 🔥 or an old message costs no inbox read. `waiting: false` here is
     * not a decision about a wait; the fresh inbox below is.
     */
    const before = transcriptMessages(agentRef.current.messages, seed);
    if (
      !shouldAnswer({
        emoji,
        remove: !stored,
        messageId,
        lastMessage: lastConversationalMessage(before),
        busy: busyNow(),
        waiting: false,
      })
    )
      return;
    decidingReaction.current = true;
    try {
      const inbox = await queryClient
        .fetchQuery({ ...approvalInboxOptions(), staleTime: 0 })
        .catch(() => undefined);
      if (!inbox) return;
      const after = transcriptMessages(agentRef.current.messages, seed);
      const waiting =
        conversationQuestion(inbox, channel.id, channel.threadId) !==
          undefined ||
        pendingApprovalForThread(inbox, channel.threadId) ||
        carryingOnAfterApproval(inbox, channel.threadId) ||
        askedSinceLastMessage(agentRef.current.messages) ||
        reactionGate.current.visibleRunStatus === "waiting_approval" ||
        (agentRef.current.pendingInterrupts ?? []).some(
          (interrupt) => !serverOwnedInterrupt(interrupt),
        );
      if (
        !shouldAnswer({
          emoji,
          remove: !stored,
          messageId,
          lastMessage: lastConversationalMessage(after),
          busy: busyNow(),
          waiting,
        })
      )
        return;
      /*
       * The emoji IS the turn's words, so the bubble that appears says why the Bot answered. A turn
       * that fails is already reported by `runError` under the transcript; this send has no box to
       * put the words back into, so the rejection is swallowed as `askFromComponent` does.
       */
      await sayRef.current(emoji).catch(() => undefined);
    } finally {
      decidingReaction.current = false;
    }
  };

  /*
   * THE PREVIEW IS THE CACHED TAIL, AND ONLY UNTIL THE SERVER'S PAGE IS IN THE AGENT (#610 r2).
   * A replay in flight (`agent.isRunning`) is left alone, and so is an agent that already holds
   * lines: the cache never sits over the live conversation.
   */
  const previewing =
    ((remoteAsleep && agent.messages.length === 0) || !historyApplied) &&
    cachedTranscript !== null &&
    /*
     * A SEND ENDS THE PREVIEW (#610 r3). It puts the person's message on the agent before the
     * history read has landed; keeping the cached tail over that hid the message they just sent.
     *
     * THE JOIN'S REPLAY DOES NOT (CEO, 05/12). Going back to a conversation, the server replays its
     * whole last turn — Pixel's had 270 lines — while the cache holds only the last 20. The replay's
     * first lines (the question, the first steps) were never in the cache, so a rule of "only lines
     * the cache lacks end the preview" still ended it about a second in, and the screen went from the
     * conversation to the loading placeholder until the history read landed. The history read is
     * what replaces the preview; until then the cached tail stays.
     */
    !sentHere;

  const canvas = useContext(CanvasContext);
  const rawSourceMessages =
    previewing && cachedTranscript ? cachedTranscript.messages : agent.messages;
  const rawLastMessage = rawSourceMessages[rawSourceMessages.length - 1];
  const rawLastContent =
    rawLastMessage && "content" in rawLastMessage
      ? rawLastMessage.content
      : undefined;
  const rawLastToolCalls =
    rawLastMessage && "toolCalls" in rawLastMessage
      ? rawLastMessage.toolCalls?.length
      : undefined;
  const rawLastToolArgs =
    rawLastMessage &&
    "toolCalls" in rawLastMessage &&
    rawLastMessage.toolCalls &&
    rawLastMessage.toolCalls.length > 0
      ? rawLastMessage.toolCalls[rawLastMessage.toolCalls.length - 1]?.function
          ?.arguments
      : undefined;
  const canvasTranscriptCacheRef = useRef<{
    active: boolean;
    source: readonly Message[];
    length: number;
    lastId: string | undefined;
    lastContent: unknown;
    lastToolCalls: number | undefined;
    lastToolArgs: string | undefined;
    seed: typeof seed;
    result: readonly Message[];
  } | null>(null);
  const prevCanvasCache = canvasTranscriptCacheRef.current;
  let canvasTranscript: readonly Message[];
  if (
    prevCanvasCache &&
    prevCanvasCache.active === Boolean(canvas) &&
    prevCanvasCache.source === rawSourceMessages &&
    prevCanvasCache.length === rawSourceMessages.length &&
    prevCanvasCache.lastId === rawLastMessage?.id &&
    prevCanvasCache.lastContent === rawLastContent &&
    prevCanvasCache.lastToolCalls === rawLastToolCalls &&
    prevCanvasCache.lastToolArgs === rawLastToolArgs &&
    prevCanvasCache.seed === seed
  ) {
    canvasTranscript = prevCanvasCache.result;
  } else {
    canvasTranscript = canvas
      ? transcriptMessages(rawSourceMessages, seed)
      : [];
    canvasTranscriptCacheRef.current = {
      active: Boolean(canvas),
      source: rawSourceMessages,
      length: rawSourceMessages.length,
      lastId: rawLastMessage?.id,
      lastContent: rawLastContent,
      lastToolCalls: rawLastToolCalls,
      lastToolArgs: rawLastToolArgs,
      seed,
      result: canvasTranscript,
    };
  }
  const effectiveMessageTimes = useMemo(
    () =>
      previewing && cachedTranscript
        ? { ...messageTimes, ...cachedTranscript.messageTimes }
        : messageTimes,
    [previewing, cachedTranscript, messageTimes],
  );
  const displayMessagesCacheRef = useRef<{
    previewing: boolean;
    cachedTranscript: typeof cachedTranscript;
    threadId: string;
    source: readonly Message[];
    length: number;
    lastId: string | undefined;
    lastContent: unknown;
    lastToolCalls: number | undefined;
    lastToolArgs: string | undefined;
    settledVersion: number;
    seed: typeof seed;
    followingPreview: typeof followingPreview;
    voiceEntries: typeof voiceArchive.entries;
    result: readonly Message[];
  } | null>(null);
  const prevDisplayCache = displayMessagesCacheRef.current;
  let displayMessages: readonly Message[];
  if (
    prevDisplayCache &&
    prevDisplayCache.previewing === previewing &&
    prevDisplayCache.cachedTranscript === cachedTranscript &&
    prevDisplayCache.threadId === channel.threadId &&
    prevDisplayCache.source === agent.messages &&
    prevDisplayCache.length === agent.messages.length &&
    prevDisplayCache.lastId === rawLastMessage?.id &&
    prevDisplayCache.lastContent === rawLastContent &&
    prevDisplayCache.lastToolCalls === rawLastToolCalls &&
    prevDisplayCache.lastToolArgs === rawLastToolArgs &&
    prevDisplayCache.settledVersion === settledVersion &&
    prevDisplayCache.seed === seed &&
    prevDisplayCache.followingPreview === followingPreview &&
    prevDisplayCache.voiceEntries === voiceArchive.entries
  ) {
    displayMessages = prevDisplayCache.result;
  } else {
    displayMessages = withVoiceChats(
      (() => {
        const base = transcriptMessages(
          previewing && cachedTranscript
            ? cachedTranscript.messages
            : withSettled(channel.threadId, agent.messages),
          seed,
        ).map(shownAnswer);
        return withFollowingPreview(
          base,
          followingPreview,
          followingBaseIds.current,
        );
      })(),
      voiceArchive.entries,
    );
    displayMessagesCacheRef.current = {
      previewing,
      cachedTranscript,
      threadId: channel.threadId,
      source: agent.messages,
      length: agent.messages.length,
      lastId: rawLastMessage?.id,
      lastContent: rawLastContent,
      lastToolCalls: rawLastToolCalls,
      lastToolArgs: rawLastToolArgs,
      settledVersion,
      seed,
      followingPreview,
      voiceEntries: voiceArchive.entries,
      result: displayMessages,
    };
  }

  const routineProp = useMemo(
    () =>
      channel.active
        ? { agentId: runtimeAgentId, channelId: channel.id }
        : undefined,
    [channel.active, runtimeAgentId, channel.id],
  );
  const contextModel = shownOption?.id ?? shownModel?.model;
  const contextProvider = shownOption?.vendor ?? shownOption?.provider;
  const contextWindow = shownOption?.contextWindow;
  const contextEngine =
    agentDetail.data?.model?.provider === "claude-code" ||
    agentDetail.data?.model?.provider === "codex"
      ? agentDetail.data.model.provider
      : undefined;
  const contextRevision = agent.messages.length;
  const contextProp = useMemo(
    () =>
      channel.active && channel.threadId
        ? {
            threadId: channel.threadId,
            agentId: runtimeAgentId,
            model: contextModel,
            provider: contextProvider,
            modelWindow: contextWindow,
            // The plan's own runtime compacts for itself; the window is then read-only.
            engine: contextEngine,
            revision: contextRevision,
          }
        : undefined,
    [
      channel.active,
      channel.threadId,
      runtimeAgentId,
      contextModel,
      contextProvider,
      contextWindow,
      contextEngine,
      contextRevision,
    ],
  );
  const lastReadAt = useMemo(
    () => conversationOfThread(channel.threadId)?.lastReadAt ?? null,
    [channel.threadId],
  );
  const newerProp = useMemo(
    () =>
      newerReadFailed
        ? {
            retry: () => {
              setNewerReadFailed(false);
              newsRetry.current?.();
            },
          }
        : undefined,
    [newerReadFailed],
  );
  const botOf = useCallback(
    (botId: string) => agentProfiles?.find((profile) => profile.id === botId),
    [agentProfiles],
  );
  const workingNode = useMemo(
    () =>
      agent.isRunning || turnsInFlight > 0 ? null : (
        <>
          {channel.mainAgentId ? (
            <MainRunsBar agentId={channel.mainAgentId} />
          ) : null}
          {readingAnswer ? (
            <ProgressRow
              label={`${botName} is reading your answer…`}
              media={
                <AbstractAvatar
                  imageUrl={botProfile?.avatarImageUrl}
                  name={botName}
                  seed={botSeed}
                  size={20}
                />
              }
            />
          ) : null}
          <ChannelWorkRows botOf={botOf} work={channel.work} />
        </>
      ),
    [
      agent.isRunning,
      botName,
      botOf,
      botProfile?.avatarImageUrl,
      botSeed,
      channel.mainAgentId,
      channel.work,
      readingAnswer,
      turnsInFlight,
    ],
  );
  const submitStateRef = useRef({
    replyTo,
    setReplyTo,
    enqueueWhileAsleep,
    runModel,
    waitingQuestion,
    answerTo,
  });
  submitStateRef.current = {
    replyTo,
    setReplyTo,
    enqueueWhileAsleep,
    runModel,
    waitingQuestion,
    answerTo,
  };
  const handleSubmit = useCallback(async (draft: ComposerDraft) => {
    const state = submitStateRef.current;
    if (isRemoteComputerAsleep()) {
      const { quoted } = takeQuote(state.replyTo);
      await state.enqueueWhileAsleep(draft, quoted);
      state.setReplyTo(undefined);
      return;
    }
    /*
     * THE QUOTE IS TAKEN HERE, ONCE, AND CLEARED AT THE SAME MOMENT (#474 review).
     *
     * Taking it at submit, rather than reading state inside `deliver`, is what makes the
     * quote belong to THE MESSAGE: `deliver` runs after the gates and after a queued
     * drain, and by then the composer may be answering something else entirely. Clearing
     * it here — not a ref, not later — is what stops every message after a reply from
     * going out as a reply to the same one, which is exactly what the first version did.
     */
    const { quoted } = takeQuote(state.replyTo);
    state.setReplyTo(undefined);
    await state.runModel.beforeSend();
    // `draft.agentId` carries the @mentioned coworker, but nothing routes on it yet: this
    // channel is pinned to one `runtimeAgentId` for the life of its thread, so honouring a
    // per-message mention is a change to that binding, not to the composer.
    //
    // An answer is words only: a draft carrying files or a `/` skill is sent as a turn. The
    // skill stays at the start of the words as `/<command>`, where the server finds it and
    // gives the Bot its instructions (server/src/plugins/picked-skill.ts).
    const asked =
      draft.attachments.length === 0 && draft.commandIds.length === 0
        ? await state.waitingQuestion()
        : undefined;
    if (asked) {
      await state.answerTo(draft.text, asked);
      draft.onAccepted?.();
      return;
    }
    await sayRef.current(draft.text, draft.attachments, undefined, quoted, {
      messageId: draft.messageId,
      onAccepted: draft.onAccepted,
    });
  }, []);
  const stopTaskRef = useRef(stopTask);
  stopTaskRef.current = stopTask;
  const handleStop = useCallback(() => {
    stopTaskRef.current();
  }, []);
  const agentOptions = useMemo(
    () => toAgentOptions(agentProfiles, channel.agentIds),
    [agentProfiles, channel.agentIds],
  );
  const introNode = useMemo(
    () =>
      /* From the roster this screen already reads; nothing while it loads. */
      botProfile ? <ConversationIntro agent={botProfile} /> : undefined,
    [botProfile],
  );

  return (
    // Activity renderers resolve their agent through this SDK context. It must match useAgent's
    // channel instance so an action continues this thread instead of looking for a default agent.
    <CopilotChatConfigurationProvider
      agentId={localAgentId}
      threadId={channel.threadId}
    >
      <ConversationProvider ask={askFromComponent}>
        <div className="relative isolate flex min-h-0 min-w-0 flex-1 flex-col">
          <VoiceCallWidget
            call={call}
            name={botProfile?.name ?? channel.name}
            avatarImageUrl={botProfile?.avatarImageUrl}
            avatarSeed={botProfile?.avatarSeed ?? runtimeAgentId}
            taskRunning={agent.isRunning || runsInFlight > 0}
          />
          {canvas ? (
            <CanvasHost
              agentId={localAgentId}
              live={(agent.isRunning && !replaying) || carriedByServer}
              messages={canvasTranscript}
              onOpen={canvas.open}
              threadId={channel.threadId}
            />
          ) : null}
          <ConversationView
            // Remounted per conversation, so opening one puts the caret in its composer once.
            autoFocus
            currentUserId={currentUser.data?.id ?? null}
            interruptOnQueue={finishChecking}
            messageTimes={effectiveMessageTimes}
            focusMessageId={focusMessageId}
            lastReadAt={lastReadAt}
            hasEarlier={earlierCursor !== null}
            loadingEarlier={loadingEarlier}
            earlierError={earlierError}
            onLoadEarlier={handleLoadEarlier}
            threadId={channel.threadId}
            learningEvents={learning.data ?? EMPTY_LEARNING_EVENTS}
            {...(onOpenFile ? { onOpenFile } : {})}
            {...(onOpenHostFile ? { onOpenHostFile } : {})}
            // The clock beside `+`: a routine for the Bot this conversation talks to, posting here.
            routine={routineProp}
            context={contextProp}
            voiceCall={voiceCallProp}
            agents={agentOptions}
            channelId={channel.id}
            {...(channel.projectId ? { projectId: channel.projectId } : {})}
            starterSuggestions={
              channel.agentIds.length === 1 ? (
                <StarterSuggestions
                  agentId={runtimeAgentId}
                  channelId={channel.id}
                  disabled={
                    !channel.active ||
                    historyLoading ||
                    agent.isRunning ||
                    turnsInFlight > 0 ||
                    carryingOn ||
                    carriedByServer ||
                    Boolean(question) ||
                    call.active ||
                    runModel.saving
                  }
                  onSelect={async (text) => {
                    await runModel.beforeSend();
                    // The transcript already reports a failed turn through runError.
                    await sayRef.current(text).catch(() => undefined);
                  }}
                />
              ) : undefined
            }
            intro={introNode}
            /*
             * WHAT TO SHOW, not what holds the queue (#465). `pending` carries `agent.isRunning`,
             * which is true for the whole replay of a thread's history, so every open drew "… is
             * working" for a run that did not exist. `isWorking` is the same fact the face and the
             * learning events read.
             */
            isWorking={working}
            workingStartedAt={
              turnsInFlight > 0 ? turnStartedAt.current : restoredStart
            }
            /* The hops and routines this conversation waits on, from the server (#473). */
            work={conversation.data?.work}
            /*
             * The transcript's own indicator, which is a different question from the composer's line
             * and keeps the widest value it always had (#422): a turn cut off part way is over, and
             * nothing under it may say the agent is still working.
             */
            busy={
              !stoppedByPerson &&
              !cutOff &&
              (agent.isRunning ||
                turnsInFlight > 0 ||
                turnsAway > 0 ||
                carryingOn ||
                carriedByServer)
            }
            // The `/` menu exposes only skills granted to this Bot, read when the menu opens.
            commands={skillCommands}
            commandsLoading={skillCommandsLoading}
            onComposerFocus={wantSkills}
            onCommandsOpen={wantSkills}
            noModel={
              botProfile?.runsOnOpenBotModel === true &&
              models.data?.usable === false
            }
            modelMenu={
              <ConversationModelMenu
                canEditAgent={agentDetail.data?.canManage === true}
                catalogue={
                  botProfile?.runsOnOpenBotModel ? models.data : undefined
                }
                disabled={!channel.active}
                onChange={chooseModel}
                onAddAccount={() =>
                  void navigate({
                    search: { add: "1" },
                    to: "/settings/ai",
                  })
                }
                value={shownModel}
              />
            }
            // Readiness is handled by `say`; deletion is the only disabled-chat state.
            disabled={!channel.active}
            readOnly={
              channel.delivery ? (
                <div
                  className="mt-auto w-full border-t px-5 py-4 text-sm text-muted-foreground"
                  role="status"
                >
                  {i18n.t(
                    "This is a customer conversation. The agent answers; you read along.",
                  )}
                </div>
              ) : undefined
            }
            messages={displayMessages}
            attached={
              question && channel.active ? (
                <QuestionNotice
                  avatarImageUrl={botProfile?.avatarImageUrl}
                  avatarSeed={botSeed}
                  botName={botName}
                  onAnswered={answerTo}
                  question={question}
                />
              ) : undefined
            }
            quoted={
              replyTo ? (
                /*
                 * INSIDE THE CAPSULE (#487 review): the strip is the box's top line, not a drawer
                 * behind it. The 3px bar is its own element, straight, in the primary colour; a
                 * border on a rounded card gave the crooked edge the review saw.
                 */
                <div
                  className="flex min-w-0 items-stretch gap-2 py-1 pl-2"
                  data-testid="composer-reply"
                >
                  <span
                    aria-hidden
                    className="w-[3px] shrink-0 rounded-[1px] bg-primary"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-semibold text-[13px] leading-5">
                      {i18n.t("Replying to {{name}}", { name: botName })}
                    </p>
                    <p className="truncate text-muted-foreground text-xs">
                      {replyTo.text}
                    </p>
                  </div>
                  <Button
                    aria-label={i18n.t("Cancel reply")}
                    className="relative size-8 shrink-0 self-center after:absolute after:-inset-1.5 after:content-['']"
                    onClick={() => setReplyTo(undefined)}
                    size="icon"
                    variant="ghost"
                  >
                    <IconX aria-hidden className="size-4" />
                  </Button>
                </div>
              ) : undefined
            }
            notice={
              /*
               * Two things can be worth saying at once — a deleted coworker and a history with holes in
               * it — and they are independent, so neither is an `else` for the other.
               */
              <>
                {remoteAsleep ? (
                  <p
                    className="pb-2 text-sm text-muted-foreground"
                    data-slot="remote-asleep-notice"
                    role="status"
                  >
                    {i18n.t(
                      "Your computer is asleep. Messages you send will wait here and go out when it wakes up.",
                    )}
                  </p>
                ) : null}
                {remoteOutbox.length > 0 ? (
                  <RemoteOutboxTray
                    entries={remoteOutbox}
                    onEdit={editRemoteOutbox}
                    onRemove={removeRemoteOutbox}
                    onRetry={retryRemoteOutbox}
                  />
                ) : null}
                {remoteOutboxError ? (
                  <p
                    className="pb-2 text-sm text-destructive"
                    data-slot="remote-outbox-error"
                    role="alert"
                  >
                    {remoteOutboxError}
                  </p>
                ) : null}
                {/* A routine that failed here, in the conversation it was meant to post in (#603). */}
                {channel.active ? (
                  <RoutineFailureNotice channelId={channel.id} />
                ) : null}
                <HandoffResumeNotice
                  botId={runtimeAgentId}
                  agent={agent}
                  ready={isReady && !restoring && channel.active}
                  run={async () => {
                    setRunsInFlight((count) => count + 1);
                    try {
                      await whileObserved(agent, () =>
                        trackStreamUnderLease(agent, () =>
                          copilotkit.runAgent({ agent }),
                        ),
                      );
                    } finally {
                      setRunsInFlight((count) => count - 1);
                    }
                  }}
                />
                {voiceArchive.error && (
                  <p className="pb-2 text-sm text-destructive" role="alert">
                    {i18n.t("Couldn’t load voice chats. Reload the page.")}
                  </p>
                )}
                {voiceContextNotice && (
                  <p
                    className="pb-2 text-sm text-muted-foreground"
                    role="status"
                  >
                    {voiceContextNotice}
                  </p>
                )}
                {historyNotice ? (
                  <div className="flex flex-wrap items-center gap-2 pb-2">
                    <p className="text-sm text-muted-foreground" role="status">
                      {historyNotice}
                    </p>
                    {historyAvailability === "unavailable" ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={historyRetrying}
                        onClick={retryHistory}
                      >
                        {historyRetrying
                          ? i18n.t("Trying again…")
                          : i18n.t("Try again")}
                      </Button>
                    ) : null}
                    {historyAvailability === "unavailable" &&
                    historyRetryFailed &&
                    !historyRetrying ? (
                      <p
                        className="w-full text-destructive text-xs"
                        data-slot="history-retry-error"
                        role="alert"
                      >
                        {i18n.t(
                          "Still couldn't load the conversation. Try again.",
                        )}
                      </p>
                    ) : null}
                  </div>
                ) : null}
                {runNotice ? (
                  <p
                    className="pb-2 text-sm text-muted-foreground"
                    role="status"
                  >
                    {runNotice}
                  </p>
                ) : null}
                {approvalWait ? (
                  <ApprovalWaitNotice until={approvalWait.until} />
                ) : null}
                {answer.error ? (
                  <p className="pb-2 text-sm text-destructive" role="alert">
                    {answer.error.message}
                  </p>
                ) : null}
                {channel.active ? null : (
                  <p
                    className="pb-2 text-sm text-muted-foreground"
                    role="status"
                  >
                    This agent was deleted. You can still read this
                    conversation, but the agent can't reply.
                  </p>
                )}
              </>
            }
            onSubmit={handleSubmit}
            /**
             * Stop through the core so the abort signal reaches frontend tools; `say` repairs any
             * unanswered tool call before the next turn.
             */
            onStop={handleStop}
            /*
             * The turn, not the run. A browser action ends one run and starts another, and telling the
             * conversation it is idle in between is what would drain a parked correction into the
             * middle of an answer: a second turn racing the first on one thread, with a fabricated
             * result stitched over a tool call that is still executing.
             */
            pending={composerIsBusy({
              agentRunning: agent.isRunning,
              replaying,
              turnsInFlight,
              turnsAway,
              carryingOn,
              carriedByServer,
              runAway,
            })}
            /*
             * A channel outlives its turns, so it is the screen where waiting is worth offering. A
             * correction typed mid-answer is held here, in this tab, and runs as one follow-up turn the
             * moment this one is over — including when it is over because somebody pressed the button
             * above.
             */
            queueWhileBusy
            runStatus={
              visibleRunStatus ? (
                <RunStatusRow
                  onResume={
                    pausedBot.data?.paused
                      ? () =>
                          resumeBot.mutate({
                            agentId: runtimeAgentId,
                            paused: false,
                          })
                      : undefined
                  }
                  paused={pausedBot.data?.paused === true}
                  onRetry={
                    visibleRunStatus === "failed" ||
                    visibleRunStatus === "timeout" ||
                    visibleRunStatus === "cancelled"
                      ? retryLastTurn
                      : undefined
                  }
                  onReview={
                    visibleRunStatus === "waiting_approval"
                      ? reviewApproval
                      : undefined
                  }
                  status={visibleRunStatus}
                />
              ) : null
            }
            pendingApproval={
              isReady && agent ? (
                <HermesApproval
                  agentId={agent.agentId ?? localAgentId}
                  key={localAgentId}
                />
              ) : null
            }
            restoring={historyLoading && !previewing}
            fromCache={previewing}
            {...(newerProp ? { newer: newerProp } : {})}
            /*
             * The run, not the turn. Stop reaches a run through the core's abort controller, and that
             * controller does not exist until `say` has finished waiting for the runtime agent — so
             * this is the one place the narrower fact is the honest one to draw a button from.
             */
            /*
             * Not while the server carries the conversation on after an approval: this tab has no
             * run of its own for Stop to reach then, and a Stop that does nothing is worse than none.
             */
            /*
             * Nor while the join replays history (`replaying`): the agent reports itself running then
             * with nothing running.
             */
            /*
             * A TURN CUT OFF PART WAY IS OVER, WHATEVER THE TRANSPORT STILL HOLDS. The notice was set
             * because the runtime said there is no run going (or could not say), and the agent's
             * own `isRunning` can stay true while a stream that will never answer is still open. A
             * Stop beside "carry on" would offer to stop nothing.
             */
            stoppable={composerStoppable({
              stoppedByPerson,
              shownRunError,
              agentRunning: agent.isRunning,
              replaying,
              runsInFlight,
              carriedByServer,
              runAway,
            })}
            /*
             * At the END OF THE TRANSCRIPT rather than above the composer, which is where this used to
             * be. A turn that ends without an answer leaves a gap exactly where the reply was going to
             * appear, and the person is already looking at it; an explanation in the composer area is a
             * different part of the screen from the thing it explains.
             *
             * `runError` carries whatever ended the turn, in that thing's own words. A Bot that stopped
             * streaming says so, because the deployment's stall watchdog writes that sentence into the
             * run before closing it; see server/src/channels/stall-guard.ts.
             */
            stopped={shownRunError ?? undefined}
            /*
             * A turn cut off part way (its back end stopped answering, its run ended unheard, its
             * stream broke) is carried on with one press: a short message, as the person, so the agent
             * picks the work up with everything it did in front of it.
             */
            /*
             * Sent as a message typed here is: pressed while the Bot still has the turn, it waits as
             * queued and goes once the turn is over, instead of a refusal being dropped.
             */
            /*
             * A MODEL REFUSAL IS ANSWERED BY ANOTHER MODEL, NOT BY CARRYING ON (#720 over #707): it
             * offers Retry alone, so the notice never shows two buttons that send the same turn.
             */
            carryOn={
              offersCarryOn({
                notice: shownRunError,
                cutOff,
                started: runErrorStarted,
                code: runErrorCode,
              })
                ? CARRY_ON
                : undefined
            }
            onRetry={
              isModelRefusalCode(runErrorCode) ? retryLastTurn : undefined
            }
            retryText={
              isModelRefusalCode(runErrorCode)
                ? (lastRequestText() ?? undefined)
                : undefined
            }
            stoppedCode={runErrorCode ?? undefined}
            stoppedAccounts={!!shownRunError && runErrorAccounts}
            stoppedApproval={
              shownRunError ? (runErrorWait ?? undefined) : undefined
            }
            /*
             * What the server says this conversation waits on: a Bot its Bot asked, a routine.
             * Hidden while this tab's own turn is going, which already shows itself and would
             * otherwise draw "Asking Ana…" under the sentence saying it had asked. The composer
             * stays open either way: a person may keep talking while a hop runs, and a relay that
             * finds them mid-turn waits and is tried again.
             */
            working={workingNode}
            markedMessageId={markedMessageId}
            onMarkUnread={handleMarkUnread}
            onReact={onReact}
            actionsPending={actionsPending}
            onReplyTo={replyToMessage}
            reactions={reactions}
          />
        </div>
      </ConversationProvider>
    </CopilotChatConfigurationProvider>
  );
}
