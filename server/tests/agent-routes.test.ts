import { describe, expect, test } from "bun:test";
import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import {
  AgentNotFoundError,
  AgentNotManageableError,
  type AgentProfileStore,
  ProtectedAgentError,
} from "../src/agents/profile-store";
import type {
  AgentProfile,
  CreateAgentInput,
} from "../src/agents/profile-types";
import { createAgentRoutes, parseAgentInput } from "../src/agents/routes";
import { createApp } from "../src/app";
import type { AppVariables, AuthenticatedActor } from "../src/auth/guards";
import { loadConfig } from "../src/config";
import type { SharedUseStore } from "../src/plugins/shared-use-store";
import { testEnvironment } from "./support/environment";

const actor = {
  id: "user-1",
  email: "member@openbot.test",
  role: "user",
} as const;

const validInput: CreateAgentInput = {
  name: "Expense Manager",
  title: "Finance Operations",
  roleDescription:
    "Review receipts, categorize expenses, and prepare reimbursement reports.",
  visibility: "private",
};

function profile(overrides: Partial<AgentProfile> = {}): AgentProfile {
  return {
    id: "agent-1",
    name: validInput.name,
    title: validInput.title,
    roleDescription: validInput.roleDescription,
    avatarSeed: "expense-manager",
    avatarImageUrl: null,
    visibility: validInput.visibility,
    ownerUserId: actor.id,
    systemOwned: false,
    hidden: false,
    pinned: false,
    deletedAt: null,
    endpoint: null,
    hasAuth: false,
    hasCallbackToken: false,
    isolated: false,
    ...overrides,
  };
}

type StoreCall = [method: keyof AgentProfileStore, ...arguments_: unknown[]];

function fakeStore(
  overrides: Partial<AgentProfileStore> = {},
): AgentProfileStore & { calls: StoreCall[] } {
  const calls: StoreCall[] = [];
  const base: AgentProfileStore = {
    async list(receivedActor, hidden) {
      calls.push(["list", receivedActor, hidden]);
      return [profile()];
    },
    async get(receivedActor, id) {
      calls.push(["get", receivedActor, id]);
      return profile({ id });
    },
    async getWithin(_executor, receivedActor, id) {
      calls.push(["getWithin", receivedActor, id]);
      return profile({ id });
    },
    async create(receivedActor, input) {
      calls.push(["create", receivedActor, input]);
      return profile({ ...input });
    },
    async update(receivedActor, id, input) {
      calls.push(["update", receivedActor, id, input]);
      return profile({ id, ...input });
    },
    async duplicate(receivedActor, id) {
      calls.push(["duplicate", receivedActor, id]);
      return profile({ id: `${id}-copy`, visibility: "private" });
    },
    async setHidden(receivedActor, id, hidden) {
      calls.push(["setHidden", receivedActor, id, hidden]);
    },
    async setPinned(receivedActor, id, pinned) {
      calls.push(["setPinned", receivedActor, id, pinned]);
    },
    async softDelete(receivedActor, id) {
      calls.push(["softDelete", receivedActor, id]);
    },
  };

  return Object.assign(base, overrides, { calls });
}

const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
  context,
  next,
) => {
  context.set("actor", actor);
  await next();
};

function appFor(
  store: AgentProfileStore,
  middleware: MiddlewareHandler<{ Variables: AppVariables }> = requireUser,
) {
  const app = new Hono<{ Variables: AppVariables }>();
  app.route("/", createAgentRoutes(store, middleware));
  return app;
}

async function json(response: Response) {
  return response.json();
}

