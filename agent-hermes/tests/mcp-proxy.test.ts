import { expect, test } from "bun:test";
import { createMcpProxy, type McpRunContext } from "../src/mcp-proxy";

const CLIENT = "hermes-to-bridge-token-0123456789";
const PLATFORM = "bridge-to-platform-token-0123456789";
const URL = "http://127.0.0.1:3906/api/mcp";

function proxy(context: () => McpRunContext, fetchImpl: typeof fetch) {
  return createMcpProxy(
    {
      platformUrl: URL,
      platformToken: PLATFORM,
      clientToken: CLIENT,
      timeoutMs: 1_000,
      fetch: fetchImpl,
    },
    context,
  );
}

function call(body: unknown, token = CLIENT): Request {
  return new Request("http://bridge.test/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  });
}

function recorder() {
  const seen: { url: string; body?: string; authorization?: string }[] = [];
  const fetchImpl = (async (
    url: string | URL | Request,
    init?: RequestInit,
  ) => {
    seen.push({
      url: String(url),
      ...(typeof init?.body === "string" ? { body: init.body } : {}),
      ...(init?.headers instanceof Headers
        ? { authorization: init.headers.get("authorization") ?? undefined }
        : {}),
    });
    return Response.json({ jsonrpc: "2.0", id: 1, result: { tools: [] } });
  }) as typeof fetch;
  return { seen, fetchImpl };
}

test("a client without the bridge MCP token is refused before anything is forwarded", async () => {
  const { seen, fetchImpl } = recorder();
  const response = await proxy(
    () => ({ active: 1, token: "run" }),
    fetchImpl,
  )(call({ jsonrpc: "2.0", id: 1, method: "tools/list" }, "wrong"));
  expect(response.status).toBe(401);
  expect(seen).toHaveLength(0);
});

test("tools/list is forwarded with the platform token and no run context", async () => {
  const { seen, fetchImpl } = recorder();
  const response = await proxy(
    () => ({ active: 1, token: "run" }),
    fetchImpl,
  )(call({ jsonrpc: "2.0", id: 1, method: "tools/list" }));
  expect(response.status).toBe(200);
  expect(seen).toHaveLength(1);
  expect(seen[0]?.authorization).toBe(`Bearer ${PLATFORM}`);
  expect(seen[0]?.body).not.toContain("openbotRun");
});

test("tools/call gets the live run assertion, replacing any the client supplied", async () => {
  const { seen, fetchImpl } = recorder();
  const response = await proxy(
    () => ({ active: 1, token: "signed-run" }),
    fetchImpl,
  )(
    call({
      jsonrpc: "2.0",
      id: 7,
      method: "tools/call",
      params: {
        name: "register_followup",
        arguments: { leadId: "L-001", message: "oi" },
        _meta: { openbotRun: "forged" },
      },
    }),
  );
  expect(response.status).toBe(200);
  expect(seen[0]?.body).toContain('"openbotRun":"signed-run"');
  expect(seen[0]?.body).not.toContain("forged");
});

test("a tool call with no live run gets an MCP error and never reaches the platform", async () => {
  const { seen, fetchImpl } = recorder();
  const response = await proxy(
    () => ({ active: 0 }),
    fetchImpl,
  )(
    call({
      jsonrpc: "2.0",
      id: 9,
      method: "tools/call",
      params: { name: "register_followup", arguments: {} },
    }),
  );
  expect(response.status).toBe(200);
  const body = (await response.json()) as {
    error?: { code?: number; message?: string };
  };
  expect(body.error?.code).toBe(-32001);
  expect(body.error?.message).toContain("No active run");
  expect(seen).toHaveLength(0);
});

test("two live runs are ambiguous and are refused rather than attributed", async () => {
  const { seen, fetchImpl } = recorder();
  const response = await proxy(
    () => ({ active: 2 }),
    fetchImpl,
  )(
    call({
      jsonrpc: "2.0",
      id: 10,
      method: "tools/call",
      params: { name: "register_followup", arguments: {} },
    }),
  );
  const body = (await response.json()) as { error?: { code?: number } };
  expect(body.error?.code).toBe(-32002);
  expect(seen).toHaveLength(0);
});

function renderProxy(
  drawn: Record<string, unknown>[],
  fetchImpl: typeof fetch,
) {
  return createMcpProxy(
    {
      platformUrl: URL,
      platformToken: PLATFORM,
      clientToken: CLIENT,
      timeoutMs: 1_000,
      fetch: fetchImpl,
      renderUi: (args) => {
        drawn.push(args);
        return true;
      },
    },
    () => ({ active: 1, token: "signed-run" }),
  );
}

const RENDER_ARGS = {
  target: "chat",
  operations: [
    {
      version: "1.0",
      createSurface: { surfaceId: "reserva", catalogId: "turno/ui@1" },
    },
    {
      version: "1.0",
      updateComponents: {
        surfaceId: "reserva",
        components: [
          {
            id: "formulario",
            component: "Form",
            onSubmit: { event: { name: "submit" } },
          },
        ],
      },
    },
  ],
};

test("an accepted render_ui call is drawn with its full arguments, and the Platform's answer is returned", async () => {
  const drawn: Record<string, unknown>[] = [];
  let seenBody = "";
  const fetchImpl = (async (
    _url: string | URL | Request,
    init?: RequestInit,
  ) => {
    seenBody = typeof init?.body === "string" ? init.body : "";
    return Response.json({
      jsonrpc: "2.0",
      id: 11,
      result: {
        content: [{ type: "text", text: '{"status":"rendered"}' }],
        structuredContent: { status: "approved" },
      },
    });
  }) as typeof fetch;
  const response = await renderProxy(
    drawn,
    fetchImpl,
  )(
    call({
      jsonrpc: "2.0",
      id: 11,
      method: "tools/call",
      params: { name: "render_ui", arguments: RENDER_ARGS },
    }),
  );
  expect(response.status).toBe(200);
  expect(seenBody).toContain('"openbotRun":"signed-run"');
  expect(drawn).toEqual([RENDER_ARGS]);
  const body = (await response.json()) as {
    result?: { structuredContent?: { status?: string } };
  };
  expect(body.result?.structuredContent?.status).toBe("approved");
});

test("a render_ui call the Platform rejected is never drawn", async () => {
  const drawn: Record<string, unknown>[] = [];
  const fetchImpl = (async (
    _url: string | URL | Request,
    _init?: RequestInit,
  ) =>
    Response.json({
      jsonrpc: "2.0",
      id: 12,
      result: {
        content: [
          {
            type: "text",
            text: '{"status":"rejected","rejected":[{"index":1,"reason":"unknown component"}]}',
          },
        ],
        structuredContent: { status: "error" },
        isError: true,
      },
    })) as typeof fetch;
  const response = await renderProxy(
    drawn,
    fetchImpl,
  )(
    call({
      jsonrpc: "2.0",
      id: 12,
      method: "tools/call",
      params: { name: "render_ui", arguments: RENDER_ARGS },
    }),
  );
  expect(response.status).toBe(200);
  expect(drawn).toHaveLength(0);
  const body = (await response.json()) as { result?: { isError?: boolean } };
  expect(body.result?.isError).toBe(true);
});

test("a batch draws only the render_ui calls that were accepted", async () => {
  const drawn: Record<string, unknown>[] = [];
  const args = [
    { ...RENDER_ARGS, target: "chat" },
    { ...RENDER_ARGS, target: "sidebar" },
  ];
  const fetchImpl = (async (
    _url: string | URL | Request,
    _init?: RequestInit,
  ) =>
    Response.json([
      {
        jsonrpc: "2.0",
        id: 21,
        result: { content: [{ type: "text", text: "ok" }] },
      },
      {
        jsonrpc: "2.0",
        id: 22,
        result: {
          content: [{ type: "text", text: "rejected" }],
          isError: true,
        },
      },
    ])) as typeof fetch;
  const response = await renderProxy(
    drawn,
    fetchImpl,
  )(
    call([
      {
        jsonrpc: "2.0",
        id: 21,
        method: "tools/call",
        params: { name: "render_ui", arguments: args[0] },
      },
      {
        jsonrpc: "2.0",
        id: 22,
        method: "tools/call",
        params: { name: "render_ui", arguments: args[1] },
      },
    ]),
  );
  expect(response.status).toBe(200);
  expect(drawn).toEqual([args[0]]);
});

test("a call that is not render_ui is passed through untouched", async () => {
  const drawn: Record<string, unknown>[] = [];
  const fetchImpl = (async (
    _url: string | URL | Request,
    _init?: RequestInit,
  ) =>
    Response.json({
      jsonrpc: "2.0",
      id: 31,
      result: { ok: true },
    })) as typeof fetch;
  const response = await renderProxy(
    drawn,
    fetchImpl,
  )(
    call({
      jsonrpc: "2.0",
      id: 31,
      method: "tools/call",
      params: { name: "register_followup", arguments: { message: "oi" } },
    }),
  );
  expect(await response.json()).toEqual({
    jsonrpc: "2.0",
    id: 31,
    result: { ok: true },
  });
  expect(drawn).toHaveLength(0);
});
