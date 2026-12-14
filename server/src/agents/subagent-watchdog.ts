/**
 * Inactivity watchdog for subagent runs (#674).
 *
 * Adapted in spirit from TurnWatchdog (`server/src/channels/turn-watchdog.ts`) and the subagent
 * stall measurements documented in NousResearch/hermes-agent #163145 (MIT).
 *
 * Measures silence on the subagent's event stream rather than wall-clock duration:
 * - Every text delta, reasoning/thinking chunk, tool call/result, long-running command output
 *   chunk, or tool heartbeat resets the inactivity clock, so a healthy 30-minute run with
 *   continuous progress or extended reasoning never trips it.
 * - A bare stream ping/keepalive proves only that the socket is open, not that the model is
 *   working. It does NOT reset the clock: a run that only pings for the whole window is the
 *   zombie this watchdog exists to stop (#799). The harness's `openbot.tool.pending` heartbeat is
 *   different — a server-side tool is still working — and counts as activity.
 * - Waiting on a person's approval (`enterApprovalWait` / `exitApprovalWait`) pauses the clock so a
 *   subagent parked on human approval is never killed as stalled.
 * - In production two clocks run: the turn runner's own inactivity timer, and `subagent.ts`'s
 *   poll of `sweep()`. The poll is what catches a stream kept alive only by bare pings, which the
 *   runner's timer counts as activity and would wait on for ever. `sweep()` and `signal` are also
 *   the deterministic seam the tests drive.
 * - The report (`subagente parado sem progresso há N min`) includes the steps, tools, and partial
 *   output completed before the stream went quiet.
 */

export const DEFAULT_SUBAGENT_INACTIVITY_MS = 5 * 60_000;

export type SubagentProgressSnapshot = {
  steps: number;
  tools: string[];
  said?: string;
  lastCommandOutput?: string;
};

export type SubagentActivityEvent =
  | { kind: "text"; text: string }
  | { kind: "reasoning"; text?: string }
  /**
   * Transport liveness only (raw ping, keepalive, step/state chatter). The stream is connected,
   * but the subagent made no progress, so it does not reset the inactivity clock. A run that only
   * pings for the whole window is the zombie the watchdog exists to stop (#799).
   */
  | { kind: "ping" }
  | { kind: "tool_start"; toolName: string }
  | { kind: "tool_end"; toolName?: string }
  | { kind: "command_output"; output: string; toolName?: string }
  | { kind: "heartbeat" };

/**
 * Classifies an AG-UI stream event into a watchdog activity event so reasoning/thinking tokens
 * count as progress, a bare ping is recognised as liveness only, and neither pollutes the final
 * progress summary.
 */
export function classifyStreamEvent(
  event: unknown,
): SubagentActivityEvent | null {
  if (!event || typeof event !== "object") return null;
  const raw = event as {
    type?: unknown;
    name?: unknown;
    delta?: unknown;
    toolCallName?: unknown;
  };
  if (typeof raw.type !== "string" || !raw.type) return null;
  const type = raw.type.toUpperCase();

  if (type.includes("REASONING") || type.includes("THINKING")) {
    return typeof raw.delta === "string"
      ? { kind: "reasoning", text: raw.delta }
      : { kind: "reasoning" };
  }

  if (
    type === "RAW" ||
    type === "PING" ||
    type === "KEEPALIVE" ||
    type === "STEP_STARTED" ||
    type === "STEP_FINISHED" ||
    type === "STATE_DELTA" ||
    type === "STATE_SNAPSHOT"
  ) {
    return { kind: "ping" };
  }

  if (type === "CUSTOM") {
    const name = typeof raw.name === "string" ? raw.name.toLowerCase() : "";
    /*
     * `openbot.tool.pending` is the harness saying a server-side tool is still working: that is
     * progress, not a bare transport ping, so it keeps the subagent alive.
     */
    if (name === "openbot.tool.pending" || name.includes("heartbeat")) {
      return { kind: "heartbeat" };
    }
    if (name.includes("ping") || name.includes("keepalive")) {
      return { kind: "ping" };
    }
    return { kind: "heartbeat" };
  }

  if (type === "TEXT_MESSAGE_CONTENT") {
    return {
      kind: "text",
      text: typeof raw.delta === "string" ? raw.delta : "",
    };
  }

  if (type === "TOOL_CALL_START") {
    return {
      kind: "tool_start",
      toolName:
        typeof raw.toolCallName === "string" && raw.toolCallName
          ? raw.toolCallName
          : "tool",
    };
  }

  if (type === "TOOL_CALL_END" || type === "TOOL_CALL_RESULT") {
    return typeof raw.toolCallName === "string" && raw.toolCallName
      ? { kind: "tool_end", toolName: raw.toolCallName }
      : { kind: "tool_end" };
  }

  return { kind: "heartbeat" };
}

export type SubagentStallEvent = {
  silentForMs: number;
  minutes: number;
  message: string;
  progress: SubagentProgressSnapshot;
};

export type SubagentWatchdogOptions = {
  /** Inactivity threshold in milliseconds. Zero or negative disables the watchdog. */
  inactivityMs?: number;
  /** Injected clock returning milliseconds (defaults to `Date.now`). */
  now?: () => number;
  /** Optional callback invoked once when the subagent stalls. */
  onStall?: (stall: SubagentStallEvent) => void;
};

/**
 * Format the explicit stall result returned to the parent agent and shown in the conversation.
 */
