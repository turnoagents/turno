import { createHash } from "node:crypto";
import { declaredHarness } from "@openbot/shared/harnesses";
import type { Context, MiddlewareHandler } from "hono";
import { Hono } from "hono";
import type { AuditEventType, AuditStore } from "../audit";
import { recordAuditEvent } from "../audit";
import type { AppVariables } from "../auth/guards";
/*
 * The conversation shapes the subjects route answers with (`#98`, fatia 1). Reused rather than
 * re-declared: the sidebar draws a main and a subject with the same components, so the two must not
 * drift into two shapes.
 */
import {
  channelDto,
  channelSummaryDto,
  MAX_CHANNEL_PAGE,
} from "../channels/routes";
import { parsePageLimit } from "../paging";
import { afterExposureChange } from "../plugins/exposure-change";
import type { SharedUseStore } from "../plugins/shared-use-store";
import { forgetRuntimeInfo } from "../runtime-info-cache";
import { testAgentConnection } from "./connection-test";
import { checkAgentEndpoint } from "./endpoint";
import { takesModelChoice } from "./harness-model";
import { isolationState, mayIsolate } from "./isolation";
import { isManagedEndpoint } from "./managed-endpoint";
import {
  type AgentModelSettingsStore,
  checkAgentModels,
  type OfferedCatalogue,
  parseAgentModelInput,
} from "./model-settings";
import { canManageAgent } from "./profile-policy";
import {
  AgentAssignedError,
  AgentNotFoundError,
  AgentNotManageableError,
  type AgentProfileStore,
  IsolationRefusedError,
  ManagedAgentUnavailableError,
  ProtectedAgentError,
} from "./profile-store";
import type {
  AgentActor,
  AgentProfile,
  CreateAgentInput,
} from "./profile-types";
import {
  type AgentTemplate,
  installName,
  loadAgentTemplates,
  localizeTemplate,
  normalizeTemplateLocale,
} from "./templates";

type AgentInputParseResult =
  | {
      ok: true;
      /**
       * An EDIT may omit name and description, which the store leaves alone (#381 N7). A creation
       * has both, and the route refuses to store one without them.
       */
      value: Omit<CreateAgentInput, "name" | "roleDescription"> & {
        name?: string;
        roleDescription?: string;
      };
    }
  | { ok: false; error: string };

type AgentInputObject = {
  name?: unknown;
  title?: unknown;
  roleDescription?: unknown;
  visibility?: unknown;
  endpoint?: unknown;
  auth?: unknown;
  isolated?: unknown;
  instructions?: unknown;
  harness?: unknown;
  avatarSeed?: unknown;
};

/**
 * Parse and validate what a user typed into the agent form.
 *
 * `allowPrivateHosts` is passed in rather than read from configuration here so this stays a pure
 * function: a developer's own agent lives on localhost, and a hosted deployment must refuse exactly
 * that, so the answer depends on the deployment and the test suite needs to exercise both.
 */
export function parseAgentInput(
  input: unknown,
  allowPrivateHosts = false,
  /** Private addresses this deployment named as acceptable. Empty is the default posture. */
  allowedHosts: ReadonlySet<string> = new Set(),
  /** The deployment's own agent addresses, reachable at exactly those URLs; see checkAgentEndpoint. */
  managedEndpoints?: readonly (string | URL)[],
  /**
   * Whether the token-based Claude Agent SDK harness is offered here. It is a Desktop feature: the
   * web and client instances keep it out of the catalogue and refuse it at creation.
   */
  allowClaudeAgentSdk = false,
  /**
   * Whether this is an EDIT, where a field the body does not carry keeps its current value
   * (#381 N7). A creation still requires a name and a description; an edit may move only the title.
   */
  partial = false,
): AgentInputParseResult {
  if (!isAgentInputObject(input)) {
    return { ok: false, error: "Agent input must be a JSON object." };
  }

  let name: string | undefined;
  if (partial && input.name === undefined) {
    name = undefined;
  } else {
    const bounded = boundedText(
      input.name,
      80,
      "Name must be text between 1 and 80 characters.",
    );
    if (typeof bounded !== "string") return bounded;
    name = bounded;
  }

  if (typeof input.title !== "string" || input.title.trim().length > 120) {
    return {
      ok: false,
      error: "Title must be text of 120 characters or fewer.",
    };
  }
  const title = input.title.trim();

  let roleDescription: string | undefined;
  if (partial && input.roleDescription === undefined) {
    roleDescription = undefined;
  } else {
    const bounded = boundedText(
      input.roleDescription,
      1000,
      "What it does must be text between 1 and 1000 characters.",
    );
    if (typeof bounded !== "string") return bounded;
    roleDescription = bounded;
  }

  /*
   * OPTIONAL ON AN EDIT, REQUIRED ON A CREATION (#379 R06). The form sends it either way, but an
   * edit that carries only what it means to change — a title, the instructions, the model — used to
   * be refused for lacking a field it was not trying to move. Absent means "leave it as it is",
   * exactly like `auth` and `isolated`; the route fills in the current value, because the profile is
   * still created with one and every trail row still names it.
   */
  let visibility: "public" | "private" | undefined;
  if (input.visibility !== undefined) {
    if (typeof input.visibility !== "string") {
      return { ok: false, error: "Visibility must be public or private." };
    }
    const asked = input.visibility.trim();
    if (asked !== "public" && asked !== "private") {
      return { ok: false, error: "Visibility must be public or private." };
    }
    visibility = asked;
  }

  // The endpoint is optional and checked. Absent means the Bot in the box, which is what most people
  // want on their first go. Present means this server will POST to an address a person chose, so it
  // goes through the same target check as navigation before it is allowed anywhere near the database.
  let endpoint: string | undefined;
  if (input.endpoint !== undefined && input.endpoint !== "") {
    const verdict = checkAgentEndpoint(input.endpoint, {
      allowPrivateHosts,
      allowedHosts,
      ...(managedEndpoints ? { managedEndpoints } : {}),
    });
    if (!verdict.allowed) return { ok: false, error: verdict.reason };
    endpoint = verdict.url;
  }

  // The key is optional and write-only. An absent field leaves an existing key alone; sending one
  // replaces it. There is no way to read one back, here or anywhere.
  let auth: { header: string; value: string } | undefined;
  if (input.auth !== undefined && input.auth !== null) {
    const supplied = input.auth as { header?: unknown; value?: unknown };
    const value =
      typeof supplied.value === "string" ? supplied.value.trim() : "";
    if (value) {
      const header =
        typeof supplied.header === "string" && supplied.header.trim()
          ? supplied.header.trim()
          : "Authorization";
      if (!/^[A-Za-z0-9-]+$/.test(header)) {
        return { ok: false, error: "That is not a valid header name." };
      }
      // Refused here rather than discovered on the first run. This value is encrypted and stored,
      // and then sent as a header on every turn the Bot takes; one that cannot be a header value
      // throws inside `fetch` every one of those times, long after the form said it was saved.
      const unsendable = unsendableHeaderValue(value);
      if (unsendable) {
        return {
          ok: false,
          error: `That key contains ${unsendable}, so it cannot be sent as a header.`,
        };
      }
      auth = { header, value };
    }
  }

  // Absent is "leave it as it is", so only a present value is checked. A string "true" is refused
  // rather than read as yes: this decides which computer a Bot runs on.
  if (input.isolated !== undefined && typeof input.isolated !== "boolean") {
    return { ok: false, error: "Isolated must be true or false." };
  }
  const isolated = input.isolated;

  /*
   * The framework a person named for an agent they run themselves, by its id in the harness list.
   * Kept only with an address: a Bot with none runs here, on OpenBot. See `frameworkOf`.
   */
  let harness: string | undefined;
  if (input.harness !== undefined && input.harness !== "") {
    const named = declaredHarness(input.harness);
    if (!named)
      return {
        ok: false,
        error: "Turno doesn't know that framework. Pick one from the list.",
      };
    if (named.id === "claude-agent-sdk" && !allowClaudeAgentSdk)
      return {
        ok: false,
        error:
          "The Claude Agent SDK harness is only available in Turno Desktop.",
      };
    if (endpoint) harness = named.id;
  }

  /*
   * Absent leaves them as they are. Every Bot may carry instructions apart from what it does; the
   * 20.000 ceiling is the longest imported AGENTS.md this deployment has seen plus room, and it is
   * deliberately far above `roleDescription` (1000): the profile says what the Bot does, the
   * instructions are its whole working text.
   */
  let instructions: string | undefined;
  if (input.instructions !== undefined) {
    const bounded = boundedText(
      input.instructions,
      MAX_INSTRUCTIONS,
      `Instructions must be text between 1 and ${MAX_INSTRUCTIONS} characters.`,
    );
    if (typeof bounded !== "string") return bounded;
    instructions = bounded;
  }

  let avatarSeed: string | undefined;
  if (input.avatarSeed !== undefined) {
    if (typeof input.avatarSeed !== "string") {
      return { ok: false, error: "The chosen face must be a string." };
    }
    const chosen = input.avatarSeed.trim();
    // `turno:<color>:<look>` from the first picker, `turno2:<head>:<expression>:<detail>:<color>`
    // from the face family (Pixel, 12/11), `feltro:NNN` from the 100 felt characters (CEO, 12/12).
    if (
      !/^turno:[a-z]{1,20}:[0-2]$/.test(chosen) &&
      !/^turno2:[a-z]{1,20}:[a-z]{1,20}:[a-z]{1,20}:[a-z]{1,20}$/.test(
        chosen,
      ) &&
      !/^feltro:(0\d[1-9]|0[1-9]0|100)$/.test(chosen) &&
      !/^turno3:(circle|squircle|egg|hexagon|bean|cloud):(calm|bright|focus|smirk|curious|chill):(none|glasses|headset|pencil|clipboard|envelope|grid):(mint|coral|pink|blue|amber|violet|teal|orange):(none|franja|topete|coque|cacheado|laco|bone|chiquinhas|mexas):(carvao|castanho|ruivo|loiro|azulado|rosa|branco)$/.test(
        chosen,
      )
    ) {
      return { ok: false, error: "That is not a face this deployment offers." };
    }
    avatarSeed = chosen;
  }

  return {
    ok: true,
    value: {
      name,
      title,
      roleDescription,
      visibility,
      endpoint,
      auth,
      ...(isolated === undefined ? {} : { isolated }),
      ...(instructions === undefined ? {} : { instructions }),
      ...(harness === undefined ? {} : { harness }),
      ...(avatarSeed === undefined ? {} : { avatarSeed }),
    },
  };
}

