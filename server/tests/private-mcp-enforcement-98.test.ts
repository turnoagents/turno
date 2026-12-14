import { describe, expect, test } from "bun:test";
import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import type { AppVariables } from "../src/auth/guards";
import { sealConnectState } from "../src/plugins/oauth";
import { createPluginRoutes } from "../src/plugins/routes";
import {
  isPrivateCustomServer,
  privateServerHiddenFrom,
  privateServerHiddenFromBot,
  SERVER_NOT_FOUND_ERROR,
} from "../src/plugins/visibility";

const TEST_KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";

type ActorStub = {
  id: string;
  email: string;
  role: "admin" | "user";
};

type BotRecord = {
  id: string;
  ownerUserId: string | null;
  visibility: "public" | "private";
};

const PRIVATE_SERVER_ID = "custom-alice-priv";
const MISSING_SERVER_ID = "custom-does-not-exist";
const PRIVATE_TITLE = "Alice Private Workspace";

async function withWillingVendor<T>(run: () => Promise<T>): Promise<T> {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({ refresh_token: "sample-refresh-val", scope: "read" }),
      {
        status: 200,
        headers: { "content-type": "application/json" },
      },
    )) as unknown as typeof fetch;
  try {
    return await run();
  } finally {
    globalThis.fetch = realFetch;
  }
}

