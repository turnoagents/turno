import { afterEach, describe, expect, test } from "bun:test";
import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import type { AppVariables } from "../src/auth/guards";
import { currentEdition, setEdition } from "../src/edition";
import { githubDeviceRoutes } from "../src/identity/github-device-routes";
import {
  builtinGoogleOAuthClient,
  combinedGoogleScopes,
  partitionGoogleGrantedApps,
} from "../src/plugins/google-builtin";
import { sealConnectState } from "../src/plugins/oauth";
import { createPluginRoutes } from "../src/plugins/routes";

const KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const CALLBACK = "http://t/api/plugins/oauth/callback";
const FAILED = "https://app.example/connections?connected=failed";
const EXPECTED_TURNO_GOOGLE_CLIENT_ID =
  "1061881132196-fbhpj2h530qckjib31ug2uknh66tk0hb.apps.googleusercontent.com";

function signedIn(
  role: "admin" | "user" = "user",
): MiddlewareHandler<{ Variables: AppVariables }> {
  return async (context, next) => {
    context.set("actor", {
      id: "user-1",
      email: "ceo@example.com",
      role,
    } as never);
    await next();
  };
}

type RecordedConnection = {
  serverId: string;
  userId: string;
  refreshToken: string;
  scope: string;
  accountEmail?: string | null;
};

function makeFakeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(
    JSON.stringify({ alg: "none", typ: "JWT" }),
  ).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${header}.${body}.sig`;
}

function buildApp(options: {
  role?: "admin" | "user";
  storedClients?: Record<string, { clientId: string; clientSecret: string }>;
  recorded: RecordedConnection[];
  connections?: Array<{
    serverId: string;
    connectedAt: string;
    scope: string;
    revoked?: boolean;
    accountEmail?: string | null;
  }>;
  grants?: Array<{ serverId: string; agentId: string }>;
}) {
  const addedServers = new Set<string>(
    Object.keys(options.storedClients ?? {}),
  );
  const grants = options.grants ?? [];
  const store = {
    brokerProvider: "composio" as const,
    serverAddress: async (serverId: string) =>
      addedServers.has(serverId)
        ? {
            id: serverId,
            title: serverId,
            url: `https://example.test/${serverId}`,
            accountMode: "personal" as const,
            authScheme: null,
            ownerUserId: null,
            visibility: "shared" as const,
          }
        : undefined,
    addServer: async ({ key }: { key: string; by: string }) => {
      addedServers.add(key);
    },
    oauthClientFor: async (serverId: string) => {
      const configured = options.storedClients?.[serverId];
      if (configured) return configured;
      return builtinGoogleOAuthClient(serverId);
    },
    ensureOAuthClient: async () => null,
    recordConnection: async (connection: RecordedConnection) => {
      options.recorded.push(connection);
      if (options.connections) {
        const existing = options.connections.find(
          (row) => row.serverId === connection.serverId,
        );
        if (existing) {
          existing.revoked = false;
          existing.scope = connection.scope;
          existing.accountEmail = connection.accountEmail ?? null;
        } else {
          options.connections.push({
            serverId: connection.serverId,
            connectedAt: "2026-12-12T10:00:00Z",
            scope: connection.scope,
            revoked: false,
            accountEmail: connection.accountEmail ?? null,
          });
        }
      }
    },
    connectionsFor: async () => options.connections ?? [],
    brokeredConnectionsFor: async () => [],
    sharedConnections: async () => [],
    discoverToolsOnConnect: async () => null,
    grantReadOnlyToolsToAgents: async (input: {
      serverId: string;
      agentIds: string[];
    }) => {
      for (const agentId of input.agentIds) {
        if (
          !grants.some(
            (g) => g.serverId === input.serverId && g.agentId === agentId,
          )
        ) {
          grants.push({ serverId: input.serverId, agentId });
        }
      }
      return { grantedAgents: input.agentIds.length };
    },
  };

  const routes = createPluginRoutes(
    store as never,
    signedIn(options.role),
    async () => true,
    {
      publicUrl: "https://openbot.example",
      appUrl: "https://app.example",
      encryptionKey: KEY,
      personHasAccess: async () => true,
    },
  );
  return new Hono().route("/api/plugins", routes);
}

