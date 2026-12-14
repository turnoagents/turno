import { authenticateHttp } from "./auth";
import { createComputersHandler } from "./computers/service";
import { openComputerStore } from "./computers/store";
import { createInterestHandler, interestNotifyEmail } from "./interest/service";
import { openInterestStore } from "./interest/store";
import { openSignaling, type SignalingData } from "./signaling/service";
import { startTurnLogCollector } from "./turn/collector";
import { createIceServersFor } from "./turn/ice-servers";
import { createTurnService } from "./turn/service";
import { openTurnUsageStore } from "./turn/usage";

/**
 * The central's entrypoint (#302): signaling, the computer list and the TURN allowance.
 *
 * The account token is minted by the account server behind its real sign-in; the central verifies
 * it with the shared secret. There is no placeholder bearer, no central session table and no
 * account password here. The same token authorizes the signaling socket, the computer list and the
 * TURN credential. The pending-device approval lives in the computer's backend, not here.
 */

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required.`);
  return value;
}

const accountSecret = required("ACCOUNT_SIGNING_SECRET");
/* TURN is optional: without it the hello still carries our STUN and the direct path works. */
const turnSecret = process.env.TURN_SHARED_SECRET?.trim() || undefined;
/*
 * The addresses the hello hands out. Production leaves this unset and gets the defaults; a local
 * proof or a staging host with its own coturn names them here (comma-separated), so the client is
 * never told to relay through a host that does not exist in that environment.
 */
const turnUrls = process.env.TURN_URLS?.split(",")
  .map((url) => url.trim())
  .filter(Boolean);
const turnStunUrl = process.env.TURN_STUN_URL?.trim() || undefined;
const collectorSecret = required("TURN_COLLECTOR_SECRET");
const port = Number(process.env.CENTRAL_TURN_PORT ?? "3200");
if (!Number.isInteger(port) || port < 0 || port > 65_535)
  throw new Error("CENTRAL_TURN_PORT must be a valid port.");

const allowedOrigin = process.env.CENTRAL_SIGNALING_ORIGIN?.trim() || undefined;
/*
 * What the listener binds to. Production (the container) needs 0.0.0.0; `central/dev.sh` sets
 * 127.0.0.1 so a development secret and a database file are not reachable from the network.
 */
const bind = process.env.CENTRAL_BIND?.trim() || "0.0.0.0";
const turnStore = openTurnUsageStore(
  process.env.CENTRAL_TURN_DB?.trim() || "./turn-usage.sqlite",
);
const computerStore = openComputerStore(
  process.env.CENTRAL_COMPUTERS_DB?.trim() || "./computers.sqlite",
);
const computers = createComputersHandler({
  store: computerStore,
  secret: accountSecret,
});
const interestStore = openInterestStore(
  process.env.CENTRAL_INTEREST_DB?.trim() || "./interest.sqlite",
);
const interest = createInterestHandler({
  store: interestStore,
  secret: accountSecret,
  notifyEmail: interestNotifyEmail(),
});

const signaling = openSignaling({
  secret: accountSecret,
  iceServersFor: createIceServersFor({
    store: turnStore,
    ...(turnSecret ? { turnSecret } : {}),
    ...(turnUrls && turnUrls.length > 0 ? { turnUrls } : {}),
    ...(turnStunUrl ? { stunUrl: turnStunUrl } : {}),
  }),
  ...(allowedOrigin ? { allowedOrigin } : {}),
});

const turn = createTurnService({
  store: turnStore,
  ...(turnSecret ? { turnSecret } : {}),
  collectorSecret,
  authenticate: async (request) => {
    const identity = authenticateHttp(request, accountSecret);
    if (!identity) return null;
    const deviceId = identity.deviceId ?? identity.computerId;
    return deviceId ? { deviceId } : null;
  },
});

function withCors(request: Request, response: Response): Response {
  if (!allowedOrigin) return response;
  const headers = new Headers(response.headers);
  if (request.headers.get("origin") === allowedOrigin) {
    headers.set("access-control-allow-origin", allowedOrigin);
    headers.set("vary", "origin");
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

const collector = process.env.TURN_LOG_PATH?.trim()
  ? startTurnLogCollector({
      path: process.env.TURN_LOG_PATH.trim(),
      store: turnStore,
      onIngest: (result) =>
        console.info(
          JSON.stringify({
            type: "turn-usage",
            deviceId: result.deviceId,
            bytes: result.bytes,
          }),
        ),
      onError: (error) =>
        console.error(
          JSON.stringify({
            type: "turn-collector-error",
            error: error instanceof Error ? error.message : String(error),
          }),
        ),
    })
  : undefined;

const sweeper = setInterval(() => signaling.sweep(), 10_000);

const server = Bun.serve<SignalingData>({
  port,
  hostname: bind,
  async fetch(request, bunServer) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS" && allowedOrigin) {
      const headers = new Headers({
        "access-control-allow-origin": allowedOrigin,
        "access-control-allow-methods": "GET, POST, OPTIONS",
        "access-control-allow-headers":
          "authorization, content-type, x-turno-device",
        "access-control-max-age": "600",
        vary: "origin",
      });
      return new Response(null, { status: 204, headers });
    }
    if (url.pathname === "/v1/signal") {
      const upgraded = signaling.upgrade(request, bunServer);
      if (typeof upgraded === "boolean")
        return upgraded
          ? (undefined as unknown as Response)
          : Response.json(
              { error: "Upgrade refused.", code: "upgrade_refused" },
              { status: 400 },
            );
      return withCors(request, upgraded);
    }
    if (url.pathname === "/health") return Response.json({ ok: true });
    const listed = await computers(request);
    if (listed) return withCors(request, listed);
    const signedUp = await interest(request);
    if (signedUp) return withCors(request, signedUp);
    const turned = await turn(request);
    return withCors(request, turned);
  },
  websocket: {
    open(ws) {
      signaling.open(ws);
    },
    message(ws, raw) {
      signaling.message(ws, raw);
    },
    close(ws, code, reason) {
      signaling.close(ws, code, reason);
    },
  },
});

console.info(
  JSON.stringify({
    type: "central.started",
    port: server.port,
    signaling: true,
    computers: true,
    turn: true,
    collector: Boolean(collector),
  }),
);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    clearInterval(sweeper);
    collector?.stop();
    turnStore.close();
    computerStore.close();
    interestStore.close();
    void server.stop(true);
    process.exit(0);
  });
}
