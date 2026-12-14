import { isDeepStrictEqual } from "node:util";
import { offersStandingRule } from "@openbot/shared/standing-rule";
import { journalToolCalls } from "@openbot/shared/tool-call-identity";
import type { HeadlessTool } from "@openbot/toolkit/headless-tools";
import type { IntelligenceLike } from "@openbot/toolkit/run-turn";
import { type RunAssertion, readRunAssertion } from "../agents/callback-token";
import type { AgentProfileStore } from "../agents/profile-store";
import type { AgentActor } from "../agents/profile-types";
import { type AuditInitiator, PERSON_INITIATOR } from "../audit";
import type { DeploymentConfig } from "../config";
import type { Database } from "../db/client";
import { approvalReply } from "../delivery/approval-reply";
import type { DeliveryScope } from "../delivery/types";
import { isOwnThreadOfBot, type ThreadAgentLookup } from "./own-thread";
import type { ReviewModel } from "./policy";
import { createApprovalQuestions, type PersonQuestion } from "./questions";
import { createApprovalService } from "./service";
import { ApprovalRefusedError, type ApprovalStore } from "./types";

type ThreadHistory = Awaited<
  ReturnType<Pick<IntelligenceLike, "getThreadMessages">["getThreadMessages"]>
>;

/**
 * The saved copy of the call the browser is about to run, read back from the conversation.
 *
 * Intelligence saves a streaming run's messages a moment behind the stream, and the browser runs
 * the tool as soon as the call arrives. It saves the call's arguments delta by delta too, so a read
 * can find the call with half its arguments: that is not a mismatch yet, any more than a call not
 * saved yet is. Either is waited for briefly; one that never appears whole does not match, and the
 * caller refuses it.
 */
/** A saved tool call in either shape: Intelligence's `name`/`args`, or the AG-UI `function`. */
type SavedToolCall = {
  id: string;
  name?: string;
  args?: string;
  function?: { name: string; arguments: string };
};

export async function savedToolCall(
  read: () => Promise<ThreadHistory>,
  snapshot: {
    toolCallId: string;
    toolName: string;
    args: unknown;
    runId?: string;
  },
  wait: {
    attempts?: number;
    sleep?: (ms: number) => Promise<void>;
    readEvents?: () => Promise<{ events: unknown[] }>;
  } = {},
): Promise<{ matches: boolean; answered: boolean }> {
  const attempts = wait.attempts ?? 10;
  const sleep = wait.sleep ?? ((ms: number) => Bun.sleep(ms));
  let matches = false;
  let answered = false;
  for (let attempt = 0; attempt <= attempts; attempt++) {
    const history = await read();
    /*
     * WHICH SAVED CALL this is: the pair (run, provider ID) from the run journal, never an ID read
     * from its text. Two runs that reused one ID have two rows; a provider ID that happens to
     * contain the alias marker is still its own row. Without a journal a repeated ID cannot be told
     * apart, so only the provider's first use may be authorized.
     */
    const journal = wait.readEvents
      ? journalToolCalls((await wait.readEvents()).events)
      : [];
    const identity = snapshot.runId
      ? journal.find(
          (call) =>
            call.runId === snapshot.runId &&
            call.toolCallId === snapshot.toolCallId,
        )
      : undefined;
    // The saved row for this exact call. A run that emitted the ID twice has no single row.
    const wanted = identity
      ? [identity.visibleId]
      : snapshot.runId && journal.length > 0
        ? []
        : [snapshot.toolCallId];
    // A journal with the ID in another run only: the saved row is that run's, not this one's.
    if (
      snapshot.runId &&
      !identity &&
      journal.some((call) => call.visibleId === snapshot.toolCallId)
    )
      return { matches: false, answered: false };
    // No journal and the ID was reused: the older row would answer for the newer call. Refuse.
    if (
      snapshot.runId &&
      !wait.readEvents &&
      history.messages
        .flatMap((message) => (message.toolCalls ?? []) as SavedToolCall[])
        .filter((call) => call.id === snapshot.toolCallId).length > 1
    )
      return { matches: false, answered: false };
    const calls = history.messages
      .flatMap((message) => (message.toolCalls ?? []) as SavedToolCall[])
      .filter((call) => wanted.includes(call.id));
    if (calls.length === 1) {
      // `length === 1` is the guard; destructuring says the same thing to the compiler without
      // the non-null assertion the linter rejects.
      const [call] = calls as [SavedToolCall];
      const name = call.function?.name ?? call.name;
      const args = call.function ? call.function.arguments : call.args;
      try {
        matches =
          name === snapshot.toolName &&
          isDeepStrictEqual(JSON.parse(args as string), snapshot.args);
      } catch {
        matches = false;
      }
      if (matches)
        answered = history.messages.some(
          (message) =>
            message.role === "tool" && message.toolCallId === call.id,
        );
    }
    if (matches || attempt === attempts) break;
    await sleep(500);
  }
  return { matches, answered };
}

