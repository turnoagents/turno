/**
 * #480: who is asking is settled before the runtime answers a conversation route.
 *
 * Before, a thread read asked the Postgres runner for the thread first and only then asked who was
 * asking, so an anonymous caller reached the database and then got the runtime's own 500 "Failed to
 * identify user". The other conversation routes (the thread list, a run, a connect, a stop, a clear, a
 * transcription, a trajectory pass, a subscription) got a 500 or an answer of their own too. Now the
 * identity comes first on every runtime route but the Recorder's trajectory pass, which its own gate
 * answers (see below), with or without the runner, and the refusals are the
 * ones `requireUser` gives the rest of the API: 401 with nobody signed in, 403 for a signed-in person
 * with no role.
 *
 * The identity is the real one (`createRequestActor`), fed by a session this test controls, and, for an
 * app's token, by the real OAuth provider (`support/guest-app-token.ts`). The spies are the proof: the
 * hydration spy shows that an anonymous caller never reaches the database, and the agent-loading spy
 * shows that no Bot is loaded, so no model can be called.
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  spyOn,
  test,
} from "bun:test";
import { createActorAgentResolver } from "../src/agents/agent-resolver";
import { createAgentFetch } from "../src/agents/endpoint";
import { createApp } from "../src/app";
import { loadConfig } from "../src/config";
import { mountCopilotRuntime, type RegisteredAgent } from "../src/copilot";
import { LocalIntelligence } from "../src/persistence/local-intelligence";
import { PostgresAgentRunner } from "../src/persistence/postgres-runner";
import { createRequestActor } from "../src/request-actor";
import { testEnvironment } from "./support/environment";
import { guestAppToken } from "./support/guest-app-token";

const BASE = "http://openbot.test";
const OWNER = "owner-1";
const BOT = "bot-1";
const THREAD = "t-1";
const TRAJECTORY = "00000000-0000-4000-8000-000000000001";

/** The Bot the roster names: an unavailable one, so the roster answers without a model. */
const ASSISTENTE: RegisteredAgent = {
  id: "assistente",
  name: "Assistente",
  type: "unavailable",
  reason: "Teste de rota (#480).",
};

/**
 * Who the test says is signed in, from one header: nobody (anonymous), `owner`, `other`, or `guest`,
 * a signed-in person whose account has no role (#448).
 */
function sessionFor(headers: Headers) {
  const who = headers.get("x-test-person");
  if (!who) return null;
  return {
    user: {
      id: `${who}-1`,
      email: `${who}@example.test`,
      name: who,
      role: who === "guest" ? null : ("user" as const),
    },
  };
}

const sessionIdentity = createRequestActor({
  singleUser: false,
  getSession: async (headers) => sessionFor(headers),
  rolesForUser: async (userId) => (userId.startsWith("guest") ? [] : ["user"]),
});

/** The thread ids the runner was asked to load, in order. */
const hydrated: string[] = [];
/** How many times the runtime asked for its Bots: a request that gets this far can call a model. */
let agentLoads = 0;
let stubs: Array<{ mockRestore(): void }> = [];
let appToken: Awaited<ReturnType<typeof guestAppToken>>;
let tokenIdentity: ReturnType<typeof createRequestActor>;

beforeAll(async () => {
  stubs = [
    spyOn(LocalIntelligence.prototype, "ready").mockResolvedValue(undefined),
    spyOn(PostgresAgentRunner.prototype, "warm").mockResolvedValue(undefined),
    spyOn(
      PostgresAgentRunner.prototype,
      "prepareThreadRead",
    ).mockImplementation(async (threadId) => {
      hydrated.push(threadId);
    }),
    spyOn(
      PostgresAgentRunner.prototype,
      "restoreDelegatedNotices",
    ).mockImplementation(async (_threadId, messages) => messages),
    spyOn(
      PostgresAgentRunner.prototype,
      "isThreadAccessible",
    ).mockImplementation((_threadId, scope) => scope.ownerId === OWNER),
  ];
  appToken = await guestAppToken();
  tokenIdentity = createRequestActor({
    singleUser: false,
    resolveOAuth: appToken.resolveRequestActor,
    getSession: async () => null,
    rolesForUser: async () => [],
  });
});

