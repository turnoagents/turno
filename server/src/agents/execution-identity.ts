import type { AuditStore } from "../audit";
import { recordAuditEvent } from "../audit";
import { mintRunAssertion, type RunAssertion } from "./callback-token";

/**
 * The identity of a connector a run wants to use.
 *
 * The connector store owns the row; this module only needs who owns it and whether it is still
 * live. Keeping the shape here lets the future MCP bridge test the decision without a database or a
 * vendor.
 */
export type ExecutionConnector = {
  id: string;
  ownerUserId: string;
  /** Optional for the test/contract; the real store knows the app the connector belongs to. */
  app?: string;
  revoked?: boolean;
};

export type ConnectorAuthorization =
  | { ok: true; value?: unknown }
  | { ok: false; status: 403; reason: string };

/**
 * A signed run with a narrower scope than its parent.
 *
 * The child keeps the person, the conversation and the initiator; it names the parent and the Bot
 * that delegated it, and its scopes are the parent's or a subset. Asking for a scope the parent did
 * not have is refused here rather than silently dropped: a caller must not be told a delegation
 * happened with authority it did not receive.
 */
export class DelegationScopeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DelegationScopeError";
  }
}

export function delegateRunAssertion(
  parent: RunAssertion,
  input: {
    botId: string;
    runId: string;
    /** Omit to inherit the parent's scopes; provide a subset to narrow them. */
    scopes?: readonly string[];
  },
  encryptionKey: string,
  now: number = Date.now(),
): string {
  const botId = input.botId.trim();
  const runId = input.runId.trim();
  if (!botId) throw new DelegationScopeError("A delegated run needs a Bot.");
  if (!runId) throw new DelegationScopeError("A delegated run needs a run id.");
  if (botId === parent.botId)
    throw new DelegationScopeError("A delegated run must name another Bot.");

  const requested = input.scopes ? [...new Set(input.scopes)] : undefined;
  if (requested) {
    for (const scope of requested) {
      if (!scope.trim())
        throw new DelegationScopeError(
          "A delegated run cannot carry an empty scope.",
        );
    }
    if (!parent.scopes)
      throw new DelegationScopeError(
        "The parent run has no scopes, so a child cannot add one.",
      );
    const extra = requested.filter((scope) => !parent.scopes?.includes(scope));
    if (extra.length > 0)
      throw new DelegationScopeError(
        `The delegated run asks for scope the parent does not have: ${extra.join(", ")}.`,
      );
  }

  const scopes = requested ?? parent.scopes;
  return mintRunAssertion(
    {
      actorId: parent.actorId,
      botId,
      runId,
      ...(parent.threadId ? { threadId: parent.threadId } : {}),
      depth: (parent.depth ?? 0) + 1,
      ...(parent.initiator ? { initiator: parent.initiator } : {}),
      ...(parent.handoff ? { handoff: parent.handoff } : {}),
      parentRunId: parent.runId,
      delegatedBy: parent.botId,
      ...(scopes ? { scopes: [...scopes] } : {}),
    },
    encryptionKey,
    now,
  );
}

/**
 * May this run use this connector?
 *
 * The signed assertion names the person, Bot, conversation and run. The connector row names the
 * person who connected it. The two must match; a token cannot borrow somebody else's account. A
 * scope, when the assertion carries one, must include the required scope. A denied call writes an
 * audit row and returns 403 before any executor or approval path can run; an accepted call runs the
 * executor once and returns its value.
 *
 * This is deliberately pure about the connector: the MCP bridge resolves the row and calls this
 * before it asks for approval. A missing or unreadable assertion is refused by the caller before
 * this point.
 */
export async function authorizeConnectorTool(input: {
  assertion: RunAssertion;
  connector: ExecutionConnector;
  toolRef: string;
  /** The scope the tool needs, when the assertion carries scopes. */
  requiredScope?: string;
  /** Where a refusal is recorded, when the deployment has a trail. */
  audit?: AuditStore;
  /** What runs only after the identity check passes. */
  execute?: () => Promise<unknown>;
}): Promise<ConnectorAuthorization> {
  const deny = async (
    reason: string,
    refusal: "connector_not_owned" | "connector_revoked" | "scope_missing",
  ): Promise<ConnectorAuthorization> => {
    if (input.audit)
      await recordAuditEvent(input.audit, {
        eventType: "mcp.call_rejected",
        targetType: "mcp_tool",
        targetId: input.toolRef,
        actorUserId: input.assertion.actorId,
        payload: {
          actor: input.assertion.actorId,
          bot: input.assertion.botId,
          ...(input.assertion.threadId
            ? { thread: input.assertion.threadId }
            : {}),
          run: input.assertion.runId,
          connector: input.connector.id,
          ...(input.connector.app ? { app: input.connector.app } : {}),
          refusal,
          reason,
        },
      });
    return { ok: false, status: 403, reason };
  };

  if (input.connector.revoked)
    return deny("This connector has been disconnected.", "connector_revoked");
  if (input.connector.ownerUserId !== input.assertion.actorId)
    return deny(
      "This connector belongs to another person.",
      "connector_not_owned",
    );
  if (
    input.requiredScope &&
    input.assertion.scopes &&
    !input.assertion.scopes.includes(input.requiredScope)
  )
    return deny(
      "This run does not carry permission for that connector.",
      "scope_missing",
    );

  const value = input.execute ? await input.execute() : undefined;
  return { ok: true, ...(value === undefined ? {} : { value }) };
}