const editionBefore = currentEdition();
afterEach(() => {
  setEdition(editionBefore);
});

describe("Google one-click OAuth (#809)", () => {
  test("1. personal edition without configured client uses Turno built-in client and combined scopes", async () => {
    setEdition("personal");
    const recorded: RecordedConnection[] = [];
    const hono = buildApp({ recorded });

    const response = await hono.request(
      "http://t/api/plugins/servers/gmail-mcp/connect",
      { method: "POST" },
    );
    expect(response.status).toBe(200);
    const { authorizationUrl } = (await response.json()) as {
      authorizationUrl: string;
    };
    const url = new URL(authorizationUrl);
    expect(url.searchParams.get("client_id")).toBe(
      EXPECTED_TURNO_GOOGLE_CLIENT_ID,
    );
    expect(url.searchParams.get("include_granted_scopes")).toBe("true");
    const scopes = (url.searchParams.get("scope") ?? "").split(/\s+/);
    expect(scopes).toContain("https://www.googleapis.com/auth/gmail.readonly");
    expect(scopes).toContain(
      "https://www.googleapis.com/auth/calendar.readonly",
    );
    expect(scopes).toContain("https://www.googleapis.com/auth/drive.readonly");
    expect(scopes).toContain("openid");
    expect(scopes).toContain("https://www.googleapis.com/auth/userinfo.email");
  });

  test("2. team edition with configured client uses the admin's client", async () => {
    setEdition("team");
    const recorded: RecordedConnection[] = [];
    const hono = buildApp({
      role: "admin",
      recorded,
      storedClients: {
        "gmail-mcp": {
          clientId: "team-google-client-id",
          clientSecret: "team-google-secret",
        },
      },
    });

    const response = await hono.request(
      "http://t/api/plugins/servers/gmail-mcp/connect",
      { method: "POST" },
    );
    expect(response.status).toBe(200);
    const { authorizationUrl } = (await response.json()) as {
      authorizationUrl: string;
    };
    const url = new URL(authorizationUrl);
    expect(url.searchParams.get("client_id")).toBe("team-google-client-id");
  });

  test("3. team edition without client returns 409 oauth_client_missing and never falls back to Turno's client", async () => {
    setEdition("team");
    const recorded: RecordedConnection[] = [];
    const hono = buildApp({ role: "user", recorded });

    const response = await hono.request(
      "http://t/api/plugins/servers/gmail-mcp/connect",
      { method: "POST" },
    );
    expect(response.status).toBe(409);
    const body = (await response.json()) as {
      error: string;
      canConfigure: boolean;
    };
    expect(body).toEqual({
      error: "oauth_client_missing",
      canConfigure: false,
    });
    expect(builtinGoogleOAuthClient("gmail-mcp")).toBeNull();
  });

  test("4. partial scope grant connects only granted apps with accountEmail and reports denied apps", async () => {
    setEdition("personal");
    const recorded: RecordedConnection[] = [];
    const hono = buildApp({ recorded });

    const started = await hono.request(
      "http://t/api/plugins/servers/gmail-mcp/connect",
      { method: "POST" },
    );
    const { authorizationUrl } = (await started.json()) as {
      authorizationUrl: string;
    };
    const state = new URL(authorizationUrl).searchParams.get("state") ?? "";

    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          refresh_token: "mock-refresh-partial",
          scope:
            "openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/calendar.readonly",
          id_token: makeFakeJwt({ email: "ceo@example.com" }),
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as unknown as typeof fetch;

    try {
      const response = await hono.request(
        `${CALLBACK}?code=code-1&state=${encodeURIComponent(state)}`,
      );
      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toBe(
        "https://app.example/connections/gmail-mcp?deniedScopes=google-drive",
      );
    } finally {
      globalThis.fetch = realFetch;
    }

    expect(recorded.map((row) => row.serverId)).toEqual([
      "gmail-mcp",
      "google-calendar",
    ]);
    expect(recorded[0]?.accountEmail).toBe("ceo@example.com");
    expect(recorded[1]?.accountEmail).toBe("ceo@example.com");
  });

  test("5. tampered state on callback is refused and writes nothing", async () => {
    setEdition("personal");
    const recorded: RecordedConnection[] = [];
    const hono = buildApp({ recorded });

    const sealed = await sealConnectState(
      { userId: "user-1", serverId: "gmail-mcp", verifier: "verifier-1" },
      KEY,
    );
    const mid = Math.floor(sealed.length / 2);
    const tampered = `${sealed.slice(0, mid)}${sealed[mid] === "A" ? "B" : "A"}${sealed.slice(mid + 1)}`;

    const response = await hono.request(
      `${CALLBACK}?code=code-1&state=${encodeURIComponent(tampered)}`,
    );
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(FAILED);
    expect(recorded).toEqual([]);
  });

  test("6. expired token marks connection needs-reconnect (revoked) and reconnecting preserves agent grants", async () => {
    setEdition("personal");
    const recorded: RecordedConnection[] = [];
    const connections = [
      {
        serverId: "gmail-mcp",
        connectedAt: "2026-12-10T10:00:00Z",
        scope: "https://www.googleapis.com/auth/gmail.readonly",
        revoked: true,
        accountEmail: "ceo@example.com",
      },
    ];
    const grants = [{ serverId: "gmail-mcp", agentId: "bot-alpha" }];
    const hono = buildApp({ recorded, connections, grants });

    // Before reconnect, /connections surfaces revoked: true (needs-reconnect).
    const before = await hono.request("http://t/api/plugins/connections");
    expect(before.status).toBe(200);
    const beforeBody = (await before.json()) as {
      connections: Array<{ serverId: string; revoked?: boolean }>;
    };
    expect(
      beforeBody.connections.find((c) => c.serverId === "gmail-mcp")?.revoked,
    ).toBe(true);

    // Reconnect starts cleanly and writes fresh token without dropping existing agent grants.
    const started = await hono.request(
      "http://t/api/plugins/servers/gmail-mcp/connect",
      { method: "POST" },
    );
    const { authorizationUrl } = (await started.json()) as {
      authorizationUrl: string;
    };
    const state = new URL(authorizationUrl).searchParams.get("state") ?? "";

    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          refresh_token: "mock-refresh-renewed",
          scope:
            "openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/calendar.readonly https://www.googleapis.com/auth/drive.readonly",
          id_token: makeFakeJwt({ email: "ceo@example.com" }),
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as unknown as typeof fetch;

    try {
      const cb = await hono.request(
        `${CALLBACK}?code=code-2&state=${encodeURIComponent(state)}`,
      );
      expect(cb.status).toBe(302);
    } finally {
      globalThis.fetch = realFetch;
    }

    const after = await hono.request("http://t/api/plugins/connections");
    const afterBody = (await after.json()) as {
      connections: Array<{ serverId: string; revoked?: boolean }>;
    };
    expect(
      afterBody.connections.find((c) => c.serverId === "gmail-mcp")?.revoked,
    ).toBe(false);
    // Existing agent grants are untouched.
    expect(grants).toEqual([{ serverId: "gmail-mcp", agentId: "bot-alpha" }]);
  });
});

