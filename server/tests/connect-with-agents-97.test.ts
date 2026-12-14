import { afterEach, describe, expect, test } from "bun:test";
import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import type { AppVariables } from "../src/auth/guards";
import { currentEdition, setEdition } from "../src/edition";
import { readConnectState, sealConnectState } from "../src/plugins/oauth";
import { createPluginRoutes } from "../src/plugins/routes";

const ENCRYPTION_KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const CALLBACK = "http://t/api/plugins/oauth/callback";
const FAILED = "https://app.example/connections?connected=failed";

type BotRecord = {
  id: string;
  ownerUserId: string | null;
  visibility: "public" | "private";
  deleted?: boolean;
};

type GrantedTool = {
  kind: "admin" | "owner";
  app?: string;
  refs: string[];
  agentId: string;
  by: string;
};

type HarnessOptions = {
  actor?: { id: string; email: string; role: "admin" | "user" };
  bots?: BotRecord[];
  accountMode?: "personal" | "shared" | null;
  ownerGrants?: "any" | "none";
  personRole?: (userId: string) => Promise<"admin" | "user" | null>;
  tools?: { ref: string; read: boolean }[];
};

function makeHarness(options: HarnessOptions = {}) {
  const actor = options.actor ?? {
    id: "user-1",
    email: "alice@openbot.test",
    role: "user" as const,
  };
  const bots: BotRecord[] = options.bots ?? [
    { id: "bot-alice", ownerUserId: "user-1", visibility: "private" },
    { id: "bot-bob-private", ownerUserId: "user-2", visibility: "private" },
    { id: "bot-public", ownerUserId: null, visibility: "public" },
  ];
  let accountMode: "personal" | "shared" | null =
    options.accountMode ?? "personal";
  let ownerGrants: "any" | "none" = options.ownerGrants ?? "any";
  const tools = options.tools ?? [
    { ref: "notion/search", read: true },
    { ref: "notion/fetch", read: true },
    { ref: "notion/create-page", read: false },
    { ref: "notion/update-page", read: false },
  ];
  const recorded: {
    serverId: string;
    userId: string;
    refreshToken: string;
    scope: string;
  }[] = [];
  const grants: GrantedTool[] = [];

  const auth: MiddlewareHandler<{ Variables: AppVariables }> = async (
    context,
    next,
  ) => {
    context.set("actor", actor as never);
    await next();
  };

  const store = {
    brokerProvider: "composio" as const,
    listServers: async () => [],
    listSkills: async () => [],
    serverAddress: async (serverId: string) => ({
      id: serverId,
      url: `https://mcp.${serverId}.example/mcp`,
      provenance: "curated",
      accountMode,
    }),
    oauthClientFor: async () => ({ clientId: "dyn-1", clientSecret: "" }),
    ensureOAuthClient: async () => ({ clientId: "dyn-1", clientSecret: "" }),
    recordConnection: async (connection: {
      serverId: string;
      userId: string;
      refreshToken: string;
      scope: string;
    }) => {
      recorded.push(connection);
    },
    discoverToolsOnConnect: async () => null,
    appTools: async () => tools,
    inspectApp: async ({ app }: { app: string }) => ({
      answeringId: app,
      unavailable: null,
      access: {
        ownerGrants,
        displayName: app,
      },
    }),
    agentIsRegistered: async (agentId: string) =>
      bots.some((b) => b.id === agentId && !b.deleted),
    agentOwner: async (agentId: string) =>
      bots.find((b) => b.id === agentId && !b.deleted)?.ownerUserId ?? null,
    agentGrantTarget: async (agentId: string) => {
      const bot = bots.find((b) => b.id === agentId && !b.deleted);
      if (!bot) return null;
      return { ownerUserId: bot.ownerUserId, visibility: bot.visibility };
    },
    eligibleGrantAgents: async ({
      id,
      isAdmin,
    }: {
      id: string;
      isAdmin: boolean;
    }) =>
      bots
        .filter((b) => {
          if (b.deleted) return false;
          if (b.ownerUserId === id) return true;
          return isAdmin && b.visibility === "public";
        })
        .map((b) => b.id)
        .sort(),
    grantTools: async (
      app: string,
      refs: string[],
      agentId: string,
      by: string,
    ) => {
      grants.push({ kind: "admin", app, refs: [...refs], agentId, by });
    },
    grant: async (
      _kind: "mcp",
      ref: string,
      agentId: string,
      by: string,
      source?: "admin" | "owner",
    ) => {
      grants.push({
        kind: source ?? "owner",
        refs: [ref],
        agentId,
        by,
      });
    },
  };

  const routes = createPluginRoutes(store as never, auth, async () => true, {
    publicUrl: "https://openbot.example",
    appUrl: "https://app.example",
    encryptionKey: ENCRYPTION_KEY,
    personHasAccess: async () => true,
    personRole: options.personRole ?? (async () => actor.role),
  });

  const hono = new Hono().route("/api/plugins", routes);

  return {
    hono,
    bots,
    recorded,
    grants,
    setAccountMode: (next: "personal" | "shared" | null) => {
      accountMode = next;
    },
    setOwnerGrants: (next: "any" | "none") => {
      ownerGrants = next;
    },
  };
}

