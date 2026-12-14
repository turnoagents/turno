import { randomUUID } from "node:crypto";
import { MAX_BOARD_CONNECTIONS } from "@openbot/shared/boards";
import { DICTATION_HTTP_IDLE_SECONDS } from "@openbot/shared/dictation";
import { serve } from "bun";
import { computerAccessCheck } from "./agents/computer-access";
import type { AgentProfileStore } from "./agents/profile-store";
import type { OpenBotRole } from "./auth/roles";
import type { BoardCollabHub } from "./boards/collab";
import type { BoardStore } from "./boards/store";
import { botBrowserRequestSeconds } from "./browser/bot-browser";
import { browserRequestSeconds } from "./browser/routes";
import { websocket as channelSocket } from "./channels/socket";
import type { ComputerGateway } from "./computer/gateway";
import { computerSocketPath } from "./computer/stream-path";
import type { DeploymentConfig } from "./config";
import { installRefusal } from "./install-token";
import {
  closeGatewaySocket,
  type GatewaySocketData,
  gatewayClientSocketUrl,
  gatewaySocketMessage,
  isIntelligenceClientSocketPath,
  openGatewaySocket,
} from "./intelligence-gateway-proxy";
import type { OfficeCollabHub } from "./office/collab";
import type { OfficeActorContext } from "./office/store";
import { createRemoteBridgeGate } from "./remote/gate";
import type { RemoteSurfaceService } from "./remote/service";
import { registerRemoteSocket } from "./remote/sockets";
import {
  hostRefusal,
  markSurface,
  type RemoteSurfaceSettings,
  trustedRemoteActor,
  trustedRemoteDevice,
} from "./remote/surface";
import {
  CROSS_SITE_REFUSAL,
  crossSiteRequest,
  type FrontDoorBindings,
  isWebSocketUpgrade,
  type NetworkCaller,
  singleUserRefusal,
  trustedOrigin,
} from "./request-trust";

/**
 * The server's front door: one Bun server that hands ordinary requests to the Hono app, proxies the
 * computer's live stream, and carries channel activity over websockets.
 *
 * Moved out of index.ts verbatim, with what it reads passed in.
 */

/** The device a remote socket belongs to, so revocation can close it at once. */
type RemoteSocketData = {
  remoteDeviceId?: string;
  remoteUnregister?: () => void;
};

/** What each proxied socket carries: where to connect inward, and the socket once opened. */
type StreamData = RemoteSocketData & {
  upstream: string;
  inward?: WebSocket;
  /** Input that arrived before the socket to the computer had opened, sent once it does. */
  early?: string[];
  /** The computer counts the frames the screen confirms (it said so in its hello). */
  confirms?: boolean;
  /** The person's screen has confirmed a frame, so it confirms every frame it receives. */
  viewerConfirms?: boolean;
  /** Frames let go before the screen had confirmed one, not yet said to the computer. See `frameLetGo`. */
  unsaidConfirms?: number;
  /** The newest frame not sent yet, because the browser was still receiving the ones before it. */
  heldFrame?: string;
  /** Looks again for room for `heldFrame`; see `sendHeldFrame`. */
  heldRetry?: ReturnType<typeof setTimeout>;
};

/**
 * How much a proxied socket may hold for a person who is not reading it, before it is closed.
 *
 * The terminal's own flow control (agent-computer/src/live-shell.ts) keeps what is in flight far
 * below this. A socket past it is a browser that has stopped reading, and closing it costs that
 * viewer a reconnect, which redraws its terminal from the computer's copy of the screen.
 */
const MAX_PROXY_BUFFER = 8 * 1024 * 1024;

/** Whether a proxied socket is a Bot's terminal rather than its live screen, from where it goes. */
function isTerminalUpstream(upstream: string): boolean {
  try {
    return new URL(upstream).pathname.endsWith("/terminal");
  } catch {
    return false;
  }
}

/**
 * Carry a terminal's frames outward as they came: its output binary, its control messages text. The
 * terminal's own flow control keeps what is in flight small; a person's side holding more than
 * `MAX_PROXY_BUFFER` has stopped reading, and is closed so its terminal reconnects and is redrawn.
 */