function isAgentInputObject(input: unknown): input is AgentInputObject {
  return typeof input === "object" && input !== null && !Array.isArray(input);
}

/**
 * What in this value stops it being a header, or null when nothing does.
 *
 * `new Headers()` refuses a line break, a NUL, and any code point above U+00FF, and it refuses them
 * by throwing a TypeError from inside `fetch` — which is not a decision this deployment gets to
 * take part in. Both surfaces below take a header value from the same box on the same form and
 * neither looked, so the throw arrived somewhere that reads as something else entirely: on the
 * connection test it lands in the catch written for a dead host, and the person is told "this server
 * could not reach that address", which sends them to their tunnel and their firewall over a key
 * they had just pasted with a wrapped line in it. A hyphen a document turned into an en dash does
 * the same thing, and looks like nothing at all in a password box.
 *
 * The description never contains the value. This is asked of a credential on one of the two paths,
 * and one character of a secret in an error message is one character too many.
 */
function unsendableHeaderValue(value: string): string | null {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code === 0x0a || code === 0x0d) return "a line break";
    if (code === 0) return "a null character";
    if (code > 0xff) return "a character that cannot go in a header value";
  }
  return null;
}

/**
 * Parse and validate the headers a person attaches to a connection test.
 *
 * Unvalidated, the route cast any object straight into the probe `fetch`, so an array value, a
 * nested object, or a `__proto__` key travelled into the network call and threw a TypeError 500 —
 * or probed header handling the deployment never meant to exercise. Names follow the same rule as
 * the stored agent auth header; values must be strings; the whole map is capped so a pasted dump
 * cannot balloon the probe.
 */
export function parseConnectionHeaders(
  input: unknown,
):
  | { ok: true; value: Record<string, string> | undefined }
  | { ok: false; error: string } {
  if (input === undefined) return { ok: true, value: undefined };
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return { ok: false, error: "Headers must be an object of name to value." };
  }
  /*
   * A JSON body carrying `__proto__` does not arrive as an own property: `JSON.parse` sets the
   * object's prototype instead, so `Object.entries` never sees it and a name block-list below
   * would pass it straight through into the probe fetch. Refuse any headers object whose prototype
   * is not a plain one before reading entries.
   */
  if (Object.getPrototypeOf(input) !== Object.prototype) {
    return { ok: false, error: "Headers must be an object of name to value." };
  }
  const entries = Object.entries(input);
  if (entries.length > 32) {
    return { ok: false, error: "Headers must have at most 32 entries." };
  }
  const headers: Record<string, string> = {};
  for (const [name, value] of entries) {
    if (
      name === "__proto__" ||
      name === "constructor" ||
      name === "prototype" ||
      !/^[A-Za-z0-9-]+$/.test(name) ||
      name.length > 64
    ) {
      return {
        ok: false,
        error: `That is not a valid header name: ${name.slice(0, 64)}.`,
      };
    }
    if (typeof value !== "string") {
      return {
        ok: false,
        error: `Header "${name}" must be a string value.`,
      };
    }
    if (value.length > 4096) {
      return {
        ok: false,
        error: `Header "${name}" must be at most 4096 characters.`,
      };
    }
    const unsendable = unsendableHeaderValue(value);
    if (unsendable) {
      return {
        ok: false,
        error: `Header "${name}" contains ${unsendable}, so it cannot be sent.`,
      };
    }
    headers[name] = value;
  }
  return { ok: true, value: entries.length === 0 ? undefined : headers };
}

/**
 * The local development actor, which is not a row in `users`.
 *
 * The audit table has a foreign key to that table, so writing this id would fail the constraint and
 * lose the row entirely. Who it was is in the payload either way.
 */
const DEV_ACTOR_EMAIL = "dev@openbot.local";