async function withWillingVendor<T>(run: () => Promise<T>): Promise<T> {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ refresh_token: "rt-1", scope: "read" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    })) as unknown as typeof fetch;
  try {
    return await run();
  } finally {
    globalThis.fetch = realFetch;
  }
}

const editionBefore = currentEdition();
afterEach(() => setEdition(editionBefore));

describe("97 — pre-login catalogue capabilities", () => {
  test("GET /api/plugins exposes readTools and writeTools on catalogue entries before login", async () => {
    const { hono } = makeHarness();
    const res = await hono.request("http://t/api/plugins");
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      catalogue: {
        key: string;
        readTools?: string[];
        writeTools?: string[];
      }[];
    };
    const notion = body.catalogue.find((item) => item.key === "notion");
    expect(notion).toBeDefined();
    expect(Array.isArray(notion?.readTools)).toBe(true);
    expect((notion?.readTools?.length ?? 0) > 0).toBe(true);
    expect(Array.isArray(notion?.writeTools)).toBe(true);
    expect((notion?.writeTools?.length ?? 0) > 0).toBe(true);
  });
});

describe("97 — connect with agents persistence, timing, and read-only default", () => {
  test("seals selected agents in OAuth state, grants nothing before callback, and grants read-only tools after callback", async () => {
    const { hono, recorded, grants } = makeHarness();

    const started = await hono.request(
      "http://t/api/plugins/servers/notion/connect",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ agentIds: ["bot-alice"] }),
      },
    );
    expect(started.status).toBe(200);
    const { authorizationUrl } = (await started.json()) as {
      authorizationUrl: string;
    };
    const stateParam =
      new URL(authorizationUrl).searchParams.get("state") ?? "";

    // State carries the sealed selection server-side; zero grants exist before login finishes.
    const decoded = await readConnectState(stateParam, ENCRYPTION_KEY);
    expect(decoded?.grantAgents).toEqual(["bot-alice"]);
    expect(recorded).toEqual([]);
    expect(grants).toEqual([]);

    await withWillingVendor(async () => {
      const cb = await hono.request(
        `${CALLBACK}?code=code-1&state=${encodeURIComponent(stateParam)}`,
      );
      expect(cb.status).toBe(302);
      expect(cb.headers.get("location")).toBe(
        "https://app.example/connections/notion",
      );
    });

    expect(recorded).toHaveLength(1);
    // Only read tools granted — write tools (create-page, update-page) are never granted.
    expect(grants).toEqual([
      {
        kind: "owner",
        refs: ["notion/search"],
        agentId: "bot-alice",
        by: "user-1",
      },
      {
        kind: "owner",
        refs: ["notion/fetch"],
        agentId: "bot-alice",
        by: "user-1",
      },
    ]);
  });

  test('"all" snapshots eligible agents at connect time and does not grant agents created later', async () => {
    const { hono, bots, grants } = makeHarness({
      actor: { id: "admin-1", email: "admin@openbot.test", role: "admin" },
      bots: [
        { id: "bot-admin-priv", ownerUserId: "admin-1", visibility: "private" },
        { id: "bot-public-1", ownerUserId: null, visibility: "public" },
        { id: "bot-other-priv", ownerUserId: "user-2", visibility: "private" },
      ],
    });

    const started = await hono.request(
      "http://t/api/plugins/servers/notion/connect",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ agentIds: "all" }),
      },
    );
    expect(started.status).toBe(200);
    const { authorizationUrl } = (await started.json()) as {
      authorizationUrl: string;
    };
    const stateParam =
      new URL(authorizationUrl).searchParams.get("state") ?? "";

    // A brand-new public agent is created AFTER connect started, BEFORE callback lands.
    bots.push({
      id: "bot-created-later",
      ownerUserId: null,
      visibility: "public",
    });

    await withWillingVendor(async () => {
      const cb = await hono.request(
        `${CALLBACK}?code=code-1&state=${encodeURIComponent(stateParam)}`,
      );
      expect(cb.status).toBe(302);
    });

    const grantedAgents = grants.map((g) => g.agentId).sort();
    expect(grantedAgents).toEqual(["bot-admin-priv", "bot-public-1"]);
    // Neither the other person's private bot nor the future bot receives a grant.
    expect(grantedAgents).not.toContain("bot-other-priv");
    expect(grantedAgents).not.toContain("bot-created-later");
    // Only read refs granted.
    for (const grant of grants) {
      expect(grant.refs).toEqual(["notion/search", "notion/fetch"]);
    }
  });
});