describe("agent input parser", () => {
  test.each([[null], [[]], ["input"], [42], [true]])(
    "rejects a non-object root: %p",
    (input) => {
      expect(parseAgentInput(input)).toEqual({
        ok: false,
        error: "Agent input must be a JSON object.",
      });
    },
  );

  test.each([
    ["name", undefined, "Name must be text between 1 and 80 characters."],
    ["name", 12, "Name must be text between 1 and 80 characters."],
    ["name", "   ", "Name must be text between 1 and 80 characters."],
    ["name", "n".repeat(81), "Name must be text between 1 and 80 characters."],
    ["title", undefined, "Title must be text of 120 characters or fewer."],
    ["title", false, "Title must be text of 120 characters or fewer."],
    [
      "title",
      "t".repeat(121),
      "Title must be text of 120 characters or fewer.",
    ],
    [
      "roleDescription",
      undefined,
      "What it does must be text between 1 and 1000 characters.",
    ],
    [
      "roleDescription",
      {},
      "What it does must be text between 1 and 1000 characters.",
    ],
    [
      "roleDescription",
      "   ",
      "What it does must be text between 1 and 1000 characters.",
    ],
    [
      "roleDescription",
      "r".repeat(1001),
      "What it does must be text between 1 and 1000 characters.",
    ],
    ["visibility", 1, "Visibility must be public or private."],
    ["visibility", "   ", "Visibility must be public or private."],
    ["visibility", "friends", "Visibility must be public or private."],
  ])("rejects invalid %s values", (field, value, error) => {
    expect(parseAgentInput({ ...validInput, [field]: value })).toEqual({
      ok: false,
      error,
    });
  });

  test("an edit that does not mention visibility is accepted and leaves it absent (#379 R06)", () => {
    const { visibility: _left, ...withoutVisibility } = validInput;
    const result = parseAgentInput(withoutVisibility);
    expect(result.ok).toBe(true);
    // Absent is "leave it as it is": the route fills in the current value where a creation needs one.
    if (result.ok) expect(result.value.visibility).toBeUndefined();
  });

  test("an edit may name only the title, and keeps the name and description (#381 N7)", () => {
    const result = parseAgentInput(
      { title: "Finance Operations" },
      false,
      new Set(),
      undefined,
      false,
      true,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // Absent is not a value here: the store leaves those columns as they are.
    expect(result.value.name).toBeUndefined();
    expect(result.value.roleDescription).toBeUndefined();
    expect(result.value.title).toBe("Finance Operations");

    // A CREATION still requires both, so the same body is refused without `partial`.
    expect(parseAgentInput({ title: "Finance Operations" })).toEqual({
      ok: false,
      error: "Name must be text between 1 and 80 characters.",
    });
  });

  test.each([
    ["name", "n", "n"],
    ["name", ` ${"n".repeat(80)} `, "n".repeat(80)],
    ["title", "", ""],
    ["title", "\n\t", ""],
    ["title", "t", "t"],
    ["title", ` ${"t".repeat(120)} `, "t".repeat(120)],
    ["roleDescription", "r", "r"],
    ["roleDescription", ` ${"r".repeat(1000)} `, "r".repeat(1000)],
    ["visibility", " public ", "public"],
    ["visibility", " private ", "private"],
  ])("accepts and trims boundary %s values", (field, value, trimmed) => {
    const result = parseAgentInput({ ...validInput, [field]: value });

    expect(result).toEqual({
      ok: true,
      value: { ...validInput, [field]: trimmed },
    });
  });

  test("trims every accepted field and ignores forged fields", () => {
    expect(
      parseAgentInput({
        name: "  Expense Manager  ",
        title: "  Finance Operations  ",
        roleDescription: "  Reviews receipts.  ",
        visibility: " private ",
        id: "forged-agent",
        ownerUserId: "attacker",
        avatarSeed: "turno:rose:1",
        deletedAt: "now",
        systemOwned: true,
        // `endpoint` is a real field for BYO-agent; validation protects it rather than refusing it
        // as a forged field. See agent-endpoint.test.ts.
        endpoint: "https://agents.example.com/ag-ui",
      }),
    ).toEqual({
      ok: true,
      value: {
        name: "Expense Manager",
        title: "Finance Operations",
        roleDescription: "Reviews receipts.",
        visibility: "private",
        endpoint: "https://agents.example.com/ag-ui",
        avatarSeed: "turno:rose:1",
      },
    });
  });
});

describe("the face a Bot is given", () => {
  test("takes the face family's seed and the older one, and refuses anything else", () => {
    const base = {
      name: "Assistente",
      title: "Textos",
      roleDescription: "Escreve.",
      visibility: "private",
    };
    const family = parseAgentInput({
      ...base,
      avatarSeed: "turno2:circle:calm:pen:teal",
    });
    expect(family.ok && family.value.avatarSeed).toBe(
      "turno2:circle:calm:pen:teal",
    );
    const v3 = "turno3:circle:calm:glasses:mint:franja:carvao";
    expect(parseAgentInput({ ...base, avatarSeed: v3 }).ok).toBe(true);
    for (const bad of [
      "turno3:wrong:calm:glasses:mint:franja:carvao",
      "turno3:circle:wrong:glasses:mint:franja:carvao",
      "turno3:circle:calm:wrong:mint:franja:carvao",
      "turno3:circle:calm:glasses:wrong:franja:carvao",
      "turno3:circle:calm:glasses:mint:wrong:carvao",
      "turno3:circle:calm:glasses:mint:franja:wrong",
    ])
      expect(parseAgentInput({ ...base, avatarSeed: bad }).ok).toBe(false);
    const older = parseAgentInput({ ...base, avatarSeed: "turno:rose:1" });
    expect(older.ok && older.value.avatarSeed).toBe("turno:rose:1");
    for (const bad of [
      "turno2:circle",
      "turno2:Circle:calm:pen:teal",
      "https://x/y.png",
    ]) {
      expect(parseAgentInput({ ...base, avatarSeed: bad }).ok).toBe(false);
    }
  });
});

describe("agent lifecycle routes", () => {
  test("attaches authentication middleware to every route before calling the store", async () => {
    const store = fakeStore();
    const denied: MiddlewareHandler<{ Variables: AppVariables }> = (context) =>
      Promise.resolve(context.json({ error: "denied" }, 401));
    const app = appFor(store, denied);
    const requests: [string, RequestInit?][] = [
      ["/"],
      ["/agent-1"],
      ["/", { method: "POST", body: JSON.stringify(validInput) }],
      ["/agent-1", { method: "PATCH", body: JSON.stringify(validInput) }],
      ["/agent-1/duplicate", { method: "POST" }],
      ["/agent-1/hide", { method: "POST" }],
      ["/agent-1/unhide", { method: "POST" }],
      ["/agent-1", { method: "DELETE" }],
    ];

    for (const [path, init] of requests) {
      const response = await app.request(`http://openbot.test${path}`, init);
      expect(response.status).toBe(401);
    }
    expect(store.calls).toEqual([]);
  });

  test("uses only the authenticated context actor and parses hidden as exact true", async () => {
    const store = fakeStore();
    const app = appFor(store);

    for (const query of [
      "",
      "?hidden=false",
      "?hidden=True",
      "?hidden=1",
      "?hidden=true",
    ]) {
      expect((await app.request(`http://openbot.test/${query}`)).status).toBe(
        200,
      );
    }

    expect(store.calls).toEqual([
      ["list", actor, false],
      ["list", actor, false],
      ["list", actor, false],
      ["list", actor, false],
      ["list", actor, true],
    ]);
  });

  test("an edit that names no visibility is accepted and passes none, so the store keeps the current one (#379 R06)", async () => {
    const store = fakeStore();
    const app = appFor(store);
    const { visibility: _left, ...withoutVisibility } = validInput;

    const response = await app.request("http://openbot.test/agent-1", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(withoutVisibility),
    });

    expect(response.status).toBe(200);
    // The route has no `before` to fill in, so what it must NOT do is invent one: `update` merges
    // and an absent field leaves the stored value alone. The trail row names the effective value.
    expect(store.calls).toEqual([
      ["update", actor, "agent-1", withoutVisibility],
    ]);
    const recorded = store.calls.length === 1;
    expect(recorded).toBe(true);
  });

  test("a PATCH carrying only a title is accepted and moves only it (#381 N7)", async () => {
    const store = fakeStore();
    const app = appFor(store);

    const response = await app.request("http://openbot.test/agent-1", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Finance Operations" }),
    });

    expect(response.status).toBe(200);
    // What the store is handed names no name and no description: `update` leaves both as they are.
    const [, , , input] = store.calls[0] ?? [];
    expect(input).toMatchObject({ title: "Finance Operations" });
    expect((input as { name?: unknown }).name).toBeUndefined();
    expect(
      (input as { roleDescription?: unknown }).roleDescription,
    ).toBeUndefined();
  });

  test("an edit that sends a visibility still moves it", async () => {
    const store = fakeStore();
    const app = appFor(store);

    const response = await app.request("http://openbot.test/agent-1", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...validInput, visibility: "public" }),
    });

    expect(response.status).toBe(200);
    expect(store.calls).toEqual([
      ["update", actor, "agent-1", { ...validInput, visibility: "public" }],
    ]);
  });

  test("serves every lifecycle route with its contract status and store operation", async () => {
    const store = fakeStore();
    const app = appFor(store);

    const list = await app.request("http://openbot.test/");
    const detail = await app.request("http://openbot.test/agent-1");
    const created = await app.request("http://openbot.test/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(validInput),
    });
    const updated = await app.request("http://openbot.test/agent-1", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(validInput),
    });
    const duplicated = await app.request(
      "http://openbot.test/agent-1/duplicate",
      {
        method: "POST",
      },
    );
    const hidden = await app.request("http://openbot.test/agent-1/hide", {
      method: "POST",
    });
    const unhidden = await app.request("http://openbot.test/agent-1/unhide", {
      method: "POST",
    });
    const pinned = await app.request("http://openbot.test/agent-1/pin", {
      method: "POST",
    });
    const unpinned = await app.request("http://openbot.test/agent-1/unpin", {
      method: "POST",
    });
    const deleted = await app.request("http://openbot.test/agent-1", {
      method: "DELETE",
    });

    expect(list.status).toBe(200);
    expect(detail.status).toBe(200);
    expect(created.status).toBe(201);
    expect(updated.status).toBe(200);
    expect(duplicated.status).toBe(201);
    expect(hidden.status).toBe(204);
    expect(unhidden.status).toBe(204);
    expect(pinned.status).toBe(204);
    expect(unpinned.status).toBe(204);
    expect(deleted.status).toBe(204);
    expect(store.calls).toEqual([
      ["list", actor, false],
      ["get", actor, "agent-1"],
      /*
       * `create` carries a system prompt and `update` does not, and that difference is the point.
       * This input names no endpoint, so on a deployment with no Bot in the box the coworker runs
       * here on its own role description rather than being refused — the form calls the endpoint
       * optional and it now is. `update` is deliberately untouched: changing an existing Bot's type
       * is a different act and must not happen through the edit path.
       *
       * The other create in this file passes an endpoint and correctly gets no prompt.
       */
      [
        "create",
        actor,
        { ...validInput, systemPrompt: validInput.roleDescription },
      ],
      ["update", actor, "agent-1", validInput],
      ["duplicate", actor, "agent-1"],
      ["setHidden", actor, "agent-1", true],
      ["setHidden", actor, "agent-1", false],
      ["setPinned", actor, "agent-1", true],
      ["setPinned", actor, "agent-1", false],
      ["softDelete", actor, "agent-1"],
    ]);
  });

  test("projects exact DTO fields and computes permissions for the authenticated actor", async () => {
    const store = fakeStore({
      async list() {
        return [
          profile(),
          profile({ id: "agent-2", ownerUserId: "user-2" }),
          profile({
            id: "system-agent",
            ownerUserId: null,
            systemOwned: true,
            visibility: "public",
            // The package's guide is the Turno the welcome and the end of setup look for (#505).
            guide: true,
          }),
        ];
      },
    });

    const response = await appFor(store).request("http://openbot.test/");

    expect(await json(response)).toEqual({
      agents: [
        {
          id: "agent-1",
          name: validInput.name,
          title: validInput.title,
          roleDescription: validInput.roleDescription,
          avatarSeed: "expense-manager",
          avatarImageUrl: null,
          assignedToMe: false,
          visibility: "private",
          hidden: false,
          pinned: false,
          systemOwned: false,
          canManage: true,
          mine: true,
          builtIn: false,
          guide: false,
          endpoint: null,
          runsOnOpenBotModel: true,
          keyFromOpenBot: false,
          hasAuth: false,
          hasCallbackToken: false,
          isolated: false,
          isolationActive: false,
          isolationOffReason: null,
        },
        {
          id: "agent-2",
          name: validInput.name,
          title: validInput.title,
          roleDescription: validInput.roleDescription,
          avatarSeed: "expense-manager",
          avatarImageUrl: null,
          assignedToMe: false,
          visibility: "private",
          hidden: false,
          pinned: false,
          systemOwned: false,
          canManage: false,
          mine: false,
          builtIn: false,
          guide: false,
          endpoint: null,
          runsOnOpenBotModel: true,
          keyFromOpenBot: false,
          hasAuth: false,
          hasCallbackToken: false,
          isolated: false,
          isolationActive: false,
          isolationOffReason: null,
        },
        {
          id: "system-agent",
          name: validInput.name,
          title: validInput.title,
          roleDescription: validInput.roleDescription,
          avatarSeed: "expense-manager",
          avatarImageUrl: null,
          assignedToMe: false,
          visibility: "public",
          hidden: false,
          pinned: false,
          systemOwned: true,
          canManage: false,
          mine: false,
          builtIn: false,
          guide: true,
          endpoint: null,
          runsOnOpenBotModel: true,
          keyFromOpenBot: false,
          hasAuth: false,
          hasCallbackToken: false,
          isolated: false,
          isolationActive: false,
          isolationOffReason: null,
        },
      ],
    });
  });

  test("separates ownership from permission for an administrator", async () => {
    const administrator: AuthenticatedActor = {
      id: "admin-1",
      email: "admin@openbot.test",
      role: "admin",
    };
    const requireAdministrator: MiddlewareHandler<{
      Variables: AppVariables;
    }> = async (context, next) => {
      context.set("actor", administrator);
      await next();
    };
    const store = fakeStore({
      async list() {
        return [
          profile({ id: "theirs", ownerUserId: "user-1" }),
          profile({ id: "ours", ownerUserId: administrator.id }),
        ];
      },
    });

    const body = (await json(
      await appFor(store, requireAdministrator).request("http://openbot.test/"),
    )) as { agents: { id: string; canManage: boolean; mine: boolean }[] };

    // An administrator may manage everybody's coworkers but only created their own. A roster that
    // split on `canManage` would file somebody else's private coworker under theirs.
    expect(body.agents).toEqual([
      expect.objectContaining({ id: "theirs", canManage: true, mine: false }),
      expect.objectContaining({ id: "ours", canManage: true, mine: true }),
    ]);
  });

  test.each(["", " \n\t "])(
    "persists an empty title for create and update: %p",
    async (title) => {
      const store = fakeStore();
      const app = appFor(store);
      for (const [path, method] of [
        ["/", "POST"],
        ["/agent-1", "PATCH"],
      ] as const) {
        const response = await app.request(`http://openbot.test${path}`, {
          method,
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ...validInput, title }),
        });
        expect(response.status).toBe(method === "POST" ? 201 : 200);
      }
      const expected = {
        ...validInput,
        title: "",
        auth: undefined,
        endpoint: undefined,
      };
      expect(store.calls).toEqual([
        [
          "create",
          actor,
          { ...expected, systemPrompt: validInput.roleDescription },
        ],
        ["update", actor, "agent-1", expected],
      ]);
    },
  );

  test("never forwards forged create or update fields", async () => {
    const store = fakeStore();
    const app = appFor(store);
    const body = {
      name: "  Expense Manager  ",
      title: "  Finance Operations  ",
      roleDescription: `  ${validInput.roleDescription}  `,
      visibility: " private ",
      id: "forged-agent",
      ownerUserId: "attacker",
      avatarSeed: "turno:rose:1",
      deletedAt: "now",
      systemOwned: true,
      // A real field now, not a forged one; the rest of this list still is.
      endpoint: "https://agents.example.com/ag-ui",
    };

    for (const [path, method] of [
      ["/", "POST"],
      ["/agent-1", "PATCH"],
    ] as const) {
      const response = await app.request(`http://openbot.test${path}`, {
        method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      expect(response.status).toBe(method === "POST" ? 201 : 200);
    }

    // The endpoint reaches the store because it is a real field; everything else forged does not.
    const expected = {
      ...validInput,
      endpoint: "https://agents.example.com/ag-ui",
      avatarSeed: "turno:rose:1",
    };
    expect(store.calls).toEqual([
      ["create", actor, expected],
      ["update", actor, "agent-1", expected],
    ]);
  });

  test.each([
    ["POST", "/"],
    ["PATCH", "/agent-1"],
  ])("requires a valid full JSON object for %s %s", async (method, path) => {
    const store = fakeStore();
    const app = appFor(store);
    const malformed = await app.request(`http://openbot.test${path}`, {
      method,
      headers: { "content-type": "application/json" },
      body: "{",
    });
    const partial = await app.request(`http://openbot.test${path}`, {
      method,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Only a name" }),
    });

    expect(malformed.status).toBe(400);
    expect(await json(malformed)).toEqual({
      error: "Agent input must be a JSON object.",
    });
    expect(partial.status).toBe(400);
    expect(await json(partial)).toEqual({
      error: "Title must be text of 120 characters or fewer.",
    });
    expect(store.calls).toEqual([]);
  });

  test("returns 404 when get returns null", async () => {
    const store = fakeStore({ get: async () => null });

    const response = await appFor(store).request("http://openbot.test/missing");

    expect(response.status).toBe(404);
    expect(await json(response)).toEqual({ error: "Couldn't find that Bot." });
  });

  test.each([
    [new AgentNotFoundError("agent-1"), 404, "Couldn't find that Bot."],
    [new AgentNotManageableError("agent-1"), 403, "You can't manage this Bot."],
    [
      new ProtectedAgentError("agent-1"),
      403,
      "This Bot is built in and can't be changed.",
    ],
  ])("maps known store errors", async (error, status, message) => {
    const store = fakeStore({
      update: async () => {
        throw error;
      },
    });

    const response = await appFor(store).request(
      "http://openbot.test/agent-1",
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(validInput),
      },
    );

    expect(response.status).toBe(status);
    expect(await json(response)).toEqual({ error: message });
  });

  test("rethrows unexpected errors to the outer Hono error handler", async () => {
    const store = fakeStore({
      duplicate: async () => {
        throw new Error("database disconnected");
      },
    });
    const app = appFor(store);
    app.onError((error, context) =>
      context.json({ sentinel: error.message }, 599),
    );

    const response = await app.request(
      "http://openbot.test/agent-1/duplicate",
      {
        method: "POST",
      },
    );

    expect(response.status).toBe(599);
    expect(await json(response)).toEqual({ sentinel: "database disconnected" });
  });
});

