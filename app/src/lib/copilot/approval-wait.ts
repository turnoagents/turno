/**
 * The conversation a Bot is parked on, when its run was refused because the agent waits for an
 * approval in another conversation.
 *
 * The agent bridge answers `409 waiting_for_approval` with the thread that holds the approval
 * (`agent-hermes/src/bridge.ts`), and the server passes that body on (`server/src/agents/
 * hermes-run-routes.ts`). The AG-UI client turns a failed response into an error whose message is
 * `HTTP 409: <body>`, so the body is read from the text after its first brace, the way
 * {@link proxyRefusal} reads the proxy's refusal. Returns null for any other failure, and for a 409
 * that names no thread, so the caller keeps its generic sentence.
 */
export type ApprovalWait = { threadId: string };

export function approvalWaitOf(error: unknown): ApprovalWait | null {
  const text =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "";
  const start = text.indexOf("{");
  if (start < 0) return null;
  try {
    const body = JSON.parse(text.slice(start)) as {
      code?: unknown;
      threadId?: unknown;
    };
    return body.code === "waiting_for_approval" &&
      typeof body.threadId === "string" &&
      body.threadId !== ""
      ? { threadId: body.threadId }
      : null;
  } catch {
    return null;
  }
}

/**
 * What a stream event does to the live "waiting for approval" line (#670).
 *
 * STARTING A HOST COMMAND USED TO TURN IT ON. In Auto and Full nothing is waiting, so the line
 * flashed on every command and went off at its result. The start of a command says nothing about
 * an approval: only the server's own ask (which the caller sets) can put the line up, and only a
 * result or the end of the run takes it down.
 */
export function approvalWaitEvent(event: {
  type?: unknown;
  toolCallName?: unknown;
}): "clear" | undefined {
  return event.type === "RUN_FINISHED" ||
    event.type === "RUN_ERROR" ||
    event.type === "TOOL_CALL_RESULT"
    ? "clear"
    : undefined;
}