describe("97 — shared apps excluded", () => {
  test("POST /servers/:id/connect refuses agentIds on a shared app with 403", async () => {
    const { hono, grants } = makeHarness({
      actor: { id: "admin-1", email: "admin@openbot.test", role: "admin" },
      accountMode: "shared",
    });

    const res = await hono.request(
      "http://t/api/plugins/servers/notion/connect",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ agentIds: ["bot-public"] }),
      },
    );
    expect(res.status).toBe(403);
    expect(grants).toEqual([]);
  });

  test("callback refuses to grant if the app became shared mid-flight", async () => {
    const harness = makeHarness({
      actor: { id: "admin-1", email: "admin@openbot.test", role: "admin" },
    });

    const started = await harness.hono.request(
      "http://t/api/plugins/servers/notion/connect",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ agentIds: ["bot-public"] }),
      },
    );
    expect(started.status).toBe(200);
    const { authorizationUrl } = (await started.json()) as {
      authorizationUrl: string;
    };
    const stateParam =
      new URL(authorizationUrl).searchParams.get("state") ?? "";

    // App switched to shared before callback returns.
    harness.setAccountMode("shared");

    await withWillingVendor(async () => {
      const cb = await harness.hono.request(
        `${CALLBACK}?code=code-1&state=${encodeURIComponent(stateParam)}`,
      );
      expect(cb.status).toBe(302);
    });

    expect(harness.grants).toEqual([]);
  });
});