function makePluginApp(options: {
  actor: ActorStub;
  serverVisibility?: "private" | "public";
  serverOwner?: string;
  accountMode?: "personal" | "shared" | null;
  bots?: BotRecord[];
  tools?: { ref: string; read: boolean; destructive: boolean }[];
}) {
  let visibility: "private" | "public" = options.serverVisibility ?? "private";
  let accountMode: "personal" | "shared" | null =
    options.accountMode ?? "personal";
  const ownerUserId = options.serverOwner ?? "alice";
  const bots: BotRecord[] = options.bots ?? [
    { id: "bot-alice", ownerUserId: "alice", visibility: "private" },
    { id: "bot-bob", ownerUserId: "bob", visibility: "private" },
    { id: "bot-unowned", ownerUserId: null, visibility: "public" },
  ];
  const tools = options.tools ?? [
    { ref: `${PRIVATE_SERVER_ID}/read`, read: true, destructive: false },
  ];

  const mutations: string[] = [];
  const eligibleScopes: { id: string; isAdmin: boolean }[] = [];
  const granted: {
    kind: "admin" | "owner";
    agentId: string;
    refs: string[];
  }[] = [];

  const auth: MiddlewareHandler<{ Variables: AppVariables }> = async (
    context,
    next,
  ) => {
    context.set("actor", options.actor as never);
    await next();
  };

  const store = {
    brokerProvider: "composio" as const,
    listServers: async () => [
      {
        id: PRIVATE_SERVER_ID,
        title: PRIVATE_TITLE,
        url: "https://private.example.test/mcp",
        source: "custom",
        provenance: "custom",
        visibility,
        ownerUserId,
      },
    ],
    listSkills: async () => [],
    serverAddress: async (serverId: string) => {
      if (serverId !== PRIVATE_SERVER_ID && serverId !== "notion") {
        return undefined;
      }
      return {
        id: serverId,
        url:
          serverId === "notion"
            ? "https://mcp.notion.com/mcp"
            : "https://private.example.test/mcp",
        title: serverId === "notion" ? "Notion" : PRIVATE_TITLE,
        provenance: serverId === "notion" ? "first-party" : "custom",
        visibility,
        ownerUserId,
        accountMode,
        authScheme: null,
      };
    },
    authorizationAttemptFor: async () => null,
    remoteSignIn: async (serverId: string) => {
      if (serverId !== PRIVATE_SERVER_ID) return null;
      return {
        id: PRIVATE_SERVER_ID,
        title: PRIVATE_TITLE,
        url: "https://private.example.test/mcp",
        config: {
          authorizationServer: "https://auth.private.example.test",
          resource: "https://private.example.test/mcp",
          metadata: {
            issuer: "https://auth.private.example.test",
            authorization_endpoint:
              "https://auth.private.example.test/authorize",
            token_endpoint: "https://auth.private.example.test/token",
            response_types_supported: ["code"],
            code_challenge_methods_supported: ["S256"],
            authorization_response_iss_parameter_supported: false,
          },
        },
      };
    },
    ensureRemoteOAuthClient: async () => ({
      clientId: "remote-client-1",
      clientSecret: "",
    }),
    oauthClientFor: async () => ({
      clientId: "client-id-1",
      clientSecret: "",
    }),
    ensureOAuthClient: async () => ({
      clientId: "client-id-1",
      clientSecret: "",
    }),
    setOAuthClient: async () => {
      mutations.push("setOAuthClient");
    },
    setServerVisibility: async (input: {
      serverId: string;
      visibility: "private" | "public";
    }) => {
      mutations.push("setServerVisibility");
      visibility = input.visibility;
      return {
        id: input.serverId,
        visibility: input.visibility,
        ownerUserId: input.visibility === "private" ? ownerUserId : null,
        revokedCredentials: 0,
      };
    },
    removeServer: async () => {
      mutations.push("removeServer");
    },
    refreshTools: async () => {
      mutations.push("refreshTools");
      return { discovered: 1 };
    },
    setOwnerGrants: async () => {
      mutations.push("setOwnerGrants");
      return { ownerGrants: "any" as const };
    },
    disconnectUserConnection: async () => {
      mutations.push("disconnectUserConnection");
      return { disconnected: true };
    },
    accountRefFor: async () => ({
      ref: { holder: "person" as const, userId: options.actor.id },
    }),
    recordConnection: async () => {
      mutations.push("recordConnection");
    },
    discoverToolsOnConnect: async () => null,
    appTools: async () => tools,
    inspectApp: async () => ({
      access: {
        app: PRIVATE_SERVER_ID,
        displayName: PRIVATE_TITLE,
        ownerGrants: "any" as const,
      },
    }),
    agentGrantTarget: async (agentId: string) =>
      bots.find((b) => b.id === agentId) ?? null,
    eligibleGrantAgents: async (scope: { id: string; isAdmin: boolean }) => {
      eligibleScopes.push(scope);
      return bots
        .filter((b) => (scope.isAdmin ? true : b.ownerUserId === scope.id))
        .map((b) => b.id);
    },
    grantTools: async (
      _serverId: string,
      refs: string[],
      agentId: string,
      _by: string,
    ) => {
      mutations.push(`grant:${agentId}`);
      granted.push({ kind: "admin", agentId, refs });
      return { granted: refs.length };
    },
    grantOwnerApp: async (input: {
      app: string;
      refs: string[];
      agentId: string;
      by: string;
    }) => {
      mutations.push(`ownerGrant:${input.agentId}`);
      granted.push({
        kind: "owner",
        agentId: input.agentId,
        refs: input.refs,
      });
      return { granted: input.refs.length };
    },
    recordBrokeredConnection: async () => {
      mutations.push("recordBrokeredConnection");
    },
    disconnectBrokeredConnection: async () => {
      mutations.push("disconnectBrokeredConnection");
    },
  };

  const composio = {
    provider: "composio" as const,
    broker: {
      provider: "composio" as const,
      connectionFields: async () => [],
      connect: async () => ({
        redirectUrl: "https://vendor.example.test/auth",
      }),
      accounts: async () => [],
      grants: async () => [],
      disconnect: async () => {},
    },
  };

  const shared = {
    modes: {
      setAccountMode: async () => {
        mutations.push("setAccountMode");
        return { accountMode: "shared" as const, clearedApprovals: 0 };
      },
    },
    use: {},
  };

  const routes = createPluginRoutes(
    store as never,
    auth,
    async () => true,
    {
      publicUrl: "https://app.example.test",
      appUrl: "https://app.example.test",
      encryptionKey: TEST_KEY,
      personHasAccess: async () => true,
      personRole: async (userId: string) =>
        userId === "alice" || userId === "carol" ? "admin" : "user",
    },
    composio as never,
    shared as never,
  );

  const app = new Hono();
  app.route("/api/plugins", routes);

  return {
    app,
    mutations,
    eligibleScopes,
    granted,
    setVisibility: (next: "private" | "public") => {
      visibility = next;
    },
    setAccountMode: (next: "personal" | "shared" | null) => {
      accountMode = next;
    },
  };
}