describe("agent route composition", () => {
  test("mounts the store behind createApp authentication with the derived actor", async () => {
    const store = fakeStore();
    let session: {
      user: { id: string; email: string; name: string; image: string };
    } | null = null;
    const app = createApp(
      loadConfig(testEnvironment()),
      {
        handler: () => new Response(null, { status: 204 }),
        api: { getSession: async () => session },
      },
      { rolesForUser: async () => ["user"] },
      /*
       * Positions 4-9: auditReader, credentialService, packageStatusReader, copilotHandler,
       * computerGateway, computerPolicy. `store` is position 10, agentProfileStore.
       *
       * Six placeholders, down from seven on both sides of the merge that produced this. Each side
       * had removed one parameter — `connectorService` here, `computerClient` on main — so both runs
       * were seven long and textually identical, and only the comment conflicted. Taking either
       * side's run would have left `store` one slot too far along, in `channelEvents`, where nothing
       * would have complained: every parameter from 4 on is optional, so a misplaced argument is a
       * silent pass and the assertions below would fail for no visible reason.
       */
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      store,
    );

    const unauthenticated = await app.request("http://openbot.test/api/agents");
    expect(unauthenticated.status).toBe(401);
    expect(store.calls).toEqual([]);

    session = {
      user: {
        id: actor.id,
        email: actor.email,
        name: "OpenBot Member",
        image: "https://example.test/member.png",
      },
    };
    const authenticated = await app.request("http://openbot.test/api/agents");

    expect(authenticated.status).toBe(200);
    expect(store.calls).toEqual([
      [
        "list",
        {
          ...actor,
          name: "OpenBot Member",
          image: "https://example.test/member.png",
        },
        false,
      ],
    ]);
  });

  test("leaves agent routes unmounted when createApp has no store", async () => {
    const app = createApp(loadConfig(testEnvironment()));

    const response = await app.request("http://openbot.test/api/agents");

    expect(response.status).toBe(404);
  });
});

