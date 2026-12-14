import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import type { AppVariables } from "../src/auth/guards";
import type { ServerRecord } from "../src/plugins/plugin-store/model";
import { mountServerRoutes } from "../src/plugins/route-groups/servers";
import type { PluginStore } from "../src/plugins/store";

function makeServer(overrides: Partial<ServerRecord> = {}): ServerRecord {
  return {
    id: "custom-a",
    title: "Custom A",
    logo: null,
    vendor: "custom.example.com",
    url: "https://custom.example.com/mcp",
    summary: "",
    docsUrl: "",
    provenance: "custom",
    visibility: "private",
    ownerUserId: "user-alice",
    hasCredential: false,
    toolsRefreshedAt: null,
    lastError: null,
    skippedTools: [],
    addedBy: "alice@example.com",
    dynamicClient: false,
    signIn: false,
    authScheme: null,
    accountMode: null,
    entraScope: null,
    sharedVendorConnected: false,
    sharedOnly: false,
    ownCredential: false,
    ownerGrants: "admin",
    ownerGrantsChosen: null,
    tools: [],
    withdrawn: [],
    ...overrides,
  };
}

function buildApp(
  actor: { id: string; role: "admin" | "member"; email: string },
  initialServers: ServerRecord[],
) {
  const servers = [...initialServers];
  let removedId: string | null = null;
  let visibilityCall: {
    serverId: string;
    visibility: "private" | "public";
    ownerUserId: string | null;
  } | null = null;

  const store = {
    listServers: async (opts?: { viewerId?: string }) => {
      if (opts?.viewerId !== undefined) {
        return servers.filter(
          (row) =>
            row.visibility !== "private" || row.ownerUserId === opts.viewerId,
        );
      }
      return [...servers];
    },
    listSkills: async () => [],
    addCustomServer: async (input: {
      id: string;
      title: string;
      url: string;
      visibility?: "private" | "public";
      ownerUserId?: string | null;
      by: string;
    }) => {
      const created = makeServer({
        id: input.id,
        title: input.title,
        url: input.url,
        visibility: input.visibility ?? "public",
        ownerUserId:
          input.visibility === "private" ? (input.ownerUserId ?? null) : null,
        addedBy: input.by,
      });
      servers.push(created);
      return created;
    },
    setServerVisibility: async (input: {
      serverId: string;
      visibility: "private" | "public";
      ownerUserId: string | null;
      by: string;
    }) => {
      visibilityCall = {
        serverId: input.serverId,
        visibility: input.visibility,
        ownerUserId: input.ownerUserId,
      };
      const found = servers.find((row) => row.id === input.serverId);
      if (!found) throw new Error("not found");
      found.visibility = input.visibility;
      found.ownerUserId =
        input.visibility === "private" ? input.ownerUserId : null;
      return found;
    },
    removeServer: async (serverId: string) => {
      removedId = serverId;
      const idx = servers.findIndex((row) => row.id === serverId);
      if (idx >= 0) servers.splice(idx, 1);
    },
    serverAddress: async () => null,
  } as unknown as PluginStore;

  const routes = new Hono<{ Variables: AppVariables }>();
  const requireUser = async (
    context: { set: (k: string, v: unknown) => void },
    next: () => Promise<void>,
  ) => {
    context.set("actor", {
      id: actor.id,
      role: actor.role,
      email: actor.email,
      displayName: actor.email,
      source: "session",
    });
    await next();
  };

  mountServerRoutes({
    routes,
    store,
    requireUser: requireUser as never,
    activeProvider: "composio",
    activeVendor: "Composio",
    appOfUrl: () => null,
    actorEmail: () => actor.email,
    skillActor: () => ({ id: actor.id, admin: actor.role === "admin" }),
  });

  return {
    routes,
    getRemovedId: () => removedId,
    getVisibilityCall: () => visibilityCall,
  };
}

describe("custom MCP server visibility (#3258)", () => {
  test("non-admin POST /servers/by-url with visibility=public is refused with 403", async () => {
    const { routes } = buildApp(
      { id: "user-bob", role: "member", email: "bob@example.com" },
      [],
    );

    const response = await routes.request("/servers/by-url", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: "Team Tool",
        url: "https://mcp.example.com/mcp",
        visibility: "public",
      }),
    });

    expect(response.status).toBe(403);
    const body = (await response.json()) as { error: string };
    expect(body.error).toContain("admin");
  });

  test("non-admin PUT /servers/:id/visibility to public is refused with 403", async () => {
    const { routes } = buildApp(
      { id: "user-alice", role: "member", email: "alice@example.com" },
      [
        makeServer({
          id: "my-mcp",
          ownerUserId: "user-alice",
          visibility: "private",
        }),
      ],
    );

    const response = await routes.request("/servers/my-mcp/visibility", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ visibility: "public" }),
    });

    expect(response.status).toBe(403);
  });

  test("private server is hidden in GET / from other users including admins", async () => {
    const privateSrv = makeServer({
      id: "alice-private",
      ownerUserId: "user-alice",
      visibility: "private",
    });
    const publicSrv = makeServer({
      id: "team-shared",
      ownerUserId: null,
      visibility: "public",
    });

    const adminApp = buildApp(
      { id: "user-admin", role: "admin", email: "admin@example.com" },
      [privateSrv, publicSrv],
    );
    const adminRes = await adminApp.routes.request("/");
    expect(adminRes.status).toBe(200);
    const adminBody = (await adminRes.json()) as { servers: ServerRecord[] };
    expect(adminBody.servers.map((s) => s.id)).toEqual(["team-shared"]);

    const aliceApp = buildApp(
      { id: "user-alice", role: "member", email: "alice@example.com" },
      [privateSrv, publicSrv],
    );
    const aliceRes = await aliceApp.routes.request("/");
    expect(aliceRes.status).toBe(200);
    const aliceBody = (await aliceRes.json()) as { servers: ServerRecord[] };
    expect(aliceBody.servers.map((s) => s.id)).toEqual([
      "alice-private",
      "team-shared",
    ]);
  });

  test("private server cannot be deleted by another user (even admin), but owner can delete it", async () => {
    const privateSrv = makeServer({
      id: "alice-private",
      ownerUserId: "user-alice",
      visibility: "private",
    });

    const adminApp = buildApp(
      { id: "user-admin", role: "admin", email: "admin@example.com" },
      [privateSrv],
    );
    const adminDel = await adminApp.routes.request("/servers/alice-private", {
      method: "DELETE",
    });
    expect(adminDel.status).toBe(404);
    expect(adminApp.getRemovedId()).toBeNull();

    const aliceApp = buildApp(
      { id: "user-alice", role: "member", email: "alice@example.com" },
      [privateSrv],
    );
    const aliceDel = await aliceApp.routes.request("/servers/alice-private", {
      method: "DELETE",
    });
    expect(aliceDel.status).toBe(200);
    expect(aliceApp.getRemovedId()).toBe("alice-private");
  });

  test("admin can switch a public custom server to private via PUT /servers/:id/visibility", async () => {
    const publicSrv = makeServer({
      id: "team-shared",
      ownerUserId: null,
      visibility: "public",
    });
    const adminApp = buildApp(
      { id: "user-admin", role: "admin", email: "admin@example.com" },
      [publicSrv],
    );

    const response = await adminApp.routes.request(
      "/servers/team-shared/visibility",
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ visibility: "private" }),
      },
    );

    expect(response.status).toBe(200);
    expect(adminApp.getVisibilityCall()).toEqual({
      serverId: "team-shared",
      visibility: "private",
      ownerUserId: "user-admin",
    });
  });
});