describe("visibility helper (server/src/plugins/visibility.ts)", () => {
  test("distinguishes private servers from public and null-visibility servers", () => {
    expect(
      isPrivateCustomServer({
        provenance: "custom",
        visibility: "private",
        ownerUserId: "alice",
      }),
    ).toBe(true);
    expect(
      isPrivateCustomServer({
        provenance: "first-party",
        visibility: "private",
        ownerUserId: "admin",
      }),
    ).toBe(true);
    expect(
      isPrivateCustomServer({
        provenance: "custom",
        visibility: "public",
        ownerUserId: null,
      }),
    ).toBe(false);
    expect(
      isPrivateCustomServer({
        provenance: "curated",
        visibility: null,
        ownerUserId: null,
      }),
    ).toBe(false);
  });

  test("privateServerHiddenFrom allows only ownerUserId", () => {
    const server = {
      provenance: "custom",
      visibility: "private" as const,
      ownerUserId: "alice",
    };
    expect(privateServerHiddenFrom(server, "alice")).toBe(false);
    expect(privateServerHiddenFrom(server, "bob")).toBe(true);
    expect(privateServerHiddenFrom(server, "carol")).toBe(true);
    expect(privateServerHiddenFrom(server, null)).toBe(true);
  });

  test("privateServerHiddenFromBot allows only Bots owned by ownerUserId", () => {
    const server = {
      provenance: "custom",
      visibility: "private" as const,
      ownerUserId: "alice",
    };
    expect(privateServerHiddenFromBot(server, "alice")).toBe(false);
    expect(privateServerHiddenFromBot(server, "bob")).toBe(true);
    expect(privateServerHiddenFromBot(server, null)).toBe(true);
    expect(privateServerHiddenFromBot(server, undefined)).toBe(true);
  });
});