/*
 * The screen that grants one Bot the right to address another reads this, so what it renders is
 * decided here rather than in the browser: whether the capability is on at all, and whether the
 * person looking may change any of it.
 */
describe("which Bots a Bot may hand work to", () => {
  const admin = {
    id: "admin-1",
    email: "a@openbot.test",
    role: "admin",
  } as const;

  function appWith(
    handoff: Parameters<typeof createAgentRoutes>[5],
    who: { id: string; email: string; role: "admin" | "user" } = admin,
  ) {
    const app = new Hono<{ Variables: AppVariables }>();
    const asWho: MiddlewareHandler<{ Variables: AppVariables }> = async (
      context,
      next,
    ) => {
      context.set("actor", who);
      await next();
    };
    app.route(
      "/",
      createAgentRoutes(
        fakeStore(),
        asWho,
        false,
        undefined,
        new Set(),
        handoff,
      ),
    );
    return app;
  }

  test("reports the grants and that an administrator may change them", async () => {
    const app = appWith({
      enabled: true,
      reachableFrom: async () => ["knowledge"],
    });

    const body = (await json(
      await app.request("/general-assistant/handoff"),
    )) as {
      handoff: { enabled: boolean; canGrant: boolean; reachable: string[] };
    };

    expect(body.handoff).toEqual({
      enabled: true,
      canGrant: true,
      reachable: ["knowledge"],
      // No canHandOn reader was wired, and a Bot nothing can vouch for is not offered grants.
      grantable: false,
    });
  });

  test("somebody who is not an administrator may read it and not change it", async () => {
    const app = appWith(
      { enabled: true, reachableFrom: async () => ["knowledge"] },
      actor,
    );

    const body = (await json(
      await app.request("/general-assistant/handoff"),
    )) as {
      handoff: { canGrant: boolean };
    };

    expect(body.handoff.canGrant).toBe(false);
  });

  /*
   * A deployment with the caps at zero, or with no plugin store to read a grant from, has the
   * capability switched off. Reported rather than left to the screen to infer, because a switch
   * wired to nothing is the thing this says out loud.
   */
  test("says the capability is off when nothing can grant it", async () => {
    const app = appWith(undefined);

    const body = (await json(
      await app.request("/general-assistant/handoff"),
    )) as {
      handoff: { enabled: boolean; reachable: string[] };
    };

    expect(body.handoff.enabled).toBe(false);
    expect(body.handoff.reachable).toEqual([]);
  });

  test("a Bot the person may not see is not found, rather than described", async () => {
    const app = new Hono<{ Variables: AppVariables }>();
    app.route(
      "/",
      createAgentRoutes(
        fakeStore({
          async get() {
            return null;
          },
        }),
        requireUser,
        false,
        undefined,
        new Set(),
        { enabled: true, reachableFrom: async () => ["knowledge"] },
      ),
    );

    const response = await app.request("/somebody-elses/handoff");

    expect(response.status).toBe(404);
  });
});

