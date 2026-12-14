/**
 * The two wire protocols this bridge sits between, kept here so the mapping has one vocabulary.
 *
 * They are structural types rather than an import of `@ag-ui/core`: the bridge is a standalone
 * process with no runtime dependencies, and the fields below are the part of the published protocol
 * it reads or writes. The tests assert the wire shape.
 */

/** One AG-UI message, as much of it as the bridge reads. */
export type AguiMessage = {
  id?: string;
  role?: string;
  content?: unknown;
  toolCallId?: string;
  toolCalls?: {
    id?: string;
    function?: { name?: string; arguments?: string };
  }[];
};

/** A `RUN_STARTED`-shaped request from the OpenBot runtime. */
export type AguiRunInput = {
  threadId?: unknown;
  runId?: unknown;
  messages?: unknown;
  tools?: unknown;
  context?: unknown;
  state?: unknown;
  forwardedProps?: unknown;
  resume?: unknown;
};

/** The standard AG-UI interrupt answer. */
export type AguiResumeEntry = {
  interruptId?: unknown;
  status?: unknown;
  payload?: unknown;
  metadata?: unknown;
};

/** The bridge's output events. */
export type AguiEvent = { type: string } & Record<string, unknown>;

/** One event from `GET /v1/runs/{run_id}/events`, as much of it as the bridge reads. */
export type HermesEvent = {
  event?: unknown;
  run_id?: unknown;
  seq?: unknown;
  delta?: unknown;
  output?: unknown;
  tool?: unknown;
  preview?: unknown;
  tool_call_id?: unknown;
  error?: unknown;
  prompt_id?: unknown;
  execution_generation?: unknown;
  command?: unknown;
  description?: unknown;
  choices?: unknown;
  message?: unknown;
};

/** What a Hermes approval request carried, after validation. */
export type HermesApproval = {
  promptId: string;
  executionGeneration?: number;
  command: string;
  description: string;
  choices: string[];
  toolCallId?: string;
};

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

export function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

/** The last user message's text. Content can be a string or the multimodal parts array. */
export function lastUserText(messages: unknown): string {
  if (!Array.isArray(messages)) return "";
  const message = [...messages]
    .reverse()
    .map((candidate) => asRecord(candidate))
    .find((candidate) => candidate?.role === "user");
  if (!message) return "";
  if (typeof message.content === "string") return message.content;
  if (!Array.isArray(message.content)) return "";
  return message.content
    .map((part) => {
      const record = asRecord(part);
      return record?.type === "text" && typeof record.text === "string"
        ? record.text
        : "";
    })
    .join("");
}