afterAll(() => {
  for (const stub of stubs) stub.mockRestore();
});

beforeEach(() => {
  hydrated.length = 0;
  agentLoads = 0;
});

function resolver(agents: RegisteredAgent[]) {
  return createActorAgentResolver({
    model: { provider: "openai", defaultModel: "unused" },
    loadAgents: async () => {
      agentLoads += 1;
      return agents;
    },
    resolveModelApiKey: async () => null,
    agentFetch: createAgentFetch({ allowPrivateHosts: true }),
  });
}

type Identity = Pick<typeof sessionIdentity, "identifyUser" | "identifyActor">;

/**
 * The HTTP handler the app mounts (`handler` of `mountCopilotRuntime`), over the local Postgres
 * runner or without one, asking `who` for the identity.
 */
function runtime(
  postgres: boolean,
  {
    who = sessionIdentity,
    agents = [],
  }: { who?: Identity; agents?: RegisteredAgent[] } = {},
) {
  const config = loadConfig(
    testEnvironment(
      postgres
        ? {
            OPENBOT_PERSISTENCE: "postgres",
            INTELLIGENCE_API_URL: undefined,
            INTELLIGENCE_GATEWAY_WS_URL: undefined,
            INTELLIGENCE_API_KEY: undefined,
            COPILOTKIT_LICENSE_TOKEN: undefined,
          }
        : {},
    ) as never,
  );
  return mountCopilotRuntime(
    config,
    resolver(agents),
    who.identifyUser,
    who.identifyActor,
  ).handler;
}

/** The `/api/copilotkit` alias, which the app rewrites onto the same runtime handler. */
function aliasOf(handler: ReturnType<typeof runtime>) {
  return createApp(
    loadConfig(testEnvironment()),
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    handler,
  );
}

/**
 * The conversation routes, each with the method the runtime serves it on. The path is the part after
 * `/api/runtime` (or `/api/copilotkit`), so one list covers both addresses.
 */
const CONVERSATION: Array<{ method: "GET" | "POST"; path: string }> = [
  { method: "GET", path: "/threads" },
  { method: "GET", path: `/threads/${THREAD}/messages` },
  { method: "GET", path: `/threads/${THREAD}/events` },
  { method: "GET", path: `/threads/${THREAD}/state` },
  { method: "POST", path: `/agent/${BOT}/run` },
  { method: "POST", path: `/agent/${BOT}/connect` },
  { method: "POST", path: `/agent/${BOT}/stop/${THREAD}` },
  { method: "POST", path: "/threads/clear" },
  { method: "POST", path: "/transcribe" },
  { method: "POST", path: "/threads/subscribe" },
];

/** The answer to every conversation route, as `METHOD path status`, in the order of CONVERSATION. */
async function answersOf(
  caller: {
    request(input: string, init?: RequestInit): Response | Promise<Response>;
  },
  prefix: string,
  headers?: HeadersInit,
): Promise<string[]> {
  return Promise.all(
    CONVERSATION.map(async ({ method, path }) => {
      const response = await caller.request(`${prefix}${path}`, {
        method,
        headers,
      });
      return `${method} ${path} ${response.status}`;
    }),
  );
}

function expectedFor(status: number): string[] {
  return CONVERSATION.map(({ method, path }) => `${method} ${path} ${status}`);
}

function asPerson(who: string): HeadersInit {
  return { "x-test-person": who };
}

