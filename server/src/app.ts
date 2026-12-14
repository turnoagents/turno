import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { MAX_OBJECT_BYTES, MAX_PDF_BYTES } from "@openbot/shared/attachments";
import type { WhatIfVocabulary } from "@openbot/shared/what-if";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { Context, Hono as HonoApp, MiddlewareHandler } from "hono";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { serveStatic } from "hono/bun";
import { createCapabilityChangeRoutes } from "./admin/capability-translate";
import { enterpriseControls } from "./admin/controls";
import { createEnterpriseGate } from "./admin/gate";
import { createNetworkAllowlistRoutes } from "./admin/network-routes";
import {
  createEnterpriseAdminRoutes,
  createProactiveAdminRoutes,
} from "./admin/routes";
import {
  createAgentListPreferenceRoutes,
  createAgentListPreferenceStore,
} from "./agent-list/preferences";
import { createAntigravityPlanRoutes } from "./agents/antigravity-plan-routes";
import {
  authoriseAgentCall,
  parseAgentToolCallInput,
  type RunAssertion,
  sameToken,
} from "./agents/callback-token";
import { createClaudeCodeRoutes } from "./agents/claude-code-routes";
import { computerAccessCheck } from "./agents/computer-access";
import { createAgentFolderRoutes } from "./agents/folder-routes";
import type { GoogleModelOAuth } from "./agents/google-model-oauth";
import { createGrokCodeRoutes } from "./agents/grok-code-routes";
import type { createHermesOAuth } from "./agents/hermes-oauth";
import type { HermesProfileLeaseStore } from "./agents/hermes-profile-leases";
import { sharedFileRoots } from "./agents/hermes-profiles";
import { createAgentHermesRunRoutes } from "./agents/hermes-run-routes";
import type { AgentHermesRunStore } from "./agents/hermes-runs";
import { deploymentCanIsolate } from "./agents/isolation";
import {
  type BotLifecycleServices,
  createBotLifecycleRoutes,
} from "./agents/lifecycle-routes";
import type {
  AgentModelSettingsStore,
  OfferedCatalogue,
} from "./agents/model-settings";
import type { BotAccessCheck } from "./agents/profile-policy";
import type { AgentProfileStore } from "./agents/profile-store";
import type { AgentActor } from "./agents/profile-types";
import { createAgentRoutes } from "./agents/routes";
import type { createSubagents } from "./agents/subagent";
import { createSubagentRoutes } from "./agents/subagent-routes";
import type { SubagentRunStore } from "./agents/subagent-store";
import { createAgentTeamRoutes } from "./agents/team-routes";
import { createAgentTeamStore } from "./agents/teams";
import { apiTimingEnabled, createApiTiming } from "./api-timing";
import {
  applyBaselineSecurityHeaders,
  BASELINE_SECURITY_HEADERS,
  contentSecurityPolicyHeader,
  withContentSecurityPolicy,
} from "./app-security";
import type { FullAccessRequestService } from "./approvals/full-access-requests";
import { createReviewerGuidanceRoutes } from "./approvals/reviewer-guidance";
import { createApprovalRoutes } from "./approvals/routes";
import { createApprovalRuleDraftRoutes } from "./approvals/rule-translate";
import type { RuleVocabulary } from "./approvals/rule-vocabulary";
import type { ApprovalService } from "./approvals/service";
import {
  type AuditEvent,
  type AuditEventType,
  type AuditInitiator,
  AuditQueryError,
  type AuditReader,
  type AuditStore,
  auditEventsToCsv,
  auditQueryFromUrl,
  DEPLOYMENT_INITIATOR,
  readAuditExportRows,
  recordAuditEvent,
} from "./audit";
import { type AuditVocabulary, createAuditAskRoutes } from "./audit-ask";
import { createDevRequireUser, DEV_ACTOR } from "./auth/dev-actor";
import {
  type AppVariables,
  type AuthService,
  createRequireAccount,
  createRequireIdentity,
  createRequireUser,
  type RoleRepository,
  requireAdmin,
  withAccount,
} from "./auth/guards";
import type { IdentityProviderStore } from "./auth/identity-provider-store";
import { desktopAuthPage } from "./auth/native-browser";
import type { OAuthProvider } from "./auth/oauth";
import { RoleRefusedError } from "./auth/roles";
import {
  type AutomationRoutesDeps,
  createAutomationRoutes,
} from "./automations/routes";
import {
  createFeedbackRoutes,
  createFeedbackStore,
} from "./beta/feedback-routes";
import { createBetaInviteAuthRoutes } from "./beta/invite-auth-routes";
import {
  createBetaInviteResendRoutes,
  createBetaInviteRoutes,
} from "./beta/invite-routes";
import type { BetaInviteStore } from "./beta/invites";
import { createBetaRoutes } from "./beta/routes";
import type { BetaStore } from "./beta/store";
import { createWaitlistApproval } from "./beta/waitlist-approval";
import type { BillingProvider } from "./billing/provider";
import { createBillingRoutes } from "./billing/routes";
import { createBoardRoutes } from "./board/routes";
import type { BoardStart } from "./board/start";
import type { BoardStore } from "./board/store";
import {
  type CollaborativeBoardRoutesDeps,
  createCollaborativeBoardRoutes,
} from "./boards/routes";
import {
  type BotBrowserRouteDeps,
  createBotBrowser,
} from "./browser/bot-browser";
import {
  type BrowserRouteDeps,
  browserConnectionRevoked,
  createBrowserRoutes,
} from "./browser/routes";
import { createCalendarRoutes } from "./calendar/routes";
import {
  createAttachmentRoutes,
  createChannelAttachmentRoutes,
} from "./channels/attachments";
import type { ChannelEventHub } from "./channels/events";
import { createPersistentGoalGapStore } from "./channels/goal-gaps";
import { createGroupRoutes, type GroupConversations } from "./channels/group";
import {
  createModelChoiceRoutes,
  type ModelChoices,
} from "./channels/model-choice";
import {
  type ChannelQueueRouteHooks,
  type ChannelQueueStore,
  createChannelQueueRoutes,
} from "./channels/queue";
import type { Reactions } from "./channels/reactions";
import { type ChannelStore, createChannelRoutes } from "./channels/routes";
import type { ThreadIdentity } from "./channels/thread-identity";
import { createThreadRoutes } from "./channels/thread-routes";
import { createThreadReader } from "./channels/thread-status";
import {
  clientAddressForLimits,
  parseTrustedProxyCidrs,
  siteOriginsFromEnvironment,
} from "./client-address";
import { createClientVersionGate } from "./client-version";
import { createComponentRoutes } from "./components/routes";
import type { SandboxedStore } from "./components/sandboxed";
import { createSandboxedRoutes } from "./components/sandboxed-routes";
import type { ComponentStore } from "./components/store";
import type { ComputerGateway } from "./computer/gateway";
import { createGithubTokenRoutes } from "./computer/github-token-routes";
import type { PageFrameStore } from "./computer/page-frames";
import type { PolicyStore } from "./computer/policy-store";
import { createPolicyTranslateRoutes } from "./computer/policy-translate";
import { createComputerRoutes } from "./computer/routes";
import type { RunTokens } from "./computer/run-tokens";
import {
  capabilitiesComputerState,
  type SharedComputerGate,
} from "./computer/shared-provider-guard";
import type { ComputerStepService } from "./computer/steps";
import { configuredAuthProviders, type DeploymentConfig } from "./config";
import { createConnectRoutes } from "./connect/routes";
import type { ConversationContextService } from "./conversation/context-state";
import { createConversationLogicRoutes } from "./conversation/routes";
import {
  type CredentialAdminService,
  type CredentialInput,
  CredentialRefusedError,
} from "./credentials";
import type { Database } from "./db/client";
import { withoutStatement } from "./db/query-failure";
import {
  channelMemberships,
  channels,
  intelligenceChannelMappings,
} from "./db/schema";
import {
  createDeliveryRoutes,
  createDeliveryWebhookRoutes,
} from "./delivery/routes";
import { createWebPushRoutes } from "./delivery/web-push-routes";
import { mountDesktopConnectionFailure } from "./desktop-connection-failure";
import { createTranscriptionProvider } from "./dictation/provider";
import { createDictationRoutes } from "./dictation/routes";
import { createEditionGate } from "./edition-routes";
import type { EmailService, EmailStatus } from "./email";
import { createAgentFileRoutes } from "./files/agent-routes";
import { createBlobStore } from "./files/blob-store";
import type { DeliveredFile } from "./files/deliver";
import type { DeliveredParts } from "./files/parts";
import { createDeliveredFileRoutes } from "./files/routes";
import { computerShareFor } from "./files/share-source";
import { createHostAccessAdminRoutes } from "./host-access/admin-routes";
import type { HostAccessBroker } from "./host-access/broker";
import type { FolderGrantPolicy } from "./host-access/policy";
import type { HostAccessRegistry } from "./host-access/registry";
import { createHostAccessRoutes } from "./host-access/routes";
import {
  githubInstallUrl,
  githubRepositories,
} from "./identity/github-repositories";
import { githubSetupRoutes } from "./identity/github-setup";
import { identityRoutes } from "./identity/routes";
import type { IdentityStore } from "./identity/store";
import { createImportRoutes } from "./import/preview-routes";
import { createInstallRoutes } from "./install-routes";
import { createIntelligenceClient } from "./intelligence-client";
import { createCapturePassOrigin } from "./intelligence-gateway-proxy";
import type { KnowledgeServices } from "./knowledge";
import {
  createKnowledgeRoutes,
  type KnowledgeRoutesDeps,
} from "./knowledge/routes";
import type { DraftEditLearner } from "./learning/draft-edits";
import { createLearningForgetRoutes } from "./learning/forget-routes";
import { createHermesLearningRoutes } from "./learning/hermes-routes";
import { createLearningEventRoutes } from "./learning/learning-events-routes";
import type { LearningStore } from "./learning/learning-store";
import {
  createManualReviewRoutes,
  type ManualReviewRouteDeps,
} from "./learning/manual-review-routes";
import {
  type LearningModelEndpoint,
  mountLearningModelEndpoint,
} from "./learning/model-endpoint";
import {
  createLearningRoutes,
  type LearningAdminDependencies,
} from "./learning/routes";
import type { RunLearning } from "./learning/run-learning";
import {
  createPersonalLearningRoutes,
  type PersonalLearningRouteDeps,
} from "./learning/sharing-routes";
import { createLibraryRoutes } from "./library/routes";
import type { PlatformAppsOptions } from "./mcp/apps";
import { createPlatformMcp } from "./mcp/platform";
import type { MemoryIngestion } from "./memory/ingestion";
import { createMemoryRoutes } from "./memory/routes";
import type { MemoryStore } from "./memory/store";
import { createModelAccountsRoutes } from "./model-accounts/routes";
import {
  createModelRoutes,
  type ModelCatalogueReader,
} from "./model-catalogue";
import { createAdminModelSettingsRoutes } from "./model-settings/admin-routes";
import { createModelSettingsRoutes } from "./model-settings/routes";
import { createOfficeRoutes, type OfficeRoutesDeps } from "./office/routes";
import type {
  CentralInterestForwarder,
  OnboardingAboutStore,
} from "./onboarding/about-store";
import { createOnboardingRoutes } from "./onboarding/routes";
import { createPageRoutes, type PageRoutesDeps } from "./pages/routes";
import { parsePageLimit } from "./paging";
import { createPairingRoutes } from "./pairing/routes";
import { createPasswordRoutes, createSignInRoutes } from "./passwords/routes";
import type { SignInService } from "./passwords/service";
import { companyHasOnePerson } from "./people/alone";
import type { PeopleInvitations } from "./people/invitations";
import type { OnboardingStore } from "./people/onboarding";
import { createProfileRoutes, type ProfileStore } from "./people/profile";
import {
  createInvitationAcceptRoutes,
  createPeopleProvisioningRoutes,
  emailStatusBody,
} from "./people/provisioning-routes";
import { MAX_PAGE, type PeopleStore } from "./people/store";
import type { BrokerProvider } from "./plugins/access";
import type { AccountModeSwitch } from "./plugins/account-mode";
import type { ComposioBroker } from "./plugins/broker";
import { createEmailAppPasswordRoutes } from "./plugins/email-app-password/routes";
import type { EmailAppPasswordService } from "./plugins/email-app-password/store";
import { createAppGrantDraftRoutes } from "./plugins/grant-translate";
import { createPluginRoutes } from "./plugins/routes";
import { createSharedUseRoutes } from "./plugins/shared-use-routes";
import type { SharedUseStore } from "./plugins/shared-use-store";
import {
  isDeploymentFault,
  PluginRefusedError,
  type PluginStore,
} from "./plugins/store";
import { REFUSAL_MARKER, vendorAnswer } from "./plugins/tools";
import type { ProactiveEngine } from "./proactive/engine";
import { createProactiveRoutes } from "./proactive/routes";
import type { ProactiveStore } from "./proactive/store";
import type { createConversationProjectService } from "./projects/conversation-project";
import { createProjectRoutes, type ProjectRoutesDeps } from "./projects/routes";
import {
  type ModelProviderProxy,
  mountProviderOAuthProxy,
} from "./provider-oauth";
import {
  createRequireRecorder,
  RECORDER_BEARER_PREFIX,
} from "./recorder/guard";
import { createRecorderRoutes } from "./recorder/routes";
import type { RecorderExtensionDeps } from "./recorder/wiring";
import { createReleaseStatusRoutes } from "./release-status";
import { createPhoneAccessRoutes } from "./remote/phones";
import { createRemoteSurfaceRoutes } from "./remote/routes";
import type { RemoteSurfaceService } from "./remote/service";
import { surfaceOf, trustedRemoteActor } from "./remote/surface";
import {
  callerOf,
  createOriginGuard,
  createSingleUserGate,
} from "./request-trust";
import type { ResponsibilityBindingStore } from "./responsibilities/bindings";
import type { ResponsibilityEngine } from "./responsibilities/engine";
import { createGithubResponsibilityRoutes } from "./responsibilities/github";
import { createResponsibilityRoutes } from "./responsibilities/routes";
import type { TriggerStore } from "./responsibilities/triggers";
import type { ResponsibilityStore } from "./responsibilities/types";
import { createRoutineRoutes, type RoutineStore } from "./routines/routes";
import type { RoutineRunner } from "./routines/runner";
import type { IntentRouter } from "./routing/classify";
import type { ModelCompleter } from "./routing/model";
import { createRoutingRoutes } from "./routing/routes";
import { createCoworkerRoutingService } from "./routing/service";
import { createGlobalSearchRoutes } from "./search/routes";
import { createSecretRoutes } from "./secrets/routes";
import type { SecretStore } from "./secrets/store";
import type { SelfHostBanner } from "./self-host-banner";
import { createComputerDeviceRoutes } from "./servers/device-routes";
import type { ComputerDeviceStore } from "./servers/device-store";
import type { PresenceHub } from "./servers/presence";
import { createAccountServerRoutes } from "./servers/routes";
import type { AccountServerStore } from "./servers/store";
import { createSetupRoutes, type SetupSources } from "./setup/checklist";
import {
  createSidebarPreferenceRoutes,
  createSidebarPreferenceStore,
} from "./sidebar/preferences";
import { serveVideo } from "./static-media";
import { createTaskRoutes } from "./tasks/routes";
import type { TaskRunner } from "./tasks/runner";
import type { TaskStore } from "./tasks/store";
import { createTeamBotRoutes } from "./team-bots/routes";
import type { TeamBots } from "./team-bots/team-bots";
import type { ProductTelemetry } from "./telemetry/product";
import { createProductTelemetryRoutes } from "./telemetry/product-routes";
import type { PackageStatusReader } from "./tenant-package";
import type { TwoFactor } from "./two-factor";
import { createTwoFactorRoutes } from "./two-factor/routes";
import { createAdminUsageRoutes, createUsageRoutes } from "./usage/routes";
import {
  INSTRUCTIONS_LIMIT,
  InstructionsTooLongError,
  type UserInstructionsStore,
} from "./user-instructions";
import type { UserPreferencesStore } from "./user-preferences";
import { userPreferencesRoutes } from "./user-preferences-routes";
import type { Verticals } from "./verticals";
import { createVerticalRoutes } from "./verticals/routes";
import { createVoiceProvider } from "./voice/provider";
import { createVoiceRoutes } from "./voice/routes";
import type { VoiceSessionServices } from "./voice/session-routes";
import { createWaitlistRateLimiter } from "./waitlist/rate-limit";
import {
  createWaitlistAdminRoutes,
  createWaitlistRoutes,
} from "./waitlist/routes";
import { createWaitlistStore } from "./waitlist/store";
import {
  DIRECTORY_PATH as WEB_BOT_AUTH_DIRECTORY_PATH,
  directoryResponse as webBotAuthDirectory,
} from "./web-bot-auth";
import { createWhatIfRoutes } from "./what-if";
import type { GovernanceReaders } from "./what-if-check";
import type {
  SoloBlockers,
  WorkspaceMode,
  WorkspaceModeStore,
} from "./workspace-mode";
import {
  type AccountModeOf,
  createWorkspaceModeGate,
} from "./workspace-mode-gate";
import { createWorkspaceModeRoutes } from "./workspace-mode-routes";

/**
 * How much of a multipart body is boundary, headers and other fields rather than file.
 *
 * Generous on purpose. Measured against what the composer actually sends — one `file` part and one
 * `uploadGroup` field — the framing is 360 bytes for a short filename and 614 for a 255-character
 * one; a filename full of non-ASCII percent-encodes to a few times that and is still nowhere near
 * this. 64 KiB is therefore an allowance no honest request can exhaust, and it raises the amount of
 * memory a hostile request can pin by 0.8%, which was never the number that mattered.
 */
const MULTIPART_FRAMING_ALLOWANCE = 64 * 1024;

/**
 * The ceiling on the whole POST body of a channel attachment upload.
 *
 * THIS IS NOT `MAX_PDF_BYTES`, AND THE DIFFERENCE IS THE POINT. Every other gate on this path —
 * the composer's pre-check, `attachmentsConfigFor`'s `maxSize`, the handler's own 413 — measures
 * THE FILE. This one measures THE ENVELOPE: `bodyLimit` runs before anything has parsed the
 * multipart body, so all it can count is bytes on the wire, file and framing together.
 *
 * Set to a file ceiling exactly, those two units are silently treated as one, and the ~360 bytes
 * of boundary and headers wrapped around a file at the documented ceiling are enough to push the
 * body over it: an 8,388,608-byte image — the exact number the composer published as the limit —
 * was refused 413, while 8,388,308 bytes went through. A limit nobody can reach is a limit that is
 * wrong, so the envelope's ceiling is the largest file's ceiling plus room for the envelope.
 *
 * The slack costs nothing it was protecting against. A body between the two numbers is still read
 * into memory, and then still refused by the handler once `file.size` is a thing anybody can look
 * at — which is where a document over its 10 MB limit, or a text upload over `MAX_DOCUMENT_BYTES`,
 * is refused too. What the door exists to stop is the 2GB body, and it still does.
 */
export const UPLOAD_BODY_LIMIT_BYTES =
  MAX_PDF_BYTES + MULTIPART_FRAMING_ALLOWANCE;

/**
 * O teto do corpo quando a instalação guarda anexos num bucket: 100 MB mais o envelope.
 *
 * A CONSTANTE ACIMA CONTINUA VALENDO SEM BUCKET. O `bodyLimit` roda antes de o multipart ser lido e
 * mede o envelope inteiro; com um teto de arquivo de 100 MB, o envelope precisa do mesmo espaço de
 * folga que os 20 MB de PDF já tinham (`MULTIPART_FRAMING_ALLOWANCE`).
 */
export function uploadBodyLimitBytes(files: DeploymentConfig["files"]): number {
  return files
    ? MAX_OBJECT_BYTES + MULTIPART_FRAMING_ALLOWANCE
    : UPLOAD_BODY_LIMIT_BYTES;
}

/**
 * One row for something an administrator did to somebody's access.
 *
 * The address is on the row rather than only the user id, because the id means nothing to a person
 * reading the trail a year later and the user row may be gone by then.
 */
export type DeploymentToolCallInput = {
  name: string;
  args: Record<string, unknown>;
  botId: string;
  actorId: string;
  initiator?: AuditInitiator;
  /** Full verified scope. A caller cannot choose a different source thread, depth or lease. */
  run: RunAssertion;
};
export type DeploymentToolCaller = (
  input: DeploymentToolCallInput,
) => Promise<{ text: string; isError: boolean } | null>;

async function recordPersonEvent(
  auditStore: AuditStore | undefined,
  context: { var: AppVariables },
  eventType:
    | "person.role_changed"
    | "person.access_revoked"
    | "person.access_restored",
  person: { id: string; email: string },
  payload: Record<string, unknown>,
) {
  if (!auditStore) return;
  await recordAuditEvent(auditStore, {
    eventType,
    targetType: "person",
    targetId: person.id,
    actorUserId: context.var.actor.id,
    payload: { email: person.email, ...payload },
  });
}

