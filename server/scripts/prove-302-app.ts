/**
 * The #302 app proof: the personal installation's real local server, the real 3002 listener and
 * the local central.
 *
 * It mints both signaling tokens through the product's own route, registers the bridge endpoint and
 * prints one `PROOF {json}` line for the Rust live test. It is a proof harness, not a product entry
 * point; the install secret below is synthetic and never leaves this process.
 *
 * Run it with the central on 127.0.0.1:3200:
 *   bun scripts/prove-302-app.ts
 * then run the Rust test with the printed values (see RELATORIO-LINK.md).
 */
import { createHash, randomBytes } from "node:crypto";
import { Hono } from "hono";
import { cors } from "hono/cors";

const INSTALL = "proof-302-installation-secret-0123456789";
const HOST = "alice.pessoa.turnoagents.com";
const OWNER = "dev-local-user";
const CENTRAL = "ws://127.0.0.1:3200/v1/signal";
const SECRET =
  process.env.ACCOUNT_SIGNING_SECRET?.trim() ||
  "dev-302-signaling-secret-not-for-production";

const environment: Record<string, string | undefined> = {
  DATABASE_URL: "postgres://openbot:openbot@localhost:5432/openbot",
  KEY_ENCRYPTION_KEY: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
  GOOGLE_OAUTH_CLIENT_ID: undefined,
  GOOGLE_OAUTH_CLIENT_SECRET: undefined,
  BETTER_AUTH_SECRET: undefined,
  BETTER_AUTH_URL: undefined,
  INITIAL_ADMIN_EMAILS: undefined,
  INTELLIGENCE_API_URL: "http://localhost:7100",
  INTELLIGENCE_GATEWAY_WS_URL: "ws://localhost:7103",
  INTELLIGENCE_API_KEY: "tenant-api-key",
  COPILOTKIT_LICENSE_TOKEN: "license-token",
  MANAGED_AGENT_AG_UI_URL: "http://localhost:4200/ag-ui",
  MANAGED_AGENT_TOKEN: "managed-agent-token",
  OPENBOT_SINGLE_USER: "true",
  OPENBOT_INSTALL_TOKEN: INSTALL,
  OPENBOT_SIGNALING_URL: CENTRAL,
  OPENBOT_REMOTE_SURFACE: "true",
  OPENBOT_REMOTE_SURFACE_HOST: HOST,
  OPENBOT_REMOTE_SURFACE_PORT: "3002",
  OPENBOT_REMOTE_SURFACE_BIND: "127.0.0.1",
  AGENT_COMPUTER_URL: "http://127.0.0.1:4100",
  COMPUTER_TOKEN: "proof-302-computer-token",
  ALLOW_SHARED_COMPUTER: "1",
};

const { loadConfig } = await import("../src/config");
const { startHttpServer } = await import("../src/http-server");
const { createConnectRoutes, personalComputerId } = await import(
  "../src/connect/routes"
);
const { createRemoteSurfaceRoutes } = await import("../src/remote/routes");
const { createPhoneAccessRoutes } = await import("../src/remote/phones");
const { createRemoteSurfaceService } = await import("../src/remote/service");
const { requestSurface, trustedRemoteActor } = await import(
  "../src/remote/surface"
);
const { DEV_ACTOR } = await import("../src/auth/dev-actor");

import type { AppVariables } from "../src/auth/guards";
import type {
  RemoteDevice,
  RemoteEndpoint,
  RemoteStore,
} from "../src/remote/devices";

