import { createHash, timingSafeEqual } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { DECLINED_BY_PERSON } from "@openbot/shared/approval-outcomes";
import { withApprovalContext } from "@openbot/toolkit/continuation";
import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import type { z } from "zod";
import { type RunAssertion, readRunAssertion } from "../agents/callback-token";
import {
  currentRunOrigin,
  type RunOriginInfo,
  toolsAllowedFor,
  withRunOrigin,
} from "../agents/run-origin";
import { formatEditedDraftResult } from "../approvals/editable-draft";
import { type ApprovalService, approvalDecidedBy } from "../approvals/service";
import {
  ApprovalAlreadyAnsweredError,
  type ApprovalCandidate,
  type ApprovalRecord,
  ApprovalRefusedError,
} from "../approvals/types";
import {
  KNOWLEDGE_TOOL_NAME,
  knowledgeToolDefinition,
} from "../knowledge/tool";
import type { Verticals } from "../verticals";
import {
  callPlatformAppTool,
  type PlatformAppsOptions,
  platformAppTools,
} from "./apps";
import {
  createReadUiGuideTool,
  createRenderUiTool,
  READ_UI_GUIDE_TOOL,
  RENDER_UI_TOOL,
} from "./render-ui";

/**
 * The Platform MCP server, the only door a Hermes run has to a vertical's tools.
 *
 * TWO CREDENTIALS, as the agent callback route has. The static Bearer identifies the bridge that
 * carries every call; the signed run assertion in `params._meta.openbotRun` says which person, Bot
 * and conversation the call is for. The bridge injects the assertion, never the model. Without it,
 * a tool call has no actor to gate, no conversation to ask in, and no run to audit.
 *
 * THE `tools/call` IS PARKED, NOT ANSWERED WITH A CARD. The vertical's own tool runs under
 * `withApprovalContext`; its gate opens the approval and throws the same suspension the browser path
 * throws. This server waits for the person's answer, then re-enters the same tool. The gate consumes
 * the approval exactly once and the tool writes once; a second call with the same request replays
 * the saved result. `origin: "mcp"` keeps the ordinary resume sweep out of the same action.
 *
 * A WAIT THAT ENDS WITH NO ANSWER returns `approval_pending` and leaves the request in PostgreSQL.
 * The durable continuation for that case is M4; here the person can still answer it and a retry
 * replays the result.
 */
export type PlatformMcpOptions = {
  /** The shared secret the bridge presents. Never leaves the server or the bridge. */
  token: string;
  /** The deployment key that signed the run assertion. */
  encryptionKey: string;
  verticals: Verticals;
  approvals: ApprovalService;
  /** The knowledge tool, resolved per signed run. Absent leaves it out of the catalog. */
  knowledge?: {
    toolsFor(input: {
      actorId?: string | null;
      botId?: string | null;
    }): Promise<GrantedTool[]>;
    hasAnyBase(): Promise<boolean>;
  };
  /**
   * Whether the deployment draws generated interfaces at all (`OPENBOT_GENERATIVE_UI`).
   *
   * ONE FLAG, THREE DOORS (A2UI, #110). The runtime middleware and `capabilities.generativeUi` both
   * read it; this one did not, so with the feature off a Bot on MCP still saw `render_ui` in
   * `tools/list` and could write an interface nothing would ever draw. Absent means on, which is the
   * deployment default.
   */
  generativeUi?: boolean;
  /** How long one `tools/call` waits for a decision before answering `approval_pending`. */
  approvalWaitMs?: number;
  /** How often the parked call reads the approval row. */
  pollMs?: number;
  /** Records the platform approval on the run journal, when there is one. */
  onApproval?: (openbotRunId: string, approvalId: string) => Promise<void>;
  /**
   * The apps OpenBot itself ships — Routines, the Backlog, memory — as tools this door offers.
   *
   * Absent leaves the door as it was. Present, a Bot on another framework reaches the same tools a
   * Bot on OpenBot's runner holds, through the plugin store's own grant, effect and approval, so
   * which engine it runs on stops deciding what it can configure. See `./apps.ts`.
   */
  apps?: PlatformAppsOptions;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
};

export type PlatformMcp = {
  handle(request: Request): Promise<Response>;
};

const DEFAULT_APPROVAL_WAIT_MS = 55_000;
const DEFAULT_POLL_MS = 100;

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

