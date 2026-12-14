import { type GrantedTool, parametersFor } from "@openbot/toolkit/granted-tool";
import { eq, inArray } from "drizzle-orm";
import { currentRunOrigin, toolsAllowedFor } from "../agents/run-origin";
import type { Database } from "../db/client";
import { mcpServers, mcpTools } from "../db/schema";

/**
 * The tools a Bot uses to configure OpenBot itself, behind the Platform MCP's door.
 *
 * WHY THIS EXISTS. Routines, the Backlog and memory are OpenBot's own, and a Bot on OpenBot's runner
 * holds their tools directly (`index.ts` builds one list per run). A Bot on another framework —
 * Hermes, the engine every new Bot starts on — reaches this deployment only through `/api/mcp`, and
 * that route offered `render_ui`, the verticals and knowledge and nothing else. So the same Bot
 * answered "I can't do that from here" for a routine the person had just asked it for, while the
 * screen in front of them had a Routines page it could have filled in. Which engine a Bot runs on
 * must not decide what it can do about its own configuration.
 *
 * TWO KINDS OF TOOL, and they are offered together because a model does not care which it is:
 *
 * - GRANTED APP TOOLS (`mcp__routines__create_routine`). They live in `mcp_tools` and are reached
 *   through the plugin store's `callTool`, so the grant, the effect classification, the audit row and
 *   the approval gate are all the ones every other surface uses. The listing is read from the
 *   installation's own apps (a `builtin://` address), before any run exists.
 * - BUILT-IN TOOLS (`board_create`, and the person's memory). They carry no grant because they
 *   reach nothing outside this deployment: the Backlog is the person's own list, and a memory is
 *   theirs. They are built per run, from the signed assertion's actor and Bot.
 *
 * NOTHING HERE RE-IMPLEMENTS A RULE. A granted call is the plugin store's, and a built-in one is the
 * tool the runner already hands a Bot. This module only answers the two questions the MCP door asks:
 * what to list, and how to run one call for a signed run.
 */

export type PlatformAppsOptions = {
  database: Database;
  /**
   * The tools one Bot holds, resolved per call so a grant revoked a minute ago already refuses.
   * Names are app-qualified, the way a model is offered them.
   */
  toolsFor(botId: string, actorId: string): Promise<GrantedTool[]>;
  /**
   * One granted call on the signed run's behalf: the plugin store's `callTool`, so the grant, the
   * effect, the trail and the approval gate are the ones every other surface uses.
   */
  call(input: {
    ref: string;
    args: Record<string, unknown>;
    botId: string;
    actorId: string;
    threadId?: string;
    origin: "mcp";
  }): Promise<{ text: string; isError: boolean }>;
  /**
   * The tools every Bot holds without a grant — the Backlog, memory — as the listing offers them.
   *
   * Separate from {@link builtinFor} because `tools/list` carries no run: the bridge forwards it
   * untouched, so there is no signed assertion to read an owner from. The catalog is therefore built
   * once per request with no actor, and only names and words are read out of it.
   */
  builtinCatalog?(): Promise<GrantedTool[]>;
  /** The same tools for one run, bound to its person and Bot. This is what a call executes. */
  builtinFor?(botId: string, actorId: string): Promise<GrantedTool[]>;
};

/** Whether a server row is one of this deployment's own apps, by the address the catalogue gave it. */
export const isBuiltinUrl = (url: string | null): boolean =>
  typeof url === "string" && url.startsWith("builtin://");

/** One listed app tool: a name, its words and its arguments. A listing grants nothing. */
function listedFrom(row: {
  serverId: string;
  name: string;
  description: string;
  inputSchema: unknown;
}): GrantedTool {
  return {
    name: `mcp__${row.serverId}__${row.name}`,
    ref: `${row.serverId}/${row.name}`,
    description: row.description,
    parameters: parametersFor(
      (row.inputSchema ?? {}) as Record<string, unknown>,
    ),
    // A listing is not an execution path: a call resolves the real tool and runs that.
    async execute() {
      return "This is a listing. Call it through the Platform MCP server.";
    },
  };
}

