import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { and, eq, sql } from "drizzle-orm";
import {
  type ApprovalContinuation,
  parseApprovalContinuation,
} from "../approvals/types";
import type { ComputerGateway } from "../computer/gateway";
import type { Database } from "../db/client";
import { intelligenceChannelMappings, secretRequests } from "../db/schema";
import { responsibilityRuns } from "../db/schema/responsibilities";
import type { SecretStore } from "./store";
import { secretToolResult } from "./tool";

/**
 * What happens to a turn that paused on a secret card, once it is answered.
 *
 * TWO PATHS, the same two an approval and a sign-in take: a responsibility run waiting on this
 * request is re-queued with the outcome, and any other headless turn is continued from the snapshot
 * the tool saved, with its reply written to the conversation.
 *
 * THE VALUE IS HANDLED HERE AND NOWHERE ELSE. This is the one place where the person's answer, the
 * encrypted row and the file on the Bot's computer meet: the value is decrypted, handed to the
 * computer through the gateway, and only the path travels on — in the tool result and in the
 * continuation. Nothing this module returns or logs carries the secret.
 */
export function createSecretResumer(deps: {
  database: Database;
  store: SecretStore;
  /** Writes the value on the Bot's computer, by its gateway seat. */
  materialize: (input: {
    ownerUserId: string;
    botId: string;
    secretId: string;
    name: string;
    value: string;
    expiresAt: number;
  }) => Promise<{ path: string }>;
  /**
   * Removes the file this resumer wrote, once the turn it continues is over. A turn that suspends
   * again keeps the file: the resumed command may still read it, and the sweep is the backstop.
   */
  forget: (input: {
    ownerUserId: string;
    botId: string;
    secretId: string;
  }) => Promise<unknown>;
  gateway: ComputerGateway;
  resumeResponsibility(
    ownerUserId: string,
    runId: string,
    result: string,
  ): Promise<unknown>;
  continueTurn(input: {
    ownerUserId: string;
    botId: string;
    snapshot: ApprovalContinuation;
    result: { content: string };
    messageId: string;
  }): Promise<{ replyText?: string }>;
  recordReply(input: {
    ownerUserId: string;
    channelId: string;
    botId: string;
    text: string;
    messageId: string;
  }): Promise<void>;
}) {
  return async (requestId: string) => {
    const [request] = await deps.database
      .select()
      .from(secretRequests)
      .where(eq(secretRequests.id, requestId))
      .limit(1);
    if (!request?.continuation) return;

    /*
     * A saved answer becomes a path. The value is read here, written to the Bot's computer, and
     * dropped: what follows carries only where it landed.
     */
    let result: Record<string, unknown>;
    let materialized: string | null = null;
    if (request.status === "saved" && request.secretId) {
      const usable = await deps.store.materialize({
        ownerUserId: request.ownerUserId,
        agentId: request.botId,
        name: request.name,
      });
      if (!usable) {
        result = secretToolResult({
          status: "unavailable",
          name: request.name,
        });
      } else {
        try {
          const { path } = await deps.materialize({
            ownerUserId: request.ownerUserId,
            botId: request.botId,
            secretId: usable.id,
            name: usable.name,
            value: usable.value,
            expiresAt: Date.now() + 60 * 60 * 1000,
          });
          materialized = usable.id;
          result = secretToolResult({
            status: "saved",
            name: request.name,
            path,
          });
        } catch (error) {
          // The secret is saved; only this run's copy of it is not. The turn is told the truth, and
          // the next one gets it by asking again.
          console.error(
            JSON.stringify({
              type: "secret-materialize-failed",
              requestId,
              name: error instanceof Error ? error.name : "unknown",
            }),
          );
          result = secretToolResult({
            status: "unavailable",
            name: request.name,
          });
        }
      }
    } else if (request.status === "skipped") {
      result = secretToolResult({ status: "skipped", name: request.name });
    } else {
      result = secretToolResult({ status: "expired", name: request.name });
    }
    const content = JSON.stringify(result);

    const [waitingRun] = await deps.database
      .select({ id: responsibilityRuns.id })
      .from(responsibilityRuns)
      .where(
        and(
          eq(responsibilityRuns.status, "waiting"),
          sql`${responsibilityRuns.waiting}->>'secretRequestId' = ${requestId}`,
        ),
      )
      .limit(1);
    if (waitingRun) {
      await deps.resumeResponsibility(
        request.ownerUserId,
        waitingRun.id,
        content,
      );
      return;
    }

    const snapshot = parseApprovalContinuation(request.continuation);
    const messageId = `secret-result:${request.id}:${snapshot.toolCallId}`;
    let suspended = false;
    try {
      const outcome = await deps.continueTurn({
        ownerUserId: request.ownerUserId,
        botId: request.botId,
        snapshot,
        result: { content },
        messageId,
      });
      const channelId = request.threadId
        ? await channelFor(deps.database, request.ownerUserId, request.threadId)
        : null;
      if (channelId && outcome.replyText)
        await deps.recordReply({
          ownerUserId: request.ownerUserId,
          channelId,
          botId: request.botId,
          text: outcome.replyText,
          messageId,
        });
    } catch (error) {
      if (error instanceof HeadlessToolSuspension) suspended = true;
      throw error;
    } finally {
      /*
       * The turn that asked is over. A turn that paused again is not: the command after the answer
       * may still read this file, so it stays and the computer's sweep ages it out.
       */
      if (!suspended && materialized)
        await deps
          .forget({
            ownerUserId: request.ownerUserId,
            botId: request.botId,
            secretId: materialized,
          })
          .catch(() => undefined);
    }
  };
}

/** The conversation's delivery channel, as the sign-in resumer reads it: one lookup, one meaning. */
async function channelFor(
  database: Database,
  ownerUserId: string,
  threadId: string,
) {
  const [source] = await database
    .select({ channelId: intelligenceChannelMappings.channelId })
    .from(intelligenceChannelMappings)
    .where(
      and(
        eq(intelligenceChannelMappings.userId, ownerUserId),
        eq(intelligenceChannelMappings.threadId, threadId),
      ),
    )
    .limit(1);
  return source?.channelId;
}

/** Published for the routes' "resolved" hook, so the shape is one thing in two places. */
export type SecretResolved = ReturnType<typeof createSecretResumer>;

/**
 * The computer-side materialisation, as the resumer needs it.
 *
 * Kept here rather than in the routes so the one place that decrypts is also the one place that
 * knows how the value leaves this process.
 */
export function computerMaterializer(deps: {
  gateway: ComputerGateway;
}): (input: {
  ownerUserId: string;
  botId: string;
  secretId: string;
  name: string;
  value: string;
  expiresAt: number;
}) => Promise<{ path: string }> {
  return async (input) => {
    const seat = await deps.gateway.seatFor(input.botId, input.ownerUserId);
    return deps.gateway.putSecret(seat, {
      id: input.secretId,
      name: input.name,
      value: input.value,
      expiresAt: input.expiresAt,
    });
  };
}