function memoryStore(): RemoteStore {
  const endpoints = new Map<string, RemoteEndpoint>();
  const devices = new Map<string, RemoteDevice>();
  const at = () => new Date().toISOString();
  return {
    ready: async () => undefined,
    createEndpoint: async (input) => {
      const row = {
        id: input.id,
        secretHash: input.secretHash,
        createdAt: at(),
        lastSeenAt: null,
      };
      endpoints.set(row.id, row);
      return row;
    },
    endpoint: async (id) => endpoints.get(id) ?? null,
    clearEndpoints: async () => endpoints.clear(),
    touchEndpoint: async () => undefined,
    upsertDevice: async (input) => {
      const previous = devices.get(input.id);
      const row: RemoteDevice = {
        id: input.id,
        userId: input.userId,
        name: input.name,
        publicKeyThumbprint: input.publicKeyThumbprint,
        status: input.status ?? previous?.status ?? "pending",
        keyChanged: input.keyChanged ?? previous?.keyChanged ?? false,
        endpointId: previous?.endpointId ?? null,
        createdAt: input.keyChanged ? at() : (previous?.createdAt ?? at()),
        approvedAt: input.keyChanged ? null : (previous?.approvedAt ?? null),
        lastSeenAt: previous?.lastSeenAt ?? null,
        revokedAt: input.keyChanged ? null : (previous?.revokedAt ?? null),
      };
      devices.set(row.id, row);
      return row;
    },
    device: async (id) => devices.get(id) ?? null,
    listDevices: async (userId) =>
      [...devices.values()].filter((device) => device.userId === userId),
    approve: async (userId, id) => {
      const device = devices.get(id);
      if (!device || device.userId !== userId || device.status === "revoked")
        return null;
      const row = {
        ...device,
        status: "approved" as const,
        keyChanged: false,
        approvedAt: device.approvedAt ?? at(),
        revokedAt: null,
      };
      devices.set(id, row);
      return row;
    },
    pause: async (userId, id) => {
      const device = devices.get(id);
      if (!device || device.userId !== userId || device.status !== "approved")
        return null;
      const row = { ...device, status: "paused" as const };
      devices.set(id, row);
      return row;
    },
    revoke: async (userId, id) => {
      const device = devices.get(id);
      if (!device || device.userId !== userId) return null;
      const row = { ...device, status: "revoked" as const, revokedAt: at() };
      devices.set(id, row);
      return row;
    },
    touchDevice: async () => undefined,
    setRoute: async () => undefined,
    remoteAccess: async () => ({ enabledAt: at() }),
    close: async () => undefined,
  };
}

const config = loadConfig(environment);
const store = memoryStore();
const service = createRemoteSurfaceService({
  settings: config.remoteSurface as NonNullable<typeof config.remoteSurface>,
  store,
  actorFor: async (userId) => (userId === OWNER ? DEV_ACTOR : null),
});
await service.ready();

const actor: AppVariables["actor"] = DEV_ACTOR;
const requireUser = async (
  context: { set: (key: "actor", value: AppVariables["actor"]) => void },
  next: () => Promise<void>,
) => {
  context.set("actor", actor);
  await next();
};
// #302 brief 2: the phone's door reads `account`, which in this proof is the same single person.
const requireAccount = async (
  context: {
    set: (key: "account", value: AppVariables["account"]) => void;
  },
  next: () => Promise<void>,
) => {
  context.set("account", {
    id: actor.id,
    email: actor.email,
    name: actor.name,
    image: actor.image,
    role: actor.role,
  });
  await next();
};

const app = new Hono<{ Variables: AppVariables }>();
/*
 * TEST HARNESS ONLY. In production the PWA and these routes share an origin; the WebKit harness is
 * served from a throwaway port, so the browser applies CORS to the account server's answer. The
 * allowlist is this proof listener, never a deployment.
 */
