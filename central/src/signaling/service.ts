import { authenticateUpgrade } from "../auth";
import type { TurnFailure } from "../turn/usage";
import { type RoomRole, SignalingRooms } from "./rooms";

/**
 * `openSignaling` (#302): the WebSocket side of the central.
 *
 * The account token is checked at the upgrade. The first frame must be `hello`, which names the
 * role and the computer; only then does the socket enter a room. Offer, answer, candidate and bye
 * are relayed verbatim to the other member; the central never parses SDP. Messages are capped at
 * 64 KiB and 30 per second; a room with nobody is closed after sixty seconds.
 */

export type SignalingData = {
  accountId: string;
  /** The signed role from the account token; the hello must match it. */
  tokenRole: RoomRole;
  tokenComputerId?: string;
  tokenDeviceId?: string;
  role?: RoomRole;
  computerId?: string;
  deviceId?: string;
  windowStartedAt: number;
  messages: number;
};

export type SignalingSocket = {
  data: SignalingData;
  send(data: string): void;
  close(code?: number, reason?: string): void;
};

/** One `RTCIceServer`, as the browser and the Mac consume it. */
export type IceServerDescription = {
  urls: string | string[];
  username?: string;
  credential?: string;
};

/** What the hello carries for one device: at least STUN, optionally TURN, and the quota refusal. */
export type IceServersHello = {
  iceServers: IceServerDescription[];
  turnLimit?: TurnFailure;
};

export type IceServersFor = (deviceId: string) => IceServersHello;

type UpgradeServer = {
  upgrade(request: Request, options: { data: SignalingData }): boolean;
};

const MAX_MESSAGE_BYTES = 64 * 1024;
const MAX_MESSAGES_PER_SECOND = 30;

function envelope(
  type: string,
  body: unknown,
  now: number,
  id?: string,
): string {
  return JSON.stringify({
    v: 1,
    type,
    ...(id ? { id } : {}),
    ts: now,
    body,
  });
}

