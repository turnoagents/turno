import type { AbstractAgent } from "@ag-ui/client";
import type { ComputerGuidance } from "@openbot/shared/bot-prompt";
import type { AuditInitiator } from "../audit";
import {
  type ConversationGoal,
  ConversationGoalMiddleware,
} from "../channels/goal";
import type { AgentFetch, StallGuard } from "../channels/stall-guard";
import {
  type BuildAgentsOptions,
  type HandoffForRun,
  type HoldsTools,
  type LoadAgentsForActor,
  type LoadAppsForBot,
  type LoadAttachment,
  type LoadInstructions,
  type LoadToolsForBot,
  type MarkAttachmentsSent,
  onOpenBotRunner,
  type PickedModel,
  type ReactionNotes,
  type ReadAttachmentForRun,
  type RecordToolLimitRefusal,
  type RequestFullAccessForRun,
  type RuntimeModel,
  resolveRuntimeAgents,
  type SaveAttachmentForRun,
  type ShareFileForRun,
  type SignRun,
  type ToolSelection,
} from "../copilot";
import type { AcquireLearnedSkills } from "../learning/runtime";
import type { LoadPersonalMemory } from "../memory/tools";
import type { ResolveRunRoute } from "../model-accounts/provider-routes";
import { NameContextMiddleware } from "../people/name-context";
import { PersonContextMiddleware } from "../people/person-context";
import { isProactiveInitiator } from "../proactive/initiator";
import {
  type LoadProjectInstructions,
  ProjectInstructionsMiddleware,
  type ProjectReader,
} from "../projects/instructions";
import type { ProductTelemetry } from "../telemetry/product";
import type { ModelPrice } from "../usage/prices";
import type { AgentActor } from "./profile-types";

export type AgentResolutionContext = {
  initiator?: AuditInitiator;
  depth?: number;
  /**
   * The run this Bot is being built for, when the caller knows it. A tool that writes an audit row
   * (report_problem, #799) names the execution it belongs to; absent leaves the tool to mint one.
   */
  runId?: string;
  /**
   * The roster answer only, no hands (#434): what the runtime's `/info` needs. Set by the agent
   * factory for that one route, never for a run; see `buildAgent` for what it skips.
   */
  infoOnly?: boolean;
  /**
   * A subagent's run (agents/subagent.ts): the same Bot with no coordination at all, so it can
   * neither start a subagent of its own nor reach past itself to another Bot or a person.
   */
  subagent?: boolean;
  /**
   * Which runs on the Bots built may hold their tools. Absent means every run does. Set only for the
   * runtime's own map, which it also runs for itself (`isAskedRun` in copilot.ts).
   */
  holdsTools?: HoldsTools;
};

export class CoworkerUnavailableError extends Error {}

export type ActorAgentResolver = {
  resolveAgentsForActor(
    actor: AgentActor,
    context?: AgentResolutionContext,
    /** Build only the Bot a run names; absent builds everybody the person can see. */
    onlyAgentId?: string,
  ): Promise<Record<string, AbstractAgent>>;
  resolveAgentForActor(
    actor: AgentActor,
    agentId: string,
    context?: AgentResolutionContext,
  ): Promise<AbstractAgent>;
};