function carryTerminal(
  ws: {
    send(data: string | Uint8Array): number;
    getBufferedAmount(): number;
    close(): void;
  },
  inward: WebSocket,
): void {
  inward.binaryType = "arraybuffer";
  inward.onmessage = (event) => {
    try {
      const data = event.data;
      const sent = ws.send(
        typeof data === "string" ? data : new Uint8Array(data as ArrayBuffer),
      );
      if (sent === 0 || ws.getBufferedAmount() > MAX_PROXY_BUFFER)
        throw new Error("The person's side has stopped reading.");
    } catch {
      inward.close();
      ws.close();
    }
  };
}

/**
 * Bun takes exactly one WebSocket handler for the server, and three features need one: the app
 * proxies the computer stream and the Intelligence gateway's client socket, and it pushes channel
 * activity through Hono's adapter. So this one dispatches on what the upgrade attached, a stream
 * carries `upstream`, a gateway socket `gatewayUpstream`, and a Hono socket neither, rather than any
 * feature quietly taking the slot and breaking the others on connect.
 */
type BoardSocketData = RemoteSocketData & {
  boardId: string;
  boardClientId: string;
  boardUserId: string;
  boardUserName: string;
};

type OfficeSocketData = RemoteSocketData & {
  officeDocumentId: string;
  officePeerId: string;
  officeActor: OfficeActorContext;
};

type ChannelSocket = Parameters<typeof channelSocket.open>[0];
type SocketData =
  | StreamData
  | BoardSocketData
  | OfficeSocketData
  | (GatewaySocketData & RemoteSocketData)
  | (ChannelSocket["data"] & RemoteSocketData);

/** How every screencast frame from the computer starts: `JSON.stringify({ type: "frame", ... })`. */
const FRAME_PREFIX = '{"type":"frame"';

/** What a person's screen sends as a frame reaches it; the proxy says it for a frame it let go. */
const FRAME_RECEIVED = '{"type":"frame-received"}';

/** How many inputs are held while the socket to the computer opens. A person, not a script, fills it. */
const EARLY_INPUT_LIMIT = 256;

/** How much may sit unsent to a person's browser before a new frame is held back: about one frame. */
const STREAM_BUFFER_LIMIT = 128 * 1024;

/** How often a held frame looks again for room, besides when Bun says the socket drained. */
const HELD_FRAME_RETRY_MS = 50;

type HeldFrameSocket = {
  data: StreamData;
  getBufferedAmount(): number;
  send(message: string): unknown;
};

/**
 * Send the frame held for this browser, once the frames ahead of it have gone.
 *
 * Held, not dropped. The frame that arrives while the browser is still receiving is often the last one
 * the page makes, and Chrome sends nothing more for a page that has gone still: dropped, the screen
 * stayed on the page as it was a moment before it stopped, for as long as it stayed still.
 *
 * Bun's `drain` is the quick way to hear there is room, and not the only one: a frame sent from inside
 * `drain` that did not fit was, about one time in twenty, followed by no further `drain` at all, and
 * the held frame waited for ever. So while one is held, the socket is also looked at again shortly.
 */
function sendHeldFrame(ws: HeldFrameSocket) {
  const held = ws.data.heldFrame;
  if (held === undefined) return;
  if (ws.getBufferedAmount() > STREAM_BUFFER_LIMIT) {
    ws.data.heldRetry ??= setTimeout(() => {
      ws.data.heldRetry = undefined;
      sendHeldFrame(ws);
    }, HELD_FRAME_RETRY_MS);
    return;
  }
  clearTimeout(ws.data.heldRetry);
  ws.data.heldRetry = undefined;
  ws.data.heldFrame = undefined;
  try {
    ws.send(held);
  } catch {
    ws.data.inward?.close();
  }
}

/**
 * A frame let go because a newer one replaced it while it was held, said as received to a computer
 * that counts the frames on their way, so it does not wait on one that is never coming.
 *
 * Only once the person's screen has itself confirmed a frame. The computer starts counting at the
 * first confirmation it hears, and a screen loaded before confirmations existed never sends one: told
 * of a let-go frame on its behalf, the computer counted frames that screen would never confirm and
 * fell to one frame every two seconds. Those let go before then are kept count of and said right
 * after the screen's first confirmation, so the computer's count still comes out exact.
 */
function frameLetGo(stream: StreamData) {
  if (!stream.confirms) return;
  if (!stream.viewerConfirms) {
    stream.unsaidConfirms = (stream.unsaidConfirms ?? 0) + 1;
    return;
  }
  if (stream.inward?.readyState === WebSocket.OPEN)
    stream.inward.send(FRAME_RECEIVED);
}

