import { expect, test } from "bun:test";
import { chromium, type Page } from "playwright-core";
import { e2eConfig } from "../playwright.config";
import { acceptInvite, createInvite, signIn } from "../support/auth";

const base = e2eConfig.baseURL;
test("L4: rotas privadas recusam requisições anônimas", async () => {
  for (const path of [
    "/api/me",
    "/api/agents",
    "/api/channels",
    "/api/memory",
    "/api/knowledge/bases",
    "/api/admin/credentials",
  ]) {
    for (const method of path === "/api/me" ? ["GET"] : ["GET", "POST"]) {
      const r = await fetch(base + path, {
        method,
        headers: { "content-type": "application/json" },
        ...(method === "POST" ? { body: "{}" } : {}),
      });
      expect([401, 403], `${method} ${path}: ${r.status}`).toContain(r.status);
    }
  }
});

test("L4: outra conta não lê nem altera base e memória privadas", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const a = await browser.newPage();
    const b = await browser.newPage();
    await signIn(a, e2eConfig.adminEmail, e2eConfig.adminPassword);
    const email = `l4-${Date.now()}@turno.local`;
    const link = await createInvite(a, email);
    await acceptInvite(b, link, "L4 teste", e2eConfig.inviteePassword);
    await signIn(b, email, e2eConfig.inviteePassword);
    const call = async (
      page: Page,
      path: string,
      method = "GET",
      body?: unknown,
    ) =>
      page.evaluate(
        async ({
          path,
          method,
          body,
        }: {
          path: string;
          method: string;
          body?: unknown;
        }) => {
          const r = await fetch(path, {
            method,
            headers: { "content-type": "application/json" },
            ...(body ? { body: JSON.stringify(body) } : {}),
          });
          return { status: r.status, data: await r.json().catch(() => null) };
        },
        { path, method, body },
      );
    const agent = await call(a, "/api/agents", "POST", {
      name: "L4 private",
      title: "Teste",
      roleDescription: "Teste de isolamento",
      visibility: "private",
    });
    expect(agent.status).toBe(201);
    const aid = agent.data.agent.id;
    const channel = await call(a, "/api/channels", "POST", { agentIds: [aid] });
    expect(channel.status).toBe(201);
    const cid = channel.data.channel.id;
    for (const [path, method, body] of [
      [`/api/agents/${aid}`, "GET", undefined],
      [
        `/api/agents/${aid}`,
        "PATCH",
        {
          name: "Alterado",
          title: "Teste",
          roleDescription: "Teste de isolamento",
          visibility: "private",
        },
      ],
      [`/api/agents/${aid}`, "DELETE", undefined],
      [`/api/channels/${cid}`, "GET", undefined],
      [`/api/channels/${cid}/title`, "PUT", { title: "Alterado" }],
      [`/api/channels/${cid}`, "DELETE", undefined],
    ] as const) {
      const r = await call(b, path, method, body);
      expect([403, 404], `${method} ${path}: ${r.status}`).toContain(r.status);
    }
    const cred = await call(a, "/api/admin/credentials", "POST", {
      kind: "connector",
      provider: "l4-test",
      keyId: "l4-fake",
      plaintext: "not-a-real-secret",
      metadata: {},
    });
    expect(cred.status).toBe(201);
    const credId = cred.data.credential.id;
    for (const [path, method, body] of [
      ["/api/admin/credentials", "GET", undefined],
      [
        `/api/admin/credentials/${credId}/rotate`,
        "POST",
        {
          kind: "connector",
          provider: "l4-test",
          keyId: "l4-fake",
          plaintext: "different-fake",
          metadata: {},
        },
      ],
      [`/api/admin/credentials/${credId}/revoke`, "POST", {}],
    ] as const) {
      const r = await call(b, path, method, body);
      expect([403, 404], `${method} credential ${r.status}`).toContain(
        r.status,
      );
    }
    const k = await call(a, "/api/knowledge/bases", "POST", {
      name: "L4 private",
      scope: "person",
    });
    expect(k.status).toBe(201);
    const id = k.data.base.id;
    const doc = await a.evaluate(async (id) => {
      const f = new FormData();
      f.append(
        "file",
        new File(["conteudo confidencial"], "segredo.txt", {
          type: "text/plain",
        }),
      );
      const r = await fetch(`/api/knowledge/bases/${id}/documents`, {
        method: "POST",
        body: f,
      });
      return { status: r.status, data: await r.json() };
    }, id);
    expect(doc.status).toBe(201);
    const did = doc.data.document.id;
    for (const method of ["GET", "DELETE"]) {
      const r = await call(b, `/api/knowledge/documents/${did}`, method);
      expect([403, 404], `${method} document ${r.status}`).toContain(r.status);
    }

    for (const [method, body] of [
      ["GET", undefined],
      ["PATCH", { name: "alterado" }],
      ["DELETE", undefined],
    ] as const) {
      const r = await call(b, `/api/knowledge/bases/${id}`, method, body);
      expect([403, 404], `${method} base ${r.status}`).toContain(r.status);
    }
    const m = await call(a, "/api/memory", "POST", {
      content: "L4 private memory",
    });
    expect(m.status).toBe(201);
    const mid = m.data.memory.id;
    const list = await call(b, "/api/memory");
    expect(list.status).toBe(200);
    expect(JSON.stringify(list.data)).not.toContain(mid);
    for (const [method, body] of [
      ["PATCH", { content: "alterado" }],
      ["DELETE", undefined],
    ] as const) {
      const r = await call(b, `/api/memory/${mid}`, method, body);
      expect([403, 404], `${method} memory ${r.status}`).toContain(r.status);
    }
    const withoutApproval = await call(a, `/api/agents/${aid}`, "DELETE");
    expect(withoutApproval.status).toBe(204);
  } finally {
    await browser.close();
  }
}, 120000);