describe("P2 — all 18 /servers/:id/* routes hide another user's private custom server identically to a nonexistent ID", () => {
  const routeCases: {
    label: string;
    method: string;
    suffix: string;
    body?: Record<string, unknown>;
  }[] = [
    { label: "POST /connect", method: "POST", suffix: "/connect", body: {} },
    { label: "GET /grants", method: "GET", suffix: "/grants" },
    {
      label: "POST /connection/confirm",
      method: "POST",
      suffix: "/connection/confirm",
      body: {},
    },
    {
      label: "POST /connection/recheck",
      method: "POST",
      suffix: "/connection/recheck",
      body: {},
    },
    { label: "DELETE /connection", method: "DELETE", suffix: "/connection" },
    {
      label: "DELETE /oauth-connection",
      method: "DELETE",
      suffix: "/oauth-connection",
    },
    {
      label: "GET /connection/siblings",
      method: "GET",
      suffix: "/connection/siblings",
    },
    { label: "GET /accounts", method: "GET", suffix: "/accounts" },
    {
      label: "POST /accounts/:accountId/default",
      method: "POST",
      suffix: "/accounts/acc-1/default",
    },
    {
      label: "DELETE /accounts/:accountId",
      method: "DELETE",
      suffix: "/accounts/acc-1",
    },
    {
      label: "POST /authorize",
      method: "POST",
      suffix: "/authorize",
      body: {},
    },
    { label: "DELETE /authorize", method: "DELETE", suffix: "/authorize" },
    {
      label: "PUT /owner-grants",
      method: "PUT",
      suffix: "/owner-grants",
      body: { ownerGrants: "any" },
    },
    {
      label: "POST /oauth-client",
      method: "POST",
      suffix: "/oauth-client",
      body: { clientId: "cid-1", clientSecret: "cval-1" },
    },
    {
      label: "PUT /visibility",
      method: "PUT",
      suffix: "/visibility",
      body: { visibility: "public" },
    },
    { label: "DELETE /servers/:id", method: "DELETE", suffix: "" },
    {
      label: "PUT /account-mode",
      method: "PUT",
      suffix: "/account-mode",
      body: { accountMode: "shared" },
    },
    { label: "POST /refresh", method: "POST", suffix: "/refresh" },
  ];

  for (const caller of [
    {
      name: "member (bob)",
      actor: { id: "bob", email: "bob@openbot.test", role: "user" as const },
    },
    {
      name: "admin (carol)",
      actor: {
        id: "carol",
        email: "carol@openbot.test",
        role: "admin" as const,
      },
    },
  ]) {
    test(`all 18 routes return identical status + body for private server vs nonexistent ID as ${caller.name}`, async () => {
      const { app, mutations } = makePluginApp({ actor: caller.actor });

      for (const route of routeCases) {
        const init: RequestInit = {
          method: route.method,
          ...(route.body !== undefined
            ? {
                headers: { "content-type": "application/json" },
                body: JSON.stringify(route.body),
              }
            : {}),
        };

        const privRes = await app.request(
          `http://t/api/plugins/servers/${PRIVATE_SERVER_ID}${route.suffix}`,
          init,
        );
        const missRes = await app.request(
          `http://t/api/plugins/servers/${MISSING_SERVER_ID}${route.suffix}`,
          init,
        );

        const privText = await privRes.text();
        const missText = await missRes.text();

        expect({
          route: route.label,
          status: privRes.status,
          body: privText,
        }).toEqual({
          route: route.label,
          status: missRes.status,
          body: missText,
        });
        expect(privText).not.toContain(PRIVATE_TITLE);
        expect(privText).not.toContain("private.example.test");
      }

      expect(mutations).toEqual([]);
    });
  }

  test("owner (alice) can still manage her own private custom server", async () => {
    const memberOwner = makePluginApp({
      actor: { id: "alice", email: "alice@openbot.test", role: "user" },
    });
    const delRes = await memberOwner.app.request(
      `http://t/api/plugins/servers/${PRIVATE_SERVER_ID}`,
      { method: "DELETE" },
    );
    expect(delRes.status).toBe(200);
    expect(memberOwner.mutations).toContain("removeServer");

    const adminOwner = makePluginApp({
      actor: { id: "alice", email: "alice@openbot.test", role: "admin" },
    });
    const visRes = await adminOwner.app.request(
      `http://t/api/plugins/servers/${PRIVATE_SERVER_ID}/visibility`,
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ visibility: "public" }),
      },
    );
    expect(visRes.status).toBe(200);
    expect(adminOwner.mutations).toContain("setServerVisibility");

    const refreshRes = await adminOwner.app.request(
      `http://t/api/plugins/servers/${PRIVATE_SERVER_ID}/refresh`,
      { method: "POST" },
    );
    expect(refreshRes.status).toBe(200);
    expect(adminOwner.mutations).toContain("refreshTools");
  });
});