export function createAgentRoutes(
  store: AgentProfileStore,
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
  /** Whether this deployment may talk to its own network. True on a laptop, false when hosted. */
  allowPrivateHosts = false,
  /** Where a Bot's own refusal is recorded. Absent in tests that do not care about the trail. */
  auditStore?: AuditStore,
  /**
   * Private addresses this deployment named as acceptable for an agent to live at.
   *
   * Separate from `allowPrivateHosts` on purpose: that one opens the network, this one opens an
   * address. A hosted deployment sets this and leaves the other off.
   */
  allowedHosts: ReadonlySet<string> = new Set(),
  /**
   * Which Bots a Bot may hand work to, for the screen that grants it.
   *
   * A named object rather than another positional argument: every parameter above this one is
   * optional, so a misplaced one typechecks and silently does nothing, and this list is already at
   * the length where that stops being hypothetical.
   *
   * Absent in a deployment with no plugin store, which is a deployment where no Bot may address any
   * other. The screen is then told the capability is off rather than shown a control that grants
   * nothing.
   */
  handoff?: {
    /** Whether the deployment's own caps leave the capability switched on at all. */
    enabled: boolean;
    /** The Bots this one may address today, read per call so a revoked grant stops showing. */
    reachableFrom: (agentId: string) => Promise<readonly string[]>;
    /**
     * Whether this Bot can be a grantee at all: any Bot that exists, built in or at its own
     * endpoint, since both reach the same handoff desk. Optional so a caller without a plugin store
     * answers "no" rather than crashing the read.
     */
    canHandOn?: (agentId: string) => Promise<boolean | undefined>;
  },
  /**
   * Whether a coworker can be created with no endpoint, i.e. run here.
   *
   * It runs on the managed Bot when there is one, and otherwise in this server on its role
   * description (`create`'s `built_in` branch). This exists so a screen can say so before somebody
   * fills in three steps of a form that was always going to fail.
   */
  builtInAvailable = false,
  /**
   * The managed Bot's own address, so a coworker created without an endpoint can be told apart.
   *
   * Creation bakes this address into the coworker's stored configuration, and afterwards nothing in
   * the row says whether a person supplied it. The difference matters to exactly one screen: a
   * coworker running here calls tools back with the deployment's own credential and needs no setup,
   * while one a person hosts needs a callback token put into their process. Without this flag the
   * dialog nagged built-in coworkers about a credential they never needed.
   */
  managedEndpoint?: string,
  /**
   * Where a Bot's shared accounts live, so making a Bot public can say what that means for them.
   *
   * Absent in a deployment with no plugin store, which is a deployment where `afterExposureChange`
   * already reports nothing rather than reach for a store that is not there.
   */
  sharedUse?: SharedUseStore,
  /**
   * The deployment's own token and the addresses it belongs to, so a connection test against one of
   * them knocks the way a real run will.
   *
   * A named object rather than two more positional strings, for the reason the handoff parameter
   * gives: everything above it is optional, and a misplaced string typechecks.
   *
   * `endpoints` is every address this deployment runs — the Bot in the box and any harness picked
   * during setup — because the run path had to learn that same lesson: matching only the first left
   * the picked harness answering 401 to everything.
   */
  managedRun?: { token: string; endpoints: readonly (string | URL)[] },
  /**
   * Whether this deployment can give one Bot a computer of its own (`deploymentCanIsolate`).
   *
   * Absent is no: a deployment that never said it can make a second computer is not trusted to.
   */
  isolation?: { available: boolean },
  /**
   * The name this server's container reaches the person's machine by (`OPENBOT_THIS_MACHINE_HOST`),
   * so a connection test dials an agent on their loopback where a run will. See onThisMachine.
   */
  dial?: { thisMachineHost?: string },
  /** Whether this deployment is the owner's own Desktop, where the token-based Claude harness lives. */
  allowClaudeAgentSdk = false,
  /**
   * The agent's own model and fallback list (`PATCH`/`GET /:agentId` carry `model` and `fallback`).
   *
   * A named object for the reason the handoff parameter gives. `catalogueFor` is the actor's catalogue,
   * so a pick is checked against what that person can run, not against the installation's list. Absent,
   * the two fields are not read or written.
   */
  agentModels?: {
    store: AgentModelSettingsStore;
    catalogueFor: (actor: AgentActor) => Promise<OfferedCatalogue>;
  },
  /** Where `agent-templates.yaml` is read from for "Agentes prontos". Absent serves none. */
  agentTemplates?: {
    directory: string;
    /**
     * Writes a template's skill as the person's own copy and gives it to the new Bot.
     *
     * Absent in a deployment with no plugin store. A template that declares a skill is then
     * refused before anything is created, rather than installed without the skill it promises.
     */
    installSkill?: (input: {
      ownerUserId: string;
      by: string;
      agentId: string;
      title: string;
      summary: string;
      instructions: string;
    }) => Promise<string>;
    /**
     * What the card says about how it was received: installs and rating. Absent, the API carries no
     * `stats` at all and the screen draws nothing (`OPENBOT_TEMPLATE_STATS`). Present, `installs` is
     * the real count; `ratings` has no source until the beta, so a template without one has a null
     * rating, never a number made up to fill the space.
     */
    stats?: {
      installs: () => Promise<Record<string, number>>;
      ratings?: () => Promise<
        Record<string, { average: number; count: number }>
      >;
    };
  },
  workspaceMode?: { get: () => Promise<"solo" | "company"> },
  /**
   * The Bot's main conversation and its subjects (`#98`, fatia 1), so the sidebar can ask one Bot
   * instead of paging the whole roster. Named object for the reason the handoff parameter gives.
   */
  subjects?: {
    /** The page itself; the channel store owns what a subject is. */
    list: (
      actor: AgentActor,
      agentId: string,
      query: { cursor?: string; limit?: number; archived?: boolean },
    ) => Promise<unknown>;
    /** How many subjects a Bot has, so a row can say "3 assuntos" without asking for the list. */
    count: (actor: AgentActor, agentId: string) => Promise<number>;
  },
) {
  const isolationAvailable = isolation?.available ?? false;
  /** The agent's stored model and fallback added to its dto, so one read shows the whole panel. */
  const withModels = async <T extends object>(dtoValue: T, agentId: string) => {
    if (!agentModels) return dtoValue;
    const stored = await agentModels.store.get(agentId);
    return { ...dtoValue, model: stored.model, fallback: stored.fallback };
  };
  /** The dto with the one fact only this closure knows: whether the coworker runs on our own Bot. */
  const dto = (actor: AgentActor, agent: AgentProfile) => ({
    ...agentDto(actor, agent),
    // A string comparison on purpose: two absent values must not read as "runs on our Bot".
    builtIn:
      typeof agent.endpoint === "string" && agent.endpoint === managedEndpoint,
    /*
     * Whether it runs on this deployment's model, so a person can pick the model and effort per
     * conversation: a `built_in` Bot (no endpoint), or the harness picked in setup when it is one of
     * OpenBot's own that takes the choice. A Bot on any other framework picks its own model.
     */
    runsOnOpenBotModel:
      agent.endpoint === null || takesModelChoice(agent.endpoint),
    /*
     * Whether OpenBot gives it a key on every run, as it does at every address it runs itself: the
     * Bot in the box and the harness picked in setup (see runtime-agents.ts). Such a Bot uses its
     * tools with no key of its own, so its Setup page must not say it can't.
     */
    keyFromOpenBot:
      typeof agent.endpoint === "string" &&
      managedRun !== undefined &&
      isManagedEndpoint(agent.endpoint, managedRun.endpoints),
  });
  /**
   * The dtos, each with whether its computer of its own is in effect now.
   *
   * Asked of the OWNER's switch, read now, so an administrator withdrawing "Isolated Bots" shows on
   * the Bot's page at its next load without anybody editing the Bot. Read once per owner and one
   * owner at a time, and only for Bots that asked: a roster is mostly people's own Bots, and most of
   * those are not isolated.
   */
  const dtos = async (actor: AgentActor, list: readonly AgentProfile[]) => {
    const owners = new Map<string, boolean>();
    for (const agent of list) {
      if (!agent.isolated || !agent.ownerUserId) continue;
      if (owners.has(agent.ownerUserId)) continue;
      owners.set(agent.ownerUserId, await mayIsolate(agent.ownerUserId));
    }
    /*
     * HOW MANY SUBJECTS EACH BOT HAS (`#98`, fatia 1). Read for the whole page in one query per
     * Bot rather than in the browser: the sidebar says "3 assuntos" on a row it already has, and a
     * per-row fetch would be one request per Bot on every render of the list.
     *
     * Absent when the deployment has no subject service, and then the field is simply not there —
     * a screen that does not know about subjects reads exactly as before.
     */
    const counts = subjects
      ? await Promise.all(
          list.map((agent) => subjects.count(actor, agent.id).catch(() => 0)),
        )
      : [];
    return list.map((agent, index) => ({
      ...dto(actor, agent),
      ...(subjects ? { subjectCount: counts[index] ?? 0 } : {}),
      ...isolationState(
        agent,
        isolationAvailable,
        agent.ownerUserId ? (owners.get(agent.ownerUserId) ?? false) : false,
      ),
    }));
  };
  const dtoOf = async (actor: AgentActor, agent: AgentProfile) =>
    (await dtos(actor, [agent]))[0];
  const routes = new Hono<{ Variables: AppVariables }>();

  /**
   * The Bot declined something, and says so.
   *
   * The audit trail records what a Bot did, decided by the gateway on the way to an action. A model
   * that refuses before calling any tool takes no action, so this records the attempted request.
   *
   * Self-reported, and said so in the row. The Bot calls this because its tool description tells it
   * to, so a model that declines without a tool call still writes nothing. This is evidence, not enforcement:
   * nothing is prevented by it, and a reader must not mistake an empty list for an untroubled Bot.
   */
  routes.post("/:agentId/declined", requireUser, async (context) => {
    const agentId = context.req.param("agentId");
    const body = (await context.req.json().catch(() => null)) as {
      reason?: unknown;
      request?: unknown;
    } | null;

    const reason = typeof body?.reason === "string" ? body.reason.trim() : "";
    if (!reason) {
      return context.json({ error: "A reason is required." }, 400);
    }

    /*
     * The same question every other route here asks first: is this a Bot the caller may reach?
     *
     * The row says "reportedBy: the Bot itself", and the Bot reports through the person's session,
     * so the trail's only way of knowing the report came from a Bot is that the person could have
     * been talking to that Bot. Without this check, any signed-in person could write a decline
     * against any id at all, a coworker they cannot see included, and an administrator reading the
     * trail would take it for something the Bot said. Not found rather than forbidden, as the store
     * answers everywhere else, so the check does not confirm which ids exist.
     */
    const agent = await store.get(context.var.actor, agentId);
    if (!agent) {
      return context.json({ error: "Couldn't find that Bot." }, 404);
    }

    if (auditStore) {
      const actor = context.var.actor;
      await recordAuditEvent(auditStore, {
        eventType: "bot.declined",
        targetType: "agent",
        targetId: agentId,
        ...(actor?.id && actor.email !== DEV_ACTOR_EMAIL
          ? { actorUserId: actor.id }
          : {}),
        payload: {
          bot: agentId,
          actor: actor?.email ?? "unknown",
          reason: reason.slice(0, 500),
          // What it was asked, in the Bot's own words and only if it offered them. Truncated for the
          // same reason every other payload here is: a trail is not a transcript.
          ...(typeof body?.request === "string" && body.request.trim()
            ? { request: body.request.trim().slice(0, 500) }
            : {}),
          reportedBy: "the Bot itself",
        },
      });
    }

    return context.json({ recorded: true });
  });

  routes.get("/", requireUser, async (context) => {
    try {
      const hidden = context.req.query("hidden") === "true";
      const agents = await store.list(context.var.actor, hidden);
      return context.json({
        agents: await dtos(context.var.actor, agents),
      });
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  /**
   * Ready-made agents for "Agentes prontos". Above `/:agentId` on purpose, so "templates" is never
   * read as an agent id.
   */
  /** The part of a template the gallery's card needs; the instructions and skills wait for its page. */
  const templateSummary = (template: AgentTemplate) => ({
    id: template.id,
    name: template.name,
    title: template.title,
    roleDescription: template.roleDescription,
    avatarSeed: template.avatarSeed,
    apps: template.apps,
    routine: template.routine,
    // A key the screen words; null lists the card under "Outros".
    area: template.area ?? null,
    sample: template.sample ?? [],
  });

  /**
   * Installs and rating per template, or undefined while the switch is off: then the answer has no
   * `stats` at all, and the screen has nothing to draw and nothing to hide.
   */
  const templateStatsOf = async () => {
    const source = agentTemplates?.stats;
    if (!source) return undefined;
    const [installs, ratings] = await Promise.all([
      source.installs(),
      source.ratings ? source.ratings() : Promise.resolve({}),
    ]);
    return (id: string) => ({
      installs: installs[id] ?? 0,
      rating:
        (ratings as Record<string, { average: number; count: number }>)[id] ??
        null,
    });
  };

  routes.get("/templates", requireUser, async (context) => {
    if (!agentTemplates) return context.json({ templates: [] });
    try {
      const [templates, stats] = await Promise.all([
        loadAgentTemplates(agentTemplates.directory),
        templateStatsOf(),
      ]);
      const locale = normalizeTemplateLocale(context.req.query("locale"));
      return context.json({
        templates: templates.map((template) => ({
          ...templateSummary(localizeTemplate(template, locale)),
          ...(stats ? { stats: stats(template.id) } : {}),
        })),
      });
    } catch (error) {
      return context.json(
        {
          error:
            error instanceof Error ? error.message : "Templates unreadable",
        },
        500,
      );
    }
  });

  /**
   * One ready-made agent in full, for its own page: the whole instructions and the skills it brings,
   * which the list leaves out so the gallery stays light.
   */
  routes.get("/templates/:templateId", requireUser, async (context) => {
    if (!agentTemplates)
      return context.json({ error: "Unknown template." }, 404);
    try {
      const [templates, stats] = await Promise.all([
        loadAgentTemplates(agentTemplates.directory),
        templateStatsOf(),
      ]);
      const found = templates.find(
        (entry) => entry.id === context.req.param("templateId"),
      );
      if (!found) return context.json({ error: "Unknown template." }, 404);
      const template = localizeTemplate(
        found,
        normalizeTemplateLocale(context.req.query("locale")),
      );
      return context.json({
        template: {
          ...templateSummary(template),
          // The role it runs on, then what the person may edit: the whole of what it is told.
          instructions: [template.systemPrompt, template.instructions]
            .filter((part): part is string => Boolean(part))
            .join("\n\n"),
          // The skill the install writes as the person's own copy, with its text, so the page can show it.
          skills: template.skill
            ? [
                {
                  title: template.skill.title,
                  summary: template.skill.summary,
                  instructions: template.skill.instructions,
                },
              ]
            : [],
          ...(template.version === undefined
            ? {}
            : { version: template.version }),
          ...(template.updated === undefined
            ? {}
            : { updated: template.updated }),
          creator: template.creator ?? "Turno",
          ...(stats ? { stats: stats(template.id) } : {}),
        },
      });
    } catch (error) {
      return context.json(
        {
          error:
            error instanceof Error ? error.message : "Templates unreadable",
        },
        500,
      );
    }
  });

  /**
   * Installs a ready-made agent: the same creation as `POST /`, with the template's instructions and
   * a name that never overwrites one the person has ("Financeiro 2" when "Financeiro" exists).
   * Permission is the same as creating an agent, so there is no second rule to keep in step.
   */
  routes.post(
    "/templates/:templateId/install",
    requireUser,
    async (context) => {
      if (!agentTemplates) {
        return context.json({ error: "No ready-made agents here." }, 404);
      }
      const templateId = context.req.param("templateId");
      try {
        const templates = await loadAgentTemplates(agentTemplates.directory);
        const found = templates.find((entry) => entry.id === templateId);
        if (!found) return context.json({ error: "Unknown template." }, 404);
        // The language of the screen at the moment of the install: the agent keeps it afterwards.
        const template = localizeTemplate(
          found,
          normalizeTemplateLocale(context.req.query("locale")),
        );
        /*
         * Checked BEFORE the agent is created. A template whose whole point is the skill would
         * otherwise install a Bot that answers without it, and the screen would show a success.
         */
        if (template.skill && !agentTemplates.installSkill) {
          return context.json(
            {
              error:
                "This deployment cannot store skills, so this template cannot be installed.",
            },
            503,
          );
        }
        const [visible, hidden] = await Promise.all([
          store.list(context.var.actor, false),
          store.list(context.var.actor, true),
        ]);
        const name = installName(
          template.name,
          [...visible, ...hidden].map((agent) => agent.name),
        );
        const agent = await store.create(context.var.actor, {
          name,
          title: template.title,
          roleDescription: template.roleDescription,
          avatarSeed: template.avatarSeed,
          visibility: "private",
          systemPrompt: template.systemPrompt,
          ...(template.instructions === undefined
            ? {}
            : { instructions: template.instructions }),
        });
        await record(context, "bot.created", agent.id, {
          name,
          visibility: "private",
          template: template.id,
        });
        let skillSlug: string | undefined;
        if (template.skill && agentTemplates.installSkill) {
          try {
            skillSlug = await agentTemplates.installSkill({
              ownerUserId: context.var.actor.id,
              by: context.var.actor.email,
              agentId: agent.id,
              title: template.skill.title,
              summary: template.skill.summary,
              instructions: template.skill.instructions,
            });
          } catch (error) {
            /*
             * The skill is part of what the person pressed for, so a Bot without it is not a
             * success. The profile is a soft delete, the same way a deleted Bot is kept for its
             * history; a retry installs a fresh one with the skill.
             */
            await Promise.resolve(
              store.softDelete(context.var.actor, agent.id),
            ).catch(() => undefined);
            console.error(
              JSON.stringify({
                type: "agent-template-skill-failed",
                template: template.id,
                agentId: agent.id,
                error: error instanceof Error ? error.message : String(error),
              }),
            );
            return context.json(
              {
                error:
                  "The agent was not created: its skill could not be saved.",
              },
              500,
            );
          }
        }
        return context.json(
          {
            agent: await dtoOf(context.var.actor, agent),
            // The apps this agent uses, so the screen can offer "Conectar <app>" for the missing ones.
            apps: template.apps,
            ...(skillSlug === undefined ? {} : { skill: { slug: skillSlug } }),
          },
          201,
        );
      } catch (error) {
        return mapStoreError(context, error);
      }
    },
  );

  /**
   * What kinds of coworker this deployment can create, for the screen that asks.
   *
   * Static per process: whether a managed Bot exists is deployment configuration, not data. Above
   * the parameterised route on purpose, so "capabilities" can never be read as an agent id.
   */
  routes.get("/capabilities", requireUser, (context) =>
    context.json({
      capabilities: {
        builtInAvailable,
        // Whether this person may tick it is a switch, read from `/api/admin/enterprise/me`.
        isolationAvailable,
      },
    }),
  );

  /**
   * A Bot's main conversation plus its subjects (`#98`, fatia 1).
   *
   * ABOVE `/:agentId`, or "subjects" would be read as a Bot id. The page shape is the one the
   * sidebar draws (see `128-NAV4-iris/rodada2/notas.md`), and it answers the whole column for one
   * Bot in one call: the main, the subjects with pinned first, and where the next page starts.
   */
  routes.get("/:agentId/subjects", requireUser, async (context) => {
    if (!subjects)
      return context.json({ error: "Subjects are not available here." }, 404);
    const agentId = context.req.param("agentId");
    if (!agentId.trim())
      return context.json({ error: "A Bot id is required." }, 400);
    const url = new URL(context.req.url);
    const parsed = parsePageLimit(
      url.searchParams.get("limit"),
      MAX_CHANNEL_PAGE,
    );
    if (!parsed.ok) return context.json({ error: parsed.error }, 400);
    try {
      const page = (await subjects.list(context.var.actor, agentId, {
        ...(url.searchParams.get("cursor")
          ? { cursor: url.searchParams.get("cursor") as string }
          : {}),
        ...(parsed.limit !== undefined ? { limit: parsed.limit } : {}),
        ...(url.searchParams.get("archived") === "true"
          ? { archived: true }
          : {}),
      })) as {
        main: Parameters<typeof channelDto>[0];
        subjects: Parameters<typeof channelSummaryDto>[0][];
        nextCursor: string | null;
      };
      return context.json({
        // The same shape the sidebar already reads, so it draws the main and a subject alike.
        main: channelDto(page.main),
        subjects: page.subjects.map((channel) =>
          channelSummaryDto(channel, []),
        ),
        nextCursor: page.nextCursor,
      });
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  routes.get("/:agentId", requireUser, async (context) => {
    // A whitespace id would reach the store query and answer 500 on some backends instead of a
    // 400 for a malformed call. Existence stays a 404; shape is checked here.
    if (!context.req.param("agentId").trim()) {
      return context.json({ error: "A Bot id is required." }, 400);
    }
    try {
      const agent = await store.get(
        context.var.actor,
        context.req.param("agentId"),
      );
      if (!agent) {
        return context.json({ error: "Couldn't find that Bot." }, 404);
      }
      return context.json({
        agent: await withModels(
          await dtoOf(context.var.actor, agent),
          agent.id,
        ),
      });
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  /**
   * Try an endpoint before saving it.
   *
   * Deliberately not part of create: a person needs to know whether their agent answers before they
   * commit to it, and they need to be able to try again without creating dead
   * Bots on the way. It runs the same target check as saving, so it cannot probe addresses that
   * registration would refuse.
   */
  routes.post("/test-connection", requireUser, async (context) => {
    const body = (await context.req.json().catch(() => null)) as {
      endpoint?: unknown;
      headers?: unknown;
    } | null;
    const parsed = parseConnectionHeaders(body?.headers);
    if (!parsed.ok) {
      return context.json({ error: parsed.error }, 400);
    }
    /*
     * An address this deployment runs is knocked on with this deployment's token.
     *
     * Nobody types that token — the run path attaches it by recognising the address — so a test
     * that left it off reported "The agent refused this request. If it needs a key, add it as a
     * header." for the Bot in the box and for the harness picked during setup. Both work; the
     * advice was to break them.
     *
     * The person's own headers are applied over these rather than under, because a header they
     * typed is a thing they can see and change, and this one is not.
     */
    const ours =
      managedRun &&
      typeof body?.endpoint === "string" &&
      isManagedEndpoint(body.endpoint, managedRun.endpoints);
    const headers = {
      ...(ours ? { "x-openbot-agent-token": managedRun.token } : {}),
      ...parsed.value,
    };
    const result = await testAgentConnection(body?.endpoint, {
      // Absent rather than empty when there is nothing to send, so a deployment with no managed Bot
      // probes exactly as it did before this.
      ...(Object.keys(headers).length > 0 ? { headers } : {}),
      allowPrivateHosts,
      allowedHosts,
      // Our own addresses are reachable at exactly their URLs: the test must not refuse the Bot
      // this deployment started, and must not open anything else on its host.
      ...(managedRun ? { managedEndpoints: managedRun.endpoints } : {}),
      ...(dial?.thisMachineHost
        ? { thisMachineHost: dial.thisMachineHost }
        : {}),
    });
    // 200 either way: the request succeeded, and the verdict is the payload. A failed connection test
    // is an answer, not an error, and a 4xx here would have the surface render it as a broken button.
    return context.json(result);
  });

  /**
   * Record something that changed a Bot.
   *
   * One helper rather than eight copies, because the eight routes below all answer the same question
   * and the payload has to be the same shape for a reader filtering the trail.
   *
   * Never fatal. The change is already made and the caller has been told so; a trail that is briefly
   * unavailable is not a reason to report a failure that did not happen.
   */
  const record = async (
    context: Context<{ Variables: AppVariables }>,
    eventType: Extract<AuditEventType, `bot.${string}`>,
    /** Undefined only for a Bot that was refused before it existed. */
    agentId: string | undefined,
    payload: Record<string, unknown> = {},
  ): Promise<void> => {
    /*
     * THE FLEET CHANGED, SO THE CACHED `/info` IS WRONG (#402). This is the one place a Bot is
     * created, edited or deleted, so the person's cached roster answer is dropped here rather than
     * in four call sites. The audit write below can be absent (a deployment with no trail) and the
     * cache still has to go, which is why this is before that early return.
     */
    forgetRuntimeInfo(context.var.actor?.id);
    if (!auditStore) return;
    const actor = context.var.actor;
    try {
      await recordAuditEvent(auditStore, {
        eventType,
        targetType: "agent",
        ...(agentId ? { targetId: agentId } : {}),
        ...(actor?.id && actor.email !== DEV_ACTOR_EMAIL
          ? { actorUserId: actor.id }
          : {}),
        payload: {
          bot: agentId ?? null,
          actor: actor?.email ?? "unknown",
          ...payload,
        },
      });
    } catch (error) {
      console.error(
        JSON.stringify({
          type: "bot-audit-write-failed",
          eventType,
          agentId,
          error: String(error),
        }),
      );
    }
  };

  /**
   * A computer of its own, asked for and refused, on the trail and in the answer.
   *
   * Recorded because nothing else would be: the Bot is unchanged, or was never made, so the row is
   * the only evidence of the attempt. Against the Bot it was asked for, or against no Bot on a create.
   * The answer has the shape the enterprise gate gives a refused capability, so a screen reads both
   * the same way.
   */
  const refuseIsolation = async (
    context: Context<{ Variables: AppVariables }>,
    reason: "capability" | "unowned" | "deployment",
    message: string,
    agentId: string | undefined,
    /** Absent on a partial edit that named no name; the trail row says what it can. */
    name: string | undefined,
  ): Promise<Response> => {
    await record(context, "bot.isolation_refused", agentId, {
      reason,
      // The name a person reads on the row they were refused at, when the edit named one.
      ...(name === undefined ? {} : { name }),
      ...(agentId ? {} : { attempted: "create" }),
    });
    return context.json(
      {
        error: message,
        ...(reason === "capability" ? { capability: "isolatedComputers" } : {}),
      },
      reason === "deployment" ? 400 : 403,
    );
  };
  /** Said where a deployment's computers cannot make one more. */
  const NO_ISOLATION =
    "This Turno can't give a Bot a computer of its own, so it runs on yours.";

  routes.post("/", requireUser, async (context) => {
    // Malformed JSON is a recoverable client-input error and is validated by the same parser.
    const parsed = parseAgentInput(
      await context.req.json().catch(() => null),
      allowPrivateHosts,
      allowedHosts,
      managedRun?.endpoints,
      allowClaudeAgentSdk,
    );
    if (!parsed.ok) return context.json({ error: parsed.error }, 400);
    if (parsed.value.isolated === true && !isolationAvailable) {
      return refuseIsolation(
        context,
        "deployment",
        NO_ISOLATION,
        undefined,
        parsed.value.name,
      );
    }

    try {
      /*
       * A coworker with no address runs here, on the text this form already requires.
       *
       * "Agent endpoint (optional)" was not optional on the recommended one-container image: with
       * nothing to bind to, `create` refused with "This deployment has no managed Bot", so a person
       * could not make a coworker at all on the image the README tells them to deploy. The role
       * description is what such a coworker runs on — the same field a `built_in` Bot in the tenant
       * package carries, for the same purpose — and passing it only when no endpoint was given keeps
       * every other path exactly as it was: give an address and it is a remote Bot, as before.
       */
      const visibility =
        (await workspaceMode?.get()) === "solo"
          ? "private"
          : (parsed.value.visibility ?? "private");
      /*
       * A creation still needs both, and the parser refused to answer without them; this is the type
       * carrying what a partial edit left optional (#381 N7).
       */
      if (
        parsed.value.name === undefined ||
        parsed.value.roleDescription === undefined
      )
        return context.json(
          { error: "Name and what the Bot does are required." },
          400,
        );
      const agent = await store.create(context.var.actor, {
        ...parsed.value,
        name: parsed.value.name,
        roleDescription: parsed.value.roleDescription,
        visibility,
        ...(parsed.value.endpoint
          ? {}
          : { systemPrompt: parsed.value.roleDescription }),
      });
      /*
       * The endpoint, because that is where conversation content will be sent, and whether a key was
       * attached, because "this Bot authenticates" is a fact and the key itself never is.
       *
       * And who may reach it. `visibility` is not a display preference: `accessFilter` admits a
       * `public` coworker to every signed-in person, and `canRunAgent` is `canAccessAgent`, so public
       * means everybody in the deployment may act as this Bot and spend the grants it holds. A row
       * that cannot say which it was cannot reconstruct who could use this coworker at the time.
       */
      await record(context, "bot.created", agent.id, {
        name: parsed.value.name,
        visibility,
        ...(parsed.value.endpoint ? { endpoint: parsed.value.endpoint } : {}),
        hasKey: Boolean(parsed.value.auth),
        // Which computer it runs on is who it can reach, so a computer of its own is worth naming.
        ...(parsed.value.isolated ? { isolated: true } : {}),
      });
      return context.json(
        { agent: await dtoOf(context.var.actor, agent) },
        201,
      );
    } catch (error) {
      if (error instanceof IsolationRefusedError) {
        return refuseIsolation(
          context,
          error.reason,
          error.message,
          undefined,
          parsed.value.name,
        );
      }
      return mapStoreError(context, error);
    }
  });

  routes.patch("/:agentId", requireUser, async (context) => {
    // Malformed JSON is a recoverable client-input error and is validated by the same parser.
    const body = await context.req.json().catch(() => null);
    /*
     * The panel's model and fallback. Saved before the rest of the edit, so a body that carries only
     * these two keys never has to pass the full agent parser, which wants name, title and endpoint.
     * Checked the same way as a save: the owner or an administrator, and only what the actor's
     * catalogue offers. The whole resulting state is checked, so a withdrawn model blocks the save
     * until it is replaced, rather than being saved silently.
     */
    const modelKeys =
      typeof body === "object" &&
      body !== null &&
      !Array.isArray(body) &&
      ("model" in body || "fallback" in body);
    if (modelKeys && agentModels) {
      const picked = parseAgentModelInput(body);
      if (!picked.ok) return context.json({ error: picked.error }, 400);
      const agentId = context.req.param("agentId");
      let owned: Awaited<ReturnType<typeof store.get>>;
      try {
        owned = await store.get(context.var.actor, agentId);
      } catch (error) {
        return mapStoreError(context, error);
      }
      if (!owned)
        return context.json({ error: "Couldn't find that Bot." }, 404);
      if (!canManageAgent(context.var.actor, owned))
        return context.json(
          {
            error:
              "Only the Bot's owner or an administrator can change its model.",
          },
          403,
        );
      /*
       * ONLY WHAT THE REQUEST CARRIED IS CHECKED (#458). A `PATCH` that changes the primary model
       * must not be refused by a reservation the person did not touch: on a migrated agent that
       * reservation may name a model no account serves, and the refusal read as "the model you
       * picked is unavailable" — the picker snapped back with a sentence about another field.
       */
      /*
       * A fallback-only PATCH is checked against the model the Bot already has (#458).
       *
       * The request carries no primary, and the fallback rule is "never repeat the Bot's own
       * model": without reading the stored primary, a list that repeats it was accepted and the
       * rule only bit when the same PATCH also sent the primary.
       */
      const stored = await agentModels.store.get(agentId);
      const problem = checkAgentModels(
        {
          ...("model" in picked.value
            ? { model: picked.value.model }
            : stored.model
              ? { model: stored.model }
              : {}),
          ...("fallback" in picked.value
            ? { fallback: picked.value.fallback }
            : {}),
        },
        await agentModels.catalogueFor(context.var.actor),
        {
          model: "model" in picked.value,
          fallback: "fallback" in picked.value,
        },
      );
      if (problem) return context.json({ error: problem }, 400);
      await agentModels.store.save(agentId, picked.value, context.var.actor.id);
      if (
        Object.keys(body as object).every(
          (key) => key === "model" || key === "fallback",
        )
      )
        return context.json({
          agent: await withModels(
            await dtoOf(context.var.actor, owned),
            agentId,
          ),
        });
    }
    const parsed = parseAgentInput(
      body,
      allowPrivateHosts,
      allowedHosts,
      managedRun?.endpoints,
      allowClaudeAgentSdk,
      // An edit may name only what it changes; an absent name or description stays as it is.
      true,
    );
    if (!parsed.ok) return context.json({ error: parsed.error }, 400);
    if (parsed.value.isolated === true && !isolationAvailable) {
      return refuseIsolation(
        context,
        "deployment",
        NO_ISOLATION,
        context.req.param("agentId"),
        parsed.value.name,
      );
    }

    try {
      const agent = await store.update(
        context.var.actor,
        context.req.param("agentId"),
        parsed.value,
      );
      /*
       * What changed, not the new values. Repointing the endpoint is the dangerous edit and is worth
       * naming; a replaced key is worth knowing about and is never worth recording.
       *
       * `visibility` is carried the way `name` is — on every row, whether or not this edit moved it —
       * because it is the second dangerous edit and the route has no before to compare against.
       * Public admits every signed-in person to this coworker, and `canRunAgent` is `canAccessAgent`,
       * so it hands them the right to act as it and spend what it was granted. Without the value on
       * each row, an edit that opened a coworker to the whole deployment is byte-identical to one
       * that corrected its title, and the trail cannot say when it was opened or by whom. Recorded on
       * every row rather than only on the row that changed it, so reading the trail forward tells you
       * what was reachable at any point, which is what an incident asks.
       */
      await record(context, "bot.updated", agent.id, {
        name: parsed.value.name,
        // The effective value, because absent means "leave it as it was" and the trail has to name
        // what the Bot is reachable at, not what this edit chose not to touch (#379 R06).
        visibility: agent.visibility,
        ...(parsed.value.endpoint ? { endpoint: parsed.value.endpoint } : {}),
        ...(parsed.value.auth ? { keyReplaced: true } : {}),
        // Only when the edit said, since absent leaves it as it was and the route has no before.
        ...(parsed.value.isolated === undefined
          ? {}
          : { isolated: parsed.value.isolated }),
      });
      /*
       * Publishing is the owner's call, and a wider audience can outrun what an administrator
       * approved for a shared account this Bot holds. Reported only on the edit that opens a Bot to
       * everybody, so a screen can offer to ask rather than let the first refused call be how anybody
       * finds out.
       */
      return context.json({
        agent: await withModels(
          await dtoOf(context.var.actor, agent),
          agent.id,
        ),
        ...(parsed.value.visibility === "public"
          ? {
              sharedApps: await afterExposureChange(
                sharedUse,
                context.var.actor,
                agent.id,
              ),
            }
          : {}),
      });
    } catch (error) {
      if (error instanceof IsolationRefusedError) {
        return refuseIsolation(
          context,
          error.reason,
          error.message,
          context.req.param("agentId"),
          parsed.value.name,
        );
      }
      return mapStoreError(context, error);
    }
  });

  routes.post("/:agentId/duplicate", requireUser, async (context) => {
    if (!context.req.param("agentId").trim()) {
      return context.json({ error: "A Bot id is required." }, 400);
    }
    try {
      const agent = await store.duplicate(
        context.var.actor,
        context.req.param("agentId"),
      );
      // Recorded against the copy, naming the original: a duplicate inherits an endpoint, so the
      // reader needs to know a second Bot now points at it.
      await record(context, "bot.duplicated", agent.id, {
        copiedFrom: context.req.param("agentId"),
        // Kept only when the person duplicating may give it a computer of its own.
        ...(agent.isolated ? { isolated: true } : {}),
      });
      return context.json(
        { agent: await dtoOf(context.var.actor, agent) },
        201,
      );
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  routes.post("/:agentId/hide", requireUser, async (context) => {
    try {
      await store.setHidden(
        context.var.actor,
        context.req.param("agentId"),
        true,
      );
      await record(context, "bot.hidden", context.req.param("agentId"));
      return context.body(null, 204);
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  routes.post("/:agentId/unhide", requireUser, async (context) => {
    try {
      await store.setHidden(
        context.var.actor,
        context.req.param("agentId"),
        false,
      );
      await record(context, "bot.unhidden", context.req.param("agentId"));
      return context.body(null, 204);
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  routes.post("/:agentId/pin", requireUser, async (context) => {
    try {
      await store.setPinned(
        context.var.actor,
        context.req.param("agentId"),
        true,
      );
      await record(context, "bot.pinned", context.req.param("agentId"));
      return context.body(null, 204);
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  routes.post("/:agentId/unpin", requireUser, async (context) => {
    try {
      await store.setPinned(
        context.var.actor,
        context.req.param("agentId"),
        false,
      );
      await record(context, "bot.unpinned", context.req.param("agentId"));
      return context.body(null, 204);
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  /*
   * Issue this agent its callback credential, and show it once.
   *
   * A POST because it writes and because it replaces: calling it again rotates, which is how a leaked
   * token is retired. The token is in the response and nowhere else, ever again, and it is not written
   * to the audit payload either: a trail that records credentials is a credential store with worse
   * access control.
   */
  routes.post("/:agentId/callback-token", requireUser, async (context) => {
    try {
      const token = await store.issueCallbackToken(
        context.var.actor,
        context.req.param("agentId"),
      );
      // That one was issued, never what it is. A trail that records credentials is a credential
      // store with worse access control.
      await record(
        context,
        "bot.callback_token_issued",
        context.req.param("agentId"),
      );
      return context.json({ token }, 201);
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  /** Take it away. The agent may still hold a conversation; it may not reach anything outside one. */
  routes.delete("/:agentId/callback-token", requireUser, async (context) => {
    try {
      await store.revokeCallbackToken(
        context.var.actor,
        context.req.param("agentId"),
      );
      await record(
        context,
        "bot.callback_token_revoked",
        context.req.param("agentId"),
      );
      return context.body(null, 204);
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  routes.delete("/:agentId", requireUser, async (context) => {
    if (!context.req.param("agentId").trim()) {
      return context.json({ error: "A Bot id is required." }, 400);
    }
    try {
      await store.softDelete(context.var.actor, context.req.param("agentId"));
      await record(context, "bot.deleted", context.req.param("agentId"));
      return context.body(null, 204);
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  /**
   * Which Bots this Bot may hand work to.
   *
   * On the Bot's own screen rather than under the connector catalogue, because it is a fact about
   * this Bot and not about a vendor: the catalogue's entries have a fixed list of tools, and the
   * Bots a deployment has are whatever somebody made.
   *
   * `enabled` is reported separately from the grants, because the two fail differently. A grant with
   * the capability switched off is a row in the database that will never be read, and a screen that
   * offered it without saying so would be a switch wired to nothing.
   */
  routes.get("/:agentId/handoff", requireUser, async (context) => {
    const agentId = context.req.param("agentId");
    if (!agentId.trim()) {
      return context.json({ error: "A Bot id is required." }, 400);
    }
    try {
      // Asked of the store, so a Bot somebody may not see is "not found" here as everywhere else,
      // rather than a list of who it can reach.
      const agent = await store.get(context.var.actor, agentId);
      if (!agent)
        return context.json({ error: "Couldn't find that Bot." }, 404);
      return context.json({
        handoff: {
          enabled: handoff?.enabled ?? false,
          // Granting is an administrator's, the same as it is on every other grant.
          canGrant: context.var.actor.role === "admin",
          reachable: handoff ? await handoff.reachableFrom(agentId) : [],
          // Whether this Bot can hold such a grant at all; the write path refuses one that cannot,
          // and the screen should say so before a person flips switches that can only bounce.
          grantable: handoff?.canHandOn
            ? ((await handoff.canHandOn(agentId)) ?? false)
            : false,
        },
      });
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  /**
   * A Bot's own picture: raw bytes, its type decided here, and only by somebody who may edit it.
   *
   * The profile carries an `avatarImageUrl` when one exists, built with a timestamp so a replaced
   * picture is not served from a browser cache. The bytes live in the database beside the
   * conversation attachments, so one dump restores the faces people see.
   */
  routes.get("/:agentId/avatar", requireUser, async (context) => {
    const image = await store.getAvatar(
      context.var.actor,
      context.req.param("agentId"),
    );
    if (!image) return context.json({ error: "This Bot has no picture." }, 404);
    /*
     * The profile's URL already carries the avatar's version (`?v=<avatarUpdatedAt>`, profile-store.ts).
     * A versioned URL is safe to keep for a year: a replaced picture gets a new URL. A request without
     * `v` is still allowed (the profile DTO and old clients do it), and keeps the short life. The
     * ETag is the bytes' hash, so a browser that revalidates either form gets a 304 when nothing
     * changed — the route is private, so a shared cache must not keep it.
     */
    const etag = `"${createHash("sha1").update(image.bytes).digest("hex")}"`;
    const cacheControl =
      context.req.query("v") !== undefined
        ? "private, max-age=31536000, immutable"
        : "private, max-age=60";
    const ifNoneMatch = context.req.header("if-none-match");
    const matches =
      ifNoneMatch
        ?.split(",")
        .map((tag) => tag.trim())
        .some((tag) => tag === etag || tag === `W/${etag}` || tag === "*") ??
      false;
    if (matches)
      return new Response(null, {
        status: 304,
        headers: {
          etag,
          "cache-control": cacheControl,
          "x-content-type-options": "nosniff",
        },
      });
    return new Response(new Uint8Array(image.bytes), {
      status: 200,
      headers: {
        "content-type": image.mimeType,
        "content-length": String(image.bytes.byteLength),
        etag,
        "cache-control": cacheControl,
        // The type was sniffed on upload; the browser must not guess another one.
        "x-content-type-options": "nosniff",
      },
    });
  });

  routes.post("/:agentId/avatar", requireUser, async (context) => {
    const claimed = (context.req.header("content-type") ?? "")
      .split(";")[0]
      ?.trim()
      .toLowerCase();
    if (
      claimed !== "image/webp" &&
      claimed !== "image/png" &&
      claimed !== "image/jpeg"
    )
      return context.json({ error: "Use a WebP, PNG or JPEG picture." }, 415);
    const declared = Number(context.req.header("content-length") ?? "0");
    if (Number.isFinite(declared) && declared > MAX_AVATAR_BYTES)
      return context.json({ error: "The picture is larger than 256 KB." }, 413);
    const bytes = Buffer.from(await context.req.arrayBuffer());
    if (bytes.byteLength === 0)
      return context.json({ error: "The picture is empty." }, 400);
    if (bytes.byteLength > MAX_AVATAR_BYTES)
      return context.json({ error: "The picture is larger than 256 KB." }, 413);
    const mimeType = imageMimeOf(bytes);
    if (!mimeType)
      return context.json(
        { error: "That file is not a WebP, PNG or JPEG picture." },
        415,
      );
    try {
      await store.setAvatar(context.var.actor, context.req.param("agentId"), {
        mimeType,
        bytes,
      });
      const profile = await store.get(
        context.var.actor,
        context.req.param("agentId"),
      );
      return context.json({
        avatarImageUrl: profile?.avatarImageUrl ?? null,
      });
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  routes.delete("/:agentId/avatar", requireUser, async (context) => {
    try {
      await store.deleteAvatar(context.var.actor, context.req.param("agentId"));
      return context.body(null, 204);
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  return routes;
}

const MAX_AVATAR_BYTES = 256 * 1024;

/** What the bytes are, never what the request claimed. */
function imageMimeOf(
  bytes: Buffer,
): "image/webp" | "image/png" | "image/jpeg" | null {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  )
    return "image/png";
  if (
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  )
    return "image/jpeg";
  if (
    bytes.length >= 12 &&
    bytes.toString("ascii", 0, 4) === "RIFF" &&
    bytes.toString("ascii", 8, 12) === "WEBP"
  )
    return "image/webp";
  return null;
}

/** The longest working text a Bot may carry. See the field's comment in the create parser. */
export const MAX_INSTRUCTIONS = 20_000;

function boundedText(
  value: unknown,
  maximumLength: number,
  error: string,
): string | { ok: false; error: string } {
  if (typeof value !== "string") return { ok: false, error };
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= maximumLength
    ? trimmed
    : { ok: false, error };
}

function agentDto(actor: AgentActor, agent: AgentProfile) {
  return {
    id: agent.id,
    name: agent.name,
    title: agent.title,
    roleDescription: agent.roleDescription,
    avatarSeed: agent.avatarSeed,
    // Who gives the welcome: the app finds the installation's own agent by this, not by its id.
    guide: agent.guide === true,
    avatarImageUrl: agent.avatarImageUrl ?? null,
    visibility: agent.visibility,
    hidden: agent.hidden,
    pinned: agent.pinned,
    systemOwned: agent.systemOwned,
    // Published so the edit form can show it. Safe to expose: it is an address the person supplied,
    // and any credential for it lives in the vault, never in this row.
    endpoint: agent.endpoint,
    hasAuth: agent.hasAuth,
    // Whether one exists, never what it is.
    hasCallbackToken: agent.hasCallbackToken,
    // What the owner asked for. Whether it is in effect is `isolationActive`, added by the route.
    isolated: agent.isolated,
    // The personal starter's, for its Setup page. No other Bot's DTO carries any.
    ...(agent.instructions ? { instructions: agent.instructions } : {}),
    // What runs it, by name, so a page can say that where it would otherwise show an address.
    ...(agent.framework ? { framework: agent.framework } : {}),
    canManage: canManageAgent(actor, agent),
    // Ownership, kept separate from permission. `canManage` is also true for an administrator on
    // another user's coworker, so a roster that split "mine" on it would file other people's work
    // under yours, and only for administrators, who are the least likely to notice.
    mine: agent.ownerUserId === actor.id,
    assignedToMe: agent.assignedToMe ?? false,
  };
}

function mapStoreError(context: Context, error: unknown): Response {
  if (error instanceof AgentNotFoundError) {
    return context.json({ error: "Couldn't find that Bot." }, 404);
  }
  if (error instanceof AgentNotManageableError) {
    return context.json({ error: "You can't manage this Bot." }, 403);
  }
  if (error instanceof ProtectedAgentError) {
    return context.json(
      { error: "This Bot is built in and can't be changed." },
      403,
    );
  }
  if (error instanceof ManagedAgentUnavailableError) {
    return context.json({ error: error.message }, 400);
  }
  if (error instanceof AgentAssignedError) {
    return context.json({ error: error.message }, 409);
  }
  // Every route that can raise this records it first; this is the answer for any that is added later.
  if (error instanceof IsolationRefusedError) {
    return context.json(
      {
        error: error.message,
        ...(error.reason === "capability"
          ? { capability: "isolatedComputers" }
          : {}),
      },
      403,
    );
  }
  throw error;
}