/**
 * The address the local surface listens on, when the install names one.
 *
 * Unset, Bun listens on every interface, which is what the Docker image needs: the container's port
 * is published to the host's loopback by compose, so the server inside must answer on the
 * container's own interface. The Turno machine on a Mac is different (#491 B-03): the guest has a
 * network interface the Mac can reach, and the only caller of the API is the vsock relay beside it
 * on 127.0.0.1. There the app sets TURNO_BIND_HOST=127.0.0.1 and nothing else in the guest's
 * network can reach the API. A dedicated name, not HOST: some shells export HOST as the machine's
 * name, which would bind a developer's server to a hostname by accident.
 */
export function localBindHost(
  environment: Record<string, string | undefined>,
): string | undefined {
  const value = environment.TURNO_BIND_HOST?.trim();
  return value ? value : undefined;
}

export function startHttpServer(deps: {
  port: number;
  config: DeploymentConfig;
  resolveRequestActor: (
    request: Request,
  ) => Promise<{ id: string; name: string; role: OpenBotRole }>;
  agentProfileStore: AgentProfileStore;
  computerGateway: ComputerGateway | undefined;
  app: {
    fetch: (
      request: Request,
      env: FrontDoorBindings,
    ) => Response | Promise<Response>;
  };
  /** Collaborative Boards (#789) real-time Yjs collaboration hub and access store. */
  boardCollab?: BoardCollabHub;
  boardStore?: Pick<BoardStore, "canAccessBoard">;
  /** Office Documents (#359) real-time collaboration hub and access check. */
  officeCollab?: OfficeCollabHub;
  officeStore?: {
    resolveAccess(
      documentId: string,
      actor: OfficeActorContext,
    ): Promise<"owner" | "edit" | "comment" | "view" | null>;
  };
  /** The Mac bridge's listener (#302). Absent leaves the server local-only. */
  remote?: {
    settings: RemoteSurfaceSettings;
    service: RemoteSurfaceService;
  };
}): {
  port?: number;
  remotePort?: number;
  stop(closeActiveConnections?: boolean): Promise<void>;
} {
  const {
    port,
    config,
    resolveRequestActor,
    agentProfileStore,
    computerGateway,
    app,
    boardCollab,
    boardStore,
    officeCollab,
    officeStore,
    remote,
  } = deps;
  const remoteSettings = remote?.settings;
  const remoteGate = remote
    ? createRemoteBridgeGate(remote.service)
    : undefined;

  /**
   * The live screen, proxied.
   *
   * Proxied rather than connected directly. `agent-computer` authenticates its callers with a
   * shared token, not with a person's session, and it must never be reachable from a browser. So the
   * socket terminates here, behind the same session guard as every other route, and this process opens
   * a second socket inward carrying the token.
   *
   * Not a Hono route because an upgrade is not a request/response: Bun hands it over before Hono sees a
   * body, so it is handled in `fetch` ahead of the app.
   */
  const toStreamUrl = (
    baseUrl: string,
    seat: { botId: string; personId?: string },
    token: string | undefined,
    socket: "stream" | "terminal" = "stream",
  ) =>
    // The Bot travels in the query, because a websocket upgrade carries no custom header for the
    // computer to read and every call it serves is per Bot. So does the person, on the one computer
    // many people share, where the seat is the pair. The secret travels the same way and for the
    // same reason, this socket is the one a person can type into, so it is the last thing that should
    // be reachable without it. The secret of that computer, which on a computer of one person's own
    // is its own token and never the deployment's (computer/computer-token.ts).
    `${baseUrl.replace(/^http/, "ws").replace(/\/$/, "")}/${socket}?bot=${encodeURIComponent(seat.botId)}${seat.personId ? `&person=${encodeURIComponent(seat.personId)}` : ""}&token=${encodeURIComponent(token ?? "")}`;

  const trusted = trustedOrigin(config);

  const isProxiedStream = (data: SocketData): data is StreamData =>
    typeof (data as StreamData).upstream === "string";

  const isBoardSocket = (data: SocketData): data is BoardSocketData =>
    typeof (data as BoardSocketData).boardId === "string";
  const isOfficeSocket = (data: SocketData): data is OfficeSocketData =>
    typeof (data as OfficeSocketData).officeDocumentId === "string";

  const isGatewaySocket = (data: SocketData): data is GatewaySocketData =>
    typeof (data as GatewaySocketData).gatewayUpstream === "string";

  const intelligence = config.runtime?.intelligence;

  // Hono owns the socket's data once it has upgraded it; this hands its own back to it.
  const asChannelSocket = (ws: { data: SocketData }) =>
    ws as unknown as ChannelSocket;

  const localHostname = localBindHost(process.env);

  // Answered so a test can stop the server it started; the deployment keeps it for its whole life.
  const serveOptions = (
    surface: "local" | "remote",
  ): Parameters<typeof serve<SocketData>>[0] => ({
    port: surface === "local" ? port : (remoteSettings?.port ?? port),
    ...(surface === "remote" && remoteSettings
      ? { hostname: remoteSettings.bind }
      : {}),
    ...(surface === "local" && localHostname
      ? { hostname: localHostname }
      : {}),
    /*
     * A ROUTE THAT TAKES LONGER THAN 10 s MUST FINISH (#436).
     *
     * Bun's default closes an idle connection after 10 s. In production a quota read took 12.3 s, so
     * Bun closed the socket at 10.6 s, Caddy logged a 502 with "EOF", and the server then finished
     * the work and wrote 200 into a connection nobody was reading. The read path is now answered from
     * a cache, but a slow route must never be turned into a 502 by the front door: this is the
     * ceiling for the ordinary routes, and the ones that need longer already raise it per request
     * with `server.timeout` (dictation, calls, MCP, runs, browsers).
     *
     * It does not touch websockets: an upgraded connection is not an idle HTTP request, and the
     * per-request `server.timeout` keeps winning where it is set.
     */
    idleTimeout: 30,
    async fetch(request, server) {
      /*
       * The connection this came on, read here because only the server that accepted it can say. Handed
       * to the app as a binding and never on the request: see `callerOf`.
       */
      const caller: NetworkCaller = {
        address: server.requestIP(request)?.address ?? null,
      };
      if (surface === "remote") {
        if (!remoteGate)
          return new Response("No remote surface is configured.", {
            status: 503,
          });
        const gated = await remoteGate(request);
        if (gated instanceof Response) return gated;
        request = gated.request;
      } else {
        if (remoteSettings) {
          const refused = hostRefusal(request, "local", remoteSettings);
          if (refused)
            return Response.json(
              { error: refused, code: "host_refused" },
              { status: 421 },
            );
        }
        // A copied request cannot upgrade a WebSocket; local sockets stay on the original.
        if (request.headers.get("upgrade")?.toLowerCase() !== "websocket")
          request = markSurface(request, "local");
      }
      const url = new URL(request.url);
      /*
       * Every socket, before anything answers it: the live screen below, the channel events Hono
       * upgrades, and whatever upgrades next. A browser lets any page open a socket to any address,
       * with the person's cookies, and leaves it to the server to look at `Origin`.
       */
      if (
        surface !== "remote" &&
        isWebSocketUpgrade(request.headers) &&
        crossSiteRequest(request, trusted)
      ) {
        return Response.json({ error: CROSS_SITE_REFUSAL }, { status: 403 });
      }
      if (url.pathname === "/api/audio/transcriptions") {
        server.timeout(request, DICTATION_HTTP_IDLE_SECONDS);
      }
      if (url.pathname === "/api/voice/calls") server.timeout(request, 30);
      if (url.pathname === "/api/voice/sessions") server.timeout(request, 30);
      /*
       * A Platform MCP `tools/call` is parked until the person answers. Bun's 10 s default would
       * close it while the approval is still waiting; the MCP server gives up at 55 s and answers
       * `approval_pending`, so the connection outlives Bun's default with a little room to spare.
       */
      if (url.pathname === "/api/mcp") server.timeout(request, 70);
      /*
       * A run may spend longer than Bun's 10 s default before its first event: a remote agent's
       * transport creates its session first, and the Hermes bridge does that before it sends
       * RUN_STARTED. Keep the connection for the run's own budget. The old address is the alias a
       * Mac app already installed calls (#403).
       */
      if (
        url.pathname.startsWith("/api/runtime/") ||
        url.pathname.startsWith("/api/copilotkit/")
      )
        server.timeout(request, 300);
      // The person's browser's routes wait on its computer for longer than Bun's 10 s: a cold open, a slow page. Kept
      // open for each route's own budget, so its answer, or its sentence, reaches the person (browser/routes.ts). A
      // Bot's browser's routes the same, for a start, a Stop waiting on the last of a recording, a slow page
      // (browser/bot-browser.ts).
      const browserSeconds =
        browserRequestSeconds(url.pathname) ??
        botBrowserRequestSeconds(url.pathname);
      if (browserSeconds !== undefined) server.timeout(request, browserSeconds);
      /*
       * The Intelligence gateway's client socket, when this server carries it
       * (intelligence-gateway-proxy.ts). Behind the same doors as the live screen: a single-user
       * deployment admits only who it admits, and a socket needs a session, applied here by hand
       * because middleware does not run on an upgrade. The gateway then checks the join token itself.
       */
      if (
        intelligence?.gatewayProxy &&
        isIntelligenceClientSocketPath(url.pathname) &&
        isWebSocketUpgrade(request.headers)
      ) {
        const remoteActor = trustedRemoteActor(request);
        const notHere =
          remoteActor === null && config.singleUser
            ? singleUserRefusal(request, caller, config.singleUserAccess)
            : null;
        if (notHere) return new Response(notHere, { status: 403 });
        const installHere =
          remoteActor === null && config.singleUser
            ? installRefusal(config.singleUserAccess, config.install, request)
            : null;
        if (installHere)
          return Response.json({ error: installHere }, { status: 403 });
        const actor =
          remoteActor ?? (await resolveRequestActor(request).catch(() => null));
        if (!actor) return new Response("Sign in first.", { status: 401 });
        const remoteDeviceId = trustedRemoteDevice(request);
        const data: GatewaySocketData & RemoteSocketData = {
          gatewayUpstream: gatewayClientSocketUrl(
            intelligence.gatewayWsUrl,
            url,
          ),
          pending: [],
          ...(remoteDeviceId ? { remoteDeviceId } : {}),
        };
        if (server.upgrade(request, { data })) {
          return undefined as unknown as Response;
        }
        return new Response("Expected a WebSocket upgrade.", { status: 400 });
      }
      /*
       * The live screen and the terminal (the Bot's live shell). The same doors for both: whoever may
       * watch a Bot's screen may watch its terminal, and typing into either is the computer's own
       * question, asked of the wheel.
       */
      /*
       * Collaborative Boards (#789): dedicated Yjs WebSocket `/api/boards/:boardId/ws`.
       * Verifies session + project membership (404 when unauthorized) and enforces the
       * 30-connection cap per board before upgrading.
       */
      const boardWsMatch = url.pathname.match(/^\/api\/boards\/([^/]+)\/ws$/);
      if (boardWsMatch && isWebSocketUpgrade(request.headers)) {
        if (!boardCollab || !boardStore) {
          return new Response("Collaborative boards are not configured.", {
            status: 503,
          });
        }
        const boardId = decodeURIComponent(boardWsMatch[1]!);
        const remoteActor = trustedRemoteActor(request);
        const notHere =
          remoteActor === null && config.singleUser
            ? singleUserRefusal(request, caller, config.singleUserAccess)
            : null;
        if (notHere) return new Response(notHere, { status: 403 });
        const installHere =
          remoteActor === null && config.singleUser
            ? installRefusal(config.singleUserAccess, config.install, request)
            : null;
        if (installHere)
          return Response.json({ error: installHere }, { status: 403 });
        const actor =
          remoteActor ?? (await resolveRequestActor(request).catch(() => null));
        if (!actor) return new Response("Sign in first.", { status: 401 });
        const allowed = await boardStore.canAccessBoard(
          { id: actor.id, role: actor.role === "admin" ? "admin" : "user" },
          boardId,
        );
        if (!allowed) {
          return new Response("Board not found.", { status: 404 });
        }
        if (boardCollab.connectionCount(boardId) >= MAX_BOARD_CONNECTIONS) {
          return new Response(
            `Connection limit (${MAX_BOARD_CONNECTIONS}) reached for this board.`,
            { status: 429 },
          );
        }
        const remoteDeviceId = trustedRemoteDevice(request);
        const data: BoardSocketData = {
          boardId,
          boardClientId: randomUUID(),
          boardUserId: actor.id,
          boardUserName: actor.name || actor.id,
          ...(remoteDeviceId ? { remoteDeviceId } : {}),
        };
        if (server.upgrade(request, { data })) {
          return undefined as unknown as Response;
        }
        return new Response("Expected a WebSocket upgrade.", { status: 400 });
      }
      /*
       * Office Documents (#359): dedicated collaboration WebSocket
       * `/api/office/:documentId/ws`. The actor is resolved here and the hub closes an
       * unauthorized room with 4404, so an outsider cannot tell a document from a missing one.
       */
      const officeWsMatch = url.pathname.match(/^\/api\/office\/([^/]+)\/ws$/);
      if (officeWsMatch && isWebSocketUpgrade(request.headers)) {
        if (!officeCollab || !officeStore) {
          return new Response("Office collaboration is not configured.", {
            status: 503,
          });
        }
        const documentId = decodeURIComponent(officeWsMatch[1]!);
        const remoteActor = trustedRemoteActor(request);
        const notHere =
          remoteActor === null && config.singleUser
            ? singleUserRefusal(request, caller, config.singleUserAccess)
            : null;
        if (notHere) return new Response(notHere, { status: 403 });
        const installHere =
          remoteActor === null && config.singleUser
            ? installRefusal(config.singleUserAccess, config.install, request)
            : null;
        if (installHere)
          return Response.json({ error: installHere }, { status: 403 });
        const actor =
          remoteActor ?? (await resolveRequestActor(request).catch(() => null));
        if (!actor) return new Response("Sign in first.", { status: 401 });
        const anyActor = actor as {
          projectIds?: string[];
          channelIds?: string[];
        };
        const officeActor: OfficeActorContext = {
          id: actor.id,
          name: actor.name || actor.id,
          kind: "user",
          ...(anyActor.projectIds ? { projectIds: anyActor.projectIds } : {}),
          ...(anyActor.channelIds ? { channelIds: anyActor.channelIds } : {}),
        };
        const data: OfficeSocketData = {
          officeDocumentId: documentId,
          officePeerId: randomUUID(),
          officeActor,
        };
        if (server.upgrade(request, { data })) {
          return undefined as unknown as Response;
        }
        return new Response("Expected a WebSocket upgrade.", { status: 400 });
      }
      const named = computerSocketPath(url.pathname);
      const streamBotId = named?.botId ?? null;
      if (
        named &&
        streamBotId !== null &&
        request.headers.get("upgrade")?.toLowerCase() === "websocket"
      ) {
        if (!config.computer) {
          return new Response("No computer is configured.", { status: 503 });
        }
        // On a single-user OpenBot the guard below admits everybody, so first: is this somebody it may admit.
        // On 3002 the bridge gate already resolved the actor; single-user never applies there.
        const remoteActor = trustedRemoteActor(request);
        const notHere =
          remoteActor === null && config.singleUser
            ? singleUserRefusal(request, caller, config.singleUserAccess)
            : null;
        if (notHere) return new Response(notHere, { status: 403 });
        const installHere =
          remoteActor === null && config.singleUser
            ? installRefusal(config.singleUserAccess, config.install, request)
            : null;
        if (installHere)
          return Response.json({ error: installHere }, { status: 403 });
        // The session guard, applied by hand because middleware does not run on an upgrade. An
        // unauthenticated socket here would be the whole point of the proxy defeated.
        const actor =
          remoteActor ?? (await resolveRequestActor(request).catch(() => null));
        if (!actor) {
          return new Response("Sign in first.", { status: 401 });
        }
        // And which Bot, which the guard above does not answer. This socket carries that Bot's screen,
        // so signing in is not enough: without this, anybody signed in watches anybody's Bot work. And
        // seeing a Team Bot is not enough either: its screen is its owner's signed-in browser. A person's
        // own OpenBot browser is that person's alone, an administrator's neither: the same check says so.
        if (
          !(await computerAccessCheck(agentProfileStore)(
            { id: actor.id, role: actor.role },
            streamBotId,
          ))
        ) {
          return new Response("There is no such Bot.", { status: 404 });
        }
        /*
         * Through the gateway, not the provider.
         *
         * `gateway.locate` runs checkComputerAddress; `provider.locate` does not, and the URL built
         * below carries COMPUTER_TOKEN in its query string. A provider that answered with a foreign
         * host was handed the deployment's computer token, which is the case that check was written
         * for. Every acting path already went through the gateway; this one did not.
         */
        let upstream: string;
        try {
          // The watcher's own seat on that Bot: their computer, or the Bot's own if it is isolated.
          const seat = computerGateway
            ? await computerGateway.seatFor(streamBotId, actor.id)
            : undefined;
          const streamBase =
            computerGateway && seat
              ? await computerGateway.locate(seat)
              : undefined;
          if (!streamBase || !computerGateway || !seat) {
            return new Response("No computer address is configured.", {
              status: 503,
            });
          }
          upstream = toStreamUrl(
            streamBase,
            computerGateway.addressOf(seat),
            computerGateway.tokenFor(seat),
            named.socket,
          );
        } catch (error) {
          // Said out loud rather than falling back to another Bot's computer, which is the failure this
          // whole path exists to prevent.
          return new Response(
            error instanceof Error
              ? error.message
              : "That Bot's computer could not be reached.",
            { status: 502 },
          );
        }
        const remoteDeviceId = trustedRemoteDevice(request);
        if (
          server.upgrade(request, {
            data: { upstream, ...(remoteDeviceId ? { remoteDeviceId } : {}) },
          })
        ) {
          return undefined as unknown as Response;
        }
        return new Response("Expected a WebSocket upgrade.", { status: 400 });
      }
      return app.fetch(request, { server, caller });
    },
    websocket: {
      open(ws) {
        if (ws.data.remoteDeviceId)
          ws.data.remoteUnregister = registerRemoteSocket(
            ws.data.remoteDeviceId,
            ws,
          );
        if (isBoardSocket(ws.data)) {
          const boardData = ws.data;
          void boardCollab
            ?.join({
              boardId: boardData.boardId,
              clientId: boardData.boardClientId,
              userId: boardData.boardUserId,
              name: boardData.boardUserName,
              socket: ws,
            })
            .catch(() => ws.close(1013, "Connection limit reached"));
          return;
        }
        if (isOfficeSocket(ws.data)) {
          const officeData = ws.data;
          void officeCollab
            ?.join({
              documentId: officeData.officeDocumentId,
              peerId: officeData.officePeerId,
              actor: officeData.officeActor,
              socket: ws,
            })
            .catch(() => ws.close(1013, "Connection unavailable"));
          return;
        }
        if (isGatewaySocket(ws.data)) {
          openGatewaySocket(ws as typeof ws & { data: GatewaySocketData });
          return;
        }
        if (!isProxiedStream(ws.data)) {
          channelSocket.open(asChannelSocket(ws));
          return;
        }
        const stream = ws.data;
        const inward = new WebSocket(stream.upstream);
        stream.inward = inward;
        // Frames outward, input inward. A frame the browser is too slow for is not queued, because a
        // stale frame is worse than a late one. Bun queues whatever `send` cannot write yet, so that is
        // decided here: while the frames before it are still going out, a new one is held, a newer one
        // replaces it, and the newest goes when there is room (`drain` below). Anything that is not a
        // frame, such as an error the person has to read, always goes at once.
        inward.onmessage = (event) => {
          const message = String(event.data);
          // Only a computer that said it counts confirmations is sent one for a frame let go.
          if (message.startsWith('{"type":"hello"'))
            stream.confirms = message.includes('"confirmFrames":true');
          if (message.startsWith(FRAME_PREFIX)) {
            if (stream.heldFrame !== undefined) frameLetGo(stream);
            stream.heldFrame = message;
            sendHeldFrame(ws as typeof ws & { data: StreamData });
            return;
          }
          try {
            ws.send(message);
          } catch {
            inward.close();
          }
        };
        inward.onopen = () => {
          for (const message of stream.early ?? []) inward.send(message);
          stream.early = undefined;
        };
        inward.onclose = () => ws.close();
        inward.onerror = () => ws.close();
        // The terminal's output is binary, and is carried as it came rather than as the screen's text.
        if (isTerminalUpstream(stream.upstream)) carryTerminal(ws, inward);
      },
      message(ws, raw) {
        if (isBoardSocket(ws.data)) {
          void boardCollab?.handleMessage(
            ws.data.boardId,
            ws.data.boardClientId,
            typeof raw === "string"
              ? raw
              : raw instanceof Uint8Array
                ? raw
                : new Uint8Array(raw),
          );
          return;
        }
        if (isOfficeSocket(ws.data)) {
          const officeData = ws.data;
          try {
            const message = JSON.parse(String(raw)) as {
              type?: string;
              cursor?: {
                sheetId?: string;
                cellRef?: string;
                blockId?: string;
              };
              updateBase64?: string;
            };
            if (message.type === "cursor" && message.cursor) {
              officeCollab?.updatePresence(
                officeData.officeDocumentId,
                officeData.officePeerId,
                {
                  ...(message.cursor.sheetId
                    ? { sheetId: message.cursor.sheetId }
                    : {}),
                  ...(message.cursor.cellRef
                    ? { cellRef: message.cursor.cellRef }
                    : {}),
                  ...(message.cursor.blockId
                    ? { blockId: message.cursor.blockId }
                    : {}),
                },
              );
            } else if (
              message.type === "yjs_update" &&
              typeof message.updateBase64 === "string"
            ) {
              void officeCollab?.applyYjsUpdate({
                documentId: officeData.officeDocumentId,
                actor: officeData.officeActor,
                updateBase64: message.updateBase64,
                senderPeerId: officeData.officePeerId,
              });
            } else if (
              message.type === "awareness" &&
              typeof message.updateBase64 === "string"
            ) {
              officeCollab?.applyAwarenessUpdate({
                documentId: officeData.officeDocumentId,
                actor: officeData.officeActor,
                updateBase64: message.updateBase64,
                senderPeerId: officeData.officePeerId,
              });
            }
          } catch {
            // Ignore malformed office frames.
          }
          return;
        }
        if (isGatewaySocket(ws.data)) {
          gatewaySocketMessage(
            ws as typeof ws & { data: GatewaySocketData },
            raw,
          );
          return;
        }
        if (!isProxiedStream(ws.data)) {
          channelSocket.message(asChannelSocket(ws), raw);
          return;
        }
        const stream = ws.data;
        const inward = stream.inward;
        const message = String(raw);
        // A click made the moment the screen appeared used to be lost here, before the socket to the
        // computer had finished opening. Held until it has, in order, and only that long.
        if (inward?.readyState === WebSocket.CONNECTING) {
          stream.early ??= [];
          if (stream.early.length < EARLY_INPUT_LIMIT)
            stream.early.push(message);
          return;
        }
        if (inward?.readyState !== WebSocket.OPEN) return;
        inward.send(message);
        // The screen's first confirmation: the frames let go before it can be said now. See `frameLetGo`.
        if (message === FRAME_RECEIVED && !stream.viewerConfirms) {
          stream.viewerConfirms = true;
          for (let i = 0; i < (stream.unsaidConfirms ?? 0); i += 1)
            inward.send(FRAME_RECEIVED);
          stream.unsaidConfirms = undefined;
        }
      },
      /** Room to the browser again: the frame held while it was busy goes now. */
      drain(ws) {
        if (isProxiedStream(ws.data))
          sendHeldFrame(ws as typeof ws & { data: StreamData });
      },
      close(ws, code, reason) {
        ws.data.remoteUnregister?.();
        ws.data.remoteUnregister = undefined;
        if (isBoardSocket(ws.data)) {
          void boardCollab?.leave(ws.data.boardId, ws.data.boardClientId);
          return;
        }
        if (isOfficeSocket(ws.data)) {
          officeCollab?.leave(ws.data.officeDocumentId, ws.data.officePeerId);
          return;
        }
        if (isGatewaySocket(ws.data)) {
          closeGatewaySocket(
            ws as typeof ws & { data: GatewaySocketData },
            code,
            reason,
          );
          return;
        }
        if (!isProxiedStream(ws.data)) {
          channelSocket.close(asChannelSocket(ws), code, reason);
          return;
        }
        clearTimeout(ws.data.heldRetry);
        ws.data.heldFrame = undefined;
        ws.data.inward?.close();
      },
    },
  });
  const local = serve<SocketData>(serveOptions("local"));
  const remoteServer = remoteGate
    ? serve<SocketData>(serveOptions("remote"))
    : undefined;
  return {
    port: local.port,
    ...(remoteServer ? { remotePort: remoteServer.port } : {}),
    async stop(closeActiveConnections = false) {
      await Promise.all([
        local.stop(closeActiveConnections),
        remoteServer?.stop(closeActiveConnections),
      ]);
    },
  };
}