describe("Task 97 + Sentinel 97 addendum — private server, destructive tools, and shared mid-flight guards", () => {
  test("admin owner calling POST /connect with explicit other-owner or unowned Bot is refused with 403", async () => {
    const { app } = makePluginApp({
      actor: { id: "alice", email: "alice@openbot.test", role: "admin" },
    });

    const bobRes = await app.request(
      `http://t/api/plugins/servers/${PRIVATE_SERVER_ID}/connect`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ agentIds: ["bot-bob"] }),
      },
    );
    expect(bobRes.status).toBe(403);

    const unownedRes = await app.request(
      `http://t/api/plugins/servers/${PRIVATE_SERVER_ID}/connect`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ agentIds: ["bot-unowned"] }),
      },
    );
    expect(unownedRes.status).toBe(403);
  });

  test("admin owner calling POST /connect with agentIds='all' scopes eligibleGrantAgents to owner's own Bots only", async () => {
    const { app, eligibleScopes } = makePluginApp({
      actor: { id: "alice", email: "alice@openbot.test", role: "admin" },
    });

    const res = await app.request(
      `http://t/api/plugins/servers/${PRIVATE_SERVER_ID}/connect`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ agentIds: "all" }),
      },
    );
    expect(res.status).toBe(200);
    expect(eligibleScopes).toEqual([{ id: "alice", isAdmin: false }]);
  });

  test("another admin calling POST /connect on a private custom server gets 404 SERVER_NOT_FOUND_ERROR", async () => {
    const { app } = makePluginApp({
      actor: { id: "carol", email: "carol@openbot.test", role: "admin" },
    });

    const res = await app.request(
      `http://t/api/plugins/servers/${PRIVATE_SERVER_ID}/connect`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ agentIds: "all" }),
      },
    );
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: SERVER_NOT_FOUND_ERROR });
  });

  test("OAuth callback filters out other-owner and unowned Bots if server became private mid-flight", async () => {
    const { app, granted } = makePluginApp({
      actor: { id: "alice", email: "alice@openbot.test", role: "admin" },
      serverVisibility: "private",
    });

    const state = await sealConnectState(
      {
        userId: "alice",
        serverId: "notion",
        verifier: "verifier-1234567890",
        grantAgents: ["bot-alice", "bot-bob", "bot-unowned"],
      },
      TEST_KEY,
    );

    const res = await withWillingVendor(() =>
      app.request(
        `http://t/api/plugins/oauth/callback?code=auth-code-1&state=${encodeURIComponent(state)}`,
      ),
    );
    expect(res.status).toBe(302);
    expect(granted.map((g) => g.agentId)).toEqual(["bot-alice"]);
  });

  test("OAuth callback grants zero Bots if a non-owner admin completes a flow for a server that became private", async () => {
    const { app, granted } = makePluginApp({
      actor: { id: "carol", email: "carol@openbot.test", role: "admin" },
      serverVisibility: "private",
    });

    const state = await sealConnectState(
      {
        userId: "carol",
        serverId: "notion",
        verifier: "verifier-1234567890",
        grantAgents: ["bot-alice", "bot-bob", "bot-unowned"],
      },
      TEST_KEY,
    );

    const res = await withWillingVendor(() =>
      app.request(
        `http://t/api/plugins/oauth/callback?code=auth-code-2&state=${encodeURIComponent(state)}`,
      ),
    );
    expect(res.status).toBe(302);
    expect(granted).toEqual([]);
  });

  test("OAuth callback excludes tools marked destructive even when classified as read (Sentinel 97 P2)", async () => {
    const { app, granted } = makePluginApp({
      actor: { id: "alice", email: "alice@openbot.test", role: "admin" },
      serverVisibility: "private",
      tools: [
        {
          ref: "notion/safe-read",
          read: true,
          destructive: false,
        },
        {
          ref: "notion/destructive-read",
          read: true,
          destructive: true,
        },
      ],
    });

    const state = await sealConnectState(
      {
        userId: "alice",
        serverId: "notion",
        verifier: "verifier-1234567890",
        grantAgents: ["bot-alice"],
      },
      TEST_KEY,
    );

    const res = await withWillingVendor(() =>
      app.request(
        `http://t/api/plugins/oauth/callback?code=auth-code-3&state=${encodeURIComponent(state)}`,
      ),
    );
    expect(res.status).toBe(302);
    expect(granted).toEqual([
      {
        kind: "admin",
        agentId: "bot-alice",
        refs: ["notion/safe-read"],
      },
    ]);
  });

  test("OAuth callback refuses grants if server became shared mid-flight (Sentinel 97 P3)", async () => {
    const { app, granted } = makePluginApp({
      actor: { id: "alice", email: "alice@openbot.test", role: "admin" },
      serverVisibility: "public",
      accountMode: "shared",
    });

    const state = await sealConnectState(
      {
        userId: "alice",
        serverId: "notion",
        verifier: "verifier-1234567890",
        grantAgents: ["bot-alice"],
      },
      TEST_KEY,
    );

    const res = await withWillingVendor(() =>
      app.request(
        `http://t/api/plugins/oauth/callback?code=auth-code-4&state=${encodeURIComponent(state)}`,
      ),
    );
    expect(res.status).toBe(302);
    expect(granted).toEqual([]);
  });
});