/*
 * Publishing is the owner's call, but a wider audience can outrun what an administrator approved
 * for a shared account this Bot already holds. A non-admin owner who makes their Bot public is
 * told what that gap is here, rather than finding out on the first call a stranger makes that the
 * approval does not cover.
 */
test("agents: making a Bot public that uses a shared app says what needs approval", async () => {
  const store = fakeStore();
  const sharedUse = {
    shortfall: async () => [{ serverId: "gh", title: "Team GitHub" }],
  } as unknown as SharedUseStore;
  const app = new Hono<{ Variables: AppVariables }>();
  app.route(
    "/",
    createAgentRoutes(
      store,
      requireUser,
      false,
      undefined,
      new Set(),
      undefined,
      false,
      undefined,
      sharedUse,
    ),
  );

  const response = await app.request("http://openbot.test/agent-1", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...validInput, visibility: "public" }),
  });

  const body = (await json(response)) as {
    sharedApps: { needsApproval: { serverId: string; title: string }[] };
  };
  expect(body.sharedApps.needsApproval).toEqual([
    { serverId: "gh", title: "Team GitHub" },
  ]);
});

test("Solo forces private at the create boundary, company preserves public", async () => {
  let mode: "solo" | "company" = "solo";
  const store = fakeStore();
  const app = new Hono<{ Variables: AppVariables }>();
  app.route(
    "/",
    createAgentRoutes(
      store,
      requireUser,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { get: async () => mode },
    ),
  );
  const create = () =>
    app.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...validInput, visibility: "public" }),
    });
  expect((await create()).status).toBe(201);
  expect(store.calls.find((call) => call[0] === "create")?.[2]).toMatchObject({
    visibility: "private",
  });
  mode = "company";
  expect((await create()).status).toBe(201);
  expect(
    store.calls.filter((call) => call[0] === "create")[1]?.[2],
  ).toMatchObject({ visibility: "public" });
});

test("mounted create route reads the live workspace mode", async () => {
  const store = fakeStore();
  let mode: "solo" | "company" = "solo";
  const args: unknown[] = Array(35).fill(undefined);
  args[0] = loadConfig(testEnvironment());
  args[1] = {
    handler: () => new Response(null, { status: 204 }),
    api: {
      getSession: async () => ({
        user: { id: actor.id, email: actor.email, name: "Member" },
      }),
    },
  };
  args[2] = { rolesForUser: async () => ["user"] };
  args[9] = store;
  args[34] = { workspaceMode: { store: { get: async () => mode } } };
  const app = createApp(...(args as Parameters<typeof createApp>));
  const create = () =>
    app.request("/api/agents", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...validInput, visibility: "public" }),
    });
  expect((await create()).status).toBe(201);
  expect(
    store.calls.filter((call) => call[0] === "create")[0]?.[2],
  ).toMatchObject({ visibility: "private" });
  mode = "company";
  expect((await create()).status).toBe(201);
  expect(
    store.calls.filter((call) => call[0] === "create")[1]?.[2],
  ).toMatchObject({ visibility: "public" });
});