export type ActorAgentResolverDependencies = {
  productTelemetry?: Pick<ProductTelemetry, "middleware">;
  loadNameForActor?: (actorId: string) => Promise<string | null>;
  /**
   * Who the person is, for the `OpenBot person` entry every Bot receives (#2887). Read once per
   * run, next to the name above; absent leaves every Bot as it was.
   */
  loadPersonForActor?: (
    actorId: string,
  ) => Promise<{ name?: string | null; email?: string | null } | null>;
  loadAgents: LoadAgentsForActor;
  model: RuntimeModel;
  resolveModelApiKey: () => Promise<string | null>;
  /**
   * The model and key for one person, when they may differ from the installation's.
   *
   * Both are optional so every existing caller keeps the deployment-wide pair. `index.ts` passes
   * them so a person who brought a key runs on their provider and model, and everybody else falls
   * back to the installation. The key is resolved lazily, only when a Bot that runs here is built.
   */
  modelForActor?: (actorId: string) => Promise<RuntimeModel>;
  resolveModelApiKeyForActor?: (actorId: string) => Promise<string | null>;
  /** The Bot's per-run ceiling, and the prices that turn tokens into the dollars it is held in. */
  runLimitFor?: (agentId: string) => Promise<number | null>;
  spentForRun?: (agentId: string, runId: string) => Promise<number>;
  priceFor?: (provider: string, model: string) => Promise<ModelPrice | null>;
  stallGuard?: StallGuard;
  loadToolsForActor?: (
    actorId: string,
    initiator?: AuditInitiator,
    options?: { subagent?: boolean; runId?: string },
  ) => LoadToolsForBot;
  /** The apps each Bot holds, as they stand for whoever is asking. See `LoadAppsForBot`. */
  loadAppsForActor?: (actorId: string) => LoadAppsForBot;
  signRunForActor?: (
    actorId: string,
    initiator?: AuditInitiator,
    depth?: number,
  ) => SignRun;
  computerGuidance?: ComputerGuidance;
  loadVendors?: () => Promise<readonly string[]>;
  selectionForActor?: (actorId: string) => ToolSelection;
  agentFetch?: AgentFetch;
  /**
   * What a Bot may reach past itself for, resolved for whoever is asking.
   *
   * Per actor for the same reason the tools are: which Bots may be reached is decided against the
   * roster that person can see, so a Bot must never be able to address one they cannot.
   */
  handoffForActor?: (
    actorId: string,
    initiator?: AuditInitiator,
    depth?: number,
  ) => HandoffForRun;
  loadInstructionsForActor?: (actorId: string) => LoadInstructions;
  /**
   * The project instructions for a run's thread, read per run like the person's own. Absent leaves
   * every Bot without project context, which is what a deployment without Projects has.
   */
  /**
   * Built per actor (#409): a project's instructions only reach its owner, its members and
   * administrators. It used to be one function of the thread, which handed them to anybody who
   * could get a run into the conversation.
   */
  loadProjectInstructionsForThread?: (
    reader: ProjectReader,
  ) => LoadProjectInstructions;
  loadConversationGoalForActor?: (
    actorId: string,
  ) => (threadId: string) => Promise<ConversationGoal | null>;
  loadAttachmentForActor?: (actorId: string) => LoadAttachment;
  markAttachmentsSentForActor?: (actorId: string) => MarkAttachmentsSent;
  acquireLearnedSkills?: AcquireLearnedSkills;
  /** How a run delivers a file into its conversation (`F1`). Absent leaves the Bot without it. */
  shareFileForActor?: (actorId: string) => ShareFileForRun;
  /** How a run reads the rest of a large attached file (#2876). */
  readAttachmentForActor?: (actorId: string) => ReadAttachmentForRun;
  /** How a run requests Full Access (`request_full_access`) in this conversation (#744). */
  requestFullAccessForActor?: (actorId: string) => RequestFullAccessForRun;
  /** Per-conversation context limit and pre-compaction STATE.md manager (#760). */
  conversationContext?: import("../conversation/context-state").ConversationContextService;
  /** How a run writes the person's attachments into the Bot's workspace (#546). */
  saveAttachmentForActor?: (actorId: string) => SaveAttachmentForRun;
  loadPersonalMemoryForActor?: (actorId: string) => LoadPersonalMemory;
  /**
   * The model a person picked for the conversation a run answers in. Absent, the deployment's. Given
   * what started the run, so a run nobody is watching can think harder (`runModeOf`).
   */
  pickedModelForActor?: (
    actorId: string,
    initiator?: AuditInitiator,
  ) => PickedModel;
  /** Record a switch to a reserve account until the provider's window resets (#609). */
  onReserveForActor?: (actorId: string) => BuildAgentsOptions["onReserve"];
  /**
   * How a built-in run turns the account model it picked into the proxy route that pays for it.
   * Bound to the actor, like the tools: the route is only ever resolved against that person's
   * accounts and the company's.
   */
  resolveRouteForActor?: (actorId: string) => ResolveRunRoute;
  /** Writes the row for a run refused for sending more tools than its model accepts. */
  recordToolLimitRefusalForActor?: (
    actorId: string,
    initiator?: AuditInitiator,
  ) => RecordToolLimitRefusal;
  /**
   * What people reacted with since a conversation's last turn, and the way to record it told (#474).
   * Read on the run's own path only: the screen's history read must never consume it.
   */
  reactions?: ReactionNotes;
};

