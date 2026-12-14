import { createHash, timingSafeEqual } from "node:crypto";

/**
 * The MCP face of the bridge: what Hermes connects to, and the only place the run's signed
 * assertion is attached to a tool call.
 *
 * HERMES CANNOT CARRY A RUN IN A HEADER. Its MCP client is configured once, statically, and the
 * transport headers it sends are its own; W3i captured them and none names a person, Bot or run.
 * The bridge is the process that does know: it is holding the AG-UI run and the assertion OpenBot
 * signed for it. So the bridge forwards `tools/list` and `initialize` untouched, and for
 * `tools/call` puts the assertion in `params._meta.openbotRun` — out of the model's reach.
 *
 * ONE RUN AT A TIME. With two runs in flight the proxy cannot tell which one a call belongs to, and
 * guessing would attribute one person's action to another. The bridge's default concurrency is one;
 * this refuses explicitly if a deployment configures more and two are active.
 */
export type McpRunContext = {
  /** The signed assertion of the one active run, when there is exactly one. */
  token?: string;
  /** How many runs are in flight. More than one means no call can be attributed. */
  active: number;
};

export type McpProxyOptions = {
  /** The Platform MCP endpoint, for example `http://127.0.0.1:3906/api/mcp`. */
  platformUrl: string;
  /** The static Bearer the Platform expects from this bridge. */
  platformToken: string;
  /** The static Bearer Hermes presents to this proxy. */
  clientToken: string;
  timeoutMs?: number;
  /** Injected for tests; the process uses the global `fetch`. */
  fetch?: typeof fetch;
  /**
   * Draw an accepted `render_ui` call in the live run. Called only after the Platform MCP accepted
   * the call, so an out-of-catalog interface never reaches the browser. Returns false when there is
   * no single live run to draw into.
   */
  renderUi?: (args: Record<string, unknown>) => boolean | Promise<boolean>;
};

function hashed(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

function sameSecret(left: string, right: string): boolean {
  return timingSafeEqual(hashed(left), hashed(right));
}

function bearer(request: Request): string {
  const value = request.headers.get("authorization") ?? "";
  return value.startsWith("Bearer ") ? value.slice(7).trim() : "";
}

function rpcError(
  id: string | number | null,
  code: number,
  message: string,
): Response {
  return Response.json(
    { jsonrpc: "2.0", id, error: { code, message } },
    { status: 200 },
  );
}

type JsonRpc = {
  jsonrpc?: unknown;
  id?: string | number | null;
  method?: unknown;
  params?: unknown;
};

type RenderUiCall = {
  id: string | number | null;
  args: Record<string, unknown>;
};

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** The `render_ui` call a JSON-RPC message carries, with the arguments Hermes' stream omits. */
function renderUiCall(message: JsonRpc): RenderUiCall | undefined {
  if (message.method !== "tools/call") return undefined;
  const params = record(message.params);
  if (params?.name !== "render_ui") return undefined;
  const args = record(params.arguments);
  if (!args) return undefined;
  return { id: message.id ?? null, args };
}

/**
 * The ids of the render_ui calls the Platform MCP accepted, from its JSON-RPC response.
 *
 * A rejected call comes back as a tool result with `isError: true`, and a call the Platform could
 * not answer at all has no result. Neither is drawn: the browser shows only what the catalog and
 * the server both accepted.
 */
function acceptedRenderIds(body: string, calls: RenderUiCall[]): Set<string> {
  const accepted = new Set<string>();
  if (calls.length === 0) return accepted;
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return accepted;
  }
  const entries = Array.isArray(parsed) ? parsed : [parsed];
  const wanted = new Set(calls.map((call) => String(call.id)));
  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    const id = (entry as { id?: unknown }).id;
    if (!wanted.has(String(id))) continue;
    const result = (entry as { result?: unknown }).result;
    if (!result || typeof result !== "object") continue;
    if ((result as { isError?: unknown }).isError === true) continue;
    accepted.add(String(id));
  }
  return accepted;
}