describe("Google bundle stays in the personal edition (#809)", () => {
  test("team edition asks for and records only the app being connected", () => {
    setEdition("team");
    expect(combinedGoogleScopes("google-drive")).toEqual([
      "https://www.googleapis.com/auth/drive.readonly",
      "openid",
      "https://www.googleapis.com/auth/userinfo.email",
    ]);
    const all =
      "https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/calendar.readonly openid";
    expect(partitionGoogleGrantedApps("google-drive", all).granted).toEqual([
      "google-drive",
    ]);
    setEdition("personal");
    expect(
      partitionGoogleGrantedApps("google-drive", all).granted.sort(),
    ).toEqual(["gmail-mcp", "google-calendar", "google-drive"]);
  });
});

describe("GitHub device flow (#809)", () => {
  test("7. starts device flow, polls pending and slow_down, and completes connection", async () => {
    let pollAttempt = 0;
    const storedCredentials: Array<{ name: string }> = [];
    const linked: Array<{
      userId: string;
      provider: string;
      handle: string | null;
    }> = [];

    const mockFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/login/device/code")) {
        return new Response(
          JSON.stringify({
            device_code: "mock-device-code",
            user_code: "ABCD-1234",
            verification_uri: "https://github.com/login/device",
            expires_in: 900,
            interval: 5,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith("/login/oauth/access_token")) {
        pollAttempt += 1;
        if (pollAttempt === 1) {
          return new Response(
            JSON.stringify({ error: "authorization_pending" }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (pollAttempt === 2) {
          return new Response(
            JSON.stringify({ error: "slow_down", interval: 10 }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({
            access_token: "mock-access-token",
            refresh_token: "mock-refresh-token",
            expires_in: 28_800,
            refresh_token_expires_in: 15_897_600,
            token_type: "bearer",
            scope: "",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith("/user")) {
        return new Response(
          JSON.stringify({
            id: 42,
            login: "ceo-dev",
            name: "CEO Dev",
            email: "ceo@example.com",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;

    const routes = githubDeviceRoutes({
      clientId: "mock-github-client",
      encryptionKey: KEY,
      credentials: {
        create: async (input) => {
          storedCredentials.push({ name: input.name });
          return {
            id: `cred-${storedCredentials.length}`,
            name: input.name,
            scope: input.scope,
            ownerId: input.ownerId ?? null,
            provider: input.provider ?? null,
            createdAt: new Date(),
            updatedAt: new Date(),
            revokedAt: null,
          } as never;
        },
        revoke: async () => undefined,
      },
      identity: {
        linkVerified: async (input) => {
          linked.push({
            userId: input.userId,
            provider: input.provider,
            handle: input.handle ?? null,
          });
          return {
            id: "link-1",
            userId: input.userId,
            provider: input.provider,
            subject: input.subject,
            handle: input.handle ?? null,
            status: "active",
            linkedAt: new Date(),
            updatedAt: new Date(),
          } as never;
        },
      },
      fetchImpl: mockFetch,
    });

    const app = new Hono<{ Variables: AppVariables }>();
    app.use("/api/identity/github/device", signedIn("user"));
    app.use("/api/identity/github/device/*", signedIn("user"));
    app.route("/api/identity/github/device", routes);

    const startRes = await app.request("http://t/api/identity/github/device", {
      method: "POST",
    });
    expect(startRes.status).toBe(200);
    const { device } = (await startRes.json()) as {
      device: { userCode: string; verificationUri: string; flowId: string };
    };
    expect(device.userCode).toBe("ABCD-1234");
    expect(device.verificationUri).toBe("https://github.com/login/device");

    const poll1 = await app.request(
      `http://t/api/identity/github/device/${encodeURIComponent(device.flowId)}`,
    );
    expect(poll1.status).toBe(200);
    expect(await poll1.json()).toEqual({ status: "pending" });

    const poll2 = await app.request(
      `http://t/api/identity/github/device/${encodeURIComponent(device.flowId)}`,
    );
    expect(poll2.status).toBe(200);
    expect(await poll2.json()).toEqual({ status: "slow_down" });

    const poll3 = await app.request(
      `http://t/api/identity/github/device/${encodeURIComponent(device.flowId)}`,
    );
    expect(poll3.status).toBe(200);
    expect(await poll3.json()).toEqual({
      status: "connected",
      login: "ceo-dev",
    });
    expect(linked.length).toBe(1);
    expect(linked[0]?.provider).toBe("github");
    expect(storedCredentials.length).toBeGreaterThanOrEqual(1);
  });
});
