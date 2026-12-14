import { existsSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { AbstractAgent } from "@ag-ui/client";
import type { TokenUsage } from "@ag-ui/core";
import {
  CopilotKitIntelligence,
  IntelligenceAgentRunner,
} from "@copilotkit/runtime/v2";
import { computerGuidance } from "@openbot/shared/bot-prompt";
import { isPersonBrowserId } from "@openbot/shared/openbot-browser";
import { runTimeZone } from "@openbot/shared/person-time-zone";
import { productName, setProductName } from "@openbot/shared/product-name";
import { withoutQuote } from "@openbot/shared/quote";
import { offersStandingRule } from "@openbot/shared/standing-rule";
import { approvalPhrase } from "@openbot/shared/tool-name";
import { workOwner } from "@openbot/shared/work-owner";
import { currentApprovalContext } from "@openbot/toolkit/continuation";
import { createTurnRunner } from "@openbot/toolkit/run-turn";
import { createEmailVerificationToken } from "better-auth/api";
import { and, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import { createPostgresA2UIActionDeduplicator } from "./a2ui-action-dedup";
import { createActivityStore } from "./activity/activity";
import {
  auditRoutineStore,
  bringYourOwnModelInSnapshot,
  delegatedRoutineRequireApprovalInSnapshot,
  enterpriseControls,
  guardDeliveryStore,
  guardHostAccess,
  installEnterpriseControls,
  memoryRequiresApprovalInSnapshot,
  proactiveAdmin,
  skillSharingAllowed,
  skillSharingInSnapshot,
  skillsReviseRequireApprovalInSnapshot,
} from "./admin/controls";
import { fixSettings } from "./admin/settings-store";
import {
  CoworkerUnavailableError,
  createActorAgentResolver,
} from "./agents/agent-resolver";
import {
  ANTIGRAVITY_LOCK,
  antigravityExecutablePath,
} from "./agents/antigravity-install";
import { createAntigravityPlanAccounts } from "./agents/antigravity-plan";
import {
  mintRunAssertion,
  type RunAssertion,
  readApprovedRunAssertion,
  readRunAssertion,
} from "./agents/callback-token";
import {
  type ClaudeCodeUsage,
  createClaudeCodeAccounts,
} from "./agents/claude-code";
import { locateClaudeCode } from "./agents/claude-code-locate";
import { readClaudeCodeSha256 } from "./agents/claude-code-sha";
import { canUseComputer } from "./agents/computer-access";
import { wireCoordination } from "./agents/coordination-wiring";
import { createAgentFetch } from "./agents/endpoint";
import { createGoogleModelOAuth } from "./agents/google-model-oauth";
import { createGrokAccounts, type GrokUsage } from "./agents/grok-code";
import { locateGrok } from "./agents/grok-locate";
import { readGrokSha256 } from "./agents/grok-sha";
import { createHandoffDesk, HANDOFF_KIND } from "./agents/handoff";
import { createHandoffRunner } from "./agents/handoff-runner";
import { startHandoffDelivery } from "./agents/handoff-wiring";
import { createHermesAccountLifecycle } from "./agents/hermes-account-lifecycle";
import { createHermesAdmission } from "./agents/hermes-admission";
import { createHermesDisconnectAudit } from "./agents/hermes-disconnect-audit";
import { createDockerCliApi } from "./agents/hermes-docker-cli";
import { createHermesDockerGatewayFromName } from "./agents/hermes-docker-gateway";
import { runsOnHermes } from "./agents/hermes-engine";
import { createHermesOAuth, privateHermesRouter } from "./agents/hermes-oauth";
import {
  createHermesPoolClearer,
  hostPoolRunner,
} from "./agents/hermes-pool-clear";
import { createHermesProfileLeaseStore } from "./agents/hermes-profile-leases";
import {
  createHermesProfileProvisioner,
  type HermesProfileBot,
  type HermesProfileFallback,
  profileNameFor as hermesProfileNameFor,
  sharedFileRoots,
} from "./agents/hermes-profiles";
import { withHermesRosterHooks } from "./agents/hermes-roster-hooks";
import { createAgentHermesRunStore } from "./agents/hermes-runs";
import { runsIsolated } from "./agents/isolation";
import {
  configureBotLifecycle,
  createBotLifecycleStore,
  isBotPaused,
} from "./agents/lifecycle";
import { createBotReset } from "./agents/lifecycle-reset";
import {
  createAgentModelSettingsStore,
  fallbackCandidates,
  fallbackEffort,
} from "./agents/model-settings";
import { createAgentProfileStore } from "./agents/profile-store";
import type { AgentActor } from "./agents/profile-types";
import { extractCacheTokenCounts } from "./agents/provider-options";
import { reportProblemTools } from "./agents/report-problem-tool";
import { buildReserveState } from "./agents/reserve-lifecycle";
import { isUnattended, runModeOf } from "./agents/run-mode";
import {
  channelLabelForSource,
  currentRunOrigin,
  inheritRunOrigin,
  toolsAllowedFor,
  withRunOrigin,
} from "./agents/run-origin";
import { createRuntimeAgentLoader } from "./agents/runtime-agents";
import { createSubagents, SUBAGENT_HANDED_BACK } from "./agents/subagent";
import { createSubagentRunStore } from "./agents/subagent-store";
import { createAgentTeamStore } from "./agents/teams";
import { toolLimitRecorder } from "./agents/tool-limit";
import {
  configurePlanGate,
  serverTurnAdmission,
} from "./agents/turn-admission";
import {
  createWakeUpRunner,
  createWakeUpStore,
  wakeUpTools,
} from "./agents/wake-up";
import { createApp } from "./app";
import { createDecisionWaits } from "./approvals/decision-waits";
import { createApprovedActionExecutor } from "./approvals/execute";
import {
  createFullAccessRequestService,
  createPostgresFullAccessRequestStore,
  createRequestFullAccessTool,
} from "./approvals/full-access-requests";
import { createPersonResponseTick } from "./approvals/person-response-sweep";
import {
  closeQuestionsInConversation,
  type PersonQuestion,
  questionConversationBot,
} from "./approvals/questions";
import { waitForReplyInTranscript } from "./approvals/reply-in-transcript";
import { createApprovalResumeTick } from "./approvals/resume-sweep";
import { loadRuleVocabulary } from "./approvals/rule-vocabulary";
import { approvalDecidedBy } from "./approvals/service";
import { createApprovalStore } from "./approvals/store";
import {
  type ApprovalAction,
  ApprovalRefusedError,
  parseApprovalContinuation,
} from "./approvals/types";
import { createApprovalUndoStore } from "./approvals/undo-store";
import { createServerApprovalService } from "./approvals/wiring";
import {
  type AuditInitiator,
  addAuditTap,
  auditSink,
  createAuditReader,
  createAuditStore,
  DEPLOYMENT_INITIATOR,
  PERSON_INITIATOR,
  recordAuditEvent,
  setAuditTextRedactor,
} from "./audit";
import { readAuditVocabulary } from "./audit-ask";
import { startRetentionSweeps } from "./audit-retention";
import { createAuth, sessionLifetimeMs } from "./auth";
import { DEV_ACTOR, initializeDevActorUser } from "./auth/dev-actor";
import { createEntra, withEntraBearer } from "./auth/entra";
import type { AuthService } from "./auth/guards";
import { createRoleRepository } from "./auth/guards";
import { createIdentityProviderStore } from "./auth/identity-provider-store";
import { createOAuthProvider, singleOrganizationDirectory } from "./auth/oauth";
import { createOAuthStore } from "./auth/oauth-store";
import { createOrganizationAuth } from "./auth/organization";
import { organizationUserStore } from "./auth/organization-store";
import { isConfiguredAdmin } from "./auth/roles";
import { createAutomationEngine } from "./automations/engine";
import { subscribeInternalAutomationEvents } from "./automations/events";
import { createBetaInviteStore } from "./beta/invites";
import { createBetaStore } from "./beta/store";
import { createPlanGate } from "./billing/gate";
import { createStubBillingProvider } from "./billing/provider";
import { createBillingStore } from "./billing/store";
import { createStripeBillingProvider } from "./billing/stripe";
import { createBoardStart } from "./board/start";
import { createBoardStore } from "./board/store";
import { boardTools } from "./board/tools";
import { STATUSES } from "./board/types";
import { createBoardCollabHub } from "./boards/collab";
import { createBoardStore as createCollaborativeBoardStore } from "./boards/store";
import { collaborativeBoardTools } from "./boards/tools";
import { openbotAddress } from "./browser/address";
import { botBrowserNetwork } from "./browser/bot-browser";
import { personBrowserEgressPolicy } from "./browser/egress";
import {
  botRecordRefusal,
  directBrowserComputers,
  gatewayBrowserComputers,
  personBrowserPlace,
  withPersonBrowsers,
} from "./browser/host";
import { personBrowserId, personBrowserInstallId } from "./browser/person";
import {
  loadAttachmentForTurn,
  markAttachmentsSent,
} from "./channels/attachments";
import {
  createChannelEventHub,
  startChannelActivityListener,
} from "./channels/events";
import { loadConversationGoal } from "./channels/goal";
import { createGoalActivityContinuation } from "./channels/goal-continuation";
import { createPersistentGoalGapStore } from "./channels/goal-gaps";
import {
  createGroupConversations,
  createGroupStore,
  GROUP_TURN_KIND,
  groupSourceForRun,
} from "./channels/group";
import { createModelChoices, quotaLimitReset } from "./channels/model-choice";
import {
  type ChannelQueueDrainer,
  createChannelQueueDrainer,
  createChannelQueueStore,
} from "./channels/queue";
import { createReactions, reactionSentence } from "./channels/reactions";
import { readAttachmentTool } from "./channels/read-attachment-tool";
import { type ChannelStore, createChannelStore } from "./channels/routes";
import { createSpaceSearchTool } from "./channels/search";
import { createStallGuard } from "./channels/stall-guard";
import {
  forgetSettledSummaries,
  offerChannelsAwaitingSummary,
  summariseClaimedChannels,
} from "./channels/summary";
import { createThreadIdentity } from "./channels/thread-identity";
import { createChannelTitler } from "./channels/titler";
import { headlessComponentCatalog } from "./components/headless";
import { createSandboxedStore } from "./components/sandboxed";
import { createComponentStore } from "./components/store";
import {
  botOwnership,
  createComputerSeatResolver,
} from "./computer/computer-key";
import { createComputerGateway } from "./computer/gateway";
import { createHeadlessComputerTools } from "./computer/headless-tools";
import { createPageFrameStore } from "./computer/page-frames";
import { startPolicyListener } from "./computer/policy-listener";
import {
  pushEgressPolicy,
  withPolicyPushOnWake,
} from "./computer/policy-network";
import {
  createPolicyStore,
  DEFAULT_ACTION_POLICY,
} from "./computer/policy-store";
import {
  createComputerProvider,
  describeComputerIsolation,
} from "./computer/provider";
import {
  createRunTokenEnd,
  createRunTokenSeats,
} from "./computer/run-token-file";
import { createRunTokens } from "./computer/run-tokens";
import {
  createSharedComputerGate,
  guardComputerGateway,
  isSharedComputerProvider,
} from "./computer/shared-provider-guard";
import { createSnapshotStore } from "./computer/snapshot-store";
import {
  createComputerStepService,
  createComputerStepStore,
} from "./computer/steps";
import { loadConfig } from "./config";
import { createConversationContextService } from "./conversation/context-state";
import { forgetThreadSearch } from "./conversations/search-cleanup";
import { conversationSearchTools } from "./conversations/search-tool";
import {
  chooseOpenAIApi,
  mountCopilotRuntime,
  normalizeModelBaseUrls,
  type ReactionNotes,
  runtimeModelForEnvironment,
  type ToolSelection,
} from "./copilot";
import {
  createCredentialAdminService,
  createCredentialStore,
  decryptSecret,
  resolveModelApiKey,
} from "./credentials";
import { createDatabase } from "./db/client";
import {
  accounts,
  agentProfiles,
  agents,
  automations,
  boardItems,
  brokeredConnections,
  channelAgents,
  channelMemberships,
  channels,
  deliveryBindings,
  groupBotThreads,
  intelligenceChannelMappings,
  messageReactions,
  projectMembers,
  projects,
  recorderConnections,
  users,
  workItems,
} from "./db/schema";
import { createDeliveryAccountService } from "./delivery/accounts";
import { translatePhrase } from "./delivery/approval-reply";
import type { PlanQuotaEntry } from "./delivery/commands";
import { createCommandRouter } from "./delivery/commands";
import { createInboundHandler } from "./delivery/inbound";
import { createExternalProvisioner } from "./delivery/provisioning";
import { createDeliveryRouter, DELIVERY_WORK_KINDS } from "./delivery/router";
import { configuredDeliveryProviders } from "./delivery/routes";
import { createDeliveryRunners } from "./delivery/runners";
import { createDeliveryScopes } from "./delivery/scope";
import { createDeliveryStore } from "./delivery/store";
import type { DeliveryBinding, DeliveryScope } from "./delivery/types";
import { DeliveryRefusedError } from "./delivery/types";
import { createWebPushTransport } from "./delivery/web-push";
import { ensureWebPushVapid } from "./delivery/web-push-vapid";
import {
  createBridgeClient,
  createBridgeTextTransport,
  createWhatsAppBridgeSupervisor,
  spawnWhatsAppBridge,
} from "./delivery/whatsapp-bridge";
import { createWorkspaceDeliveryPolicy } from "./delivery/workspace-mode";
import { currentEdition, editionHasMemory, setEdition } from "./edition";
import { createEmailService } from "./email";
import { createBlobStore } from "./files/blob-store";
import { channelOfThread } from "./files/channel-of-thread";
import { DeliveredParts } from "./files/parts";
import { shareRootsOf } from "./files/path-safety";
import { computerShareFor, type ShareComputer } from "./files/share-source";
import { shareFileTool } from "./files/tool";
import {
  createHostAccessBroker,
  HostAccessRefusedError,
} from "./host-access/broker";
import { createFolderGrantPolicy } from "./host-access/policy";
import { createHostAccessRegistry } from "./host-access/registry";
import { hostAccessTools } from "./host-access/tools";
import { startHttpServer } from "./http-server";
import { githubCallbackRoutes } from "./identity/github-callback";
import { githubDeviceRoutes } from "./identity/github-device-routes";
import { githubTokenFor } from "./identity/github-token-use";
import { githubTool } from "./identity/github-tool";
import { retireIdentityLinks, retireOwnedAccounts } from "./identity/retire";
import { slackCodeRedeemer } from "./identity/slack-redeem";
import { createIdentityStore } from "./identity/store";
import {
  createIntelligenceClient,
  observeIntelligenceAuthentication,
} from "./intelligence-client";
import { reportIntelligenceEntitlement } from "./intelligence-entitlement-check";
import { createKnowledgeServices } from "./knowledge";
import { knowledgeDirFromEnv } from "./knowledge/config";
import { createDriveKnowledgeImport } from "./knowledge/drive";
import { createKnowledgeEmbeddings } from "./knowledge/embeddings";
import { KNOWLEDGE_INGEST_KIND } from "./knowledge/ingest";
import { createKnowledgeWorker } from "./knowledge/worker";
import { createSkillApprovalStore } from "./learning/approvals";
import { createAutoApprover } from "./learning/auto-approve";
import {
  createLearningAutoAssign,
  probeLearningContainer,
  withLearningAutoAssign,
} from "./learning/auto-assign";
import {
  createDecisionObserver,
  type DecisionObserver,
} from "./learning/decisions";
import { createDraftEditLearner } from "./learning/draft-edits";
import {
  cliLoginPresent,
  createLearningContainer,
  ensureLearningContainer,
  intelligenceApiOrigin,
  keyIntelligence,
  type LearningContainerCredentials,
  learningSetupInstructions,
} from "./learning/ensure-container";
import {
  listSkillSuggestions,
  quarantineNewSkills,
} from "./learning/hermes-skills";
import { createInspectorLearningReader } from "./learning/inspector";
import { createLearningStore } from "./learning/learning-store";
import { createManualSkillReview } from "./learning/manual-review";
import {
  createLearningModelCalls,
  learningModelEndpointFor,
} from "./learning/model-endpoint";
import { createLearningPeople } from "./learning/people";
import {
  createPersonalLearningSpaces,
  createPersonSpaceStore,
} from "./learning/personal-space";
import {
  createSignalRetention,
  SIGNAL_SWEEP_EVERY_MS,
} from "./learning/retention";
import { learningModelUnavailable } from "./learning/routes";
import { latestRunOf } from "./learning/run-evidence";
import { createRunLearning } from "./learning/run-learning";
import { clearLearningRevisionFallback } from "./learning/runtime";
import { learningScopes } from "./learning/scopes";
import {
  configuredLearningContainer,
  createLearningSettingsStore,
} from "./learning/settings";
import {
  createLearningSharingStore,
  createOpenSkillIndex,
} from "./learning/sharing";
import { createLearningSignals } from "./learning/signals";
import { configureToolsOffered, type PlatformAppsOptions } from "./mcp/apps";
import { createMemoryDefaults } from "./memory/defaults";
import { createMemoryIngestion } from "./memory/ingestion";
import { createIntelligenceMemory } from "./memory/intelligence";
import { createMemoryRuntime } from "./memory/runtime";
import { createMemoryStore } from "./memory/store";
import { offeredMemoryTools } from "./memory/tools";
import { createActorCatalogueHolding } from "./model-accounts/actor-catalogues";
import { antigravityPlanOptions } from "./model-accounts/antigravity-plan-models";
import {
  accountsTransition,
  type BotRoute,
  companyModelAccountsAllowed,
  createBotRouter,
  PROXY_POOL_PROVIDER,
} from "./model-accounts/bot-routing";
import { createAccountModelCatalogue } from "./model-accounts/catalogue";
import {
  type ActorModelCatalogueReader,
  ANTIGRAVITY_PLAN_PROVIDER,
  createActorModelCatalogue,
} from "./model-accounts/catalogue-for-actor";
import { claudePlanOptions } from "./model-accounts/claude-plan-models";
import { modelAccountsHermesFromEnv } from "./model-accounts/config";
import type { Scope } from "./model-accounts/pool";
import {
  createModelAccountsPool,
  modelAccountsRoot,
} from "./model-accounts/pool";
import {
  createProfileProxySupervisor,
  spawnProfileProxy,
} from "./model-accounts/profile-proxy";
import { createProviderCatalogue } from "./model-accounts/provider-catalogue";
import {
  type AccountRoute,
  proxyApiFor,
  type RunRoute,
} from "./model-accounts/provider-routes";
import { recordProxiedUsage as recordProxiedUsageFor } from "./model-accounts/proxied-usage";
import {
  createProxyRunGuard,
  guardedTurnRunner,
  proxyRunGuard,
} from "./model-accounts/proxy-runs";
import {
  CLAUDE_CODE_PROVIDER,
  GROK_PROVIDER,
  planQuotaRows,
} from "./model-accounts/routes";
import { createModelAccountStore } from "./model-accounts/store";
import {
  createUsageCache,
  type UsageCache,
} from "./model-accounts/usage-cache";
import { reportModelAvailability } from "./model-availability-check";
import { createModelCatalogue, type ModelOption } from "./model-catalogue";
import { withInstallationModel } from "./model-settings/actor-model";
import { createDeploymentModelSettings } from "./model-settings/deployment";
import { createModelSettingsStore } from "./model-settings/store";
import { createOfficeCollabHub } from "./office/collab";
import { createOfficeStore } from "./office/store";
import { officeTools } from "./office/tools";
import {
  createCentralInterestForwarder,
  createOnboardingAboutStore,
} from "./onboarding/about-store";
import { createPageStore } from "./pages/store";
import { handleScheduledPageRefresh, pageTools } from "./pages/tools";
import { createSignInNotifier, createSignInResumer } from "./passwords/resume";
import { createSignInService } from "./passwords/service";
import { createPasswordStore } from "./passwords/store";
import { companyHasOnePerson } from "./people/alone";
import { createPeopleInvitations } from "./people/invitations";
import { createOnboardingStore } from "./people/onboarding";
import { createProfileStore } from "./people/profile";
import { createPeopleStore } from "./people/store";
import { localIntelligence } from "./persistence/local-intelligence";
import { PostgresAgentRunner } from "./persistence/postgres-runner";
import { BROKERED_PROFILE } from "./plugins/access";
import { createAccountModeSwitch } from "./plugins/account-mode";
import { appAccessTools } from "./plugins/app-access-tool";
import { useArcadeClient } from "./plugins/arcade";
import { createArcadeClient } from "./plugins/arcade-adapter";
import { assertActivatable, providerDecision } from "./plugins/broker";
import { useEmailAppPasswordService } from "./plugins/builtin-email";
import {
  useRoutineDelegation,
  useRoutineTools,
} from "./plugins/builtin-routines";
import { clockTools } from "./plugins/clock-tool";
import { useComposioClient } from "./plugins/composio";
import { createComposioClient } from "./plugins/composio-adapter";
import { createEmailAppPasswordService } from "./plugins/email-app-password/store";
import { backfillBrokeredLogos } from "./plugins/logos";
import { redirectUriFor } from "./plugins/oauth";
import {
  ensureAlwaysOnApp,
  ensurePersonalLearning,
  ensurePersonalSkills,
  ensurePersonalSkillsOwned,
  personalDefaultAppsMemory,
  personalDefaultsDeps,
  startPersonalDefaultApps,
  withPersonalDefaults,
} from "./plugins/personal-defaults";
import {
  arcadeVerifierNotice,
  ownsBrokerProject,
  selectProviderWiring,
  storedProvider,
} from "./plugins/provider-wiring";
import { startBrokeredRelist } from "./plugins/relist";
import {
  createSharedUseGate,
  createSharedUseStore,
} from "./plugins/shared-use-store";
import { ensureSingleUserIdentity } from "./plugins/single-user-identity";
import {
  SKILL_PROPOSAL_REF,
  skillProposeTool,
} from "./plugins/skill-propose-tool";
import { skillReadTools } from "./plugins/skill-read-tools";
import { SkillRevisionParts } from "./plugins/skill-revision-parts";
import { createPluginStore } from "./plugins/store";
import {
  connectedSystems,
  grantedSkills,
  grantedTools,
  REFUSAL_MARKER,
  vendorAnswer,
} from "./plugins/tools";
import { createProactiveEngine } from "./proactive/engine";
import { checkInOfferTools } from "./proactive/offer-tool";
import {
  createPrivateShareCheck,
  PRIVATE_SHARE_TOOL_REF,
} from "./proactive/private-share";
import {
  guardProactiveCallback,
  restrictCoordinationForRun,
  restrictToolsForRun,
} from "./proactive/restriction";
import { checkInToolsFor, createCheckInScope } from "./proactive/scope";
import { createProactiveStore } from "./proactive/store";
import { createConversationProjectService } from "./projects/conversation-project";
import { createProjectInstructionsStore } from "./projects/instructions";
import { projectTools } from "./projects/tools";
import { createProviderOAuthProxy } from "./provider-oauth";
import { createRecorderExtension } from "./recorder/wiring";
import { createRemoteStore } from "./remote/devices";
import { createRemoteSurfaceService } from "./remote/service";
import { createRequestActor } from "./request-actor";
import { createResponsibilityBindingStore } from "./responsibilities/bindings";
import {
  useGoalTools,
  withoutGoalCopiesInGoalRun,
} from "./responsibilities/chat-tools";
import {
  createEmailTriggerRoutes,
  createSnsVerifier,
  fetchText as fetchSnsText,
  inboundEmailConfigFromEnv,
} from "./responsibilities/email";
import {
  createSlackTriggerIngest,
  slackAccessFrom,
  useSlackChannelMembership,
  useSlackTriggerIngest,
} from "./responsibilities/slack";
import { createResponsibilityStore } from "./responsibilities/store";
import { responsibilityTools } from "./responsibilities/tools";
import { createTriggerIngressRoutes } from "./responsibilities/trigger-routes";
import { useTriggerTools } from "./responsibilities/trigger-tools";
import { createTriggerStore } from "./responsibilities/triggers";
import type { Responsibility } from "./responsibilities/types";
import { createServerResponsibilityEngine } from "./responsibilities/wiring";
import { createRoutineRunner } from "./routines/runner";
import { startRoutineScheduler } from "./routines/scheduler";
import { createRoutineStore } from "./routines/store";
import { createIntentRouter } from "./routing/classify";
import {
  type ConnectedModels,
  quickModelPerAccount,
} from "./routing/connected-model";
import {
  createModelCompleter,
  createSkillChooser,
  routingModelFor,
} from "./routing/model";
import { createSecretRedaction } from "./secrets/redact";
import { computerMaterializer, createSecretResumer } from "./secrets/resume";
import { createSecretStore } from "./secrets/store";
import { createSecretTool } from "./secrets/tool";
import { createSelfHostBanner } from "./self-host-banner";
import { createComputerDeviceStore } from "./servers/device-store";
import { resolveInstallOrigin } from "./servers/install-origin";
import { createPresenceHub } from "./servers/presence";
import { createAccountServerStore } from "./servers/store";
import {
  executeApprovedServerAction,
  markRunningSshJobsInterrupted,
  SERVERS_REMOVE_REF,
  SERVERS_SSH_REF,
  serverTools,
} from "./servers/tools";
import { createSetupSources, modelKeyOf } from "./setup/checklist";
import { createComputerCheck } from "./setup/computer-check";
import { createTaskRunner } from "./tasks/runner";
import { createTaskStore } from "./tasks/store";
import { createTaskTurn } from "./tasks/turn";
import { createTeamBots } from "./team-bots/team-bots";
import { createProductTelemetry } from "./telemetry/product";
import {
  deliveryLineage,
  productHeadlessBoundary,
} from "./telemetry/product-boundaries";
import {
  createPackageStatusReader,
  deploymentNameOf,
  loadTenantPackage,
  synchronizeTenantPackage,
} from "./tenant-package";
import { createTwoFactor } from "./two-factor";
import { createFxStore } from "./usage/fx";
import { createHeadlessTurnEnd } from "./usage/headless-turn-end";
import { costMicroUsd, createPriceStore } from "./usage/prices";
import { takeRunUsage } from "./usage/run-budget";
import { createSkillUsageStore } from "./usage/skill-usage";
import { createUsageStore } from "./usage/store";
import { createUserInstructionsStore } from "./user-instructions";
import { createUserPreferencesStore } from "./user-preferences";
import { createVerticals } from "./verticals";
import { createVoiceSessionStore } from "./voice/sessions";
import { createVoiceSummarizer } from "./voice/summary";
import { createWaitlistRateLimiter } from "./waitlist/rate-limit";
import { readAuditEvent, readWhatIfVocabulary } from "./what-if";
import { repeatAfterEach } from "./work/loop";
import {
  createWorkQueue,
  startWorkOfferedListener,
  type WorkOfferedListener,
} from "./work/queue";
import { createSoloBlockers, createWorkspaceModeStore } from "./workspace-mode";

const config = loadConfig();
// Before anything resolves a capability or reads an enterprise setting. See edition.ts.
setEdition(config.edition);
// The local persistence mode is a self-hosted product: no CopilotKit telemetry or licence calls.
// Both variables are read by @copilotkit/runtime at event time, not only at import.
if (config.runtime.intelligence.local) {
  process.env.COPILOTKIT_TELEMETRY_DISABLED = "true";
  process.env.DO_NOT_TRACK = "true";
}
// One person on their own machine is shown every model their credential lists; nothing narrows it.
if (config.singleUser)
  fixSettings({ modelAllowlist: { enabled: false, models: [] } });
// The environment seeds local policy once. The SDK fallback must not reapply an old revision
// after an administrator clears a pin to follow the latest published Skills.
clearLearningRevisionFallback();
// Read with the rest of the configuration, where an empty variable is an absent one. See
// `serverPort` in config.ts for what `process.env.PORT ?? …` did with `PORT=` instead.
const port = config.port;
const database = createDatabase(config.databaseUrl);
const workspaceMode = createWorkspaceModeStore(database, config.edition);
/*
 * The company's folder record and policy (#551). The registry is the durable half; the policy is
 * read per request from the same enterprise store every other company switch uses. Both are lazy
 * because the controls are installed later in boot.
 */
const hostAccessRegistry = createHostAccessRegistry(database);
const hostAccessPolicy = createFolderGrantPolicy({
  settings: async () =>
    (await enterpriseControls()?.store.settings()) ?? {
      membersCanGrantFolders: true,
    },
  capability: async (actorId, capability) => {
    const controls = enterpriseControls();
    if (!controls) return true;
    try {
      return await controls.capabilityFor(actorId, capability);
    } catch {
      return false;
    }
  },
  workspaceMode: () => workspaceMode.get(),
});
const hostAccessSettings = {
  get: async () => {
    const settings = await enterpriseControls()?.store.settings();
    return { membersCanGrantFolders: settings?.membersCanGrantFolders ?? true };
  },
  set: async (value: boolean, byUserId: string) => {
    const controls = enterpriseControls();
    if (!controls) throw new Error("Enterprise settings are not available.");
    await controls.store.setSetting("membersCanGrantFolders", value, byUserId);
  },
};
const companyFeaturesAllowed = async () =>
  config.edition === "personal" || (await workspaceMode.get()) === "company";
/*
 * Model-account scopes follow edition + workspace mode strictly (#437): personal edition has no
 * company pool, while team edition keeps company accounts in company mode (including a one-person
 * company, #204/#231). Other company features keep `companyFeaturesAllowed` untouched.
 */
const companyAccountsAllowed = async () =>
  companyModelAccountsAllowed(config.edition, await workspaceMode.get());
const productTelemetry = await createProductTelemetry({
  privacyKey: config.keyEncryptionKey,
  deploymentId: config.deploymentId,
});
addAuditTap(productTelemetry.recordAudit);
const prepareProductRunInput = productHeadlessBoundary(productTelemetry);
const profileStore = createProfileStore(database);
const betaStore = createBetaStore(database);
// The beta guest list. Created once so the sign-in gate and the Admin routes read one store.
const betaInviteStore = createBetaInviteStore(database);
// Every dispatch point asks this database whether its person paused the Bot. See agents/lifecycle.ts.
configureBotLifecycle({ database });
// The environment's container, until the boot check finds this Intelligence has no such container
// (learning/auto-assign.ts). A name left over from a setup against another Intelligence then gives
// way to automatic assignment instead of failing every new thread.
const configuredLearning = configuredLearningContainer(config.learning);
const learningSettingsStore = createLearningSettingsStore(
  database,
  configuredLearning,
);
// Its own client, like the self-host banner's: the constructor opens nothing.
const learningProbeIntelligence = createIntelligenceClient(
  config.runtime.intelligence,
);
/*
 * Who can create a Learning container here. First the runtime key itself, on an Intelligence that
 * lets a project key create one in its own project, at the address the server already uses (a
 * Service in the cluster with the bundled Intelligence). On one that does not, a service token the
 * operator configured (local evaluation installs), or a CopilotKit CLI login on this machine, which
 * is what a laptop running `bun run start` has: those two only over HTTPS, or HTTP on loopback.
 * None of them, and the log and Admin say exactly what to run instead.
 */
const learningApiUrl = config.runtime.intelligence.apiUrl.replace(/\/+$/, "");
const learningApiOrigin = (() => {
  try {
    return intelligenceApiOrigin(learningApiUrl);
  } catch {
    return undefined;
  }
})();
/** The credentials that can create a Learning container, for the `openbot` default and for each person's own space. */
const learningCredentials = (): LearningContainerCredentials => ({
  directory: process.cwd(),
  apiUrl: learningApiOrigin ?? learningApiUrl,
  nonInteractive: true,
  key: keyIntelligence(
    learningApiUrl,
    config.runtime.intelligence.apiKey,
    config.runtime.intelligence.gatewayWsUrl,
  ),
  cliLogin: learningApiOrigin !== undefined && cliLoginPresent(),
  ...(config.learningSetup && learningApiOrigin
    ? {
        serviceToken: {
          token: config.learningSetup.serviceToken,
          projectId: config.learningSetup.projectId,
        },
      }
    : {}),
});
const learningAutoAssign = createLearningAutoAssign({
  enabled: config.learningAutoAssign,
  configured: configuredLearning,
  store: learningSettingsStore,
  probe: (containerId) =>
    probeLearningContainer(learningProbeIntelligence, containerId),
  instructions: learningSetupInstructions(learningApiOrigin ?? learningApiUrl),
  create: () => ensureLearningContainer(learningCredentials()),
  audit: createAuditStore(database),
});
/*
 * Each person's own Learning space: every recording they make joins it, and every Bot they run uses its Skills. Made
 * with the same credential as the default container, on first need: when their browser connects, and again on a
 * capture pass if it is still missing. With no such credential a missing space cannot be made, and the Recorder says so.
 */
const personalLearningSpaces = createPersonalLearningSpaces({
  readSettings: () => learningSettingsStore.read(),
  snapshots: learningProbeIntelligence,
  store: createPersonSpaceStore(database),
  create: (container) =>
    createLearningContainer({ ...learningCredentials(), container }),
  nameFor: async (userId) =>
    (
      await database
        .select({ name: users.name })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1)
    ).map((row) => row.name?.trim() || null)[0] ?? null,
});
const skillApprovalStore = createSkillApprovalStore(database);
const learningSharingStore = createLearningSharingStore(database);
/** What everyone opened to every Bot, in memory: runs read this, never each person's space or the table. */
const openSkillIndex = createOpenSkillIndex({
  read: () => learningSharingStore.openSources(),
});
const learningSettings = withLearningAutoAssign(
  learningSettingsStore,
  learningAutoAssign,
);
learningAutoAssign.start();
await initializeDevActorUser(database, config.singleUser);
// The vault, built before the agent store because a customer's agent may sit behind a key and that
// key belongs here rather than on the agent row. See agents/auth-header.ts.
const credentialStore = createCredentialStore(database);
/*
 * Web Push signs with VAPID, and the pair belongs to the deployment rather than to a person. It is
 * generated once and kept in the credentials vault; a failure here must not stop the server, so the
 * routes answer 503 and the router offers no web push until the next start.
 */
const webPushVapid = await ensureWebPushVapid({
  database,
  reader: credentialStore,
  encryptionKey: config.keyEncryptionKey,
  subject: `mailto:web-push@${(() => {
    try {
      return new URL(config.appUrl ?? config.publicUrl ?? "http://localhost")
        .hostname;
    } catch {
      return "localhost";
    }
  })()}`,
}).catch((error: unknown) => {
  console.error(
    JSON.stringify({
      type: "web-push-vapid-failed",
      error: error instanceof Error ? error.message : String(error),
    }),
  );
  return null;
});
const usageStore = createUsageStore({ database });
const skillUsageStore = createSkillUsageStore(database);
const priceStore = createPriceStore({ database });
const fxStore = createFxStore({ database, environment: process.env });
void fxStore.seedFromEnvironment().catch(() => undefined);
void priceStore.refresh().catch((error: unknown) =>
  console.error(
    JSON.stringify({
      type: "model-price-refresh-failed",
      error: error instanceof Error ? error.message : String(error),
    }),
  ),
);
const priceRefresh = setInterval(
  () => {
    void priceStore.refresh().catch(() => undefined);
  },
  24 * 60 * 60 * 1000,
);
priceRefresh.unref?.();
const deploymentModelSettings = createDeploymentModelSettings({
  file: config.modelSettingsFile,
});
const googleModelOAuth = config.googleModelOAuth
  ? createGoogleModelOAuth({
      store: credentialStore,
      encryptionKey: config.keyEncryptionKey,
      ...config.googleModelOAuth,
      appUrl: config.appUrl ?? config.publicUrl ?? "",
    })
  : undefined;
const personalModelSettings = createModelSettingsStore({
  database,
  credentials: credentialStore,
  encryptionKey: config.keyEncryptionKey,
});
const identityStore = createIdentityStore(database, credentialStore);
const agentVault = {
  store: credentialStore,
  reader: credentialStore,
  encryptionKey: config.keyEncryptionKey,
};
// A Bot created, duplicated or deleted writes or refreshes its Hermes profile without any list. See
// hermes-roster-hooks.ts: the hook runs after the commit and never fails the request.
const agentProfileStore = withHermesRosterHooks(
  createAgentProfileStore(
    database,
    config.managedAgent?.endpoint,
    agentVault,
    // A new Bot runs on Hermes when this deployment runs it; existing Bots keep their engine.
    { defaultEngine: config.hermesProfiles ? "hermes" : undefined },
  ),
  {
    ensure: async () => {
      if (config.hermesProfiles) await reprovisionBots?.("all");
    },
    remove: async () => {
      if (config.hermesProfiles) await reprovisionBots?.("all");
    },
  },
);
// Read here rather than beside the synchronise below, because the package names the deployment and
// the channel store needs that name before it can mint a thread id.
const tenantPackage = await loadTenantPackage(config.tenantPackageDirectory);
// The words a Bot's prompt says about the platform use the package's product name.
setProductName(tenantPackage.productName);
// The package's id unless DEPLOYMENT_ID says otherwise, and the id the deployment was set up under if
// the package has since been renamed. See `deploymentNameOf`.
const deploymentId =
  config.deploymentId ?? (await deploymentNameOf(database, tenantPackage));
const threadIdentity = createThreadIdentity(deploymentId);
/** Threads with a run going in this process, from the runtime's own busy hook (#706). */
const liveThreads = new Set<string>();
/** When each live run started, so a channel read does not invent a new `since` every time. */
const liveSince = new Map<string, Date>();

/*
 * The credentials a Bot may use, and the one list of their values the server must keep out of text
 * (#725). The list is read here, before the channel store that writes previews and the runner that
 * streams turns: both need it, and both are built before the sign-in form below.
 *
 * It decrypts saved logins and the secrets this Bot may use in process and hands the redactor values
 * only. The routes that save or remove one invalidate the entry; a write made by another replica is
 * trusted for at most the TTL.
 */
const passwordStore = createPasswordStore(database);
const secretStore = createSecretStore(database, config.keyEncryptionKey);
let listEmailAppPasswordsForRedaction:
  | ((ownerUserId: string) => Promise<string[]>)
  | undefined;
const secretRedaction = createSecretRedaction({
  readValues: async (ownerUserId, agentId) => {
    const values = await secretStore.redactionValues(ownerUserId, agentId);
    const logins = await passwordStore.logins(ownerUserId);
    for (const login of logins) {
      try {
        values.push(
          await decryptSecret(config.keyEncryptionKey, login.encryptedPassword),
        );
      } catch {
        // A row this deployment's key cannot read is not a reason to leave the rest unmasked.
      }
    }
    if (listEmailAppPasswordsForRedaction) {
      const emailPasswords =
        await listEmailAppPasswordsForRedaction(ownerUserId);
      values.push(...emailPasswords);
    }
    return values;
  },
});
// An audit row has no person or Bot to scope by; every value this process knows is masked there.
setAuditTextRedactor((text) => secretRedaction.redactAllCached(text));
const baseChannelStore = createChannelStore(
  database,
  agentProfileStore,
  threadIdentity,
  {
    /* A saved secret never reaches a roster preview or a notification (#725). */
    redactText: (input) => secretRedaction.redactText(input),
    /*
     * Resolved at delete time, not now: the learning store is built further down, and a conversation
     * deleted before any of this exists simply has nothing to clean.
     */
    onDeleted: async (transaction, input) => {
      /*
       * The search index is a copy of the conversation's words, not a view of it. A channel is
       * soft-deleted, so no foreign key fires; leaving the copy behind would keep the text readable
       * for ever even though every search hides it by joining only live channels.
       */
      await forgetThreadSearch(transaction, input.threadId);
      /*
       * THE EMOJI GO WITH THE CONVERSATION (#474). `message_reactions` carries no foreign key to a
       * one-Bot thread — the thread is not a row it can point at — so nothing cascades and a deleted
       * conversation would leave its reactions behind, readable by an id nobody can reach any more.
       * Removed on the same transaction as the rest of the cleanup, so a delete that fails takes the
       * reactions with it rather than leaving them orphaned.
       */
      await transaction
        .delete(messageReactions)
        .where(eq(messageReactions.threadId, input.threadId));
      /*
       * A QUESTION PARKED HERE ENDS WITH THE CONVERSATION (#8392). A soft delete fires no foreign
       * key, and a `person.question` left open kept the inbox and the asking Bot waiting on a
       * conversation nobody can open. It ends on the same transaction as the rest of the cleanup.
       */
      await closeQuestionsInConversation(
        transaction,
        input,
        "The thread it waited in was archived or closed",
      );
      await learningSignalsForCleanup?.forgetConversationOn(
        transaction,
        input.threadId,
      );
      if (fullAccessForCleanup) {
        // A conversation can have one member per person (1:1) or several (group); the grant is
        // per owner, so end it for each member of the channel inside the same cleanup transaction.
        const members = await transaction
          .select({ userId: channelMemberships.userId })
          .from(channelMemberships)
          .where(eq(channelMemberships.channelId, input.channelId));
        for (const member of members) {
          await fullAccessForCleanup.endForConversation({
            ownerUserId: member.userId,
            threadId: input.threadId,
            reason: "conversation_ended",
          });
        }
      }
      await cleanupConversationComputerJobs?.(transaction, input);
    },
    onEnded: async (transaction, input) => {
      await cleanupConversationComputerJobs?.(transaction, input);
    },
    auditStore: () => bootAuditStore,
    onAgentRemoved: async (transaction, input) => {
      const now = new Date();
      // Close pending person.question and agent.handoff work items for the removed agent in this space (#743).
      await transaction
        .update(workItems)
        .set({
          finishedAt: now,
          updatedAt: now,
          lastError: "Agent removed from space.",
        })
        .where(
          and(
            isNull(workItems.finishedAt),
            or(
              and(
                eq(workItems.kind, "person.question"),
                sql`${workItems.payload}->>'botId' = ${input.agentId}`,
                or(
                  sql`${workItems.payload}->>'channelId' = ${input.channelId}`,
                  sql`${workItems.payload}->>'threadId' = ${input.threadId}`,
                ),
              ),
              and(
                eq(workItems.kind, "agent.handoff"),
                or(
                  sql`${workItems.payload}->>'fromBotId' = ${input.agentId}`,
                  sql`${workItems.payload}->>'toBotId' = ${input.agentId}`,
                ),
                or(
                  sql`${workItems.payload}->>'channelId' = ${input.channelId}`,
                  sql`${workItems.payload}->>'threadId' = ${input.threadId}`,
                ),
              ),
            ),
          ),
        );
      // Withdraw pending approval cards for the removed agent in this thread (#743).
      await approvalService?.store.policy?.withdrawPending(
        input.ownerUserId,
        "Agent removed from space.",
        (action) =>
          action.botId === input.agentId && action.threadId === input.threadId,
        { resume: false },
      );
    },
  },
);
let fullAccessForCleanup:
  | ReturnType<typeof createFullAccessRequestService>
  | undefined;
/** Stops any running background commands in the agent computer sandbox when a conversation ends or is deleted (#770). */
const cleanupConversationComputerJobs:
  | ((
      transaction: Pick<typeof database, "select">,
      input: { threadId: string; channelId: string },
    ) => Promise<void>)
  | undefined = async (tx, input) => {
  if (!computerGateway?.cleanupConversationCommands) return;
  try {
    const [mappings, agents, groupRows] = await Promise.all([
      tx
        .select({ userId: intelligenceChannelMappings.userId })
        .from(intelligenceChannelMappings)
        .where(eq(intelligenceChannelMappings.channelId, input.channelId)),
      tx
        .select({ agentId: channelAgents.agentId })
        .from(channelAgents)
        .where(eq(channelAgents.channelId, input.channelId)),
      tx
        .select({
          ownerUserId: groupBotThreads.ownerUserId,
          agentId: groupBotThreads.agentId,
        })
        .from(groupBotThreads)
        .where(eq(groupBotThreads.channelId, input.channelId)),
    ]);
    const pairs = new Map<string, { userId: string; agentId: string }>();
    for (const m of mappings) {
      for (const a of agents) {
        pairs.set(`${m.userId}::${a.agentId}`, {
          userId: m.userId,
          agentId: a.agentId,
        });
      }
    }
    for (const g of groupRows) {
      pairs.set(`${g.ownerUserId}::${g.agentId}`, {
        userId: g.ownerUserId,
        agentId: g.agentId,
      });
    }
    for (const { userId, agentId } of pairs.values()) {
      const seat = await computerGateway.seatFor(agentId, userId);
      await computerGateway.cleanupConversationCommands(seat, {
        threadId: input.threadId,
        agentId,
      });
    }
  } catch {
    // Best-effort cleanup when a conversation is deleted or archived.
  }
};
/** The signal store, replaced below once built; see the `onDeleted` hook above. */
let learningSignalsForCleanup:
  | {
      forgetConversationOn: (
        transaction: unknown,
        threadId: string,
      ) => Promise<number>;
    }
  | undefined;
/**
 * A person spoke in one of their conversations. Bound once memory defaults exist (memory/defaults.ts):
 * a conversation with one Bot switches on that Bot's research and memory sources for this person.
 */
let personSpoke: ((ownerUserId: string, channelId: string) => void) | undefined;
const channelStore: ChannelStore = {
  ...baseChannelStore,
  async list(actor, query) {
    const page = await baseChannelStore.list(actor, query);
    return {
      ...page,
      channels: page.channels.map((channel) =>
        liveThreads.has(channel.threadId)
          ? { ...channel, busy: true }
          : channel,
      ),
    };
  },
  async get(actor, channelId) {
    const channel = await baseChannelStore.get(actor, channelId);
    return channel && liveThreads.has(channel.threadId)
      ? { ...channel, busy: true }
      : channel;
  },
  async workIn(actor, channels) {
    const work = await baseChannelStore.workIn(actor, channels);
    for (const channel of channels) {
      if (!liveThreads.has(channel.threadId)) continue;
      const list = work.get(channel.id) ?? [];
      list.unshift({
        kind: "turn",
        key: channel.threadId,
        botId: "",
        botName: null,
        since: liveSince.get(channel.threadId) ?? new Date(),
        live: true,
      });
      work.set(channel.id, list);
    }
    return work;
  },
  async recordActivity(actor, channelId, activity, source) {
    await baseChannelStore.recordActivity(actor, channelId, activity, source);
    if (activity.agentId === null) {
      personSpoke?.(actor.id, channelId);
      const ch = await baseChannelStore.get(actor, channelId).catch(() => null);
      if (ch) {
        for (const botId of ch.agentIds) {
          fullAccessForCleanup?.recordPersonMessage({
            ownerUserId: actor.id,
            threadId: ch.threadId,
            botId,
          });
        }
      }
    }
  },
};
const channelEvents = createChannelEventHub();
/**
 * Which components each Bot may answer with.
 *
 * Nothing is seeded here. The catalogue is a fact about the build; a fork that ships four components
 * of its own should start with four rows, and the only thing that can enumerate them is
 * the app that compiled them. It announces itself on load; this process learns what exists from that,
 * and owns only what may be done with it.
 */
const componentStore = createComponentStore(database);
// Its own connection is held for the life of the process; announced activity from any instance
// arrives here and is fanned out to connected members.
const channelActivityListener = await startChannelActivityListener(
  config.databaseUrl,
  channelEvents,
);
const roleRepository = createRoleRepository(database);
const loadAgentsForActor = createRuntimeAgentLoader(
  database,
  agentVault,
  config.managedAgent,
);
await synchronizeTenantPackage(database, tenantPackage);
/*
 * Built before `auth`, because the deny list is consulted during sign-in and the store is what
 * holds it. It needs the administrator list too, so it can tell the screen which people the
 * deployment's configuration has already decided about.
 */
const peopleStore = createPeopleStore(
  database,
  config.auth?.initialAdminEmails ?? [],
  /*
   * Removing somebody retires what they connected: their plugin credentials and connections, and
   * their linked outside accounts (which keep resolving to them, now refused; the tokens are revoked
   * and every link needs reconnecting). Both halves run whichever fails, and the failure is rethrown
   * after (see retireOwnedAccounts).
   *
   * A closure, because `pluginStore` is built further down: this has to exist before `auth` does,
   * and that one needs the vault and the policy. `pluginStore` is read only when the closure runs —
   * an administrator or the directory removing somebody, never during module initialisation — so by
   * then the binding is there. The linked-account half writes its audit rows through a store made
   * on its own transaction, so it reads no later binding (`bootAuditStore` included).
   */
  (userId, by) =>
    retireOwnedAccounts({
      plugins: () => pluginStore.retireConnectionsFor(userId, by),
      identities: () =>
        retireIdentityLinks(
          database,
          credentialStore,
          (executor) => createAuditStore(executor),
          userId,
          by,
        ),
      // Removing somebody ends their sessions, so it ends their browsers' Recorders too.
      recorders: () => signOutRecorders(userId, "person_removed"),
    }),
  /*
   * Guest accounts (#448): no role is written for anybody the configuration does not name, here as
   * everywhere else a role is written.
   */
  config.auth?.accountsIdentityOnly === true,
);
const identityProviderStore = createIdentityProviderStore(database);
/*
 * Built before `auth` for the same reason the people store is: sign-in writes to the trail, and the
 * store that receives those rows has to exist before anything can sign in.
 */
const signInAuditStore = createAuditStore(database);
/*
 * One transport for every transactional message. With no RESEND_API_KEY it is the log transport:
 * the server records that a message would have gone out and never sends one, which is what a local
 * deployment and the test suite run on.
 */
const emailService = createEmailService({
  ...(config.email.apiKey ? { apiKey: config.email.apiKey } : {}),
  from: config.email.from,
  ...(config.email.replyTo ? { replyTo: config.email.replyTo } : {}),
});
/*
 * Billing: a real Stripe provider when a secret key is configured, the not-configured stub
 * otherwise. The gate is a second switch; see billing/gate.ts.
 */
const billingStore = createBillingStore(database);
const billingProvider = config.stripe
  ? createStripeBillingProvider({
      secretKey: config.stripe.secretKey,
      ...(config.stripe.webhookSecret
        ? { webhookSecret: config.stripe.webhookSecret }
        : {}),
      store: billingStore,
    })
  : createStubBillingProvider();
/*
 * The paywall gate is one function used by the HTTP run and by every headless admission. It is off
 * unless both OPENBOT_CLOUD and OPENBOT_PAYWALL_ENFORCE say so, and administrators/owners never
 * meet it. A billing read failure fails closed only when the gate is on.
 */
const planGate = createPlanGate({
  cloud: config.cloud,
  enforce: config.paywallEnforce,
  provider: billingProvider,
  exempt: async (userId) => {
    const [user] = await database
      .select({ email: users.email })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    if (!user) return false;
    if (isConfiguredAdmin(user.email, config.auth?.initialAdminEmails ?? []))
      return true;
    return (await roleRepository.rolesForUser(userId)).includes("admin");
  },
});
configurePlanGate(planGate);

/*
 * S-01 (#772 r3): the live gate itself reads the SQL count (2 s cache, sticky), created before auth
 * and the gateway. Hooks only invalidate the cache; no person path depends on being listed. `shared()`
 * is a closure because the provider instance is built later; the first count is at boot. A second
 * person who arrives after boot blocks the computer on the next request; revoking does not reopen it.
 */
const sharedComputerGate = createSharedComputerGate({
  shared: () =>
    isSharedComputerProvider({
      providerIsolation: computerProvider?.isolation ?? null,
      envComputerProvider: process.env.COMPUTER_PROVIDER,
    }),
  countActive: () => peopleStore.countActive(),
});

const emailAppUrl =
  config.appUrl ?? config.publicUrl ?? `http://localhost:${config.port}`;
/*
 * A person's sign-in ending here ends their browsers' Recorders with it, however it ends: they sign out, their sessions
 * are ended (by them, an administrator, the directory, the identity provider), or they are removed. Retried, and when it
 * still fails the sign-in does not end either (recorder/sign-out.ts). Called only once something ends, which comes after
 * the Recorder's wiring below exists.
 */
const signOutRecorders = (userId: string, ending: string) =>
  recorderExtension.signOut(userId, ending);
// Its own const so the Recorder can re-check a stored session through `verifySessionQuietly`.
const organizationAuth = config.organizationAuthUrl
  ? createOrganizationAuth({
      authorityUrl: config.organizationAuthUrl,
      materializeUser: organizationUserStore(
        database,
        config.auth?.accountsIdentityOnly === true,
        config.auth?.initialAdminEmails ?? [],
      ),
      signOutRecorders,
    })
  : undefined;
// Its own const so the Recorder's connections can last as long as one of its sessions does.
const betterAuth =
  !organizationAuth && config.auth
    ? createAuth(
        config,
        database,
        (email) => peopleStore.isRevoked(email),
        signInAuditStore,
        {
          signOutRecorders,
          email: emailService,
          companyFeaturesAllowed,
          isInvited: (email) => betaInviteStore.isInvited(email),
          lookupInviteToken: (token) => betaInviteStore.checkToken(token),
          consumeInviteToken: (token, email) =>
            betaInviteStore.consumeToken(token, email),
          // Read when somebody signs in, by which time `entra` below exists.
          vouchesForMicrosoftToken: (token: string): boolean =>
            entra?.vouches(token) ?? false,
          // Every new person (SSO, SCIM, password, configured admin) re-counts the live gate.
          onPersonProvisioned: () => sharedComputerGate.invalidate(),
        },
      )
    : undefined;
/*
 * Invitations are the one place a person is created before they have signed in. They exist only
 * where Better Auth exists: without sign-in there is nobody to accept one.
 */
const peopleInvitations =
  betterAuth && config.auth
    ? createPeopleInvitations({
        database,
        email: emailService,
        appUrl: emailAppUrl,
        passwordAuth: config.auth.password === true,
        hashPassword: async (password) =>
          (await betterAuth.$context).password.hash(password),
        verificationUrl: async (email) => {
          const token = await createEmailVerificationToken(
            config.auth?.secret ?? "",
            email,
            undefined,
            60 * 60 * 24,
          );
          const callback = encodeURIComponent(`${emailAppUrl}/sign`);
          return `${config.publicUrl ?? emailAppUrl}/api/auth/verify-email?token=${encodeURIComponent(token)}&callbackURL=${callback}`;
        },
        auditStore: signInAuditStore,
        isRevoked: (email) => peopleStore.isRevoked(email),
        identityOnly: config.auth.accountsIdentityOnly === true,
        initialAdminEmails: config.auth.initialAdminEmails,
        onPersonActivated: () => sharedComputerGate.invalidate(),
      })
    : undefined;
/*
 * Microsoft Entra on both sides: a person's app calling OpenBot with their Entra token, and a server
 * an admin marked as reached as the signed-in person called with a token Entra issues for them.
 * Built on Better Auth's sign-in, so only where Microsoft sign-in is what this deployment runs.
 */
const entra: ReturnType<typeof createEntra> | undefined =
  betterAuth && config.auth?.microsoft
    ? createEntra({
        microsoft: config.auth.microsoft,
        authConfig: config.auth,
        auth: betterAuth,
        database,
        isRevoked: (email) => peopleStore.isRevoked(email),
        companyFeaturesAllowed,
      })
    : undefined;
const auth: AuthService | undefined =
  organizationAuth ??
  (betterAuth && entra ? withEntraBearer(betterAuth, entra) : betterAuth);
/*
 * The app sign-in (`#302`). A single-person install has no sign-in and therefore no app to
 * authorize, and an install that delegates to an organization authority gets its sign-in from
 * there, so both are left without one. Everyone else gets the authorization server the desktop,
 * mobile and command-line clients expect.
 */
const oauthProvider = (() => {
  if (!auth || !config.auth || config.singleUser || config.organizationAuthUrl)
    return undefined;
  // The same in-process limiter the public waitlist uses, one window per endpoint and caller. It
  // is per replica, like that one: enough to stop a password-like grind, not a shared quota.
  const limits = {
    authorize: createWaitlistRateLimiter({ limit: 30, windowMs: 60_000 }),
    token: createWaitlistRateLimiter({ limit: 20, windowMs: 60_000 }),
    revoke: createWaitlistRateLimiter({ limit: 30, windowMs: 60_000 }),
  };
  return createOAuthProvider({
    store: createOAuthStore(database),
    rateLimit: (endpoint, caller) =>
      limits[endpoint].take(`${endpoint}:${caller}`),
    getSession: async (headers) =>
      (await auth.api.getSession({
        headers,
        query: { disableCookieCache: true },
      })) ?? null,
    // The person is read on every request, so a removed person or a role taken away stops a token
    // that was minted while they still had it.
    // Only the Better Auth session this page reads can be ended here; any other sign-in (an
    // organization authority) has its own sign-out, so the page does not offer the switch.
    signOut: betterAuth
      ? async (headers) =>
          (await betterAuth.api.signOut({ headers, asResponse: true })) ?? null
      : undefined,
    loadActor: async (userId) => {
      const [person] = await database
        .select({
          id: users.id,
          email: users.email,
          name: users.name,
          image: users.image,
        })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);
      if (!person) return null;
      const roles = await roleRepository.rolesForUser(userId);
      const role = roles.includes("admin")
        ? "admin"
        : roles.includes("user")
          ? "user"
          : null;
      return role ? { ...person, role } : null;
    },
    /*
     * THE PERSON WITHOUT THEIR ROLE (#448). A guest signs in to the app to be told who they are,
     * and the app is put on their own computer; that is a confirmed identity, not a member of this
     * workspace. Read here rather than by `loadActor`, which answers null for exactly the accounts
     * this exists for.
     */
    loadIdentity: async (userId) => {
      const [person] = await database
        .select({
          id: users.id,
          email: users.email,
          name: users.name,
          image: users.image,
        })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);
      return person ?? null;
    },
    /*
     * WHETHER THE ADDRESS IS CONFIRMED (#448, point 5). The invitation link marks it when it is
     * spent, and a provider's own verified e-mail marks it at sign-in; both write
     * `users.emailVerified`. An unconfirmed account has no identity to hand an app.
     */
    isVerified: async (userId) => {
      const [person] = await database
        .select({ emailVerified: users.emailVerified })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);
      return person?.emailVerified === true;
    },
    /*
     * REMOVED MEANS REMOVED, INCLUDING THE APP'S TOKENS (#448, review point 2). The deny list was
     * checked at the cookie's door and nowhere else, so an app's bearer outlived the removal and the
     * refresh went on minting new ones. Read here, on every request, it ends with the removal.
     */
    isRevoked: (email) => peopleStore.isRevoked(email),
    // Guest accounts exist only where the flag is on (#448, review point 4).
    guests: config.auth?.accountsIdentityOnly === true,
    // A self-hosted OpenBot is one organization. A cloud deployment replaces this with its own
    // membership directory; nothing above knows how memberships are stored.
    organizations: singleOrganizationDirectory(),
    baseUrl: config.publicUrl ?? config.auth.baseUrl,
    productName: productName(),
  });
})();
const { resolveRequestActor, identifyUser, identifyActor } = createRequestActor(
  {
    singleUser: config.singleUser,
    singleUserAccess: config.singleUserAccess,
    install: config.install,
    // Answered only on the capture pass. Called per request, after the Recorder's wiring below exists.
    resolveRecorder: (request) => recorderExtension.resolve(request),
    resolveOAuth: oauthProvider?.resolveRequestActor,
    getSession: async (headers) =>
      (await auth?.api.getSession({ headers })) ?? null,
    rolesForUser: (id) => roleRepository.rolesForUser(id),
  },
);
// Where a person's own OpenBot browser may go: not where Bots may, but where their browser on their own laptop would
// (browser/egress.ts). On a host-side computer of people's browsers that is their own desktop, so everywhere.
const personBrowserPolicy = personBrowserEgressPolicy({
  native: config.browser !== undefined,
  allowPrivateHosts: config.computer?.allowPrivateHosts ?? false,
  openbotUrls: [config.publicUrl, config.appUrl],
  gatewayUrl: config.runtime.intelligence.gatewayWsUrl,
});
// Each computer is pushed its network policy on the way to the action that woke it, because a
// computer refuses every connection until one arrives (see `withPolicyPushOnWake`). A person's own
// browser is found where it runs (OPENBOT_BROWSER_URL, else the same provider) and pushed theirs.
const computerProvider = config.computer
  ? withPolicyPushOnWake(
      withPersonBrowsers(
        createComputerProvider(config.computer),
        config.browser?.url,
        config.edition,
      ),
      {
        policyForBot: (botId) =>
          isPersonBrowserId(botId)
            ? Promise.resolve(personBrowserPolicy)
            : enterpriseControls()?.policyForBot(botId),
        ...(config.computer.token ? { token: config.computer.token } : {}),
        ...(config.webBotAuth ? { webBotAuth: config.webBotAuth } : {}),
      },
    )
  : undefined;

/** Why Record is refused in a Bot's browser here, or undefined where each Bot has a computer of its own, or the one
 * computer is the one person's (the personal edition). */
const recordRefused =
  botRecordRefusal(computerProvider, config.edition) ?? undefined;

if (computerProvider?.warm) {
  void computerProvider.warm();
}
// What Bots may do on their computers. Configuration supplies the deployment's default; an
// administrator can change it while running, and a restart returns to the configured one.
const policyStore = createPolicyStore(
  config.computer?.policy ?? DEFAULT_ACTION_POLICY,
  database,
);
// A boundary an administrator set is read back before the first action is decided, so a restart no
// longer silently returns to the configured default.
const policySource = await policyStore.load();
/*
 * And kept current afterwards.
 *
 * A boundary an administrator changes arrives at one server. Without this, every other server keeps
 * enforcing what it read at boot, so a new deny rule stops roughly one action in N while the screen
 * and the audit row both report success. See policy-listener.ts.
 */
const policyListener = await startPolicyListener(
  config.databaseUrl,
  policyStore,
);

/*
 * Record which boundary this process started with.
 *
 * The trail records the boundary a process starts with, so later audit reads can distinguish the
 * configured default from any administrator-updated policy that was persisted before restart.
 *
 * Not awaited and never fatal. A deployment must not fail to start because its audit trail is
 * unavailable, and the row is a note for a reader rather than something the server depends on.
 */
const bootAuditStore = createAuditStore(database);
// The gallery every headless turn offers its Bot, refusals written to the same trail.
const componentCatalog = headlessComponentCatalog({
  store: componentStore,
  audit: auditSink(bootAuditStore),
});
// One store: the gateway writes through it, a route reads it, and the sweep below takes the old ones out.
const pageFrameStore = createPageFrameStore(database);
let deliveryNotifications: (
  scope: DeliveryScope,
  input: {
    id: string;
    text: string;
    kind: "reply" | "question" | "approval";
    requestId?: string;
  },
) => Promise<void> = async () => {
  throw new Error("Delivery is not initialized.");
};

/**
 * Who a routine acts as, resolved the way {@link resolveRequestActor} resolves it.
 *
 * THE ROLE IS READ, NOT ASSUMED. Which coworkers exist is decided per person and an administrator
 * sees Bots a user does not, so hardcoding `role: "user"` here would hide an administrator's own Bots
 * from their own routine — the routine would fail with "that Bot is no longer registered" for a Bot
 * sitting in front of them in chat. This asks the same repository the request path asks, so a routine
 * sees exactly the coworkers its owner sees.
 */
const actorFor = async (ownerUserId: string): Promise<AgentActor> => {
  // One person, and they are an administrator. The id stays the routine owner's rather than being
  // rewritten to DEV_ACTOR's: in this mode they are the same person, and if they ever were not,
  // silently borrowing the dev actor's identity would be worse than finding nothing.
  if (config.singleUser) return { id: ownerUserId, role: DEV_ACTOR.role };
  const roles = await roleRepository.rolesForUser(ownerUserId);
  if (!roles.includes("admin") && !roles.includes("user")) {
    throw new Error("A routine requires an authorized owner.");
  }
  return {
    id: ownerUserId,
    role: roles.includes("admin") ? "admin" : "user",
  };
};
const channelSourceForRun = async (run: RunAssertion) => {
  if (!run.threadId) return null;
  const sources = await database
    .select({ channelId: channels.id, botId: channelAgents.agentId })
    .from(intelligenceChannelMappings)
    .innerJoin(channels, eq(channels.id, intelligenceChannelMappings.channelId))
    .innerJoin(
      channelMemberships,
      and(
        eq(channelMemberships.channelId, channels.id),
        eq(channelMemberships.userId, run.actorId),
      ),
    )
    .innerJoin(channelAgents, eq(channelAgents.channelId, channels.id))
    .where(
      and(
        eq(intelligenceChannelMappings.threadId, run.threadId),
        eq(intelligenceChannelMappings.userId, run.actorId),
        isNull(channels.deletedAt),
      ),
    );
  return (
    sources.find((source) => source.botId === run.botId) ??
    (run.handoff ? (sources[0] ?? null) : null)
  );
};

/*
 * A run's source conversation: a channel's own thread, or a Bot's thread in a group conversation.
 * The group lookup applies the same live-membership and own-Bot checks. See channels/group.ts.
 */
/** The Bot a person's own thread was started with; null when the thread is not theirs. */
const threadAgentLookup = async (ownerUserId: string, threadId: string) =>
  (await routineIntelligence.getThread({ threadId, userId: ownerUserId }))
    .agentId ?? null;

const sourceForCoordinationRun = async (run: RunAssertion) =>
  (await channelSourceForRun(run)) ?? groupSourceForRun(database, run);

const authoriseQuestion = async (question: PersonQuestion) => {
  const source = await sourceForCoordinationRun({
    ...question,
    botId: questionConversationBot(question),
    depth: 0,
  });
  if (question.channelId && source?.channelId !== question.channelId)
    throw new ApprovalRefusedError("The saved question source has changed.");
  if (!source)
    throw new ApprovalRefusedError(
      "That conversation is no longer available to this Bot and person.",
    );
  if (
    !(await agentProfileStore.get(
      await actorFor(question.actorId),
      question.botId,
    ))
  )
    throw new ApprovalRefusedError("That Bot is no longer available to you.");
};
const storedApprovals = createApprovalStore(database);
// Before anything reads the model environment: blank base URLs removed, Anthropic given its `/v1`.
normalizeModelBaseUrls();
const runtimeModel = runtimeModelForEnvironment(tenantPackage.model);
/**
 * Where local Intelligence's Learning thinks on the person's plan, with a record of what became of
 * each call so Settings can say why a run failed. Absent off a plan or without Desktop's secret.
 */
const learningModelEndpoint = learningModelEndpointFor(
  runtimeModel.plan,
  process.env.OPENBOT_LEARNING_MODEL_TOKEN,
  createLearningModelCalls(),
);
// And before any Bot's model is resolved: behind a gateway, the API that model takes tools on (chooseOpenAIApi).
if (chooseOpenAIApi(runtimeModel) === "responses")
  console.info(
    JSON.stringify({
      type: "openai-api",
      api: "responses",
      model: runtimeModel.defaultModel,
      message: `${runtimeModel.defaultModel} takes tools only through the Responses API, so the built-in Bots call /responses at OPENAI_BASE_URL. Set COPILOTKIT_OPENAI_API=chat to call /chat/completions instead.`,
    }),
  );

/** The deployment's own model key, resolved on every call so a rotated one is used by the next. */
const resolveDeploymentModelKey = async () => {
  const stored = await deploymentModelSettings.read();
  if (
    stored &&
    (stored.provider === "openai" || stored.provider === "anthropic")
  ) {
    const key = await deploymentModelSettings.keyFor(stored.provider);
    if (key) return key;
  }
  return resolveModelApiKey({
    encryptionKey: config.keyEncryptionKey,
    reader: credentialStore,
    provider: runtimeModel.provider,
    keyId: tenantPackage.model.credentialSecretRef,
    environment: process.env,
  });
};

/**
 * The accounts the small calls below may use when this deployment has neither a key nor a plan, on
 * one person's own machine only (`routing/connected-model.ts`). Late-bound: the accounts exist
 * further down.
 */
let connectedModelsNow: ConnectedModels | undefined;
const connectedModels: { connected?: ConnectedModels } = config.singleUser
  ? { connected: async () => (await connectedModelsNow?.()) ?? [] }
  : {};

/**
 * Pass one of tool selection, on the model the built-in Bots run on: their key, or their plan's
 * harness. See `createSkillChooser`. Built once rather than per request, because it holds nothing
 * about a person.
 */
const chooseSkills = createSkillChooser(
  runtimeModel,
  resolveDeploymentModelKey,
  connectedModels.connected,
);

/**
 * The approval reviewer's model: the deployment's own, with its key or on its plan's harness (see
 * `createModelCompleter`). On a plan it threw on every call and failed closed, so Auto-review asked
 * the person about everything. It still fails closed on an error or a timeout (`reviewAction`).
 */
const reviewActions = createModelCompleter({
  model: runtimeModel,
  ...connectedModels,
  resolveApiKey: resolveDeploymentModelKey,
  // The reviewer classifies one action before it happens. The measured default reasoning was
  // seconds per action; `none` had one wrong "ok" in the 30-action labelled set, `minimal` had
  // none, so the reviewer keeps the lowest effort that passed and the 10 s bound. On timeout the
  // gate fails closed to a question (`reviewer_unavailable`), never to an allow.
  reasoningEffort: "minimal",
  timeoutMs: 10_000,
});

/**
 * Writes a boundary from an admin's description, and reads it back (computer/policy-translate.ts).
 * The deployment's own model, with longer to answer than the router: an admin pressed a button and
 * is waiting for a rule, which is a longer answer than a router's one name, and a reasoning model
 * spends seconds before it starts.
 */
const writeBoundaries = createModelCompleter({
  model: runtimeModel,
  ...connectedModels,
  resolveApiKey: resolveDeploymentModelKey,
  timeoutMs: 45_000,
  // Room for the thinking a current Claude model does before it answers, which counts against it.
  maxTokens: 16_000,
});

/**
 * Reads an admin's question about the audit trail as filters, and reads the filters back
 * (audit-ask.ts). The deployment's own model, given as long as a boundary's writer for the same
 * reason: an admin pressed Ask and is waiting.
 */
const askTheAuditTrail = createModelCompleter({
  model: runtimeModel,
  ...connectedModels,
  resolveApiKey: resolveDeploymentModelKey,
  timeoutMs: 45_000,
  maxTokens: 16_000,
});

/** Reads "what would happen if…" as one action (what-if.ts), for an admin who pressed Ask. */
const readWhatIfQuestions = createModelCompleter({
  model: runtimeModel,
  ...connectedModels,
  resolveApiKey: resolveDeploymentModelKey,
  timeoutMs: 45_000,
  maxTokens: 16_000,
});

/*
 * The pair a headless turn is driven through, built ONCE.
 *
 * Not the runtime's own pair: `mountCopilotRuntime` keeps its client and its runner inside
 * `CopilotRuntime` and hands neither back, and reaching into that object would be a worse seam than
 * building our own from the same three settings. Built from `config.runtime.intelligence`, which is
 * required and not optional — `RuntimeCapabilities` has exactly one mode and every Intelligence field
 * with it (`config.ts:10-22`), and `loadConfig` refuses to boot without them — so there is no
 * not-in-Intelligence-mode branch to write here. If a second mode is ever added, THIS is the line that
 * has to grow a guard, and the routine runner must then be left off `createApp` entirely.
 *
 * One runner for the process, reused across firings: it opens a socket per run and holds no idle
 * connection, but its `threads` map is per instance, and a runner per turn would fragment the
 * already-running check that keeps two turns off one thread. See `toolkit/run-turn.ts`.
 */
const routineIntelligence = config.runtime.intelligence.local
  ? createIntelligenceClient(config.runtime.intelligence)
  : observeIntelligenceAuthentication(
      new CopilotKitIntelligence({
        apiUrl: config.runtime.intelligence.apiUrl,
        wsUrl: config.runtime.intelligence.gatewayWsUrl,
        apiKey: config.runtime.intelligence.apiKey,
      }),
    );
/*
 * The run token's two addresses: the set of active runs, and where a computer asks for the person's
 * TurnoGit token. The default is the server's own loopback, which is where the single-container
 * image and the local start script run the computer; a deployment whose computer lives on another
 * host sets TURNO_GH_TOKEN_URL to an address reachable from there. The public URL is deliberately
 * not the fallback: Caddy blocks /internal/*, and a token endpoint must not be public.
 */
const runTokens = createRunTokens({ secret: config.keyEncryptionKey });
/*
 * The seat that wrote each run's token file lives beside the run set: the tools ask for it while
 * the turn runs, and the end hook takes it back. Keeping it here rather than next to the end hook
 * means the two ends of the same fact sit together.
 */
const runTokenSeats = createRunTokenSeats();
const githubTokenUrl =
  process.env.TURNO_GH_TOKEN_URL?.trim() ||
  `http://127.0.0.1:${port}/internal/computer/github-token`;

/**
 * Everything a governed turn may call that acts on the person's world: the computer's tools, and the
 * request for a secret its command needs.
 *
 * THE SECRET TOOL IS HERE rather than beside the computer tools so a turn has one list. It is offered
 * only where there is a computer, for the same reason the file it produces is written there: without
 * one there is nothing that could read it.
 */
/*
 * #501: one key per computer step. It lives here because both the approvals' tools and the direct
 * routes need it, and it seals outcomes with the same key that protects credentials.
 */
const computerSteps = createComputerStepService({
  store: createComputerStepStore(database),
  key: config.keyEncryptionKey,
  redactText: (input) => secretRedaction.redactText(input),
});

const approvalComputerTools = async (
  ownerUserId: string,
  agentId: string,
  initiator: AuditInitiator,
  threadId?: string,
  runId?: string,
) => {
  if (currentRunOrigin().origin === "external") return [];
  const actor = await actorFor(ownerUserId);
  const profile = await agentProfileStore.get(actor, agentId);
  if (!profile)
    throw new ApprovalRefusedError("That Bot is no longer available to you.");
  // A Team Bot's teammate uses the Bot, not its owner's signed-in computer.
  if (!computerGateway || !canUseComputer(profile, actor)) return [];
  const seat = await computerGateway.seatFor(agentId, actor.id);
  const runToken =
    runId && githubTokenUrl
      ? {
          runId,
          userId: ownerUserId,
          agentId,
          url: githubTokenUrl,
          issue: () => runTokens.issue({ runId, userId: ownerUserId, agentId }),
          seats: runTokenSeats,
        }
      : undefined;
  const computerTools = createHeadlessComputerTools({
    gateway: computerGateway,
    seat,
    actor: { id: actor.id, userId: actor.id, initiator },
    auditStore: bootAuditStore,
    steps: computerSteps,
    ...(threadId ? { threadId } : {}),
    ...(runId ? { runId } : {}),
    ...(signInService ? { signIn: signInService } : {}),
    ...(runToken ? { runToken } : {}),
    onShellCommand: ({ command, exitCode, output }) => {
      void skillUsageStore
        .recordFromShellCommand({
          ownerUserId: actor.id,
          agentId: seat.botId,
          threadId: threadId ?? null,
          runId: runId ?? null,
          command,
          exitCode,
          output,
        })
        .catch(() => undefined);
    },
  });
  const secretTool = createSecretTool({
    store: secretStore,
    materialize: (input) =>
      computerGateway.putSecret(seat, {
        id: input.secretId,
        name: input.name,
        value: input.value,
        expiresAt: input.expiresAt,
      }),
    forget: (secretId) => computerGateway.forgetSecret(seat, secretId),
    ownerUserId,
    botId: agentId,
    threadId: threadId ?? null,
    auditStore: bootAuditStore,
  });
  return [...computerTools, secretTool];
};

/**
 * The same tools, taking the run id where the approval paths carry it (fourth argument) instead of
 * the thread id. Both the approved-action executor and the browser's approval gate pass only the
 * run; the command's `gh` wrapper needs it for the per-run token file (#206).
 */
const approvalComputerToolsForRun = (
  ownerUserId: string,
  agentId: string,
  initiator: AuditInitiator,
  runId?: string,
) => approvalComputerTools(ownerUserId, agentId, initiator, undefined, runId);

/*
 * The language server-written chat notices use. The person's own choice lives in the browser and
 * never reaches the server; the deployment's package decides (pt-BR unless its mark asks for
 * English), which is also what a run uses when it has to explain a model substitution (#188).
 */
const deliveryLocale: "pt-BR" | "en" =
  process.env.TENANT_DEFAULT_LOCALE === "en" ? "en" : "pt-BR";
/** The decision observer, replaced below once built; see `onDecided` above. */
let learningDecisionsForApprovals:
  | Pick<DecisionObserver, "approvalDecided">
  | undefined;
/** The draft-edit learner, replaced below once built; see `onDraftSent` (#800). */
let draftEditLearnerForApprovals:
  | Pick<ReturnType<typeof createDraftEditLearner>, "learnFromEdit">
  | undefined;
/**
 * The #744/#746/#760 stores take a small raw-SQL executor (`{ execute({ text, values }) }`) so
 * they can be tested without a Drizzle handle. Production hands them the Postgres client itself;
 * calling `database.execute` with that object shape throws inside Drizzle.
 */
const conversationRawDatabase = {
  execute: ({ text, values }: { text: string; values: unknown[] }) =>
    database.$client.unsafe(text, values),
};
const fullAccessStore = createPostgresFullAccessRequestStore(
  conversationRawDatabase,
);
const fullAccessService = createFullAccessRequestService({
  store: fullAccessStore,
  auditStore: bootAuditStore,
  channelEvents,
  getModeCap: async () =>
    (await storedApprovals.policy?.teamSettings())?.modeCap ?? "full",
  getBaseMode: async (ownerUserId, botId) => {
    const prefs = await storedApprovals.policy?.preferences(ownerUserId);
    return prefs?.agentModes?.[botId] ?? prefs?.mode ?? "auto";
  },
  getActiveAdmin: async () => (await peopleStore.activeAdmin?.()) ?? null,
});
await fullAccessService.hydrate();
fullAccessForCleanup = fullAccessService;
const conversationProjectService = createConversationProjectService({
  database: conversationRawDatabase,
  auditStore: bootAuditStore,
});
/**
 * The channel and members behind a thread, for compaction events (#760).
 *
 * A run passes only its thread; the hub needs the conversation's members to know whose screens to
 * write to. Read per event rather than cached, so somebody who joined the conversation sees the
 * next compaction and somebody who left does not.
 */
const conversationChannelForThread = async (threadId: string) => {
  const rows = (await conversationRawDatabase.execute({
    text: `
      SELECT
        c.id AS channel_id,
        ARRAY(
          SELECT cm.user_id
          FROM channel_memberships cm
          WHERE cm.channel_id = c.id
        ) AS member_ids
      FROM intelligence_channel_mappings icm
      INNER JOIN channels c ON c.id = icm.channel_id
      WHERE icm.thread_id = $1 AND c.deleted_at IS NULL
      LIMIT 1
    `,
    values: [threadId],
  })) as Array<Record<string, unknown>>;
  const row = Array.isArray(rows) ? rows[0] : undefined;
  if (!row) return null;
  const memberIds = Array.isArray(row.member_ids)
    ? row.member_ids.map(String)
    : [];
  return { channelId: String(row.channel_id), memberIds };
};
const conversationContextService = createConversationContextService({
  database: conversationRawDatabase,
  channelEvents,
  resolveChannelForThread: conversationChannelForThread,
  workspaceRoot:
    config.hermesProfiles?.home ??
    process.env.OPENBOT_AGENT_WORKSPACE?.trim() ??
    join(homedir(), ".openbot", "conversations"),
});
await conversationContextService.hydrate();
const approvalService = createServerApprovalService({
  storedApprovals,
  config,
  sourceForCoordinationRun,
  agentProfileStore,
  fullAccess: fullAccessService,
  /*
   * The evidence of the person's answer (`LEARN-LOOP`, fatia 2). Resolved when the decision happens,
   * not now: the learning store is built further down, and an approval answered before it exists
   * simply records nothing.
   */
  onDecided: async (input) => {
    await learningDecisionsForApprovals?.approvalDecided(input);
  },
  onDraftSent: async (edit) => {
    await draftEditLearnerForApprovals?.learnFromEdit(edit);
  },
  actorFor,
  database,
  authoriseQuestion,
  routineIntelligence,
  threadAgentId: threadAgentLookup,
  approvalComputerTools: approvalComputerToolsForRun,
  review: (prompt, signal) => reviewActions(prompt, signal),
  /*
   * The language a chat notice is written in. The person's own choice lives in their browser and
   * never reaches the server; Turno's own language is pt-BR (#121), and a deployment whose mark asks
   * for English sets it here — the server has no brand locale of its own to read.
   */
  deliveryLocale,
  // Assigned further down, once delivery is wired.
  notify: (scope, input) => deliveryNotifications(scope, input),
});
/*
 * The verticals this deployment's packages carry. The registry reads each package's
 * `vertical.yaml`; `index.ts` names none of them, and a second vertical adds a definition there
 * without touching this file.
 */
const verticals = createVerticals({
  database,
  packageDirectory: config.tenantPackageDirectory,
});
/*
 * The bridge's run journal, only where the bridge can exist: local PostgreSQL, which is where the
 * durable conversation already lives. Boot marks anything the previous process left active as lost;
 * the bridge does the same half it can see when it starts.
 */
const agentHermesRuns = config.runtime.intelligence.local
  ? createAgentHermesRunStore(config.runtime.intelligence.local.databaseUrl)
  : undefined;
/** The per-Bot profile lease: the bridge takes it before a run, the memory routes check it. */
const agentHermesLeases = config.runtime.intelligence.local
  ? createHermesProfileLeaseStore(config.runtime.intelligence.local.databaseUrl)
  : undefined;
/**
 * What the Bots' runs teach: memory identities, the events feed and the lease hooks (learning/run-learning.ts).
 * Built only where the lease is, so a deployment without the run journal records nothing.
 */
const agentHermesLearningStore =
  config.runtime.intelligence.local && agentHermesLeases
    ? createLearningStore(config.runtime.intelligence.local.databaseUrl)
    : undefined;
const agentHermesLearning =
  agentHermesLearningStore && agentHermesLeases
    ? createRunLearning({
        store: agentHermesLearningStore,
        leases: agentHermesLeases,
        profileDirFor: (botId) => hermesProfileDirFor(botId),
        log: (line) => console.info(JSON.stringify(line)),
      })
    : undefined;
/**
 * When a Bot's Hermes run ends, the skills that run made are held for the person (learning/hermes-skills.ts).
 * Wraps the store's `upsert` only; every other call passes through untouched. A failed scan is logged and
 * never fails the run registration.
 */
const HERMES_RUN_ENDED = new Set(["completed", "cancelled", "lost"]);
const agentHermesRunsWithLearning =
  agentHermesRuns && config.hermesProfiles
    ? new Proxy(agentHermesRuns, {
        get(target, property) {
          if (property !== "upsert") {
            const value = Reflect.get(target, property, target);
            return typeof value === "function" ? value.bind(target) : value;
          }
          return async (input: Parameters<typeof target.upsert>[0]) => {
            const row = await target.upsert(input);
            if (HERMES_RUN_ENDED.has(input.status)) {
              const dir = hermesProfileDirFor(input.botId);
              // The skills held before this scan, so only the ones it newly held become proposals.
              const seen = new Set(
                (await listSkillSuggestions(dir).catch(() => [])).map(
                  (skill) => `${skill.key}#${skill.hash}`,
                ),
              );
              const held = await quarantineNewSkills(dir).catch(
                (error: unknown) => {
                  console.error(
                    JSON.stringify({
                      type: "hermes-skills-scan-failed",
                      botId: input.botId,
                      reason:
                        error instanceof Error ? error.message : String(error),
                    }),
                  );
                  return undefined;
                },
              );
              if (held && agentHermesLearning)
                await agentHermesLearning.recordSkillProposals({
                  botId: input.botId,
                  runId: input.openbotRunId,
                  threadId: input.threadId,
                  fresh: held
                    .filter((skill) => !seen.has(`${skill.key}#${skill.hash}`))
                    .map((skill) => ({ key: skill.key, hash: skill.hash })),
                });
            }
            return row;
          };
        },
      })
    : agentHermesRuns;
/** The folder one Bot's Hermes profile is written to, as the provisioner names it. */
function hermesProfileDirFor(agentId: string): string {
  if (!config.hermesProfiles)
    throw new Error("Hermes profiles are not configured.");
  return join(
    config.hermesProfiles.home,
    "profiles",
    hermesProfileNameFor(agentId),
  );
}
if (agentHermesRuns) {
  /*
   * Await both before anything listens. The mark is what closes the previous process's open rows,
   * and without a clock cutoff it can only be safe if no new registration can arrive while it runs.
   * The HTTP server starts at the end of this file, after this point.
   */
  await agentHermesRuns.ready();
  await agentHermesRuns.markRunningLost();
}
/*
 * One Hermes profile per configured Bot. The model key is resolved here, from the deployment's
 * credential store, and written only into the profile's 0600 `.env`; it is never logged and never
 * returned. A Hermes home that is not mounted leaves this off, as it was before M5.
 */
/** Costs a proxied Bot's calls from its ledger; assigned where the profile sync is built. */
let recordProxiedUsage:
  | ((route: { ownerScope: Scope }) => Promise<number>)
  | undefined;
let reprovisionBots:
  | ((ownerUserId: string | "all") => Promise<void>)
  | undefined;
/** Writes one Bot's Hermes profile, for a run that found it missing. Set once the sync is ready. */
let ensureHermesProfileFor: ((botId: string) => Promise<void>) | undefined;
let syncHermesProfiles:
  | ((model?: {
      provider: "openai" | "anthropic";
      defaultModel: string;
    }) => Promise<void>)
  | undefined;
/**
 * The last usage reading per person and account, for both plan sources (#436). Declared beside the
 * sources because both the quota route and `personPlanQuota` use them.
 */
let claudeUsageCache: UsageCache<ClaudeCodeUsage> | undefined;
let grokUsageCache: UsageCache<GrokUsage> | undefined;
/** The Claude Plan accounts, when this deployment can run the official CLI. */
let claudeAccountsForRoutes:
  | ReturnType<typeof createClaudeCodeAccounts>
  | undefined;
/** The Antigravity Plan accounts, when this deployment can run the official CLI. */
let antigravityPlanAccountsForRoutes:
  | ReturnType<typeof createAntigravityPlanAccounts>
  | undefined;
/**
 * The models a person's Claude plans offer, for the picker (#365). A plan runs a whole Bot through
 * the official CLI (`claudeCode: true` in the provisioner), so these are `agentOnlyModels` of the
 * catalogue: listed, never a conversation's route. Only connected accounts of the person
 * (`list(actorId)` is bound to the owner). Reading an account runs `claude auth status`, so a
 * person's answer is kept for a minute: the catalogue is read on every conversation.
 */
const claudePlanCache = new Map<
  string,
  { at: number; models: Promise<ModelOption[]> }
>();
function claudePlanModels(actorId: string): Promise<ModelOption[]> {
  const source = claudeAccountsForRoutes;
  if (!source) return Promise.resolve([]);
  const cached = claudePlanCache.get(actorId);
  if (cached && Date.now() - cached.at < 60_000) return cached.models;
  const models = source
    .list(actorId)
    .then(({ accounts }) =>
      claudePlanOptions(accounts, (id) =>
        modelCatalogue.capabilityFor("anthropic", id),
      ),
    )
    .catch(() => [] as ModelOption[]);
  claudePlanCache.set(actorId, { at: Date.now(), models });
  return models;
}
/** The models a person's Antigravity plans offer, for the picker (agent-only, like Claude's). */
const antigravityPlanCache = new Map<
  string,
  { at: number; models: Promise<ModelOption[]> }
>();
function antigravityPlanModels(actorId: string): Promise<ModelOption[]> {
  const source = antigravityPlanAccountsForRoutes;
  if (!source) return Promise.resolve([]);
  const cached = antigravityPlanCache.get(actorId);
  if (cached && Date.now() - cached.at < 60_000) return cached.models;
  const models = source
    .list(actorId)
    .then(({ accounts }) =>
      antigravityPlanOptions(accounts, (id) =>
        modelCatalogue.capabilityFor("google", id),
      ),
    )
    .catch(() => [] as ModelOption[]);
  antigravityPlanCache.set(actorId, { at: Date.now(), models });
  return models;
}
/** The xAI Plan accounts, when this deployment can run the official `grok` CLI. */
let grokAccountsForRoutes: ReturnType<typeof createGrokAccounts> | undefined;
const oauthPython = process.env.HERMES_OAUTH_PYTHON?.trim();
const oauthSource = process.env.HERMES_OAUTH_SOURCE?.trim();

/*
 * The Bots this deployment serves from its own Hermes. A run to one of these endpoints is admitted
 * only while the persistent fence is open; the set is filled from the same rows the profile
 * provisioner reads, before the server starts listening.
 */
const hermesAdmissionEndpoints = new Set<string>();
for (const endpoint of [
  config.managedAgent?.endpoint,
  config.managedAgent?.alsoRun,
]) {
  if (endpoint) hermesAdmissionEndpoints.add(endpoint.toString());
}

/*
 * The company-owned gateway adapter. It is built only when the deployment names an installation,
 * so an ordinary deployment never gains a Docker dependency or a logout path. Boot recovery runs
 * here, before profiles are synchronized and before the HTTP server exists: a fence left closed by
 * a crash is finished, never reopened as if it had been connected.
 */
const hermesAccount = await (async () => {
  const profiles = config.hermesProfiles;
  const disconnect = profiles?.disconnect;
  if (!disconnect || !profiles) return undefined;
  if (!agentHermesRuns || !config.runtime.intelligence.local)
    throw new Error(
      "HERMES_INSTALLATION requires local PostgreSQL for the persistent admission fence.",
    );
  if (!oauthPython || !oauthSource)
    throw new Error(
      "HERMES_INSTALLATION requires HERMES_OAUTH_PYTHON and HERMES_OAUTH_SOURCE to remove the credential.",
    );
  const gateway = await createHermesDockerGatewayFromName({
    installation: disconnect.installation,
    containerName: disconnect.containerName,
    docker: createDockerCliApi(),
  });
  const admission = createHermesAdmission(
    config.runtime.intelligence.local.databaseUrl,
    disconnect.installation,
  );
  const pool = createHermesPoolClearer({
    home: profiles.home,
    provider: "openai-codex",
    run: hostPoolRunner({
      python: oauthPython,
      source: oauthSource,
      script: `${import.meta.dir}/../scripts/hermes-pool-clear.py`,
      home: profiles.home,
    }),
  });
  const audit = createHermesDisconnectAudit({
    store: bootAuditStore,
    installation: disconnect.installation,
    provider: "openai-codex",
  });
  // Every Hermes-run Bot of this installation, read when a disconnect runs.
  const hermesBotIds = async (): Promise<string[]> => {
    const rows = await database
      .select({ id: agents.id, configuration: agents.configuration })
      .from(agents)
      .innerJoin(agentProfiles, eq(agentProfiles.agentId, agents.id))
      .where(
        and(eq(agents.type, "remote_ag_ui"), isNull(agentProfiles.deletedAt)),
      );
    return rows
      .filter((row) =>
        runsOnHermes(
          row.configuration,
          config.managedAgent?.endpoint?.toString(),
        ),
      )
      .map((row) => row.id);
  };
  const lifecycle = createHermesAccountLifecycle({
    installation: disconnect.installation,
    provider: "openai-codex",
    botIds: hermesBotIds,
    admission,
    runs: agentHermesRuns,
    gateway,
    pool,
    audit,
    hasRecoveryAudit: async (owner) => {
      const rows = await database.execute(sql`
        SELECT 1 AS found FROM audit_events
        WHERE event_type = 'credential.revoked'
          AND target_type = 'model_account'
          AND target_id = ${`${disconnect.installation}:openai-codex`}
          AND payload->>'recoveryOwner' = ${owner}
        LIMIT 1`);
      return rows.length > 0;
    },
  });
  await lifecycle.recover();
  return lifecycle;
})();

const hermesOAuth =
  config.hermesProfiles && oauthPython && oauthSource
    ? createHermesOAuth(
        privateHermesRouter({
          home: config.hermesProfiles.home,
          python: oauthPython,
          source: oauthSource,
          script: `${import.meta.dir}/../scripts/hermes-oauth-router.py`,
        }),
        {
          onConnected: async () => {
            await syncHermesProfiles?.();
          },
          ...(hermesAccount
            ? {
                disconnect: (actorUserId: string) =>
                  hermesAccount.disconnect(actorUserId),
              }
            : {}),
        },
      )
    : undefined;
if (config.hermesProfiles) {
  const profiles = config.hermesProfiles;
  /*
   * The named Claude Plan accounts: the official CLI's own login, one folder per account. Created
   * here, before the provisioner, because a Bot's profile points at the folders of the account it
   * picked.
   */
  const claudeAccounts = createClaudeCodeAccounts({
    home: profiles.home,
    // "Needs reconnecting" must not outlive the sign-in that fixed it (#467).
    onLoginChanged: (owner, account) =>
      claudeUsageCache?.forget(owner, account),
    // The operator's path, or the official Claude Code where its installer put it.
    executable: locateClaudeCode(process.env, homedir()),
    // macOS keeps Claude Code's login in the Keychain, found under the real HOME.
    ...(process.platform === "darwin" ? { systemHome: homedir() } : {}),
    ...(process.env.PATH ? { path: process.env.PATH } : {}),
    usageHelper: `${import.meta.dir}/../scripts/hermes-claude-code-usage.py`,
    // The same interpreter and source the account helpers run on (see `modelAccountsPool`).
    ...modelAccountsHermesFromEnv(process.env, homedir()),
  });
  claudeAccountsForRoutes = claudeAccounts;

  /*
   * The Antigravity Plan accounts: the official CLI's own login, one folder per account. The
   * binary is downloaded on demand and verified against the lock; until then the screen says
   * "not installed" and the route's /install does the download.
   */
  const antigravityPlanAccounts = createAntigravityPlanAccounts({
    home: profiles.home,
    lock: ANTIGRAVITY_LOCK,
    ...(process.env.PATH ? { path: process.env.PATH } : {}),
    onLoginChanged: (owner, account) => {
      antigravityPlanCache.delete(owner);
      void account;
    },
  });
  antigravityPlanAccountsForRoutes = antigravityPlanAccounts;
  const antigravityPlanProvisioning = {
    executable: antigravityExecutablePath(profiles.home, ANTIGRAVITY_LOCK),
    sha256: ANTIGRAVITY_LOCK.binarySha256,
    pluginSource: `${import.meta.dir}/../scripts/hermes-antigravity-plugin`,
    homeDirFor: (accountId: string) =>
      antigravityPlanAccounts.dirs(accountId).home,
    appDataDirFor: (accountId: string) =>
      antigravityPlanAccounts.dirs(accountId).app,
    geminiDirFor: (accountId: string) =>
      antigravityPlanAccounts.dirs(accountId).gemini,
    hasLogin: (accountId: string) =>
      antigravityPlanAccounts.hasLogin(accountId),
  };

  /*
   * The xAI Plan accounts: the official `grok` CLI's own device sign-in, one folder per account.
   *
   * No `systemHome` here, unlike Claude: the CLI keeps its credential in `GROK_HOME/auth.json` on
   * every platform, so an account's own HOME is enough to keep two subscriptions apart.
   */
  /*
   * THE BINARY IS ONLY USED WHEN ITS HASH IS KNOWN. The image installs it and writes the hash the
   * build verified (`grok-sha.ts`); `HERMES_GROK_SHA256` still wins for a deployment that pins its
   * own build. Without either, the CLI is treated as absent, so the screen says "not installed"
   * rather than running a binary nobody verified — the same rule the Claude Plan follows.
   */
  const grokExecutable = locateGrok(process.env, homedir());
  const grokSha256 = readGrokSha256(process.env);
  const grokAccounts = createGrokAccounts({
    home: profiles.home,
    executable: grokExecutable && grokSha256 ? grokExecutable : "",
    ...(process.env.PATH ? { path: process.env.PATH } : {}),
  });
  grokAccountsForRoutes = grokAccounts;

  /*
   * ONE USAGE CACHE FOR EACH PLAN SOURCE (#436).
   *
   * The quota route and `/api/usage/me` read the same plan windows, and each read starts a process
   * inside that account's folders. They now share one cache per process: a fresh reading is answered
   * at once, a stale one is answered at once with a refresh in the background, and a person opening
   * the rings does not wait on Anthropic. See model-accounts/usage-cache.ts for the rule.
   */
  if (claudeAccounts)
    claudeUsageCache = createUsageCache((owner, account) =>
      claudeAccounts.usage(owner, account),
    );
  grokUsageCache = createUsageCache((owner, account) =>
    grokAccounts.usage(owner, account),
  );

  const oauthMode = process.env.HERMES_PROFILE_AUTH_MODE === "oauth";
  if (oauthMode && !hermesOAuth)
    throw new Error(
      "Hermes OAuth requires HERMES_OAUTH_PYTHON and HERMES_OAUTH_SOURCE.",
    );
  /*
   * The official Claude Code binary, when the operator installed it. It is no longer a deployment
   * mode: a Bot picks the Claude Plan per agent (`agent_model_settings`), so one deployment serves
   * a Bot on a Claude subscription and another on a key at the same time. Empty, the screen offers
   * "not installed" and profiles are provisioned exactly as before.
   */
  const claudeExecutable = locateClaudeCode(process.env, homedir());
  // The variable wins; a container reads the hash its own build verified, from the file beside the
  // binary. See `agents/claude-code-sha.ts` for why the Dockerfile cannot carry one value per arch.
  const claudeSha256 = readClaudeCodeSha256(process.env);
  const claudeCode =
    claudeExecutable && claudeSha256
      ? {
          acpCommand:
            process.env.HERMES_CLAUDE_CODE_ACP_COMMAND?.trim() ||
            "claude-agent-acp",
          claudeExecutable,
          sha256: claudeSha256,
          pluginSource: `${import.meta.dir}/../scripts/hermes-claude-code-plugin`,
          // The operator's own default, for a profile that names no account.
          authDir: join(profiles.home, "claude-code-auth"),
          homeDir: join(profiles.home, "claude-code-home"),
          // One folder per named Claude Code account, created by the accounts module.
          authDirFor: (accountId: string) =>
            claudeAccounts.dirs(accountId).auth,
          homeDirFor: (accountId: string) =>
            claudeAccounts.dirs(accountId).home,
        }
      : undefined;
  const provisionerFor = (chosen?: {
    provider: "openai" | "anthropic";
    defaultModel: string;
  }) => {
    /*
     * OAuth profiles have their own provider, so an administrator's API-key model does not
     * overwrite them. Every other profile follows the chosen provider and model; a Bot that picked
     * the Claude Plan takes its own path in the provisioner (`claudeCode: true`).
     */
    const provider = oauthMode
      ? "openai-codex"
      : (chosen?.provider ?? runtimeModel.provider);
    const defaultModel = oauthMode
      ? (chosen?.defaultModel ?? runtimeModel.defaultModel)
      : (chosen?.defaultModel ?? runtimeModel.defaultModel);
    const baseUrl =
      provider === "anthropic"
        ? process.env.ANTHROPIC_BASE_URL?.trim()
        : provider === "openai"
          ? process.env.OPENAI_BASE_URL?.trim()
          : undefined;
    return createHermesProfileProvisioner({
      home: profiles.home,
      model: {
        provider,
        defaultModel,
        ...(oauthMode
          ? { authMode: "oauth" as const }
          : baseUrl
            ? { baseUrl }
            : {}),
      },
      mcpToken: profiles.mcpToken,
      disabledToolsets: profiles.disabledToolsets,
      ...(profiles.bridgeHost ? { bridgeHost: profiles.bridgeHost } : {}),
      resolveApiKey: async () => (await resolveDeploymentModelKey()) ?? "",
      ...(claudeCode ? { claudeCode } : {}),
      antigravityPlan: antigravityPlanProvisioning,
      ...(hermesOAuth
        ? {
            hasOAuthCredential: async (provider: string) =>
              provider === "openai-codex" &&
              (await hermesOAuth.connected("openai-codex")),
          }
        : {}),
    });
  };
  /**
   * The remote Bots to provision, each with the model it must use: its owner's proxy, the company's
   * proxy, or the current path (no override). A Bot whose proxy does not come up keeps the current path.
   */
  /**
   * The route one panel pick goes through. A named account is reached through its own proxy path, so
   * its calls are answered by that account and never moved to another one. With no account, the Bot's
   * route as before, which lets the pool choose.
   */
  const routeForPick = async (
    botId: string,
    ownerUserId: string | null,
    provider: string,
    accountId: string | null,
  ): Promise<BotRoute | null> => {
    if (!accountId) return botRouter.resolve({ botId, ownerUserId, provider });
    const poolProvider = PROXY_POOL_PROVIDER[provider];
    if (!poolProvider) return null;
    const scopes: Array<
      { kind: "person"; userId: string } | { kind: "company" }
    > = [];
    if (ownerUserId) scopes.push({ kind: "person", userId: ownerUserId });
    if (await companyAccountsAllowed()) scopes.push({ kind: "company" });
    for (const scope of scopes) {
      const row = (await modelAccountStore.list(scope)).find(
        (item) => item.id === accountId && item.provider === poolProvider,
      );
      if (!row) continue;
      try {
        const home = await modelAccountsPool.homeFor(scope);
        const key =
          scope.kind === "company" ? "company" : `person:${scope.userId}`;
        const handle = await profileProxies.ensure(key, home);
        return {
          ownerScope: scope,
          poolProvider,
          baseUrl: handle.baseUrlFor(poolProvider, botId, row.poolEntryId),
          apiKey: handle.token,
          reason:
            scope.kind === "company" ? "company_account" : "owner_account",
        };
      } catch {
        return null;
      }
    }
    return null;
  };
  /** The `auto` fallback entries of one Bot, in order. An entry that has no route is left out and logged. */
  const fallbackEntriesFor = async (
    botId: string,
    ownerUserId: string | null,
    order: readonly {
      provider: string;
      model: string;
      accountId?: string | null;
      reasoningEffort?: string | null;
    }[],
  ): Promise<HermesProfileFallback[]> => {
    const entries: HermesProfileFallback[] = [];
    const listing = await (ownerUserId && catalogueForActor
      ? catalogueForActor({ id: ownerUserId })
      : modelCatalogue
    ).read();
    for (const candidate of order) {
      const route = await routeForPick(
        botId,
        ownerUserId,
        candidate.provider,
        candidate.accountId ?? null,
      );
      if (!route) {
        console.info(
          JSON.stringify({
            type: "hermes-fallback-skipped",
            botId,
            provider: candidate.provider,
          }),
        );
        continue;
      }
      entries.push({
        provider: candidate.provider,
        model: candidate.model,
        baseUrl: route.baseUrl,
        apiKey: route.apiKey,
        effort: fallbackEffort(listing, candidate),
      });
    }
    return entries;
  };
  const profileBots = async (
    model:
      | { provider: "openai" | "anthropic"; defaultModel: string }
      | undefined,
    ownerUserId: string | "all",
  ) => {
    /*
     * WHAT THE PLATFORM DOOR ACTUALLY OFFERS, from the door's own catalogue (`configureToolsOffered`)
     * rather than a list written here: the literal it replaced, `["board_create"]`, was one tool out
     * of the several listed and would have stayed true by luck alone.
     *
     * Read here, per sync, rather than once at boot: a deployment that installs an app later gets
     * the new name on its next profile sync. `platformApps` is declared further down this module but
     * is assigned before any sync runs — the boot sync is below it, and every other caller is a
     * request handler — so the read is safe and the closure keeps it out of the module's own load.
     */
    const configureTools = await configureToolsOffered(platformApps);
    const rows = await database
      .select({
        id: agents.id,
        name: agents.name,
        type: agents.type,
        configuration: agents.configuration,
        roleDescription: agentProfiles.roleDescription,
        ownerUserId: agentProfiles.ownerUserId,
      })
      .from(agents)
      .innerJoin(agentProfiles, eq(agentProfiles.agentId, agents.id))
      .where(
        and(eq(agents.type, "remote_ag_ui"), isNull(agentProfiles.deletedAt)),
      );
    const provider = model?.provider ?? runtimeModel.provider;
    const bots: HermesProfileBot[] = [];
    for (const row of rows) {
      if (row.type !== "remote_ag_ui") continue;
      if (
        !runsOnHermes(
          row.configuration,
          config.managedAgent?.endpoint?.toString(),
        )
      )
        continue;
      if (ownerUserId !== "all" && row.ownerUserId !== ownerUserId) continue;
      const configuration = row.configuration as {
        endpoint?: unknown;
      } | null;
      const bot: HermesProfileBot = {
        id: row.id,
        name: row.name,
        roleDescription: row.roleDescription,
        /*
         * WHAT THE PLATFORM DOOR ACTUALLY OFFERS THIS BOT, read from that door's own catalogue rather
         * than from a list written here. It used to be the literal `["board_create"]`, which is one
         * tool out of the several the catalogue holds and would have stayed true by luck alone: a
         * Backlog or memory tool renamed or removed upstream would have left the profile claiming a
         * capability the door no longer had, and a new one would never have reached the guidance.
         *
         * Only the names: `configureGuidance` decides from them whether the `<configure>` section is
         * worth writing, and it is already the same function the built-in engine uses.
         */
        configureTools,
        endpoint:
          typeof configuration?.endpoint === "string"
            ? configuration.endpoint
            : null,
      };
      /*
       * The panel's model for this Bot: its primary through its own route, and an `auto` fallback list,
       * each entry through its own route. A pick this deployment cannot route is ignored for the run and
       * logged, so the Bot keeps the deployment's model rather than failing.
       */
      const ownerId = row.ownerUserId ?? null;
      const settings = await agentModelSettings.get(row.id);
      const pick = settings.model;
      /*
       * The Claude Plan is a per-Bot pick, like an account model: the profile runs on the official
       * CLI with the named account's folders, and not through a proxy route. A pick whose account
       * no longer exists falls back to the deployment's model rather than failing the sync.
       */
      const claudePlan = pick?.provider === "claude-code";
      if (claudePlan) {
        /*
         * Only the account of the Bot's OWN owner. The screen is not the authority: a pick that
         * points at somebody else's subscription is refused here, logged, and the Bot keeps the
         * deployment's model rather than running on a stranger's Claude plan.
         */
        const accountId = pick?.accountId ?? null;
        /*
         * The account has to be one of the OWNER's, read through the same owned list the screen
         * reads: an id that belongs to somebody else is simply not in it.
         */
        const mine =
          accountId === null || row.ownerUserId === null
            ? undefined
            : (await claudeAccounts.list(row.ownerUserId)).accounts.find(
                (account) => account.id === accountId,
              );
        const owned = mine !== undefined;
        if (!owned) {
          console.info(
            JSON.stringify({
              type: "hermes-claude-account-refused",
              botId: row.id,
              reason: accountId === null ? "no_account" : "not_the_owner",
            }),
          );
          proxiedBots.delete(row.id);
          bots.push(bot);
          continue;
        }
        bots.push({
          ...bot,
          claudeCode: true,
          claudeCodeAccountId: accountId,
          ...(pick?.model ? { defaultModel: pick.model } : {}),
          // Max is the plan's own ceiling and the reason the CEO asked for this route; a pick that
          // names another effort keeps it.
          reasoningEffort: pick?.effort ?? "max",
        });
        proxiedBots.delete(row.id);
        continue;
      }
      /*
       * The Antigravity Plan follows the same rule as Claude's: a whole Bot, on the OWNER's own
       * account, never through a proxy route. A pick that lost its account falls back to the
       * deployment's model instead of running on somebody else's Google session.
       */
      if (pick?.provider === "antigravity-plan") {
        const accountId = pick.accountId ?? null;
        const source = antigravityPlanAccountsForRoutes;
        const mine =
          accountId === null || row.ownerUserId === null || !source
            ? undefined
            : (await source.list(row.ownerUserId)).accounts.find(
                (account) => account.id === accountId,
              );
        if (!mine) {
          console.info(
            JSON.stringify({
              type: "hermes-antigravity-account-refused",
              botId: row.id,
              reason: accountId === null ? "no_account" : "not_the_owner",
            }),
          );
          proxiedBots.delete(row.id);
          bots.push(bot);
          continue;
        }
        bots.push({
          ...bot,
          antigravityPlan: true,
          antigravityPlanAccountId: accountId,
          ...(pick.model ? { defaultModel: pick.model } : {}),
          reasoningEffort: pick.effort ?? "high",
        });
        proxiedBots.delete(row.id);
        continue;
      }
      const primaryRoute = pick
        ? await routeForPick(
            row.id,
            ownerId,
            pick.provider,
            pick.accountId ?? null,
          )
        : await botRouter.resolve({
            botId: row.id,
            ownerUserId: ownerId,
            provider,
          });
      const pickUsable =
        !pick || primaryRoute !== null || pick.provider === provider;
      if (pick && !pickUsable)
        console.info(
          JSON.stringify({
            type: "hermes-agent-model-unroutable",
            botId: row.id,
            provider: pick.provider,
          }),
        );
      const applied = pickUsable ? pick : null;
      const fallback =
        settings.fallback?.policy === "auto"
          ? await fallbackEntriesFor(row.id, ownerId, settings.fallback.order)
          : [];
      if (primaryRoute) proxiedBots.set(row.id, primaryRoute);
      else proxiedBots.delete(row.id);
      bots.push({
        ...bot,
        ...(primaryRoute
          ? {
              model: {
                provider: pick?.provider ?? provider,
                baseUrl: primaryRoute.baseUrl,
                apiKey: primaryRoute.apiKey,
              },
            }
          : {}),
        ...(applied
          ? {
              defaultModel: applied.model,
              reasoningEffort: applied.effort ?? null,
            }
          : {}),
        ...(fallback.length > 0 ? { fallback } : {}),
      });
    }
    return bots;
  };
  let lastProfileModel:
    | { provider: "openai" | "anthropic"; defaultModel: string }
    | undefined;
  syncHermesProfiles = async (model) => {
    lastProfileModel = model;
    const bots = await profileBots(model, "all");
    for (const bot of bots) {
      if (bot.endpoint)
        hermesAdmissionEndpoints.add(new URL(bot.endpoint).toString());
    }
    const result = await provisionerFor(model).sync(bots);
    console.info(
      JSON.stringify({
        type: "hermes-profiles-synced",
        written: result.written.length,
        removed: result.removed.length,
      }),
    );
  };
  /** Provision again the Bots of one owner (or every Bot), after its accounts changed. */
  ensureHermesProfileFor = async (botId) => {
    const bots = await profileBots(lastProfileModel, "all");
    const bot = bots.find((candidate) => candidate.id === botId);
    if (!bot?.endpoint) return;
    await provisionerFor(lastProfileModel).ensure(bot);
  };
  reprovisionBots = async (ownerUserId) => {
    const bots = await profileBots(lastProfileModel, ownerUserId);
    for (const bot of bots) {
      if (!bot.endpoint) continue;
      await provisionerFor(lastProfileModel)
        .ensure(bot)
        .catch((error: unknown) =>
          console.error(
            JSON.stringify({
              type: "hermes-profile-reprovision-failed",
              botId: bot.id,
              error: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
    }
  };
}
/**
 * Cost a proxied Bot's calls from its owner's (or the company's) ledger, row by row, naming the
 * account that answered. Hermes cannot send a per-run id, so these rows carry no run.
 *
 * OUTSIDE `if (config.hermesProfiles)`: a built-in Bot run that picked an account still goes
 * through the profile proxy and its ledger, and that is exactly the plan usage "Meu uso" shows.
 * Assigning this only when the Hermes profile sync is configured left those runs uncosted (#195).
 */
recordProxiedUsage = (route) =>
  recordProxiedUsageFor(route, {
    homeFor: (scope) => modelAccountsPool.homeFor(scope),
    accountsOf: (scope) => modelAccountStore.list(scope),
    fx: () => fxStore.latest(),
    priceOf: (provider, model) => priceStore.latest(provider, model),
    costOf: (price, tokens) =>
      costMicroUsd(price, {
        inputTokens: tokens.inputTokens,
        outputTokens: tokens.outputTokens,
        // The provider's own cache counts, from the ledger. They were hardcoded to null here, so
        // every proxied call was priced as if all its input were fresh — the opposite of the
        // discount a cached prefix earns.
        cacheReadTokens: tokens.cacheReadTokens,
        cacheWriteTokens: tokens.cacheWriteTokens,
      }),
    record: (input) => usageStore.record(input),
  });
// Check-ins' settings, items, run ledger and pings. See proactive/store.ts.
const proactiveStore = createProactiveStore(database);
// Housekeeping on a schedule: audit rows when asked for, screenshots and the check-in ledger always,
// one timer. See audit-retention.ts.
const retentionSweeps = startRetentionSweeps(
  config.databaseUrl,
  config.auditRetentionDays,
  pageFrameStore,
  { proactive: proactiveStore },
);
/**
 * Whose computer a Bot runs on: the person it acts for, unless the Bot is isolated and its owner
 * still holds the switch (`runsIsolated`, agents/isolation.ts). A provider that cannot make a
 * computer for one Bot (the one shared computer) gives every Bot a seat for the person instead.
 */
const computerSeats = computerProvider
  ? createComputerSeatResolver({
      runsIsolated: (botId) => runsIsolated(database, botId),
      bot: botOwnership(database),
      canIsolate: computerProvider.isolation === "per-person",
    })
  : undefined;

const computerGatewayCore = computerProvider
  ? createComputerGateway({
      provider: computerProvider,
      ...(computerSeats ? { seats: computerSeats } : {}),
      // Who each person's computer belongs to, for the admin list.
      people: async (ids) =>
        new Map(
          (
            await database
              .select({ id: users.id, name: users.name, email: users.email })
              .from(users)
              .where(inArray(users.id, ids))
          ).map((row) => [row.id, { name: row.name, email: row.email }]),
        ),
      // Whose OpenBot browser each one is: the server minted its Recorder connection under the browser's own install id.
      browserOwners: async (computerIds) => {
        const rows = await database
          .selectDistinct({ userId: recorderConnections.userId })
          .from(recorderConnections)
          .where(
            and(
              eq(recorderConnections.via, "openbot-browser"),
              inArray(
                recorderConnections.installId,
                computerIds.map(personBrowserInstallId),
              ),
            ),
          );
        const wanted = new Set(computerIds);
        return new Map(
          rows
            .map((row) => [personBrowserId(row.userId), row.userId] as const)
            .filter(([computerId]) => wanted.has(computerId)),
        );
      },
      auditStore: bootAuditStore,
      approvalGate: approvalService.gate,
      policy: () => policyStore.get(),
      // In Postgres, so the ref a click carries resolves against the snapshot that produced it even
      // when the snapshot was taken by another server. A Map here would be blank on every replica
      // but the one that snapshotted, and the boundary would decide with no element to look at.
      snapshots: createSnapshotStore(database),
      // So wiping a profile takes the pictures of its signed-in pages with it, which is what the
      // sentence on that button already promised.
      pageFrames: pageFrameStore,
      allowPrivateHosts: config.computer?.allowPrivateHosts,
      token: config.computer?.token,
    })
  : undefined;

const computerGateway = computerGatewayCore
  ? guardComputerGateway(computerGatewayCore, {
      blocked: () => sharedComputerGate.isBlocked(),
      blockedCached: () => sharedComputerGate.isBlockedCached(),
    })
  : undefined;

/**
 * Revoke a finished run's token and remove the file that held it.
 *
 * Defined after the gateway because the end hook resolves the seat: the tools may already be gone
 * when the turn ends, so the run's person and Bot are the durable way back to the same computer.
 * The token's expiry and the computer's sweep remain if this never runs.
 */
const endRunToken = createRunTokenEnd({
  runTokens,
  seats: runTokenSeats,
  ...(computerGateway ? { gateway: computerGateway } : {}),
});

/**
 * What a Bot can reach beyond its own computer.
 *
 * Built here rather than beside the component store because it needs the policy, and it needs the
 * same policy the computer gateway enforces rather than one of its own. A deployment that has said
 * "this Bot may not change anything in Jira" has said one thing, and it should not matter whether
 * the change would arrive through a browser or through a tool call.
 */
const sandboxedStore = createSandboxedStore(database, bootAuditStore);

/**
 * Composio, built ONCE: the client the transport calls through and the broker behind the app
 * directory are the same client, and the store below and the routes further down share it.
 *
 * ONE CLIENT, TWO SEAMS, INSTALLED TWO DIFFERENT WAYS, because the two are reached two different
 * ways. The transport is reached as a MODULE — `transportFor` maps a kind to one, exactly as the
 * builtin routines transport above is reached — so there is no constructor to hand a client to and
 * the registry is built at IMPORT TIME, long before there is configuration to read. That is why the
 * actions seam is installed globally, from here, the one place that has the key. The broker has no
 * such problem: it is an ordinary argument, passed to the store and to `createApp`.
 *
 * A DEPLOYMENT WITH NO KEY INSTALLS NEITHER, which is the state the transport is written for rather
 * than an edge of it. The seam stays null and every Composio listing and call refuses saying the
 * connector is not configured here; the store gets no broker and the app directory says the same.
 * Installing a client built from an absent key would turn all of that into a vendor error at first
 * use, which sends an operator looking for a broken Composio instead of at their own configuration.
 */
/*
 * EXACTLY ONE PROVIDER, DECIDED ONCE. `selectProviderWiring` answers which transport client is
 * installed and which broker goes on to the store and the routes; the other client is installed as
 * an explicit `null`, so a deployment holding both keys (legal, and needed to end accounts at the
 * old vendor) never has two seams live. It refuses, rather than wiring nothing, both configurations
 * it cannot decide: a named provider whose key is unset, and both keys set with nothing named.
 */
const providerWiring = selectProviderWiring(config, {
  composio: createComposioClient,
  arcade: createArcadeClient,
});
useComposioClient(providerWiring.install.composio);
useArcadeClient(providerWiring.install.arcade);
const wiredProvider = providerWiring.provider;
const composio =
  wiredProvider && providerWiring.broker
    ? { broker: providerWiring.broker, provider: wiredProvider }
    : null;
/*
 * Activation is refused while the OTHER provider still holds connection rows. Keyed on rows, never
 * on keys: having both keys set is the expected state while the old provider's connections are ended.
 */
if (wiredProvider) {
  const [{ count: otherProviderRows }] = await database
    .select({ count: sql<number>`count(*)::int` })
    .from(brokeredConnections)
    .where(ne(brokeredConnections.provider, wiredProvider));
  assertActivatable(wiredProvider, otherProviderRows);
}
/*
 * Arcade's client checks its project's user verifier names this deployment before every consent it
 * mints, and a single-user install, which owns its project, points it here when it does not. A
 * deployment that signs people in only checks, and one that does not know its origin can do
 * neither; both say so once, at startup. See `arcadeVerifierNotice`.
 */
if (wiredProvider === "arcade") {
  const notice = arcadeVerifierNotice(config.publicUrl, {
    ownsProject: ownsBrokerProject(config),
  });
  if (notice) console.warn(notice);
}

/**
 * The private sign-in form and the Passwords vault. A Bot asks to be signed in; the person answers
 * in a form outside the conversation; the computer types the login. See passwords/service.ts.
 */
const signInService = computerGateway
  ? createSignInService({
      store: passwordStore,
      gateway: computerGateway,
      // The admin switch, read at call time; installed further down, and absent in scripts.
      passwordManagerEnabled: async (ownerUserId) =>
        (await enterpriseControls()?.capabilityFor(
          ownerUserId,
          "passwordManager",
        )) ?? true,
      encryptionKey: config.keyEncryptionKey,
      auditStore: bootAuditStore,
      onChanged: (ownerUserId) => secretRedaction.invalidate(ownerUserId),
      notify: createSignInNotifier({
        database,
        appUrl: config.appUrl,
        notify: (scope, input) => deliveryNotifications(scope, input),
      }),
      onResolved: (request) =>
        createSignInResumer({
          database,
          resumeResponsibility: (owner, runId, result) =>
            responsibilityStore.resumeWaiting(owner, runId, result),
          continueTurn: ({ ownerUserId, botId, snapshot, result, messageId }) =>
            approvalContinuationRunner({
              ownerUserId,
              routineId: "sign-in",
              agentId: botId,
              threadId: snapshot.threadId,
              instruction: "",
              initiator: snapshot.initiator ?? PERSON_INITIATOR,
              continuation: { snapshot, result, messageId },
            }),
          recordReply: async ({
            ownerUserId,
            channelId,
            botId,
            text,
            messageId,
          }) => {
            await channelStore.recordActivity(
              await actorFor(ownerUserId),
              channelId,
              { text, agentId: botId, at: new Date() },
              { id: messageId },
            );
          },
        })(request),
    })
  : undefined;

/*
 * The person's secrets, and the turn that resumes when one is saved.
 *
 * Installed only where there is a computer: the file a command reads is written by that computer, so
 * a deployment without one has nowhere to put a secret and nothing that could use it. `materialize`
 * is the only thing in this process that hands a plaintext to another process, and it goes straight
 * out — nothing here keeps it, logs it or returns it.
 */
const secretsService = computerGateway
  ? {
      store: secretStore,
      materialize: computerMaterializer({ gateway: computerGateway }),
      onChanged: (ownerUserId: string) =>
        secretRedaction.invalidate(ownerUserId),
      onResolved: createSecretResumer({
        database,
        store: secretStore,
        materialize: computerMaterializer({ gateway: computerGateway }),
        forget: async ({ ownerUserId, botId, secretId }) => {
          const seat = await computerGateway.seatFor(botId, ownerUserId);
          await computerGateway.forgetSecret(seat, secretId);
        },
        gateway: computerGateway,
        resumeResponsibility: (owner, runId, result) =>
          responsibilityStore.resumeWaiting(owner, runId, result),
        continueTurn: ({ ownerUserId, botId, snapshot, result, messageId }) =>
          approvalContinuationRunner({
            ownerUserId,
            routineId: "secret",
            agentId: botId,
            threadId: snapshot.threadId,
            instruction: "",
            initiator: snapshot.initiator ?? PERSON_INITIATOR,
            continuation: { snapshot, result, messageId },
          }),
        recordReply: async ({
          ownerUserId,
          channelId,
          botId,
          text,
          messageId,
        }) => {
          await channelStore.recordActivity(
            await actorFor(ownerUserId),
            channelId,
            { text, agentId: botId, at: new Date() },
            { id: messageId },
          );
        },
      }),
    }
  : undefined;

/*
 * Whether a Bot may act through a Shared app at all, kept apart from the policy boundary above
 * because it answers a different question: not "is this action allowed" but "is this Bot's
 * audience narrow enough for what an administrator approved for the shared account." Kept in
 * module scope because the publication, assignment and grant routes below also need to reapprove
 * or refile against it when a Bot's exposure changes.
 */
/*
 * WHICH SLICE of `brokered_connections` this deployment reads, decided ONCE, at the one boundary
 * that can see both the configuration and the rows.
 *
 * THERE IS NO `?? "composio"` HERE ANY MORE, AND THAT WAS A BUG RATHER THAN A SHORTHAND.
 * Configuration names no provider for three different reasons, and the one that matters is "both
 * keys set, OPENBOT_BROKER_PROVIDER unset" — legal, documented, and exactly what a deployment
 * migrating off Composio sits in while it ends its old accounts. Defaulting it to `composio` gave
 * the plugin store and the shared-use store a filter that excludes every Arcade row this deployment
 * holds, so live Arcade connections read as absent and the accounts behind them could not be
 * revoked. `storedProvider` takes the three causes apart and, where configuration is silent, lets
 * the rows name themselves. The shared-use store and the plugin store are both given this one
 * value, so the gate and the approvals it reads agree.
 */
const providerConfiguration = providerDecision(config);
const brokerProvider = storedProvider(
  providerConfiguration,
  (
    await database
      .selectDistinct({ provider: brokeredConnections.provider })
      .from(brokeredConnections)
  ).map((row) => row.provider),
);
if (providerConfiguration.kind === "ambiguous") {
  /*
   * Said out loud, once, at startup: this deployment has two keys and no answer, so nothing is
   * active and nothing can be connected or revoked until one is named. The rows it already holds
   * are read as their own provider's (above), which is why this is a warning and not a refusal —
   * the screens stay honest, the vendor calls stay impossible.
   */
  console.warn(
    `${providerConfiguration.configured.map((provider) => BROKERED_PROFILE[provider].envVar).join(" and ")} are both set and OPENBOT_BROKER_PROVIDER names neither, so no broker is active: connected apps can be neither connected nor revoked until it is set. Existing connections are read as ${BROKERED_PROFILE[brokerProvider].vendor}'s.`,
  );
}
const sharedUseStore = createSharedUseStore(database, brokerProvider);

/*
 * A single-user deployment's own name at its broker, Composio or Arcade, settled before the store
 * resolves anybody's account. Every single-user deployment's person is `dev-local-user`, so without
 * this every one of them on the same broker key shared one set of grants. Connections recorded under
 * that shared name are retired here, never ended at the broker. See `ensureSingleUserIdentity`.
 */
await ensureSingleUserIdentity(database, {
  singleUser: config.singleUser,
  provider: composio?.provider ?? null,
});

// In the personal edition, every tool an app lists goes to every Bot; in every edition, Routines
// is given to every Bot. See personal-defaults.ts.
/**
 * The deployment's GitHub App, read once: the callback, the repositories route, the agent's tool
 * and the GitHub MCP server's token all key off the same value.
 */
const githubApp = config.githubApp;

/**
 * The live GitHub token of one person, for the settings screen and for `github-mcp`. The same call
 * the agent's tool makes, so the three cannot disagree about which credential is in play.
 */
const githubUserToken = githubApp
  ? async (userId: string) =>
      githubTokenFor(
        {
          linkFor: async (id) =>
            (await identityStore.identitiesFor(id, "github"))[0] ?? null,
          credentials: credentialStore,
          encryptionKey: config.keyEncryptionKey,
          clientId: githubApp.clientId,
          clientSecret: githubApp.clientSecret,
        },
        userId,
      )
  : undefined;

const pluginStore = withPersonalDefaults(
  createPluginStore({
    database,
    deploymentId,
    // The same deliberate exception the computer and endpoints read: a deployment that points a
    // Bot at its own MCP server on its own network said so when it configured the deployment.
    allowPrivateHosts: config.computer?.allowPrivateHosts ?? false,
    auditStore: bootAuditStore,
    credentials: credentialStore,
    encryptionKey: config.keyEncryptionKey,
    ...(githubUserToken ? { githubUserToken } : {}),
    policy: () => policyStore.get(),
    approvalGate: approvalService.gate,
    delegatedRoutineRequiresApproval: async (owner) =>
      delegatedRoutineRequireApprovalInSnapshot() ||
      (await userPreferencesStore.read(owner))
        .delegatedRoutineRequiresApproval === true,
    sharedUse: createSharedUseGate(sharedUseStore, bootAuditStore),
    // A connector send to other people asks the owner first. See plugins/share-target.ts.
    privateShareCheck: createPrivateShareCheck({
      approvals: approvalService.store,
    }),
    /*
     * Where a vendor sends people back, for a vendor whose client this deployment registers itself.
     *
     * The same value the connect and callback routes build, from the same config field, because it has
     * to match what was registered character for character. Undefined without a public URL, which is
     * the honest state: there is nowhere for a consent flow to come back to, so there is nothing worth
     * registering.
     */
    redirectUri: config.publicUrl
      ? redirectUriFor(config.publicUrl)
      : undefined,
    /*
     * The same client the transport seam above was installed with, never a second one. Enabling an
     * app writes the row here and creates the auth config at the vendor, and a store holding a
     * different client from the one the call goes out through is two deployments' worth of state
     * behind one screen. Undefined without a key, which leaves enabling an app refused rather than
     * attempted.
     */
    broker: composio?.broker,
    brokerProvider,
    ...(entra ? { entra } : {}),
  }),
  personalDefaultsDeps(database),
);

/*
 * Personal ⇄ Shared for a brokered app. Built here because it needs the plugin store, the shared-use
 * store and the approval policy at once: making an app Shared ends people's accounts, approves each
 * Bot that holds it and adds an ask-before-write rule for its writes.
 */
const accountModes = createAccountModeSwitch({
  store: pluginStore,
  sharedUse: sharedUseStore,
  teamRules: approvalService.store.policy,
  deploymentId,
  audit: bootAuditStore,
});

/*
 * Review one conversation now (`#781`): the deployment's own model, the thread's own messages and
 * the person's active skills. It writes only pending proposals, so the existing approval and undo
 * path stays the only way a skill becomes active.
 */
const manualSkillReview = createManualSkillReview({
  complete: createModelCompleter({
    model: runtimeModel,
    ...connectedModels,
    resolveApiKey: resolveDeploymentModelKey,
    timeoutMs: 60_000,
    maxTokens: 8_000,
  }),
  learning: learningSettings,
  transcript: createIntelligenceClient(config.runtime.intelligence),
  store: pluginStore,
  database,
  audit: bootAuditStore,
});

// Logo metadata is optional; a vendor outage must not prevent the API from starting.
if (composio) {
  void backfillBrokeredLogos(
    database,
    composio.provider,
    composio.broker,
  ).catch(() => {
    console.warn(
      `${BROKERED_PROFILE[composio.provider].vendor} app logos could not be updated. Existing icons remain available; missing logos will be retried on the next restart.`,
    );
  });
}

/**
 * Routines, and the one moment its tools are told what to act on.
 *
 * The builtin transport is reached as a MODULE — `transportFor` maps a kind to one — so there is no
 * constructor to hand a store to and no request-time seam either: the transport registry is built at
 * import time, long before there is a database. So the store is installed here, once, from the place
 * that already owns building stores. Without this call the four tools are advertised and every one of
 * them refuses, which is the honest behaviour for a deployment that never wired it, and would be a
 * silent outage for this one.
 */
const draftEditLearner = createDraftEditLearner({
  store: () => personalMemoryStore,
  complete: createModelCompleter({
    model: runtimeModel,
    ...connectedModels,
    fastModel: () => routingModelFor(runtimeModel, process.env),
    resolveApiKey: resolveDeploymentModelKey,
    timeoutMs: 20_000,
    maxTokens: 600,
  }),
  redactText: (input) =>
    secretRedaction.redactText({
      ownerUserId: input.ownerUserId,
      agentId: input.agentId ?? null,
      text: input.text,
    }),
});
draftEditLearnerForApprovals = draftEditLearner;
const routineStore = createRoutineStore(database);
const listProjectTasksForPages = async (projectId: string) => {
  const rows = await database
    .select({
      id: boardItems.id,
      title: boardItems.title,
      status: boardItems.status,
      assigneeId: boardItems.assigneeId,
    })
    .from(boardItems)
    .where(
      and(eq(boardItems.projectId, projectId), isNull(boardItems.archivedAt)),
    );
  const assigneeIds = [
    ...new Set(
      rows
        .map((row) => row.assigneeId)
        .filter((id): id is string => Boolean(id)),
    ),
  ];
  const names = new Map<string, string>();
  if (assigneeIds.length > 0) {
    const [userRows, agentRows] = await Promise.all([
      database
        .select({ id: users.id, name: users.name })
        .from(users)
        .where(inArray(users.id, assigneeIds)),
      database
        .select({ id: agents.id, name: agents.name })
        .from(agents)
        .where(inArray(agents.id, assigneeIds)),
    ]);
    for (const u of userRows) if (u.name) names.set(u.id, u.name);
    for (const a of agentRows) {
      if (a.name && !names.has(a.id)) names.set(a.id, a.name);
    }
  }
  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    status: row.status,
    assigneeId: row.assigneeId ?? null,
    assigneeName: row.assigneeId ? (names.get(row.assigneeId) ?? null) : null,
  }));
};
const pageStore = createPageStore(database, {
  listApprovals: (ownerUserId) => storedApprovals.list(ownerUserId),
  onDraftEdited: (edit) => {
    void draftEditLearner.learnFromEdit(edit).catch(() => undefined);
  },
  listProjectTasks: listProjectTasksForPages,
  locale: deliveryLocale,
  onPageArchived: async ({ automationId }) => {
    if (!automationId) return;
    await database
      .update(automations)
      .set({ enabled: false, updatedAt: new Date() })
      .where(eq(automations.id, automationId));
  },
});
const officeStore = createOfficeStore(database, {
  onDraftEdited: (edit) => {
    void draftEditLearner.learnFromEdit(edit).catch(() => undefined);
  },
});
const officeCollab = createOfficeCollabHub(officeStore);
const collaborativeBoardStore = createCollaborativeBoardStore(database);
const boardCollabHub = createBoardCollabHub({
  store: collaborativeBoardStore,
});
useRoutineTools(routineStore);
const emailAppPasswordService = createEmailAppPasswordService({
  credentials: credentialStore,
  encryptionKey: config.keyEncryptionKey,
  onChanged: (ownerUserId) => secretRedaction.invalidate(ownerUserId),
});
listEmailAppPasswordsForRedaction = (ownerUserId) =>
  emailAppPasswordService.listPasswordsForRedaction(ownerUserId);
useEmailAppPasswordService(emailAppPasswordService);
const agentTeamStore = createAgentTeamStore(database, agentProfileStore);
// Routines is on from the start in every edition, for every Bot. See personal-defaults.ts.
await ensureAlwaysOnApp(pluginStore, personalDefaultsDeps(database));
/*
 * The personal edition gives each Bot every skill once, so the skills there are reach every Bot and
 * one switched off for a Bot stays off. A failure is a warning: a Bot is given them again the first
 * time it is listed or runs. Does nothing in the team edition.
 */
await ensurePersonalSkills(pluginStore, personalDefaultsDeps(database)).catch(
  (error: unknown) => {
    console.warn(
      `Couldn't give every Bot its skills at startup; each Bot gets them the first time it runs. ${error instanceof Error ? error.message : String(error)}`,
    );
  },
);
/*
 * The personal edition's skills the person wrote on Settings > Skills before the route gave them an
 * owner become theirs, so a Bot's "Your skills" lists them. A failure is a warning, and the next
 * start tries again. Does nothing in the team edition.
 */
await ensurePersonalSkillsOwned(database, DEV_ACTOR, bootAuditStore).catch(
  (error: unknown) => {
    console.warn(
      `Couldn't mark the skills you wrote as yours at startup; the next start tries again. ${error instanceof Error ? error.message : String(error)}`,
    );
  },
);
/*
 * Every Bot in the personal edition takes part in Automatic Learning. A failure is a warning: each
 * Bot is checked again the first time it is listed or runs. Does nothing in the team edition.
 */
await ensurePersonalLearning(
  personalDefaultsDeps(database),
  bootAuditStore,
).catch((error: unknown) => {
  console.warn(
    `Couldn't make sure every Bot takes part in Learning at startup; each Bot is checked again the first time it runs. ${error instanceof Error ? error.message : String(error)}`,
  );
});
/*
 * Every edition turns Parallel's keyless web search on once, on its first start (#225). Not awaited:
 * adding it asks search.parallel.ai for its tools, and an offline start must still start. It keeps
 * retrying until the tools arrive. An install that already existed gets it once, on this start.
 */
startPersonalDefaultApps(
  pluginStore,
  personalDefaultsDeps(database),
  personalDefaultAppsMemory(database),
);
/*
 * An app of the broker listed by an older build is listed again once, so an upgraded install records
 * its actions as a fresh one would (see `relistOutdatedBrokeredApps`). Not awaited, for the reason
 * above, and it keeps trying until every app is listed.
 */
startBrokeredRelist(pluginStore);
const responsibilityStore = createResponsibilityStore(database, {
  resolveTarget: async (ownerUserId, agentId, channelId) => {
    const actor = await actorFor(ownerUserId);
    const [bot, channel] = await Promise.all([
      agentProfileStore.get(actor, agentId),
      channelStore.get(actor, channelId),
    ]);
    return bot && channel?.active && channel.agentIds.includes(agentId)
      ? { threadId: channel.threadId }
      : null;
  },
});
const responsibilityBindings = createResponsibilityBindingStore(database, {
  store: credentialStore,
  reader: credentialStore,
  encryptionKey: config.keyEncryptionKey,
});
const deliveryStore = createDeliveryStore(database);

/*
 * Event triggers. Every kind authenticates with its vendor's own scheme and then goes through the
 * responsibility engine's one ingest (event + run + queue in one transaction), so dispatch is the
 * same headless AG-UI path as every other responsibility run. `responsibilityEngine` is read at
 * delivery time, long after it is constructed further down.
 */
/*
 * Slack access: the owner's own linked Slack identity comes from the delivery bindings (read at call
 * time; `deliveryStore` is built further down), and channel membership from the Slack pairing via
 * `useSlackChannelMembership`. Until the pairing installs that, Slack triggers are refused.
 */
const slackAccess = slackAccessFrom(async (ownerUserId, teamId) => {
  if (!(await companyFeaturesAllowed())) return null;
  const bindings = await deliveryStore.listBindings(ownerUserId);
  return (
    bindings.find(
      (binding) =>
        binding.transport === "slack" &&
        binding.realm === teamId &&
        binding.enabled,
    )?.identity ?? null
  );
});
const responsibilityTriggerStore = createTriggerStore(
  database,
  {
    store: credentialStore,
    reader: credentialStore,
    encryptionKey: config.keyEncryptionKey,
  },
  { slackAccess },
);
const triggerIngressDeps = {
  directory: responsibilityTriggerStore.directory,
  ingest: (event: unknown) => responsibilityEngine.ingest(event),
  auditStore: bootAuditStore,
};
const inboundEmail = inboundEmailConfigFromEnv(process.env);
const responsibilityTriggers = {
  store: responsibilityTriggerStore,
  emailDomain: inboundEmail?.domain ?? null,
  ingressRoutes: createTriggerIngressRoutes(triggerIngressDeps),
  emailRoutes: inboundEmail
    ? createEmailTriggerRoutes({
        ...triggerIngressDeps,
        config: inboundEmail,
        verify: createSnsVerifier(fetchSnsText),
        confirmSubscription: fetchSnsText,
      })
    : null,
};
// The Slack pairing calls `ingestSlackEvent` from responsibilities/slack.ts; this installs it.
const ingestSlackTrigger = createSlackTriggerIngest({
  ...triggerIngressDeps,
  slackAccess,
});
useSlackTriggerIngest(async (event) =>
  (await companyFeaturesAllowed())
    ? ingestSlackTrigger(event)
    : { matched: 0, deliveries: [] },
);
// Bots manage triggers from chat through the builtin Routines transport; keys never reach the model.
useTriggerTools({
  triggers: responsibilityTriggerStore,
  responsibilities: responsibilityStore,
  publicUrl: config.publicUrl ?? null,
  emailDomain: inboundEmail?.domain ?? null,
});
// And goals, through the same transport: asked for a goal, a Bot makes one. See chat-tools.ts.
useGoalTools({
  store: responsibilityStore,
  // Read when a goal is run, long after the engine further down is made.
  engine: { ingest: (event) => responsibilityEngine.ingest(event) },
  conversationFor: routineStore.conversationFor,
  linkRoutine: routineStore.linkGoal,
});

/**
 * Where a Bot handing work to another gets decided.
 *
 * The queue is the one #216 shipped, shared with the idle-computer culler and with routines: durable
 * work claimed by whichever replica gets to it, leased so a dead replica's work comes back. A hop is
 * that, because the Bot being addressed will very likely run on a different pod from the Bot that
 * addressed it, and a hop held in memory is lost the moment either is rescheduled.
 */
const handoffQueue = createWorkQueue(database);
const handoffDesk = createHandoffDesk({
  queue: handoffQueue,
  profiles: agentProfileStore,
  // Read per hop and never held, so revoking a grant applies to the next hop rather than after a
  // restart.
  mayAddress: async (fromBotId, toBotId) =>
    (
      await pluginStore
        .botsReachableFrom(fromBotId)
        // A grant that cannot be read is not a grant. Failing closed here costs a hop; failing open
        // would let a Bot address one nobody gave it because the database blinked.
        .catch(() => [] as string[])
    ).includes(toBotId),
  // The same grants, listed, so a name that matches no Bot is answered with the ones it may ask.
  addressable: (fromBotId) => pluginStore.botsReachableFrom(fromBotId),
  /*
   * Stop the hops still waiting between two Bots (#193). The queue row is the hand-off; cancel it
   * before a replica claims it and the addressed Bot never starts a turn nobody wants.
   */
  cancelPending: async (fromBotId, toBotId) => {
    const rows = await database
      .select({ key: workItems.key })
      .from(workItems)
      .where(
        and(
          eq(workItems.kind, HANDOFF_KIND),
          isNull(workItems.finishedAt),
          sql`${workItems.payload}->>'fromBotId' = ${fromBotId}`,
          sql`${workItems.payload}->>'toBotId' = ${toBotId}`,
        ),
      );
    let cancelled = 0;
    for (const row of rows)
      if (await handoffQueue.cancel({ kind: HANDOFF_KIND, key: row.key }))
        cancelled += 1;
    return cancelled;
  },
  /*
   * Deferred rather than passed directly, because `actorFor` is defined further down with the rest
   * of the run-building collaborators. It is only ever called during a hop, long after this module
   * has finished loading.
   */
  actorFor: (userId) =>
    // Null rather than a throw: see the seam's own note. A role that cannot be read is not a role,
    // and the hop is refused with a sentence rather than ending the run in silence.
    actorFor(userId).catch(() => null),
  auditStore: bootAuditStore,
  caps: config.handoff,
  // The asking conversation, told it is now waiting on the Bot it asked. See `onOffered`.
  onOffered: (threadId) => channelStore.signalWork(threadId),
});

void recordAuditEvent(bootAuditStore, {
  eventType: "computer.policy_loaded",
  targetType: "policy",
  initiator: DEPLOYMENT_INITIATOR,
  payload: {
    ...policyStore.get(),
    source:
      policySource === "the database"
        ? "an administrator, saved in this deployment"
        : config.computer?.policy
          ? "configuration"
          : "the built-in default",
    note:
      policySource === "the database"
        ? "Set while running and kept. A restart returns to this."
        : "The deployment default. Anything an administrator sets from here is kept.",
  },
}).catch(() => undefined);

/*
 * Record whether each Bot has a computer of its own.
 *
 * A shared provider is a fine way to run on a laptop, but the shared isolation state must be visible
 * rather than inferred.
 */
const isolation = describeComputerIsolation(computerProvider);

/*
 * S-01 (#405, #772): a shared computer with more than one person is not isolated. The server keeps
 * serving (refusing to boot would take down an installation that updated into this state), but every
 * computer action is refused, capabilities carries the warning, and adding a second person is 409.
 */
const sharedComputerAccess = await sharedComputerGate.refresh();
if (sharedComputerAccess.blocked) {
  console.error(
    JSON.stringify({
      type: "shared-computer-multi-person",
      message: sharedComputerAccess.message,
      activePeople: sharedComputerAccess.activePeople,
    }),
  );
}

void recordAuditEvent(bootAuditStore, {
  eventType: "computer.isolation_loaded",
  targetType: "computer",
  initiator: DEPLOYMENT_INITIATOR,
  payload: {
    isolation: isolation.isolation,
    note: isolation.note,
  },
}).catch(() => undefined);

console.info(
  JSON.stringify({
    type: "computer-isolation",
    provider: computerProvider ? computerProvider.name : "none",
    isolation: isolation.isolation,
    ...(isolation.warning ? { warning: isolation.warning } : {}),
  }),
);
/**
 * One Bot's endpoint must not take down the platform.
 *
 * Restarting a remote agent while a run is in flight resets the socket. The rejection reaches the top
 * of the process, and Bun kills the whole server: every other person's conversation, every other Bot
 * and the admin surface go with it, because somebody redeployed their own agent.
 *
 * That blast radius is created by design the moment people can register their own endpoints,
 * so it belongs to that feature. A remote agent is untrusted infrastructure: it will restart, it will
 * time out, it will close a stream halfway through, and none of that is exceptional.
 *
 * Logged loudly rather than swallowed. A process that hides unhandled rejections is worse than one
 * that dies, so this prints the full reason and keeps serving; what it must never do is stay quiet.
 */
process.on("unhandledRejection", (reason) => {
  console.error(
    JSON.stringify({
      type: "unhandled-rejection",
      message: reason instanceof Error ? reason.message : String(reason),
      code:
        reason && typeof reason === "object" && "code" in reason
          ? String((reason as { code: unknown }).code)
          : undefined,
      note: "The server kept running. A remote agent's connection failing must not stop everyone else.",
    }),
  );
});

/**
 * The watch on Bot streams, built once and shared by every run.
 *
 * It has to outlive the request that opens a stream: the sweep that notices a silent one is still
 * running long after the run request has been answered, because in Intelligence mode that request is
 * answered in about a second and the Bot keeps writing for as long as it has something to say.
 *
 * The same audit store as everything else, so a Bot that hangs is recorded beside what Bots do.
 */
const stallGuard = createStallGuard({
  stallMs: config.agentStallTimeoutMs,
  auditStore: bootAuditStore,
});

const intentRouter = createIntentRouter({
  complete: createModelCompleter({
    model: runtimeModel,
    ...connectedModels,
    /*
     * Picking a Bot sits between send and the conversation opening; see `routingModelFor`. Never a
     * model the admin's allowlist leaves out: the router then stays on the deployment's own model,
     * which the allowlist already governs for every run.
     */
    fastModel: () => {
      const fast = routingModelFor(runtimeModel, process.env);
      const allowlist =
        enterpriseControls()?.snapshot()?.settings.modelAllowlist;
      return fast &&
        (!allowlist?.enabled ||
          allowlist.models.includes(`${runtimeModel.provider}/${fast}`))
        ? fast
        : undefined;
    },
    resolveApiKey: () =>
      resolveModelApiKey({
        encryptionKey: config.keyEncryptionKey,
        reader: credentialStore,
        provider: runtimeModel.provider,
        keyId: tenantPackage.model.credentialSecretRef,
        environment: process.env,
      }),
  }),
});

// Said once at boot: whether the key can call the model the Bots run on. A key without access to it
// otherwise passes every start-up check and fails at the first message, in front of whoever sent it.
// Kept, with a stamp naming the key it asked about, so the setup checklist can repeat the answer
// for that key and say "not checked yet" for any other. The checklist's "Check again" asks again
// through the same function. Never rejects: a failed read reads as not checked.
const checkModelAvailability = () =>
  reportModelAvailability({
    provider: runtimeModel.provider,
    model: runtimeModel.defaultModel,
    apiKey: () =>
      resolveModelApiKey({
        encryptionKey: config.keyEncryptionKey,
        reader: credentialStore,
        provider: runtimeModel.provider,
        keyId: tenantPackage.model.credentialSecretRef,
        environment: process.env,
      }),
  });
const modelCheckAtBoot = (async () => {
  const { stamp } = await modelKeyOf({
    plan: Boolean(runtimeModel.plan),
    provider: runtimeModel.provider,
    keyId: tenantPackage.model.credentialSecretRef,
    credentials: credentialStore,
    environment: process.env,
  });
  return { outcome: await checkModelAvailability(), stamp };
})().catch(() => undefined);

// Named collaborators are bound once in actorAgentResolver for chat, hops, and headless turns.

/**
 * The key a run uses: the person's own when they brought one, the deployment's otherwise.
 *
 * Resolved per call, so a key saved a moment ago is used by the next run and a rotated deployment
 * key is picked up without a restart. Without an actor, or with BYOK turned off, this is the
 * deployment key the catalogue and every non-personal surface already used.
 */
const resolveRuntimeModelApiKey = async (actorId?: string) => {
  if (actorId && bringYourOwnModelInSnapshot()) {
    try {
      const personal = await personalModelSettings.keyFor(actorId);
      if (personal) return personal;
    } catch {
      // A failed read falls back to the installation rather than failing the run.
    }
  }
  const installation = await deploymentModelSettings.read().catch(() => null);
  if (
    installation &&
    (installation.provider === "openai" ||
      installation.provider === "anthropic")
  ) {
    const key = await deploymentModelSettings
      .keyFor(installation.provider)
      .catch(() => null);
    if (key) return key;
  }
  return resolveModelApiKey({
    encryptionKey: config.keyEncryptionKey,
    reader: credentialStore,
    provider: runtimeModel.provider,
    keyId: tenantPackage.model.credentialSecretRef,
    environment: process.env,
  });
};

/** The model a run uses: the person's own choice when they made one, the deployment's otherwise. */
const modelForActor = async (actorId: string) => {
  if (!bringYourOwnModelInSnapshot()) return runtimeModel;
  try {
    const setting = await personalModelSettings.read(actorId);
    if (setting)
      return {
        provider: setting.provider,
        defaultModel: setting.model,
      } satisfies typeof runtimeModel;
  } catch {
    // Same fallback as the key: a read that failed is not a reason to refuse the run.
  }
  try {
    const installation = await deploymentModelSettings.read();
    if (
      installation &&
      (installation.provider === "openai" ||
        installation.provider === "anthropic")
    )
      return withInstallationModel(runtimeModel, {
        provider: installation.provider,
        model: installation.model,
      });
  } catch {
    // A failed read is the installation's boot model, not a reason to refuse the run.
  }
  return runtimeModel;
};

/**
 * The models a person may pick for a Bot's run, and how hard each can think, asked of whatever
 * serves the model: the provider, the gateway in OPENAI_BASE_URL, or a signed-in plan's own listing.
 * One person on their own machine picks from all of them; in a team, people pick among the models an
 * admin allowed (Admin, Providers), and get the default until there are any. Read now and then every
 * few hours in the background, and early when a provider refuses a model; never per message.
 */
const modelCatalogue = createModelCatalogue({
  model: runtimeModel,
  apiKey: resolveRuntimeModelApiKey,
  ...(config.singleUser
    ? {}
    : {
        allowlist: () =>
          enterpriseControls()?.snapshot()?.settings.modelAllowlist,
      }),
});
modelCatalogue.start();

/**
 * The actor's catalogue, once the connected accounts service exists below. Late-bound so the
 * choices and the routes keep one closure while the service is built after the profile proxies.
 */
let catalogueForActor:
  | ((actor: { id: string }) => ActorModelCatalogueReader)
  | undefined;

/** Each person's pick per conversation, saved through `/api/channels/:id/model` and read per run. */
const agentModelSettings = createAgentModelSettingsStore(database);
const modelChoices = createModelChoices({
  database,
  model: runtimeModel,
  catalogue: modelCatalogue,
  forActor: (actorId) => catalogueForActor?.({ id: actorId }) ?? modelCatalogue,
  /*
   * A billing refusal looks for another account only after the catalogue exists and knows the
   * choice's model (#558). Late-bound like `forActor`, and empty before the first request.
   */
  billingFallbacks: async (actorId, choice) =>
    catalogueForActor?.({ id: actorId })?.billingFallbacks(choice) ?? [],
  locale: deliveryLocale,
  /*
   * A reserve is only chosen while its account's own quota says it can answer. The pool can leave a
   * spent account `status: "ok"` with no `pausedUntil`; its quota snapshot is what says 100% and
   * when the window resets. Person scope first, then the company's, like the route resolution.
   */
  reserveUsable: async (actorId, accountId, nowMs) => {
    const person = await modelAccountStore
      .get({ kind: "person", userId: actorId }, accountId)
      .catch(() => null);
    if (person) return quotaLimitReset(person.quotaSnapshot, nowMs) === null;
    if (!(await companyAccountsAllowed())) return true;
    const company = await modelAccountStore
      .get({ kind: "company" }, accountId)
      .catch(() => null);
    return !company || quotaLimitReset(company.quotaSnapshot, nowMs) === null;
  },
  accountRoutingInfo: async (actorId, accountId) => {
    const extract = (
      account: {
        enabled?: boolean;
        status: string;
        label?: string;
        id?: string;
        priority?: number;
        quotaSnapshot?: unknown;
      } | null,
    ) => {
      if (!account) return null;
      const rawWindows =
        account.quotaSnapshot &&
        typeof account.quotaSnapshot === "object" &&
        Array.isArray((account.quotaSnapshot as { windows?: unknown }).windows)
          ? (
              account.quotaSnapshot as {
                windows: Array<{
                  id?: unknown;
                  usedPercent?: unknown;
                  resetAt?: unknown;
                  windowMinutes?: unknown;
                }>;
              }
            ).windows
          : [];
      const windows = rawWindows
        .filter(
          (w) =>
            typeof w.usedPercent === "number" && typeof w.resetAt === "string",
        )
        .map((w) => ({
          key: typeof w.id === "string" ? w.id : "window",
          usedPercent: w.usedPercent as number,
          resetAt: w.resetAt as string,
        }));
      /*
       * The account store and the rotation contract use different vocabularies (#715): the store
       * says `paused`, `exhausted`, `needs_reconnect` or `disabled`, while routing only needs to
       * know whether the account is healthy (`ok`) and why it is not. Both sides agree that only
       * `ok` is eligible; `enabled: false` stays explicit so a disabled account is never chosen.
       */
      const status: "ok" | "paused" | "reconnect" | "invalid" =
        account.status === "ok"
          ? "ok"
          : account.status === "needs_reconnect"
            ? "reconnect"
            : account.status === "disabled"
              ? "invalid"
              : "paused";
      return {
        enabled: account.enabled !== false && account.status !== "disabled",
        status,
        label: account.label ?? account.id ?? accountId,
        priority: account.priority,
        windows,
      };
    };
    const person = await modelAccountStore
      .get({ kind: "person", userId: actorId }, accountId)
      .catch(() => null);
    if (person) return extract(person);
    if (!(await companyAccountsAllowed())) return null;
    const company = await modelAccountStore
      .get({ kind: "company" }, accountId)
      .catch(() => null);
    return extract(company);
  },
  // Read on every run: a change on the agent's panel applies to the next run, with no restart.
  agentModel: async (agentId) => {
    const stored = await agentModelSettings.get(agentId);
    return {
      model: stored.model,
      fallback: stored.fallback ? fallbackCandidates(stored.fallback) : null,
      rotation: stored.fallback?.rotation ?? "none",
      reserve: stored.reserve ?? null,
    };
  },
  clearReserve: (agentId) => agentModelSettings.clearReserve(agentId),
});

const hostAccessBroker = createHostAccessBroker(Date.now, {
  approvalGate: approvalService.gate,
  commandPolicy: (actorId) => approvalService.hostCommandPolicy(actorId),
  commandPolicyDetail: (actorId, botId) =>
    approvalService.hostCommandPolicyDetail(actorId, botId),
  // The gate is the server's policy store: it has already asked in the conversation when it had
  // to, so the desktop must not draw its own box again (#627).
  policyDecides: Boolean(approvalService.store.policy),
  // The undo outlives the server: a Mac update restarts it, and "Apagou · Desfazer" must not
  // vanish with the process.
  undoStore: createApprovalUndoStore(database),
  onBlocked: (input) => approvalService.openBlocked(input),
  localHost: config.singleUser,
});

// Tools run here, not in the browser. Each connector still executes through the plugin store, so the
// grant, the policy and the audit row are exactly where they were. Host-folder tools are also
// server-dispatched: the selected Bot and the signed-in owner are bound here, then the desktop worker
// receives only opaque grant ids and relative paths.
// Memory lives in CopilotKit Intelligence when this deployment is entitled to it, and in OpenBot's own
// tables when it is not; see memory/store.ts. Its own client, like the thread reader's: the
// constructor opens nothing.
/** What each person chose in Settings, including whether a skill revision waits for them. */
const userPreferencesStore = createUserPreferencesStore(database);
/*
 * The person's side of a run (`LEARN-LOOP`). Built after the preferences store because every write
 * asks it whether this person opted in, and assigned to the variable the channel delete hook closes
 * over, so a deleted conversation takes its evidence with it in the same commit.
 */
const learningSignals = createLearningSignals({
  database,
  preferences: userPreferencesStore,
});
learningSignalsForCleanup = learningSignals;
/*
 * Where the person's decisions are observed (`LEARN-LOOP`, fatia 2): the four gestures that already
 * exist — allow or deny an approval, undo a skill revision, edit or undo a routine. It names the
 * decision and nothing else; `record` owns the opt-in and the closed field list.
 */
const learningDecisions = createDecisionObserver({
  signals: learningSignals,
  latestRun: (threadId) => latestRunOf(database, threadId),
});
learningDecisionsForApprovals = learningDecisions;
/*
 * The 30-day sweep, on the same repeating loop as every other maintenance pass. It is a pass, not a
 * timer: the loop schedules the next run when the last one ends, so a slow sweep cannot stack.
 */
const learningRetention = createSignalRetention({
  signals: learningSignals,
});
const learningRetentionSweep = repeatAfterEach(async () => {
  /*
   * The count is what the pass logs, not what the loop needs: `repeatAfterEach` takes a `Promise<void>`
   * because its other callers have nothing to report. A throw cannot escape either — the sweep
   * answers its own failure — so the loop keeps its schedule.
   */
  await learningRetention.sweep();
}, SIGNAL_SWEEP_EVERY_MS);

/*
 * The run journal's own retention (`#134`). `local_thread_run` holds the whole AG-UI stream of every
 * turn; it is evidence for learning and replay, not the conversation, and it had no cleanup at all.
 * The window is configurable and defaults to 30 days, the same as the learning signals.
 */
const localRunRetentionDays = (() => {
  const raw = process.env.OPENBOT_RUN_RETENTION_DAYS;
  if (raw === undefined) return 30;
  const days = Number(raw);
  if (!Number.isInteger(days) || days < 1) {
    console.error(
      JSON.stringify({
        type: "local-thread-run-retention-invalid",
        value: raw,
        fallbackDays: 30,
      }),
    );
    return 30;
  }
  return days;
})();
const localRunDatabaseUrl =
  config.runtime.intelligence.local?.databaseUrl ?? null;
const localRunRetentionSweep = localRunDatabaseUrl
  ? repeatAfterEach(async () => {
      try {
        const swept = await localIntelligence(
          localRunDatabaseUrl,
        ).sweepRunRetention(localRunRetentionDays);
        if (swept.removed > 0)
          console.info(
            JSON.stringify({
              type: "local-thread-runs-swept",
              removed: swept.removed,
              freedBytes: swept.freedBytes,
              retentionDays: localRunRetentionDays,
              at: new Date().toISOString(),
            }),
          );
      } catch (error) {
        console.error(
          JSON.stringify({
            type: "local-thread-runs-sweep-error",
            error: error instanceof Error ? error.name : "UnknownError",
            at: new Date().toISOString(),
          }),
        );
      }
    }, SIGNAL_SWEEP_EVERY_MS)
  : null;
/*
 * The loop's first tick is a full day away, so a server restarted more often than that would never
 * run it. Kick once at boot: the sweep is bounded, keeps the newest snapshot, and logs what it
 * freed. On a deployment without local persistence there is nothing to kick.
 */
localRunRetentionSweep?.kick();
/*
 * Resumable, idempotent backfill from legacy `local_thread_run.messages` snapshots into
 * `local_thread_message` (#249). Runs asynchronously in the background so server startup is never
 * blocked.
 */
if (localRunDatabaseUrl) {
  void localIntelligence(localRunDatabaseUrl)
    .backfillThreadMessages()
    .then((result) => {
      if (result.threadsBackfilled > 0) {
        console.info(
          JSON.stringify({
            type: "local-thread-messages-backfilled",
            ...result,
          }),
        );
      }
    })
    .catch((error) => {
      console.error(
        JSON.stringify({
          type: "local-thread-messages-backfill-failed",
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    });
}

/**
 * Whether one person's skill revision waits for approval (`SKILL-AUTO`).
 *
 * ONE ADMINISTRATOR'S CEILING OVER EACH PERSON'S OWN SWITCH. Read per write, like the memory
 * switch above: a change applies to the next revision rather than after a restart. Either saying yes
 * is enough to ask; false and false is the default, where a revision is written and announced.
 */
const reviseRequiresApproval = async (actorId: string): Promise<boolean> => {
  if (skillsReviseRequireApprovalInSnapshot()) return true;
  const preferences = await userPreferencesStore
    .read(actorId)
    .catch(() => null);
  return preferences?.skillsReviseRequiresApproval === true;
};

const personalMemoryStore = createMemoryStore(database, {
  /*
   * THE PERSONAL EDITION KEEPS MEMORY IN ITS OWN TABLES (#547). OpenBot Desktop's local
   * Intelligence is not licensed for memory, and Turno does not need it: the store without an
   * Intelligence client is the whole store, with no source, ingestion or mirror leaving the
   * deployment. The team edition keeps the licensed path when it has one.
   */
  ...(config.edition === "team"
    ? {
        intelligence: createIntelligenceMemory({
          client: createIntelligenceClient(config.runtime.intelligence),
        }),
      }
    : {}),
  // Read per write: an administrator's switch applies to the next observed memory, not the boot.
  requiresApproval: memoryRequiresApprovalInSnapshot,
  // A remembered value must not become a second copy of a saved secret (#725).
  redactText: (input) => secretRedaction.redactText(input),
});
const recorderExtension = createRecorderExtension({
  config,
  database,
  organizationAuth,
  roleRepository,
  peopleStore,
  personalSpaces: personalLearningSpaces,
  auditStore: bootAuditStore,
  ...(betterAuth
    ? { sessionLifetimeMs: await sessionLifetimeMs(betterAuth) }
    : {}),
  // A connection is made or ended exactly when its row is written: both in one transaction.
  auditFor: (executor) => createAuditStore(executor),
});
/*
 * Connections whose lifetime has run out already resolve to nobody; this ends them for good, with the sealed
 * organization session any of them still held, and writes their rows. Every replica runs it, and each row is ended once.
 */
const recorderExpirySweep = repeatAfterEach(async () => {
  try {
    await recorderExtension.connections.expire();
  } catch (error) {
    console.error(
      JSON.stringify({
        type: "recorder-expiry-sweep-error",
        error: error instanceof Error ? error.name : "UnknownError",
        timestamp: new Date().toISOString(),
      }),
    );
  }
}, 60_000);
/*
 * The personal edition has one reviewer, who is DEV_ACTOR (it requires single-user mode, which admits every request as
 * DEV_ACTOR), so what its Bots learn is approved for them while automatic approval is on: once shortly after boot, so
 * what waited while the app was closed doesn't wait another 15 minutes, then every 15 minutes.
 */
const autoApprover = createAutoApprover({
  manage: learningProbeIntelligence.experimental.learning,
  enabled: async () =>
    currentEdition() === "personal" &&
    ((await learningSettings.read()).autoApprove ?? true),
  sources: async () =>
    learningScopes({
      edition: "personal",
      userId: DEV_ACTOR.id,
      settings: await learningSettings.read(),
    }),
  approvals: skillApprovalStore,
  userId: DEV_ACTOR.id,
  audit: bootAuditStore,
});
const sweepAutoApprovals = () =>
  void autoApprover.sweep().catch((error) =>
    console.error(
      JSON.stringify({
        type: "learning-auto-approve-sweep-error",
        error: error instanceof Error ? error.name : "UnknownError",
        timestamp: new Date().toISOString(),
      }),
    ),
  );
const firstAutoApproveSweep =
  currentEdition() === "personal"
    ? setTimeout(sweepAutoApprovals, 10_000)
    : undefined;
firstAutoApproveSweep?.unref();
const autoApproveTimer =
  currentEdition() === "personal"
    ? setInterval(sweepAutoApprovals, 15 * 60_000)
    : undefined;
autoApproveTimer?.unref();
const memoryIngestion = createMemoryIngestion({
  store: personalMemoryStore,
  plugins: pluginStore,
  canUseBot: async (owner, bot) =>
    (await pluginStore.agentOwner(bot)) === owner ||
    (await agentProfileStore.get(await actorFor(owner), bot)) !== null,
});
/** Team Bots: published Bots, their audiences, and teammates' consent to their own accounts. */
const teamBots = createTeamBots({
  database,
  connectedServers: async (userId) =>
    new Set(
      [
        ...(await pluginStore.connectionsFor(userId)),
        ...(await pluginStore.brokeredConnectionsFor(userId)),
      ].map((connection) => connection.serverId),
    ),
});
/*
 * What a check-in may read: the apps each person connected with their own account, through the
 * tools that say they only read, and never another person's account through a Team Bot. See
 * proactive/scope.ts and proactive/restriction.ts. Read afresh per question, so a connection
 * withdrawn or a label changed applies on the next call.
 */
const checkInScope = createCheckInScope({
  catalogue: pluginStore,
  ownConnections: (userId) => pluginStore.ownConnections(userId),
  unaskedOwnAccount: (ownerUserId, agentId) =>
    teamBots.unaskedOwnAccount(ownerUserId, agentId),
});
/*
 * The person's conversation with a Bot, as delivery addresses it, and whether a scope still names one
 * they can reach: the channel's own thread, or that Bot's own thread in a group. See delivery/scope.ts.
 */
const { scopeFor: deliveryScopeFor, authorise: authoriseDeliveryScope } =
  createDeliveryScopes({
    database,
    people: peopleStore,
    actorFor,
    channels: channelStore,
    bots: agentProfileStore,
  });

/*
 * Memory sources and background research, on by default for each person and Bot, and never switched
 * back on once the person turns one down. See memory/defaults.ts.
 */
const memoryDefaults = createMemoryDefaults({
  database,
  ingestion: memoryIngestion,
  sources: config.memoryDefaults.sources,
  research: config.memoryDefaults.research,
  edition: config.edition,
  channelBots: async (ownerUserId, channelId) =>
    (await channelStore.get(await actorFor(ownerUserId), channelId))
      ?.agentIds ?? null,
  // The same rule research delivery uses, read when a person speaks (long after it is defined).
  canDeliver: async (ownerUserId, channelId, agentId) =>
    (await deliveryScopeFor(ownerUserId, channelId, agentId)) !== null,
  mintThreadId: () => threadIdentity.mint(),
  // Read when a Bot turn starts, long after `teamBots` below is defined.
  publishedByAnother: (ownerUserId, agentId) =>
    teamBots.publishedByAnother(ownerUserId, agentId),
});
personSpoke = memoryDefaults.personSpoke;
// Both editions run it; the personal one has no Intelligence client, so its mirror is a no-op.
// See memory/runtime.ts.
const memoryRuntime = createMemoryRuntime({
  edition: config.edition,
  defaults: memoryDefaults,
  ingestion: memoryIngestion,
  store: personalMemoryStore,
});
const memorySweep = repeatAfterEach(memoryRuntime.sweep, 60_000);
// Follow-ups a Bot schedules for itself, on the shared work queue. See agents/wake-up.ts.
const wakeUpStore = createWakeUpStore(database, { auditStore: bootAuditStore });
// The account's servers and the one-time claim that joins one (#392, #103).
const accountServerStore = createAccountServerStore({ database });
const serverInstallOrigin = resolveInstallOrigin({
  appUrl: config.appUrl,
  publicUrl: config.publicUrl,
});

const loadToolsForActor =
  (
    actorId: string,
    initiator: AuditInitiator = PERSON_INITIATOR,
    options?: { subagent?: boolean; runId?: string },
  ) =>
  async (botId: string) =>
    toolsAllowedFor(currentRunOrigin(), [
      ...wakeUpTools({
        store: wakeUpStore,
        ownerUserId: actorId,
        agentId: botId,
        initiator,
      }),
      ...reportProblemTools({
        auditStore: bootAuditStore,
        ownerUserId: actorId,
        agentId: botId,
        initiator,
        subagent: options?.subagent,
        defaultRunId: options?.runId,
        redactText: (text) => secretRedaction.redactAllCached(text),
      }),
      ...offeredMemoryTools(config.edition, {
        store: personalMemoryStore,
        ingestion: memoryIngestion,
        ownerUserId: actorId,
        agentId: botId,
        redactText: (text) =>
          secretRedaction.redactText({
            ownerUserId: actorId,
            agentId: botId,
            text,
          }),
      }),
      /*
       * Held by every Bot, granted or not: the exact time now, on the person's clock, for the run that
       * has gone past the hour it was told. A read; see plugins/clock-tool.ts.
       */
      ...clockTools({
        timeZone: () => runTimeZone(currentApprovalContext()?.forwardedProps),
      }),
      /*
       * Held by every Bot, granted or not: how a Bot puts an app it cannot reach in front of the
       * person with the step that fixes it, instead of naming an administrator. A read; see the file.
       */
      ...appAccessTools({
        store: pluginStore,
        botId,
        actorId,
        composioConfigured: Boolean(composio),
        ...(composio ? { directory: () => composio.broker.listApps() } : {}),
        sharedAudience: sharedUseStore.admitsPerson,
      }),
      /* The person's own conversation history, scoped by the signed run's actor. */
      ...conversationSearchTools({ store: channelStore, actorId }),
      /*
       * Held by every Bot: offering a check-in on what the person just looked at, which the card turns
       * on only if they accept. A read; see the file. The engine is made further down, and a tool is
       * only ever built for a run, long after.
       */
      ...checkInOfferTools({
        ownerUserId: actorId,
        agentId: botId,
        allowed: (owner) => proactiveEngine.allowed(owner),
        list: (owner) => proactiveStore.list(owner),
      }),
      ...(await grantedTools({
        store: pluginStore,
        botId,
        actorId,
        initiator,
        // A Team Bot reaches its owner's accounts, and a teammate's own only with their consent.
        credentialActorFor: teamBots.credentialActorFor(actorId, botId),
      })),
      ...(currentRunOrigin().origin === "external"
        ? []
        : hostAccessTools({
            broker: hostAccessBroker,
            botId,
            actorId,
            auditStore: bootAuditStore,
            initiator,
          })),
      /*
       * The knowledge tool is offered only when the actor reaches at least one base; the search
       * itself resolves the same scope again, so a base added while the run is open is visible.
       */
      ...(await knowledgeServices.toolsFor({ actorId, botId })),
      /*
       * The Backlog of the person this run is for. The card's author is the Bot and its owner the
       * person, both from the signed run; no argument can name either. See board/tools.ts.
       */
      ...boardTools({
        database,
        store: boardStore,
        ownerUserId: actorId,
        agentId: botId,
        company: await companyFeaturesAllowed(),
      }),
      ...pageTools({
        store: pageStore,
        routines: routineStore,
        ownerUserId: actorId,
        agentId: botId,
      }),
      ...projectTools({
        database,
        ownerUserId: actorId,
      }),
      ...collaborativeBoardTools({
        store: collaborativeBoardStore,
        collab: boardCollabHub,
        agentId: botId,
      }),
      ...officeTools({
        store: officeStore,
        collab: officeCollab,
        ownerUserId: actorId,
        agentId: botId,
      }),
      ...serverTools({
        store: accountServerStore,
        secretStore,
        ownerUserId: actorId,
        botId,
        gate: approvalService.gate,
        origin: serverInstallOrigin,
        auditStore: bootAuditStore,
        redactText: (text) =>
          secretRedaction.redactText({
            ownerUserId: actorId,
            agentId: botId,
            text,
          }),
      }),
      /*
       * Every vertical the package carries offers its own tools to its own Bot. A Bot of another
       * vertical gets none from it; nothing here names one.
       */
      ...verticals.toolsFor({
        botId,
        actorId,
        approvalGate: approvalService.gate,
        decidedBy: approvalDecidedBy,
      }),
    ]);

/*
 * The person's own GitHub, as a tool the Bot holds.
 *
 * Only on a deployment that has the App: without one nobody can link GitHub, so the tool would
 * refuse every call and the Bot would be told it holds something it cannot use. The token is looked
 * up per call, by the person the run is for, and refreshed inside that call — see
 * `identity/github-tool.ts` for why it is a tool of this deployment rather than a registered app.
 */
const personGithubTool = (userId: string, botId: string) => {
  const githubApp = config.githubApp;
  return githubApp
    ? [
        githubTool({
          userId,
          botId,
          gate: approvalService.gate,
          tokenFor: (forUser) =>
            githubTokenFor(
              {
                linkFor: async (id) =>
                  (await identityStore.identitiesFor(id, "github"))[0] ?? null,
                credentials: credentialStore,
                encryptionKey: config.keyEncryptionKey,
                clientId: githubApp.clientId,
                clientSecret: githubApp.clientSecret,
              },
              forUser,
            ),
        }),
      ]
    : [];
};

/*
 * The apps OpenBot itself ships, for the Platform MCP's door.
 *
 * A Bot on another framework reaches this deployment only through `/api/mcp`; without this it could
 * not set up the routine the person asked for, while a Bot on OpenBot's runner could. The tools are
 * the ones the run's own actor and Bot hold (the same loader every run uses), and the call goes
 * through the plugin store, so the grant, the trail and the approval gate are unchanged.
 */
const platformApps: PlatformAppsOptions = {
  database,
  toolsFor: async (botId, actorId) => loadToolsForActor(actorId)(botId),
  call: (input) =>
    pluginStore.callTool({
      ref: input.ref,
      args: input.args,
      botId: input.botId,
      actorId: input.actorId,
      origin: input.origin,
      ...(input.threadId ? { threadId: input.threadId } : {}),
    }),
  /*
   * The Backlog and the person's memory, which no grant expresses: they reach nothing outside this
   * deployment. Offered by name and description in the listing, and built per run for the call, so
   * the owner and the Bot come from the signed assertion and never from the model.
   */
  builtinCatalog: async () => [
    ...skillReadTools({ store: pluginStore, actorId: "" }),
    skillProposeTool({
      store: pluginStore,
      auditStore: bootAuditStore,
      database,
      actorId: "",
      botId: "",
      gate: approvalService.gate,
      // The catalogue is a listing, not a run: it names the tool and writes nothing.
      reviseRequiresApproval: true,
    }),
    ...boardTools({
      database,
      store: boardStore,
      ownerUserId: "",
      agentId: "",
    }),
    ...pageTools({
      store: pageStore,
      routines: routineStore,
      ownerUserId: "",
      agentId: "",
    }),
    ...projectTools({
      database,
      ownerUserId: "",
    }),
    ...collaborativeBoardTools({
      store: collaborativeBoardStore,
      collab: boardCollabHub,
      agentId: "",
    }),
    ...officeTools({
      store: officeStore,
      collab: officeCollab,
      ownerUserId: "",
      agentId: "",
    }),
    ...serverTools({
      store: accountServerStore,
      secretStore,
      ownerUserId: "",
      botId: "",
      gate: approvalService.gate,
      origin: serverInstallOrigin,
      auditStore: bootAuditStore,
    }),
    ...conversationSearchTools({ store: channelStore, actorId: "" }),
    ...offeredMemoryTools(config.edition, {
      store: personalMemoryStore,
      ingestion: memoryIngestion,
      ownerUserId: "",
      agentId: "",
    }),
    // Named in the listing with no owner: the call is what resolves the person's link.
    ...personGithubTool("", ""),
  ],
  builtinFor: async (botId, actorId) => [
    ...skillReadTools({
      store: pluginStore,
      actorId,
      onSkillLoaded: ({ slug, estimatedTokens, source }) => {
        const ctx = currentApprovalContext();
        void skillUsageStore
          .recordLoad({
            ownerUserId: actorId,
            agentId: botId,
            threadId: ctx?.threadId ?? null,
            runId: ctx?.runId ?? null,
            slug,
            source,
            estimatedTokens,
          })
          .catch(() => undefined);
      },
    }),
    skillProposeTool({
      store: pluginStore,
      auditStore: bootAuditStore,
      database,
      actorId,
      botId,
      gate: approvalService.gate,
      reviseRequiresApproval: await reviseRequiresApproval(actorId),
      onRevised: ({ threadId, part }) => skillRevisionParts.add(threadId, part),
    }),
    ...boardTools({
      database,
      store: boardStore,
      ownerUserId: actorId,
      agentId: botId,
      company: await companyFeaturesAllowed(),
    }),
    ...pageTools({
      store: pageStore,
      routines: routineStore,
      ownerUserId: actorId,
      agentId: botId,
    }),
    ...projectTools({
      database,
      ownerUserId: actorId,
    }),
    ...collaborativeBoardTools({
      store: collaborativeBoardStore,
      collab: boardCollabHub,
      agentId: botId,
    }),
    ...officeTools({
      store: officeStore,
      collab: officeCollab,
      ownerUserId: actorId,
      agentId: botId,
    }),
    ...serverTools({
      store: accountServerStore,
      secretStore,
      ownerUserId: actorId,
      botId,
      gate: approvalService.gate,
      origin: serverInstallOrigin,
      auditStore: bootAuditStore,
      redactText: (text) =>
        secretRedaction.redactText({
          ownerUserId: actorId,
          agentId: botId,
          text,
        }),
    }),
    ...conversationSearchTools({ store: channelStore, actorId }),
    ...offeredMemoryTools(config.edition, {
      store: personalMemoryStore,
      ingestion: memoryIngestion,
      ownerUserId: actorId,
      agentId: botId,
      redactText: (text) =>
        secretRedaction.redactText({
          ownerUserId: actorId,
          agentId: botId,
          text,
        }),
    }),
    ...personGithubTool(actorId, botId),
  ],
};

/** One person's standing instructions, for both the /api/settings routes and every run they start. */
const userInstructionsStore = createUserInstructionsStore(database);
/**
 * A project's instructions, read by the thread a run answers in — and by WHO is asking (#409).
 * Projects are private, so the read is built per actor and refuses a project the runner is not in;
 * a thread outside a project, or in somebody else's, gets null.
 */
const projectInstructionsStore = createProjectInstructionsStore(database);

/*
 * What this person has told every built-in coworker they run.
 *
 * Per actor and read per build, for the reason every other per-person fact here is: somebody who
 * edits their instructions and sends a message expects the message to land on the new ones, and a
 * value captured at boot would serve the whole deployment whatever the first person to sign in had
 * written.
 */
const loadInstructionsForActor = (actorId: string) => () =>
  userInstructionsStore.read(actorId);

/*
 * The file behind an attachment reference, read when a turn turns out to name one.
 *
 * Read per turn rather than held, for the reason the bytes are in the database at all: a message
 * carries a `/api/attachments/<id>` URL, and a model provider is not going to go and fetch it. The
 * row is fetched here and the bytes go up inline, so the Bot sees the file the person attached
 * instead of a link it cannot follow.
 *
 * Built per actor and passed to both turn paths — the request path through `mountCopilotRuntime` and
 * a routine's turn through `buildAgentFor` — so a routine firing at three in the morning inlines
 * exactly as a person's chat turn does, on exactly the same footing.
 *
 * NARROWED BY ACTOR AND BY CONVERSATION, and not silent. The reference reaches the loader out of
 * browser-supplied message content, so a turn can name an attachment in a channel the asker was
 * never in — or in one they ARE in but which is not the channel this turn is running in.
 * `loadAttachmentForTurn` answers both with the same membership join the fetch route uses plus the
 * run's own thread, and null when there is no row this person may see here.
 * `resolveAttachmentParts` fails the turn on that null rather than letting a Bot read a file back
 * to somebody who cannot open it.
 *
 * The thread is the CLOSURE'S ARGUMENT rather than something baked in beside the actor, because one
 * of these is built per actor per request and then used for however many runs that request makes;
 * a thread captured here would be the first run's, silently, for all of them.
 *
 * A PURE READ. `attachedAt` is written by the send rather than by anything here; see
 * `markAttachmentsSentForActor` below.
 */
const loadAttachmentForActor =
  (actorId: string) => (id: string, threadId: string) =>
    loadAttachmentForTurn(database, { actorId, threadId }, id, filesBlobStore);

/**
 * That the files on a message went out in it, recorded when a turn turns out to be a send.
 *
 * Bound per actor and handed to the same two turn paths as the reader above, so a routine's send at
 * three in the morning is recorded exactly as a person's chat turn is. `inlineAttachments`
 * (copilot.ts) calls it with the ids on the message being asked about and no others: history is
 * replayed on every turn and by whoever is running it, so nothing behind that message is evidence
 * of a send.
 *
 * NARROWED BY ACTOR, and more strictly than the reader is. Reading is scoped to channel
 * membership, because members are meant to see each other's sent files; recording a send is scoped
 * to the UPLOADER, because `attachedAt` is what the sweeper, the upload cap and the withdrawal
 * route all read as "this file rode in a message somebody sent" — and a member who could write it
 * on a colleague's staged row would freeze that colleague's own withdrawal at 409 and leave the row
 * unsweepable. See `markAttachmentsSent` in channels/attachments.ts.
 *
 * AND NARROWED BY CONVERSATION, taking the thread as an argument for the reason the reader does.
 * A stamp written against a channel that never saw the file freezes the row the same way, and is
 * reached without any colleague being involved: one person, two channels of their own, a file
 * named from the wrong one.
 */
const markAttachmentsSentForActor =
  (actorId: string) => (ids: readonly string[], threadId: string) =>
    markAttachmentsSent(database, { actorId, threadId }, ids);

/**
 * The way a run delivers a file into its conversation (`F1`).
 *
 * BOUND PER ACTOR, LIKE THE TWO HOOKS ABOVE, and for the same reason: the file lands in a channel
 * this person is a member of, and the thread is theirs. The tool is built per RUN by the resolver
 * (see `ShareFileForRun`), so the channel is resolved from the thread the turn is actually
 * answering in rather than from a value captured at boot.
 *
 * WHAT A RUN MAY SHARE FROM. Today there is one folder a Bot writes into — the Hermes home this
 * deployment owns — so that is the root. It is a allowlist of one rather than "anywhere the process
 * can read", which is the whole point: `readSharedFile` resolves the real path and refuses anything
 * outside these roots, so a model naming `/etc/passwd` or planting a symlink in its workspace gets a
 * refusal rather than a copy of the file.
 *
 * A RUN OUTSIDE A CONVERSATION still gets the tool and is refused when it calls it, because a Bot
 * that cannot explain why its tool sometimes does nothing is worse than one told "this run is not in
 * a conversation a file could be shared into".
 */
/**
 * The `file` parts delivered in a conversation, waiting for the turn that carries them to be written.
 *
 * ONE REGISTRY FOR BOTH DOORS: `share_file`, which a built-in Bot calls, and `/api/hermes-files`,
 * which the bridge posts to. They store into the same table and now announce through the same parts,
 * so a card and its attachment can never disagree about which conversation they belong to.
 */
const deliveredParts = new DeliveredParts();
/**
 * The `skill_revised` parts runs wrote (`SKILL-AUTO`), announced the same way: on the turn, stored
 * with it, so the line survives a reload instead of being a notice that disappears.
 */
const skillRevisionParts = new SkillRevisionParts();
useRoutineDelegation({
  allowed: agentTeamStore.leads,
  members: async (owner, leader) => {
    const teams = await agentTeamStore.list(owner);
    const ids = [
      ...new Set(
        teams
          .filter((team) => team.leaderBotId === leader)
          .flatMap((team) => team.memberBotIds),
      ),
    ];
    const profiles = await Promise.all(
      ids.map((id) => agentProfileStore.get({ id: owner, role: "user" }, id)),
    );
    return profiles
      .filter((profile) => profile !== null)
      .map((profile) => `${profile.name} (${profile.id})`)
      .join(", ");
  },
  directChannel: async (owner, member) =>
    (await channelStore.direct({ id: owner, role: "user" }, member)).id,
  created: async ({ owner, leader, member, routine, threadId }) => {
    if (threadId) {
      const actor = { id: owner, role: "user" as const };
      const [leadProfile, memberProfile] = await Promise.all([
        agentProfileStore.get(actor, leader),
        agentProfileStore.get(actor, member),
      ]);
      skillRevisionParts.add(threadId, {
        type: "delegated_routine_created",
        routineId: routine.id,
        title: routine.title ?? routine.instruction,
        leader: leadProfile?.name ?? leader,
        member: memberProfile?.name ?? member,
        instruction: routine.instruction,
        cron: routine.cron,
        timezone: routine.timezone,
        at: routine.createdAt.toISOString(),
      });
    }
  },
});

/*
 * O mesmo armazenamento que as rotas HTTP usam, para o `share_file` de um Bot. Construído uma vez
 * no boot: o driver não guarda estado por requisição, e um cliente por turno só gastaria conexões.
 */
const filesBlobStore = createBlobStore(config.files);

const shareFileForActor = (actorId: string) => {
  /*
   * THE RUN'S OWN FOLDERS, NOT THE HERMES HOME (#425 v3).
   *
   * This used to offer the whole `/opt/data` home, which is where the profiles and the model
   * accounts live: the app's install token was inside it and `share_file` handed it over. The
   * roots are now the same three the bridge already uses (`sharedFileRoots`): this Bot's `work`
   * directory and its two media caches. The agent computer's workspace is added when the
   * deployment runs one; it is not under the home.
   */
  const workspace = process.env.OPENBOT_AGENT_WORKSPACE?.trim() || "/workspace";
  return (botId: string, threadId: string) =>
    shareFileTool({
      resolve: async () => {
        const channelId = await channelOfThread({
          database,
          actorId,
          threadId,
        });
        // Not in a conversation: the tool stays offered and refuses, naming why.
        if (!channelId) return null;
        const profileRoots = config.hermesProfiles
          ? sharedFileRoots({
              home: config.hermesProfiles.home,
              botId,
            })
          : [];
        /*
         * THE COMPUTER'S SEAT, FROM THE RUN. The model names a path, never a bot or a person:
         * `botId` came from the run and `actorId` is the person it answers for. The seat is the
         * pair on a shared computer and the Bot on a computer of its own (#494); the computer
         * source reads through the computer's workspace API, so the server never mounts a
         * deployment-wide workspace as a root.
         */
        let computer: ShareComputer | undefined;
        if (computerGateway) {
          try {
            const seat = await computerGateway.seatFor(botId, actorId);
            computer = computerShareFor(
              computerGateway,
              seat,
              actorId,
              workspace,
            );
          } catch (error) {
            console.warn(
              `[share] no computer seat for this run: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        }
        const roots = shareRootsOf(profileRoots);
        return {
          database,
          channelId,
          ownerUserId: actorId,
          // Which Bot delivered it, for the conversation's file list.
          agentId: botId,
          roots,
          profileRoots: shareRootsOf(profileRoots),
          ...(computer ? { computer } : {}),
          ...(filesBlobStore ? { store: filesBlobStore } : {}),
          // The card is drawn from this part, not from the attachment row.
          onDelivered: (file) => deliveredParts.add(threadId, file),
        };
      },
    });
};

/**
 * The way a run reads the rest of a large attached file (`#2876`).
 *
 * Bound per actor, like the reader that inlines attachments: `loadAttachmentForActor` already
 * refuses an id from another person or conversation, and the tool keeps the thread it was built for.
 */
const readAttachmentForActor = (actorId: string) => {
  const load = loadAttachmentForActor(actorId);
  return (_botId: string, threadId: string) =>
    readAttachmentTool({ threadId, load });
};

const requestFullAccessForActor = (actorId: string) => {
  return (botId: string, threadId: string) =>
    createRequestFullAccessTool({
      service: fullAccessService,
      ownerUserId: actorId,
      threadId,
      botId,
      resolveChannelId: () => channelOfThread({ database, actorId, threadId }),
    });
};

/** A file name that cannot escape the folder it is put in, or name a dotfile. */
function attachmentFileName(name: string): string {
  const base = name.replace(/\\/g, "/").split("/").pop() ?? "";
  const cleaned = base
    .replace(/[^A-Za-z0-9._ -]/g, "_")
    .replace(/^\.+/, "")
    .trim();
  return (cleaned || "file").slice(0, 120);
}

/**
 * Where a run puts the person's attachments so its own tools can open them (#546).
 *
 * THE COMPUTER'S WORKSPACE FIRST. A Bot with a seat reads files there, and the person's file has to
 * be where the shell and the file tools look. The write goes through the computer's own route, so
 * the path rules are the same ones every other workspace write gets, and the process that writes is
 * the one that owns the volume.
 *
 * WITHOUT A COMPUTER, THE HERMES PROFILE'S WORK FOLDER. It is the root `share_file` already reads
 * and the one a runtime without a computer runs from; writing there is the same promise in the only
 * place such a deployment has.
 */
const saveAttachmentForActor = (actorId: string) => {
  return (botId: string, _threadId: string) =>
    async (file: { id: string; name: string; bytes: Buffer }) => {
      const relative = `attachments/${file.id}/${attachmentFileName(file.name)}`;
      if (computerGateway) {
        try {
          const seat = await computerGateway.seatFor(botId, actorId);
          await computerGateway.putAttachment(seat, {
            path: relative,
            contentsBase64: file.bytes.toString("base64"),
          });
          return relative;
        } catch (error) {
          console.warn(
            `[attachment] could not save to the computer workspace: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
      }
      if (!config.hermesProfiles) return null;
      const [work] = sharedFileRoots({
        home: config.hermesProfiles.home,
        botId,
      });
      const full = join(work, relative);
      await mkdir(dirname(full), { recursive: true });
      await writeFile(full, file.bytes, { mode: 0o644 });
      return full;
    };
};

/*
 * What the deployment tells a remote Bot about the run it is starting.
 *
 * Signed here, where the encryption key lives, so the runtime module never holds a secret. The Bot
 * hands this back when it calls a tool, and it is where the Bot id and the person's name come
 * from: its own token proves which agent is calling, this proves who it is calling for, and
 * neither is read out of the request body any more.
 */
const signRunForActor =
  (
    actorId: string,
    initiator: AuditInitiator = PERSON_INITIATOR,
    // How deep in a Bot-to-Bot chain a headless turn already is; see createGroupConversations.
    depth?: number,
  ) =>
  (
    botId: string,
    runId: string,
    threadId?: string,
    previousAssertion?: unknown,
  ) => {
    const previous = readRunAssertion(
      previousAssertion,
      config.keyEncryptionKey,
    );
    if (previous?.handoff) {
      if (previous.botId !== botId || previous.actorId !== actorId)
        throw new Error(
          "The delegated run identity does not match this Bot and owner.",
        );
      return previousAssertion as string;
    }
    const activeOrigin = inheritRunOrigin(
      currentRunOrigin(),
      previous?.runOrigin
        ? { origin: previous.runOrigin, channel: previous.runOriginChannel }
        : undefined,
    );
    return mintRunAssertion(
      {
        botId,
        actorId,
        runId,
        threadId,
        initiator,
        ...(depth ? { depth } : {}),
        ...(activeOrigin.origin === "external"
          ? {
              runOrigin: "external" as const,
              ...(activeOrigin.channel
                ? { runOriginChannel: activeOrigin.channel }
                : {}),
            }
          : {}),
      },
      config.keyEncryptionKey,
    );
  };

/*
 * Which vendors this deployment connects to, held by a Bot or not.
 *
 * A Bot holding no grants used to be told nothing about connectors at all, so it treated a
 * connected vendor as an ordinary website and browsed to it: a Bot with no Drive grant opened
 * Google's sign-in page and asked a person to sign in to an account the deployment had already
 * connected. Naming them lets it say which one it has not been granted instead.
 *
 * Only the ones whose tools were listed: an app whose sign-in never finished is not connected, and
 * was being named to every Bot as one an administrator could grant. See `connectedSystems`.
 *
 * Read per request rather than held, because a connector added a minute ago has to count.
 * Let failures reach buildAgents, which reports the missing guidance once and keeps the run usable.
 */
const loadVendors = async () =>
  connectedSystems(await pluginStore.listServers());

/*
 * How a run's tools are narrowed to the ones it is about.
 *
 * A model picks the right tool reliably out of about ten, and a deployment of this template
 * clears that as soon as it connects a second vendor. Past it the wrong tool gets called, or
 * none does and the answer comes from memory, and neither says so. So a Bot holding more than a
 * handful is offered the tools of the skills that match the message rather than everything at
 * once. See `plugins/selection.ts`.
 *
 * This narrows the offer and nothing else. What a Bot may call is the grant, checked in
 * `callTool` with the policy and the audit row exactly as before, so every path through here can
 * be wrong without a Bot gaining anything. That is also why every failure below is silent and
 * lands on the whole catalogue: the narrowing is worth an accuracy point, never a capability.
 */
const selectionForActor = (actorId: string): ToolSelection => ({
  loadSkills: (botId) => grantedSkills({ store: pluginStore, botId, actorId }),
  /*
   * The reader the prompt's skills index names, loaded only for a Bot whose grants resolved at
   * least one skill. The same tool the Platform MCP door already offers, so a Hermes Bot sees it
   * twice under two names and a Bot on this runner gets it for the first time.
   */
  loadSkillTools: async () => skillReadTools({ store: pluginStore, actorId }),
  // The deployment's own model and key, the same pair the intent router uses, so selection is
  // never a second thing to configure. It throws on a missing key, which reads as "could not
  // choose" and leaves the whole catalogue offered.
  choose: chooseSkills,
  record: async (botId, selection) => {
    await recordAuditEvent(bootAuditStore, {
      eventType: "mcp.tools_discovered",
      targetType: "bot",
      targetId: botId,
      actorUserId: actorId,
      payload: {
        bot: botId,
        reason: selection.reason,
        granted: selection.granted,
        offered: selection.offered.length,
        skills: selection.skills,
        // Set when the offer was cut to what one request may carry. See `fitToolLimit`.
        ...(selection.limit === undefined ? {} : { limit: selection.limit }),
      },
    });
  },
});

// Every run dials the stored endpoint again, so the check that was applied when it was
// registered has to be applied to wherever it redirects now.
// Absent computer configuration means nothing opted into private hosts, which is the safe
// reading and the same one `createApp` takes.
const agentFetch = createAgentFetch({
  allowPrivateHosts: config.computer?.allowPrivateHosts === true,
  // Named addresses are reachable on every hop, not only the one that was registered.
  allowedHosts: config.agentEndpointAllowedHosts,
  // The deployment's own agent, at exactly its configured addresses: a local deployment keeps it
  // on loopback, which the private-network check would otherwise refuse on every run.
  managedEndpoints: [
    config.managedAgent?.endpoint,
    config.managedAgent?.alsoRun,
  ].filter((url): url is URL => url !== undefined),
  ...(hermesAccount
    ? {
        admission: {
          endpoints: hermesAdmissionEndpoints,
          withAdmission: <T>(work: () => Promise<T>) =>
            hermesAccount.admitted(work),
        },
      }
    : {}),
  // An agent the person runs on their own loopback, reached from this server's container.
  ...(config.thisMachineHost
    ? { thisMachineHost: config.thisMachineHost }
    : {}),
  // The refusal is what the run already knows; this is what the deployment knows. Written here
  // rather than in `endpoint.ts` so that file keeps deciding and nothing else, the way the
  // target check it reuses does.
  onRefusal: ({ address, reason }) => {
    void recordAuditEvent(bootAuditStore, {
      eventType: "agent.dial_refused",
      targetType: "agent_endpoint",
      targetId: address,
      payload: { address, reason },
    }).catch((error) => {
      // A trail that cannot be written must not take a refusal down with it: the request is
      // already refused by the time this runs, and the alternative to a logged failure here is
      // an unhandled rejection.
      console.error("Could not record a refused agent dial.", error);
    });
  },
});
const { coordination, coordinationForActor } = wireCoordination({
  handoffDesk,
  config,
  approvalService,
  agentProfileStore,
  actorFor,
  channelSourceForRun,
  database,
  pluginStore,
  bootAuditStore,
  peopleStore,
  sourceForCoordinationRun,
  channelStore,
  // Assigned further down, once delivery is wired.
  notify: (scope, input) => deliveryNotifications(scope, input),
});

/**
 * One Bot, built for a routine's turn, as its owner.
 *
 * Per turn rather than per boot, for the same reason the request path rebuilds: a Bot registered or
 * edited since the last firing has to count, and a private coworker must be absent for everybody but
 * its owner. No header and no request are involved — the owner is asserted by construction, from the
 * routine row — which is the whole point of doing it here rather than adding an impersonation path to
 * a public route.
 */
const buildAgentFor = async ({
  ownerUserId,
  agentId,
  initiator,
  depth,
  subagent,
  runId,
}: {
  ownerUserId: string;
  agentId: string;
  initiator: AuditInitiator;
  depth?: number;
  /** A subagent's run: the same Bot with no coordination. See agents/subagent.ts. */
  subagent?: boolean;
  /** This turn's run id, for a tool that names the execution it writes about. */
  runId?: string;
}) => {
  const actor = await actorFor(ownerUserId);
  let agent: AbstractAgent | undefined;
  try {
    agent = await actorAgentResolver.resolveAgentForActor(actor, agentId, {
      initiator,
      depth,
      ...(subagent ? { subagent } : {}),
      ...(runId ? { runId } : {}),
    });
  } catch (error) {
    if (!(error instanceof CoworkerUnavailableError)) throw error;
  }
  if (!agent) {
    /*
     * Named, and raised rather than swallowed. The routine's Bot was deleted, or made private by
     * somebody else, or the owner lost the role that could see it. The runner turns this into a
     * failed run row with this sentence on it, the first failure is said once in the channel, and
     * the fatigue rule switches the routine off after ten — which is exactly the right handling for
     * a routine pointed at something that is not coming back.
     */
    const error = new Error(
      `That Bot is no longer registered, so this routine has nothing to run: ${agentId}.`,
    );
    error.name = "RoutineBotNotRegistered";
    throw error;
  }
  return agent;
};
const routineAgentRunner = config.runtime.intelligence.local
  ? new PostgresAgentRunner(
      localIntelligence(config.runtime.intelligence.local.databaseUrl),
      // The same registries the tools write to, so a card and a revision survive a reload.
      {
        delivered: deliveredParts,
        revised: skillRevisionParts,
        redaction: secretRedaction,
      },
    )
  : new IntelligenceAgentRunner({
      url: routineIntelligence.ɵgetRunnerWsUrl(),
      authToken: routineIntelligence.ɵgetRunnerAuthToken(),
    });

/**
 * What a run used, written to the ledger: from an HTTP run's terminal event, and from a headless
 * turn's (routine, subagent, check-in) through `onRunEnd`, which had no response to read it from.
 */
async function recordRunUsage({
  actorId,
  agentId,
  threadId,
  runId,
  usage,
  outcome,
}: {
  actorId: string;
  agentId: string;
  threadId: string | null;
  runId: string | null;
  usage: TokenUsage[];
  outcome: "ok" | "error";
}) {
  // A built-in run that picked an account model is costed from the same proxy ledger, with the
  // account that answered; its own token counts are not written again.
  const builtIn = runId ? builtInRoutes.get(runId) : undefined;
  if (builtIn) {
    builtInRoutes.delete(runId as string);
    builtInLeases.get(runId as string)?.();
    builtInLeases.delete(runId as string);
    await (recordProxiedUsage?.(builtIn) ?? Promise.resolve(0)).catch(
      (error: unknown) =>
        console.error(
          JSON.stringify({
            type: "proxy-usage-write-failed",
            error: error instanceof Error ? error.message : String(error),
          }),
        ),
    );
    return;
  }
  // A Bot served through a proxy is costed from that proxy's ledger, with the account that answered;
  // the run's own usage is not written again, so no call is counted twice.
  const proxied = proxiedBots.get(agentId);
  if (proxied) {
    await (recordProxiedUsage?.(proxied) ?? Promise.resolve()).catch(
      (error: unknown) =>
        console.error(
          JSON.stringify({
            type: "proxy-usage-write-failed",
            error: error instanceof Error ? error.message : String(error),
          }),
        ),
    );
    return;
  }
  try {
    const fx = await fxStore.latest();
    const personal = await personalModelSettings.read(actorId);
    const source = runtimeModel.plan
      ? ("hermes_plan" as const)
      : personal
        ? ("person_key" as const)
        : ("company_key" as const);
    const entries = await Promise.all(
      usage.map(async (entry) => {
        const provider = entry.provider ?? "unknown";
        const model = entry.model ?? "unknown";
        const price =
          source === "hermes_plan"
            ? null
            : await priceStore.latest(provider, model);
        const cacheTokens = extractCacheTokenCounts(entry);
        const cacheReadTokens = cacheTokens.cacheReadTokens ?? null;
        const cacheWriteTokens = cacheTokens.cacheWriteTokens ?? null;
        const cost =
          price === null
            ? null
            : costMicroUsd(price, {
                inputTokens: entry.inputTokens ?? null,
                outputTokens: entry.outputTokens ?? null,
                cacheReadTokens,
                cacheWriteTokens,
              });
        return {
          provider,
          model,
          source,
          inputTokens: entry.inputTokens ?? null,
          outputTokens: entry.outputTokens ?? null,
          cacheReadTokens,
          cacheWriteTokens,
          reasoningTokens: entry.reasoningTokens ?? null,
          costMicroUsd: cost,
          priceId: price?.id ?? null,
          priced: cost !== null,
          outcome,
        };
      }),
    );
    if (entries.length === 0) return;
    await usageStore.record({
      userId: actorId,
      agentId,
      threadId,
      runId,
      fxE4: fx?.brlPerUsdE4 ?? null,
      fxDay: fx?.day ?? null,
      entries,
    });
  } catch (error) {
    console.error(
      JSON.stringify({
        type: "model-usage-write-failed",
        error: error instanceof Error ? error.message : String(error),
      }),
    );
  }
}

/** The end of a headless turn: record what it used, then revoke its run token (#348 G2). */
const endHeadlessTurn = createHeadlessTurnEnd({
  record: recordRunUsage,
  endRunToken,
  takeRunUsage,
});

/**
 * Every headless turn goes through the same pre-run proxy gate as an HTTP `agent/run`: a routine,
 * a subagent, a handoff, a follow-up, a check-in or a task. A stopped proxy is restarted before
 * the model, and an irrecoverable one ends the turn with the sentence instead of a failed call.
 */
const createGuardedTurnRunner = (
  options: Parameters<typeof createTurnRunner>[0],
) => guardedTurnRunner(createTurnRunner(options));

const routineRunner = createRoutineRunner({
  routineStore,
  channelStore,
  mayRunDelegated: agentTeamStore.leads,
  // The model the run had to use instead of the Bot's saved one (#188) or an account (#553).
  modelNoticeForThread: (threadId) => modelChoices.noticeForThread(threadId),
  locale: deliveryLocale,
  onPageRefresh: async ({ pageId, agentId, replyText }) => {
    await handleScheduledPageRefresh({
      store: pageStore,
      pageId,
      agentId,
      replyText,
    });
  },
  runTurn: createGuardedTurnRunner({
    prepareRunInput: prepareProductRunInput,
    onKnownStop: productTelemetry.stopKnown,
    admission: serverTurnAdmission,
    intelligence: routineIntelligence,
    runner: routineAgentRunner,
    components: componentCatalog,
    buildAgentFor,
    toolsForTurn: async ({
      ownerUserId,
      agentId,
      initiator,
      threadId,
      runId,
    }) =>
      approvalComputerTools(ownerUserId, agentId, initiator, threadId, runId),
    onRunEnd: endHeadlessTurn,
    learningContainerForThread: (input) =>
      copilotRuntime.learning?.containerForThread(input) ??
      Promise.resolve(undefined),
  }),
});

/*
 * The schedule, beside the worker/CronJob rather than instead of them for now (#194 fase 1).
 * The queue's minute key makes the two safe together; the advisory lock keeps one server per
 * database offering, and the dedicated reserved connection is released on SIGINT/SIGTERM.
 */
const routineScheduler = startRoutineScheduler({
  database,
  routineStore,
  queue: createWorkQueue(database),
  runner: routineRunner,
});

/**
 * Subagents: every Bot's way to give part of its work to a fresh run of itself (agents/subagent.ts).
 *
 * A subagent's turn is a background turn like a routine's, on the same runner and with the same
 * computer, built as a subagent so it holds no coordination. Its approval requests are withdrawn
 * without resuming its thread, because the action goes back to the conversation instead.
 */
const subagentRunStore = createSubagentRunStore(database);
const subagents = createSubagents({
  turn: {
    prepareRunInput: prepareProductRunInput,
    onKnownStop: productTelemetry.stopKnown,
    admission: serverTurnAdmission,
    intelligence: routineIntelligence,
    runner: routineAgentRunner,
    toolsForTurn: ({ ownerUserId, agentId, initiator, threadId, runId }) =>
      approvalComputerTools(ownerUserId, agentId, initiator, threadId, runId),
    onRunEnd: endHeadlessTurn,
    learningContainerForThread: (input) =>
      copilotRuntime.learning?.containerForThread(input) ??
      Promise.resolve(undefined),
  },
  inactivityMs: config.subagentInactivityMs,
  auditStore: bootAuditStore,
  store: subagentRunStore,
  workspaceDirFor: (botId) =>
    config.hermesProfiles ? hermesProfileDirFor(botId) : null,
  isExternalThread: async (ownerUserId, parentThreadId) => {
    const [binding] = await database
      .select({ id: deliveryBindings.id })
      .from(deliveryBindings)
      .where(
        and(
          eq(deliveryBindings.ownerUserId, ownerUserId),
          eq(deliveryBindings.threadId, parentThreadId),
          eq(deliveryBindings.audience, "external"),
        ),
      )
      .limit(1);
    return Boolean(binding);
  },
  buildAgentFor: (input) => buildAgentFor({ ...input, subagent: true }),
  withdrawApprovals: async (ownerUserId, runId) =>
    approvalService.store.policy?.withdrawPending(
      ownerUserId,
      SUBAGENT_HANDED_BACK,
      (action) => action.runId === runId,
      { resume: false },
    ),
  asksEveryStep: async (ownerUserId, threadId) =>
    (await approvalService.store.asksEveryChange?.(ownerUserId, threadId)) ===
    true,
});
void subagents.recoverInterruptedOnBoot().catch((error: unknown) => {
  console.warn(
    JSON.stringify({
      type: "subagent-boot-recovery-failed",
      error: error instanceof Error ? error.name : "UnknownError",
    }),
  );
});
// Sweep every 60 s (unref'd) so runs left `running` with an active lease during a restart are
// interrupted and resumed once their lease TTL expires, without needing a second restart (#796).
subagents.startLeaseRecoverySweeper(60_000);

/**
 * What people reacted with, as a run reads it and records it said (#474).
 *
 * `read` changes nothing: it answers what no turn has been told, with the emoji, who put it there and
 * a piece of the message it is on. `mark` records those rows told, and is called only when the run
 * that said them has finished. Nothing here is read by the screen: the first version answered this
 * inside the history endpoint, so opening a conversation consumed the reactions and the model never
 * saw them.
 *
 * A one-Bot conversation's reactions are keyed by its thread, which is the id its messages carry.
 */
const reactionNotes: ReactionNotes = {
  read: async (threadId) => {
    const fresh = await createReactions(database).unsaid(
      { kind: "thread", threadId },
      async (messageId) => {
        const appendOnlyRows = (await database.execute(sql`
          select payload->>'content' as content
          from local_thread_message
          where thread_id = ${threadId}
            and message_id = ${messageId}
          limit 1`)) as unknown as { content: string | null }[];
        let content = appendOnlyRows[0]?.content;
        if (content === undefined) {
          const legacyRows = (await database.execute(sql`
            select message->>'content' as content
            from local_thread_run run,
                 jsonb_array_elements(run.messages) as message
            where run.thread_id = ${threadId}
              and message->>'id' = ${messageId}
            order by run.seq desc
            limit 1`)) as unknown as { content: string | null }[];
          content = legacyRows[0]?.content;
        }
        /*
         * WHAT WAS SAID, NOT THE TAG WRITTEN FOR THE MODEL. A reply travels with its quote inside the
         * message, and this snippet is read by a Bot, who would otherwise be shown the markers.
         */
        return content ? withoutQuote(content) : undefined;
      },
    );
    const note = reactionSentence(fresh);
    return note ? { note, keys: fresh.map((one) => one.key) } : null;
  },
  mark: (note, runId) => createReactions(database).markTold(note.keys, runId),
};

/**
 * The runtime, and the two things beside it a hop needs.
 *
 * `agentFor` builds the addressed Bot exactly the way a person's run builds it, and `history` reads
 * the conversation through the same client. Taken from here rather than assembled again, because a
 * Bot built by parallel wiring drifts the first time one of these arguments changes, and the drift is
 * invisible: it runs, and quietly holds different tools or a different role from the one the person
 * is talking to.
 */
const actorAgentResolver = createActorAgentResolver({
  productTelemetry,
  reactions: reactionNotes,
  loadAgents: loadAgentsForActor,
  model: runtimeModel,
  resolveModelApiKey: () => resolveRuntimeModelApiKey(),
  modelForActor,
  resolveModelApiKeyForActor: resolveRuntimeModelApiKey,
  pickedModelForActor: (actorId, initiator) => (input, agentId, candidate) =>
    modelChoices.forRun(actorId, input.threadId, {
      agentId,
      candidate,
      unattended: isUnattended(runModeOf(initiator)),
    }),
  /*
   * A reserve holds until the provider's window resets (#609). The provider's own reset is used
   * when it gave one; otherwise the refusal's window is the best known: five hours for a session
   * limit, a day for a plan that did not name a time. The marker survives a restart in the
   * agent's settings.
   */
  onReserveForActor:
    (actorId) =>
    async ({ agentId, from, to, code, refusal }) => {
      const scope = { kind: "person" as const, userId: actorId };
      const primaryAccount = from?.accountId
        ? await modelAccountStore.get(scope, from.accountId).catch(() => null)
        : null;
      const reserveAccount = to.accountId
        ? await modelAccountStore.get(scope, to.accountId).catch(() => null)
        : null;
      const { reserve, rotation } = buildReserveState({
        from,
        to,
        code,
        refusal,
        primaryQuotaSnapshot: primaryAccount?.quotaSnapshot,
        reserveQuotaSnapshot: reserveAccount?.quotaSnapshot,
      });
      // The readable rotation record: provider, both accounts, both models, when, why and until.
      // `providerError` is already scrubbed by buildReserveState.
      console.info(
        JSON.stringify({ type: "model-reserve-rotation", ...rotation }),
      );
      await agentModelSettings.rememberReserve(agentId, reserve);
    },
  resolveRouteForActor: (actorId) => (account, botId, runId) =>
    routeForAccount(actorId, account, botId, runId),
  /*
   * The per-run ceiling, read when a Bot is built (once per run) and enforced by the model wrapper
   * on every step. No row, no limit.
   */
  runLimitFor: async (agentId) => {
    const budget = await usageStore.budget(agentId);
    return budget?.runLimitEnabled ? budget.runLimitMicroUsd : null;
  },
  spentForRun: (agentId, runId) => usageStore.spentForRun(agentId, runId),
  priceFor: (provider, model) => priceStore.latest(provider, model),
  stallGuard,
  loadToolsForActor: (actorId, initiator, options) =>
    restrictToolsForRun(
      initiator,
      actorId,
      // A goal's run holds the goal's own tools; the Routines copies would be a second set.
      withoutGoalCopiesInGoalRun(
        initiator,
        loadToolsForActor(actorId, initiator, options),
      ),
      checkInScope,
    ),
  /*
   * Which apps each Bot can use for this person, by name and connection state, so a Bot holding
   * Gmail the person connected says so from its first message instead of finding out by searching.
   */
  loadAppsForActor: (actorId) => (botId) =>
    pluginStore.appAccessForBot({
      userId: actorId,
      agentId: botId,
      composioConfigured: Boolean(composio),
      ...(composio ? { directory: () => composio.broker.listApps() } : {}),
      sharedAudience: sharedUseStore.admitsPerson,
    }),
  signRunForActor,
  computerGuidance: config.computer ? computerGuidance : undefined,
  loadVendors,
  selectionForActor,
  agentFetch,
  // Handing work on and asking a person, then a subagent of its own, offered on every run.
  handoffForActor: (actorId, initiator, depth) =>
    restrictCoordinationForRun(initiator, async (botId, input) => [
      ...(await coordinationForActor(actorId, initiator, depth)(botId, input)),
      subagents.toolForRun({
        actorId,
        botId,
        threadId: input.threadId,
        runId: input.runId,
        // The subagent carries on the asking run's task, on the asking run's surface.
        ...productTelemetry.lineageOf(actorId, input.forwardedProps),
        initiator: initiator ?? PERSON_INITIATOR,
        ...(depth ? { depth } : {}),
      }),
    ]),
  loadInstructionsForActor,
  loadProjectInstructionsForThread: projectInstructionsStore,
  loadConversationGoalForActor: (actorId) =>
    loadConversationGoal(database, actorId),
  loadNameForActor: async (actorId) => {
    const profile = await profileStore.read(actorId);
    return profile.needsName ? null : profile.name;
  },
  loadPersonForActor: async (actorId) => {
    const [person] = await database
      .select({ name: users.name, email: users.email })
      .from(users)
      .where(eq(users.id, actorId))
      .limit(1);
    return person ?? null;
  },
  loadAttachmentForActor,
  markAttachmentsSentForActor,
  shareFileForActor,
  readAttachmentForActor,
  requestFullAccessForActor,
  conversationContext: conversationContextService,
  saveAttachmentForActor,
  // The runtime owns Learning. Resolve its reader only when a turn is built, after boot wiring.
  get acquireLearnedSkills() {
    return copilotRuntime.learning?.acquire;
  },
  ...(memoryRuntime.loadForActor
    ? { loadPersonalMemoryForActor: memoryRuntime.loadForActor }
    : {}),
  recordToolLimitRefusalForActor: toolLimitRecorder(bootAuditStore),
});

const channelQueueStore = createChannelQueueStore(database);
let channelQueueDrainer: ChannelQueueDrainer | undefined;

const copilotRuntime = mountCopilotRuntime(
  config,
  actorAgentResolver,
  identifyUser,
  identifyActor,
  {
    productTelemetry,
    a2uiActionDedup: createPostgresA2UIActionDeduplicator(database),
    // The conversation's own journal announces the files its runs delivered (`F1c`). Without this
    // the part is recorded and never written, and the card stays dark after a reload.
    delivered: deliveredParts,
    // Likewise for a revised skill (`SKILL-AUTO`): the part is written with the turn or it is lost.
    revised: skillRevisionParts,
    // Saved secrets never reach a stream, a snapshot or the journal (#725).
    redaction: secretRedaction,
    decisionWaits: createDecisionWaits(database),
    onRunBusy: (input) => {
      if (input.busy) {
        liveThreads.add(input.threadId);
        if (!liveSince.has(input.threadId))
          liveSince.set(input.threadId, new Date());
      } else {
        liveThreads.delete(input.threadId);
        liveSince.delete(input.threadId);
      }
      void channelStore.signalBusy(input.threadId, input.busy).catch(() => {});
    },
    onRunFinished: (input) => channelQueueDrainer?.onTurnFinished(input),
    learningSettings,
    // The environment's container, or a saved default, that this Intelligence was found not to have.
    learningContainerForgotten: (containerId) =>
      configuredLearning.forgotten(containerId) ||
      learningSettingsStore.isSetAside(containerId),
    personalSkills: {
      containerFor: personalLearningSpaces.containerFor,
      openSkills: () => openSkillIndex.sources(),
      // Read on every run, never from the index: an approval made on another replica counts at once.
      withheld: (userIds) => skillApprovalStore.withheld(userIds),
      sharingAllowed: skillSharingInSnapshot,
    },
    trajectoryCapture: recorderExtension.trajectoryCapture,
    usage: recordRunUsage,
    planRefusal: planGate,
    // A paused Bot refuses a person's message too, not only headless work. See agents/lifecycle.ts.
    pauseRefusal: isBotPaused,
    budgetRefusal: async (actorId, agentId, runId) => {
      if (runtimeModel.plan) return null;
      const personal = await personalModelSettings.read(actorId);
      return usageStore.budgetRefusal(
        agentId,
        personal ? "person_key" : "company_key",
        runId,
      );
    },
  },
);

/** Reads one named skill from a container; throws when the runtime or the read is unavailable, null when absent. */
const skillIn = async (containerId: string, name: string) => {
  const read = await copilotRuntime.learning?.containerSkills(containerId);
  if (!read || "unavailable" in read) {
    throw new Error("Skills are unavailable.");
  }
  return read.skills.find((skill) => skill.name === name) ?? null;
};

const responsibilityEngine = createServerResponsibilityEngine({
  productTelemetry,
  database,
  responsibilityStore,
  routineIntelligence,
  routineAgentRunner,
  componentCatalog,
  buildAgentFor,
  actorFor,
  computerGateway,
  computerSteps,
  runTokens,
  ...(githubTokenUrl ? { githubTokenUrl } : {}),
  agentProfileStore,
  bootAuditStore,
  signInService,
  copilotRuntime,
  channelStore,
  // Assigned further down, once delivery is wired.
  notify: (scope, input) => deliveryNotifications(scope, input),
});
/**
 * A turn for a responsibility that is not one of the engine's own firings: a person answering the
 * question its run asked. Same tools, same initiator and the same run to report progress against,
 * so the Bot can carry on with the goal instead of being unable to record it.
 */
const responsibilityAnswerTurn = ({
  responsibility,
  responsibilityRunId,
}: {
  responsibility: Responsibility;
  responsibilityRunId: string | undefined;
}) => {
  const initiator: AuditInitiator = {
    kind: "responsibility",
    id: responsibility.id,
  };
  const tools = responsibilityTools({
    store: responsibilityStore,
    engine: responsibilityEngine,
    ownerUserId: responsibility.ownerUserId,
    agentId: responsibility.agentId,
    channelId: responsibility.channelId,
    ...(responsibilityRunId ? { responsibilityRunId } : {}),
  });
  return createGuardedTurnRunner({
    prepareRunInput: prepareProductRunInput,
    onKnownStop: productTelemetry.stopKnown,
    admission: serverTurnAdmission,
    intelligence: routineIntelligence,
    runner: routineAgentRunner,
    components: componentCatalog,
    buildAgentFor: (input) => buildAgentFor({ ...input, initiator }),
    toolsForTurn: async ({ runId }) => [
      ...(await approvalComputerTools(
        responsibility.ownerUserId,
        responsibility.agentId,
        initiator,
        undefined,
        runId,
      )),
      ...tools.map((tool) => ({
        definition: {
          name: tool.name,
          description: tool.description,
          parameters: z.toJSONSchema(tool.parameters),
        },
        execute: (args: unknown) => tool.execute(args),
      })),
    ],
    onRunEnd: endHeadlessTurn,
    learningContainerForThread: (input) =>
      copilotRuntime.learning?.containerForThread(input) ??
      Promise.resolve(undefined),
  });
};
const responsibilitySweep = repeatAfterEach(async () => {
  try {
    const report = await responsibilityEngine.dispatch({
      owner: workOwner("responsibility"),
      limit: 1,
    });
    if (
      report.succeeded.length ||
      report.failed.length ||
      report.waiting.length ||
      report.busy.length
    )
      console.info(
        JSON.stringify({ type: "responsibility-dispatch", ...report }),
      );
  } catch (error) {
    console.error(
      JSON.stringify({
        type: "responsibility-dispatch-error",
        error: error instanceof Error ? error.message : String(error),
        timestamp: new Date().toISOString(),
      }),
    );
  }
}, 2_000);

const approvalQueue = createWorkQueue(database);
const approvalOwner = workOwner("approval");
const executeApprovedAction = createApprovedActionExecutor({
  sourceFor: sourceForCoordinationRun,
  threadAgentId: threadAgentLookup,
  gate: approvalService.gate,
  computerTools: approvalComputerToolsForRun,
  hostTools: ({ actorId, botId, initiator }) =>
    hostAccessTools({
      broker: hostAccessBroker,
      botId,
      actorId,
      initiator,
      auditStore: bootAuditStore,
    }),
  callTool: (input) => pluginStore.callTool(input),
  verticalCall: (input) =>
    verticals.executeApproval({
      ...input,
      approvalGate: approvalService.gate,
      decidedBy: input.decidedBy ?? approvalDecidedBy(),
    }),
  credentialActorFor: (actorId, botId, ref) =>
    teamBots.credentialActorFor(actorId, botId)(ref),
  coordinationCall: (input) => coordination.call(input),
  readRun: (value) => readApprovedRunAssertion(value, config.keyEncryptionKey),
  answer: vendorAnswer,
  privateShareToolRef: PRIVATE_SHARE_TOOL_REF,
  refusalMarker: REFUSAL_MARKER,
  personInitiator: PERSON_INITIATOR,
});
/*
 * The MCP approval's fallback executor: the vertical's own tool, under the same gate the live call
 * used. `resume` sets the execution authority, so the gate lets the already-decided action through;
 * the tool records the follow-up once and the result is saved on the approval.
 */
const executeMcpApproval = async (action: ApprovalAction): Promise<string> => {
  if (action.toolRef === SKILL_PROPOSAL_REF) {
    const tool = skillProposeTool({
      store: pluginStore,
      auditStore: bootAuditStore,
      database,
      actorId: action.actorId,
      botId: action.botId,
      gate: approvalService.gate,
      // The person already approved this one; asking again would open a second card.
      reviseRequiresApproval: false,
      onRevised: ({ threadId, part }) => skillRevisionParts.add(threadId, part),
    });
    const answer = await tool.execute(
      parseApprovalContinuation(action.continuation).args,
    );
    if (answer.startsWith("Refused.")) throw new ApprovalRefusedError(answer);
    return answer;
  }
  if (
    action.toolRef === SERVERS_REMOVE_REF ||
    action.toolRef === SERVERS_SSH_REF
  ) {
    const answer = await executeApprovedServerAction(
      {
        toolRef: action.toolRef,
        args: parseApprovalContinuation(action.continuation).args,
      },
      {
        store: accountServerStore,
        secretStore,
        ownerUserId: action.actorId,
        botId: action.botId,
        auditStore: bootAuditStore,
        redactText: (text) =>
          secretRedaction.redactText({
            ownerUserId: action.actorId,
            agentId: action.botId,
            text,
          }),
      },
    );
    if (answer.startsWith("Refused.")) throw new ApprovalRefusedError(answer);
    return answer;
  }
  const result = await verticals.executeApproval({
    ref: action.toolRef,
    args: (action.args ?? {}) as Record<string, unknown>,
    botId: action.botId,
    actorId: action.actorId,
    approvalGate: approvalService.gate,
    decidedBy: action.actorId,
  });
  if (!result) {
    const resumed = await pluginStore.callTool({
      ref: action.toolRef,
      args: parseApprovalContinuation(action.continuation).args as Record<
        string,
        unknown
      >,
      botId: action.botId,
      actorId: action.actorId,
      threadId: action.threadId,
      origin: "mcp",
    });
    if (resumed.isError) throw new ApprovalRefusedError(resumed.text);
    return resumed.text;
  }
  if (result.isError) throw new ApprovalRefusedError(result.text);
  return result.text;
};
const approvalContinuationRunner = createGuardedTurnRunner({
  prepareRunInput: prepareProductRunInput,
  onKnownStop: productTelemetry.stopKnown,
  admission: serverTurnAdmission,
  intelligence: routineIntelligence,
  runner: routineAgentRunner,
  components: componentCatalog,
  buildAgentFor,
  toolsForTurn: async ({ ownerUserId, agentId, initiator, runId }) =>
    approvalComputerTools(ownerUserId, agentId, initiator, undefined, runId),
  onRunEnd: endHeadlessTurn,
  learningContainerForThread: (input) =>
    copilotRuntime.learning?.containerForThread(input) ??
    Promise.resolve(undefined),
});
const channelIdForQueueThread = async (threadId: string, actorId?: string) => {
  const conditions = [eq(intelligenceChannelMappings.threadId, threadId)];
  if (actorId) {
    conditions.push(eq(intelligenceChannelMappings.userId, actorId));
  }
  const [row] = await database
    .select({ channelId: intelligenceChannelMappings.channelId })
    .from(intelligenceChannelMappings)
    .where(and(...conditions))
    .limit(1);
  return row?.channelId ?? null;
};
const isQueueChannelBusy = async (channelId: string) => {
  const rows = await database
    .select({ threadId: intelligenceChannelMappings.threadId })
    .from(intelligenceChannelMappings)
    .where(eq(intelligenceChannelMappings.channelId, channelId));
  return rows.some((row) => liveThreads.has(row.threadId));
};
channelQueueDrainer = createChannelQueueDrainer({
  store: channelQueueStore,
  channelIdForThread: channelIdForQueueThread,
  actorFor,
  channelOf: (actor, channelId) => channelStore.get(actor, channelId),
  recordActivity: (actor, channelId, activity, source) =>
    channelStore.recordActivity(actor, channelId, activity, source),
  runTurn: approvalContinuationRunner,
  initiator: PERSON_INITIATOR,
  isChannelBusy: isQueueChannelBusy,
  isThreadLive: (threadId) => liveThreads.has(threadId),
});
const originalSignalBusy = channelStore.signalBusy.bind(channelStore);
channelStore.signalBusy = async (threadId, busy, turnId) => {
  await originalSignalBusy(threadId, busy, turnId);
  if (!busy) {
    const channelId = await channelIdForQueueThread(threadId);
    if (channelId) {
      void channelQueueDrainer?.onChannelBecameFree(channelId).catch(() => {});
    }
  }
};
const originalSignalChannelBusy =
  channelStore.signalChannelBusy.bind(channelStore);
channelStore.signalChannelBusy = async (actor, channelId, busy, turnId) => {
  await originalSignalChannelBusy(actor, channelId, busy, turnId);
  if (!busy) {
    void channelQueueDrainer?.onChannelBecameFree(channelId).catch(() => {});
  }
};
void channelQueueDrainer.recoverAndResumeOnStartup().catch((error: unknown) =>
  console.error(
    JSON.stringify({
      type: "channel-queue-startup-recovery-failed",
      error: error instanceof Error ? error.message : String(error),
    }),
  ),
);
/*
 * The goal-gap continuation (#704) starts from the real channel activity the app reports after a
 * Bot's turn. The loop replays that reported text as its first turn and runs any automatic
 * continuation as a headless turn on the same thread, recording the reply back as channel activity.
 * Nothing here creates a second scheduler: the same channel store write is the trigger.
 */
const goalGapState = createPersistentGoalGapStore({ database });
const continueGoalAfterActivity = createGoalActivityContinuation({
  goalGaps: goalGapState,
  channelOf: (actor, channelId) => channelStore.get(actor, channelId),
  recordActivity: (actor, channelId, activity, source) =>
    channelStore.recordActivity(actor, channelId, activity, source),
  runContinuationTurn: async ({
    actor,
    channelId,
    threadId,
    agentId,
    attempt,
  }) => {
    const runId = `goal-gap:${channelId}:${attempt}:${crypto.randomUUID()}`;
    const reply = await approvalContinuationRunner({
      ownerUserId: actor.id,
      routineId: `goal-gap:${channelId}`,
      runId,
      agentId,
      threadId,
      instruction:
        "Continue o objetivo desta conversa. Trabalhe no que falta e, ao final, inclua o bloco goal-gap com falta, falhou e assumiSemChecar.",
      initiator: PERSON_INITIATOR,
      telemetry: { trigger: "followup" },
    });
    const runUsage = await usageStore
      .usageForRun(agentId, runId)
      .catch(() => ({ tokensUsed: 0, costUsd: 0 }));
    return {
      assistantText: reply.replyText,
      tokensUsed: runUsage.tokensUsed,
      costUsd: runUsage.costUsd,
    };
  },
});
const recordChannelActivity = channelStore.recordActivity.bind(channelStore);
channelStore.recordActivity = async (actor, channelId, activity, source) => {
  const result = await recordChannelActivity(
    actor,
    channelId,
    activity,
    source,
  );
  if (activity.agentId !== null) {
    void continueGoalAfterActivity(actor, channelId, activity, source).catch(
      (error: unknown) =>
        console.error(
          JSON.stringify({
            type: "goal-continuation-failed",
            channelId,
            error: error instanceof Error ? error.message : String(error),
          }),
        ),
    );
  }
  return result;
};
/**
 * Conversations with several Bots. Each Bot turn is an ordinary headless AG-UI turn into that Bot's
 * own group thread, built exactly as a routine's is, so governance, learning and the computer tools
 * apply unchanged; Bots answering each other reuse the handoff desk's grant and caps.
 */
const groupConversations = createGroupConversations({
  store: createGroupStore(database, () => threadIdentity.mint(), {
    redactText: (input) => secretRedaction.redactText(input),
  }),
  queue: createWorkQueue(database),
  owner: workOwner("group"),
  roster: async (ownerUserId, channelId) => {
    const actor = await actorFor(ownerUserId);
    const channel = await channelStore.get(actor, channelId);
    if (!channel || channel.agentIds.length < 2) return null;
    const bots: { id: string; name: string }[] = [];
    for (const agentId of channel.agentIds) {
      const profile = await agentProfileStore.get(actor, agentId);
      if (profile) bots.push({ id: agentId, name: profile.name });
    }
    return bots;
  },
  runTurn: createGuardedTurnRunner({
    prepareRunInput: prepareProductRunInput,
    onKnownStop: productTelemetry.stopKnown,
    admission: serverTurnAdmission,
    intelligence: routineIntelligence,
    runner: routineAgentRunner,
    components: componentCatalog,
    buildAgentFor,
    toolsForTurn: async ({
      ownerUserId,
      agentId,
      initiator,
      threadId,
      runId,
    }) => {
      const tools = await approvalComputerTools(
        ownerUserId,
        agentId,
        initiator,
        threadId,
        runId,
      );
      /*
       * A turn in a Space carries only the talk since this Bot's cursor (#743). The older messages
       * stay readable through this tool, in the Space it actually belongs to.
       */
      const group = threadId
        ? await groupSourceForRun(database, {
            threadId,
            actorId: ownerUserId,
            botId: agentId,
          })
        : null;
      if (group)
        tools.push(
          createSpaceSearchTool({
            database,
            channelId: group.channelId,
            ownerUserId,
          }),
        );
      return tools;
    },
    onRunEnd: endHeadlessTurn,
    learningContainerForThread: (input) =>
      copilotRuntime.learning?.containerForThread(input) ??
      Promise.resolve(undefined),
  }),
  caps: config.handoff,
  // The handoff desk's own grant check, read per hop and failing closed.
  mayAddress: async (fromBotId, toBotId) =>
    (
      await pluginStore.botsReachableFrom(fromBotId).catch(() => [] as string[])
    ).includes(toBotId),
  auditStore: bootAuditStore,
  activity: async (turn, agentId, text, sourceId) =>
    channelStore.recordActivity(
      await actorFor(turn.ownerUserId),
      turn.channelId,
      { text, agentId, at: new Date() },
      { id: sourceId },
    ),
  busy: async (turn, busy) =>
    channelStore.signalChannelBusy(
      await actorFor(turn.ownerUserId),
      turn.channelId,
      busy,
    ),
  createChannel: async (ownerUserId, agentIds) =>
    channelStore.create(await actorFor(ownerUserId), agentIds),
  // The owner says whether a Bot's words may reach the other people in a group.
  privateShare: createPrivateShareCheck({ approvals: approvalService.store }),
  // A Team Bot's consent card raised in a group turn is drawn in the shared transcript.
  listenForConsent: (ownerUserId, agentId) =>
    teamBots.listenForConsent(ownerUserId, agentId),
  // The emoji on a message (#474), and the pointer that says a conversation is unread again.
  reactions: createReactions(database),
  markUnreadFrom: (ownerUserId, channelId, messageId) =>
    channelStore.markUnreadFrom(ownerUserId, channelId, messageId),
});

const approvalSweep = repeatAfterEach(
  createApprovalResumeTick({
    approvalQueue,
    approvalOwner,
    approvalService,
    executeApprovedAction,
    executeMcpApproval,
    database,
    responsibilityStore,
    groupConversations,
    approvalContinuationRunner,
    channelStore,
    actorFor,
    // Assigned further down, once delivery is wired.
    notify: (scope, input) => deliveryNotifications(scope, input),
    transcriptHolds: waitForReplyInTranscript({
      read: async ({ ownerUserId, threadId }) =>
        (
          await routineIntelligence.getThreadMessages({
            threadId,
            userId: ownerUserId,
          })
        ).messages,
    }),
  }),
  2_000,
);
const deliveryProviders = configuredDeliveryProviders(
  config.publicUrl ?? config.auth?.baseUrl ?? `http://localhost:${config.port}`,
);
const deliverySessionRoot =
  process.env.OPENBOT_DELIVERY_DIR?.trim() ||
  join(homedir(), ".openbot", "delivery", "whatsapp");
const deliveryBridgeScript = join(
  import.meta.dir,
  "..",
  "vendor",
  "whatsapp-bridge",
  "bridge.js",
);
const deliveryNode = process.env.OPENBOT_NODE_BIN?.trim() || "node";
const deliveryBridge = createWhatsAppBridgeSupervisor({
  sessionRoot: deliverySessionRoot,
  spawn: async ({ accountId, sessionDir, port }) => {
    const token = readFileSync(join(sessionDir, "bridge-token"), "utf8").trim();
    return spawnWhatsAppBridge({
      node: deliveryNode,
      script: deliveryBridgeScript,
      sessionDir,
      port,
      token,
      onQr: (qr) =>
        deliveryBridge.setQr(accountId, qr, new Date(Date.now() + 60_000)),
      onLoggedOut: () => {
        deliveryBridge.clearQr(accountId);
        void deliveryStore
          .setAccountStatus(accountId, "action_required", "whatsapp_logged_out")
          .catch(() => {
            console.error(
              JSON.stringify({
                type: "delivery-logout-status-failed",
                accountId,
              }),
            );
          });
      },
    });
  },
});
const deliveryAccounts = createDeliveryAccountService({
  store: deliveryStore,
  credentials: credentialStore,
  encryptionKey: config.keyEncryptionKey,
  sessionRoot: deliverySessionRoot,
  publicUrl: config.publicUrl ?? "",
  bridge: deliveryBridge,
  node: deliveryNode,
  bridgeScript: deliveryBridgeScript,
});
const deliveryProvisioner = createExternalProvisioner({
  store: deliveryStore,
  channels: channelStore,
  actorFor,
});
const workspaceDelivery = createWorkspaceDeliveryPolicy({
  edition: config.edition,
  mode: workspaceMode,
  account: (id) => deliveryStore.account(id),
});
const deliveryInbound = createInboundHandler({
  store: deliveryStore,
  receive: (input) => deliveryRouter.receive(input),
  accounts: deliveryAccounts,
  provisionExternal: deliveryProvisioner,
  companyAllowed: workspaceDelivery.companyAllowed,
});
/**
 * The person's plan usage, as the Usage screen's rings read it (#125 slice 5).
 *
 * One function for the screen and for `/uso`, so the chat cannot report a different figure from the
 * ring beside it. Accounts signed in with a provider CLI have no `model_accounts` row — the
 * credential belongs to the CLI — so they are read here and shaped like the pool's rows.
 */
async function personPlanQuota(actorId: string): Promise<PlanQuotaEntry[]> {
  const rows: PlanQuotaEntry[] = planQuotaRows(
    await modelAccountStore.list({ kind: "person", userId: actorId }),
  );
  /*
   * EVERY ACCOUNT AT ONCE, BUT NOT ALL OF THEM (#436).
   *
   * This read one account after another, each starting a process in that account's folders, and
   * `/api/usage/me` summed them: 19.5 s in production. It now reads through the same cache the quota
   * route uses — so a person who just opened the rings gets the readings already taken — and the
   * accounts that still need a read go three at a time, which is what the 2 vCPU containers carry
   * without queueing behind each other for the whole minute.
   */
  const plan: PlanQuotaEntry[] = [];
  const work: Array<() => Promise<PlanQuotaEntry | null>> = [];
  for (const [prefix, provider, source, cache] of [
    [
      "claude-code:",
      CLAUDE_CODE_PROVIDER,
      claudeAccountsForRoutes,
      claudeUsageCache,
    ],
    ["grok:", GROK_PROVIDER, grokAccountsForRoutes, grokUsageCache],
    [
      "antigravity-plan:",
      ANTIGRAVITY_PLAN_PROVIDER,
      antigravityPlanAccountsForRoutes,
      undefined,
    ],
  ] as const) {
    if (!source) continue;
    const listed = await source
      .list(actorId)
      .then((answer) => answer.accounts)
      .catch(() => []);
    for (const account of listed) {
      if (!account.connected) continue;
      work.push(async () => {
        const reading = cache?.peek(actorId, account.id);
        if (reading) {
          // No reading yet is `pending`, not a wait: the refresh is already running.
          return {
            accountId: `${prefix}${account.id}`,
            provider,
            plan: reading.usage?.plan ?? account.plan ?? null,
            windows: reading.usage?.windows ?? [],
            fetchedAt: reading.fetchedAt ?? new Date().toISOString(),
            unavailableReason:
              reading.usage?.unavailableReason ??
              (reading.usage ? null : "not_read_yet"),
          };
        }
        const usage = await source.usage(actorId, account.id).catch(() => null);
        return {
          accountId: `${prefix}${account.id}`,
          provider,
          plan: usage?.plan ?? account.plan ?? null,
          windows: usage?.windows ?? [],
          fetchedAt: new Date().toISOString(),
          unavailableReason: usage?.unavailableReason ?? "not_read",
        };
      });
    }
  }
  const CONCURRENCY = 3;
  let next = 0;
  const worker = async () => {
    while (next < work.length) {
      const index = next++;
      const entry = await work[index]?.();
      if (entry) plan.push(entry);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, work.length) }, worker),
  );
  return [...rows, ...plan];
}

const deliveryAvailable = {
  whatsappPersonal: existsSync(deliveryBridgeScript),
  whatsappCloud: Boolean(config.publicUrl),
  whatsappAgent: true,
  telegram: true,
};
/**
 * One short answer back into the conversation a message arrived in (#123, #125).
 *
 * The same send for an approval's answer and a command's: filed as a `reply` on the binding's own
 * account, keyed so a provider retry of one message answers once. Shared because a second way to
 * send into a chat would be a second place for the guard, the dedupe and the contact lookup to be
 * wrong.
 */
async function replyInChat(input: {
  binding: DeliveryBinding;
  text: string;
  dedupeKey: string;
}): Promise<unknown> {
  const { binding } = input;
  await deliveryStore.offerOutbox({
    ownerUserId: binding.ownerUserId,
    channelId: binding.channelId,
    agentId: binding.agentId,
    threadId: binding.threadId,
    dedupeKey: input.dedupeKey,
    bindingId: binding.id,
    deviceId: null,
    accountId: binding.accountId ?? null,
    contactId: null,
    transport: binding.transport,
    text: input.text,
    kind: "reply",
    requestId: null,
  });
  return true;
}
// Slack channel membership for triggers is answered by OpenTag, which holds the workspace token.
useSlackChannelMembership((input) =>
  deliveryProviders.slack
    ? deliveryProviders.slack.isMember(input)
    : Promise.resolve(false),
);
const deliveryRouter = createDeliveryRouter({
  store: deliveryStore,
  queue: createWorkQueue(database),
  owner: workOwner("delivery"),
  locale: "pt-BR",
  providers: {
    ...deliveryProviders,
    ...(webPushVapid
      ? {
          webPush: createWebPushTransport({
            publicKey: webPushVapid.publicKey,
            privateKey: webPushVapid.privateKey,
            subject: webPushVapid.subject,
          }),
        }
      : {}),
  },
  resolveProvider: async (account) => {
    if (account.transport === "whatsapp_cloud")
      return deliveryAccounts.cloudTransport(account);
    if (account.transport === "whatsapp_agent")
      return deliveryAccounts.whatsappAgentTransport(account);
    if (account.transport === "telegram")
      return deliveryAccounts.telegramTransport(account);
    if (account.transport === "whatsapp") {
      const handle = await deliveryBridge.ensure(account.id);
      return createBridgeTextTransport(
        createBridgeClient({ baseUrl: handle.baseUrl, token: handle.token }),
        { verifyNumber: true },
      );
    }
    return null;
  },
  authoriseScope: authoriseDeliveryScope,
  allowBinding: workspaceDelivery.allowBinding,
  /*
   * An approval answered in the person's own chat (#123). The three rules — the owner decides, a
   * decided or expired request decides nothing, a customer's binding never decides — live in
   * `server/src/delivery/approval-reply.ts`, so the server is the one enforcing them.
   */
  chatApprovals: {
    store: {
      openApprovals: async ({ ownerUserId, threadId }) =>
        (await storedApprovals.list(ownerUserId))
          .filter(
            (record) =>
              record.status === "pending" &&
              record.action.threadId === threadId,
          )
          .map((record) => record.id),
    },
    approvals: {
      store: { get: (ownerUserId, id) => storedApprovals.get(ownerUserId, id) },
      /*
       * Decided through the service, never the store directly: the four-eyes rule lives there, so
       * a reply of "1" in a chat cannot approve what the same person asked for.
       */
      decide: (ownerUserId, id, decision, decider) =>
        approvalService.decide(ownerUserId, id, decision, decider),
    },
    botName: async (ownerUserId, botId) =>
      (
        await agentProfileStore
          .get(await actorFor(ownerUserId), botId)
          .catch(() => null)
      )?.name ?? null,
    offerReply: async ({ binding, text, dedupeKey }) =>
      replyInChat({ binding, text, dedupeKey }),
    /*
     * The owner speaking in their own chat is the person deciding. Their role comes from the
     * deployment, the same call the app's routes use, so the four-eyes refusal is identical on
     * every channel — and a single-user deployment stays usable, because that person is its admin.
     */
    decider: (ownerUserId) => actorFor(ownerUserId),
    locale: "pt-BR" as const,
  },
  chatCommands: createCommandRouter({
    reply: async ({ binding, text, dedupeKey }) =>
      replyInChat({ binding, text, dedupeKey }),
    locale: "pt-BR" as const,
    /*
     * `/uso` reads the same call the Usage screen's rings read, for this person's own accounts: the
     * chat answer and the ring cannot disagree (#125 slice 5).
     */
    planQuota: (ownerUserId) => personPlanQuota(ownerUserId),
    /*
     * One delivery of one message (#125). The inbox's own dedupe on (source, realm, externalId),
     * recorded before a command runs, so a provider retry of `/novo` cannot open a second
     * conversation. The row is a command's own, not a turn's: it is written with a text that says
     * so and is never queued.
     */
    claim: async ({ binding, externalId, text, source }) => {
      const row = await deliveryStore.recordInbox({
        ownerUserId: binding.ownerUserId,
        channelId: binding.channelId,
        agentId: binding.agentId,
        threadId: binding.threadId,
        bindingId: binding.id,
        accountId: binding.accountId ?? null,
        contactId: null,
        source: source as never,
        realm: binding.realm,
        externalId,
        text,
      });
      return row?.id ?? null;
    },
    settle: (id, state) => deliveryStore.setInbox(id, state),
    /*
     * `/aprovar` and `/recusar` decide through the same store and the same rules as the card's route
     * (#125 slice 2). The list is the Bot page's own: pending requests in this conversation, oldest
     * first, so a number in the chat names the row the person would see on the card.
     */
    approvals: {
      open: async ({ ownerUserId, threadId }) =>
        (await storedApprovals.list(ownerUserId))
          .filter(
            (record) =>
              record.status === "pending" &&
              record.action.threadId === threadId,
          )
          .map((record) => record.id),
      get: (ownerUserId, id) => storedApprovals.get(ownerUserId, id),
      // Through the service, so `/aprovar` follows the same four-eyes rule as the card.
      decide: (ownerUserId, id, decision, decider) =>
        approvalService.decide(ownerUserId, id, decision, decider),
      botName: async (ownerUserId, botId) =>
        (
          await agentProfileStore
            .get(await actorFor(ownerUserId), botId)
            .catch(() => null)
        )?.name ?? null,
      actionLine: (record, locale) => {
        const phrase = approvalPhrase(
          record.action as unknown as Parameters<typeof approvalPhrase>[0],
        );
        return locale === "pt-BR" ? translatePhrase(phrase) : phrase;
      },
      offersAlways: (record) =>
        offersStandingRule(
          record.action as unknown as Parameters<typeof offersStandingRule>[0],
        ),
      decider: (ownerUserId) => actorFor(ownerUserId),
    },
    /*
     * `/novo` opens a conversation the same way the app's button does: the channel store makes it,
     * with a thread of its own, and the chat's binding moves to it. The old one is untouched, so it
     * is still in the app's list (#125 slice 4).
     */ conversations: {
      create: async ({ ownerUserId, agentId }) => {
        const channel = await channelStore.create(await actorFor(ownerUserId), [
          agentId,
        ]);
        return { channelId: channel.id, threadId: channel.threadId };
      },
      move: async (binding, to) =>
        deliveryStore.bind({
          ownerUserId: binding.ownerUserId,
          channelId: to.channelId,
          agentId: binding.agentId,
          threadId: to.threadId,
          transport: binding.transport,
          identity: binding.identity,
          realm: binding.realm,
          address: binding.address,
          accountId: binding.accountId ?? null,
          audience: binding.audience ?? "owner",
        }),
    },
    /*
     * `/modelo` reads the catalogue's list and saves through the same store as the app's picker
     * (#125 slice 3), which is also what makes the app show the chat's choice on its next read.
     */
    models: {
      read: async ({ ownerUserId, channelId }) => {
        const saved = await modelChoices.read(ownerUserId, channelId);
        const catalogue = await (
          catalogueForActor?.({ id: ownerUserId }) ?? modelCatalogue
        ).read();
        return {
          model: saved.model,
          defaultModel: catalogue.default,
          offered: [
            {
              id: catalogue.default,
              label:
                catalogue.models.find((model) => model.id === catalogue.default)
                  ?.label ?? catalogue.default,
            },
            ...catalogue.models
              .filter((model) => model.id !== catalogue.default)
              .map((model) => ({ id: model.id, label: model.label })),
          ],
          choosable: catalogue.choosable,
        };
      },
      save: async ({ ownerUserId, channelId }, model) => {
        /*
         * THE EFFORT THE PERSON ALREADY PICKED IS KEPT when the new model takes it, and dropped
         * only when it does not: saving a model from chat must not silently undo a choice made in
         * the app's picker. `save` validates it again, so a level the model does not take is
         * refused there rather than sent.
         */
        const current = await modelChoices.read(ownerUserId, channelId);
        const catalogue = await (
          catalogueForActor?.({ id: ownerUserId }) ?? modelCatalogue
        ).read();
        const target = model ?? catalogue.default;
        const takes = catalogue.models.find((entry) => entry.id === target);
        const keptEffort =
          current.effort && takes?.efforts?.includes(current.effort)
            ? current.effort
            : null;
        const saved = await modelChoices.save(ownerUserId, channelId, {
          model,
          effort: keptEffort,
        });
        return { model: saved.model };
      },
    },
  }),
  scopeFor: deliveryScopeFor,
  notifyEvent: (event) => responsibilityEngine.ingest(event),
  runTurn: async (input) => {
    if (!(await authoriseDeliveryScope(input)))
      throw new Error(
        "The delivery owner no longer has access to this conversation.",
      );
    const actor = await actorFor(input.ownerUserId);
    await channelStore.recordActivity(
      actor,
      input.channelId,
      { text: input.text, agentId: null, at: new Date() },
      { id: `delivery-input:${input.runId}` },
    );
    await channelStore.signalBusy(input.threadId, true, input.runId);
    try {
      const runDeliveryTurn = () =>
        approvalContinuationRunner({
          ownerUserId: input.ownerUserId,
          routineId: `delivery:${input.runId}`,
          runId: input.runId,
          agentId: input.agentId,
          threadId: input.threadId,
          instruction: input.text,
          userMessage: {
            id: `delivery:${input.runId}`,
            role: "user",
            content: input.text,
          },
          initiator: PERSON_INITIATOR,
          telemetry: deliveryLineage(input.source, input.runId),
          signal: input.signal,
        });
      const result =
        input.audience === "external"
          ? await withRunOrigin(
              {
                origin: "external",
                channel: channelLabelForSource(input.source),
              },
              runDeliveryTurn,
            )
          : await runDeliveryTurn();
      if (result.replyText)
        await channelStore.recordActivity(
          actor,
          input.channelId,
          { text: result.replyText, agentId: input.agentId, at: new Date() },
          { id: `delivery-reply:${input.runId}` },
        );
      return result;
    } finally {
      await channelStore.signalBusy(input.threadId, false, input.runId);
    }
  },
  audit: (event) =>
    recordAuditEvent(bootAuditStore, {
      actorUserId: event.ownerUserId,
      initiator: PERSON_INITIATOR,
      eventType:
        event.kind === "inbound"
          ? "delivery.received"
          : event.kind === "sms_opt_out"
            ? "delivery.opted_out"
            : event.state === "failed"
              ? "delivery.failed"
              : "delivery.sent",
      targetType: "channel",
      targetId: event.channelId,
      payload: { deliveryId: event.id, kind: event.kind, state: event.state },
    }),
});
deliveryNotifications = (scope, input) => deliveryRouter.notify(scope, input);

/*
 * Started work: an item a check-in raised, started by the person, runs as a task in a conversation
 * of its own with the item's Bot, as the person's own turn through the approval continuation runner,
 * so every send or change meets the approval gate. See tasks/runner.ts.
 */
const taskStore = createTaskStore(database);
const taskRunner = createTaskRunner({
  database,
  store: taskStore,
  channels: channelStore,
  actorFor,
  queue: createWorkQueue(database),
  owner: workOwner("tasks"),
  scopeFor: deliveryScopeFor,
  runTask: createTaskTurn({
    channels: channelStore,
    actorFor,
    runTurn: approvalContinuationRunner,
    onTurnFinished: async ({ scope, replyText }) => {
      await boardStore.recordAgentTurn(
        scope.ownerUserId,
        scope.channelId,
        scope.agentId,
        replyText,
      );
    },
    onTurnFailed: async ({ scope, reason }) => {
      await boardStore.recordAgentFailure(
        scope.ownerUserId,
        scope.channelId,
        scope.agentId,
        reason,
      );
    },
  }),
});
// The backstop for a task's turn a crash or a restart left behind; Start runs one at once.
/*
 * The Backlog beside the task board, and the one way a card becomes a task. Starting writes the
 * conversation, the task row and the card's own link in one transaction; the turn is queued after
 * it commits, and the task sweep is the backstop for a queue that was down.
 */
const boardStore = createBoardStore(database, taskStore, {
  readThreadMessages: (input) => routineIntelligence.getThreadMessages(input),
  queueFollowUp: taskRunner.queueFollowUp,
  blobStore: filesBlobStore,
});
const boardStart = createBoardStart({
  database,
  board: boardStore,
  channels: channelStore,
  tasks: taskStore,
  actorFor,
  queueTurn: taskRunner.queueStarted,
  agentVisible: async (ownerUserId, agentId) =>
    Boolean(await agentProfileStore.get(await actorFor(ownerUserId), agentId)),
});
/** Cards follow their tasks: started → doing, ready → review, resolved → done, reopened → review. */
repeatAfterEach(async () => {
  await boardStore.syncAll().catch(() => undefined);
}, 60_000);

/**
 * Event-driven automations engine (#684): Postgres-persisted, idempotent per event/action,
 * subscribed to Turno's 7 internal events, and wired into both `/api/automations` and Collaborative Boards.
 */
const automationEngine = createAutomationEngine({
  database,
  canAccessProject: async (userId, projectId) => {
    const [project] = await database
      .select({ id: projects.id, ownerUserId: projects.ownerUserId })
      .from(projects)
      .where(eq(projects.id, projectId))
      .limit(1);
    if (!project) return false;
    if (project.ownerUserId === userId) return true;
    const actor = await actorFor(userId).catch(() => null);
    if (actor?.role === "admin") return true;
    const [member] = await database
      .select({ userId: projectMembers.userId })
      .from(projectMembers)
      .where(
        and(
          eq(projectMembers.projectId, projectId),
          eq(projectMembers.userId, userId),
        ),
      )
      .limit(1);
    return Boolean(member);
  },
  refreshCoalesceMs: 1_500,
  listProjectTasks: listProjectTasksForPages,
  moveOrAssignTask: async ({
    taskId,
    toStatus,
    assigneeId,
    projectId,
    actorId,
  }) => {
    if (!taskId) throw new Error("Tarefa não encontrada.");
    const [existingTask] = await database
      .select({ id: boardItems.id, projectId: boardItems.projectId })
      .from(boardItems)
      .where(eq(boardItems.id, taskId))
      .limit(1);
    if (!existingTask) throw new Error("Tarefa não encontrada.");
    if (projectId && existingTask.projectId !== projectId) {
      throw new Error("Tarefa não pertence ao projeto da automação.");
    }
    if (actorId && existingTask.projectId) {
      const [proj] = await database
        .select({ ownerUserId: projects.ownerUserId })
        .from(projects)
        .where(eq(projects.id, existingTask.projectId))
        .limit(1);
      const isOwner = proj?.ownerUserId === actorId;
      const actor = isOwner ? null : await actorFor(actorId).catch(() => null);
      const isAdmin = actor?.role === "admin";
      const [member] =
        isOwner || isAdmin
          ? [{ userId: actorId }]
          : await database
              .select({ userId: projectMembers.userId })
              .from(projectMembers)
              .where(
                and(
                  eq(projectMembers.projectId, existingTask.projectId),
                  eq(projectMembers.userId, actorId),
                ),
              )
              .limit(1);
      if (!isOwner && !isAdmin && !member) {
        throw new Error("Sem acesso ao projeto da tarefa.");
      }
    }
    // The automation's status is free text; a card only takes one of the board's own columns.
    const status =
      toStatus && (STATUSES as readonly string[]).includes(toStatus)
        ? (toStatus as (typeof STATUSES)[number])
        : undefined;
    if (!status && assigneeId === undefined) return;
    await database
      .update(boardItems)
      .set({
        ...(status ? { status } : {}),
        ...(assigneeId !== undefined ? { assigneeId } : {}),
        updatedAt: new Date(),
      })
      .where(
        projectId
          ? and(eq(boardItems.id, taskId), eq(boardItems.projectId, projectId))
          : eq(boardItems.id, taskId),
      );
  },
  notifyPerson: async ({ userId, message, eventId }) => {
    const actor = await actorFor(userId);
    const { channels } = await channelStore.list(actor, { limit: 1 });
    const target = channels[0];
    const targetAgentId = target?.agentIds[0];
    if (!target || !targetAgentId) {
      throw new Error("Nenhum canal disponível para notificar esta pessoa.");
    }
    await deliveryNotifications(
      {
        ownerUserId: userId,
        channelId: target.id,
        agentId: targetAgentId,
        threadId: target.threadId,
      },
      {
        id: `automation:${eventId}:${userId}`,
        text: message,
        kind: "reply",
      },
    );
  },
  readPage: async (pageId, opts) => {
    const actor = opts?.actorId
      ? await actorFor(opts.actorId)
      : ({ id: "automation-system", role: "admin" } as const);
    const detail = await pageStore.getPage(actor, pageId).catch(() => null);
    if (!detail) return null;
    if (opts?.projectId && detail.projectId !== opts.projectId) return null;
    return {
      version: detail.currentVersion,
      document: detail.document,
      projectId: detail.projectId,
    };
  },
  savePageVersion: async (pageId, document, meta) => {
    const actor = meta.actorId
      ? await actorFor(meta.actorId)
      : ({ id: "automation-system", role: "admin" } as const);
    const current = await pageStore.getPage(actor, pageId);
    if (meta.projectId && current.projectId !== meta.projectId) {
      throw new Error("Página não pertence ao projeto da automação.");
    }
    const saved = await pageStore.updateDocument({
      pageId,
      expectedVersion: current.currentVersion,
      document,
      authorKind: "routine",
      authorId: "automation",
      source: meta.source,
      reason: meta.reason,
      actor,
    });
    return saved.version.version;
  },
  askAgent: async ({ agentId, instruction, event, actorId, automationId }) => {
    const ownerUserId =
      actorId ??
      (typeof event.payload?.triggeredBy === "string"
        ? event.payload.triggeredBy
        : "system");
    const runId = crypto.randomUUID();
    const threadId = `automation:${automationId ?? event.id}:${runId}`;
    const result = await approvalContinuationRunner({
      ownerUserId,
      routineId: `automation:${automationId ?? event.id}`,
      runId,
      agentId,
      threadId,
      instruction,
      userMessage: {
        id: `automation:${event.id}:${runId}`,
        role: "user",
        content: instruction,
      },
      initiator: {
        kind: "routine",
        id: `automation:${automationId ?? event.id}`,
      },
    });
    return {
      summary: result.replyText ?? "Agente executado.",
      tokensUsed: 0,
      costUsd: 0,
    };
  },
  callWebhook: async ({ url, headers, payload }) => {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      throw new Error("Invalid webhook protocol");
    }
    const response = await fetch(parsed.toString(), {
      method: "POST",
      headers: { "content-type": "application/json", ...(headers ?? {}) },
      body: JSON.stringify(payload),
    });
    if (!response.ok) {
      throw new Error(`Webhook returned HTTP ${response.status}`);
    }
  },
});

subscribeInternalAutomationEvents(async (event) => {
  await automationEngine.dispatchEvent(event);
});

const EXTERNAL_TRIGGER_MATCHERS: ReadonlyArray<[string, string]> = [
  ["github", "github"],
  ["gmail", "email"],
  ["email", "email"],
  ["mail", "email"],
  ["slack", "slack"],
  ["linear", "linear"],
  ["sentry", "sentry"],
  ["pagerduty", "pagerduty"],
];

async function connectedExternalTriggersFor(
  actorId: string,
): Promise<Set<string>> {
  const connected = new Set<string>(["webhook"]);
  const [direct, brokered] = await Promise.all([
    pluginStore.connectionsFor(actorId).catch(() => []),
    pluginStore.brokeredConnectionsFor(actorId).catch(() => []),
  ]);
  for (const conn of [...direct, ...brokered]) {
    const id = String(conn.serverId ?? "").toLowerCase();
    for (const [needle, triggerType] of EXTERNAL_TRIGGER_MATCHERS) {
      if (id.includes(needle)) connected.add(triggerType);
    }
  }
  return connected;
}
const taskSweep = repeatAfterEach(async () => {
  try {
    await taskRunner.sweep();
  } catch (error) {
    console.error(
      JSON.stringify({
        type: "task-sweep-error",
        error: error instanceof Error ? error.name : "UnknownError",
        timestamp: new Date().toISOString(),
      }),
    );
  }
}, 60_000);

/*
 * Check-ins: a Bot reading its owner's apps quietly in the background, restricted to reads by its
 * initiator (see proactive/restriction.ts), through the same headless turn runner and work queue as
 * routines. What one raises is listed in the app at once and reaches the person in a ping, at most
 * one an hour, folding every Bot's items (proactive/ping.ts). Started items run as tasks (above).
 */
const proactiveEngine = createProactiveEngine({
  store: proactiveStore,
  // A check-in forms memories only where there is memory.
  ...(editionHasMemory(config.edition) ? { memory: personalMemoryStore } : {}),
  queue: createWorkQueue(database),
  owner: workOwner("proactive"),
  runTurn: createGuardedTurnRunner({
    prepareRunInput: prepareProductRunInput,
    onKnownStop: productTelemetry.stopKnown,
    admission: serverTurnAdmission,
    intelligence: routineIntelligence,
    runner: routineAgentRunner,
    buildAgentFor,
    // Only the run's own tools and refusals: no computer, no components.
    toolsForTurn: (input) => proactiveEngine.toolsForTurn(input),
    learningContainerForThread: (input) =>
      copilotRuntime.learning?.containerForThread(input) ??
      Promise.resolve(undefined),
  }),
  resolveScope: deliveryScopeFor,
  // The organization's Check-ins switch and per-Bot daily cap, read fresh on every check.
  admin: proactiveAdmin,
  // A ping: push once to each phone, one message per chat platform, the app list at once.
  attention: deliveryRouter,
  tasks: taskRunner,
  /*
   * Nothing the person connected that this Bot can read means a check-in could find nothing: it
   * never reaches the model. Otherwise these are the apps its instruction names, and every other
   * tool the Bot holds is answered with a refusal if the model calls it anyway.
   */
  ...checkInToolsFor(
    (ownerUserId) => loadToolsForActor(ownerUserId),
    checkInScope,
  ),
  catalogue: pluginStore,
  mintThreadId: () => threadIdentity.mint(),
});
const proactiveSweep = repeatAfterEach(async () => {
  try {
    await proactiveEngine.sweep();
  } catch (error) {
    console.error(
      JSON.stringify({
        type: "proactive-sweep-error",
        error: error instanceof Error ? error.name : "UnknownError",
        timestamp: new Date().toISOString(),
      }),
    );
  }
}, 60_000);
/*
 * Follow-ups a Bot scheduled for itself: one headless turn each, through the same turn runner as a
 * routine, into the person's conversation with that Bot. See agents/wake-up.ts.
 */
const wakeUpQueue = createWorkQueue(database);
const wakeUpRunner = createWakeUpRunner({
  queue: wakeUpQueue,
  store: wakeUpStore,
  owner: workOwner("wake-up"),
  actorFor,
  channels: channelStore,
  runTurn: createGuardedTurnRunner({
    prepareRunInput: prepareProductRunInput,
    onKnownStop: productTelemetry.stopKnown,
    admission: serverTurnAdmission,
    intelligence: routineIntelligence,
    runner: routineAgentRunner,
    components: componentCatalog,
    buildAgentFor,
    toolsForTurn: async ({
      ownerUserId,
      agentId,
      initiator,
      threadId,
      runId,
    }) =>
      approvalComputerTools(ownerUserId, agentId, initiator, threadId, runId),
    onRunEnd: endHeadlessTurn,
    learningContainerForThread: (input) =>
      copilotRuntime.learning?.containerForThread(input) ??
      Promise.resolve(undefined),
  }),
  notify: (scope, input) => deliveryNotifications(scope, input),
});
const wakeUpSweep = repeatAfterEach(async () => {
  try {
    const report = await wakeUpRunner.sweep();
    if (report.ran.length || report.skipped.length)
      console.info(JSON.stringify({ type: "bot-follow-up", ...report }));
  } catch (error) {
    console.error(
      JSON.stringify({
        type: "bot-follow-up-error",
        error: error instanceof Error ? error.message : String(error),
        timestamp: new Date().toISOString(),
      }),
    );
  }
}, 5_000);
const wakeUpReaper = repeatAfterEach(async () => {
  await wakeUpRunner.reap().catch(() => 0);
}, 60 * 60_000);
const deliveryRunners = createDeliveryRunners({
  store: deliveryStore,
  accounts: deliveryAccounts,
  inbound: deliveryInbound,
});
deliveryRunners.start();
const deliverySweeps = DELIVERY_WORK_KINDS.map((kind) =>
  repeatAfterEach(async () => {
    try {
      await deliveryRouter.sweep(kind);
    } catch (error) {
      console.error(
        JSON.stringify({
          type: "delivery-worker-error",
          kind,
          errorType: error instanceof Error ? error.name : "UnknownError",
        }),
      );
    }
  }, 2_000),
);

const personResponseOwner = workOwner("person-response");
const groupSweep = repeatAfterEach(async () => {
  try {
    while (await groupConversations.sweep()) {}
  } catch (error) {
    console.error(
      JSON.stringify({
        type: "group-sweep-error",
        error: error instanceof Error ? error.message : String(error),
        timestamp: new Date().toISOString(),
      }),
    );
  }
}, 10_000);
/*
 * A submitted group turn is already a `pg_notify` from the queue. Waking the sweep here keeps the
 * first Bot starting at once while the 10-second interval remains the fallback for a missed
 * notification; claiming every second cost more CPU than the turn it was waiting for.
 */
const groupWake = await startWorkOfferedListener(config.databaseUrl, (kind) => {
  if (kind === GROUP_TURN_KIND) groupSweep.kick();
}).catch((error: unknown) => {
  console.warn(
    JSON.stringify({
      type: "group-wake-listener-failed",
      error: error instanceof Error ? error.message : String(error),
    }),
  );
  return undefined;
});

const personResponseSweep = repeatAfterEach(
  createPersonResponseTick({
    approvalQueue,
    personResponseOwner,
    authoriseQuestion,
    approvalContinuationRunner,
    responsibilityStore,
    responsibilityAnswerTurn,
    sourceForCoordinationRun,
    channelStore,
    actorFor,
    resolveExternalOrigin: async (question) => {
      const [binding] = await database
        .select({ transport: deliveryBindings.transport })
        .from(deliveryBindings)
        .where(
          and(
            eq(deliveryBindings.ownerUserId, question.actorId),
            eq(deliveryBindings.threadId, question.threadId),
            eq(deliveryBindings.audience, "external"),
          ),
        )
        .limit(1);
      if (!binding) return null;
      return { origin: "external", channel: binding.transport };
    },
    // Assigned further down, once delivery is wired.
    notify: (scope, input) => deliveryNotifications(scope, input),
  }),
  2_000,
);

/**
 * Delivering hops, on every replica.
 *
 * A loop rather than a schedule, because a hop is somebody waiting for an answer rather than
 * housekeeping: the culler's minute-granularity CronJob would be an unexplainable pause in a
 * conversation. Every replica sweeps, and the queue decides which of them gets which hop, so adding a
 * replica adds delivery capacity rather than contention.
 *
 * Only where the capability is switched on. A deployment with a depth cap of zero never has a hop to
 * deliver, and a loop polling for work that cannot exist is a query a second for nothing.
 */
/*
 * Both zeros switch the capability off, so both have to stop the loop.
 *
 * Gated on the depth alone, a deployment that set the fan-out cap to zero still swept every two
 * seconds for hops that can never be offered: roughly forty thousand claim transactions per replica
 * per day, for a feature it had turned off.
 */
/**
 * The queue's own wake-up, when handing work between Bots is switched on at all.
 *
 * Held at module scope so the shutdown below can give its connection back. Undefined on a
 * deployment with the capability off, which is a deployment that never started one.
 */
let workOfferedListener: WorkOfferedListener | undefined;

if (config.handoff.maxDepth > 0 && config.handoff.maxPerRun > 0) {
  workOfferedListener = await startHandoffDelivery({
    productTelemetry,
    config,
    database,
    bootAuditStore,
    actorFor,
    copilotRuntime,
    threadIdentity,
    groupConversations,
    channelStore,
    runner: routineAgentRunner as never,
    modelNoticeForThread: (threadId) => modelChoices.noticeForThread(threadId),
    locale: deliveryLocale,
  });
}

/*
 * And dropping the hops that are over, whether or not the capability is switched on.
 *
 * OUTSIDE THE GATE ABOVE, deliberately. A deployment that switches handing work off still has
 * whatever it made while it was on, and rows that stop being reaped are rows that stay at the head
 * of the queue: switched back on a month later, the first thing that happens is a month-old question
 * being delivered to somebody who has long since stopped waiting. Reaping is housekeeping about the
 * past rather than part of the feature.
 *
 * Every replica reaps; the statement is a delete by age, so two doing it is the same as one doing it.
 * Its own loop rather than a phase of the sweep, so an hour of failing to reap never delays an answer.
 */
const reaper = createHandoffRunner({
  queue: createWorkQueue(database),
  owner: workOwner("reaper"),
  sign: () => "",
  auditStore: bootAuditStore,
  // Never called: `reap` deletes rows by age and claims nothing.
  delivery: {
    deliver: async () => {
      throw new Error("the reaper does not deliver hops");
    },
  },
});
repeatAfterEach(
  async () => {
    try {
      const purged = await reaper.reap();
      if (purged > 0) {
        console.info(JSON.stringify({ type: "bot-handoff-reaped", purged }));
      }
    } catch (error) {
      console.warn(
        "[handoff] hops that are over could not be dropped:",
        error instanceof Error ? error.message : error,
      );
    }
  },
  60 * 60 * 1_000,
);

/*
 * Naming conversations, in the API process rather than `worker/`, which the single-image container
 * does not run. Its own loop, so a slow model never delays a hop.
 */
const channelSummaries = {
  database,
  queue: createWorkQueue(database),
  // Not `routineIntelligence`: this sweep runs on every replica and often asks about a conversation
  // before its first run has created the thread, and the base client printed that ordinary 404 as
  // `Intelligence platform request failed` on whichever replica claimed it.
  transcript: createIntelligenceClient(config.runtime.intelligence),
  title: createChannelTitler({
    provider: runtimeModel.provider,
    model: runtimeModel.defaultModel,
    ...(runtimeModel.plan ? { plan: runtimeModel.plan } : {}),
    resolveApiKey: resolveRuntimeModelApiKey,
    ...connectedModels,
  }),
  owner: workOwner("summariser"),
  redactText: (input: {
    ownerUserId: string;
    agentId: string | null;
    text: string;
  }) => secretRedaction.redactText(input),
};
repeatAfterEach(async () => {
  try {
    await offerChannelsAwaitingSummary(channelSummaries);
    const report = await summariseClaimedChannels(channelSummaries);
    if (report.written.length > 0) {
      console.info(
        JSON.stringify({ type: "channel-summaries", written: report.written }),
      );
    }
    // Same pass: one statement, deletes by age, and two replicas running it changes nothing.
    await forgetSettledSummaries(channelSummaries);
  } catch (error) {
    // Never fatal, and never loud enough to drown the log: a deployment with no model configured
    // reaches this on every pass, and it has not gone wrong, it simply has no titles.
    console.warn(
      "[channels] conversations could not be named:",
      error instanceof Error ? error.message : error,
    );
  }
}, 10_000);

/*
 * Enterprise controls (server/src/admin): capability switches, SSO-required, SCIM offboarding,
 * computer termination, network policy push, Action Recording, the model allowlist and the
 * OpenTelemetry/SIEM export of the audit trail. Installed before the app so the computer boundary,
 * the HTTP gate and the guarded stores below all see it from the first request.
 */
await installEnterpriseControls({
  groupScopesAllowed: companyFeaturesAllowed,
  database,
  databaseUrl: config.databaseUrl,
  auditStore: bootAuditStore,
  personBrowserPolicy,
  // While a person records in a Bot's browser, the Recorder there reaches OpenBot and the gateway; the Bot does not.
  duringRecording: botBrowserNetwork({
    connections: recorderExtension.connections,
    openbotUrls: [config.publicUrl, config.appUrl],
    gatewayUrl: config.runtime.intelligence.gatewayWsUrl,
  }),
  ...(computerProvider ? { provider: computerProvider } : {}),
  ...(config.computer?.token ? { computerToken: config.computer.token } : {}),
  ...(config.webBotAuth ? { webBotAuth: config.webBotAuth } : {}),
  builtInModel: `${runtimeModel.provider}/${runtimeModel.defaultModel}`,
  budgetRefusal: async (actorId, agentId, runId) => {
    if (runtimeModel.plan) return null;
    const personal = await personalModelSettings.read(actorId);
    return usageStore.budgetRefusal(
      agentId,
      personal ? "person_key" : "company_key",
      runId,
    );
  },
  // The run gate records and judges the model a built-in run will use: the person's pick, or the
  // default the catalogue chose. An account model is named by its VENDOR, the allowlist's key.
  pickedModel: async (actorId, threadId) => {
    const pick = await modelChoices.forRun(actorId, threadId);
    return {
      model: pick.model,
      ...(pick.vendor ? { provider: pick.vendor } : {}),
    };
  },
  people: peopleStore,
  initialAdminEmails: config.auth?.initialAdminEmails ?? [],
  recorders: {
    holders: () => recorderExtension.connections.holders(),
    signOut: signOutRecorders,
  },
});
guardDeliveryStore(
  deliveryStore,
  bootAuditStore,
  (message) => new DeliveryRefusedError(message),
);
guardHostAccess(
  hostAccessBroker,
  (message) => new HostAccessRefusedError(message),
);
auditRoutineStore(routineStore, bootAuditStore);

// Asked only whether this deployment pays for Intelligence, for the self-host banner. Its own client
// rather than the runtime's, the same as the thread reader: the constructor opens nothing.
const selfHostBannerIntelligence = createIntelligenceClient(
  config.runtime.intelligence,
);
// The setup checklist turns a failed entitlement read into "unreachable"; the local stand-in has no
// entitlement to read, so hand it the failure instead of letting it become a 500.
const entitlementAnswer = config.runtime.intelligence.local
  ? async () => null
  : () => selfHostBannerIntelligence.getRuntimeEntitlements();

// Said once, at boot, whether Intelligence will let this deployment use what it is licensed for. A
// self-hosted Intelligence without a licence refuses memory quietly; this is the line that says why.
// On a first install, an Intelligence installed beside this server is still running its migrations
// when this first asks, so the check waits that out before it says anything (intelligence-startup.ts).
if (!config.runtime.intelligence.local) {
  void reportIntelligenceEntitlement({
    entitlements: () => selfHostBannerIntelligence.getRuntimeEntitlements(),
  });
}

const githubWebApp =
  config.githubApp?.clientSecret && config.publicUrl
    ? {
        app: config.githubApp,
        secret: config.githubApp.clientSecret,
        publicUrl: config.publicUrl,
      }
    : undefined;
const identityGithubCallback = githubWebApp
  ? githubCallbackRoutes({
      clientId: githubWebApp.app.clientId,
      clientSecret: githubWebApp.secret,
      publicUrl: githubWebApp.publicUrl,
      appUrl: config.appUrl,
      encryptionKey: config.keyEncryptionKey,
      personIsActive: async (userId) => {
        const person = await peopleStore.find(userId);
        return person !== undefined && !person.revoked;
      },
      credentials: credentialStore,
      identity: identityStore,
      auditStore: bootAuditStore,
    })
  : undefined;

/**
 * The device-flow router (#571), built here where the credential store and the sealing key live.
 * Mounted by `createApp` only when the app is a device-flow app, behind requireUser.
 */
const identityGithubDevice = config.githubApp?.deviceFlow
  ? githubDeviceRoutes({
      clientId: config.githubApp.clientId,
      encryptionKey: config.keyEncryptionKey,
      credentials: credentialStore,
      identity: identityStore,
      auditStore: bootAuditStore,
    })
  : undefined;

/** One store for the model accounts: the account routes, the usage screens and the proxy's ledger. */
const modelAccountStore = createModelAccountStore(database);
/**
 * Where the account vault lives.
 *
 * THE HOME DIRECTORY IS NOT A VOLUME. In a container `~` is `/home/openbot`, and no compose mounts
 * it, so a restart forgot every connected plan while the database still said "ok". `/opt/data` is
 * the one directory the deployments already keep (the Hermes home: the desktop's compose and the
 * VPS both mount it), so an image that has it uses `/opt/data/model-accounts` by default. A
 * developer running the server outside a container keeps the old per-database home, and an
 * operator can still name the directory with `HERMES_MODEL_ACCOUNTS_HOME`.
 */
/** One pool for the account routes, the proxies and the usage screens. */
const modelAccountsPool = createModelAccountsPool({
  root: modelAccountsRoot({
    named: process.env.HERMES_MODEL_ACCOUNTS_HOME,
    home: homedir(),
    databaseUrl: config.databaseUrl,
    dataDirectory: "/opt/data",
  }),
  ...modelAccountsHermesFromEnv(process.env, homedir()),
  script: `${import.meta.dir}/../scripts/hermes-model-accounts.py`,
  loginScript: `${import.meta.dir}/../scripts/hermes-model-login.py`,
  usageScript: `${import.meta.dir}/../scripts/hermes-account-usage.py`,
});
/**
 * The provider catalogue, one per process (#415). The helper behind it is a subprocess reading a
 * version-fixed table, so caching it is not an approximation — it is the same answer. Shared by the
 * person's routes and the admin's, which ask the same pool the same question.
 */
const providerCatalogue = createProviderCatalogue(modelAccountsPool);

/**
 * One proxy per owner (and one for the company), started when a Bot needs it. The supervisor keeps
 * a scope up while it has an active run, and stops it after 15 minutes with neither a request nor a
 * run; the Python idle of 24 h is only the safety net if the supervisor itself disappears. The
 * fixed port is what lets it come back without invalidating the Bot's rendered profile.
 */
const PROXY_IDLE_MS = 15 * 60_000;
const profileProxies = createProfileProxySupervisor({
  ...modelAccountsHermesFromEnv(process.env, homedir()),
  script: `${import.meta.dir}/../scripts/hermes-profile-proxy.py`,
  spawn: spawnProfileProxy,
  idleSeconds: 24 * 60 * 60,
  idleMs: PROXY_IDLE_MS,
});
/**
 * The knowledge base's embeddings ride the same per-profile proxy as chat: the account's key stays
 * in Hermes, and the cost row names the base, not a Bot.
 */
/**
 * The models of each connected account, listed through the account's profile proxy. The listing is
 * cached and refreshed in the background; the installation catalogue supplies the capability data.
 */
const accountCatalogue = createAccountModelCatalogue({
  store: modelAccountStore,
  companyAllowed: companyAccountsAllowed,
  pool: modelAccountsPool,
  proxyFor: async (scope) => {
    if (scope.kind === "company" && !(await companyAccountsAllowed()))
      throw new Error("workspace_mode_company_required");
    const home = await modelAccountsPool.homeFor(scope);
    const key = scope.kind === "company" ? "company" : `person:${scope.userId}`;
    const handle = await profileProxies.ensure(key, home);
    return {
      token: handle.token,
      baseUrlFor: (provider: string) => handle.baseUrlFor(provider),
    };
  },
  capabilitiesFor: (vendor, id) => modelCatalogue.capabilityFor(vendor, id),
});
accountCatalogue.start();
const deploymentDefault = async () => {
  const stored = await deploymentModelSettings.read().catch(() => null);
  return stored
    ? {
        provider: stored.provider,
        model: stored.model,
        accountBacked: stored.accountBacked,
      }
    : null;
};
/**
 * How long a person's model catalogue answers from memory before asking the accounts again (#394).
 *
 * The pool spawns one Hermes per provider on a `list`, and a save looked at the same listing the
 * picker had just drawn. Thirty seconds keeps a model an account stopped serving from being
 * offered for long, and the run still asks at pick time; the screen refreshes it in the background
 * meanwhile.
 */
const MODEL_CATALOGUE_CACHE_MS = 30_000;

/*
 * ONE CATALOGUE PER PERSON, KEPT (#394). The factory used to be called on every read, so the
 * stale-while-revalidate cache inside it was born empty each time and every model change paid for
 * the pool again. It is created once per actor and reused; the cache in it expires on its own.
 */
/*
 * The catalogues held per person (#394), and the way an account change forgets one (#456). The rule
 * and its reasons are in `model-accounts/actor-catalogues.ts`.
 */
const actorCatalogues =
  createActorCatalogueHolding<ReturnType<typeof createActorModelCatalogue>>();
const forgetActorCatalogue = (actorId: string) => {
  // The Claude plan rows are cached apart from the catalogue (#559): a plan connected or removed
  // must not wait the cache's minute to appear.
  claudePlanCache.delete(actorId);
  antigravityPlanCache.delete(actorId);
  actorCatalogues.forget(actorId);
};
catalogueForActor = (actor) =>
  actorCatalogues.get(actor.id, () =>
    createActorModelCatalogue({
      base: modelCatalogue,
      accounts: accountCatalogue,
      actorId: actor.id,
      deploymentDefault,
      locale: deliveryLocale,
      // The same answer the run gets: a deployment key or plan, resolved as `resolveDeploymentModelKey`.
      installationCanRun: async () =>
        Boolean(runtimeModel.plan) ||
        Boolean(await resolveDeploymentModelKey().catch(() => null)),
      agentOnlyModels: async () => [
        ...(await claudePlanModels(actor.id)),
        ...(await antigravityPlanModels(actor.id)),
      ],
      // A save validates against a reading this recent instead of asking the pool (#394): the pool
      // spawns a process per provider, and the person was waiting on it.
      cacheMs: MODEL_CATALOGUE_CACHE_MS,
    }),
  );
/**
 * The company catalogue the admin writes the default from: the installation plus the company's
 * accounts, never a personal account. `/api/models/available` answers the same list for an admin.
 */
const adminModelCatalogue = createActorModelCatalogue({
  base: modelCatalogue,
  accounts: accountCatalogue,
  actorId: "admin",
  deploymentDefault,
  locale: deliveryLocale,
});

const knowledgeEmbeddings = createKnowledgeEmbeddings({
  accountsFor: async (scope) =>
    scope.kind === "company" && !(await companyAccountsAllowed())
      ? []
      : modelAccountStore.list(scope),
  proxyFor: async (scope) => {
    if (scope.kind === "company" && !(await companyAccountsAllowed()))
      throw new Error("workspace_mode_company_required");
    const home = await modelAccountsPool.homeFor(scope);
    const key = scope.kind === "company" ? "company" : `person:${scope.userId}`;
    const handle = await profileProxies.ensure(key, home);
    return {
      token: handle.token,
      baseUrlFor: (provider: string) => handle.baseUrlFor(provider),
    };
  },
  recordUsage: async (usage) => {
    const [price, fx] = await Promise.all([
      priceStore.latest(usage.provider, usage.model),
      fxStore.latest(),
    ]);
    const cost =
      price === null
        ? null
        : costMicroUsd(price, {
            inputTokens: usage.inputTokens,
            outputTokens: 0,
            cacheReadTokens: null,
            cacheWriteTokens: null,
          });
    await usageStore.record({
      userId: usage.base.ownerType === "person" ? usage.base.ownerUserId : null,
      agentId: `knowledge:${usage.base.id}`,
      fxE4: fx?.brlPerUsdE4 ?? null,
      fxDay: fx?.day ?? null,
      entries: [
        {
          provider: usage.provider,
          model: usage.model,
          source:
            usage.base.ownerType === "person" ? "person_key" : "company_key",
          inputTokens: usage.inputTokens,
          outputTokens: 0,
          costMicroUsd: cost,
          priceId: price?.id ?? null,
          priced: cost !== null,
          outcome: "ok",
          accountId: usage.accountId,
          accountLabel: usage.accountLabel,
        },
      ],
    });
  },
});

const knowledgeServices = createKnowledgeServices({
  database,
  storageDir: knowledgeDirFromEnv(process.env, config.databaseUrl, homedir()),
  embeddings: knowledgeEmbeddings,
  audit: bootAuditStore,
});
const knowledgeQueue = createWorkQueue(database);
const knowledgeDrive = createDriveKnowledgeImport({
  store: knowledgeServices.store,
  storage: knowledgeServices.storage,
  queue: knowledgeQueue,
  ingestKind: KNOWLEDGE_INGEST_KIND,
  tokenFor: async (userId) => {
    try {
      return await pluginStore.personTokenForApp("google-drive", userId);
    } catch {
      return null;
    }
  },
});
const knowledgeWorker = createKnowledgeWorker({
  queue: knowledgeQueue,
  store: knowledgeServices.store,
  ingestion: knowledgeServices.ingestion,
});
/** One document at a time; the queue's lease makes a second replica safe, not faster at parsing. */
repeatAfterEach(async () => {
  await knowledgeWorker.sweep().catch(() => undefined);
}, 5_000);

const modelAccountAudit = createAuditStore(database);
/** Which Bot goes through which proxy: its usage is then costed from that proxy's ledger. */
const proxiedBots = new Map<string, BotRoute>();
const botRouter = createBotRouter({
  store: modelAccountStore,
  companyAllowed: companyAccountsAllowed,
  proxyFor: async (scope, poolProvider, botId) => {
    if (scope.kind === "company" && !(await companyAccountsAllowed()))
      throw new Error("workspace_mode_company_required");
    const home = await modelAccountsPool.homeFor(scope);
    const key = scope.kind === "company" ? "company" : `person:${scope.userId}`;
    const handle = await profileProxies.ensure(key, home);
    return {
      baseUrl: handle.baseUrlFor(poolProvider, botId),
      token: handle.token,
    };
  },
  audit: async ({ botId, ownerUserId, scope, reason }) => {
    await modelAccountAudit
      .insert({
        initiator: { kind: "deployment" },
        actorUserId: ownerUserId ?? undefined,
        eventType: "model.proxy_fallback",
        targetType: "agent",
        targetId: botId,
        payload: { reason, scope: scope.kind },
      })
      .catch(() => undefined);
  },
  // A proxy that restarted on another address: the profiles that point at it are provisioned again.
  onProxyMoved: (scope) => {
    void Promise.resolve()
      .then(() =>
        reprovisionBots?.(scope.kind === "company" ? "all" : scope.userId),
      )
      .catch(() => undefined);
  },
});
/**
 * Built-in runs that picked an account model, by run id, so the usage hook costs them from the
 * proxy ledger (with the account that answered) instead of the run's own token counts. Removed when
 * the run is costed or after half an hour, whichever comes first.
 */
const builtInRoutes = new Map<string, RunRoute>();
/** A run's lease on its scope's proxy, released when the run's stream ends. */
const builtInLeases = new Map<string, () => void>();
async function routeForAccount(
  actorId: string,
  account: AccountRoute,
  botId: string,
  runId: string,
): Promise<RunRoute | null> {
  const scopes: Scope[] = [{ kind: "person", userId: actorId }];
  if (await companyAccountsAllowed()) scopes.push({ kind: "company" });
  for (const scope of scopes) {
    const rows = await modelAccountStore
      .list(scope)
      .catch(() => [] as Awaited<ReturnType<typeof modelAccountStore.list>>);
    const row = rows.find(
      (item) =>
        item.id === account.accountId && item.provider === account.poolProvider,
    );
    if (!row) continue;
    const api = proxyApiFor(row.provider);
    if (!api) return null;
    try {
      const home = await modelAccountsPool.homeFor(scope);
      const key =
        scope.kind === "company" ? "company" : `person:${scope.userId}`;
      const handle = await profileProxies.ensure(key, home);
      /*
       * THE PICKED ACCOUNT IS NAMED ON THE ROUTE (#381 R03). Left out, the call went to the
       * unpinned route and the pool chose whichever credential it liked: the one account the person
       * picked was never the one asked, so a refusal about ITS plan came back as somebody else's
       * "no account available".
       */
      const raw = handle.baseUrlFor(row.provider, botId, row.poolEntryId);
      // Anthropic's SDK appends /messages to the base, and the proxy route is /v1/messages.
      const baseUrl =
        api === "messages" && !/\/v1$/.test(raw) ? `${raw}/v1` : raw;
      const route: RunRoute = {
        accountId: row.id,
        poolProvider: row.provider,
        via: row.kind === "subscription" ? "subscription" : "key",
        ownerScope: scope,
        baseUrl,
        apiKey: handle.token,
        api,
      };
      builtInRoutes.set(runId, route);
      const release = profileProxies.beginRun(key);
      builtInLeases.set(runId, release);
      const timer = setTimeout(() => {
        builtInRoutes.delete(runId);
        builtInLeases.get(runId)?.();
        builtInLeases.delete(runId);
      }, 30 * 60_000);
      timer.unref?.();
      return route;
    } catch {
      // The proxy did not come up: the run reports the visible proxy sentence instead of falling
      // back to the installation's credential.
      return null;
    }
  }
  return null;
}
/** Who the proxy's ledger names for the calls Turno makes for itself. */
const TURNO_SMALL_CALLS = "turno-interno";
/**
 * One quick model per connected account, with its proxy address, for Turno's own small calls. The
 * route names no agent's run, so it takes no lease: the proxy outlives a ten-second call.
 */
connectedModelsNow = async () => {
  const scope: Scope = { kind: "person", userId: DEV_ACTOR.id };
  const listing = await catalogueForActor?.({ id: DEV_ACTOR.id }).read();
  const quick = quickModelPerAccount(
    listing?.models ?? [],
    (provider) => proxyApiFor(provider) === "chat",
  );
  if (quick.length === 0) return [];
  const rows = await modelAccountStore.list(scope);
  const handle = await profileProxies.ensure(
    `person:${scope.userId}`,
    await modelAccountsPool.homeFor(scope),
  );
  const now = Date.now();
  return quick.flatMap(({ accountId, provider, model }) => {
    const row = rows.find((item) => item.id === accountId);
    if (!row || row.enabled === false) return [];
    if (quotaLimitReset(row.quotaSnapshot, now) !== null) return [];
    return [
      {
        accountId,
        // The proxy names an account only beside a caller; this one is Turno itself, not an agent.
        baseUrl: handle.baseUrlFor(
          provider,
          TURNO_SMALL_CALLS,
          row.poolEntryId,
        ),
        apiKey: handle.token,
        model,
      },
    ];
  });
};
/**
 * A Bot routed through a proxy whose proxy is down: the run is stopped with one sentence before it
 * starts, or ends with it if the proxy drops mid-run. Either way the proxy is started again.
 */
proxyRunGuard.current = createProxyRunGuard({
  routeOf: (botId) => proxiedBots.get(botId),
  allowed: async (scope) =>
    scope.kind !== "company" || companyAccountsAllowed(),
  healthy: async (scope) => {
    const port = profileProxies.portOf(
      scope.kind === "company" ? "company" : `person:${scope.userId}`,
    );
    if (port === undefined) return false;
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`, {
        signal: AbortSignal.timeout(2000),
      });
      return response.ok;
    } catch {
      return false;
    }
  },
  restart: async (scope) => {
    if (scope.kind === "company" && !(await companyAccountsAllowed()))
      throw new Error("workspace_mode_company_required");
    const home = await modelAccountsPool.homeFor(scope);
    const restarted = await profileProxies.restart(
      scope.kind === "company" ? "company" : `person:${scope.userId}`,
      home,
    );
    if (restarted.portChanged)
      await reprovisionBots?.(scope.kind === "company" ? "all" : scope.userId);
  },
  audit: async ({ botId, scope, phase, reason }) => {
    await modelAccountAudit
      .insert({
        initiator: { kind: "deployment" },
        actorUserId: scope.kind === "person" ? scope.userId : undefined,
        eventType: "model.proxy_run_failed",
        targetType: "agent",
        targetId: botId,
        payload: { phase, reason, scope: scope.kind },
      })
      .catch(() => undefined);
  },
  beginRun: (scope) =>
    profileProxies.beginRun(
      scope.kind === "company" ? "company" : `person:${scope.userId}`,
    ),
});
/**
 * The supervisor owns the idle clock now: one sweep a minute, and the proxy of a scope goes only
 * when it has no active run and no request for PROXY_IDLE_MS.
 */
const proxyIdleSweep = setInterval(() => {
  for (const scope of profileProxies.sweep())
    console.info(JSON.stringify({ type: "profile-proxy-idle-stopped", scope }));
}, 60_000);
proxyIdleSweep.unref?.();
// Profile routing needs the account store and supervisor above to exist before the first sync.
if (syncHermesProfiles) {
  await syncHermesProfiles().catch((error: unknown) =>
    console.error(
      JSON.stringify({
        type: "hermes-profiles-sync-failed",
        error: error instanceof Error ? error.message : String(error),
      }),
    ),
  );
}
let reconciledWorkspaceMode = await workspaceMode.get();
let workspaceReconcile: Promise<void> = Promise.resolve();
function reconcileWorkspaceMode(): Promise<void> {
  const next = workspaceReconcile
    .catch(() => undefined)
    .then(async () => {
      const mode = await workspaceMode.get();
      if (mode === "solo" && config.edition !== "personal")
        profileProxies.stop("company");
      await syncHermesProfiles?.();
      await enterpriseControls()?.refresh();
      reconciledWorkspaceMode = mode;
    });
  workspaceReconcile = next;
  return next;
}
repeatAfterEach(async () => {
  /*
   * The admin route reconciles this instance immediately through `onChanged`. This poll is only
   * for a change made by another replica, so it does not need to read the settings row every two
   * seconds: that read was building a query 30 times a minute for a value that almost never moves.
   */
  if ((await workspaceMode.get()) !== reconciledWorkspaceMode)
    await reconcileWorkspaceMode();
}, 30_000);
/*
 * THE MAC BRIDGE'S 3002 LISTENER (#302). Off unless the deployment configured it: no listener,
 * no table, no secret. When on, the bridge registers here for a per-run secret, and every request
 * it forwards is checked against an approved device row before any route runs.
 */
const remoteStore = config.remoteSurface
  ? createRemoteStore(config.databaseUrl)
  : undefined;
const remoteService =
  remoteStore && config.remoteSurface
    ? createRemoteSurfaceService({
        settings: config.remoteSurface,
        store: remoteStore,
        actorFor: async (userId) => {
          if (config.singleUser && userId === DEV_ACTOR.id)
            return {
              id: DEV_ACTOR.id,
              name: DEV_ACTOR.name ?? DEV_ACTOR.email,
              email: DEV_ACTOR.email,
              role: DEV_ACTOR.role,
            };
          const [person] = await database
            .select({ id: users.id, email: users.email, name: users.name })
            .from(users)
            .where(eq(users.id, userId))
            .limit(1);
          if (!person) return null;
          const roles = await roleRepository.rolesForUser(userId);
          const role = roles.includes("admin")
            ? ("admin" as const)
            : roles.includes("user")
              ? ("user" as const)
              : null;
          if (!role) return null;
          return {
            id: person.id,
            name: person.name ?? person.email,
            email: person.email,
            role,
          };
        },
      })
    : undefined;
if (remoteService) await remoteService.ready();

/*
 * #476: the account's second factor. The key is the same deployment secret Better Auth signs with,
 * so a backup copied without it cannot turn the sealed TOTP secret back into a working factor.
 * `localPresence` is absent on purpose: re-enrolling with a recovery code needs the
 * confirmation on the person's own computer (#425 etapa 2). The native key/sheet waits for the
 * Apple team decision; until then the route refuses, and a recovery code alone never re-enrolls.
 */
const twoFactor =
  betterAuth && config.auth?.secret
    ? createTwoFactor({
        database,
        key: config.auth.secret,
        issuer: "Turno",
        auditStore: bootAuditStore,
        reauth: {
          hasPassword: async (userId) => {
            const [row] = await database
              .select({ id: accounts.id })
              .from(accounts)
              .where(
                and(
                  eq(accounts.userId, userId),
                  eq(accounts.providerId, "credential"),
                ),
              )
              .limit(1);
            return Boolean(row);
          },
          verifyPassword: async ({ headers, password }) => {
            try {
              return (
                (
                  await betterAuth.api.verifyPassword({
                    body: { password },
                    headers,
                  })
                ).status === true
              );
            } catch {
              return false;
            }
          },
        },
        /*
         * TURNING THE FACTOR OFF NO LONGER TURNS REMOTE ACCESS OFF (28/11, CEO). The phone's second
         * factor is the approval on the computer, so the account's 2FA is optional and independent:
         * a person may keep using the phone with the factor off. The screen's own emergency switch
         * still calls `disableRemoteForPerson` from `DELETE /api/computers/phones/remote`.
         */
        notifier: {
          emailCode: async ({ to, code, locale }) => {
            await emailService.sendTemplate("security-code", {
              to,
              code,
              url: emailAppUrl,
              ...(locale === "pt-BR" || locale === "en" ? { locale } : {}),
            });
          },
          notice: async ({ to, event, locale }) => {
            await emailService.sendTemplate("security-notice", {
              to,
              event,
              url: emailAppUrl,
              ...(locale === "pt-BR" || locale === "en" ? { locale } : {}),
            });
          },
        },
      })
    : undefined;

const app = createApp(
  config,
  auth,
  roleRepository,
  createAuditReader(database),
  createCredentialAdminService(
    config.keyEncryptionKey,
    credentialStore,
    createAuditStore(database),
  ),
  createPackageStatusReader(database),
  // The runtime call: the model, per-actor agent loading, and the two identity
  // functions are how a run is attributed to a person.
  copilotRuntime.handler,
  // The only path to an acting call.
  computerGateway,
  policyStore,
  // Bots as durable objects, and the channels they run in.
  agentProfileStore,
  channelStore,
  channelEvents,
  // The same store the boot row uses, so a Bot's own refusal lands in the trail beside its actions.
  bootAuditStore,
  componentStore,
  // MCP servers and packaged skills. Judged by the same policy the computer actions are, read
  // fresh on every call for the same reason: a rule added a moment ago applies to the next call.
  pluginStore,
  // Components authored in the browser. Their governance is the component store's; this owns only
  // the source, which is the part a rebuild would otherwise have owned.
  sandboxedStore,
  // How a thread that has no channel is named, so the direct Bot chat is in the same namespace.
  threadIdentity,
  // Who has signed in, and what an administrator may do about them.
  peopleStore,
  // The enterprise identity providers registered here. Read as facts about the deployment rather
  // than through Better Auth's own listing, which answers per person. See identity-provider-store.ts.
  identityProviderStore,
  // Chooses the coworker for an untagged message, on the deployment's own model and key.
  intentRouter,
  // What a browsing turn's screen looked like when it finished, so the transcript can show it later.
  pageFrameStore,
  // What a due routine actually does: a turn, run as its owner, into the thread they will open.
  routineRunner,
  // A person's own standing instructions: the list, and a switch to stop one.
  routineStore,
  // Where each person is in first-run onboarding, read by /api/me and written by the wizard.
  createOnboardingStore(database),
  // The same store every run reads through `loadInstructionsForActor`, so the screen a person edits
  // and the prompt their coworker is built from can never be two different pieces of text.
  userInstructionsStore,
  // The same database every other store here is built from, so a channel's staged and sent files
  // live behind the same connection as the messages that reference them.
  database,
  // Native host-folder sessions are session-only: grants disappear with this server process and the
  // desktop worker must authenticate with a fresh token for this run.
  hostAccessBroker,
  process.env.OPENBOT_DESKTOP_HOST_TOKEN,
  async (input) => {
    const proactiveRefusal = await guardProactiveCallback(input, checkInScope);
    if (proactiveRefusal) return proactiveRefusal;
    const coordinated = await coordination.call(input);
    if (coordinated) return coordinated;
    const followUp = wakeUpTools({
      store: wakeUpStore,
      ownerUserId: input.actorId,
      agentId: input.botId,
      ...(input.initiator ? { initiator: input.initiator } : {}),
    }).find((candidate) => candidate.name === input.name);
    if (followUp) {
      const text = await followUp.execute(input.args);
      return { text, isError: text.startsWith(REFUSAL_MARKER) };
    }
    const { name, args, botId, actorId, initiator } = input;
    const memory = offeredMemoryTools(config.edition, {
      store: personalMemoryStore,
      ingestion: memoryIngestion,
      ownerUserId: actorId,
      agentId: botId,
      redactText: (text) =>
        secretRedaction.redactText({
          ownerUserId: actorId,
          agentId: botId,
          text,
        }),
    }).find((candidate) => candidate.name === name);
    if (memory) {
      const text = await memory.execute(args);
      return { text, isError: text.startsWith(REFUSAL_MARKER) };
    }
    if (!name.startsWith("host_")) return null;
    const tool = hostAccessTools({
      broker: hostAccessBroker,
      botId,
      actorId,
      auditStore: bootAuditStore,
      ...(initiator ? { initiator } : {}),
    }).find((candidate) => candidate.name === name);
    if (!tool) {
      return {
        text: `${REFUSAL_MARKER} That host tool is not available for this Bot right now.`,
        isError: true,
      };
    }
    const text = await tool.execute(args);
    return { text, isError: text.startsWith(REFUSAL_MARKER) };
  },
  // The app directory, behind the same client the plugin store and the transport already share.
  // Absent without a key, which leaves the routes reporting no broker rather than listing apps
  // nobody could connect.
  composio ?? undefined,
  process.env.OPENBOT_MODEL_OAUTH_FILE?.trim()
    ? createProviderOAuthProxy(process.env.OPENBOT_MODEL_OAUTH_FILE.trim())
    : undefined,
  userPreferencesStore,
  {
    store: createVoiceSessionStore(database, channelStore),
    summarize: createVoiceSummarizer({
      model: runtimeModel,
      resolveApiKey: resolveRuntimeModelApiKey,
    }),
    channels: channelStore,
  },
  {
    store: learningSettings,
    autoAssign: learningAutoAssign,
    status: copilotRuntime.learning?.status,
    // Read directly: the runtime client refuses a snapshot without dashboard links.
    inspect: copilotRuntime.learning
      ? createInspectorLearningReader(config.runtime.intelligence)
      : undefined,
    manage: learningProbeIntelligence.experimental.learning,
    modelUnavailable: learningModelUnavailable(process.env),
    skills: copilotRuntime.learning?.containerSkills,
    approvals: skillApprovalStore,
    people: createLearningPeople(database),
    personSkill: (userId, name) =>
      skillIn(personalLearningSpaces.containerFor(userId), name),
    invalidate: () => openSkillIndex.invalidate(),
    recordingTitles: recorderExtension.recordingTitles,
  },
  {
    onboarding: {
      about: createOnboardingAboutStore(database),
      forwardInterest: createCentralInterestForwarder({
        centralUrl: process.env.CENTRAL_URL ?? process.env.TURNO_CENTRAL_URL,
        token: () => process.env.CENTRAL_INTEREST_TOKEN ?? null,
      }),
    },
    channelQueue: {
      store: channelQueueStore,
      hooks: {
        onEnqueued: (channelId) => channelQueueDrainer?.onEnqueued(channelId),
        onClientClaimed: (channelId) =>
          channelQueueDrainer?.onClientClaimed(channelId),
        onClientSent: (channelId) =>
          channelQueueDrainer?.onClientSent(channelId),
      },
    },
    billing: {
      provider: billingProvider,
      modeFor: async (userId) => (await profileStore.read(userId)).mode,
    },
    agentModels: {
      store: agentModelSettings,
      catalogueFor: async (actor) =>
        (catalogueForActor?.({ id: actor.id }) ?? modelCatalogue).read(),
    },
    workspaceMode: {
      store: workspaceMode,
      onChanged: async () => reconcileWorkspaceMode(),
      accountMode: async (id) =>
        (await deliveryStore.account(id))?.mode ?? null,
      blockers: createSoloBlockers(database),
    },
    hostAccess: {
      registry: hostAccessRegistry,
      folderGrantPolicy: hostAccessPolicy,
      settings: hostAccessSettings,
    },
    /*
     * A Bot's main conversation and its subjects (`#98`, fatia 1). The channel store owns what a
     * subject is; these two are the reads `GET /api/agents/:agentId/subjects` and the roster's
     * `subjectCount` use.
     */
    subjects: {
      list: (actor, agentId, query) =>
        channelStore.subjects(actor, agentId, query),
      count: (actor, agentId) => channelStore.countSubjects(actor, agentId),
    },
    // A person's folders of agents (`#128` item e), read from the same database as the roster.
    folders: { database },
    productTelemetry,
    approvals: approvalService,
    fullAccess: fullAccessService,
    conversationProjects: conversationProjectService,
    office: {
      store: officeStore,
      collab: officeCollab,
    },
    emailAppPassword: emailAppPasswordService,
    pages: {
      store: pageStore,
      routines: routineStore,
      complete: writeBoundaries,
      locale: deliveryLocale,
      createTaskRefreshAutomation: async ({
        pageId,
        projectId,
        title,
        actorId,
        existingAutomationId,
      }) => {
        const triggerTypes = [
          "task.status_changed",
          "task.created",
          "task.deleted",
        ] as const;
        const name = `Atualizar página: ${title}`.slice(0, 120);
        const filter = { projectId, triggerTypes: [...triggerTypes] };
        const actions = [{ kind: "refresh_page_blocks" as const, pageId }];
        if (existingAutomationId) {
          const [updated] = await database
            .update(automations)
            .set({
              name,
              projectId,
              enabled: true,
              triggerType: "task.status_changed",
              filter,
              actions,
              updatedAt: new Date(),
            })
            .where(eq(automations.id, existingAutomationId))
            .returning({ id: automations.id });
          if (updated) return { id: updated.id };
        }
        const [existingForPage] = await database
          .select({ id: automations.id })
          .from(automations)
          .where(
            sql`exists (select 1 from jsonb_array_elements(${automations.actions}) as elem where elem->>'pageId' = ${pageId})`,
          )
          .limit(1);
        if (existingForPage) {
          const [updated] = await database
            .update(automations)
            .set({
              name,
              projectId,
              enabled: true,
              triggerType: "task.status_changed",
              filter,
              actions,
              updatedAt: new Date(),
            })
            .where(eq(automations.id, existingForPage.id))
            .returning({ id: automations.id });
          if (updated) return { id: updated.id };
        }
        const created = await automationEngine.createAutomation(actorId, {
          name,
          projectId,
          triggerType: "task.status_changed",
          filter,
          actions,
          enabled: true,
        });
        return { id: created.id };
      },
      openConversation: async ({ actor, page, text }) => {
        const agentsList = await agentProfileStore.list(actor);
        const chosenAgentId =
          page.ownerAgentId ?? agentsList[0]?.id ?? "default";
        const channel = await channelStore.create(
          actor,
          [chosenAgentId],
          undefined,
          page.projectId,
          `Página: ${page.title}`,
        );
        await channelStore.recordActivity(actor, channel.id, {
          text: `[Página viva: ${page.title} (${page.id}, v${page.currentVersion})]\n${text}`,
          agentId: null,
          at: new Date(),
        });
        return {
          channelId: channel.id,
          threadId: channel.threadId,
          agentId: chosenAgentId,
          pageId: page.id,
        };
      },
    },
    boards: {
      store: collaborativeBoardStore,
      collab: boardCollabHub,
      locale: deliveryLocale,
      flowEngine: automationEngine,
      runBoardAgent: async ({
        boardId,
        actorId,
        agentId,
        prompt,
        signal,
        emitChecklist,
      }) => {
        const runId = crypto.randomUUID();
        const result = await approvalContinuationRunner({
          ownerUserId: actorId,
          routineId: `board-ask:${boardId}`,
          runId,
          agentId,
          threadId: `board:${boardId}:${runId}`,
          instruction: prompt,
          userMessage: {
            id: `board-ask:${runId}`,
            role: "user",
            content: prompt,
          },
          initiator: PERSON_INITIATOR,
          signal,
        });
        if (result.replyText) {
          emitChecklist(result.replyText);
        }
      },
      replyToMention: async (prompt, ctx) => {
        const runId = crypto.randomUUID();
        const ownerUserId = ctx?.actorId ?? "system";
        const boardId = ctx?.boardId ?? "board";
        const result = await approvalContinuationRunner({
          ownerUserId,
          routineId: `board-mention:${boardId}`,
          runId,
          agentId: ctx?.agentId ?? "board-agent",
          threadId: `board-mention:${boardId}:${runId}`,
          instruction: prompt,
          userMessage: {
            id: `board-mention:${runId}`,
            role: "user",
            content: prompt,
          },
          initiator: PERSON_INITIATOR,
        });
        return result.replyText ?? "Concluído.";
      },
    },
    automations: {
      engine: automationEngine,
      connectedExternalTriggers: connectedExternalTriggersFor,
    },
    conversationContext: conversationContextService,
    /*
     * The platform's message type and AG-UI's are compatible where the context service reads them
     * (role, content, tool calls); the cast is the same one the runtime's history bridge makes.
     */
    conversationHistory: async (input) =>
      (await copilotRuntime.history(
        input,
      )) as unknown as readonly import("@ag-ui/core").Message[],
    projects: {
      database,
      profiles: agentProfileStore,
      channels: channelStore,
      auditStore: bootAuditStore,
    },
    verticals,
    platformApps,
    ...(agentHermesRunsWithLearning
      ? { hermesRuns: agentHermesRunsWithLearning }
      : {}),
    ...(agentHermesRunsWithLearning && agentHermesLeases
      ? { hermesLeases: agentHermesLeases }
      : {}),
    ...(agentHermesRunsWithLearning &&
    agentHermesLearning &&
    agentHermesLearningStore
      ? {
          hermesLearning: {
            ...agentHermesLearning,
            events: agentHermesLearningStore,
          },
        }
      : {}),
    ...(config.hermesProfiles
      ? {
          hermesProfileDir: hermesProfileDirFor,
          hermesProfileEnsure: (botId: string) =>
            ensureHermesProfileFor?.(botId) ?? Promise.resolve(),
        }
      : {}),
    ...(hermesOAuth ? { hermesOAuth } : {}),
    shared: { modes: accountModes, use: sharedUseStore },
    ...(signInService ? { passwords: signInService } : {}),
    ...(secretsService ? { secrets: secretsService } : {}),
    ...(peopleInvitations
      ? {
          peopleProvisioning: {
            invitations: peopleInvitations,
            store: peopleStore,
            passwordAuth: config.auth?.password === true,
            computerProviderIsolation: computerProvider?.isolation ?? null,
            onPersonActivated: () => sharedComputerGate.invalidate(),
          },
        }
      : {}),
    emailStatus: { status: () => emailService.status() },
    recorder: recorderExtension,
    // A Bot's browser, worked by the person holding its wheel: its bar and Record, wherever Bots have computers.
    ...(computerGateway
      ? {
          botBrowser: {
            recorder: recorderExtension,
            openbotUrl: openbotAddress(config),
            // The Bot's policy, which `botBrowserNetwork` widens while a recording runs, to the computer of the seat
            // the recording is on: the person's own, or the isolated Bot's. Under that computer's own token.
            pushPolicy: async (seat) => {
              const policy = await enterpriseControls()?.policyForBot(
                seat.botId,
              );
              if (!policy) return;
              const token = computerGateway.tokenFor(seat);
              await pushEgressPolicy(
                await computerGateway.locate(seat),
                seat.botId,
                policy,
                {
                  ...(token ? { token } : {}),
                  ...(config.webBotAuth
                    ? { webBotAuth: config.webBotAuth }
                    : {}),
                },
              );
            },
            singleUser: config.singleUser,
            // Where every Bot shares one computer, Record is refused in all their browsers (browser/host.ts).
            ...(recordRefused ? { recordRefused } : {}),
          },
        }
      : {}),
    // Only where a person's browser can run: a host-side computer of people's browsers, computers Bots run on that give
    // each its own, or the personal edition's one computer. Where every Bot shares one, the routes have no computers and
    // say why (browser/host.ts).
    ...(computerGateway || config.browser
      ? {
          browser: {
            ...personBrowserPlace({
              provider: computerProvider,
              browserUrl: config.browser?.url,
              edition: config.edition,
              computers: () =>
                computerGateway
                  ? gatewayBrowserComputers(
                      computerGateway,
                      config.browser?.url,
                    )
                  : directBrowserComputers({
                      browserUrl: (config.browser as { url: string }).url,
                      policy: personBrowserPolicy,
                      ...(config.browser?.token
                        ? { token: config.browser.token }
                        : {}),
                    }),
            }),
            recorder: recorderExtension,
            openbotUrl: openbotAddress(config),
            // On a single-user OpenBot the person is its admin: a setup failure is theirs to see to.
            singleUser: config.singleUser,
          },
        }
      : {}),
    learningModel: learningModelEndpoint,
    boundaryWriter: writeBoundaries,
    approvalRules: { vocabulary: () => loadRuleVocabulary(database) },
    auditQuestions: {
      complete: askTheAuditTrail,
      vocabulary: () => readAuditVocabulary(database, () => policyStore.get()),
    },
    // The stores the live path decides from: the same boundary, controls snapshot, grants and gate.
    whatIf: {
      complete: readWhatIfQuestions,
      vocabulary: () => readWhatIfVocabulary(database),
      readers: {
        policy: () => policyStore.get(),
        enterprise: () => {
          const controls = enterpriseControls();
          return controls ? { snapshot: controls.snapshot() } : null;
        },
        grant: (ref, botId) => pluginStore.decide("mcp", ref, botId),
        ...(approvalService.store.policy
          ? {
              approvals: {
                policy: approvalService.store.policy,
                rules: (owner: string) => approvalService.store.rules(owner),
              },
            }
          : {}),
      },
      event: (id) => readAuditEvent(database, id),
    },
    personalLearning: {
      store: learningSharingStore,
      ...(learningModelEndpoint?.calls
        ? { modelCalls: learningModelEndpoint.calls }
        : {}),
      approvals: skillApprovalStore,
      autoApprover,
      skillsOf: (userId) =>
        copilotRuntime.learning?.personalSkills(userId) ??
        Promise.resolve({ unavailable: "unavailable" as const }),
      skillOf: (userId, name) =>
        skillIn(personalLearningSpaces.containerFor(userId), name),
      containerSkills: (id) =>
        copilotRuntime.learning?.containerSkills(id) ??
        Promise.resolve({ unavailable: "unavailable" as const }),
      invalidate: () => openSkillIndex.invalidate(),
      sharingAllowed: skillSharingAllowed,
      manage: learningProbeIntelligence.experimental.learning,
      modelUnavailable: learningModelUnavailable(process.env),
      recordingTitles: recorderExtension.recordingTitles,
      settings: learningSettings,
      scopesFor: async (actor) =>
        learningScopes({
          edition: currentEdition(),
          userId: actor.id,
          settings: await learningSettings.read(),
        }),
    },
    delivery: {
      webPush: {
        publicKey: webPushVapid?.publicKey ?? null,
        store: deliveryStore,
      },
      authenticated: {
        store: deliveryStore,
        publicUrl: Boolean(config.publicUrl),
        router: deliveryRouter,
        scopeFor: deliveryScopeFor,
        listConversations: async (owner, cursor) =>
          channelStore.list(await actorFor(owner), { cursor, limit: 100 }),
        history: (scope) =>
          routineIntelligence.getThreadMessages({
            threadId: scope.threadId,
            userId: scope.ownerUserId,
          }),
        slack: deliveryProviders.slack,
        twilio: deliveryProviders.sms,
        pushProjectId: deliveryProviders.pushProjectId,
        accounts: deliveryAccounts,
        available: deliveryAvailable,
      },
      webhooks: {
        store: deliveryStore,
        router: deliveryRouter,
        approvals: approvalService,
        scopeFor: deliveryScopeFor,
        slack: deliveryProviders.slack,
        twilio: deliveryProviders.sms,
        identity: slackCodeRedeemer(identityStore, bootAuditStore),
        accounts: deliveryAccounts,
        provisionExternal: deliveryProvisioner,
        inbound: deliveryInbound,
      },
    },
    memory: {
      store: personalMemoryStore,
      ingestion: memoryIngestion,
      draftEdits: draftEditLearner,
    },
    modelAccounts: {
      store: modelAccountStore,
      pool: modelAccountsPool,
      providerCatalogue,
      // The same caches `personPlanQuota` and `/usage/me` read (#436).
      ...(claudeUsageCache ? { claudeUsage: claudeUsageCache } : {}),
      ...(grokUsageCache ? { grokUsage: grokUsageCache } : {}),
      personalEnabled: bringYourOwnModelInSnapshot,
      // The first account, or the last one removed, changes where the owner's Bots resolve.
      onAccountsChanged: (scope, before, after) => {
        /*
         * The held catalogue of the person whose accounts changed (#456). Before the transition
         * check, because the count is not what makes a catalogue stale: a swap from one account to
         * another keeps the number and changes every model.
         */
        if (scope.kind === "person") forgetActorCatalogue(scope.userId);
        else actorCatalogues.forgetAll();
        // The shared account listings are cached per account (#559); a reconnect changes the
        // credential behind the same row id, so the id alone does not make the old list stale.
        accountCatalogue.forgetScope(scope);
        if (!accountsTransition(before, after)) return;
        void reprovisionBots?.(
          scope.kind === "company" ? "all" : scope.userId,
        ).catch(() => undefined);
      },
    },
    modelSettings: {
      store: personalModelSettings,
      deployment: () => runtimeModel,
      deploymentKeyConfigured: async () =>
        Boolean(await resolveDeploymentModelKey()),
      catalogue: modelCatalogue,
      byokEnabled: bringYourOwnModelInSnapshot,
    },
    usage: {
      usage: usageStore,
      fx: fxStore,
      skillUsage: skillUsageStore,
      /*
       * The accounts' plan quotas, including the ones signed in with a provider CLI.
       *
       * Those never had a row in `model_accounts` — the credential belongs to the CLI, not to the
       * pool — so `/api/usage/me` listed nothing for them and the rings on My AI accounts read
       * "no usage data" even when the read worked (CEO, 14/11 for Claude; found again for xAI on
       * 15/11). They are read here, on the same call, and shaped like the pool's rows so the screen
       * needs no second path.
       */
      planQuota: async (actorId: string) => personPlanQuota(actorId),
    },
    /*
     * The Claude Plan accounts, signed in with the official CLI. A separate route from the model
     * accounts: this is not a Hermes pool credential, and no token is ever read here.
     */
    ...(claudeAccountsForRoutes ? { claudeCode: claudeAccountsForRoutes } : {}),
    ...(antigravityPlanAccountsForRoutes
      ? { antigravityPlan: antigravityPlanAccountsForRoutes }
      : {}),
    // A plan connected or removed changes that person's held catalogue (#456).
    forgetActorCatalogue,
    /*
     * The evidence behind proposed skills: "forget what you learned about me", and the conversation
     * delete hook this store is bound to through `learningSignalsForCleanup`.
     */
    learningForget: { forgetPerson: learningSignals.forgetPerson },
    // Review this conversation now, from its ⋯ menu or `/refine` (`#781`).
    reviewSkillsNow: manualSkillReview,
    /*
     * An undone skill revision as evidence (`LEARN-LOOP`, #115, fatia 2). The Bot is resolved from
     * the conversation, because a revision row carries the thread and not the Bot that made it.
     */
    learningUndone: async (input) => {
      if (!input.threadId) return false;
      const botId = await threadAgentLookup(
        input.ownerUserId,
        input.threadId,
      ).catch(() => null);
      if (!botId) return false;
      return learningDecisions.skillRevisionUndone({
        ownerUserId: input.ownerUserId,
        botId,
        threadId: input.threadId,
        runId: null,
        slug: input.slug,
        version: input.version,
      });
    },
    /*
     * The xAI Plan accounts, signed in with the official `grok` CLI. Same reasoning as the Claude
     * ones: not a Hermes pool credential, and no token is read here.
     */
    ...(grokAccountsForRoutes ? { grokCode: grokAccountsForRoutes } : {}),
    knowledge: {
      store: knowledgeServices.store,
      storage: knowledgeServices.storage,
      queue: knowledgeQueue,
      drive: knowledgeDrive,
      audit: bootAuditStore,
      companyAllowed: companyFeaturesAllowed,
    },
    knowledgeTools: knowledgeServices,
    adminUsage: {
      usage: usageStore,
      prices: priceStore,
      fx: fxStore,
      skillUsage: skillUsageStore,
      planQuota: async () =>
        planQuotaRows(await modelAccountStore.list({ kind: "company" })),
    },
    adminModelSettings: {
      store: deploymentModelSettings,
      deployment: () => runtimeModel,
      catalogue: adminModelCatalogue,
      environment: process.env,
      ...(syncHermesProfiles
        ? {
            syncProfiles: async (model: {
              provider: "openai" | "anthropic";
              defaultModel: string;
            }) => {
              await syncHermesProfiles?.(model);
            },
          }
        : {}),
    },
    proactive: { store: proactiveStore, engine: proactiveEngine },
    subagents: { store: subagentRunStore, service: subagents },
    tasks: { store: taskStore, runner: taskRunner },
    board: {
      store: boardStore,
      start: boardStart,
      company: () => companyFeaturesAllowed(),
    },
    responsibilities: {
      store: responsibilityStore,
      engine: responsibilityEngine,
      bindings: responsibilityBindings,
      triggers: responsibilityTriggers,
    },
    groups: groupConversations,
    teamBots,
    lifecycle: {
      lifecycle: createBotLifecycleStore(database),
      reset: createBotReset({
        database,
        softDeleteChannel: (actor, channelId) =>
          channelStore.softDelete(actor, channelId),
      }),
      activity: createActivityStore(database),
      wakeUps: wakeUpStore,
      profiles: agentProfileStore,
      tasks: taskRunner,
      auditStore: bootAuditStore,
    },
    models: modelCatalogue,
    modelsForActor: (actor) => catalogueForActor?.(actor) ?? modelCatalogue,
    activeRunsFor: (actor) => copilotRuntime.activeRunsFor(actor.id),
    modelChoices,
    // The checklist onboarding ends on. Facts and verdicts about this configuration, never values.
    setup: createSetupSources({
      productName: tenantPackage.productName,
      config,
      environment: process.env,
      model: {
        provider: runtimeModel.provider,
        keyId: tenantPackage.model.credentialSecretRef,
        defaultModel: runtimeModel.defaultModel,
        plan: Boolean(runtimeModel.plan),
        check: checkModelAvailability,
      },
      credentials: credentialStore,
      modelCheckAtBoot,
      entitlements: entitlementAnswer,
      computer: Boolean(config.computer),
      computerCheck: createComputerCheck({
        provider: computerProvider,
        controls: enterpriseControls,
        ...(config.computer?.token ? { token: config.computer.token } : {}),
        ...(config.webBotAuth ? { webBotAuth: config.webBotAuth } : {}),
      }),
      apps: {
        configured: Boolean(composio),
        provider: composio?.provider ?? config.brokerProvider ?? "composio",
      },
      chat: Boolean(deliveryProviders.slack),
    }),
  },
  createSelfHostBanner({
    enabled: config.selfHostBanner && !config.runtime.intelligence.local,
    entitlements: () => selfHostBannerIntelligence.getRuntimeEntitlements(),
  }),

  identityStore,
  identityGithubCallback,
  /*
   * The same refreshed token the GitHub tool spends, so the screen and the agent can never be
   * talking about a different credential: what the person sees is what their Bot can reach.
   */
  githubUserToken,
  profileStore,
  googleModelOAuth,
  // The `file` parts both delivery doors record, so the card survives a reload.
  deliveredParts,
  // The computer's run-scoped door to the person's TurnoGit token; absent without a GitHub App or a
  // computer, so the image's `gh` wrapper has nothing to ask and says the run token is missing.
  githubUserToken && config.computer?.token && githubTokenUrl
    ? {
        runTokens,
        tokenFor: githubUserToken,
        audit: bootAuditStore,
        sharedComputer: isolation.isolation === "one shared computer",
        companyHasOnePerson: () => companyHasOnePerson(peopleStore),
      }
    : undefined,
  betaStore,
  oauthProvider,
  betaInviteStore,
  emailService,
  // The account's servers and the one-time claim that joins one (#392, #103).
  accountServerStore,
  /*
   * The person's own computers (#389, etapa 1). Presence is this process's memory, on purpose: a
   * restart forgets who is connected, and `last_seen_at` is what the screen reads.
   *
   * `personRemoved` is the verdict `requireUser` already refuses a request with: a session whose
   * person has no role any more. A valid cookie and a live device row are not the same thing as a
   * person who still belongs to this deployment.
   */
  {
    store: createComputerDeviceStore(database),
    presence: createPresenceHub(),
    personRemoved: async (userId: string) =>
      (await roleRepository.rolesForUser(userId)).length === 0,
  },
  // The emoji on a message (#474). Last, and every appended store has to be: these are positions.
  createReactions(database),
  remoteService ? { service: remoteService } : undefined,
  // Two-step verification (#476). Appended after the remote surface for the positional reason.
  twoFactor,
  // #501: the computer step key, appended after the 2FA wiring for the same positional reason.
  computerSteps,
  // #571: the GitHub device-flow router, appended last for the same positional reason.
  identityGithubDevice,
  // S-01 (#772 r2): the live gate, read per request by capabilities, /api/computers and the gateway.
  sharedComputerGate,
);

startHttpServer({
  port,
  config,
  resolveRequestActor,
  agentProfileStore,
  computerGateway,
  app,
  boardCollab: boardCollabHub,
  boardStore: collaborativeBoardStore,
  officeCollab,
  officeStore,
  ...(remoteService && config.remoteSurface
    ? {
        remote: {
          settings: config.remoteSurface,
          service: remoteService,
        },
      }
    : {}),
});

/*
 * SAY WHEN THE INSTANCE IS RUNNING ON A PACKAGE NOBODY CHOSE (`SCRUM` 15/11, #104, #16 B1).
 *
 * `TENANT_PACKAGE_DIR` unset falls back to a bundled package, and the words on every screen — the
 * first Bot's name and description — come from it. That is the personal package now, so the
 * fallback is the right one for a new installation; this line still says so at boot, because it is
 * the only place that names the package the words came from without inspecting a directory. It
 * used to warn about English text in `examples/fintech`; that sentence would now be false, so it
 * names the package and its language instead of asserting one.
 */
if (!process.env.TENANT_PACKAGE_DIR?.trim()) {
  console.warn(
    `No TENANT_PACKAGE_DIR is set, so this instance runs the bundled ` +
      `${config.tenantPackageDirectory} package. Set TENANT_PACKAGE_DIR to choose another package ` +
      "for this deployment.",
  );
}

if (config.singleUser) {
  // Loud, every boot. A server that is not checking who is asking should never be a quiet default.
  console.warn(
    "No identity provider is configured, so every request is treated as " +
      `${DEV_ACTOR.email} (administrator). Configure GOOGLE_OAUTH_*, ` +
      "MICROSOFT_OAUTH_* or OKTA_OAUTH_* before anybody else can reach this.",
  );
}

// Each listener holds a connection of its own for the life of the process. Released on the way out,
// so a watch-mode restart does not leave two behind on every reload.
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    markRunningSshJobsInterrupted();
    responsibilitySweep.stop();
    wakeUpSweep.stop();
    wakeUpReaper.stop();
    memorySweep.stop();
    proactiveSweep.stop();
    taskSweep.stop();
    approvalSweep.stop();
    personResponseSweep.stop();
    groupSweep.stop();
    recorderExpirySweep.stop();
    learningRetentionSweep.stop();
    localRunRetentionSweep?.stop();
    if (firstAutoApproveSweep) clearTimeout(firstAutoApproveSweep);
    if (autoApproveTimer) clearInterval(autoApproveTimer);
    for (const sweep of deliverySweeps) sweep.stop();
    void Promise.allSettled([
      routineScheduler.stop(),
      productTelemetry.flush(),
      channelActivityListener.stop(),
      ...(groupWake ? [groupWake.stop()] : []),
      policyListener.stop(),
      // Started only where handing work between Bots is switched on, so it is often not there.
      workOfferedListener?.stop() ?? Promise.resolve(),
      Promise.resolve(retentionSweeps.stop()),
    ]).finally(() => process.exit(0));
  });
}

/*
 * SETTINGS → AI SHOULD OPEN FAST ON THE FIRST CLICK TOO (#415).
 *
 * The provider list is the only slow part of that screen (~3 s), and it is the same list for the
 * whole process. This asks for it in the background at boot, in the deployment's own scope, so the
 * first person to open the screen does not pay the subprocess start.
 *
 * NOT AWAITED, AND IT NEVER THROWS. A helper that is not ready yet — runtime still mounting, no
 * Hermes on this machine — must not delay or fail the boot; the request path tries again and, if it
 * fails there, says so with a message somebody can act on.
 */
void providerCatalogue.warm({ kind: "company" });

console.info(`${productName()} server listening on http://127.0.0.1:${port}`);