function inject(
  message: JsonRpc,
  context: McpRunContext,
): { message?: JsonRpc; error?: Response } {
  if (message.method !== "tools/call") return { message };
  if (context.active > 1)
    return {
      error: rpcError(
        message.id ?? null,
        -32002,
        "More than one run is active; the Platform cannot tell which one this call belongs to.",
      ),
    };
  if (!context.token)
    return {
      error: rpcError(
        message.id ?? null,
        -32001,
        "No active run context for this Platform tool call.",
      ),
    };
  const params =
    message.params && typeof message.params === "object"
      ? (message.params as Record<string, unknown>)
      : {};
  const meta =
    params._meta && typeof params._meta === "object"
      ? (params._meta as Record<string, unknown>)
      : {};
  return {
    message: {
      ...message,
      params: {
        ...params,
        _meta: { ...meta, openbotRun: context.token },
      },
    },
  };
}

export function createMcpProxy(
  options: McpProxyOptions,
  context: () => McpRunContext,
): (request: Request) => Promise<Response> {
  const doFetch = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? 60_000;

  return async (request: Request): Promise<Response> => {
    if (!sameSecret(bearer(request), options.clientToken))
      return Response.json(
        { error: "Unauthorized." },
        { status: 401, headers: { "www-authenticate": "Bearer" } },
      );

    let forwarded =
      request.method === "POST" ? await request.text() : undefined;
    let renderable: RenderUiCall[] = [];
    if (forwarded) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(forwarded);
      } catch {
        return rpcError(null, -32700, "Parse error.");
      }
      const current = context();
      const renderCalls: RenderUiCall[] = [];
      if (Array.isArray(parsed)) {
        const out: unknown[] = [];
        for (const entry of parsed) {
          const call = renderUiCall(entry as JsonRpc);
          if (call) renderCalls.push(call);
          const result = inject(entry as JsonRpc, current);
          if (result.error) return result.error;
          out.push(result.message);
        }
        forwarded = JSON.stringify(out);
      } else {
        const call = renderUiCall(parsed as JsonRpc);
        if (call) renderCalls.push(call);
        const result = inject(parsed as JsonRpc, current);
        if (result.error) return result.error;
        forwarded = JSON.stringify(result.message);
      }
      renderable = renderCalls;
    }

    const headers = new Headers();
    for (const [key, value] of request.headers) {
      if (
        ["authorization", "host", "content-length", "connection"].includes(
          key.toLowerCase(),
        )
      )
        continue;
      headers.set(key, value);
    }
    headers.set("authorization", `Bearer ${options.platformToken}`);

    try {
      const upstream = await doFetch(options.platformUrl, {
        method: request.method,
        headers,
        ...(forwarded === undefined ? {} : { body: forwarded }),
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (renderable.length === 0 || !options.renderUi)
        return new Response(upstream.body, {
          status: upstream.status,
          headers: upstream.headers,
        });

      /*
       * A render_ui response is read before it is returned, because whether the browser draws the
       * interface depends on the Platform's verdict: only an accepted call becomes a tool call in
       * the live AG-UI stream. Hermes still gets the same body, byte for byte.
       */
      const body = await upstream.text();
      const accepted = acceptedRenderIds(body, renderable);
      for (const call of renderable) {
        if (!accepted.has(String(call.id))) continue;
        try {
          await options.renderUi(call.args);
        } catch {
          // Drawing must not lose the Platform's answer to the tool call.
        }
      }
      const responseHeaders = new Headers(upstream.headers);
      responseHeaders.delete("content-length");
      responseHeaders.delete("content-encoding");
      return new Response(body, {
        status: upstream.status,
        headers: responseHeaders,
      });
    } catch {
      return rpcError(
        null,
        -32603,
        "The Platform MCP server could not be reached.",
      );
    }
  };
}