describe("the runtime's door (#480)", () => {
  test("the public roster answers an anonymous caller 200, at both addresses, as before", async () => {
    const handler = runtime(true, { agents: [ASSISTENTE] });
    const direct = await handler.request(`${BASE}/api/runtime/info`);
    expect(direct.status).toBe(200);
    const alias = await aliasOf(handler).request("/api/copilotkit/info");
    expect(alias.status).toBe(200);
    expect(agentLoads).toBeGreaterThan(0);
  });

  test("an id named info is not the public roster: anonymous is refused", async () => {
    const handler = runtime(true);
    for (const [method, path] of [
      ["POST", `/agent/${BOT}/stop/info`],
      ["DELETE", "/threads/info"],
      ["PATCH", "/threads/info"],
    ] as const) {
      const direct = await handler.request(`${BASE}/api/runtime${path}`, {
        method,
      });
      expect([path, direct.status]).toEqual([path, 401]);
      const alias = await aliasOf(handler).request(`/api/copilotkit${path}`, {
        method,
      });
      expect([path, alias.status]).toEqual([path, 401]);
    }
    expect(hydrated).toEqual([]);
    expect(agentLoads).toBe(0);
  });

  test("anonymous: every conversation route is 401 before the runtime answers, and the database is not touched", async () => {
    const handler = runtime(true);
    expect(await answersOf(handler, `${BASE}/api/runtime`)).toEqual(
      expectedFor(401),
    );
    expect(await answersOf(aliasOf(handler), "/api/copilotkit")).toEqual(
      expectedFor(401),
    );
    expect(hydrated).toEqual([]);
    expect(agentLoads).toBe(0);
  });

  test("a signed-in person with no role: every conversation route is 403, and the database is not touched", async () => {
    const handler = runtime(true);
    expect(
      await answersOf(handler, `${BASE}/api/runtime`, asPerson("guest")),
    ).toEqual(expectedFor(403));
    expect(
      await answersOf(aliasOf(handler), "/api/copilotkit", asPerson("guest")),
    ).toEqual(expectedFor(403));
    expect(hydrated).toEqual([]);
    expect(agentLoads).toBe(0);
  });

  test("an app's token of a guest, which holds only people:read, is refused on every conversation route, at both addresses", async () => {
    const handler = runtime(true, { who: tokenIdentity });
    const bearer = { authorization: `Bearer ${appToken.token}` };
    // The provider has no actor for an identity-only token on these routes, so the door answers. In
    // production the app's own scope gate answers 403 first; either refusal is the decision of #480.
    expect(await answersOf(handler, `${BASE}/api/runtime`, bearer)).toEqual(
      expectedFor(401),
    );
    expect(
      await answersOf(aliasOf(handler), "/api/copilotkit", bearer),
    ).toEqual(expectedFor(401));
    expect(hydrated).toEqual([]);
    expect(agentLoads).toBe(0);
  });

  test("a Recorder's bearer on trajectory/connect is answered by its own gate, not refused by the door", async () => {
    const handler = runtime(true);
    const response = await handler.request(
      `${BASE}/api/runtime/trajectory/${TRAJECTORY}/connect`,
      {
        method: "POST",
        headers: { authorization: `Bearer obr_${"A".repeat(43)}` },
      },
    );
    expect(await response.text()).not.toContain("Authentication required.");
    expect(response.status).not.toBe(403);
    expect(hydrated).toEqual([]);
  });

  test("trajectory/connect is left to the Recorder's gate: with no identity it answers as before (503 with Postgres, where trajectories are off); a signed-in person with no role is refused 403", async () => {
    const handler = runtime(true);
    const path = `${BASE}/api/runtime/trajectory/${TRAJECTORY}/connect`;
    expect((await handler.request(path, { method: "POST" })).status).toBe(503);
    const guest = await handler.request(path, {
      method: "POST",
      headers: asPerson("guest"),
    });
    expect(guest.status).toBe(403);
    expect(hydrated).toEqual([]);
    expect(agentLoads).toBe(0);
  });

  test("the owner reads their own thread: 200, loaded first", async () => {
    const response = await runtime(true).request(
      `${BASE}/api/runtime/threads/t-1/messages`,
      { headers: asPerson("owner") },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ messages: [] });
    expect(hydrated).toEqual(["t-1"]);
  });

  test("another person's thread answers as a missing one: 404", async () => {
    const response = await runtime(true).request(
      `${BASE}/api/runtime/threads/t-1/messages`,
      { headers: asPerson("other") },
    );
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Thread not found." });
  });

  test("without the Postgres runner, the same refusals come before the remote Intelligence is asked", async () => {
    const handler = runtime(false);
    const anonymous = await handler.request(
      `${BASE}/api/runtime/threads/t-1/messages`,
    );
    const guest = await handler.request(
      `${BASE}/api/runtime/threads/t-1/messages`,
      { headers: asPerson("guest") },
    );
    expect([anonymous.status, guest.status]).toEqual([401, 403]);
    expect(await answersOf(handler, `${BASE}/api/runtime`)).toEqual(
      expectedFor(401),
    );
  });
});