export function formatSubagentStallReport(input: {
  silentForMs: number;
  progress: SubagentProgressSnapshot;
}): string {
  const minutes = Math.max(1, Math.round(input.silentForMs / 60_000));
  const { steps, tools, said, lastCommandOutput } = input.progress;
  const parts: string[] = [];

  if (steps > 0 || tools.length > 0) {
    const toolList = tools.length > 0 ? ` (${tools.join(", ")})` : "";
    parts.push(
      `${steps} ${steps === 1 ? "etapa concluída" : "etapas concluídas"}${toolList}`,
    );
  } else {
    parts.push("nenhuma ferramenta concluída");
  }

  const snippet = (said?.trim() || lastCommandOutput?.trim() || "").slice(
    0,
    240,
  );
  if (snippet) {
    parts.push(`último progresso: "${snippet}"`);
  }

  return `Subagent stopped: subagente parado sem progresso há ${minutes} min. O que fez até ali: ${parts.join("; ")}.`;
}

export class SubagentInactivityWatchdog {
  readonly inactivityMs: number;
  private readonly now: () => number;
  private readonly onStall?: (stall: SubagentStallEvent) => void;
  private readonly controller = new AbortController();
  private lastActivityAt: number;
  private waitingForApproval = false;
  private finished = false;
  private stallResult: SubagentStallEvent | null = null;
  private steps = 0;
  private readonly tools: string[] = [];
  private said = "";
  private lastCommandOutput = "";

  constructor(options: SubagentWatchdogOptions = {}) {
    this.inactivityMs = options.inactivityMs ?? DEFAULT_SUBAGENT_INACTIVITY_MS;
    this.now = options.now ?? (() => Date.now());
    this.onStall = options.onStall;
    this.lastActivityAt = this.now();
  }

  get enabled(): boolean {
    return this.inactivityMs > 0;
  }

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  get stalled(): SubagentStallEvent | null {
    return this.stallResult;
  }

  get isWaitingForApproval(): boolean {
    return this.waitingForApproval;
  }

  /**
   * Record progress (text delta, reasoning, tool call, command output, or tool heartbeat) and reset
   * the timer. A transport `ping` is recorded but deliberately does not reset it (#799).
   */
  record(event: SubagentActivityEvent): void {
    if (this.finished) return;
    if (event.kind !== "ping") {
      this.lastActivityAt = this.now();
    }
    switch (event.kind) {
      case "text":
        if (event.text.trim()) {
          this.said = event.text;
        }
        break;
      case "reasoning":
      case "ping":
        break;
      case "tool_start":
        this.steps += 1;
        this.tools.push(event.toolName);
        break;
      case "tool_end":
        if (event.toolName && !this.tools.includes(event.toolName)) {
          this.tools.push(event.toolName);
        }
        break;
      case "command_output":
        if (event.output.trim()) {
          this.lastCommandOutput = event.output;
        }
        if (event.toolName && !this.tools.includes(event.toolName)) {
          this.tools.push(event.toolName);
        }
        break;
      case "heartbeat":
        break;
    }
  }

  /** Pause inactivity tracking while the subagent is waiting on human approval. */
  enterApprovalWait(): void {
    if (this.finished) return;
    this.waitingForApproval = true;
  }

  /** Resume inactivity tracking from `now()` once human approval wait ends. */
  exitApprovalWait(): void {
    if (this.finished) return;
    this.waitingForApproval = false;
    this.lastActivityAt = this.now();
  }

  /** Snapshot what the subagent has done so far, merging any external step count or transcript text. */
  progressSnapshot(external?: {
    steps?: number;
    tools?: readonly string[];
    said?: string;
  }): SubagentProgressSnapshot {
    const mergedTools = [
      ...new Set([...this.tools, ...(external?.tools ?? [])]),
    ];
    const mergedSteps = Math.max(
      this.steps,
      external?.steps ?? 0,
      mergedTools.length,
    );
    const mergedSaid = external?.said?.trim() || this.said.trim() || undefined;
    const commandOut = this.lastCommandOutput.trim() || undefined;
    return {
      steps: mergedSteps,
      tools: mergedTools,
      ...(mergedSaid ? { said: mergedSaid } : {}),
      ...(commandOut ? { lastCommandOutput: commandOut } : {}),
    };
  }

  /**
   * Check whether the subagent has exceeded `inactivityMs` without progress.
   * Returns the stall event on the first check that trips the threshold.
   */
  sweep(external?: {
    steps?: number;
    tools?: readonly string[];
    said?: string;
  }): SubagentStallEvent | null {
    if (this.stallResult) return this.stallResult;
    if (!this.enabled || this.finished || this.waitingForApproval) return null;

    const silentForMs = this.now() - this.lastActivityAt;
    if (silentForMs < this.inactivityMs) return null;

    return this.triggerStall(silentForMs, external);
  }

  /** Force-record a stall when the underlying turn runner reports an inactivity timeout. */
  triggerStall(
    silentForMs = Math.max(this.inactivityMs, this.now() - this.lastActivityAt),
    external?: {
      steps?: number;
      tools?: readonly string[];
      said?: string;
    },
  ): SubagentStallEvent {
    if (this.stallResult) return this.stallResult;
    this.finished = true;
    const progress = this.progressSnapshot(external);
    const minutes = Math.max(1, Math.round(silentForMs / 60_000));
    const stall: SubagentStallEvent = {
      silentForMs,
      minutes,
      message: formatSubagentStallReport({ silentForMs, progress }),
      progress,
    };
    this.stallResult = stall;
    this.controller.abort(new Error(stall.message));
    this.onStall?.(stall);
    return stall;
  }

  /** Mark the watchdog closed when the subagent finishes normally. */
  close(): void {
    this.finished = true;
  }
}
