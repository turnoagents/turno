import type { HermesEvent } from "./types";

/**
 * The HTTP client for Hermes' Runs API, and the port the bridge is tested against.
 *
 * Every method takes a signal. A run is stopped by aborting its event stream and then calling
 * `stopRun`; control calls get their own short deadline so a wedged approval cannot hold the
 * bridge's request open for ever.
 */
export type HermesPort = {
  createRun(
    input: string,
    sessionId: string,
    signal?: AbortSignal,
    options?: { idempotencyKey?: string },
  ): Promise<{ runId: string }>;
  events(runId: string, signal: AbortSignal): AsyncIterable<HermesEvent>;
  getRun(runId: string, signal?: AbortSignal): Promise<Record<string, unknown>>;
  resolveApproval(
    runId: string,
    request: {
      choice: string;
      requestId: string;
      executionGeneration?: number;
    },
    signal?: AbortSignal,
  ): Promise<void>;
  stopRun(runId: string, signal?: AbortSignal): Promise<void>;
  capabilities(signal?: AbortSignal): Promise<Record<string, unknown>>;
};

/** A failure whose message is safe to show a person; the cause stays out of the event. */
export class HermesError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly code?: string,
  ) {
    super(message);
    this.name = "HermesError";
  }
}

const CONTROL_TIMEOUT_MS = 15_000;

function controlSignal(signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(CONTROL_TIMEOUT_MS);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

function jsonHeaders(apiKey: string): Record<string, string> {
  return {
    authorization: `Bearer ${apiKey}`,
    accept: "application/json",
    "content-type": "application/json",
  };
}

async function failure(response: Response): Promise<HermesError> {
  const status = response.status;
  // The body can carry a provider key or a whole prompt. Read it only to find the machine-readable
  // code, never to put it in the error a person sees.
  const body = (await response.json().catch(() => undefined)) as
    | { error?: { message?: unknown; code?: unknown }; code?: unknown }
    | undefined;
  const code =
    typeof body?.error?.code === "string"
      ? body.error.code
      : typeof body?.code === "string"
        ? body.code
        : undefined;
  if (status === 401 || status === 403)
    return new HermesError(
      "The bridge could not authenticate to the Hermes agent.",
      status,
      code,
    );
  if (status === 404)
    return new HermesError(
      "The Hermes agent does not expose that endpoint.",
      status,
      code,
    );
  if (status === 409)
    return new HermesError(
      "The Hermes run is not in a state that accepts this request.",
      status,
      code,
    );
  return new HermesError("The Hermes agent refused the request.", status, code);
}

export class HermesClient implements HermesPort {
  constructor(
    private readonly baseUrl: string,
    private readonly apiKey: string,
  ) {}

  private url(path: string): string {
    return `${this.baseUrl}${path}`;
  }

  private async request(
    path: string,
    init: RequestInit,
    signal?: AbortSignal,
  ): Promise<Response> {
    let response: Response;
    try {
      response = await fetch(this.url(path), {
        ...init,
        headers: { ...jsonHeaders(this.apiKey), ...init.headers },
        signal: controlSignal(signal),
      });
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError")
        throw new HermesError(
          "The Hermes agent did not answer in time.",
          undefined,
          "timeout",
        );
      throw new HermesError(
        "The Hermes agent could not be reached.",
        undefined,
        "unreachable",
      );
    }
    if (!response.ok) throw await failure(response);
    return response;
  }

  async createRun(
    input: string,
    sessionId: string,
    signal?: AbortSignal,
    options?: { idempotencyKey?: string },
  ): Promise<{ runId: string }> {
    const response = await this.request(
      "/v1/runs",
      {
        method: "POST",
        body: JSON.stringify({ input, session_id: sessionId }),
        ...(options?.idempotencyKey
          ? { headers: { "idempotency-key": options.idempotencyKey } }
          : {}),
      },
      signal,
    );
    const body = (await response.json().catch(() => undefined)) as
      | { run_id?: unknown }
      | undefined;
    if (typeof body?.run_id !== "string" || !body.run_id)
      throw new HermesError(
        "The Hermes agent did not return a run id.",
        response.status,
        "invalid_response",
      );
    return { runId: body.run_id };
  }

  async getRun(
    runId: string,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    const response = await this.request(
      `/v1/runs/${encodeURIComponent(runId)}`,
      { method: "GET" },
      signal,
    );
    const body = await response.json().catch(() => undefined);
    if (!body || typeof body !== "object")
      throw new HermesError(
        "The Hermes agent returned an invalid run status.",
        response.status,
        "invalid_response",
      );
    return body as Record<string, unknown>;
  }

  async resolveApproval(
    runId: string,
    request: {
      choice: string;
      requestId: string;
      executionGeneration?: number;
    },
    signal?: AbortSignal,
  ): Promise<void> {
    await this.request(
      `/v1/runs/${encodeURIComponent(runId)}/approval`,
      {
        method: "POST",
        body: JSON.stringify({
          choice: request.choice,
          request_id: request.requestId,
          ...(request.executionGeneration === undefined
            ? {}
            : { execution_generation: request.executionGeneration }),
        }),
      },
      signal,
    );
  }

  async stopRun(runId: string, signal?: AbortSignal): Promise<void> {
    try {
      await this.request(
        `/v1/runs/${encodeURIComponent(runId)}/stop`,
        { method: "POST", body: JSON.stringify({}) },
        signal,
      );
    } catch (error) {
      // A run that already finished is not a failure of the stop. Anything else is logged by the
      // caller, which still closes the stream.
      if (error instanceof HermesError && error.status === 409) return;
      throw error;
    }
  }

  async capabilities(signal?: AbortSignal): Promise<Record<string, unknown>> {
    const response = await this.request(
      "/v1/capabilities",
      { method: "GET" },
      signal,
    );
    const body = await response.json().catch(() => undefined);
    return body && typeof body === "object"
      ? (body as Record<string, unknown>)
      : {};
  }

  async *events(
    runId: string,
    signal: AbortSignal,
  ): AsyncIterable<HermesEvent> {
    let response: Response;
    try {
      response = await fetch(
        this.url(`/v1/runs/${encodeURIComponent(runId)}/events`),
        {
          method: "GET",
          headers: {
            authorization: `Bearer ${this.apiKey}`,
            accept: "text/event-stream",
          },
          signal,
        },
      );
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      throw new HermesError(
        "The Hermes agent could not be reached.",
        undefined,
        "unreachable",
      );
    }
    if (!response.ok) throw await failure(response);
    if (!response.body)
      throw new HermesError(
        "The Hermes agent returned no event stream.",
        response.status,
        "invalid_response",
      );
    yield* parseSse(response.body, signal);
  }
}

/** Yield one parsed object per SSE `data:` frame. Comment and `[DONE]` frames are skipped. */
export async function* parseSse(
  body: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
): AsyncIterable<HermesEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      if (signal?.aborted) return;
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      while (true) {
        const boundary = /\r?\n\r?\n/.exec(buffer);
        if (!boundary || boundary.index === undefined) break;
        const frame = buffer.slice(0, boundary.index);
        buffer = buffer.slice(boundary.index + boundary[0].length);
        const data = frame
          .split(/\r?\n/)
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).replace(/^ /, ""))
          .join("\n");
        if (!data || data === "[DONE]") continue;
        try {
          const parsed: unknown = JSON.parse(data);
          if (parsed && typeof parsed === "object") yield parsed as HermesEvent;
        } catch {
          // A frame the bridge cannot read is not a reason to kill a run whose other events are
          // still arriving. Hermes' own protocol guarantees JSON; a proxy's keep-alive does not.
        }
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}