/**
 * Resolves the coworkers available to one OpenBot actor.
 *
 * Every surface enters through this boundary so it shares the same visibility, grants, assertions,
 * skill selection, and endpoint dial policy for a person.
 */
export function createActorAgentResolver(
  deps: ActorAgentResolverDependencies,
): ActorAgentResolver {
  const resolveRegisteredAgents = async (
    actor: AgentActor,
    registered: Awaited<ReturnType<LoadAgentsForActor>>,
    /**
     * Build only this Bot, when the caller already knows which one it wants.
     *
     * The roster is still read in full, so a Bot this person cannot see is still absent. The others
     * are simply neither built nor asked what they hold, which is a query per Bot a headless turn
     * or a Slack thread has no use for.
     */
    onlyAgentId?: string,
    context?: AgentResolutionContext,
  ) => {
    /*
     * Learned Skills for this person's run: the Bot's own, plus the person's own Learning space and every Skill another
     * person opened (learning/runtime.ts). Bound here, where the person is known, so every path that builds a Bot for
     * them (a turn, a hop, a routine, a remote Bot) asks for the same set.
     */
    const acquire = deps.acquireLearnedSkills;
    const acquireForActor: AcquireLearnedSkills | undefined = acquire
      ? (agentId, signal) => acquire(agentId, signal, actor.id)
      : undefined;
    /*
     * The person's own model, when they have one. Resolved before the roster is built because
     * `resolveRuntimeAgents` takes one model for the agents it constructs; the actor is this call's.
     */
    const actorModel = deps.modelForActor
      ? await deps.modelForActor(actor.id)
      : deps.model;
    /*
     * A CHECK-IN RUNS EVERY BOT ON OPENBOT'S OWN RUNNER, and offers it everything it may read.
     *
     * A Bot on another framework is built as OpenBot would build it (`onOpenBotRunner`), so its own
     * endpoint, and any tool that endpoint holds out of OpenBot's sight, is never called while nobody
     * is watching. And its tools are not narrowed by skill: narrowing picks tools from the latest
     * message, which for a check-in is OpenBot's own instruction, and its reads are already only what
     * the person connected (`proactive/scope.ts`), so a narrowing could only drop an app.
     */
    const checkIn = isProactiveInitiator(context?.initiator);
    const runnable = checkIn ? registered.map(onOpenBotRunner) : registered;
    const forActor = deps.resolveModelApiKeyForActor;
    return resolveRuntimeAgents({
      loadAgents: () => Promise.resolve(runnable),
      model: actorModel,
      resolveModelApiKey: forActor
        ? () => forActor(actor.id)
        : deps.resolveModelApiKey,
      runLimitFor: deps.runLimitFor,
      spentForRun: deps.spentForRun,
      priceFor: deps.priceFor,
      stallGuard: deps.stallGuard,
      loadTools: deps.loadToolsForActor?.(actor.id, context?.initiator, {
        subagent: context?.subagent,
        runId: context?.runId,
      }),
      signRun: deps.signRunForActor?.(
        actor.id,
        context?.initiator,
        context?.depth,
      ),
      computerGuidance: deps.computerGuidance,
      loadVendors: deps.loadVendors,
      selection: checkIn ? undefined : deps.selectionForActor?.(actor.id),
      agentFetch: deps.agentFetch,
      handoff: context?.subagent
        ? undefined
        : deps.handoffForActor?.(actor.id, context?.initiator, context?.depth),
      onlyBotId: onlyAgentId,
      loadInstructions: deps.loadInstructionsForActor?.(actor.id),
      initiator: context?.initiator,
      loadAttachment: deps.loadAttachmentForActor?.(actor.id),
      markAttachmentsSent: deps.markAttachmentsSentForActor?.(actor.id),
      acquireLearnedSkills: acquireForActor,
      shareFileFor: deps.shareFileForActor?.(actor.id),
      readAttachmentFor: deps.readAttachmentForActor?.(actor.id),
      requestFullAccessFor: deps.requestFullAccessForActor?.(actor.id),
      conversationContext: deps.conversationContext,
      saveAttachmentFor: deps.saveAttachmentForActor?.(actor.id),
      loadPersonalMemory: deps.loadPersonalMemoryForActor?.(actor.id),
      recordToolLimitRefusal: deps.recordToolLimitRefusalForActor?.(
        actor.id,
        context?.initiator,
      ),
      holdsTools: context?.holdsTools,
      pickedModel: deps.pickedModelForActor?.(actor.id, context?.initiator),
      onReserve: deps.onReserveForActor?.(actor.id),
      loadApps: deps.loadAppsForActor?.(actor.id),
      resolveRoute: deps.resolveRouteForActor?.(actor.id),
      infoOnly: context?.infoOnly,
      // What people reacted with, said on the run's own path (#474).
      reactions: deps.reactions,
    }).then((agents) => {
      const loadPerson = deps.loadPersonForActor;
      if (loadPerson) {
        for (const agent of Object.values(agents)) {
          agent.use(new PersonContextMiddleware(() => loadPerson(actor.id)));
        }
      }
      const loadName = deps.loadNameForActor;
      if (loadName) {
        for (const registeredAgent of runnable) {
          if (registeredAgent.type !== "built_in") continue;
          agents[registeredAgent.id]?.use(
            new NameContextMiddleware(() => loadName(actor.id)),
          );
        }
      }
      if (deps.loadProjectInstructionsForThread) {
        for (const registeredAgent of runnable) {
          if (registeredAgent.type !== "built_in") continue;
          agents[registeredAgent.id]?.use(
            new ProjectInstructionsMiddleware(
              deps.loadProjectInstructionsForThread({
                id: actor.id,
                role: actor.role,
              }),
            ),
          );
        }
      }
      if (deps.loadConversationGoalForActor) {
        const load = deps.loadConversationGoalForActor(actor.id);
        for (const agent of Object.values(agents))
          agent.use(new ConversationGoalMiddleware(load));
      }
      if (deps.productTelemetry)
        for (const agent of Object.values(agents)) {
          agent.use(deps.productTelemetry.middleware(actor.id));
        }
      return agents;
    });
  };

  const resolveAgentsForActor = async (
    actor: AgentActor,
    context?: AgentResolutionContext,
    onlyAgentId?: string,
  ) =>
    resolveRegisteredAgents(
      actor,
      await deps.loadAgents(actor),
      onlyAgentId,
      context,
    );

  return {
    resolveAgentsForActor,
    async resolveAgentForActor(actor, agentId, context) {
      const registered = await deps.loadAgents(actor);
      if (!registered.some((agent) => agent.id === agentId)) {
        throw new CoworkerUnavailableError(
          `Coworker ${agentId} is unavailable to this user.`,
        );
      }

      const agents = await resolveRegisteredAgents(
        actor,
        registered,
        agentId,
        context,
      );
      const agent = Object.hasOwn(agents, agentId)
        ? agents[agentId]
        : undefined;
      if (!agent) {
        throw new CoworkerUnavailableError(
          `Coworker ${agentId} is unavailable to this user.`,
        );
      }
      return agent;
    },
  };
}