export function openSignaling(options: {
  secret: string;
  allowedOrigin?: string;
  rooms?: SignalingRooms;
  now?: () => number;
  /** The same TURN store/secret the credential route uses; absent means no ICE servers. */
  iceServersFor?: IceServersFor;
}) {
  const rooms = options.rooms ?? new SignalingRooms();
  const now = options.now ?? Date.now;

  const originAllowed = (request: Request): boolean => {
    if (!options.allowedOrigin) return true;
    const origin = request.headers.get("origin");
    // A non-browser client has no Origin; the token is its credential.
    return origin === undefined || origin === options.allowedOrigin;
  };

  return {
    rooms,

    upgrade(request: Request, server: UpgradeServer): Response | boolean {
      const url = new URL(request.url);
      if (url.pathname !== "/v1/signal")
        return Response.json(
          { error: "Not found.", code: "not_found" },
          { status: 404 },
        );
      if (request.headers.get("upgrade")?.toLowerCase() !== "websocket")
        return Response.json(
          { error: "Expected a WebSocket upgrade.", code: "upgrade_required" },
          { status: 426 },
        );
      if (!originAllowed(request))
        return Response.json(
          { error: "Origin not allowed.", code: "origin_refused" },
          { status: 403 },
        );
      const identity = authenticateUpgrade(request, options.secret, now());
      if (!identity)
        return Response.json(
          { error: "Unauthorized.", code: "unauthorized" },
          { status: 401 },
        );
      const data: SignalingData = {
        accountId: identity.accountId,
        tokenRole: identity.role,
        ...(identity.computerId
          ? { tokenComputerId: identity.computerId }
          : {}),
        ...(identity.deviceId ? { tokenDeviceId: identity.deviceId } : {}),
        windowStartedAt: now(),
        messages: 0,
      };
      return server.upgrade(request, { data });
    },

    open(_ws: SignalingSocket): void {
      // Nothing until the first hello: a socket outside a room cannot relay.
    },

    message(ws: SignalingSocket, raw: string | Buffer): void {
      const at = now();
      if (at - ws.data.windowStartedAt >= 1_000) {
        ws.data.windowStartedAt = at;
        ws.data.messages = 0;
      }
      ws.data.messages++;
      if (ws.data.messages > MAX_MESSAGES_PER_SECOND) {
        ws.close(4429, "rate limited");
        return;
      }
      const size =
        typeof raw === "string" ? Buffer.byteLength(raw) : raw.byteLength;
      if (size > MAX_MESSAGE_BYTES) {
        ws.send(
          envelope(
            "error",
            { code: "message_too_large", message: "The message is too large." },
            at,
          ),
        );
        ws.close(4429, "message too large");
        return;
      }
      let message: Record<string, unknown>;
      try {
        message = JSON.parse(
          typeof raw === "string" ? raw : raw.toString("utf8"),
        ) as Record<string, unknown>;
      } catch {
        ws.send(
          envelope(
            "error",
            { code: "invalid_json", message: "Send JSON." },
            at,
          ),
        );
        return;
      }
      const type = message.type;
      const id = typeof message.id === "string" ? message.id : undefined;
      const body =
        message.body && typeof message.body === "object"
          ? (message.body as Record<string, unknown>)
          : {};
      if (message.v !== 1 || typeof type !== "string") {
        ws.send(
          envelope(
            "error",
            { code: "invalid_envelope", message: "Unsupported message." },
            at,
            id,
          ),
        );
        return;
      }

      if (!ws.data.role) {
        if (type !== "hello") {
          ws.send(
            envelope(
              "error",
              { code: "hello_required", message: "Say hello first." },
              at,
              id,
            ),
          );
          ws.close(4400, "hello required");
          return;
        }
        const role = body.role;
        const claimedDevice = body.deviceId;
        const claimedComputer = body.computerId ?? body.roomId;
        if (role !== "computer" && role !== "phone") {
          ws.send(
            envelope(
              "error",
              {
                code: "invalid_hello",
                message: "Name the role and the computer.",
              },
              at,
              id,
            ),
          );
          ws.close(4400, "invalid hello");
          return;
        }
        if (role !== ws.data.tokenRole) {
          ws.send(
            envelope(
              "error",
              {
                code: "role_mismatch",
                message: "This token was not issued for that role.",
              },
              at,
              id,
            ),
          );
          ws.close(4403, "role mismatch");
          return;
        }
        let computerId: string;
        let deviceId: string;
        if (role === "computer") {
          if (
            typeof claimedComputer !== "string" ||
            claimedComputer !== ws.data.tokenComputerId
          ) {
            ws.send(
              envelope(
                "error",
                {
                  code: "computer_mismatch",
                  message: "This token was not issued for that computer.",
                },
                at,
                id,
              ),
            );
            ws.close(4403, "computer mismatch");
            return;
          }
          computerId = claimedComputer;
          deviceId = claimedComputer;
        } else {
          if (
            typeof claimedDevice !== "string" ||
            claimedDevice !== ws.data.tokenDeviceId ||
            typeof claimedComputer !== "string" ||
            !claimedComputer
          ) {
            ws.send(
              envelope(
                "error",
                {
                  code: "phone_mismatch",
                  message: "This token was not issued for this phone.",
                },
                at,
                id,
              ),
            );
            ws.close(4403, "phone mismatch");
            return;
          }
          computerId = claimedComputer;
          deviceId = claimedDevice;
        }
        const joined = rooms.join({
          accountId: ws.data.accountId,
          computerId,
          role,
          deviceId,
          socket: ws,
          now: at,
        });
        ws.data.role = role;
        ws.data.computerId = computerId;
        ws.data.deviceId = deviceId;
        let ice: IceServersHello = { iceServers: [] };
        try {
          ice = options.iceServersFor?.(deviceId) ?? ice;
        } catch {
          // A TURN/device-id problem must not take the signaling socket down; STUN is still useful.
          ice = { iceServers: [] };
        }
        ws.send(
          envelope(
            "hello",
            {
              sessionId: joined.sessionId,
              peer: joined.peer,
              replaced: joined.replaced,
              iceServers: ice.iceServers,
              ...(ice.turnLimit ? { turnLimit: ice.turnLimit } : {}),
              protocol: 1,
              expiresAt: new Date(at + 60_000).toISOString(),
            },
            at,
            id,
          ),
        );
        return;
      }

      if (type === "offer" || type === "answer" || type === "candidate") {
        const relayed = rooms.relay(ws, JSON.stringify(message), at);
        if (!relayed.ok) {
          ws.send(
            envelope(
              "error",
              {
                code:
                  relayed.reason === "no_peer" ? "peer_absent" : "not_in_room",
                message:
                  relayed.reason === "no_peer"
                    ? "The other side is not connected yet."
                    : "Join a room first.",
              },
              at,
              id,
            ),
          );
        }
        return;
      }

      if (type === "bye") {
        const reason =
          typeof body.reason === "string" ? body.reason : "disconnected";
        rooms.relay(ws, JSON.stringify(message), at);
        rooms.leave(ws, at, reason);
        ws.close(1000, "bye");
        return;
      }

      ws.send(
        envelope(
          "error",
          { code: "unsupported_type", message: "Unsupported message type." },
          at,
          id,
        ),
      );
    },

    close(ws: SignalingSocket, _code?: number, reason?: string): void {
      rooms.leave(ws, now(), reason || "disconnected");
    },

    sweep(): number {
      return rooms.sweep(now());
    },
  };
}