/**
 * The deployment's approval service: the stored approvals, told the person's channel when one
 * opens; the question store; and a computer tool resumed only when its call is really saved in the
 * conversation it claims to come from.
 *
 * Moved out of index.ts verbatim. `notify` is taken as a function because delivery is assigned after
 * this is created, and a notice reads it when an approval opens, never when this is built.
 */
export function createServerApprovalService(deps: {
  storedApprovals: ApprovalStore;
  config: Pick<DeploymentConfig, "keyEncryptionKey">;
  /**
   * The deployment's language for a chat notice, as `/api/capabilities` reports it (#123).
   *
   * The person's own choice lives in their browser and never reaches the server, so this is the
   * deployment's default — pt-BR for Turno, `en` where the mark asks for it — and it is what a
   * notice is written in. Absent reads as pt-BR, the decision of #121.
   */
  deliveryLocale?: "pt-BR" | "en";
  sourceForCoordinationRun: (
    run: RunAssertion,
  ) => Promise<{ channelId: string; botId: string } | null>;
  agentProfileStore: AgentProfileStore;
  actorFor: (ownerUserId: string) => Promise<AgentActor>;
  database: Database;
  authoriseQuestion: (question: PersonQuestion) => Promise<void>;
  routineIntelligence: Pick<IntelligenceLike, "getThreadMessages"> & {
    getThreadEvents?: (params: {
      threadId: string;
      userId: string;
    }) => Promise<{ events: unknown[] }>;
  };
  /** The Bot a thread was started with, read for its owner only; null when none or not theirs. */
  threadAgentId: ThreadAgentLookup;
  approvalComputerTools: (
    ownerUserId: string,
    agentId: string,
    initiator: AuditInitiator,
    /**
     * The conversation run asking for the action. The computer's command environment carries the
     * run token file only when this is known; without it, the browser's `gh` starts signed out.
     */
    runId?: string,
  ) => Promise<HeadlessTool[]>;
  review: ReviewModel;
  fullAccess?: import("./full-access-requests").FullAccessRequestService;
  notify: (
    scope: DeliveryScope,
    input: { id: string; kind: "approval"; requestId: string; text: string },
  ) => Promise<void>;
  /**
   * Told when the person answers an approval (`LEARN-LOOP`). Never throws into the decision.
   */
  onDecided?: (input: {
    ownerUserId: string;
    botId: string;
    threadId: string;
    runId: string;
    toolRef: string;
    decision: "allow" | "deny" | "handled";
  }) => Promise<unknown>;
  /**
   * Told after an edited email/message draft is actually sent (#800). Never throws or blocks.
   */
  onDraftSent?: (input: {
    ownerUserId: string;
    agentId?: string | null;
    draftType: "email" | "message";
    agentDraft: string;
    humanFinal: string;
  }) => Promise<unknown>;
}) {
  const {
    storedApprovals,
    config,
    deliveryLocale: locale,
    sourceForCoordinationRun,
    agentProfileStore,
    actorFor,
    database,
    authoriseQuestion,
    routineIntelligence,
    approvalComputerTools,
  } = deps;
  return createApprovalService(
    {
      ...storedApprovals,
      open: async (action) => {
        const request = await storedApprovals.open(action);
        if (request.status === "pending") {
          const forwarded = action.continuation?.forwardedProps;
          const signed =
            forwarded &&
            typeof forwarded === "object" &&
            "openbotRun" in forwarded
              ? readRunAssertion(forwarded.openbotRun, config.keyEncryptionKey)
              : null;
          const run =
            signed &&
            signed.actorId === action.actorId &&
            signed.botId === action.botId
              ? signed
              : {
                  actorId: action.actorId,
                  botId: action.botId,
                  runId: action.runId,
                  threadId: action.threadId,
                  depth: 0,
                };
          const source = await sourceForCoordinationRun(run);
          const botName = source
            ? ((
                await agentProfileStore
                  .get(await actorFor(action.actorId), action.botId)
                  .catch(() => null)
              )?.name ?? action.botId)
            : action.botId;
          if (source && run.threadId)
            await deps.notify(
              {
                ownerUserId: action.actorId,
                channelId: source.channelId,
                agentId: source.botId,
                threadId: run.threadId,
              },
              {
                id: request.id,
                kind: "approval",
                requestId: request.id,
                /*
                 * The card's own lines, in the deployment's language, with the three answers in the
                 * message: an approval in a person's own chat is answered there, not by leaving for
                 * another screen (#123). See `approval-reply.ts` for the rules the reply follows.
                 */
                text: approvalReply({
                  botName,
                  action,
                  locale: locale ?? "pt-BR",
                  options: { always: offersStandingRule(action) },
                }),
              },
            );
        }
        return request;
      },
    },
    createApprovalQuestions(database, authoriseQuestion),
    async (ownerUserId, botId, snapshot) => {
      // This resolver is the computer door. Refuse anything else before asking the gateway, so a
      // blocked shared computer cannot take down a host_* or connector approval (#772 r2).
      if (!snapshot.toolName.startsWith("computer_"))
        throw new ApprovalRefusedError(
          "That tool cannot be called through this computer request.",
        );
      const source = await sourceForCoordinationRun({
        actorId: ownerUserId,
        botId,
        threadId: snapshot.threadId,
        runId: snapshot.runId,
        depth: 0,
        initiator: PERSON_INITIATOR,
      });
      // A person's own chat with this Bot belongs to no channel, so it has no source. It is theirs when
      // the thread is theirs and was started with this Bot; the saved-call check below still applies.
      if (
        !source &&
        !(await isOwnThreadOfBot(
          deps.threadAgentId,
          ownerUserId,
          botId,
          snapshot.threadId,
        ))
      )
        throw new ApprovalRefusedError(
          "That conversation is no longer available to this Bot and person.",
        );
      /*
       * `getThreadEvents` reads `this.getThread` on the local Intelligence object. Passing the method
       * itself would drop the object and make the read throw `this.getThread` before the computer is
       * even asked; bind it here, the one place that hands it to `savedToolCall`.
       */
      const readThreadEvents =
        routineIntelligence.getThreadEvents?.bind(routineIntelligence);
      const saved = await savedToolCall(
        () =>
          routineIntelligence.getThreadMessages({
            threadId: snapshot.threadId,
            userId: ownerUserId,
          }),
        snapshot,
        readThreadEvents
          ? {
              readEvents: () =>
                readThreadEvents({
                  threadId: snapshot.threadId,
                  userId: ownerUserId,
                }),
            }
          : {},
      );
      if (!saved.matches || saved.answered)
        throw new ApprovalRefusedError(
          "That unanswered tool call is not saved in this conversation.",
        );
      const tools = await approvalComputerTools(
        ownerUserId,
        botId,
        PERSON_INITIATOR,
        snapshot.runId,
      );
      const tool = tools.find(
        (tool) => tool.definition.name === snapshot.toolName,
      );
      if (!tool)
        throw new ApprovalRefusedError("That computer tool is not available.");
      return tool.execute(snapshot.args, {
        toolCallId: snapshot.toolCallId,
        signal: new AbortController().signal,
      });
    },
    {
      review: deps.review,
      ...(deps.fullAccess ? { fullAccess: deps.fullAccess } : {}),
      /*
       * The person's answer as evidence for a proposed skill (`LEARN-LOOP`, #115). Optional: a
       * deployment without the learning store answers approvals exactly as before.
       */
      ...(deps.onDecided ? { onDecided: deps.onDecided } : {}),
      ...(deps.onDraftSent ? { onDraftSent: deps.onDraftSent } : {}),
    },
  );
}
