import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import type { AppVariables } from "../src/auth/guards";
import type { ServerRecord } from "../src/plugins/plugin-store/model";
import { mountServerRoutes } from "../src/plugins/route-groups/servers";
import type { PluginStore } from "../src/plugins/store";

/**
 * Ataques da Sentinel à entrega 95, item 3 (#3258): a visibilidade "Só eu" de um servidor MCP
 * adicionado por URL precisa valer na API, não só na lista.
 *
 * Cada teste abaixo chama a rota como outra pessoa e espera a mesma resposta de "não existe" que um
 * id inventado recebe. Um teste que falha aqui é a prova do achado; o nome diz o esperado.
 */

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
  const calls = {
    visibility: [] as unknown[],
    removed: [] as string[],
  };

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
    addCustomServer: async () => {
      throw new Error("not used in these attacks");
    },
    setServerVisibility: async (input: unknown) => {
      calls.visibility.push(input);
      return servers[0];
    },
    removeServer: async (serverId: string) => {
      calls.removed.push(serverId);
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

  return { routes, calls };
}

const alicePrivate = makeServer({
  id: "alice-private",
  title: "Alice private",
  ownerUserId: "user-alice",
  visibility: "private",
});
const teamShared = makeServer({
  id: "team-shared",
  title: "Team shared",
  ownerUserId: null,
  visibility: "public",
});

describe("Sentinel 95: 'Só eu' vale na API (#3258)", () => {
  test("um membro não troca a visibilidade do 'Só eu' de outra pessoa (404, sem escrita)", async () => {
    const app = buildApp(
      { id: "user-bob", role: "member", email: "bob@example.com" },
      [alicePrivate],
    );

    const response = await app.routes.request(
      "/servers/alice-private/visibility",
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ visibility: "private" }),
      },
    );

    expect(response.status).toBe(404);
    expect(app.calls.visibility).toEqual([]);
  });

  test("nem um admin troca a visibilidade do 'Só eu' de outra pessoa (404, sem escrita)", async () => {
    const app = buildApp(
      { id: "user-admin", role: "admin", email: "admin@example.com" },
      [alicePrivate],
    );

    const response = await app.routes.request(
      "/servers/alice-private/visibility",
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ visibility: "public" }),
      },
    );

    expect(response.status).toBe(404);
    expect(app.calls.visibility).toEqual([]);
  });

  test("um membro não rebaixa nem exclui um 'Todos' (403)", async () => {
    const app = buildApp(
      { id: "user-bob", role: "member", email: "bob@example.com" },
      [teamShared],
    );

    const put = await app.routes.request("/servers/team-shared/visibility", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ visibility: "private" }),
    });
    expect(put.status).toBe(403);

    const del = await app.routes.request("/servers/team-shared", {
      method: "DELETE",
    });
    expect(del.status).toBe(403);
    expect(app.calls.removed).toEqual([]);
  });

  test("um membro não apaga o 'Só eu' de outra pessoa nem trocando o id (404)", async () => {
    const app = buildApp(
      { id: "user-bob", role: "member", email: "bob@example.com" },
      [
        alicePrivate,
        makeServer({
          id: "bob-private",
          title: "Bob private",
          ownerUserId: "user-bob",
          visibility: "private",
        }),
      ],
    );

    const response = await app.routes.request("/servers/alice-private", {
      method: "DELETE",
    });
    expect(response.status).toBe(404);
    expect(app.calls.removed).toEqual([]);

    // O id trocado no corpo não muda a rota: a rota lê só o parâmetro.
    const swapped = await app.routes.request(
      "/servers/bob-private/visibility",
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          id: "alice-private",
          serverId: "alice-private",
          visibility: "public",
        }),
      },
    );
    // Continua sendo "o próprio servidor", e virar "Todos" é do admin.
    expect(swapped.status).toBe(403);
    expect(app.calls.visibility).toEqual([]);
  });

  test("um membro não cria 'Todos' nem com visibilidade em caixa diferente (403/400)", async () => {
    const app = buildApp(
      { id: "user-bob", role: "member", email: "bob@example.com" },
      [],
    );

    for (const visibility of ["public", "Public", "PUBLIC"]) {
      const response = await app.routes.request("/servers/by-url", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          title: "Team Tool",
          url: "https://mcp.example.com/mcp",
          visibility,
        }),
      });
      expect(response.status).toBe(visibility === "public" ? 403 : 400);
    }
  });
});