describe("97 — security & attack tests", () => {
  test("non-admin cannot grant another person's private agent", async () => {
    const { hono, grants } = makeHarness();
    const res = await hono.request(
      "http://t/api/plugins/servers/notion/connect",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ agentIds: ["bot-bob-private"] }),
      },
    );
    expect(res.status).toBe(403);
    expect(grants).toEqual([]);
  });

  test("non-admin cannot grant an unowned public agent", async () => {
    const { hono, grants } = makeHarness();
    const res = await hono.request(
      "http://t/api/plugins/servers/notion/connect",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ agentIds: ["bot-public"] }),
      },
    );
    expect(res.status).toBe(403);
    expect(grants).toEqual([]);
  });

  test("admin cannot grant another person's private agent", async () => {
    const { hono, grants } = makeHarness({
      actor: { id: "admin-1", email: "admin@openbot.test", role: "admin" },
    });
    const res = await hono.request(
      "http://t/api/plugins/servers/notion/connect",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ agentIds: ["bot-bob-private"] }),
      },
    );
    expect(res.status).toBe(403);
    expect(grants).toEqual([]);
  });

  test("unknown or deleted agent is refused with 403", async () => {
    const { hono, grants } = makeHarness({
      bots: [
        {
          id: "bot-deleted",
          ownerUserId: "user-1",
          visibility: "private",
          deleted: true,
        },
      ],
    });
    for (const target of ["bot-deleted", "bot-does-not-exist"]) {
      const res = await hono.request(
        "http://t/api/plugins/servers/notion/connect",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ agentIds: [target] }),
        },
      );
      expect(res.status).toBe(403);
    }
    expect(grants).toEqual([]);
  });

  test("tampered OAuth state is rejected on callback with zero grants", async () => {
    const { hono, recorded, grants } = makeHarness();
    const sealed = await sealConnectState(
      {
        userId: "user-1",
        serverId: "notion",
        verifier: "v-1",
        grantAgents: ["bot-alice"],
      },
      ENCRYPTION_KEY,
    );
    const at = Math.floor(sealed.length / 2);
    const tampered = `${sealed.slice(0, at)}${sealed[at] === "A" ? "B" : "A"}${sealed.slice(at + 1)}`;

    await withWillingVendor(async () => {
      const cb = await hono.request(
        `${CALLBACK}?code=code-1&state=${encodeURIComponent(tampered)}`,
      );
      expect(cb.headers.get("location")).toBe(FAILED);
    });
    expect(recorded).toEqual([]);
    expect(grants).toEqual([]);
  });

  test("mid-flight role demotion (admin -> user) prevents granting unowned public agent on callback", async () => {
    let roleNow: "admin" | "user" = "admin";
    const harness = makeHarness({
      actor: { id: "admin-1", email: "admin@openbot.test", role: "admin" },
      personRole: async () => roleNow,
      bots: [{ id: "bot-public", ownerUserId: null, visibility: "public" }],
    });

    const started = await harness.hono.request(
      "http://t/api/plugins/servers/notion/connect",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ agentIds: ["bot-public"] }),
      },
    );
    expect(started.status).toBe(200);
    const { authorizationUrl } = (await started.json()) as {
      authorizationUrl: string;
    };
    const stateParam =
      new URL(authorizationUrl).searchParams.get("state") ?? "";

    // Demoted before callback returns.
    roleNow = "user";

    await withWillingVendor(async () => {
      const cb = await harness.hono.request(
        `${CALLBACK}?code=code-1&state=${encodeURIComponent(stateParam)}`,
      );
      expect(cb.status).toBe(302);
    });

    expect(harness.recorded).toHaveLength(1);
    expect(harness.grants).toEqual([]);
  });

  test("mid-flight ownership transfer prevents granting transferred agent on callback", async () => {
    const harness = makeHarness();
    const started = await harness.hono.request(
      "http://t/api/plugins/servers/notion/connect",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ agentIds: ["bot-alice"] }),
      },
    );
    expect(started.status).toBe(200);
    const { authorizationUrl } = (await started.json()) as {
      authorizationUrl: string;
    };
    const stateParam =
      new URL(authorizationUrl).searchParams.get("state") ?? "";

    // Bot is transferred to another owner before callback lands.
    harness.bots[0] = {
      id: "bot-alice",
      ownerUserId: "user-2",
      visibility: "private",
    };

    await withWillingVendor(async () => {
      const cb = await harness.hono.request(
        `${CALLBACK}?code=code-1&state=${encodeURIComponent(stateParam)}`,
      );
      expect(cb.status).toBe(302);
    });

    expect(harness.recorded).toHaveLength(1);
    expect(harness.grants).toEqual([]);
  });

  test("non-admin is refused when ownerGrants is disabled at connect time or mid-flight", async () => {
    const blockedPolicy = makeHarness({ ownerGrants: "none" });
    const res1 = await blockedPolicy.hono.request(
      "http://t/api/plugins/servers/notion/connect",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ agentIds: ["bot-alice"] }),
      },
    );
    expect(res1.status).toBe(403);
    expect(blockedPolicy.grants).toEqual([]);

    const midFlight = makeHarness({ ownerGrants: "any" });
    const started = await midFlight.hono.request(
      "http://t/api/plugins/servers/notion/connect",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ agentIds: ["bot-alice"] }),
      },
    );
    expect(started.status).toBe(200);
    const { authorizationUrl } = (await started.json()) as {
      authorizationUrl: string;
    };
    const stateParam =
      new URL(authorizationUrl).searchParams.get("state") ?? "";

    // Admin disables ownerGrants before callback returns.
    midFlight.setOwnerGrants("none");

    await withWillingVendor(async () => {
      const cb = await midFlight.hono.request(
        `${CALLBACK}?code=code-1&state=${encodeURIComponent(stateParam)}`,
      );
      expect(cb.status).toBe(302);
    });
    expect(midFlight.recorded).toHaveLength(1);
    expect(midFlight.grants).toEqual([]);
  });
});