export const HEALTH_CHECK_TIMEOUT_MS = 3_000;

/**
 * Verifies that Postgres answers `select 1` within `timeoutMs`. Returns `false` when the database
 * is unreachable, errors, or the connection pool is saturated past the deadline (#780).
 */
export async function checkDatabaseHealth(
  database: Pick<Database, "execute">,
  timeoutMs: number = HEALTH_CHECK_TIMEOUT_MS,
): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const query = Promise.resolve(database.execute(sql`select 1`)).then(
      () => true,
      () => false,
    );
    const timeout = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), timeoutMs);
      timer.unref?.();
    });
    return await Promise.race([query, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export function createApp(
  config: DeploymentConfig,
  auth?: AuthService,
  roleRepository?: RoleRepository,
  auditReader?: AuditReader,
  credentialService?: CredentialAdminService,
  packageStatusReader?: PackageStatusReader,
  /**
   * The CopilotKit endpoint, already built by the caller.
   *
   * Passed in rather than constructed here so this module never imports the runtime. The runtime
   * pulls in `eventsource`, which Bun cannot `require()` from a test, so importing it at module
   * scope broke every server test that touches createApp even though none of them use CopilotKit.
   */
  copilotHandler?: HonoApp,
  /** The single governed computer module: policy, audit trail, transport, and provider lifecycle. */
  computerGateway?: ComputerGateway,
  /** What the gateway enforces, and what an administrator can change while running. */
  computerPolicy?: PolicyStore,
  /** Bots as durable objects: profile, roster, visibility. */
  agentProfileStore?: AgentProfileStore,
  /** The durable channels a Bot runs in. */
  channelStore?: ChannelStore,
  /** Live channel activity. Absent leaves the routes working, just without the socket. */
  channelEvents?: ChannelEventHub,
  /**
   * Where a Bot's own refusal is written.
   *
   * Separate from `auditReader`, which only reads: this writes, and it is the one thing in the trail
   * that is not decided by the gateway, a model declining before it calls anything.
   */
  auditStore?: AuditStore,
  /**
   * Which components each Bot may answer with.
   *
   * Absent leaves the app working and every Bot answering in prose, which is the correct degraded
   * behaviour: a deployment that cannot reach its grant table must not fall back to granting
   * everything.
   */
  componentStore?: ComponentStore,
  /**
   * The MCP servers and packaged skills this deployment has, and which Bots hold them.
   *
   * Absent leaves every Bot with the tools it was born with, which is the correct degraded
   * behaviour: a deployment that cannot reach its grant table must offer nothing extra rather than
   * fall back to offering everything.
   */
  pluginStore?: PluginStore,
  /**
   * Components authored in the browser rather than compiled into the build.
   *
   * Absent leaves the compiled gallery working exactly as before, which is the correct degraded
   * behaviour: the React path is the primary one and does not depend on this.
   */
  sandboxedStore?: SandboxedStore,
  /**
   * How this deployment names the threads it mints.
   *
   * Absent leaves the direct Bot chat generating its own id in the browser, which works and simply
   * says nothing about which deployment the conversation belongs to.
   */
  threadIdentity?: ThreadIdentity,
  /**
   * Who has signed in, and what an administrator may do about them.
   *
   * Absent leaves the people screen answering 503 rather than an empty list, which is the honest
   * degraded behaviour: "nobody has signed in" and "this deployment cannot tell you" are different
   * answers and an administrator deciding who has access needs to know which one they are reading.
   */
  peopleStore?: PeopleStore,
  /**
   * The enterprise identity providers this deployment has registered.
   *
   * Read here rather than through Better Auth's own listing route, which scopes to the person asking:
   * a company's Okta tenant belongs to the deployment, not to whichever administrator pasted the
   * metadata in. See identity-provider-store.ts.
   */
  identityProviders?: IdentityProviderStore,
  /**
   * Chooses which coworker an untagged message is for, before a channel is pinned to one.
   *
   * Passed in already built, like the copilot handler, so this module never imports the model
   * client. Absent leaves the composer's existing behaviour untouched: an untagged message goes to
   * the default coworker, which is exactly the failsafe the router itself falls back to.
   */
  intentRouter?: IntentRouter,
  /**
   * Where the frame a browsing turn ended on is kept.
   *
   * Appended last on purpose: these are positional, so inserting one anywhere else silently
   * shifts every existing call site's arguments by one.
   *
   * Absent leaves the transcript working and past turns without a picture, which is the correct
   * degraded behaviour: a conversation that cannot show what it saw is better than one that shows
   * the wrong thing.
   */
  pageFrames?: PageFrameStore,
  /**
   * Fires one routine run with nobody's browser open, when the worker hands one back.
   *
   * Appended last, like `pageFrames`: these are positional, so inserting one anywhere else silently
   * shifts every existing call site's arguments by one.
   *
   * Absent leaves the internal `/internal/routines/run` route unmounted rather than mounted and
   * refusing every call: a deployment that never built a worker has no door for it, not a locked one.
   */
  routineRunner?: RoutineRunner,
  /**
   * A person's own standing instructions: the list, and a switch to stop one.
   *
   * Appended last, like `routineRunner` beside it: these are positional, so inserting one anywhere
   * else silently shifts every existing call site's arguments by one.
   *
   * Absent leaves the routes unmounted rather than mounted and refusing every call, the same
   * degraded shape every other optional store here takes: a deployment that never built the store
   * has no door for this at all, not a locked one.
   */
  routineStore?: RoutineStore,
  /**
   * Where each person is in first-run onboarding.
   *
   * Appended last, like everything above it: these are positional, so inserting one anywhere else
   * silently shifts every existing call site's arguments by one.
   *
   * Absent leaves /api/me reporting no onboarding to track, which is the correct degraded
   * behaviour: a deployment that cannot read the status must not lock everybody behind a gate
   * nothing can finish.
   */
  onboardingStore?: OnboardingStore,
  /**
   * One person's standing instructions, which every built-in coworker they run is told.
   *
   * Appended last, like everything above it: these are positional, so inserting one anywhere else
   * silently shifts every existing call site's arguments by one.
   *
   * Absent leaves the routes answering 503 rather than "you have written none". The difference
   * matters on exactly this screen: a person who cannot be told what they saved would otherwise be
   * shown an empty box, and the obvious thing to do with an empty box is fill it in again.
   */
  userInstructions?: UserInstructionsStore,
  /**
   * The database behind a channel's staged and sent files: upload, fetch, delete.
   *
   * Appended last, like everything above it: these are positional, so inserting one anywhere else
   * silently shifts every existing call site's arguments by one.
   *
   * Absent leaves the routes unmounted rather than mounted and refusing every call, the same
   * degraded shape every other optional store here takes: a deployment that never built the
   * database has no door for this at all, not a locked one.
   */
  attachmentDatabase?: Database,
  /** Session-only broker for native owner-approved host folder access. */
  hostAccessBroker?: HostAccessBroker,
  /** Fresh desktop-only bearer token for the native host worker poll/result channel. */
  desktopHostToken?: string,
  /** Server-owned tools that are not MCP but use the same signed agent callback route. */
  deploymentToolCaller?: DeploymentToolCaller,
  /**
   * The broker behind apps a person connects through Composio rather than an administrator
   * registering an MCP server.
   *
   * Appended last, like everything above it: these are positional, so inserting one anywhere else
   * silently shifts every existing call site's arguments by one.
   *
   * Passed in already built, like the copilot handler and the intent router, so this module never
   * imports the vendor's package. Absent leaves the plugin surface reporting that no broker is
   * configured, which is the correct degraded behaviour: a deployment with no Composio API key has
   * no app directory to offer, rather than one that lists apps nobody can connect.
   */
  composio?: { broker: ComposioBroker; provider: BrokerProvider },
  /** Native model OAuth stays server-side; callers hold only a separate local bearer. */
  modelProviderProxy?: ModelProviderProxy,
  userPreferences?: UserPreferencesStore,
  voiceSessions?: VoiceSessionServices,
  learning?: LearningAdminDependencies,
  coworker?: {
    /** Server-side per-channel message queue (cross-device continuity). */
    channelQueue?: {
      store: ChannelQueueStore;
      hooks?: ChannelQueueRouteHooks;
    };
    /** An agent's own model and fallback list, and the catalogue each is checked against. */
    agentModels?: {
      store: AgentModelSettingsStore;
      catalogueFor: (actor: { id: string }) => Promise<OfferedCatalogue>;
    };
    /** Onboarding "About you" persistence and optional central interest forwarder (#505, #809). */
    onboarding?: {
      about?: OnboardingAboutStore;
      forwardInterest?: CentralInterestForwarder;
    };
    /** The plan suggestion and Stripe, when this deployment has billing. */
    billing?: {
      provider: BillingProvider;
      modeFor: (userId: string) => Promise<"solo" | "company">;
    };
    workspaceMode?: {
      store: WorkspaceModeStore;
      onChanged: (mode: WorkspaceMode) => Promise<void>;
      /** A channel account's mode, for the routes on one account. Absent, those routes are not gated. */
      accountMode?: AccountModeOf;
      /** What a switch to Solo would strand: other active people and open invitations. */
      blockers?: SoloBlockers;
    };
    /**
     * The durable half of Folders (#551): the registry, the company switch and the policy read.
     * Absent, the member routes keep working in the personal/local shape and the admin routes are
     * not mounted at all.
     */
    hostAccess?: {
      registry: HostAccessRegistry;
      folderGrantPolicy: (actorId: string) => Promise<FolderGrantPolicy>;
      settings: {
        get: () => Promise<{ membersCanGrantFolders: boolean }>;
        set: (value: boolean, byUserId: string) => Promise<void>;
      };
    };
    /**
     * The Bot's main conversation and its subjects (`#98`, fatia 1), for `GET
     * /api/agents/:agentId/subjects` and the `subjectCount` on the roster. The channel store owns
     * what a subject is; these two functions are its `subjects` and `countSubjects`.
     */
    subjects?: {
      list: (
        actor: AgentActor,
        agentId: string,
        query: { cursor?: string; limit?: number; archived?: boolean },
      ) => Promise<unknown>;
      count: (actor: AgentActor, agentId: string) => Promise<number>;
    };
    /**
     * The database the folder routes read (`#128` item e). Present when the deployment mounts the
     * store that owns those rows.
     */
    folders?: { database: Database };
    productTelemetry?: ProductTelemetry;
    approvals?: ApprovalService;
    /** Per-conversation Full Access request service (#744). */
    fullAccess?: FullAccessRequestService;
    /** 1:1 conversation project linking service (#746). */
    conversationProjects?: ReturnType<typeof createConversationProjectService>;
    /** Per-conversation context limit and pre-compaction STATE.md service (#760). */
    conversationContext?: ConversationContextService;
    /**
     * A thread's messages, read from the platform (#760). The context routes need the real history
     * to report usage and to run the compaction the person asked for; without it they would report
     * zero and compact nothing.
     */
    conversationHistory?: (input: {
      threadId: string;
      actorId: string;
    }) => Promise<readonly import("@ag-ui/core").Message[]>;
    /**
     * The person's own secrets: the card's answer, the list, and the change/remove pair.
     *
     * Absent, nothing about it is mounted — a deployment without a computer has no command to read a
     * secret with, so the feature has no meaning there. `materialize` is the one call that writes the
     * value on the Bot's computer and answers the path, and it is the only thing here that sees a
     * plaintext.
     */
    secrets?: {
      store: SecretStore;
      materialize: (input: {
        ownerUserId: string;
        botId: string;
        secretId: string;
        name: string;
        value: string;
        expiresAt: number;
      }) => Promise<{ path: string }>;
      /** A request reached a final state; resumes the turn that was waiting on it. */
      onResolved?: (requestId: string) => Promise<void>;
      /** A value was saved or revoked: the redactor must stop trusting its cached list (#725). */
      onChanged?: (ownerUserId: string) => void;
    };
    /** The Recorder extension's routes and guards (recorder/wiring.ts). Absent, nothing about it is mounted. */
    recorder?: RecorderExtensionDeps;
    /** A person's own OpenBot browser, with the Recorder in it already connected (browser/routes.ts). Absent, nothing
     * about it is mounted and the app shows no Browser button. */
    browser?: Omit<BrowserRouteDeps, "requireUser" | "auditStore">;
    /** A Bot's browser worked by a person: its bar and Record (browser/bot-browser.ts), under the computer routes. Absent,
     * or with no computer, nothing about it is mounted. */
    botBrowser?: Omit<
      BotBrowserRouteDeps,
      "gateway" | "auditStore" | "botName"
    >;
    /** Settings, Learning: who else's Bots use a person's own learned Skills. Absent, the screen has nothing to read. */
    personalLearning?: PersonalLearningRouteDeps;
    /**
     * Shared apps: who may use an app's one team account, and the switch that makes an app Shared.
     *
     * A field here rather than another positional parameter. Everything from `auditReader` on is
     * optional and positional, so a 37th argument is one an caller can misplace silently — the trap
     * `composio` and `connect` are both commented for. One object carries both halves because every
     * surface that needs one needs the other: the plugin routes switch modes and record approvals,
     * the approvals inbox answers requests, and publishing or assigning a Bot re-checks what it was
     * approved for. Absent, none of those surfaces exists — and nothing can turn an app Shared.
     */
    shared?: { modes: AccountModeSwitch; use: SharedUseStore };
    /** The private sign-in form and the Passwords vault. See passwords/service.ts. */
    passwords?: SignInService;
    /**
     * Create and invite people. Absent, the capability answers false and the Admin screen keeps its
     * buttons hidden rather than offering a route that 404s.
     */
    peopleProvisioning?: {
      invitations: PeopleInvitations;
      store: PeopleStore;
      passwordAuth: boolean;
      computerProviderIsolation?: "per-bot" | "per-person" | "shared" | null;
      envComputerProvider?: string;
      /** Re-count the active people after the admin creates one (#772 r2). */
      onPersonActivated?: () => unknown;
    };
    /** What the admin screen may say about transactional email. Never the key. */
    emailStatus?: { status: () => EmailStatus };
    delivery?: {
      webPush: Omit<Parameters<typeof createWebPushRoutes>[0], "requireUser">;
      authenticated: Omit<
        Parameters<typeof createDeliveryRoutes>[0],
        "requireUser"
      >;
      webhooks: Parameters<typeof createDeliveryWebhookRoutes>[0];
    };
    memory?: {
      store: MemoryStore;
      ingestion: MemoryIngestion;
      draftEdits?: DraftEditLearner;
    };
    /** One person's own model key and model, on top of the installation's. Absent, no /api/me/model-settings. */
    modelSettings?: Omit<
      Parameters<typeof createModelSettingsRoutes>[0],
      "requireUser"
    >;
    modelAccounts?: Omit<
      Parameters<typeof createModelAccountsRoutes>[0],
      "requireUser" | "company"
    >;
    /** The Claude Plan accounts, signed in with the official CLI. Absent, the route is not mounted. */
    claudeCode?: Parameters<typeof createClaudeCodeRoutes>[0]["accounts"];
    /**
     * Forget one person's held model catalogue (#456). A plan or account that appears or goes changes
     * what they can run, and the server keeps the answer for thirty seconds.
     */
    forgetActorCatalogue?: (actorId: string) => void;
    /** The xAI Plan accounts: the official `grok` CLI's device sign-in, per named account. */
    grokCode?: Parameters<typeof createGrokCodeRoutes>[0]["accounts"];
    /** The Antigravity Plan accounts: the official Google CLI's own login, per named account. */
    antigravityPlan?: Parameters<
      typeof createAntigravityPlanRoutes
    >[0]["accounts"];
    /**
     * The evidence behind proposed skills (`LEARN-LOOP`). Absent, the learning routes are not mounted.
     */
    learningForget?: Parameters<
      typeof createLearningForgetRoutes
    >[0]["learning"];
    /** Review one conversation now, from the menu or `/refine` (`#781`). Absent, the route is not mounted. */
    reviewSkillsNow?: ManualReviewRouteDeps["review"];
    /**
     * Evidence of an undone skill revision (`LEARN-LOOP`, #115, fatia 2). Absent, the undo records
     * nothing and answers exactly as before.
     */
    learningUndone?: (input: {
      ownerUserId: string;
      slug: string;
      version: string;
      threadId: string | null;
    }) => Promise<unknown>;
    /** The installation's provider/model, written to a 0600 file. Absent, no /api/admin/model-settings. */
    adminModelSettings?: Omit<
      Parameters<typeof createAdminModelSettingsRoutes>[0],
      "requireUser"
    >;
    /** A person's own model spend. Absent, no /api/usage. */
    usage?: Omit<Parameters<typeof createUsageRoutes>[0], "requireUser">;
    /** The knowledge bases, their documents and the Bot bindings. */
    knowledge?: Omit<KnowledgeRoutesDeps, "requireUser">;
    /** The same knowledge service, for the Platform MCP server's per-run tool. */
    knowledgeTools?: Pick<KnowledgeServices, "toolsFor" | "hasAnyBase">;
    /** The deployment's model spend and its two knobs. Absent, no /api/admin/usage. */
    adminUsage?: Omit<
      Parameters<typeof createAdminUsageRoutes>[0],
      "requireUser"
    >;
    proactive?: { store: ProactiveStore; engine: ProactiveEngine };
    /** Started items, each run as a task in a conversation of its own. See tasks/runner.ts. */
    tasks?: { store: TaskStore; runner: TaskRunner };
    /** Durable subagent runs and explicit continuation (#796). */
    subagents?: {
      store: SubagentRunStore;
      service: Pick<ReturnType<typeof createSubagents>, "continueRun">;
    };
    /** The Backlog beside the task board. See board/routes.ts. */
    board?: {
      store: BoardStore;
      start: BoardStart;
      /** Company mode: every member sees and edits the board. Absent, Solo. */
      company?: () => Promise<boolean>;
    };
    responsibilities?: {
      store: ResponsibilityStore;
      engine: ResponsibilityEngine;
      bindings: ResponsibilityBindingStore;
      /** Event triggers: owner management, public signed ingress and optional SES/SNS email. */
      triggers?: {
        store: TriggerStore;
        emailDomain: string | null;
        ingressRoutes: Hono;
        emailRoutes: Hono | null;
      };
    };
    groups?: GroupConversations;
    /**
     * Projects: the installation-wide grouping of Bots and conversations. Absent, `/api/projects`
     * is not mounted and the app keeps its "coming soon" state behind the capability flag.
     */
    projects?: ProjectRoutesDeps;
    /** Live Pages (#774): versioned A2UI documents with block comments and refresh routines. */
    pages?: Omit<PageRoutesDeps, "requireUser">;
    /** Office documents (#359): Word, Excel, CSV, and read-only PowerPoint in Turno. */
    office?: Omit<OfficeRoutesDeps, "requireUser">;
    emailAppPassword?: EmailAppPasswordService;
    /** Collaborative Boards (#789): React Flow + Yjs whiteboards inside projects. */
    boards?: Omit<CollaborativeBoardRoutesDeps, "requireUser">;
    /** Event-driven Automations (#684): persisted triggers, actions, and runs. */
    automations?: Omit<AutomationRoutesDeps, "requireUser">;
    teamBots?: TeamBots;
    /** Pause, reset, Activity and attention for a person's own Bots. See agents/lifecycle.ts. */
    lifecycle?: BotLifecycleServices;
    /**
     * The setup checklist Settings → Setup draws, read from this server's own
     * configuration and state. See setup/checklist.ts. Absent, `/api/setup` is not mounted.
     */
    setup?: SetupSources;
    /** The models a person may pick for a built-in Bot's run. Absent, `/api/models` is not mounted. */
    models?: ModelCatalogueReader;
    /** The actor's catalogue when connected accounts add models. Absent, `models` serves everybody. */
    modelsForActor?: (actor: AppVariables["actor"]) => ModelCatalogueReader;
    /** How many conversations are currently running for this person's session (#762). */
    activeRunsFor?: (actor: AppVariables["actor"]) => Promise<number> | number;
    /**
     * The verticals this package carries, read-only for their screens. Absent, `/api/verticals` is
     * not mounted.
     */
    verticals?: Verticals;
    /**
     * The apps' tools behind `/api/mcp`, so a Bot on another framework reaches the same Routines,
     * Backlog and memory tools a Bot on OpenBot's runner holds. Absent leaves that door as it was.
     * See mcp/apps.ts.
     */
    platformApps?: PlatformAppsOptions;
    /** The bridge's durable run journal. Absent, `/api/hermes-runs` is not mounted. */
    hermesRuns?: AgentHermesRunStore;
    /** The per-Bot profile lease the bridge takes before a run. Absent with `hermesRuns`, no lease routes. */
    hermesLeases?: HermesProfileLeaseStore;
    /** The run's learning: lease hooks, memory writes and the events store (learning/run-learning.ts). */
    hermesLearning?: RunLearning & { events: LearningStore };
    /**
     * The folder a Bot's Hermes profile writes to, for the person's view of its learning (suggested
     * skills and memories). Absent, `/api/learning/hermes` is not mounted.
     */
    hermesProfileDir?: (agentId: string) => string;
    /** Writes a Bot's Hermes profile when a run acquires its lease (see hermes-run-routes.ts). */
    hermesProfileEnsure?: (botId: string) => Promise<void>;
    hermesOAuth?: ReturnType<typeof createHermesOAuth>;
    /** Each person's pick per conversation. Absent, `/api/channels/:id/model` is not mounted. */
    modelChoices?: ModelChoices;
    /**
     * The model local Intelligence's Learning agent is pointed at on a Claude or ChatGPT plan. See
     * learning/model-endpoint.ts. Absent, nothing is mounted.
     */
    learningModel?: LearningModelEndpoint;
    /**
     * The deployment's own model, for writing a boundary from an admin's description
     * (computer/policy-translate.ts), team approval rules from one (approvals/rule-translate.ts), a
     * Bot's actions in one app from one (plugins/grant-translate.ts), the network allowlist from
     * one (admin/network-translate.ts), and for reading an admin's guidance for auto-review
     * (approvals/reviewer-guidance.ts). Absent, `/api/computers/policy-translate` is not mounted,
     * and approval rules, app actions, the network allowlist and guidance
     * say a model is needed.
     */
    boundaryWriter?: ModelCompleter;
    /**
     * What a team approval rule can name: this OpenBot's apps, their tools and its Bots
     * (approvals/rule-vocabulary.ts). Absent, `/api/approvals/team/rules/{translate,backtest,batch}`
     * are not mounted.
     */
    approvalRules?: { vocabulary: () => Promise<RuleVocabulary> };
    /**
     * Questions about the audit trail in plain English (audit-ask.ts): the deployment's own model,
     * and what a filter may name. Absent, `/api/admin/audit-events/ask` is not mounted.
     */
    auditQuestions?: {
      complete: ModelCompleter;
      vocabulary: () => Promise<AuditVocabulary>;
      /** The clock a question's "yesterday" is read against. A test fixes it; absent is now. */
      now?: () => Date;
    };
    /**
     * "What would happen if…" (what-if.ts): the deployment's own model to read a question as one
     * action, what an action may name, the stores the real deciders read, and one audit row by id
     * for "Why did this happen?". Absent, `/api/admin/what-if` is not mounted.
     */
    whatIf?: {
      complete: ModelCompleter;
      vocabulary: () => Promise<WhatIfVocabulary>;
      readers: GovernanceReaders;
      event: (id: string) => Promise<AuditEvent | null>;
    };
  },
  /**
   * Whether to offer help self-hosting, which also hides it from a deployment that pays for
   * Intelligence. Absent falls back to the operator's switch alone, so a test or a build without the
   * resolver still answers from `config.selfHostBanner` rather than asking the network.
   */
  selfHostBanner?: SelfHostBanner,
  /** A person's own linked accounts. Absent answers 503 on /api/identity. */
  identity?: IdentityStore,
  /** The GitHub sign-in callback, built by the caller; mounted behind requireUser ahead of /api/identity. */
  identityGithubCallback?: Hono<{ Variables: AppVariables }>,
  /**
   * The person's live GitHub token, refreshed by the caller's `githubTokenFor`. Absent leaves the
   * repositories route unmounted, because a deployment with no app cannot have any.
   */
  githubUserToken?: (userId: string) => Promise<{ accessToken: string }>,
  profileStore?: ProfileStore,
  /**
   * "Sign in with Google" for the deployment's model account, on the web.
   *
   * Appended last, like every optional positional parameter: a caller that does not pass it leaves
   * the capability off and the routes unmounted. The desktop app has its own loopback flow and does
   * not use this one.
   */
  googleModelOAuth?: GoogleModelOAuth,
  /**
   * The `file` parts delivered in a conversation, waiting for their turn to be written.
   *
   * Appended last, like every optional positional parameter: inserting one anywhere else silently
   * shifts every existing call site's arguments by one.
   *
   * Absent leaves every delivery stored and unannounced, which is the state `F1` shipped in: the
   * attachment is readable and the card never lights up.
   */
  deliveredParts?: DeliveredParts,
  /**
   * The computer's door to the person's TurnoGit token for one run (`github-token-routes.ts`).
   *
   * Appended last for the same positional reason as every optional parameter above. Absent, the
   * image's `gh` wrapper has no endpoint to ask and says the run token is missing; no token is
   * served. Present only where the deployment has a computer and a GitHub App.
   */
  githubToken?: {
    runTokens: Pick<RunTokens, "verify">;
    tokenFor: (userId: string) => Promise<{ accessToken: string } | null>;
    audit?: AuditStore;
    /**
     * Whether this deployment's computer is shared by every person (`describeComputerIsolation` =
     * "one shared computer"). Required; anything but `false` counts as shared, so a caller that
     * forgets it refuses rather than silently opening the lock.
     */
    sharedComputer: boolean;
    /**
     * Whether the company has one person. Absent or throwing is treated as "not alone": the route
     * refuses the shared case rather than guessing that a second person cannot exist.
     */
    companyHasOnePerson?: () => Promise<boolean>;
  },
  /**
   * The beta welcome state, per person. Appended last for the same positional reason as every
   * optional parameter above. Absent, `/api/me` has no `betaWelcomeSeenAt` and the route is not
   * mounted; the dialog then simply has nowhere to remember that it was shown.
   */
  betaStore?: BetaStore,
  /**
   * The authorization server desktop, mobile and command-line apps sign in to. Appended last for
   * the same positional reason as every optional parameter above. Absent, the metadata path answers
   * nothing and no bearer is admitted, which is the right shape for an install with no sign-in.
   */
  oauth?: OAuthProvider,
  /**
   * The beta guest list, for the admin routes. Appended last for the same positional reason as
   * every optional parameter above. Absent leaves the routes unmounted; the sign-in gate still
   * reads its own store from the caller.
   */
  betaInvites?: BetaInviteStore,
  /** The one mail transport, for approving a waitlist entry into an invitation. */
  emailService?: EmailService,
  /**
   * The account's servers and their one-time claims (#392). Appended last for the same positional
   * reason as every optional parameter above. Absent leaves `/api/servers` unmounted, which is the
   * shape of an installation whose account side is not this deployment.
   */
  accountServers?: AccountServerStore,
  /**
   * The person's own computers (#389). Absent leaves `/api/computers/devices` unmounted, which is
   * what a deployment whose `OPENBOT_COMPUTER_DEVICES` list is empty gets.
   */
  computerDevices?: {
    store: ComputerDeviceStore;
    presence: PresenceHub;
    /** How the server knows a person is still there, for the routes and the socket. */
    personRemoved?: (userId: string) => Promise<boolean>;
  },
  /**
   * The emoji on a message (#474). Absent, the reaction routes are not registered: a deployment (or a
   * test) that has not wired them has no half-working surface.
   *
   * APPENDED LAST, for the same positional reason as every optional parameter above: `createApp` is
   * called with a list of positions, and a parameter inserted in the middle shifts every store after
   * it. That is not hypothetical — adding this one beside `channelStore` made a test file hand the
   * credential service's position to the wrong store, and eight unrelated tests began failing with
   * "connection reset". `server/tests/admin-people-credentials-validation.test.ts` builds its
   * arguments by index and says so.
   */
  messageReactions?: Reactions,
  /**
   * The remote surface (#302). Absent leaves 3002 unmounted; present mounts the local device routes
   * the Mac app and the bridge use, and tells the front door which service resolves the actor.
   */
  remoteSurface?: { service: RemoteSurfaceService },
  /**
   * Two-step verification (#476). Appended last for the same positional reason as every optional
   * parameter above. Absent leaves the 2FA routes unmounted and the #302 door answering 503
   * `two_factor_required`, which is the correct degraded state for a server without the factor.
   */
  twoFactor?: TwoFactor,
  /** #501: the step key for the computer's direct acting routes. Absent leaves them as before. */
  computerSteps?: ComputerStepService,
  /**
   * The GitHub device-flow router (#571), built by the caller because it holds the credential
   * store and the sealing key. Appended last for the positional reason above.
   */
  identityGithubDevice?: Hono<{ Variables: AppVariables }>,
  /**
   * S-01 (#772): the boot assessment of `COMPUTER_PROVIDER=shared` with more than one active
   * person. Appended last for the positional reason above. Absent leaves capabilities exactly as
   * it was; present adds the reason the computer is blocked.
   */
  sharedComputerGate?: SharedComputerGate,
) {
  const app = new Hono<{ Variables: AppVariables }>();
  if (githubToken)
    app.route("/internal/computer", createGithubTokenRoutes(githubToken));
  // First, in every auth mode: a page from another website changes nothing here and opens no socket.
  // See request-trust.ts for what passes and why.
  const siteOrigins = siteOriginsFromEnvironment();
  const trustedProxies = parseTrustedProxyCidrs(
    process.env.TRUSTED_PROXY_CIDRS,
  );
  const limitClientKey = (context: Context) =>
    clientAddressForLimits({
      socketAddress: callerOf(context)?.address,
      forwardedFor: context.req.header("x-forwarded-for"),
      trustedProxies,
    });
  /*
   * How long each /api request took (#402). First, so a request refused by a later gate is measured
   * too: "the tab is slow" is sometimes "the tab is being refused slowly". Always adds
   * `Server-Timing`; the log line only where OPENBOT_API_TIMING asked for it.
   */
  app.use("/api/*", createApiTiming({ enabled: apiTimingEnabled() }));
  app.use("/api/*", async (context, next) => {
    await next();
    applyBaselineSecurityHeaders(context.res.headers);
  });
  app.use("/api/*", createOriginGuard(config, siteOrigins));
  /*
   * An app older than this server serves is answered before anything else: the refusal is about
   * the build speaking, not about who the person is, and every route behind it would fail the same
   * way. A request with no `Turno-Client` header is somebody's own integration and passes.
   */
  app.use(
    "/api/*",
    createClientVersionGate({
      minimumClients: config.minimumClients,
      downloadUrl: config.appDownloadUrl,
    }),
  );
  mountDesktopConnectionFailure(app, desktopHostToken);
  mountProviderOAuthProxy(app, modelProviderProxy);
  mountLearningModelEndpoint(app, coworker?.learningModel);

  // Pure process liveness: never touches the database, so a brief lock or pool stall does not
  // make Kubernetes restart the pod or the Mac desktop app think the server exited (#780).
  app.get("/live", (context) => context.json({ status: "ok" }));
  // Readiness / database health: verifies Postgres answers `select 1` within 3 s (#780).
  app.get("/health", async (context) => {
    if (!attachmentDatabase) return context.json({ status: "ok" });
    const ok = await checkDatabaseHealth(attachmentDatabase);
    return ok
      ? context.json({ status: "ok" })
      : context.json({ status: "degraded" }, 503);
  });
  app.route("/", createReleaseStatusRoutes());
  // The public key Bots' browsers sign their requests with, where Cloudflare and any other verifier
  // look for it. Public by design, and absent when Web Bot Auth is off. See web-bot-auth.ts.
  const webBotAuth = config.webBotAuth;
  if (webBotAuth) {
    app.get(WEB_BOT_AUTH_DIRECTORY_PATH, (context) =>
      webBotAuthDirectory(context.req.raw, webBotAuth),
    );
  }
  // Projected, never the raw runtime. config.runtime carries the Intelligence contract, including
  // INTELLIGENCE_API_KEY and the licence token, and this endpoint is reachable by anyone. Returning
  // the object wholesale would serve deployment secrets to the browser. Add fields here explicitly.
  app.get("/api/capabilities", async (context) =>
    context.json({
      mode: config.runtime.mode,
      durableHistory: config.runtime.durableHistory,
      /*
       * Whether Projects exists on this deployment. The browser has already built the screens;
       * this is what decides between them and the "coming soon" placeholder, so a server without
       * the routes answers false rather than leaving the app calling a 404.
       */
      projects: Boolean(coworker?.projects),
      pages: Boolean(coworker?.pages),
      office: Boolean(coworker?.office),
      boards: Boolean(coworker?.boards),
      /*
       * Whether the knowledge base exists on this deployment. The routes' presence is the answer,
       * so a server without them keeps the screen hidden rather than calling a 404.
       */
      knowledge: Boolean(coworker?.knowledge),
      /*
       * Whether a Bot's face can be chosen and its picture uploaded. The routes are mounted with
       * the profile store, so the store's presence is the honest answer rather than a second flag.
       */
      agentAvatar: Boolean(agentProfileStore),
      /*
       * Which learning this deployment runs: "hermes" when a Bot's Hermes profile is wired (its skills wait
       * for approval, its memories are shown), otherwise "off". The learning screen follows this answer.
       */
      learning: coworker?.hermesProfileDir ? "hermes" : "off",
      /*
       * Whether the server serves "Sign in with Google" for the model account. The first-run screen
       * draws the button only when this is true, and the route's presence is the answer: a
       * deployment without the Web client registered says false rather than offering a 404.
       */
      googleSignIn: Boolean(googleModelOAuth),
      /*
       * Whether the Admin screen may draw "Provider and default model". True when either the
       * installation's routes or a person's are mounted: the screen hides the section on a 404.
       */
      modelSettings: Boolean(
        coworker?.adminModelSettings || coworker?.modelSettings,
      ),
      /*
       * Whether a Bot may answer with an interface it wrote itself.
       *
       * Projected because the browser holds half of this capability. The runtime middleware turns a
       * generated interface into the events that paint it, and the SDK's provider registers the tool
       * that produces one; a deployment that switched the runtime half off while the browser went on
       * offering the tool would have Bots writing interfaces nothing ever draws. One flag, read by
       * both halves, so off means off.
       */
      generativeUi: config.generativeUi,
      // Whether to offer help self-hosting OpenBot. A fork running it for its own people turns it off,
      // and a deployment that pays for Intelligence never sees it. See self-host-banner.ts.
      // Never in the personal edition: one person running it for themselves is not the audience.
      selfHostBanner:
        config.edition === "personal"
          ? false
          : selfHostBanner
            ? await selfHostBanner.shown()
            : config.selfHostBanner,
      /*
       * Whether this is somebody trying OpenBot on their own machine, not an organization's
       * deployment. Onboarding reads it to explain where OpenBot can run, which only the person
       * evaluating it needs and an organization's employees should never be pitched.
       *
       * Single-user mode, not a new switch: it is already true only with no identity provider and
       * no address anybody else can reach (see `singleUserAllowed` in config.ts), which is exactly
       * a local trial, and an operator cannot forget to set it.
       */
      localEvaluation: config.singleUser,
      /*
       * Whether this deployment runs CopilotKit Intelligence. The postgres deployment keeps its
       * own conversations and memory tables, but has no Learning, recordings, trajectories or
       * subscription plans; the screens read this once instead of asking each route and drawing
       * an error when it is absent.
       */
      intelligence: config.runtime.mode !== "postgres",
      /*
       * Whether this deployment stores trajectories, which every recording joins. The postgres
       * deployment keeps its own conversations but has no Learning and nowhere for a recording to
       * go, so Record is hidden instead of failing its capture pass. Decided by the persistence,
       * never by the error a pass comes back with.
       */
      trajectories: config.runtime.mode !== "postgres",
      /*
       * Whether this OpenBot has computers for Bots at all. The gateway is the one object that
       * makes a computer call possible; without it every computer route is unmounted and the
       * browser, terminal and sign-in screens have nothing to show, so they say so instead of
       * asking a route that answers 404. Not `isolatedBots`: a shared computer is still a computer.
       */
      botComputers: Boolean(computerGateway),
      // A Bot can read the rest of a large attached file, page by page (#2876).
      attachmentsReadWhole: true,
      // A run may send its tools, context, catalog and large state pieces by SHA-256 reference (#765).
      runPartsByReference: true,
      runStateByReference: true,
      /*
       * And it may leave out the older part of its conversation (#784): the local store holds the
       * whole history and puts it back before the run. A hosted deployment has no such reader here,
       * so it says no and the browser sends its runs whole.
       */
      runHistoryByReference: Boolean(config.runtime.intelligence.local),
      /*
       * WHETHER EVERY BOT SHARES ONE COMPUTER (#405, S-01). In the team edition that means people's
       * Bots can read each other's files, which is the sentence Administration has to show. It is
       * the provider's own answer, not a second flag that could disagree with it.
       */
      computer: sharedComputerGate
        ? capabilitiesComputerState(await sharedComputerGate.snapshot())
        : { shared: config.computer?.provider === "shared" },
      // Which product this is: the app shows the personal edition's screens instead of Admin.
      edition: config.edition,
      /*
       * The oldest app releases this server serves, and where a refused app updates. Public and
       * harmless: the numbers are already in every refusal, and the app reads them to explain a
       * refusal it met before it could ask anything else.
       */
      minimumClients: config.minimumClients,
      appDownloadUrl: config.appDownloadUrl,
      /*
       * Whether the cloud paywall is actually on. The app draws T4b only here: the two switches
       * (cloud and enforce) are the server's, and the screen must not invent a third answer.
       */
      paywallEnforced: config.cloud && config.paywallEnforce,
      workspaceMode: coworker?.workspaceMode
        ? await coworker.workspaceMode.store.get()
        : config.edition === "personal"
          ? "solo"
          : "company",
      transcription: Boolean(config.transcription),
      voice: Boolean(config.voice),
      /*
       * Which identity providers this deployment can sign somebody in with.
       *
       * Ids only, never the credentials: `configuredAuthProviders` returns names, and the clients
       * and secrets behind them stay in `config.auth`, which is not projected here.
       *
       * Answered at runtime rather than baked into the build, because the container image is built
       * once and knows nothing about the deployment that will run it. A sign-in screen compiled on a
       * build machine cannot offer a provider that machine had never heard of.
       */
      authProviders: configuredAuthProviders(config.auth),
      /*
       * Whether this deployment signs people in with an email and a password. It has no OAuth
       * button, so the sign-in screen needs this to know to draw the form at all.
       */
      passwordAuth: config.auth?.password === true,
      /*
       * Whether this server serves the phone screen and the account's second factor. Their routes
       * are mounted with the provider and the two-factor service, so their presence is the
       * answer: a screen that asks without them leaves a 404 in the console on every load.
       */
      phones: Boolean(remoteSurface),
      twoFactor: Boolean(twoFactor),
      /*
       * The Admin screen draws "Create" and "Invite" only where both routes exist. A true here is
       * the server's promise that the prefix is mounted, not a hint the browser has to verify.
       */
      peopleProvisioning: Boolean(coworker?.peopleProvisioning),
      /*
       * Whether any enterprise identity provider has been registered.
       *
       * A count, not a list. The sign-in screen only needs to know whether to offer the email box
       * that routes by domain; naming the providers would tell anybody who loads the page which
       * companies use this deployment, which is not theirs to have before they sign in.
       */
      ssoConfigured:
        (config.edition === "personal" ||
          !coworker?.workspaceMode ||
          (await coworker.workspaceMode.store.get()) === "company") &&
        ((await identityProviders?.list()) ?? []).length > 0,
      /*
       * Whether an administrator requires SSO. The screen then leads with SSO and keeps social
       * sign-in only as the administrators' audited break-glass; the server refuses everybody else.
       */
      ssoRequired:
        (config.edition === "personal" ||
          !coworker?.workspaceMode ||
          (await coworker.workspaceMode.store.get()) === "company") &&
        enterpriseControls()?.snapshot()?.settings.ssoRequired === true,
    }),
  );
  /*
   * What this OpenBot offers, asked by the desktop before it signs in (`address.rs` in OpenBot
   * 1.1.0). Public on purpose: the person has no session yet, and the answer names no identity
   * provider and no version. `localEvaluation` is what tells the app this is somebody's own machine
   * rather than an organization's deployment, where there is no sign-in to connect to.
   */
  app.get("/api/v2/organizations/default/deployment", async (context) => {
    const company =
      config.edition === "personal" ||
      !coworker?.workspaceMode ||
      (await coworker.workspaceMode.store.get()) === "company";
    return context.json(
      {
        edition: config.edition,
        localEvaluation: config.singleUser,
        generativeUi: config.generativeUi,
        selfHostBanner: config.selfHostBanner,
        minimumClients: config.minimumClients,
        appDownloadUrl: config.appDownloadUrl,
        transcription: Boolean(config.transcription),
        voice: Boolean(config.voice),
        durableHistory: true,
        authProviders: configuredAuthProviders(config.auth),
        ssoConfigured:
          company && ((await identityProviders?.list()) ?? []).length > 0,
        ssoRequired:
          company &&
          enterpriseControls()?.snapshot()?.settings.ssoRequired === true,
        builtInBots: true,
        isolatedBots: config.computer
          ? deploymentCanIsolate(config.computer)
          : false,
        botComputers: Boolean(computerGateway),
        attachmentsReadWhole: true,
        runPartsByReference: true,
        runStateByReference: true,
        runHistoryByReference: Boolean(config.runtime.intelligence.local),
      },
      200,
      { "cache-control": "private, no-store" },
    );
  });
  /*
   * The app's own door into a one-person Turno (#425). Mounted only when a secret is configured:
   * an older server has no door and the app opens the page directly; a missing token file keeps
   * the door mounted and refuses, which is the "open or update the app" case.
   */
  if (config.singleUser && config.install)
    app.route("/api/install", createInstallRoutes(config.install));
  // Ahead of every route it closes, the auth handler's SSO and SCIM routes included.
  app.use("/api/*", createEditionGate(config.edition));
  /*
   * The app sign-in, before Better Auth's wildcard so `/api/auth/oauth2/*` belongs to OAuth and not
   * to Better Auth's own router. The bearer middleware is registered first: it has to see a request
   * before the route that will answer it, and it leaves `/api/auth/*` alone.
   */
  if (oauth) {
    app.use("/api/*", oauth.middleware);
    app.route("/api/auth/oauth2", oauth.routes);
    app.get("/.well-known/oauth-authorization-server/api/auth", oauth.metadata);
  }
  if (betaInvites)
    app.route(
      "/api/auth/invite",
      createBetaInviteAuthRoutes({
        store: betaInvites,
        auth,
        requestUrl: config.auth?.signupInviteRequestUrl,
        publicUrl: config.auth?.baseUrl,
      }),
    );
  if (coworker?.workspaceMode)
    app.use(
      "/api/*",
      createWorkspaceModeGate(
        config.edition,
        coworker.workspaceMode.store,
        coworker.workspaceMode.accountMode,
      ),
    );
  /*
   * Registering an identity provider is an administrator's decision, not a signed-in one.
   *
   * Better Auth's SSO plugin guards these with `sessionMiddleware`, which asks only that somebody is
   * signed in. That is the wrong bar here: registering an IdP for a domain means anybody it vouches
   * for can sign in, so a plain user reaching this could mint themselves colleagues. The routes are
   * mounted through this handler, so the check goes in front of it.
   */
  const ADMIN_ONLY_AUTH_ROUTES = new Set([
    "/api/auth/sso/register",
    "/api/auth/sso/update-provider",
    "/api/auth/sso/delete-provider",
  ]);

  const AUTH_ROUTE_EVENTS: Record<string, AuditEventType | undefined> = {
    "/api/auth/sso/register": "identity_provider.registered",
    "/api/auth/sso/delete-provider": "identity_provider.removed",
  };

  app.on(["GET", "POST"], "/api/auth/*", async (context) => {
    if (
      context.req.method === "GET" &&
      new URL(context.req.url).pathname === "/api/auth/desktop" &&
      !config.organizationAuthUrl
    ) {
      return desktopAuthPage(
        context.req.raw,
        configuredAuthProviders(config.auth),
      );
    }
    if (!auth) {
      /*
       * One person and no sign-in (OpenBot Desktop): there is no session for Sign out to end, so
       * ending it has already happened. The app no longer offers Sign out here; a page loaded
       * before that change still could, and a 503 left the person staring at "No identity provider
       * is configured." for a button that cannot fail.
       */
      if (
        config.singleUser &&
        context.req.method === "POST" &&
        new URL(context.req.url).pathname === "/api/auth/sign-out"
      )
        return context.json({ success: true });
      return context.json(
        { error: "No identity provider is configured." },
        503,
      );
    }

    if (ADMIN_ONLY_AUTH_ROUTES.has(new URL(context.req.url).pathname)) {
      const session = await auth.api.getSession({
        headers: context.req.raw.headers,
        // Fresh, not the cookie cache: a role changed a moment ago has to apply to this request.
        query: { disableCookieCache: true },
      });
      const roles = session?.user
        ? ((await roleRepository?.rolesForUser(session.user.id)) ?? [])
        : [];
      if (!roles.includes("admin")) {
        return context.json(
          { error: "Only an admin can change identity providers." },
          403,
        );
      }
    }

    const eventType =
      AUTH_ROUTE_EVENTS[new URL(context.req.url).pathname] ?? undefined;

    // Read before the handler runs, because it consumes the stream: a clone taken afterwards is of
    // a request whose body is already gone, and the row would name no provider.
    const named =
      auditStore && eventType
        ? ((await context.req.raw
            .clone()
            .json()
            .catch(() => null)) as { providerId?: unknown } | null)
        : null;

    const answer = await auth.handler(context.req.raw);

    if (auditStore && eventType && answer.ok) {
      const session = await auth.api.getSession({
        headers: context.req.raw.headers,
        query: { disableCookieCache: true },
      });
      await recordAuditEvent(auditStore, {
        eventType,
        targetType: "identity_provider",
        ...(typeof named?.providerId === "string"
          ? { targetId: named.providerId }
          : {}),
        ...(session?.user ? { actorUserId: session.user.id } : {}),
        payload: {
          ...(typeof named?.providerId === "string"
            ? { providerId: named.providerId }
            : {}),
          ...(session?.user?.email ? { by: session.user.email } : {}),
        },
      });
    }

    return answer;
  });

  const authenticationUnavailable: MiddlewareHandler<{
    Variables: AppVariables;
  }> = async (context) =>
    context.json({ error: "No identity provider is configured." }, 503);
  // One administrator, when nothing is configured to sign anybody in. Checked first, and only ever
  // true when there is no provider, so a configured deployment cannot fall back to it. Admitted only
  // from where that one person can be: see `singleUserRefusal`.
  const localRequireUser = config.singleUser
    ? createDevRequireUser(config.singleUserAccess, config.install)
    : auth && roleRepository
      ? createRequireUser(auth, roleRepository)
      : authenticationUnavailable;
  /*
   * THE REMOTE SURFACE HAS NO LOCAL ADMINISTRATOR (#302). The bridge gate on 3002 resolved the
   * person and the device before this ran; a remote request without that actor is 401, never the
   * deployment's own sign-in and never `dev-local-user`. Every other surface keeps its guard.
   */
  const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
    context,
    next,
  ) => {
    const remote = trustedRemoteActor(context.req.raw);
    if (remote) {
      context.set("actor", remote);
      return next();
    }
    if (surfaceOf(context) === "remote")
      return context.json(
        {
          error:
            "Pair this phone with your computer, and approve it there, before using Turno.",
          code: "device_not_approved",
        },
        401,
      );
    return localRequireUser(context, next);
  };
  /*
   * For `/api/me` alone (#448): a signed-in person with a role is an actor as before, and one
   * without a role is an identity. Every other route keeps `requireUser`, which refuses the second.
   */
  /*
   * THE IDENTITY PATH EXISTS ONLY WHERE GUESTS DO (#448, review point 4).
   *
   * With `ACCOUNTS_IDENTITY_ONLY` off, a signed-in person with no role is refused exactly as before
   * — `requireUser`, a 403 — and nothing here opens that. Turning the flag on is the only thing that
   * makes a role-less session mean anything, so off is genuinely today's behaviour rather than a
   * claim about it.
   */
  const guestsAllowed = config.auth?.accountsIdentityOnly === true;
  const requireIdentity = !guestsAllowed
    ? requireUser
    : config.singleUser
      ? createDevRequireUser(config.singleUserAccess, config.install)
      : auth && roleRepository
        ? createRequireIdentity(auth, roleRepository)
        : authenticationUnavailable;
  /*
   * THE PHONE'S DOOR (#302, brief 2). The account that owns the computer may have no workspace role
   * on a cloud deployment, and `requireUser` refuses it with a 403; this guard accepts the session
   * and leaves the role absent. It is passed only to `createConnectRoutes`, whose routes are the two
   * the phone needs: the signaling token and the account's computer list. In the personal edition the
   * single-user guard already knows the person, and `withAccount` copies that answer to `account`.
   */
  const requireAccount: MiddlewareHandler<{ Variables: AppVariables }> =
    config.singleUser
      ? withAccount(requireUser)
      : auth && roleRepository
        ? createRequireAccount(auth, roleRepository)
        : withAccount(requireUser);
  /*
   * Um driver para toda a aplicação: as rotas de upload, as de leitura e a entrega de arquivos de
   * um Bot precisam ver o mesmo bucket. Sem `config.files`, é `undefined` e o caminho `bytea` de
   * sempre continua inteiro.
   */
  const blobStore = createBlobStore(config.files);

  if (attachmentDatabase) {
    const waitlistStore = createWaitlistStore(attachmentDatabase);
    const appUrl =
      config.appUrl ??
      config.publicUrl ??
      config.auth?.baseUrl ??
      `http://localhost:${config.port}`;
    const waitlistNotifyAdmins =
      config.email.waitlistNotifyTo ?? config.auth?.initialAdminEmails ?? [];
    app.route(
      "/api/lista-espera",
      createWaitlistRoutes({
        store: waitlistStore,
        siteOrigins,
        limiter: createWaitlistRateLimiter(),
        clientKey: limitClientKey,
        ...(emailService
          ? {
              notify: {
                email: emailService,
                adminEmails: waitlistNotifyAdmins,
                appUrl,
              },
            }
          : {}),
      }),
    );
    const waitlistApproval =
      betaInvites && emailService
        ? createWaitlistApproval({
            invites: betaInvites,
            email: emailService,
            appUrl,
            ...(auditStore ? { auditStore } : {}),
          })
        : undefined;
    app.route(
      "/api/admin/lista-espera",
      createWaitlistAdminRoutes({
        store: waitlistStore,
        requireUser,
        ...(waitlistApproval ? { approve: waitlistApproval } : {}),
      }),
    );
    if (betaInvites && emailService)
      app.route(
        "/api/beta/invites",
        createBetaInviteResendRoutes(
          {
            store: betaInvites,
            waitlist: waitlistStore,
            email: emailService,
            appUrl,
            ...(auditStore ? { auditStore } : {}),
          },
          requireUser,
        ),
      );
  }
  // Enterprise controls: capability switches and the model allowlist in front of the routes they
  // govern, the admin screen's API, and the SCIM verbs the GET/POST auth handler above does not take.
  if (remoteSurface)
    app.route(
      "/api/remote",
      createRemoteSurfaceRoutes({
        service: remoteSurface.service,
        requireUser,
      }),
    );
  if (config.signalingUrl && config.auth?.secret)
    app.route(
      "/api/connect",
      createConnectRoutes({
        requireAccount,
        secret: config.auth.secret,
        signalingUrl: config.signalingUrl,
        ...(computerDevices
          ? { computerDevices: { heartbeat: computerDevices.store.heartbeat } }
          : {}),
        // A personal installation is the computer: the installation secret is its credential,
        // never the #389 list (which this edition deliberately does not have).
        ...(config.edition === "personal"
          ? {
              personal: {
                ownerId: DEV_ACTOR.id,
                ...(config.install ? { install: config.install } : {}),
              },
            }
          : {}),
      }),
    );
  app.use("/api/*", createEnterpriseGate(requireUser));
  if (twoFactor)
    app.route(
      "/api/account",
      createTwoFactorRoutes({
        requireUser,
        // Activation is the one part a role-less invitation account may do (#476, brief 3).
        requireAccount,
        service: twoFactor.service,
        // The same trusted-proxy resolver as every other /api limit (#772). The 2FA routes never
        // read X-Forwarded-For themselves.
        clientAddress: limitClientKey,
      }),
    );
  if (coworker?.workspaceMode)
    app.route(
      "/api/admin/workspace-mode",
      createWorkspaceModeRoutes(
        coworker.workspaceMode.store,
        config.edition,
        requireUser,
        coworker.workspaceMode.onChanged,
        coworker.workspaceMode.blockers,
      ),
    );
  if (coworker?.productTelemetry)
    app.route(
      "/api/telemetry",
      createProductTelemetryRoutes(requireUser, coworker.productTelemetry),
    );
  // Before the enterprise routes it shares a prefix with: describing a network allowlist and
  // replaying one over page visits. The list itself is still saved by `PUT /network` below.
  app.route(
    "/api/admin/enterprise/network",
    createNetworkAllowlistRoutes({
      requireUser,
      ...(coworker?.boundaryWriter
        ? { complete: coworker.boundaryWriter }
        : {}),
      ...(auditStore ? { auditStore } : {}),
      ...(auditReader ? { auditReader } : {}),
    }),
  );
  // Before `/api/admin/enterprise`, which shares the prefix: describing, previewing and saving
  // permission changes together.
  app.route(
    "/api/admin/enterprise/capabilities",
    createCapabilityChangeRoutes({
      requireUser,
      ...(coworker?.boundaryWriter
        ? { complete: coworker.boundaryWriter }
        : {}),
      ...(auditReader ? { auditReader } : {}),
    }),
  );
  app.route("/api/admin/enterprise", createEnterpriseAdminRoutes(requireUser));
  app.route("/api/admin/proactive", createProactiveAdminRoutes(requireUser));
  if (betaInvites)
    app.route(
      "/api/admin/beta-invites",
      createBetaInviteRoutes({ store: betaInvites }, requireUser),
    );
  app.on(["PUT", "PATCH", "DELETE"], "/api/auth/scim/*", (context) =>
    auth
      ? auth.handler(context.req.raw)
      : context.json({ error: "No identity provider is configured." }, 503),
  );

  app.route(
    "/api/audio",
    createDictationRoutes(
      requireUser,
      config.transcription
        ? createTranscriptionProvider(config.transcription)
        : undefined,
    ),
  );
  app.route(
    "/api/voice",
    createVoiceRoutes(
      requireUser,
      config.voice ? createVoiceProvider(config.voice) : undefined,
      channelStore,
      agentProfileStore,
      voiceSessions,
      learning?.status
        ? async (agentId) =>
            (await learning.status?.(agentId))?.configured ?? false
        : undefined,
    ),
  );

  /*
   * THE ONE ROUTE A GUEST REACHES (#448). `requireIdentity` sets `actor` for somebody with a role
   * and `identity` for somebody without one, so this route answers both and every other route keeps
   * refusing the second. `role` is omitted rather than nulled for an identity: the web reads
   * "absent" as "this account is only a sign-in" (CONTRATO-TELA.md).
   */
  app.get("/api/me", requireIdentity, async (context) => {
    /*
     * A GUEST ANSWERS HERE AND STOPS (#448). The name, the address and the id, nothing else: the
     * profile, the beta welcome and the onboarding status are a member's, and reading them by an id
     * this request does not have was the 500 the review found (`context.var.actor.id` on a request
     * whose actor is absent). One branch, so the member's answer cannot grow a field a guest would
     * then have to be filtered out of.
     */
    const identity = context.var.identity;
    if (identity) {
      return context.json({
        user: {
          id: identity.id,
          email: identity.email,
          name: identity.name ?? null,
        },
        version: config.version ?? null,
      });
    }
    const actor = context.var.actor;
    if (!actor) return context.json({ error: "Authentication required." }, 401);
    /*
     * Only a member needs somebody to ask, and only the People store knows who still administers
     * the deployment; the configuration's first address may have been revoked or demoted since.
     */
    const admin =
      actor.role === "admin" ? null : await peopleStore?.activeAdmin?.();
    return context.json({
      user: {
        ...actor,
        /*
         * WHO A MEMBER ASKS FOR AN AI ACCOUNT (#560). An administrator who still has access, by
         * display name, from the same store the People screen reads. Only the broken state asks;
         * a deployment with an AI never pays for it.
         */
        adminName: admin ? admin.name?.trim() || admin.email : null,
        ...(profileStore ? await profileStore.read(actor.id) : {}),
        ...(betaStore
          ? {
              betaWelcomeSeenAt: await betaStore.welcomeSeenAt(actor.id),
            }
          : {}),
        /*
         * Read here rather than in the guard, so only this route pays the extra query. Null means
         * this deployment does not track onboarding, which the app reads as nothing to finish;
         * a not-yet-completed status is what sends it to /onboarding.
         */
        onboarding: onboardingStore
          ? await onboardingStore.status(actor.id)
          : null,
      },
      /*
       * The OpenBot release this server runs, drawn small under the person's name. Here rather than
       * on /api/capabilities, which anybody can read: as with /release, the exact version is not
       * handed to whoever can reach the port. Null when the build has none, such as in development.
       */
      version: config.version ?? null,
    });
  });
  app.route("/api/me/profile", createProfileRoutes(requireUser, profileStore));
  if (profileStore)
    app.route(
      "/api/onboarding",
      createOnboardingRoutes(requireUser, {
        profile: profileStore,
        ...(coworker?.onboarding ?? {}),
      }),
    );
  if (coworker?.billing)
    app.route(
      "/api/billing",
      createBillingRoutes(requireUser, {
        provider: coworker.billing.provider,
        modeFor: coworker.billing.modeFor,
        appUrl:
          config.appUrl ??
          config.publicUrl ??
          config.auth?.baseUrl ??
          `http://localhost:${config.port}`,
        ...(config.stripe?.publishableKey
          ? { publishableKey: config.stripe.publishableKey }
          : {}),
        ...(betaInvites
          ? {
              fromWaitlist: async (email: string) => {
                const normalized = email.trim().toLowerCase();
                const invite = (await betaInvites.list()).find(
                  (candidate) => candidate.email === normalized,
                );
                return invite?.note?.startsWith("lista de espera:") === true;
              },
            }
          : {}),
      }),
    );
  if (betaStore)
    app.route(
      "/api/me/beta-welcome",
      createBetaRoutes({ store: betaStore, requireUser }),
    );
  /*
   * The code the desktop puts in its QR for the phone (`MOBILE-APP` #122). Signed in, because the
   * code stands for the person who asked for it.
   */
  if (auth)
    app.route(
      "/api/mobile/pairing",
      createPairingRoutes(requireUser, {
        api: auth.api as unknown as Parameters<
          typeof createPairingRoutes
        >[1]["api"],
      }),
    );
  /*
   * "Forget what you learned about me". Mounted beside the other personal routes, because it is the
   * person's own data and the id is always the session's.
   */
  if (coworker?.learningForget)
    app.route(
      "/api/learning",
      createLearningForgetRoutes({
        requireUser,
        learning: coworker.learningForget,
      }),
    );
  if (channelStore && coworker?.reviewSkillsNow)
    app.route(
      "/api/learning",
      createManualReviewRoutes(
        {
          store: channelStore,
          review: coworker.reviewSkillsNow,
        },
        requireUser,
      ),
    );
  app.post("/api/me/onboarding", requireUser, async (context) => {
    if (!onboardingStore) {
      return context.json({ error: "Onboarding is not available." }, 503);
    }

    const body = (await context.req.json().catch(() => undefined)) as
      | { step?: unknown; completed?: unknown; celebrated?: unknown }
      | undefined;

    if (body?.celebrated === true) {
      await onboardingStore.celebrate(context.var.actor.id);
    } else if (body?.completed === true) {
      await onboardingStore.complete(context.var.actor.id);
    } else if (
      typeof body?.step === "number" &&
      Number.isInteger(body.step) &&
      body.step >= 0 &&
      // The column's range — the only bound the server knows, since the wizard's length is the
      // app's fact rather than the deployment's.
      body.step <= 2_147_483_647
    ) {
      await onboardingStore.setStep(context.var.actor.id, body.step);
    } else {
      return context.json(
        {
          error:
            "Send the step to move to, completed: true, or celebrated: true.",
        },
        400,
      );
    }

    return context.json({
      onboarding: await onboardingStore.status(context.var.actor.id),
    });
  });
  /*
   * A person's own standing instructions, read and written by the person they belong to.
   *
   * `requireUser` and never `requireAdmin`, and scoped to `context.var.actor.id` rather than to
   * anything in the path or the body. There is deliberately no route here for reading somebody
   * else's or writing on their behalf: these instructions go into a prompt that then speaks as that
   * person's coworker, so a way to set them for another account would be a way to put words in
   * somebody's mouth in every channel they work in. An administrator has no business here either,
   * for the same reason.
   */
  app.route(
    "/api/settings/preferences",
    userPreferencesRoutes(requireUser, userPreferences),
  );

  /*
   * The session must match the sealed state's person, otherwise a link started by one person could
   * attach another person's GitHub account (login CSRF), so the callback requires the same session
   * as the rest of /api/identity; a missing session answers 401 rather than a redirect. Mounted
   * before the identity router so that router never sees a GET to this path; other methods fall
   * through to it and get its own 401/404.
   */
  if (identityGithubCallback) {
    app.use("/api/identity/github/callback", requireUser);
    app.route("/api/identity/github/callback", identityGithubCallback);
    /*
     * The installation's return, which deliberately has no session: the app can be installed from a
     * browser that never signed in here, and a 401 is what a person reads as "it failed". See
     * `identity/github-setup.ts` for why this is its own path rather than the callback above.
     */
    app.route(
      "/api/identity/github/setup",
      githubSetupRoutes({ appUrl: config.appUrl }),
    );
  }
  /*
   * THE DEVICE FLOW, MOUNTED BEFORE /api/identity SO THE PROVIDERS ANSWER AND THE POLL SHARE ONE
   * ROUTER (#571). requireUser runs here, outside the router: a poll can never be answered for
   * somebody who is not signed in, and the flow's own user id is checked again inside.
   */
  if (identityGithubDevice && config.githubApp?.deviceFlow) {
    app.use("/api/identity/github/device", requireUser);
    // Hono's `use` path is exact; the poll carries the sealed flow id as one more segment.
    app.use("/api/identity/github/device/*", requireUser);
    app.route("/api/identity/github/device", identityGithubDevice);
  }
  /*
   * A person's own linked accounts at outside providers (Slack, GitHub). Theirs alone: there is no
   * administrator view and no linking on somebody else's behalf. A provider is offered only when
   * its return path is wired: Slack needs the identity redeemer for the codes it issues, and GitHub
   * needs the callback mounted above, otherwise people would be sent away and back to nothing.
   */
  const githubWeb =
    identityGithubCallback && config.githubApp?.clientSecret && config.publicUrl
      ? {
          clientId: config.githubApp.clientId,
          publicUrl: config.publicUrl,
          encryptionKey: config.keyEncryptionKey,
        }
      : undefined;
  app.route(
    "/api/identity",
    identityRoutes(requireUser, identity, auditStore, {
      slackLinking: Boolean(
        coworker?.delivery?.webhooks.slack &&
          coworker.delivery.webhooks.identity,
      ),
      ...(githubWeb ? { github: githubWeb } : {}),
      githubDevice: Boolean(config.githubApp?.deviceFlow),
    }),
  );

  /*
   * What the deployment's GitHub App can reach for this person: the account, whether it is installed
   * at all, and every repository it exposes. Read with THEIR token, so it is their installations.
   *
   * A person who approved the app and never installed it reaches none, and this answers
   * `installed: false` with an empty list rather than failing: that is the state the screen has to
   * be able to say out loud, and it used to be invisible behind an account name and a Disconnect
   * button.
   */
  const githubApp = config.githubApp;
  if (githubUserToken && githubApp) {
    app.get(
      "/api/identity/github/repositories",
      requireUser,
      async (context) => {
        const actorId = context.var.actor?.id;
        if (!actorId) return context.json({ error: "Not signed in." }, 401);
        let accessToken: string;
        try {
          accessToken = (await githubUserToken(actorId)).accessToken;
        } catch {
          /*
           * NO TOKEN, NO INSTALLATION. A person who has not connected GitHub has nothing installed,
           * and the screen has to say that with its install button rather than an error sentence —
           * the same answer GitHub's own 403 produces below. Only this endpoint is flattened like
           * that, and nothing else on the page depends on it.
           */
          return context.json({
            account: null,
            installed: false,
            installUrl: githubInstallUrl(githubApp.slug),
            repositories: [],
            total: 0,
            truncated: false,
          });
        }
        try {
          const view = await githubRepositories({
            accessToken,
            appSlug: githubApp.slug,
          });
          return context.json(view);
        } catch (error) {
          console.error(
            JSON.stringify({
              type: "identity-github-repositories-failed",
              // Only the module's own fixed sentences; a vendor body could carry anything.
              reason: error instanceof Error ? error.name : "unknown",
              message: error instanceof Error ? error.message : undefined,
            }),
          );
          return context.json(
            { error: "Could not read your GitHub repositories." },
            502,
          );
        }
      },
    );
  }

  app.get("/api/settings/instructions", requireUser, async (context) => {
    if (!userInstructions) {
      return context.json(
        { error: "Standing instructions are not available." },
        503,
      );
    }

    return context.json({
      // "" is what having written none looks like to a text box, and the store's null is what it
      // looks like to a database. The translation happens once, here.
      instructions: (await userInstructions.read(context.var.actor.id)) ?? "",
    });
  });
  app.put("/api/settings/instructions", requireUser, async (context) => {
    if (!userInstructions) {
      return context.json(
        { error: "Standing instructions are not available." },
        503,
      );
    }

    const body = (await context.req.json().catch(() => undefined)) as
      | { instructions?: unknown }
      | undefined;

    if (typeof body?.instructions !== "string") {
      return context.json({ error: "Send the instructions to save." }, 400);
    }

    /*
     * The cap is the store's rule, so the store is what enforces it and this catches the refusal
     * rather than checking the length again. A second copy of `> 4000` here is a second place for
     * the number to be changed in only one of them.
     */
    let saved: string;
    try {
      saved = await userInstructions.write(
        context.var.actor.id,
        body.instructions,
      );
    } catch (error) {
      if (error instanceof InstructionsTooLongError) {
        return context.json({ error: error.message }, 400);
      }
      throw error;
    }

    /*
     * The trail records that they changed and how long they now are, NEVER what they say.
     *
     * The audit table is append-only and read by administrators, and this is a person's own note
     * about how they want to be spoken to. Recording the text would put it somewhere they cannot
     * edit it and somebody else can read it, which is not what a preferences screen promises. The
     * length is enough to answer the question a trail is for: when did this change, and to what
     * extent.
     */
    if (auditStore) {
      await recordAuditEvent(auditStore, {
        eventType: "configuration.changed",
        targetType: "user_instructions",
        targetId: context.var.actor.id,
        actorUserId: context.var.actor.id,
        payload: {
          change: saved === "" ? "instructions_cleared" : "instructions_saved",
          characters: saved.length,
          limit: INSTRUCTIONS_LIMIT,
        },
      });
    }

    return context.json({ instructions: saved });
  });
  if (learning) {
    app.route(
      "/api/admin/learning",
      createLearningRoutes(
        learning,
        requireUser,
        [
          ...(config.auth?.trustedOrigins ?? []),
          ...(config.appUrl ? [config.appUrl] : []),
        ],
        auditStore,
      ),
    );
  }
  app.get("/api/admin/status", requireUser, (context) => {
    const denied = requireAdmin(context);
    return denied ?? context.json({ status: "ok" });
  });
  if (coworker?.hermesOAuth) {
    const oauth = coworker.hermesOAuth;
    app.post(
      "/api/admin/model-accounts/chatgpt/start",
      requireUser,
      async (context) => {
        const denied = requireAdmin(context);
        if (denied) return denied;
        context.header("Cache-Control", "no-store");
        try {
          return context.json(await oauth.start());
        } catch {
          return context.json({ error: "Could not start sign-in." }, 409);
        }
      },
    );
    app.get(
      "/api/admin/model-accounts/chatgpt/poll",
      requireUser,
      async (context) => {
        const denied = requireAdmin(context);
        if (denied) return denied;
        context.header("Cache-Control", "no-store");
        return context.json(await oauth.poll());
      },
    );
    app.delete(
      "/api/admin/model-accounts/chatgpt/session",
      requireUser,
      async (context) => {
        const denied = requireAdmin(context);
        if (denied) return denied;
        context.header("Cache-Control", "no-store");
        try {
          return context.json(await oauth.cancel());
        } catch {
          return context.json({ error: "Could not cancel sign-in." }, 503);
        }
      },
    );
    app.get(
      "/api/admin/model-accounts/chatgpt",
      requireUser,
      async (context) => {
        const denied = requireAdmin(context);
        if (denied) return denied;
        context.header("Cache-Control", "no-store");
        try {
          return context.json({
            connected: await oauth.connected("openai-codex"),
          });
        } catch {
          return context.json({ error: "Account status unavailable." }, 503);
        }
      },
    );
    app.delete(
      "/api/admin/model-accounts/chatgpt",
      requireUser,
      async (context) => {
        const denied = requireAdmin(context);
        if (denied) return denied;
        context.header("Cache-Control", "no-store");
        try {
          return context.json(
            await oauth.logout("openai-codex", context.var.actor.id),
          );
        } catch {
          return context.json({ error: "Could not disconnect account." }, 503);
        }
      },
    );
  }
  if (googleModelOAuth) {
    const google = googleModelOAuth;
    /*
     * Google sends the browser here. No session middleware: the callback is a top-level navigation
     * from Google, and the unguessable state is what binds it to the administrator who started the
     * flow. Everything the handler needs is in the pending record.
     */
    app.get("/api/admin/model-accounts/google/callback", async (context) => {
      const result = await google.callback({
        state: context.req.query("state"),
        code: context.req.query("code"),
        error: context.req.query("error"),
      });
      return context.redirect(result.redirectTo, 302);
    });
    app.post(
      "/api/admin/model-accounts/google/start",
      requireUser,
      async (context) => {
        const denied = requireAdmin(context);
        if (denied) return denied;
        context.header("Cache-Control", "no-store");
        try {
          return context.json(await google.start(context.var.actor.id));
        } catch {
          return context.json({ error: "Could not start sign-in." }, 409);
        }
      },
    );
    app.get(
      "/api/admin/model-accounts/google/poll",
      requireUser,
      async (context) => {
        const denied = requireAdmin(context);
        if (denied) return denied;
        context.header("Cache-Control", "no-store");
        try {
          return context.json(await google.poll(context.var.actor.id));
        } catch {
          return context.json({ state: "failed" });
        }
      },
    );
    app.delete(
      "/api/admin/model-accounts/google/session",
      requireUser,
      async (context) => {
        const denied = requireAdmin(context);
        if (denied) return denied;
        context.header("Cache-Control", "no-store");
        try {
          return context.json(await google.cancel(context.var.actor.id));
        } catch {
          return context.json({ error: "Could not cancel sign-in." }, 503);
        }
      },
    );
    app.get(
      "/api/admin/model-accounts/google",
      requireUser,
      async (context) => {
        const denied = requireAdmin(context);
        if (denied) return denied;
        context.header("Cache-Control", "no-store");
        return context.json(await google.connected());
      },
    );
    app.delete(
      "/api/admin/model-accounts/google",
      requireUser,
      async (context) => {
        const denied = requireAdmin(context);
        if (denied) return denied;
        context.header("Cache-Control", "no-store");
        try {
          return context.json(await google.disconnect(context.var.actor.id));
        } catch {
          return context.json({ error: "Could not disconnect account." }, 503);
        }
      },
    );
  }
  app.get("/api/admin/audit-events", requireUser, async (context) => {
    const denied = requireAdmin(context);
    if (denied) {
      return denied;
    }
    if (!auditReader) {
      return context.json({ error: "Audit logging is not configured." }, 503);
    }

    try {
      const url = new URL(context.req.url);
      const format = url.searchParams.get("format");
      if (
        format !== null &&
        format !== "" &&
        format !== "json" &&
        format !== "csv"
      ) {
        return context.json(
          { error: 'Query parameter "format" must be "json" or "csv".' },
          400,
        );
      }
      /*
       * The export answers the same filtered query as the list — `eventType`,
       * `actorUserId`, `initiatorKind`, `targetType`, `targetId`, `bot`, `app`, `tool`, `effect`,
       * `intent`, `rule`, `from`, `to` — so the downloaded file and the table agree. Paging (`cursor`, `limit`) belongs to the
       * JSON list and is ignored here; the export walks every matching page up to the
       * cap in `readAuditExportRows` and names the file after the day it was pulled.
       */
      if (format === "csv") {
        const query = auditQueryFromUrl(url);
        const { events, truncated } = await readAuditExportRows(
          auditReader,
          query,
        );
        if (auditStore) {
          const { cursor: _cursor, limit: _limit, ...filters } = query;
          await recordAuditEvent(auditStore, {
            eventType: "audit.exported",
            targetType: "audit_trail",
            actorUserId: context.var.actor.id,
            payload: { format: "csv", rows: events.length, truncated, filters },
          });
        }
        const day = new Date().toISOString().slice(0, 10);
        context.header("Content-Type", "text/csv; charset=utf-8");
        context.header(
          "Content-Disposition",
          `attachment; filename="audit-events-${day}.csv"`,
        );
        // The row count it stopped at, so the page can say how much the file holds.
        if (truncated) {
          context.header("X-Audit-Export-Truncated", String(events.length));
        }
        return context.body(auditEventsToCsv(events));
      }
      return context.json(await auditReader.list(auditQueryFromUrl(url)));
    } catch (error) {
      if (error instanceof AuditQueryError) {
        return context.json({ error: error.message }, 400);
      }
      throw error;
    }
  });
  if (coworker?.auditQuestions)
    app.route(
      "/api/admin/audit-events",
      createAuditAskRoutes({
        requireUser,
        complete: coworker.auditQuestions.complete,
        vocabulary: coworker.auditQuestions.vocabulary,
        ...(coworker.auditQuestions.now
          ? { now: coworker.auditQuestions.now }
          : {}),
        ...(auditStore ? { auditStore } : {}),
      }),
    );
  if (coworker?.whatIf)
    app.route(
      "/api/admin/what-if",
      createWhatIfRoutes({
        requireUser,
        ...coworker.whatIf,
        ...(auditStore ? { auditStore } : {}),
      }),
    );
  /*
   * Who is here, and what they may do.
   *
   * Administrator-only, like every other route in this group. A plain user reading the list would
   * learn every colleague's address and when they last signed in, which is not theirs to have.
   */
  /*
   * The two write routes B2 drew. Mounted before the read so the shared prefix resolves in one
   * place; Hono matches by method and path, so the GET below keeps its page handler.
   */
  if (coworker?.peopleProvisioning) {
    app.route(
      "/api/admin/people",
      createPeopleProvisioningRoutes(coworker.peopleProvisioning, requireUser),
    );
    app.route(
      "/api/invitations",
      createInvitationAcceptRoutes({
        invitations: coworker.peopleProvisioning.invitations,
        ...(sharedComputerGate
          ? { onPersonActivated: () => sharedComputerGate.invalidate() }
          : {}),
        ...(auth
          ? {
              currentUser: async (headers: Headers) =>
                (
                  await auth.api.getSession({
                    headers,
                    query: { disableCookieCache: true },
                  })
                )?.user ?? null,
            }
          : {}),
      }),
    );
  }
  if (coworker?.emailStatus) {
    const emailStatus = coworker.emailStatus;
    app.get("/api/admin/email", requireUser, async (context) => {
      const denied = requireAdmin(context);
      if (denied) return denied;
      return context.json(emailStatusBody(emailStatus.status()));
    });
  }

  app.get("/api/admin/people", requireUser, async (context) => {
    const denied = requireAdmin(context);
    if (denied) {
      return denied;
    }
    if (!peopleStore) {
      return context.json({ error: "People are not available." }, 503);
    }

    /*
     * A page, not the deployment.
     *
     * `limit` is parsed strictly and clamped into range at the edge, against the same ceiling the
     * store enforces, so a caller cannot ask for everybody by naming a large number and a typo
     * like `12abc` is a 400 rather than a silently coerced page. `search` is what makes paging
     * usable: an administrator looking for one colleague should not have to walk pages to reach
     * them.
     */
    const url = new URL(context.req.url);
    const parsed = parsePageLimit(url.searchParams.get("limit"), MAX_PAGE);
    if (!parsed.ok) {
      return context.json({ error: parsed.error }, 400);
    }
    // An unbounded `search` becomes a `%...% ILIKE` full scan. Cap it so a multi-megabyte
    // query cannot be used as a cheap denial of service against the people table.
    const search = url.searchParams.get("search");
    if (search !== null && search.length > 200) {
      return context.json(
        { error: "A search of at most 200 characters is required." },
        400,
      );
    }

    return context.json(
      await peopleStore.list({
        ...(url.searchParams.get("search")
          ? { search: url.searchParams.get("search") as string }
          : {}),
        ...(url.searchParams.get("cursor")
          ? { cursor: url.searchParams.get("cursor") as string }
          : {}),
        ...(parsed.limit !== undefined ? { limit: parsed.limit } : {}),
      }),
    );
  });

  app.post("/api/admin/people/:userId/role", requireUser, async (context) => {
    const denied = requireAdmin(context);
    if (denied) {
      return denied;
    }
    if (!peopleStore) {
      return context.json({ error: "People are not available." }, 503);
    }

    const body = await context.req.json().catch(() => null);
    const role = (body as { role?: unknown } | null)?.role;
    if (role !== "admin" && role !== "user") {
      return context.json(
        { error: "A role of admin or user is required." },
        400,
      );
    }

    const userId = context.req.param("userId");
    const person = await peopleStore.find(userId);
    if (!person) {
      return context.json({ error: "That person is not here." }, 404);
    }

    /*
     * The configured floor wins over the screen.
     *
     * Somebody named in INITIAL_ADMIN_EMAILS is promoted again at their next sign-in whatever this
     * route writes, so allowing the demotion would produce a screen that lies until they come back.
     * Refusing says the real thing: change the deployment's configuration.
     */
    if (person.configuredAdmin && role !== "admin") {
      return context.json(
        {
          error:
            "This deployment names that address in INITIAL_ADMIN_EMAILS, so they stay an administrator. Change the configuration instead.",
        },
        409,
      );
    }

    /*
     * Nobody demotes themselves.
     *
     * An administrator who does has just locked themselves out of the screen that would undo it,
     * and on a deployment with one administrator that is the whole deployment. Somebody else with
     * the role can do it, which is the check that makes handover possible without making lockout
     * a slip of the finger.
     */
    if (context.var.actor.id === userId && role !== "admin") {
      return context.json(
        { error: "You can't remove your own admin role." },
        409,
      );
    }

    if (person.role !== role) {
      try {
        await peopleStore.setRole(userId, role);
      } catch (error) {
        /*
         * An identity-only deployment (#448) refuses every role it is not configured to give, and
         * says so as a 409 with the reason: "this deployment does not give roles" is the state of
         * the deployment, not a failure of the request.
         */
        if (error instanceof RoleRefusedError)
          return context.json({ error: error.message, code: error.code }, 409);
        throw error;
      }
      await recordPersonEvent(
        auditStore,
        context,
        "person.role_changed",
        person,
        {
          from: person.role,
          to: role,
        },
      );
    }

    return context.json({ person: await peopleStore.find(userId) });
  });

  app.post("/api/admin/people/:userId/access", requireUser, async (context) => {
    const denied = requireAdmin(context);
    if (denied) {
      return denied;
    }
    if (!peopleStore) {
      return context.json({ error: "People are not available." }, 503);
    }

    const body = await context.req.json().catch(() => null);
    const revoked = (body as { revoked?: unknown } | null)?.revoked;
    if (typeof revoked !== "boolean") {
      return context.json({ error: "revoked must be true or false." }, 400);
    }

    const userId = context.req.param("userId");
    const person = await peopleStore.find(userId);
    if (!person) {
      return context.json({ error: "That person is not here." }, 404);
    }

    // The same floor, for the same reason: removing somebody the configuration names would last
    // until their next sign-in and no longer.
    if (person.configuredAdmin && revoked) {
      return context.json(
        {
          error:
            "This deployment names that address in INITIAL_ADMIN_EMAILS, so they cannot be removed here. Change the configuration instead.",
        },
        409,
      );
    }

    // Nobody can remove themselves. An administrator who does has locked themselves out of the
    // screen that would undo it.
    if (revoked && context.var.actor.id === userId) {
      return context.json({ error: "You cannot remove your own access." }, 409);
    }

    if (person.revoked !== revoked) {
      if (revoked) {
        await peopleStore.revoke(userId, context.var.actor.id);
      } else {
        await peopleStore.restore(userId);
      }
      // A restore can make a shared computer unsafe (two active people); a revoke does not
      // unblock, because the gate is sticky until a restart (#772 r2).
      sharedComputerGate?.invalidate();
      await recordPersonEvent(
        auditStore,
        context,
        revoked ? "person.access_revoked" : "person.access_restored",
        person,
        {},
      );
    }

    if (revoked) {
      await peopleStore.retireOwned(userId, context.var.actor.id);
    }

    return context.json({ person: await peopleStore.find(userId) });
  });

  /*
   * The identity providers this deployment has registered.
   *
   * Not Better Auth's own `GET /sso/providers`, which answers with the ones the person asking
   * registered themselves. Two administrators therefore saw two different deployments: the second
   * one to open this screen found it empty and registered a provider that was already there. What is
   * registered is a fact about the deployment, so every administrator sees the same list.
   */
  app.get("/api/admin/identity-providers", requireUser, async (context) => {
    const denied = requireAdmin(context);
    if (denied) {
      return denied;
    }
    if (!identityProviders) {
      return context.json(
        { error: "Identity providers are not available." },
        503,
      );
    }

    return context.json({ providers: await identityProviders.list() });
  });

  /*
   * Remove one.
   *
   * Ours rather than Better Auth's `delete-provider`, which refuses unless the person asking is the
   * one who registered it. That leaves a provider nobody can remove as soon as the administrator who
   * set it up has left, which is the same moment somebody most needs to.
   */
  app.delete(
    "/api/admin/identity-providers/:providerId",
    requireUser,
    async (context) => {
      const denied = requireAdmin(context);
      if (denied) {
        return denied;
      }
      if (!identityProviders) {
        return context.json(
          { error: "Identity providers are not available." },
          503,
        );
      }

      const providerId = context.req.param("providerId");
      const removed = await identityProviders.remove(providerId);
      if (!removed) {
        // A screen somebody left open, or two administrators removing the same one. Saying so beats
        // reporting success for something that was not there.
        return context.json({ error: "There is no such provider." }, 404);
      }

      if (auditStore) {
        await recordAuditEvent(auditStore, {
          eventType: "identity_provider.removed",
          targetType: "identity_provider",
          targetId: providerId,
          actorUserId: context.var.actor.id,
          payload: { removedBy: context.var.actor.email },
        });
      }

      return context.json({ removed: true });
    },
  );

  app.get("/api/admin/credentials", requireUser, async (context) => {
    const denied = requireAdmin(context);
    if (denied) {
      return denied;
    }
    if (!credentialService) {
      return context.json(
        { error: "Credential storage is not configured." },
        503,
      );
    }

    return context.json({ credentials: await credentialService.list() });
  });
  app.post("/api/admin/credentials", requireUser, async (context) => {
    const denied = requireAdmin(context);
    if (denied) {
      return denied;
    }
    if (!credentialService) {
      return context.json(
        { error: "Credential storage is not configured." },
        503,
      );
    }

    const body = await context.req.json().catch(() => null);
    const input = credentialInput(body, context.var.actor.id);
    if (!input) {
      return context.json({ error: "Credential input is invalid." }, 400);
    }

    return context.json(
      { credential: await credentialService.create(input) },
      201,
    );
  });
  app.post(
    "/api/admin/credentials/:credentialId/rotate",
    requireUser,
    async (context) => {
      const denied = requireAdmin(context);
      if (denied) {
        return denied;
      }
      if (!credentialService) {
        return context.json(
          { error: "Credential storage is not configured." },
          503,
        );
      }

      const body = await context.req.json().catch(() => null);
      const input = credentialInput(body, context.var.actor.id);
      if (!input) {
        return context.json({ error: "Credential input is invalid." }, 400);
      }

      try {
        return context.json({
          credential: await credentialService.rotate({
            ...input,
            previousCredentialId: context.req.param("credentialId"),
          }),
        });
      } catch (error) {
        if (error instanceof CredentialRefusedError) {
          return context.json({ error: error.message }, error.status);
        }
        throw error;
      }
    },
  );
  app.post(
    "/api/admin/credentials/:credentialId/revoke",
    requireUser,
    async (context) => {
      const denied = requireAdmin(context);
      if (denied) {
        return denied;
      }
      if (!credentialService) {
        return context.json(
          { error: "Credential storage is not configured." },
          503,
        );
      }

      try {
        return context.json({
          credential: await credentialService.revoke(
            context.req.param("credentialId"),
            context.var.actor.id,
          ),
        });
      } catch (error) {
        // Not found or already revoked: the second click on Revoke, answered as what it is.
        if (error instanceof CredentialRefusedError) {
          return context.json({ error: error.message }, error.status);
        }
        throw error;
      }
    },
  );
  app.get("/api/admin/package", requireUser, async (context) => {
    const denied = requireAdmin(context);
    if (denied) return denied;
    if (!packageStatusReader) {
      return context.json({ error: "Tenant package is not configured." }, 503);
    }
    return context.json({ package: await packageStatusReader.active() });
  });
  /*
   * Where the worker hands a routine run back. Not under /api and not behind requireUser: the
   * worker is not a person with a session, it is another process on this deployment's own network,
   * and the shared secret below is its whole credential.
   *
   * Mounted only when a runner was built, so a deployment that never stood up a worker has no door
   * for this at all, rather than one that is mounted and permanently refuses.
   */
  if (routineRunner) {
    app.post("/internal/routines/run", async (context) => {
      const offered = context.req.header("authorization");
      const expected = config.workerSharedSecret
        ? `Bearer ${config.workerSharedSecret}`
        : null;
      /*
       * The no-secret-configured case is refused here, before any comparison, and with the exact
       * same response as a wrong secret. A deployment with no worker must not answer a guess any
       * differently than a deployment with a worker and a wrong key would.
       */
      if (!expected || !offered || !sameToken(offered, expected)) {
        /*
         * Recorded, because this is a boundary being held and every other one here leaves a row. A
         * worker with a stale or missing secret used to fail here in total silence: every routine
         * stopped firing and nothing anywhere said why, the same false negative `mcp.callback_refused`
         * exists to catch on the sibling unauthenticated boundary above.
         *
         * The reason is short and lives only in the row, never on the wire: the response below stays
         * byte-identical across all three causes on purpose (see the comment above), so this is the
         * one place the distinction is allowed to exist. The offered credential itself is never
         * recorded, not even a fragment of it.
         */
        if (auditStore) {
          try {
            await recordAuditEvent(auditStore, {
              eventType: "routines.dispatch_refused",
              targetType: "worker",
              initiator: DEPLOYMENT_INITIATOR,
              payload: {
                reason: !expected
                  ? "unconfigured"
                  : !offered
                    ? "missing-header"
                    : "mismatch",
                note: "A worker's bearer secret did not check out, so no routine run was dispatched.",
              },
            });
          } catch (error) {
            // Never fatal: the 401 above is already decided and sent. A trail that is briefly
            // unavailable is not a reason to turn a refusal into a 500.
            console.error(
              JSON.stringify({
                type: "routine-dispatch-audit-write-failed",
                error: String(error),
              }),
            );
          }
        }
        return context.json({ error: "This endpoint is the worker's." }, 401);
      }
      const body = await context.req.json().catch(() => null);
      const routineRunId = (body as { routineRunId?: unknown } | null)
        ?.routineRunId;
      // An empty id is a string and used to answer 202 Accepted while the worker swallows the
      // failure. Only a non-empty id is accepted for dispatch.
      if (typeof routineRunId !== "string" || !routineRunId.trim()) {
        return context.json({ error: "A routineRunId is required." }, 400);
      }
      /*
       * Fire and answer: the consumer needs "accepted", not the outcome. The run row in
       * `routine_runs` carries the outcome, and the consumer finishes the work item on this 202.
       * Queue retries exist for DISPATCH failures only — a failed turn is final for this firing, and
       * the fatigue rule owns it. `run()` never throws by contract; this swallow only guards against
       * that contract being wrong without turning a bug there into an unhandled rejection here.
       */
      void routineRunner.run(routineRunId).catch(() => {});
      return context.json({ accepted: true }, 202);
    });
  }
  // The chat runtime, behind the same session guard as every other API route. Mounted last so its
  // own routing under /api/runtime cannot shadow an OpenBot route declared above.
  if (copilotHandler) {
    /*
     * The runtime admits the single-user administrator by itself (`resolveRequestActor`), from a
     * request its hooks may already have copied, so the connection it came on is checked here, in
     * front of it. A Recorder bearer is not the administrator: it resolves to its own connection and
     * is refused everywhere but the capture pass.
     */
    if (config.singleUser)
      app.use(
        "/api/runtime/*",
        createSingleUserGate(
          config.singleUserAccess,
          (request) =>
            Boolean(
              request.headers
                .get("authorization")
                ?.startsWith(RECORDER_BEARER_PREFIX),
            ),
          config.install,
        ),
      );
    /*
     * The Recorder's capture pass names the Intelligence gateway's socket, and where this server
     * carries that socket with no public URL to write before it, as over a `kubectl port-forward`, the
     * address is a path. The page resolves a path against itself; the Recorder is not on the page, so
     * its pass is answered knowing this server's own origin as the Recorder reached it.
     */
    app.use("/api/runtime/*", createCapturePassOrigin(config));
    /*
     * How many conversations are answering for this person right now (#762).
     *
     * Asked by the desktop updater before it restarts, so an answer in flight is not cut off.
     * Scoped strictly to the signed-in person (`requireUser`): another session's runs are never
     * counted or disclosed. Declared after the gates above and before the runtime, which mounts at
     * the root: the route is guarded like every other one and the runtime's own routing under
     * /api/runtime cannot shadow it.
     */
    app.get("/api/runtime/active-runs", requireUser, async (context) => {
      context.header("Cache-Control", "no-store");
      const count = (await coworker?.activeRunsFor?.(context.var.actor)) ?? 0;
      return context.json({
        activeRuns:
          typeof count === "number" && Number.isFinite(count) && count > 0
            ? Math.floor(count)
            : 0,
      });
    });
    // Mounted at the ROOT with the handler carrying its own basePath. Mounting it at
    // "/api/runtime" as well double-prefixes it: Hono strips the prefix before the handler sees
    // the path, so every route lands at /api/runtime/api/runtime/* and /info 404s. The browser
    // reports that as "Runtime info request failed with status 404" and every run fails before it
    // starts, with nothing at all in the server log.
    app.route("/", copilotHandler);
    /*
     * THE OLD ADDRESS, FOR A MAC APP ALREADY INSTALLED (#403). It is the same handler under the
     * path the released app was built to call, so a person who updates the server before the app
     * keeps working. Requests are rewritten onto /api/runtime in front of the handler, because the
     * handler matches its own basePath; the body, the query and the headers travel untouched.
     *
     * REMOVER DEPOIS DA BETA DO MAC (#403).
     */
    if (config.singleUser)
      app.use(
        "/api/copilotkit/*",
        createSingleUserGate(
          config.singleUserAccess,
          (request) =>
            Boolean(
              request.headers
                .get("authorization")
                ?.startsWith(RECORDER_BEARER_PREFIX),
            ),
          config.install,
        ),
      );
    app.use("/api/copilotkit/*", createCapturePassOrigin(config));
    app.all("/api/copilotkit/*", async (context) => {
      const url = new URL(context.req.url);
      url.pathname = `/api/runtime${url.pathname.slice("/api/copilotkit".length)}`;
      return copilotHandler.fetch(
        new Request(url, context.req.raw),
        context.env,
      );
    });
  }

  /**
   * May this person act as this Bot?
   *
   * The store's own read path already applies `canAccessAgent`, so asking it for the Bot is the same
   * question the roster and the runtime ask, rather than a second copy of the rule.
   *
   * A deployment with no profile store has no agents table and therefore no private Bot to protect:
   * its Bots come from the tenant package and are public to everybody who can sign in. Answering yes
   * there keeps that deployment working without weakening one that has owners.
   */
  const canUseBot: BotAccessCheck = agentProfileStore
    ? async (actor, botId) =>
        (await agentProfileStore.get(actor, botId)) !== null
    : async () => true;

  /*
   * The person's own computers (#389). MOUNTED BEFORE `/api/computers`, which is a router of its own
   * under the same prefix: Hono matches in order, and the Bot guard there answered the device paths
   * with its own 404 (found by the app route test). Behind the session, as the rest of `/api/*`, and
   * mounted only for the people the deployment named — an empty list is a feature that is not on.
   */
  /*
   * The phone screen (#302). Mounted before `/api/computers`, which is a router of its own under
   * the same prefix, so the Bot guard never mistakes "phones" for a Bot id. The computer's window
   * uses it locally; an approved phone reaches the same paths through 3002 to approve the request
   * that is waiting, and nothing else.
   */
  if (remoteSurface)
    app.route(
      "/api/computers/phones",
      createPhoneAccessRoutes({
        service: remoteSurface.service,
        requireUser,
      }),
    );

  if (computerDevices && config.computerDeviceUserIds.length > 0)
    app.route(
      "/api/computers/devices",
      createComputerDeviceRoutes(
        computerDevices.store,
        computerDevices.presence,
        requireUser,
        {
          allowedUserIds: config.computerDeviceUserIds,
          // A person the directory removed cannot keep a socket the session would already refuse.
          personRemoved: computerDevices.personRemoved,
        },
      ),
    );

  // The Bot computer. Acting on a page needs the gateway and the policy it enforces, so both arrive
  // together or the routes are not mounted. An ungoverned computer is not a reduced feature. It is
  // the one shape of this feature that must not exist.
  if (computerGateway && computerPolicy) {
    app.route(
      "/api/computers",
      createComputerRoutes(
        computerGateway,
        computerPolicy,
        requireUser,
        // Not `canUseBot`: a Team Bot's teammates use the Bot, not its owner's signed-in computer.
        agentProfileStore ? computerAccessCheck(agentProfileStore) : canUseBot,
        pageFrames,
        auditReader,
        coworker?.botBrowser
          ? createBotBrowser({
              ...coworker.botBrowser,
              gateway: computerGateway,
              ...(auditStore ? { auditStore } : {}),
              ...(agentProfileStore
                ? {
                    botName: async (actor, botId) =>
                      (await agentProfileStore.get(actor, botId))?.name ?? null,
                  }
                : {}),
            })
          : undefined,
        auditStore,
        computerSteps,
        sharedComputerGate
          ? async () =>
              (await sharedComputerGate.isBlocked())
                ? { message: sharedComputerGate.current().message }
                : null
          : undefined,
      ),
    );
    // Beside `/policy` and named in DEPLOYMENT_ROUTES with it: the computer router's Bot guard
    // steps aside for the name, and this answers it.
    if (coworker?.boundaryWriter)
      app.route(
        "/api/computers",
        createPolicyTranslateRoutes({
          requireUser,
          complete: coworker.boundaryWriter,
          ...(auditStore ? { auditStore } : {}),
        }),
      );
  }

  if (hostAccessBroker) {
    app.route(
      "/api/host-access",
      createHostAccessRoutes({
        broker: hostAccessBroker,
        desktopToken: desktopHostToken,
        // A member's worker is a company feature; the personal app keeps the installation token.
        ...(config.edition === "team"
          ? { desktopSessionSecret: config.keyEncryptionKey }
          : {}),
        ...(coworker?.hostAccess
          ? {
              registry: coworker.hostAccess.registry,
              folderGrantPolicy: coworker.hostAccess.folderGrantPolicy,
            }
          : {}),
        // The same refreshed TurnoGit read the computer and the GitHub tool use (#570).
        ...(githubUserToken ? { githubTokenFor: githubUserToken } : {}),
        requireUser,
        canUseBot,
        /*
         * Who the person is, checked before a folder comes back to them (#426 review). Without the
         * People store the restore refuses rather than trusting the desktop's claim, which is the
         * fail-closed side of the same rule.
         */
        ...(peopleStore
          ? {
              personOf: async (userId: string) => {
                const person = await peopleStore.find(userId);
                return person
                  ? {
                      role: person.role === "admin" ? "admin" : "user",
                      revoked: person.revoked,
                    }
                  : null;
              },
            }
          : {}),
        auditStore,
        botName: agentProfileStore
          ? async (botId, actor) =>
              (await agentProfileStore.get(actor, botId))?.name ?? null
          : undefined,
        /*
         * A desktop reopening ends the host approvals that were waiting before it (#577). The
         * sentence is stored as the answer, so a Bot that asks the same thing again reads why
         * instead of finding a silent refusal. The deployment's language is the same one the
         * routine sentences use.
         */
        expireApprovals: (grantIds, before, actorId) =>
          coworker?.approvals?.expireHostApprovals(
            grantIds,
            before,
            process.env.TENANT_DEFAULT_LOCALE === "en"
              ? "This approval expired when Turno was reopened. Ask again if you still need it."
              : "A aprovação expirou quando o Turno foi reaberto. Peça de novo se ainda precisar.",
            actorId,
          ) ?? Promise.resolve(0),
      }),
    );
    if (coworker?.hostAccess) {
      app.route(
        "/api/admin/host-access",
        createHostAccessAdminRoutes({
          registry: coworker.hostAccess.registry,
          broker: hostAccessBroker,
          requireUser,
          requireAdmin,
          settings: coworker.hostAccess.settings,
          workspaceMode: async () =>
            coworker.workspaceMode
              ? coworker.workspaceMode.store.get()
              : config.edition === "personal"
                ? "solo"
                : "company",
          edition: () => config.edition,
          ...(auditStore ? { auditStore } : {}),
        }),
      );
    }
  }

  if (agentProfileStore) {
    app.route(
      "/api/agents",
      createAgentRoutes(
        agentProfileStore,
        requireUser,
        // The same stance the computer uses: a laptop legitimately talks to its own services, a hosted
        // deployment must not. Passed from configuration rather than defaulted here, so "hosted and
        // permissive" cannot happen by forgetting something.
        config.computer?.allowPrivateHosts ?? false,
        // A Bot's own refusal goes in the same trail as everything else it does.
        auditStore,
        // Addresses this deployment named, which is how a hosted one reaches an agent on its own
        // network without dropping the floor for everything else.
        config.agentEndpointAllowedHosts,
        /*
         * What the Bot's own screen needs to show, and change, which Bots it may hand work to.
         *
         * Read per request rather than captured, for the reason the desk reads it per hop: a grant
         * made a minute ago counts and one revoked a minute ago stops counting. Absent with no
         * plugin store, which is a deployment where no Bot may address any other.
         */
        pluginStore
          ? {
              enabled:
                config.handoff.maxDepth > 0 && config.handoff.maxPerRun > 0,
              reachableFrom: (agentId) =>
                pluginStore.botsReachableFrom(agentId),
              // The same answer the write path checks, read up front so the screen can say it once.
              canHandOn: (agentId) => pluginStore.agentCanHandOn(agentId),
            }
          : undefined,
        // Whether a Bot made with no address can run here. Always: with a managed Bot it runs there,
        // and without one `create` makes a `built_in` Bot that runs in this server on the person's
        // instructions, as the personal edition's Personal Assistant does. Answering "is there a
        // managed Bot" told OpenBot Desktop, which has none, that nobody could make a Bot at all.
        true,
        // The managed Bot's address, so a coworker created without an endpoint — which creation
        // stores as running at this address — can be told apart from one a person hosts.
        config.managedAgent?.endpoint?.toString(),
        coworker?.shared?.use,
        // So testing one of our own addresses knocks with the token the run will use, rather than
        // reporting a refusal for a Bot this deployment started itself.
        config.managedAgent
          ? {
              token: config.managedAgent.token,
              endpoints: [
                config.managedAgent.endpoint,
                config.managedAgent.alsoRun,
              ].filter((url): url is URL => url !== undefined),
            }
          : undefined,
        // Whether a Bot can have a computer of its own here: only where the provider makes computers.
        { available: deploymentCanIsolate(config.computer) },
        // An agent on the person's own loopback, dialled from this server's container.
        config.thisMachineHost
          ? { thisMachineHost: config.thisMachineHost }
          : undefined,
        /*
         * The token-based Claude Agent SDK harness is the Desktop's own-machine feature. A hosted
         * deployment, including a single-user one reached over the network, must refuse it at
         * creation as well as hiding it from the web catalogue.
         */
        config.singleUserAccess?.thisMachineOnly === true,
        coworker?.agentModels,
        // Ready-made agents ("Agentes prontos") are read from the same package directory as the rest.
        // A template that ships a skill gets it written as the person's own copy on install.
        {
          directory: config.tenantPackageDirectory,
          ...(pluginStore
            ? {
                installSkill: (input) =>
                  pluginStore.installTemplateSkill(input),
              }
            : {}),
          // Installs and rating on the cards: off until `OPENBOT_TEMPLATE_STATS=true` (the beta).
          ...(config.templateStats && auditReader?.templateInstalls
            ? { stats: { installs: auditReader.templateInstalls } }
            : {}),
        },
        coworker?.workspaceMode?.store ??
          (config.edition === "personal"
            ? { get: async () => "solo" as const }
            : undefined),
        /*
         * The Bot's main conversation and its subjects (`#98`, fatia 1). Present only when the
         * deployment mounts the channel store; absent, the route answers 404 and the sidebar's
         * `subjectCount` is simply not in the payload.
         */
        coworker?.subjects,
      ),
    );
    /*
     * A person's folders of agents (`#128` item e). Mounted beside the roster, because a folder is an
     * arrangement of that roster and nothing else: the owner is always the session's, and there is no
     * route that takes a person as a parameter. Present when the app was given a database, like the
     * other routes that read rows directly.
     */
    if (coworker?.folders) {
      app.route(
        "/api/agent-folders",
        createAgentFolderRoutes({
          database: coworker.folders.database,
          requireUser,
        }),
      );
      /*
       * The import screen's dry run (`#232`). The package comes already normalized from the
       * person's computer; this route only plans and reads. It shares the folders database because
       * that is the same server database the plan reads, and it is mounted here where that store is
       * in scope.
       */
      app.route(
        "/api/imports",
        createImportRoutes({
          database: coworker.folders.database,
          requireUser,
        }),
      );
      app.route(
        "/api/feedback",
        createFeedbackRoutes({
          store: createFeedbackStore(coworker.folders.database),
          requireUser,
        }),
      );
      app.route(
        "/api/me/sidebar",
        createSidebarPreferenceRoutes({
          store: createSidebarPreferenceStore(coworker.folders.database),
          requireUser,
        }),
      );
      /*
       * The agent column's own arrangement. A separate route from the menu's because it is a
       * different list, saved by a different gesture, and one must not overwrite the other.
       */
      app.route(
        "/api/me/agent-list",
        createAgentListPreferenceRoutes({
          store: createAgentListPreferenceStore(coworker.folders.database),
          requireUser,
          listAgentIds: async (actor) =>
            (await agentProfileStore.list(actor)).map((agent) => agent.id),
        }),
      );
    }
    // Choosing a coworker for an untagged message needs the same permission-filtered roster the
    // agents routes read, so it is mounted here where that store is in scope. Only when a router was
    // configured; without one the composer keeps sending untagged messages to the default.
    if (intentRouter) {
      app.route(
        "/api/route",
        createRoutingRoutes(
          createCoworkerRoutingService({
            store: agentProfileStore,
            router: intentRouter,
            auditStore,
            skillsFor: pluginStore
              ? async (agentId) =>
                  (await pluginStore.listForAgent(agentId)).skills.map(
                    (skill) => skill.slug,
                  )
              : undefined,
            /*
             * Which vendors each coworker holds tools for, so the router weighs what a coworker can
             * reach and not only what somebody wrote it was for. Only when there is a plugin store to
             * ask: a deployment with no connectors routes exactly as it did.
             */
            reachableSystems: pluginStore
              ? async (agentId) => {
                  const granted = await pluginStore.listForAgent(agentId);
                  return [
                    ...new Set(
                      granted.tools.map(
                        (tool) =>
                          tool.toolName.replace(/^mcp__/, "").split("__")[0] ??
                          tool.toolName,
                      ),
                    ),
                  ];
                }
              : undefined,
          }),
          requireUser,
        ),
      );
    }
  }

  if (
    coworker?.fullAccess ||
    coworker?.conversationProjects ||
    coworker?.conversationContext
  ) {
    const conversationHistory = coworker.conversationHistory;
    const conversationLogicRoutes = createConversationLogicRoutes({
      fullAccess: coworker.fullAccess,
      projects: coworker.conversationProjects,
      context: coworker.conversationContext,
      ...(attachmentDatabase
        ? {
            authorizeThread: async (
              threadId: string,
              actor: { id: string; role: string },
            ) => {
              const rows = await attachmentDatabase
                .select({ userId: channelMemberships.userId })
                .from(intelligenceChannelMappings)
                .innerJoin(
                  channels,
                  eq(channels.id, intelligenceChannelMappings.channelId),
                )
                .innerJoin(
                  channelMemberships,
                  and(
                    eq(channelMemberships.channelId, channels.id),
                    eq(channelMemberships.userId, actor.id),
                  ),
                )
                .where(
                  and(
                    eq(intelligenceChannelMappings.threadId, threadId),
                    isNull(channels.deletedAt),
                  ),
                )
                .limit(1);
              return rows.length > 0;
            },
          }
        : {}),
      ...(conversationHistory
        ? {
            resolveConversationMessages: async (
              threadId: string,
              actor: { id: string },
            ) => ({
              messages: await conversationHistory({
                threadId,
                actorId: actor.id,
              }),
            }),
          }
        : {}),
    });
    const actorOf = (context: Context<{ Variables: AppVariables }>) => {
      const actor = context.var.actor;
      if (!actor) return undefined;
      const viaApiToken = /^Bearer\s+oba_/i.test(
        (context.req.header("authorization") ?? "").trim(),
      );
      return { id: actor.id, role: actor.role, viaApiToken };
    };
    // Mounted before `/api/channels` so `/api/channels/linkable-projects` and
    // `/api/channels/:channelId/project` are not shadowed by `/api/channels/:id`.
    // The routes are one fetch switch, so each path is registered explicitly rather than a
    // catch-all that would shadow the channel routes below.
    const conversationPaths = [
      "/api/approvals/full-access/*",
      "/api/channels/linkable-projects",
      "/api/channels/:channelId/project",
      "/api/conversations/*",
    ];
    for (const path of conversationPaths) app.use(path, requireUser);
    for (const path of conversationPaths)
      app.all(path, (context) =>
        conversationLogicRoutes.fetch(context.req.raw, actorOf(context)),
      );
  }

  if (channelStore) {
    const goalGaps = createPersistentGoalGapStore(
      attachmentDatabase ? { database: attachmentDatabase } : undefined,
    );
    app.route(
      "/api/channels",
      createChannelRoutes(
        channelStore,
        requireUser,
        channelEvents,
        auditStore,
        userPreferences,
        // The emoji follow the conversation (#474): a deleted group takes its reactions with it.
        messageReactions,
        goalGaps,
      ),
    );
  }

  if (coworker?.channelQueue) {
    app.route(
      "/api/channels",
      createChannelQueueRoutes(
        coworker.channelQueue.store,
        requireUser,
        coworker.channelQueue.hooks,
      ),
    );
  }

  if (attachmentDatabase) {
    /*
     * `bodyLimit` sits in front of the upload route itself, not beside the mount below: the handler
     * in channels/attachments.ts calls `file.arrayBuffer()` before it has looked at a single byte of
     * size, so an unbounded body is read into memory in full before anything gets the chance to
     * refuse it. A person (or an attacker) posting a 2GB body would have it buffered in RAM before
     * the 413 the handler already knows how to return. `MAX_PDF_BYTES` is the largest thing this
     * route could ever legitimately accept — a document is refused smaller, inside the handler,
     * once the sniffed type is known — so refusing anything larger at the door costs nothing a real
     * upload was ever going to use.
     *
     * The ceiling is `UPLOAD_BODY_LIMIT_BYTES` and not `MAX_PDF_BYTES` itself because THIS GATE
     * MEASURES A DIFFERENT THING FROM EVERY OTHER ONE. See that constant.
     */
    const channelAttachments = new Hono<{ Variables: AppVariables }>();
    channelAttachments.use(
      "*",
      bodyLimit({
        maxSize: uploadBodyLimitBytes(config.files),
        /*
         * THE REFUSAL AT THE DOOR HAS TO LOOK LIKE THE HANDLER'S OWN.
         *
         * hono's default `onError` answers with the plain string "Payload Too Large". The composer
         * (app/src/components/channels/composer/attachments.ts) reads `{ error }` off every failed
         * upload and falls back to a generic `Could not upload "<name>"` when the body will not
         * parse as JSON — so the default body cost the person the one sentence that would have told
         * them what went wrong, on the single refusal where the reason is both knowable and
         * actionable. This is the same `{ error }` shape and the same number the handler's own 413
         * names, so the two paths are indistinguishable from the outside.
         *
         * THE FILENAME AND THE KIND ARE BOTH DELIBERATELY ABSENT, and for the same reason: nothing
         * has parsed the multipart body at this point, which is the entire reason this middleware
         * runs ahead of the handler. The handler's sentences can say `'notes.txt' is larger than the
         * 10MB limit for files` because by then it has sniffed the bytes. This one cannot, and must
         * not guess — a 19MB document refused here as being over "the 20MB limit for PDFs" would
         * send somebody off to shrink it to 9MB, whereupon the handler would refuse it a second time
         * with a different number. So the sentence names the only thing that is true of every body
         * this gate rejects: none of them can be under the largest ceiling the route has.
         */
        onError: (context) =>
          context.json(
            {
              // The same rounding as `megabytes` in channels/attachments.ts, so the door and the
              // handler name one limit in one voice. With a bucket, the largest ceiling is 100 MB.
              error: `That upload is larger than the ${
                (config.files ? MAX_OBJECT_BYTES : MAX_PDF_BYTES) /
                (1024 * 1024)
              }MB limit.`,
            },
            413,
          ),
      }),
    );
    channelAttachments.route(
      "/",
      createChannelAttachmentRoutes(attachmentDatabase, requireUser, {
        ...(blobStore ? { store: blobStore } : {}),
      }),
    );
    /*
     * The files a Bot delivers (`F1`): the same channel-scoped shape, on its own router so the
     * upload body limit above does not apply to a read.
     */
    channelAttachments.route(
      "/",
      createDeliveredFileRoutes(attachmentDatabase, requireUser, {
        ...(blobStore ? { store: blobStore } : {}),
      }),
    );
    app.route("/api/channels", channelAttachments);

    app.route(
      "/api/attachments",
      createAttachmentRoutes(attachmentDatabase, requireUser, {
        ...(blobStore ? { store: blobStore } : {}),
      }),
    );
    /*
     * The Library (#325): a read over the same attachments, and the person's folders. It needs no
     * second store and no knowledge services; the bytes stay where they are and the download links
     * go back through `/api/attachments`.
     */
    app.route(
      "/api/library",
      createLibraryRoutes({ database: attachmentDatabase, requireUser }),
    );
    app.route(
      "/api/search",
      createGlobalSearchRoutes({ database: attachmentDatabase, requireUser }),
    );
    /*
     * The Calendar (#328): routine occurrences, past runs and task due dates for one person. It
     * reads the stores directly, so it mounts wherever the database is already here; the board's
     * company mode decides whether shared cards are in reach.
     */
    app.route(
      "/api/calendar",
      createCalendarRoutes({
        database: attachmentDatabase,
        requireUser,
        company: coworker?.board?.company,
      }),
    );
  }

  if (routineStore) {
    app.route(
      "/api/routines",
      createRoutineRoutes(routineStore, requireUser, {
        runner: routineRunner,
        auditStore,
        channels: channelStore,
      }),
    );
  }

  if (attachmentDatabase && agentProfileStore) {
    app.route(
      "/api/me/teams",
      createAgentTeamRoutes(
        createAgentTeamStore(attachmentDatabase, agentProfileStore),
        requireUser,
      ),
    );
  }

  if (coworker?.delivery) {
    app.route(
      "/api/delivery/webhooks",
      createDeliveryWebhookRoutes(coworker.delivery.webhooks),
    );
    app.route(
      "/api/delivery",
      createDeliveryRoutes({ ...coworker.delivery.authenticated, requireUser }),
    );
    app.route(
      "/api/push",
      createWebPushRoutes({ ...coworker.delivery.webPush, requireUser }),
    );
  }
  if (coworker?.recorder) {
    app.route(
      "/api/recorder",
      createRecorderRoutes({
        ...coworker.recorder,
        // A Disconnect in Settings, Browsers reaches the person's own OpenBot browser at once.
        ...(coworker.browser
          ? { onRevoked: browserConnectionRevoked(coworker.browser) }
          : {}),
        requireUser,
        requireRecorder: createRequireRecorder(
          coworker.recorder.resolve,
          coworker.recorder.onRefused,
        ),
        auditStore,
      }),
    );
  }
  if (coworker?.browser)
    app.route(
      "/api/browser",
      createBrowserRoutes({ ...coworker.browser, requireUser, auditStore }),
    );
  if (coworker?.personalLearning)
    app.route(
      "/api/settings/learning",
      createPersonalLearningRoutes(
        { ...coworker.personalLearning, auditStore },
        requireUser,
      ),
    );
  if (coworker?.lifecycle)
    app.route(
      "/api/bots",
      createBotLifecycleRoutes(coworker.lifecycle, requireUser),
    );
  /*
   * The account's servers (#392). The directory and the claim live with the deployment's own
   * database, so they are mounted whenever this app has one, not only when a coworker is wired.
   */
  if (accountServers)
    app.route(
      "/api/servers",
      // The configured public address, so the install command never names an `http` or loopback
      // origin (#392, #103). The request is only used when it is already a public host.
      createAccountServerRoutes(accountServers, requireUser, {
        appUrl: config.appUrl,
        publicUrl: config.publicUrl,
      }),
    );
  /*
   * THE ONE-LINE INSTALL, SERVED FROM THIS DEPLOYMENT (#392).
   *
   * The claim's answer names `curl -fsSL <origin>/install-server.sh | TURNO_CLAIM=... sh`, and this
   * is where that address lands. The file is the repository's own `scripts/install-server.sh`, read
   * from the image at start rather than copied into this file: one source of truth with the script
   * that is tested, and a deployment that serves exactly what its commit shipped.
   *
   * Public and cacheable for a short while: it holds no secret — the claim travels in the person's
   * own environment — and a server being installed has no session to present.
   */
  app.get("/install-server.sh", async (context) => {
    let script: string;
    try {
      script = await readFile(
        join(import.meta.dir, "..", "..", "scripts", "install-server.sh"),
        "utf8",
      );
    } catch {
      return context.json({ error: "install_script_unavailable" }, 503);
    }
    return new Response(script, {
      headers: {
        ...BASELINE_SECURITY_HEADERS,
        "content-type": "text/x-shellscript; charset=utf-8",
        // Five minutes: long enough for a screen and for a retry, short enough that a fix ships.
        "cache-control": "public, max-age=300",
      },
    });
  });
  /*
   * Signed in, unlike `/api/capabilities`, which anybody can read. The checklist names what this
   * deployment has and lacks, and for an admin which variables would close a gap, which is not a
   * visitor's to have before they sign in.
   */
  if (coworker?.setup)
    app.route("/api/setup", createSetupRoutes(coworker.setup, requireUser));
  if (coworker?.models)
    app.route(
      "/api/models",
      createModelRoutes(coworker.models, requireUser, coworker.modelsForActor),
    );
  if (coworker?.verticals)
    app.route(
      "/api/verticals",
      createVerticalRoutes(coworker.verticals, requireUser),
    );
  if (coworker?.modelChoices)
    app.route(
      "/api/channels",
      createModelChoiceRoutes(coworker.modelChoices, requireUser),
    );
  if (coworker?.groups)
    app.route("/api/groups", createGroupRoutes(coworker.groups, requireUser));
  if (coworker?.pages)
    app.route(
      "/api/pages",
      createPageRoutes({ ...coworker.pages, requireUser }),
    );
  if (coworker?.office) {
    const fallbackComplete =
      coworker.pages?.complete ?? coworker.boundaryWriter;
    app.route(
      "/api/office",
      createOfficeRoutes({
        ...coworker.office,
        ...(!coworker.office.complete && fallbackComplete
          ? { complete: (prompt) => fallbackComplete(prompt) }
          : {}),
        requireUser,
      }),
    );
  }
  if (coworker?.boards)
    app.route(
      "/api/boards",
      createCollaborativeBoardRoutes({ ...coworker.boards, requireUser }),
    );
  if (coworker?.automations)
    app.route(
      "/api/automations",
      createAutomationRoutes({ ...coworker.automations, requireUser }),
    );
  if (coworker?.projects)
    app.route(
      "/api/projects",
      createProjectRoutes(
        {
          ...coworker.projects,
          // Somebody of this deployment, by the same store Admin › People reads (#409).
          ...(peopleStore
            ? {
                personExists: async (userId: string) =>
                  (await peopleStore.find(userId)) !== null,
              }
            : {}),
        },
        requireUser,
      ),
    );
  if (coworker?.teamBots)
    app.route(
      "/api/team-bots",
      createTeamBotRoutes(coworker.teamBots, requireUser, coworker.shared?.use),
    );
  /*
   * BEFORE `/api/approvals`, which would otherwise take every path under it and answer 404 for
   * these. Needs the trail as well as the store: approving a Bot's use of a team account is a
   * decision somebody must be able to find later.
   */
  if (coworker?.shared && auditStore)
    app.route(
      "/api/approvals/shared-use",
      createSharedUseRoutes(coworker.shared.use, requireUser, auditStore),
    );
  // Before `/api/approvals` for the same reason: describing, replaying and saving team rules together.
  if (coworker?.approvals && coworker.approvalRules)
    app.route(
      "/api/approvals/team/rules",
      createApprovalRuleDraftRoutes({
        requireUser,
        service: coworker.approvals,
        vocabulary: coworker.approvalRules.vocabulary,
        ...(coworker.boundaryWriter
          ? { complete: coworker.boundaryWriter }
          : {}),
        ...(auditStore ? { auditStore } : {}),
        ...(auditReader ? { auditReader } : {}),
      }),
    );
  // Before `/api/approvals` too: the admin's guidance for auto-review, checked, replayed and saved.
  if (coworker?.approvals)
    app.route(
      "/api/approvals/team/guidance",
      createReviewerGuidanceRoutes({
        requireUser,
        service: coworker.approvals,
        ...(coworker.boundaryWriter
          ? { complete: coworker.boundaryWriter }
          : {}),
      }),
    );
  if (coworker?.approvals)
    app.route(
      "/api/approvals",
      createApprovalRoutes(
        coworker.approvals,
        requireUser,
        hostAccessBroker
          ? {
              list: async (actorId) => hostAccessBroker.listUndos(actorId),
              undo: async (actorId, undoId) =>
                hostAccessBroker.undo(actorId, undoId),
            }
          : undefined,
        coworker.fullAccess,
      ),
    );
  if (coworker?.passwords) {
    app.route(
      "/api/sign-in-requests",
      createSignInRoutes(
        coworker.passwords,
        requireUser,
        // A sign-in is typed into the Bot's computer, so it answers to the same rule.
        agentProfileStore ? computerAccessCheck(agentProfileStore) : canUseBot,
      ),
    );
    app.route(
      "/api/passwords",
      createPasswordRoutes(coworker.passwords, requireUser),
    );
  }
  if (coworker?.secrets) {
    // Two mounts, two routers: the cards at one prefix, the saved secrets at another.
    const secrets = createSecretRoutes(
      coworker.secrets.store,
      requireUser,
      agentProfileStore ? computerAccessCheck(agentProfileStore) : canUseBot,
      coworker.secrets.materialize,
      coworker.secrets.onResolved,
      auditStore,
      coworker.secrets.onChanged,
    );
    app.route("/api/secret-requests", secrets.requests);
    app.route("/api/secrets", secrets.vault);
  }
  if (coworker?.proactive)
    app.route(
      "/api/proactive",
      createProactiveRoutes(
        coworker.proactive.store,
        coworker.proactive.engine,
        requireUser,
      ),
    );
  if (coworker?.tasks)
    app.route(
      "/api/tasks",
      createTaskRoutes(
        coworker.tasks.store,
        coworker.tasks.runner,
        requireUser,
      ),
    );
  if (coworker?.subagents)
    app.route(
      "/api/subagents",
      createSubagentRoutes({
        store: coworker.subagents.store,
        subagents: coworker.subagents.service,
        requireUser,
      }),
    );
  if (coworker?.board)
    app.route(
      "/api/board",
      createBoardRoutes(
        coworker.board.store,
        coworker.board.start,
        requireUser,
        coworker.board.company,
      ),
    );
  if (coworker?.memory)
    app.route(
      "/api/memory",
      createMemoryRoutes(
        coworker.memory.store,
        coworker.memory.ingestion,
        requireUser,
        coworker.memory.draftEdits,
        canUseBot,
      ),
    );
  /*
   * The Claude Plan accounts: the official CLI's own login, per named account. A route of its own,
   * because it is not a Hermes pool credential and never reads one.
   */
  if (coworker?.claudeCode) {
    app.route(
      "/api/me/claude-code",
      createClaudeCodeRoutes({
        accounts: coworker.claudeCode,
        requireUser,
        // A plan connected or removed changes that person's catalogue (#456).
        onAccountsChanged: (actorId) =>
          coworker.forgetActorCatalogue?.(actorId),
      }),
    );
  }
  /*
   * The xAI Plan accounts: the official `grok` CLI's own device sign-in, per named account. A route
   * of its own, like the Claude one, because it is not a Hermes pool credential.
   */
  if (coworker?.grokCode) {
    app.route(
      "/api/me/grok",
      createGrokCodeRoutes({
        accounts: coworker.grokCode,
        requireUser,
      }),
    );
  }
  /*
   * The Antigravity Plan accounts: the official Google CLI's own login, per named account, with
   * the binary downloaded on demand and verified against the lock.
   */
  if (coworker?.antigravityPlan) {
    app.route(
      "/api/me/antigravity-plan",
      createAntigravityPlanRoutes({
        accounts: coworker.antigravityPlan,
        requireUser,
        onAccountsChanged: (actorId) =>
          coworker.forgetActorCatalogue?.(actorId),
      }),
    );
  }
  if (coworker?.modelAccounts) {
    app.route(
      "/api/me/model-accounts",
      createModelAccountsRoutes({
        ...coworker.modelAccounts,
        requireUser,
        company: false,
        // The person's Claude Plan accounts, listed and read beside the Hermes ones.
        ...(coworker.claudeCode ? { claudeCode: coworker.claudeCode } : {}),
        ...(coworker.grokCode ? { grokCode: coworker.grokCode } : {}),
        // The plan logins are Hermes', served from this deployment's own runtime, so they work in
        // every mode. See `subscriptions` in model-accounts/routes.ts.
        subscriptions: () => true,
      }),
    );
    app.route(
      "/api/admin/model-accounts",
      createModelAccountsRoutes({
        ...coworker.modelAccounts,
        requireUser,
        company: true,
        // The CEO's Claude subscription serves a company of one person (#231); the second person
        // ends the sharing (#204). The people store decides, and absent means "do not share".
        ...(coworker.claudeCode ? { claudeCode: coworker.claudeCode } : {}),
        ...(peopleStore
          ? {
              companyAlone: () => companyHasOnePerson(peopleStore),
            }
          : {}),
        subscriptions: () => true,
      }),
    );
  }
  if (coworker?.modelSettings)
    app.route(
      "/api/me/model-settings",
      createModelSettingsRoutes({ ...coworker.modelSettings, requireUser }),
    );
  if (coworker?.adminModelSettings)
    app.route(
      "/api/admin/model-settings",
      createAdminModelSettingsRoutes({
        ...coworker.adminModelSettings,
        requireUser,
      }),
    );
  if (coworker?.usage)
    app.route(
      "/api/usage",
      createUsageRoutes({ ...coworker.usage, requireUser }),
    );
  if (coworker?.adminUsage)
    app.route(
      "/api/admin/usage",
      createAdminUsageRoutes({ ...coworker.adminUsage, requireUser }),
    );
  if (coworker?.knowledge)
    app.route(
      "/api/knowledge",
      createKnowledgeRoutes({ ...coworker.knowledge, requireUser }),
    );
  if (coworker?.responsibilities) {
    const { store, engine, bindings } = coworker.responsibilities;
    app.route(
      "/api/responsibilities",
      createResponsibilityRoutes(
        store,
        engine,
        requireUser,
        bindings,
        coworker.responsibilities.triggers,
        coworker.shared?.use,
      ),
    );
    if (coworker.responsibilities.triggers) {
      app.route(
        "/api/events/triggers",
        coworker.responsibilities.triggers.ingressRoutes,
      );
      if (coworker.responsibilities.triggers.emailRoutes)
        app.route(
          "/api/events/email",
          coworker.responsibilities.triggers.emailRoutes,
        );
    }
    app.route(
      "/api/events/github",
      createGithubResponsibilityRoutes({
        bindingFor: bindings.githubBindingFor,
        ingest: (event) => engine.ingest(event),
      }),
    );
  }

  if (componentStore) {
    app.route(
      "/api/components",
      createComponentRoutes(
        componentStore,
        requireUser,
        auditStore,
        canUseBot,
        sandboxedStore,
      ),
    );
  }

  if (coworker?.emailAppPassword) {
    app.route(
      "/api/plugins/email-app-password",
      createEmailAppPasswordRoutes({
        service: coworker.emailAppPassword,
        requireUser,
      }),
    );
  }

  if (pluginStore) {
    // Describing what one Bot may do in one app, and replaying it. The save is the grants route's own.
    app.route(
      "/api/plugins",
      createAppGrantDraftRoutes({
        requireUser,
        store: pluginStore,
        ...(coworker?.boundaryWriter
          ? { complete: coworker.boundaryWriter }
          : {}),
        ...(auditStore ? { auditStore } : {}),
        ...(auditReader ? { auditReader } : {}),
      }),
    );
    app.route(
      "/api/plugins",
      createPluginRoutes(
        pluginStore,
        requireUser,
        canUseBot,
        {
          encryptionKey: config.keyEncryptionKey,
          /*
           * Whether the person a consent was started for still has access, asked when the callback
           * lands rather than when the flow began.
           *
           * The callback carries no session — identity comes from the state — so this is where the
           * question gets asked at all. `find` answers both halves of it: no row means a user id that
           * names nobody, and `revoked` means an administrator removed them while they were away at
           * the vendor. Either way there is no live person for a fresh refresh token to belong to.
           *
           * No people store means this deployment cannot answer the question, so it refuses rather
           * than assuming yes. It also cannot remove anybody, which is exactly why guessing here
           * would be a hole nothing else closes.
           */
          personHasAccess: async (userId) => {
            if (!peopleStore) return false;
            const person = await peopleStore.find(userId);
            return person !== undefined && !person.revoked;
          },
          personRole: async (userId) => {
            if (!peopleStore) return null;
            const person = await peopleStore.find(userId);
            if (!person || person.revoked) return null;
            return person.role === "admin" ? "admin" : "user";
          },
          // The deployment-wide fallback a Bot may present, as a yes or no. The secret itself stays
          // in config and is checked in `/api/agent-tools/call`; the surface only needs to know
          // whether a Bot without its own credential has any way to call back.
          botsMayCallBack: Boolean(config.agentToolToken),
          publicUrl: config.publicUrl,
          appUrl: config.appUrl,
        },
        composio,
        coworker?.shared,
        /*
         * The evidence of an undone skill revision (`LEARN-LOOP`, #115). Absent when the deployment
         * has no learning store, and then the undo answers exactly as before.
         */
        coworker?.learningUndone
          ? { onSkillUndone: coworker.learningUndone }
          : {},
      ),
    );
  }

  /*
   * Where a framework Bot runs a tool.
   *
   * A Bot that runs its own loop, in its own process, is the honest shape: the run does not need a
   * browser and does not stop when one closes. What it must not have is a route to a vendor that
   * goes around this deployment, so it calls here and this calls the plugin store, which asks the
   * same two questions it asks of everything else and writes the same audit row.
   *
   * Authenticated by a shared secret rather than a session, because the caller is a service and has
   * no person behind it. Absent secret means the route does not exist: a deployment that has not
   * configured this refuses rather than accepting anybody who can reach the port.
   */
  if (pluginStore || deploymentToolCaller) {
    const legacyToken = config.agentToolToken ?? "";
    app.post("/api/agent-tools/call", async (context) => {
      /*
       * Who is calling, and on whose behalf. Two questions, two credentials.
       *
       * The header says which agent: its own token, issued to it, stored here only as a hash. The
       * body's `run` says which Bot and which person, signed by this deployment for this run.
       *
       * Both are required, and they are checked against each other. This used to be one
       * deployment-wide token with the Bot and the actor read straight out of the body, which meant
       * anything holding that token could spend any Bot's grants and write any name into the audit
       * trail. A forgeable trail is worse than no trail, because it is believed.
       */
      const body = (await context.req.json().catch(() => null)) as {
        name?: string;
        args?: Record<string, unknown>;
        run?: unknown;
      } | null;

      const verdict = await authoriseAgentCall({
        presented: context.req.header("x-openbot-agent-token") ?? "",
        run: body?.run,
        encryptionKey: config.keyEncryptionKey,
        legacyToken,
        lookup: async (hash) =>
          (await agentProfileStore?.agentForCallbackToken(hash)) ?? null,
      });
      if (!verdict.ok) {
        /*
         * Recorded, because this is a boundary being held and every other one here leaves a row.
         *
         * The three outcomes inside `callTool` are all written after the caller has proved which Bot
         * it is. A caller that fails to prove it never reaches them, so this refusal used to leave
         * nothing at all — and it is the refusal behind the product's most confusing failure: a Bot
         * whose token no longer matches the deployment's has every call rejected here, returns
         * nothing to its own model, and the model tells the person there were no results. A false
         * negative delivered as an answer, with the trail agreeing nothing had happened.
         *
         * No Bot id and no actor. Both live in the credential that just failed to verify, so writing
         * them down would put an unproven claim in the record. The tool name comes from the body and
         * is capped for the same reason: it is untrusted input, kept because "which tool was being
         * reached for" is the useful half of the question.
         */
        if (auditStore) {
          await recordAuditEvent(auditStore, {
            eventType: "mcp.callback_refused",
            targetType: "mcp_tool",
            initiator: DEPLOYMENT_INITIATOR,
            targetId:
              typeof body?.name === "string"
                ? body.name.slice(0, 120)
                : "unknown",
            payload: {
              refusal: verdict.reason,
              status: verdict.status,
              note: "A caller could not prove which Bot it was, so no grant was consulted.",
            },
          });
        }
        return context.json({ error: verdict.reason }, verdict.status);
      }

      const parsedCall = parseAgentToolCallInput(body);
      if (!parsedCall.ok) {
        return context.json({ error: parsedCall.error }, 400);
      }

      try {
        const deploymentResult = await deploymentToolCaller?.({
          name: parsedCall.value.ref,
          args: parsedCall.value.args,
          botId: verdict.botId,
          actorId: verdict.actorId,
          initiator: verdict.initiator,
          run: verdict.run,
        });
        if (deploymentResult) return context.json(deploymentResult);

        if (!pluginStore) {
          return context.json({
            text: `${REFUSAL_MARKER} That tool is not registered in this deployment.`,
            isError: true,
          });
        }

        const result = await pluginStore.callTool({
          ref: parsedCall.value.ref,
          args: parsedCall.value.args,
          botId: verdict.botId,
          // From the assertion, never the body: this is the name the audit row will carry.
          actorId: verdict.actorId,
          ...(verdict.initiator ? { initiator: verdict.initiator } : {}),
          // The conversation this run is in, signed with the rest: where a routine asked for "here" posts.
          ...(verdict.run.threadId ? { threadId: verdict.run.threadId } : {}),
        });
        // Worded by the helper the in-process door uses, so a framework Bot's model reads a vendor's
        // error as the vendor's and not as a result. Neither Bot words it on its way through.
        return context.json({
          text: vendorAnswer(result),
          isError: result.isError,
        });
      } catch (error) {
        /*
         * A refusal is an answer, not a failure: the Bot says what was blocked and carries on. The
         * marker leads it so a transcript can draw a refusal without reading the wording.
         *
         * AND THE SAME QUESTION THE IN-PROCESS DOOR ASKS, which this one asked of nothing at all.
         *
         * CRITERION. Nothing on the `isDeploymentFault` shelf has its message relayed from here,
         * and nothing leaving here carries a statement or a value bound to one.
         *
         * WHAT THIS SURFACE IS. The answer goes into the calling Bot's model as the tool result, so
         * it is the widest audience an error message in this deployment reaches: a model repeats
         * what it is handed — to the person asking, into whatever it writes next, and to the next
         * tool it calls. `plugins/tools.ts` wraps the identical `callTool` for a Bot running in
         * this process and has refused that shelf for exactly this reason since the
         * `ServerRowAmbiguousError` finding; the two doors to one store disagreeing meant a query
         * failure came back as `Failed query: … params: linear, usr_…` through one of them and as a
         * fixed sentence through the other. Which door a Bot arrives at is a deployment topology
         * decision and was never a disclosure decision.
         *
         * AND THROUGH {@link withoutStatement} AS WELL, because the two answer different questions
         * and `isDeploymentFault` says so itself: it "settles who may be told, not what". The shelf
         * decides whether this audience may hear a sentence at all; the door decides what any
         * sentence is allowed to contain. Today the two overlap on a query failure and this arm can
         * only be reached by something neither recognises — which is exactly the state the last two
         * findings in this area were found in, one predicate apart from a leak.
         *
         * AND ONLY A REFUSAL CARRIES THE MARKER, which is the in-process door's third question. The
         * transcript draws an answer that starts with it as a boundary holding, and the model reads
         * "Refused." as "not allowed". `callTool` throws `PluginRefusedError` for that, and rethrows
         * a vendor that broke after recording `mcp.call_failed`; marking every throw drew a vendor
         * outage, or a fault of this deployment's own, as a policy refusing.
         */
        if (error instanceof PluginRefusedError) {
          return context.json({
            text: `${REFUSAL_MARKER} ${withoutStatement(error)}`,
            isError: true,
          });
        }
        return context.json({
          text:
            error instanceof Error && !isDeploymentFault(error)
              ? `That tool could not be called: ${withoutStatement(error)}`
              : "That tool could not be called.",
          isError: true,
        });
      }
    });
  }

  /*
   * The Platform MCP server a Hermes bridge calls.
   *
   * Mounted only where a bridge exists: it needs the shared deployment token and the verticals
   * package. The bridge, never a browser, presents the static Bearer; the signed run assertion in
   * the tool call says which person, Bot and conversation the action is for. The route is not a
   * session surface and must not fall through to one.
   */
  if (coworker?.verticals && coworker.approvals) {
    const mcpToken = config.managedAgent?.token ?? config.agentToolToken;
    if (mcpToken) {
      const platformMcp = createPlatformMcp({
        token: mcpToken,
        encryptionKey: config.keyEncryptionKey,
        verticals: coworker.verticals,
        approvals: coworker.approvals,
        // The same flag the runtime and the browser read, so off means off at this door too (#110).
        generativeUi: config.generativeUi,
        ...(coworker.knowledgeTools
          ? { knowledge: coworker.knowledgeTools }
          : {}),
        ...(coworker.platformApps ? { apps: coworker.platformApps } : {}),
        ...(coworker.hermesRuns
          ? {
              onApproval: async (
                openbotRunId: string,
                approvalId: string,
              ): Promise<void> => {
                await coworker.hermesRuns?.setApproval(
                  openbotRunId,
                  approvalId,
                );
              },
            }
          : {}),
      });
      app.all("/api/mcp", async (context) =>
        (await platformMcp).handle(context.req.raw),
      );
    }
  }

  if (coworker?.hermesProfileDir && agentProfileStore)
    app.route(
      "/api/learning/hermes",
      createHermesLearningRoutes({
        profiles: agentProfileStore,
        profileDirFor: coworker.hermesProfileDir,
        requireUser,
        ...(coworker.hermesLearning
          ? {
              memories: coworker.hermesLearning.memories,
              skills: coworker.hermesLearning,
            }
          : {}),
      }),
    );
  if (coworker?.hermesLearning)
    app.route(
      "/api/conversations",
      createLearningEventRoutes({
        store: coworker.hermesLearning.events,
        requireUser,
      }),
    );
  if (coworker?.hermesRuns) {
    const bridgeToken = config.managedAgent?.token ?? config.agentToolToken;
    if (bridgeToken)
      app.route(
        "/api/hermes-runs",
        createAgentHermesRunRoutes(coworker.hermesRuns, {
          token: bridgeToken,
          encryptionKey: config.keyEncryptionKey,
          ...(coworker.hermesLeases ? { leases: coworker.hermesLeases } : {}),
          ...(coworker.hermesLearning
            ? { learning: coworker.hermesLearning }
            : {}),
          ...(coworker.hermesProfileEnsure
            ? { profiles: { ensure: coworker.hermesProfileEnsure } }
            : {}),
        }),
      );
  }

  if (coworker?.hermesRuns && attachmentDatabase) {
    /*
     * Where the Hermes bridge hands over a file its run produced (`F1`). Mounted beside the run
     * journal because it is the same kind of caller: the bridge, holding the deployment's token, on
     * behalf of one signed run. The identity and the channel both come from that assertion.
     */
    const bridgeToken = config.managedAgent?.token ?? config.agentToolToken;
    if (bridgeToken)
      app.route(
        "/api/hermes-files",
        createAgentFileRoutes({
          database: attachmentDatabase,
          token: bridgeToken,
          encryptionKey: config.keyEncryptionKey,
          ...(blobStore ? { store: blobStore } : {}),
          /*
           * The Bot's own three folders (`sharedFileRoots`): its `work` directory and the two media
           * caches Hermes writes into. Computed from the SIGNED Bot id, so a caller cannot widen its
           * own scope by naming another Bot.
           */
          rootsFor: (botId) =>
            config.hermesProfiles
              ? sharedFileRoots({ home: config.hermesProfiles.home, botId })
              : [],
          /*
           * The same computer seat the tool uses (#494): the bridge's path can be a file the
           * computer produced, and it is read through the computer, not by mounting the
           * deployment's workspace in the server. The seat comes from the signed Bot and actor.
           */
          ...(computerGateway
            ? {
                computerFor: async (botId: string, actorId: string) => {
                  try {
                    const seat = await computerGateway.seatFor(botId, actorId);
                    return computerShareFor(
                      computerGateway,
                      seat,
                      actorId,
                      process.env.OPENBOT_AGENT_WORKSPACE?.trim() ||
                        "/workspace",
                    );
                  } catch {
                    return undefined;
                  }
                },
              }
            : {}),
          /*
           * The card is drawn from a `file` part on the assistant message, not from the attachment
           * row. The part is recorded against the run's own thread and written with the turn, so it
           * survives a reload exactly as the words do.
           */
          ...(deliveredParts
            ? {
                onDelivered: ({
                  threadId,
                  file,
                }: {
                  threadId: string;
                  file: DeliveredFile;
                }) => deliveredParts.add(threadId, file),
              }
            : {}),
        }),
      );
  }

  if (sandboxedStore) {
    app.route(
      "/api/sandboxed",
      createSandboxedRoutes(sandboxedStore, requireUser),
    );
  }

  if (threadIdentity) {
    app.route(
      "/api/threads",
      createThreadRoutes(
        threadIdentity,
        requireUser,
        // config.ts refuses to boot without the full Intelligence contract (see copilot.ts's
        // header comment), so `config.runtime.intelligence` is never missing here. Built from it
        // rather than assumed, though: this is the one place besides the runtime mount itself that
        // needs to reach Intelligence, and it should keep working unmodified if that guarantee ever
        // loosens and a deployment can legitimately have no reader to build.
        createThreadReader(
          createIntelligenceClient(config.runtime.intelligence),
        ),
        /*
         * The reactions of a one-Bot conversation (#474), with the read pointer of the channel it is.
         * Both need the channel store, which is what owns `markUnreadFrom`; without either, the
         * routes are simply not registered.
         */
        messageReactions && channelStore
          ? {
              reactions: messageReactions,
              // Whether an id is a message of this conversation at all (#474 review): a reaction is
              // never written against an id nobody can reach.
              messageExists: (conversation, messageId) =>
                messageReactions.hasMessage(conversation, messageId),
              markUnreadFrom: (ownerUserId, threadId, messageId) =>
                channelStore.markThreadUnreadFrom(
                  ownerUserId,
                  threadId,
                  messageId,
                ),
            }
          : undefined,
      ),
    );
  }

  /*
   * The built app, served by the API that serves it.
   *
   * WHY THE SAME PROCESS. The app's API calls get no CORS from this server, deliberately, so the app
   * has to reach `/api` on its own origin. (The runtime answers CORS for this deployment's own origins
   * and the Recorder only; see `cors` in copilot.ts.) Two containers behind one ingress does that too, and costs a
   * path rule on every deployment plus a way for the two to disagree about which host they are on.
   * One process cannot disagree with itself.
   *
   * MOUNTED LAST, so every `/api` route above already claimed its path. The catch-all below would
   * otherwise answer an unmatched `/api` call with the app's HTML, which is the failure that reads
   * as "the API returned HTML" and takes an hour to place.
   *
   * Absent in development: Vite serves the app and proxies `/api` here, so `APP_DIST_DIR` is unset
   * and none of this mounts.
   */
  if (config.appDistDir) {
    const root = config.appDistDir;
    /*
     * Every page the app serves goes through here (#407), `/` included: it is the document that
     * holds the person's session, so the policy travels with it. Static files are left to
     * `serveStatic`; a response that is not HTML is not touched.
     */
    app.use("/*", async (context, next) => {
      await next();
      const type = context.res.headers.get("content-type") ?? "";
      if (!type.startsWith("text/html")) return;
      const html = await context.res.clone().text();
      const pageOrigin = new URL(context.req.url).origin;
      const { html: stamped, policy } = withContentSecurityPolicy(
        html,
        pageOrigin,
      );
      const headers = new Headers(context.res.headers);
      headers.set("content-type", "text/html; charset=utf-8");
      for (const [name, value] of Object.entries(
        contentSecurityPolicyHeader(policy),
      )) {
        headers.set(name, value);
      }
      applyBaselineSecurityHeaders(headers);
      context.res = new Response(stamped, {
        status: context.res.status,
        headers,
      });
    });
    app.use("/*", serveVideo(root));
    app.use("/*", serveStatic({ root }));
    /*
     * A single-page app owns its routing, so a path with no file behind it is not missing: it is a
     * route the browser resolves once index.html has loaded. Without this, every deep link and every
     * refresh away from `/` is a 404, which is the classic way this deployment shape breaks.
     *
     * Written out rather than a second `serveStatic`, whose `path` option is resolved relative to the
     * working directory and silently matches nothing when handed the absolute root used above.
     *
     * `/api` is excluded so an unmatched API route still answers as one. Returning the app's HTML to
     * a fetch that expected JSON is the failure that gets read as "the API returned HTML".
     */
    app.get("*", async (context) => {
      if (context.req.path.startsWith("/api")) return context.notFound();
      const index = Bun.file(`${root}/index.html`);
      if (!(await index.exists())) return context.notFound();
      return new Response(index, {
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    });
  }

  return app;
}

function credentialInput(
  value: unknown,
  actorUserId: string,
): CredentialInput | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const body = value as Record<string, unknown>;
  /*
   * An allowlist, and deliberately narrower than `CredentialKind`.
   *
   * `CredentialKind` is derived from the schema enum, so it now includes `mcp_oauth_client` and
   * `mcp_user_token`. Neither belongs here. A user token is somebody's own grant and exists only as
   * the outcome of a consent they gave; a client is registered when a connector is added. Both are
   * written by the code that owns those flows, and an administrator hand-posting either would be
   * creating a credential attributed to a person who never agreed to it.
   *
   * So this list is not out of date with the enum — do not widen it to match.
   */
  if (
    (body.kind !== "model" &&
      body.kind !== "connector" &&
      body.kind !== "mcp") ||
    typeof body.provider !== "string" ||
    !body.provider.trim() ||
    typeof body.keyId !== "string" ||
    !body.keyId.trim() ||
    typeof body.plaintext !== "string" ||
    !body.plaintext ||
    !body.metadata ||
    typeof body.metadata !== "object" ||
    Array.isArray(body.metadata) ||
    Object.getPrototypeOf(body.metadata) !== Object.prototype
  ) {
    return null;
  }

  return {
    kind: body.kind,
    provider: body.provider.trim(),
    keyId: body.keyId.trim(),
    metadata: body.metadata as Record<string, unknown>,
    plaintext: body.plaintext,
    actorUserId,
  };
}