/**
 * The catalog for `tools/list`: what this deployment's apps publish, plus the grantless tools.
 *
 * The granted half is read from the installation rather than from one Bot, because a listing happens
 * before a run exists. A tool this Bot turns out not to hold is refused at call time, by the store's
 * own `decide`, with the sentence it already uses.
 */
/**
 * The names a Hermes profile may claim as configure tools: everything `tools/list` offers.
 *
 * A Hermes profile carries one line of guidance about configuring the app, and it is written only
 * when the Bot holds at least one tool that line names (`configureGuidance` in the shared prompt).
 * That check used to run against the literal `["board_create"]` in `index.ts` — one tool out of the
 * several listed, true by luck. Reading the same list the door publishes means a renamed Backlog or
 * memory tool cannot leave a profile claiming a capability the door no longer has.
 *
 * The listing is deliberately the one `/api/mcp` serves, not `builtinFor`: what a profile may say
 * follows what the door advertises, and a call still resolves the real tool per run.
 */
export async function configureToolsOffered(
  options: PlatformAppsOptions,
): Promise<readonly string[]> {
  const listed = await platformAppTools(options);
  return listed.map((tool) => tool.name);
}

export async function platformAppTools(
  options: PlatformAppsOptions,
): Promise<GrantedTool[]> {
  const servers = await options.database
    .select({ id: mcpServers.id, url: mcpServers.url })
    .from(mcpServers)
    .where(eq(mcpServers.provenance, "first-party"));
  const builtin = servers.filter((server) => isBuiltinUrl(server.url));
  const granted =
    builtin.length === 0
      ? []
      : (
          await options.database
            .select({
              serverId: mcpTools.serverId,
              name: mcpTools.name,
              description: mcpTools.description,
              inputSchema: mcpTools.inputSchema,
            })
            .from(mcpTools)
            .where(
              inArray(
                mcpTools.serverId,
                builtin.map((server) => server.id),
              ),
            )
        ).map(listedFrom);
  const built = options.builtinCatalog ? await options.builtinCatalog() : [];
  return [...granted, ...built];
}

/**
 * One call, on the run's own actor and Bot.
 *
 * A granted tool is a ref the plugin store knows (`routines/create_routine`), resolved from the tools
 * this Bot actually holds and never from the string the model sent. A built-in one is the tool the
 * runner would have handed it, so both engines run the same code.
 */
export async function callPlatformAppTool(
  options: PlatformAppsOptions,
  input: {
    actorId: string;
    botId: string;
    name: string;
    args: Record<string, unknown>;
    threadId?: string;
  },
): Promise<{ text: string; isError: boolean }> {
  const origin = currentRunOrigin();
  const built = options.builtinFor
    ? await options.builtinFor(input.botId, input.actorId)
    : [];
  const builtin = built.find((tool) => tool.name === input.name);
  if (builtin) {
    if (
      origin?.origin === "external" &&
      toolsAllowedFor(origin, [builtin]).length === 0
    ) {
      return {
        text: `Refused. Tool ${input.name} is not allowed in external conversations.`,
        isError: true,
      };
    }
    const text = await builtin.execute(input.args);
    return { text, isError: text.startsWith("Refused.") };
  }
  const tools = await options.toolsFor(input.botId, input.actorId);
  const tool = tools.find((candidate) => candidate.name === input.name);
  if (!tool)
    return {
      text: `This Bot does not hold the tool ${input.name}.`,
      isError: true,
    };
  if (
    origin?.origin === "external" &&
    toolsAllowedFor(origin, [tool]).length === 0
  ) {
    return {
      text: `Refused. Tool ${input.name} is not allowed in external conversations.`,
      isError: true,
    };
  }
  return options.call({
    ref: tool.ref,
    args: input.args,
    botId: input.botId,
    actorId: input.actorId,
    origin: "mcp",
    ...(input.threadId ? { threadId: input.threadId } : {}),
  });
}