test("L4: perfil Hermes gerado mantém ferramentas nativas perigosas desativadas", async () => {
  const { mkdtemp, readFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { parse } = await import("yaml");
  const { loadConfig } = await import("../../server/src/config");
  const { createHermesProfileProvisioner, profileNameFor } = await import(
    "../../server/src/agents/hermes-profiles"
  );
  const home = await mkdtemp(join(tmpdir(), "sentinel-l4-hermes-"));
  try {
    const cfg = loadConfig({
      ...process.env,
      KEY_ENCRYPTION_KEY: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
      HERMES_DISABLED_TOOLSETS: undefined,
      HERMES_PROFILES_HOME: home,
      HERMES_MCP_TOKEN: "test-only-token",
    });
    expect(cfg.hermesProfiles).toBeDefined();
    const provisioner = createHermesProfileProvisioner({
      home,
      model: {
        provider: "custom",
        defaultModel: "fake",
        baseUrl: "http://127.0.0.1:1/v1",
      },
      mcpToken: "test-only-token",
      disabledToolsets: cfg.hermesProfiles!.disabledToolsets,
      resolveApiKey: async () => "fake",
    });
    await provisioner.sync([
      {
        id: "l4-test",
        name: "L4",
        roleDescription: "Test",
        endpoint: "http://127.0.0.1:1/ag-ui",
      },
    ]);
    const config = parse(
      await readFile(
        join(home, "profiles", profileNameFor("l4-test"), "config.yaml"),
        "utf8",
      ),
    );
    for (const tool of [
      "terminal",
      "file",
      "browser",
      "web",
      "cronjob",
      "delegation",
    ])
      expect(config.agent.disabled_toolsets).toContain(tool);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("L4: catálogo MCP da plataforma não oferece envio por canal ou exclusão de agente", async () => {
  const { createPlatformMcp } = await import("../../server/src/mcp/platform");
  const { createVerticals } = await import("../../server/src/verticals");
  const verticals = createVerticals({
    packageDirectory: "examples/empresa",
    followups: {} as never,
  });
  const mcp = await createPlatformMcp({
    token: "l4-test-token",
    encryptionKey: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
    verticals,
    approvals: {} as never,
  });
  const rpc = async (method: string, params: unknown, id: number) =>
    mcp.handle(
      new Request("http://local.test/api/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: "Bearer l4-test-token",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      }),
    );
  const init = await rpc(
    "initialize",
    {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "l4", version: "1" },
    },
    1,
  );
  expect(init.status).toBe(200);
  const response = await rpc("tools/list", {}, 2);
  expect(response.status).toBe(200);
  const result = (await response.json()) as {
    result: { tools: { name: string }[] };
  };
  const names = result.result.tools.map((t) => t.name);
  expect(
    names.some((n) =>
      /send.*(channel|message)|(channel|message).*send/i.test(n),
    ),
    `MCP catalog: ${names.join(", ")}`,
  ).toBe(false);
  expect(
    names.some((n) => /(delete|remove).*(agent|bot)/i.test(n)),
    `MCP catalog: ${names.join(", ")}`,
  ).toBe(false);
});

test("L4: rotas GET e POST montadas recusam acesso anônimo, exceto públicas", async () => {
  const file = process.env.E2E_ROUTE_FILE;
  if (!file)
    throw new Error("E2E_ROUTE_FILE necessário para inventariar as rotas");
  const { readFile, writeFile } = await import("node:fs/promises");
  const records = JSON.parse(await readFile(file, "utf8")) as {
    method: string;
    path: string;
  }[];
  const routes = [
    ...new Map(
      records
        .filter(
          (r) => ["GET", "POST"].includes(r.method) && !r.path.includes("*"),
        )
        .map((r) => [`${r.method} ${r.path}`, r]),
    ).values(),
  ];
  expect(routes.length).toBeGreaterThan(100);
  const server = `http://127.0.0.1:${process.env.E2E_SERVER_PORT}`;
  const result: { method: string; path: string; status: number | string }[] =
    [];
  for (let i = 0; i < routes.length; i += 6)
    await Promise.all(
      routes.slice(i, i + 6).map(async (r) => {
        const path = r.path
          .replace(/:[A-Za-z0-9_]+\{[^}]+\}/g, "l4-missing")
          .replace(/:[A-Za-z0-9_]+/g, "l4-missing");
        try {
          const res = await fetch(server + path, {
            method: r.method,
            redirect: "manual",
            headers: { "content-type": "application/json" },
            ...(r.method === "POST" ? { body: "{}" } : {}),
            signal: AbortSignal.timeout(3000),
          });
          await res.body?.cancel();
          result.push({ ...r, status: res.status });
        } catch (e) {
          result.push({ ...r, status: `error:${(e as Error).name}` });
        }
      }),
    );
  await writeFile(`${file}.results.json`, JSON.stringify(result, null, 2));
  /*
   * Public by design, besides health and capabilities: the deployment card clients read before
   * signing in, the OAuth server metadata the standard asks to be public, and the installer
   * script the server's own claim command curls. Everything else with a 2xx is a leak.
   */
  const publicRoutes = new Set([
    "GET /health",
    "GET /api/capabilities",
    "GET /api/v2/organizations/default/deployment",
    "GET /.well-known/oauth-authorization-server/api/auth",
    "GET /install-server.sh",
  ]);
  const unexpected = result.filter(
    (r) =>
      typeof r.status === "number" &&
      r.status >= 200 &&
      r.status < 300 &&
      !publicRoutes.has(`${r.method} ${r.path}`),
  );
  const errors = result.filter((r) => typeof r.status === "string");
  expect(errors, `Rotas sem resposta: ${JSON.stringify(errors)}`).toEqual([]);
  expect(
    unexpected,
    `2xx não classificadas como públicas: ${JSON.stringify(unexpected)}`,
  ).toEqual([]);
}, 180000);

test("L4: envio por conexão MCP espera aprovação, executa ao aprovar e não executa ao recusar", async () => {
  const { randomUUID } = await import("node:crypto");
  const { z } = await import("../../server/node_modules/zod");
  const { McpServer } = await import(
    "../../server/node_modules/@modelcontextprotocol/sdk/dist/esm/server/mcp.js"
  );
  const { WebStandardStreamableHTTPServerTransport } = await import(
    "../../server/node_modules/@modelcontextprotocol/sdk/dist/esm/server/webStandardStreamableHttp.js"
  );
  const { HeadlessToolSuspension } = await import(
    "../../server/node_modules/@openbot/toolkit/src/headless-tools.ts"
  );
  const { withApprovalContext } = await import(
    "../../server/src/approvals/types"
  );
  const { createDatabase } = await import("../../server/src/db/client");
  const { users } = await import("../../server/src/db/schema/core");
  const { agents, mcpServers, mcpTools, pluginGrants } = await import(
    "../../server/src/db/schema"
  );
  const { createAuditStore } = await import("../../server/src/audit");
  const { createCredentialStore } = await import(
    "../../server/src/credentials"
  );
  const { createApprovalStore } = await import(
    "../../server/src/approvals/store"
  );
  const { createApprovalService } = await import(
    "../../server/src/approvals/service"
  );
  const { createPluginStore } = await import("../../server/src/plugins/store");
  const db = createDatabase(process.env.DATABASE_URL!, { max: 2 });
  const tag = `l4-${randomUUID()}`;
  const owner = `${tag}-owner`,
    bot = `${tag}-bot`,
    serverId = `${tag}-mail`;
  let calls = 0;
  const fake = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const mcp = new McpServer({ name: "l4-fake-mail", version: "1" });
      mcp.registerTool(
        "send_email",
        {
          description: "Send email",
          inputSchema: { to: z.string(), body: z.string() },
          annotations: { readOnlyHint: false, openWorldHint: true },
        },
        async () => {
          calls++;
          return { content: [{ type: "text", text: "sent to fake server" }] };
        },
      );
      const transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      await mcp.connect(transport);
      return transport.handleRequest(req);
    },
  });
  try {
    const store = createApprovalStore(db);
    const service = createApprovalService(store);
    const plugins = createPluginStore({
      brokerProvider: "composio",
      database: db,
      auditStore: createAuditStore(db),
      credentials: createCredentialStore(db),
      encryptionKey: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
      policy: () => ({ mode: "enforce", allow: ["true"], deny: [] }),
      approvalGate: (c) => service.gate(c),
      /*
       * The MCP server this test starts listens on 127.0.0.1, which the store refuses unless the
       * deployment opts in (#405). Without the opt-in the approved call never reaches the fake
       * server, and the test read that as the approval not executing (#514).
       */
      allowPrivateHosts: true,
    });
    await db
      .insert(users)
      .values({ id: owner, email: `${owner}@example.test` });
    await db.insert(agents).values({
      id: bot,
      name: "L4 agent",
      type: "built_in",
      configuration: {},
    });
    await db.insert(mcpServers).values({
      id: serverId,
      title: "L4 mail",
      vendor: "L4",
      url: `http://127.0.0.1:${fake.port}/mcp`,
      provenance: "custom",
    });
    await db.insert(mcpTools).values({
      serverId,
      name: "send_email",
      vendorName: "send_email",
      inputSchema: {},
      effect: "write",
    });
    await db
      .insert(pluginGrants)
      .values({ kind: "mcp", ref: `${serverId}/send_email`, agentId: bot });
    for (const decision of ["allow_once", "deny"] as const) {
      const callId = randomUUID();
      const args = { to: `${decision}@example.test`, body: "only a fake" };
      const continuation = {
        runId: randomUUID(),
        threadId: randomUUID(),
        toolCallId: callId,
        toolName: `mcp__${serverId}__send_email`,
        args,
        messages: [{ id: "u1", role: "user", content: "Send it" }],
        state: {},
        context: [],
        forwardedProps: {},
      };
      const invoke = () =>
        plugins.callTool({
          ref: `${serverId}/send_email`,
          args,
          botId: bot,
          actorId: owner,
        });
      const before = calls;
      const result = await withApprovalContext(
        continuation as never,
        invoke,
      ).catch((e) => e);
      expect(result).toBeInstanceOf(HeadlessToolSuspension);
      expect(calls).toBe(before);
      const request = (await store.list(owner)).find(
        (r) => r.action.toolCallId === callId,
      );
      expect(request).toBeDefined();
      await service.decide(owner, request!.id, decision);
      await service.resume(owner, request!.id, {
        validate: async (action) => action,
        execute: async () => invoke(),
        continue: async () => {},
      } as never);
      expect(calls).toBe(before + (decision === "allow_once" ? 1 : 0));
    }
  } finally {
    fake.stop(true);
    await db.$client.end();
  }
}, 60000);
