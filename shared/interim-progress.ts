/**
 * Shared contract for interim assistant progress updates (#841).
 *
 * OpenAI Responses API tags assistant output items with `phase: "commentary"` (interim work
 * updates) vs `phase: "final_answer"` (the closing reply). Other providers do not emit `phase`,
 * so an assistant message that carries `toolCalls` is also treated as interim progress.
 */

export type AssistantMessagePhase = "commentary" | "final_answer";

export const MESSAGE_PHASE_EVENT = "openbot.message_phase";

export type MessagePhaseEventPayload = {
  messageId: string;
  phase: AssistantMessagePhase;
};

/** Normalizes a raw `phase` value from provider metadata or persisted payloads. */
export function normalizeAssistantPhase(
  value: unknown,
): AssistantMessagePhase | undefined {
  return value === "commentary" || value === "final_answer" ? value : undefined;
}

/** Reads `phase` from an AG-UI message, returning `undefined` for legacy messages without it. */
export function readAssistantPhase(
  message: unknown,
): AssistantMessagePhase | undefined {
  if (!message || typeof message !== "object") return undefined;
  const record = message as {
    phase?: unknown;
    metadata?: { openai?: { phase?: unknown } };
  };
  return (
    normalizeAssistantPhase(record.phase) ??
    normalizeAssistantPhase(record.metadata?.openai?.phase)
  );
}

/**
 * Whether an assistant message is an interim progress update rather than the final answer.
 *
 * Returns `true` when `phase === "commentary"` OR when `toolCalls.length > 0`.
 * Returns `false` for `final_answer` without `toolCalls`, or legacy assistant messages without
 * `toolCalls` and without `phase === "commentary"`.
 */
export function isInterimAssistantMessage(message: unknown): boolean {
  if (!message || typeof message !== "object") return false;
  const record = message as { role?: unknown; toolCalls?: unknown };
  if (typeof record.role === "string" && record.role !== "assistant") {
    return false;
  }
  if (readAssistantPhase(record) === "commentary") return true;
  return Array.isArray(record.toolCalls) && record.toolCalls.length > 0;
}

/** Parses a `MESSAGE_PHASE_EVENT` AG-UI custom event payload. */
export function messagePhaseSignal(
  event: unknown,
): MessagePhaseEventPayload | null {
  if (!event || typeof event !== "object") return null;
  const custom = event as { name?: unknown; value?: unknown };
  if (custom.name !== MESSAGE_PHASE_EVENT) return null;
  if (!custom.value || typeof custom.value !== "object") return null;
  const payload = custom.value as { messageId?: unknown; phase?: unknown };
  const phase = normalizeAssistantPhase(payload.phase);
  if (
    typeof payload.messageId !== "string" ||
    payload.messageId.length === 0 ||
    !phase
  ) {
    return null;
  }
  return { messageId: payload.messageId, phase };
}

/** Attaches captured `phase` values onto matching assistant messages in a snapshot. */
export function withMessagePhases<T extends { id?: string; role?: string }>(
  messages: readonly T[],
  phases: ReadonlyMap<string, AssistantMessagePhase>,
): T[] {
  if (phases.size === 0) return [...messages];
  let changed = false;
  const next = messages.map((message) => {
    if (message.role !== "assistant" || typeof message.id !== "string") {
      return message;
    }
    const phase = phases.get(message.id);
    if (!phase || readAssistantPhase(message) === phase) return message;
    changed = true;
    return { ...message, phase };
  });
  return changed ? next : [...messages];
}