type CallStatus = "approved" | "approval_pending" | "denied" | "error";

function toolResult(
  status: CallStatus,
  text: string,
  approvalId?: string,
): {
  content: { type: "text"; text: string }[];
  structuredContent: Record<string, unknown>;
  isError?: true;
} {
  /*
   * Some MCP clients surface only `structuredContent` to the model. The tool's own answer is the
   * text; mirror it under `result` so a read such as `list_inactive_leads` is not reduced to
   * `{"status":"approved"}`.
   */
  let result: unknown = text;
  try {
    result = JSON.parse(text);
  } catch {
    // A non-JSON result stays the text.
  }
  return {
    content: [{ type: "text", text }],
    structuredContent: {
      status,
      ...(approvalId ? { approvalId } : {}),
      result,
    },
    ...(status === "denied" || status === "error" ? { isError: true } : {}),
  };
}

export async function createPlatformMcp(
  options: PlatformMcpOptions,
): Promise<PlatformMcp> {
  const now = options.now ?? Date.now;
  const sleep =
    options.sleep ??
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const waitMs = options.approvalWaitMs ?? DEFAULT_APPROVAL_WAIT_MS;
  const pollMs = options.pollMs ?? DEFAULT_POLL_MS;

  /*
   * Every candidate this door opens is marked as the parked MCP kind, so the approval store does not
   * also enqueue the ordinary resume sweep. The parked call is the executor.
   */
  const gate = (candidate: ApprovalCandidate) => {
    const activeOrigin = currentRunOrigin();
    return options.approvals.gate({
      ...candidate,
      origin: "mcp",
      ...(activeOrigin
        ? {
            runOrigin: candidate.runOrigin ?? activeOrigin.origin,
            ...((candidate.runOriginChannel ?? activeOrigin.channel)
              ? {
                  runOriginChannel:
                    candidate.runOriginChannel ?? activeOrigin.channel,
                }
              : {}),
          }
        : {}),
    });
  };

  // The catalog is what `tools/list` offers. Execution resolves the real Bot from the run and asks
  // the registry again, so a tool listed here can never run as a Bot the package does not own.
  //
  // `render_ui` belongs to every Bot ONLY WHEN THE DEPLOYMENT DRAWS INTERFACES. With the feature off
  // the door is not offered at all, which is the same decision the runtime middleware and the
  // capability make: off means off, in every place a Bot could ask.
  const renderUi = options.generativeUi === false ? null : createRenderUiTool();
  const readUiGuide =
    options.generativeUi === false ? null : createReadUiGuideTool();
  const catalog: GrantedTool[] = [
    ...(renderUi ? [renderUi] : []),
    ...(readUiGuide ? [readUiGuide] : []),
    ...options.verticals.catalog({
      actorId: "",
      approvalGate: gate,
      decidedBy: () => approvalDecidedBy(),
    }),
  ];

  const waitForDecision = async (
    actorId: string,
    approvalId: string,
  ): Promise<ApprovalRecord> => {
    const deadline = now() + waitMs;
    for (;;) {
      const request = await options.approvals.store.get(actorId, approvalId);
      if (request.status !== "pending" || now() >= deadline) return request;
      await sleep(pollMs);
    }
  };

  const executeTool = async (
    assertion: RunAssertion,
    signed: string,
    name: string,
    args: Record<string, unknown>,
    requestId: string | number,
  ): Promise<ReturnType<typeof toolResult>> => {
    const threadId = assertion.threadId;
    if (!threadId)
      throw new McpError(
        ErrorCode.InvalidParams,
        "This run carries no conversation to ask the person in.",
      );
    const runOrigin: RunOriginInfo = {
      origin: assertion.runOrigin ?? "owner",
      ...(assertion.runOriginChannel
        ? { channel: assertion.runOriginChannel }
        : {}),
    };

    return withRunOrigin(runOrigin, async () => {
      const tools = [
        ...options.verticals.toolsFor({
          actorId: assertion.actorId,
          botId: assertion.botId,
          approvalGate: gate,
          decidedBy: () => approvalDecidedBy(),
        }),
        ...(options.knowledge
          ? await options.knowledge.toolsFor({
              actorId: assertion.actorId,
              botId: assertion.botId,
            })
          : []),
      ];
      /*
       * AN APP'S OWN TOOL RUNS THROUGH THE STORE, NOT THROUGH THIS SERVER'S GATE.
       *
       * The plugin store's `callTool` already asks the approval gate with the app's own ref and
       * arguments, writes the trail and runs the call (`plugins/plugin-store/calls.ts`). Asking here as
       * well would open a second card for one action — the same reason a Hermes profile trusts this
       * door (`trust: full`). A write parks in that gate exactly as it does on the runner, and the
       * person's answer resumes the run the ordinary way.
       */
      const listed = (
        options.apps ? await platformAppTools(options.apps) : []
      ).find((candidate) => candidate.name === name);
      const tool =
        listed ??
        (name === RENDER_UI_TOOL
          ? renderUi
          : name === READ_UI_GUIDE_TOOL
            ? readUiGuide
            : (tools.find((candidate) => candidate.name === name) ??
              /*
               * The catalog is built before a run exists, so it lists the knowledge tool whenever the
               * installation has any base. This run may reach none (a visitor whose Bot has no company
               * base bound); answer with the same "nothing matched" sentence instead of an MCP error.
               */
              (name === KNOWLEDGE_TOOL_NAME
                ? knowledgeToolDefinition()
                : undefined)));
      if (!tool)
        throw new McpError(
          ErrorCode.MethodNotFound,
          `This Bot does not hold the tool ${name}.`,
        );

      // External-origin calls must pass the same strict allowlist as the local runner (#806).
      // For `listed` app tools, `callPlatformAppTool` resolves the real per-Bot tool (with its
      // `audience`, `personalVault`, `ownerConnector`, and `privateServer` flags) and enforces
      // `toolsAllowedFor` right before execution.
      if (
        runOrigin.origin === "external" &&
        !listed &&
        toolsAllowedFor(runOrigin, [tool]).length === 0
      ) {
        return toolResult(
          "error",
          `Refused. Tool ${name} is not allowed in external conversations.`,
        );
      }

      const toolCallId = `mcp-${String(requestId)}`;
      const continuation = {
        runId: assertion.runId,
        threadId,
        toolCallId,
        toolName: name,
        args,
        messages: [
          {
            id: `mcp-${toolCallId}`,
            role: "user" as const,
            content: "",
          },
        ],
        state: {},
        context: [],
        forwardedProps: { openbotRun: signed },
        ...(assertion.initiator ? { initiator: assertion.initiator } : {}),
      };
      const run = (effectiveArgs: Record<string, unknown> = args) =>
        withApprovalContext(
          { ...continuation, args: effectiveArgs },
          async () => {
            if (listed && options.apps)
              return callPlatformAppTool(options.apps, {
                actorId: assertion.actorId,
                botId: assertion.botId,
                name,
                args: effectiveArgs,
                threadId,
              });
            return { text: await tool.execute(effectiveArgs), isError: false };
          },
        );

      let approvalId: string | undefined;
      try {
        const answer = await run();
        const result = answer.text;
        if (answer.isError) return toolResult("error", result, approvalId);
        if (name === RENDER_UI_TOOL) {
          try {
            const parsed = JSON.parse(result) as { status?: unknown };
            if (parsed.status === "rejected")
              return toolResult("error", result, approvalId);
          } catch {
            // A render_ui result that is not JSON is still returned to the caller.
          }
        }
        return toolResult("approved", result, approvalId);
      } catch (error) {
        if (!(error instanceof HeadlessToolSuspension)) {
          if (error instanceof ApprovalAlreadyAnsweredError)
            return toolResult("denied", DECLINED_BY_PERSON, approvalId);
          if (error instanceof ApprovalRefusedError)
            return toolResult("error", error.message, approvalId);
          throw error;
        }
        approvalId =
          typeof error.waiting.approvalId === "string"
            ? error.waiting.approvalId
            : undefined;
        if (!approvalId)
          throw new McpError(
            ErrorCode.InternalError,
            "The approval did not carry an id.",
          );
        // Best effort: the approval is already durable; the run journal is a pointer for reconciliation.
        await options
          .onApproval?.(assertion.runId, approvalId)
          .catch(() => undefined);

        const decided = await waitForDecision(assertion.actorId, approvalId);
        if (decided.status === "denied")
          return toolResult("denied", DECLINED_BY_PERSON, approvalId);
        if (decided.result) {
          const failed = Boolean(decided.result.error);
          return toolResult(
            failed ? "error" : "approved",
            decided.result.content,
            approvalId,
          );
        }
        if (decided.status === "approved") {
          try {
            const effectiveArgs =
              decided.action.args &&
              typeof decided.action.args === "object" &&
              !Array.isArray(decided.action.args)
                ? (decided.action.args as Record<string, unknown>)
                : args;
            const result = await run(effectiveArgs);
            const text =
              !result.isError && decided.action.draftEdit
                ? formatEditedDraftResult(result.text, decided.action.draftEdit)
                : result.text;
            return toolResult(
              result.isError ? "error" : "approved",
              text,
              approvalId,
            );
          } catch (again) {
            if (again instanceof ApprovalAlreadyAnsweredError)
              return toolResult("denied", DECLINED_BY_PERSON, approvalId);
            if (again instanceof ApprovalRefusedError)
              return toolResult("error", again.message, approvalId);
            throw again;
          }
        }
        if (decided.status === "pending")
          return toolResult(
            "approval_pending",
            "This action is waiting for the person's approval. Nothing was recorded.",
            approvalId,
          );
        return toolResult(
          "error",
          "That approval was already being carried out. Nothing was repeated.",
          approvalId,
        );
      }
    });
  };

  const newServer = async (
    hasKnowledge: boolean,
    listOrigin?: RunOriginInfo,
  ): Promise<McpServer> => {
    const server = new McpServer({
      name: "openbot-platform",
      version: "1.0.0",
    });
    /*
     * The knowledge tool is added per request, not at boot: a base an administrator adds while the
     * server runs must be visible to a Hermes agent without a restart. `hasAnyBase` is one indexed
     * read, and the catalog of the package's own tools is still built once.
     */
    /*
     * The apps' tools are listed per request, beside the static catalog. They are registered here
     * rather than read in `executeTool` alone, because the SDK only reaches a handler for a tool it
     * was registered with: a tool that answers `tools/list` and has no registration is a name the
     * model can see and cannot call.
     */
    const apps = options.apps ? await platformAppTools(options.apps) : [];
    const rawTools = hasKnowledge
      ? [knowledgeToolDefinition(), ...catalog, ...apps]
      : [...catalog, ...apps];
    const tools =
      listOrigin?.origin === "external"
        ? toolsAllowedFor(listOrigin, rawTools)
        : rawTools;
    for (const tool of tools) {
      server.registerTool(
        tool.name,
        {
          description: tool.description,
          inputSchema: tool.parameters as z.ZodType,
          ...(tool.reads ? { annotations: { readOnlyHint: true } } : {}),
        },
        async (args, extra) => {
          const signed = extra._meta?.openbotRun;
          const assertion = readRunAssertion(signed, options.encryptionKey);
          if (!assertion)
            throw new McpError(
              ErrorCode.InvalidParams,
              "A valid run context is required for a Platform tool call.",
            );
          return executeTool(
            assertion,
            signed as string,
            tool.name,
            (args ?? {}) as Record<string, unknown>,
            extra.requestId,
          );
        },
      );
    }
    return server;
  };

  return {
    async handle(request: Request): Promise<Response> {
      if (!sameSecret(bearer(request), options.token))
        return Response.json(
          { error: "Unauthorized." },
          { status: 401, headers: { "www-authenticate": "Bearer" } },
        );
      let listOrigin: RunOriginInfo | undefined;
      if (request.method === "POST") {
        try {
          const peek = (await request.clone().json()) as {
            method?: unknown;
            params?: { _meta?: { openbotRun?: unknown } };
          } | null;
          if (peek?.method === "tools/list") {
            const assertion = readRunAssertion(
              peek.params?._meta?.openbotRun,
              options.encryptionKey,
            );
            if (assertion?.runOrigin === "external") {
              listOrigin = {
                origin: "external",
                ...(assertion.runOriginChannel
                  ? { channel: assertion.runOriginChannel }
                  : {}),
              };
            }
          }
        } catch {
          // Non-JSON or unreadable body: let the MCP transport handle validation.
        }
      }
      /*
       * One server and one transport per HTTP request: the SDK's stateless mode refuses to reuse a
       * transport across requests, and there is no per-run MCP session to keep. The tool call that
       * waits for a decision stays inside its own request.
       */
      const server = await newServer(
        options.knowledge ? await options.knowledge.hasAnyBase() : false,
        listOrigin,
      );
      const transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      await server.connect(transport);
      return transport.handleRequest(request);
    },
  };
}