app.use(
  "/api/connect/*",
  cors({
    origin: "*",
    allowMethods: ["GET", "POST", "OPTIONS"],
    allowHeaders: ["content-type", "authorization"],
  }),
);
app.route(
  "/api/connect",
  createConnectRoutes({
    requireAccount: requireAccount as never,
    secret: SECRET,
    signalingUrl: CENTRAL,
    personal: { ownerId: OWNER, install: { token: INSTALL } },
  }),
);
app.route(
  "/api/remote",
  createRemoteSurfaceRoutes({ service, requireUser: requireUser as never }),
);
// The computer's own "Access from a phone" screen, which is where Permitir, Pausar and Revogar
// live. The e2e drives these routes, not a test-only shortcut.
app.route(
  "/api/remote/phones",
  createPhoneAccessRoutes({ service, requireUser: requireUser as never }),
);
// What the bridge's HTTP request reaches after the 3002 gate. The body proves which surface and
// actor the app received.
for (const path of ["/health", "/proof"] as const) {
  app.get(path, async (context) =>
    context.json({
      ok: true,
      surface: requestSurface(context.req.raw),
      actor: trustedRemoteActor(context.req.raw)?.id ?? null,
    }),
  );
}

// The phone's conversation, as the real app would reach it through the link. The answer is the
// fake model's: the test measures the round trip, not a provider.
app.get("/api/conversation", async (context) =>
  context.json({
    id: "conversation-e2e",
    messages: [],
    surface: requestSurface(context.req.raw),
  }),
);
app.post("/api/conversation/messages", async (context) => {
  const body = (await context.req.json().catch(() => null)) as {
    text?: unknown;
  } | null;
  const text = typeof body?.text === "string" ? body.text : "";
  await new Promise((resolve) => setTimeout(resolve, 300));
  return context.json({
    id: "message-e2e",
    reply: "PONG do modelo falso",
    received: text,
    surface: requestSurface(context.req.raw),
  });
});

const server = startHttpServer({
  port: 3001,
  config,
  resolveRequestActor: async () => ({
    id: DEV_ACTOR.id,
    name: DEV_ACTOR.name ?? DEV_ACTOR.email,
    role: DEV_ACTOR.role,
  }),
  agentProfileStore: {} as never,
  computerGateway: undefined,
  app,
  remote: {
    settings: config.remoteSurface as NonNullable<typeof config.remoteSurface>,
    service,
  },
});
if (!server.port || !server.remotePort)
  throw new Error("the proof listener did not bind both ports");

const localBase = `http://127.0.0.1:${server.port}`;
const mint = async (body: Record<string, unknown>) => {
  const response = await fetch(`${localBase}/api/connect/signaling-token`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-openbot-install-token": INSTALL,
    },
    body: JSON.stringify(body),
  });
  const answer = (await response.json().catch(() => ({}))) as {
    token?: string;
    signalingUrl?: string;
  };
  if (response.status !== 200 || !answer.token)
    throw new Error(
      `signaling-token ${response.status}: ${JSON.stringify(answer)}`,
    );
  return answer.token;
};

const computerToken = await mint({ role: "computer" });
const phoneId = "proof-302-phone";
const phoneToken = await mint({ role: "phone", deviceId: phoneId });

const endpointSecret = randomBytes(32).toString("base64url");
const endpointResponse = await fetch(`${localBase}/api/remote/endpoint`, {
  method: "POST",
  headers: {
    "content-type": "application/json",
    "x-openbot-install-token": INSTALL,
  },
  body: JSON.stringify({
    secretHash: createHash("sha256").update(endpointSecret).digest("hex"),
  }),
});
const endpoint = (await endpointResponse.json().catch(() => ({}))) as {
  endpointId?: string;
};
if (endpointResponse.status !== 201 || !endpoint.endpointId)
  throw new Error(
    `remote endpoint ${endpointResponse.status}: ${JSON.stringify(endpoint)}`,
  );

const proof = {
  localApi: localBase,
  server: `http://127.0.0.1:${server.remotePort}`,
  remoteHost: HOST,
  installToken: INSTALL,
  personId: OWNER,
  computerId: personalComputerId(INSTALL),
  computerToken,
  phoneId,
  phoneToken,
  endpointId: endpoint.endpointId,
  endpointSecret,
};

console.log(`PROOF ${JSON.stringify(proof)}`);
process.stdout.write("");

const shutdown = async () => {
  await server.stop(true);
  process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
