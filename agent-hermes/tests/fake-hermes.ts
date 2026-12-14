import type { HermesPort } from "../src/hermes-client";
import type { HermesEvent } from "../src/types";

/**
 * A scripted Hermes for the bridge tests. One script per created run; the `/events` endpoint
 * replays the whole script on every request, which is what Hermes does and what makes the resume
 * path testable without Docker.
 */
export class FakeHermes implements HermesPort {
  readonly creates: { input: string; sessionId: string }[] = [];
  readonly approvals: {
    runId: string;
    choice: string;
    requestId: string;
    executionGeneration?: number;
  }[] = [];
  readonly stops: string[] = [];
  readonly idempotencyKeys: (string | undefined)[] = [];
  readonly #scripts: HermesEvent[][];
  readonly #byKey = new Map<string, string>();
  readonly #runs = new Map<string, HermesEvent[]>();
  #next = 0;
  delayMs = 0;
  failCreate: Error | undefined;
  failApproval: Error | undefined;
  failEvents: Error | undefined;

  constructor(scripts: HermesEvent[][] = []) {
    this.#scripts = scripts;
  }

  /** Give an already-created run a script, as a bridge reconnect would find one. */
  seed(runId: string, script: HermesEvent[]): void {
    this.#runs.set(runId, script);
  }

  async createRun(
    input: string,
    sessionId: string,
    _signal?: AbortSignal,
    options?: { idempotencyKey?: string },
  ): Promise<{ runId: string }> {
    if (this.failCreate) throw this.failCreate;
    this.idempotencyKeys.push(options?.idempotencyKey);
    if (options?.idempotencyKey) {
      const existing = this.#byKey.get(options.idempotencyKey);
      if (existing) return { runId: existing };
    }
    const runId = `hermes-${++this.#next}`;
    this.creates.push({ input, sessionId });
    this.#runs.set(runId, this.#scripts.shift() ?? []);
    if (options?.idempotencyKey) this.#byKey.set(options.idempotencyKey, runId);
    return { runId };
  }

  async getRun(runId: string): Promise<Record<string, unknown>> {
    return { run_id: runId, status: "running" };
  }

  async resolveApproval(
    runId: string,
    request: {
      choice: string;
      requestId: string;
      executionGeneration?: number;
    },
  ): Promise<void> {
    if (this.failApproval) throw this.failApproval;
    this.approvals.push({ runId, ...request });
  }

  async stopRun(runId: string): Promise<void> {
    this.stops.push(runId);
  }

  async capabilities(): Promise<Record<string, unknown>> {
    return { features: { run_submission: true, run_approval_response: true } };
  }

  async *events(
    runId: string,
    signal: AbortSignal,
  ): AsyncIterable<HermesEvent> {
    if (this.failEvents) throw this.failEvents;
    for (const event of this.#runs.get(runId) ?? []) {
      if (signal.aborted) return;
      if (this.delayMs > 0) {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, this.delayMs);
          const abort = () => {
            clearTimeout(timer);
            reject(new DOMException("stopped", "AbortError"));
          };
          if (signal.aborted) abort();
          else signal.addEventListener("abort", abort, { once: true });
        });
      }
      if (signal.aborted) return;
      yield event;
    }
  }
}

export function scriptedApprovalRun(promptId = "prompt-1"): HermesEvent[] {
  return [
    {
      event: "tool.started",
      seq: 0,
      tool: "terminal",
      preview: "rm -rf /tmp/proof.txt",
      tool_call_id: "call-1",
    },
    {
      event: "approval.request",
      seq: 1,
      prompt_id: promptId,
      execution_generation: 1,
      command: "rm -rf /tmp/proof.txt",
      description: "delete in root path",
      choices: ["once", "deny", "session", "always"],
      tool_call_id: "call-1",
    },
    {
      event: "approval.settled",
      seq: 2,
      prompt_id: promptId,
      execution_generation: 1,
    },
    {
      event: "tool.completed",
      seq: 3,
      tool: "terminal",
      error: false,
      tool_call_id: "call-1",
      preview: "",
    },
    {
      event: "message.delta",
      seq: 4,
      delta: "A ferramenta terminou.",
    },
    {
      event: "run.completed",
      seq: 5,
      output: "A ferramenta terminou.",
    },
  ];
}
