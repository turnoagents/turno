/**
 * The signalling socket, and the token that opens it.
 *
 * The central hands the page a short-lived token over the session it already has
 * (`POST /api/connect/signaling-token`, 120 s), and the socket is opened with it in the query. The
 * token is not the device's identity and not a credential for the computer: it only lets this page
 * join its own room long enough to exchange an offer, an answer and candidates. So it is asked for
 * again for every connection, which is what "expired" means here — a new connection, a new token,
 * never a retry with the old one.
 *
 * The room is the central's: the phone says who it is (`deviceId`) and which computer it wants
 * (`computerId`), and the central decides whether the two belong to the same person. Nothing about
 * the computer's content passes through here — only SDP and ICE candidates, which are metadata.
 */
import type { SignalingMessage, SignalingSocket } from "./link";

/** What the central answers with. */
export type SignalingCredentials = {
  token: string;
  /** Epoch milliseconds. */
  expiresAt: number;
  /** `wss://…`, the socket's address without the query. */
  signalingUrl: string;
};

export type SignalingFailure = {
  /**
   * `two-factor` is the account saying remote access is not open yet: the route answers 503 and the
   * screen offers to turn 2-step verification on, which is what unlocks it (#476).
   */
  kind: "signed-out" | "offline" | "refused" | "two-factor";
  message?: string;
};

/** The route that trades the page's session for a socket token. */
export const TOKEN_PATH = "/api/connect/signaling-token";

/**
 * A token for one connection.
 *
 * `post` is the page's own `fetch`, which carries the session cookie because the route is on the
 * PWA's own origin. A page with no session is `signed-out`, which the screen turns into "sign in
 * again" rather than a connection that never opens.
 */
export async function fetchSignalingToken(
  post: typeof fetch,
  deviceId: string,
): Promise<SignalingCredentials | SignalingFailure> {
  let response: Response;
  try {
    // The role and the device are what the token is for; the computer's id is not here on purpose,
    // because the central signs it once the room is known, not the page.
    response = await post(TOKEN_PATH, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ role: "phone", deviceId }),
    });
  } catch {
    return { kind: "offline" };
  }
  if (response.status === 401 || response.status === 403)
    return { kind: "signed-out" };
  if (response.status === 503) {
    const body = (await response.json().catch(() => undefined)) as
      | { code?: unknown; message?: unknown }
      | undefined;
    if (body?.code === "two_factor_required")
      return {
        kind: "two-factor",
        ...(typeof body.message === "string" ? { message: body.message } : {}),
      };
    return {
      kind: "refused",
      ...(typeof body?.message === "string" ? { message: body.message } : {}),
    };
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => undefined)) as
      | { message?: unknown }
      | undefined;
    return {
      kind: "refused",
      ...(typeof body?.message === "string" ? { message: body.message } : {}),
    };
  }
  const body = (await response.json().catch(() => undefined)) as
    | { token?: unknown; expiresAt?: unknown; signalingUrl?: unknown }
    | undefined;
  const token = typeof body?.token === "string" ? body.token : "";
  const signalingUrl =
    typeof body?.signalingUrl === "string" ? body.signalingUrl : "";
  if (!token || !signalingUrl) return { kind: "refused" };
  return {
    token,
    expiresAt: Number(body?.expiresAt ?? 0),
    signalingUrl,
  };
}

/** `<httpBase>` from the socket's address: the same host over https. */
export function httpBaseOf(signalingUrl: string): string {
  return signalingUrl.replace(/^ws/i, "http").replace(/\/+$/, "");
}

/** Whether a token is still worth using; a minute of margin covers the trip. */
export function tokenHolds(
  credentials: SignalingCredentials,
  now = Date.now(),
): boolean {
  return credentials.expiresAt === 0 || credentials.expiresAt - 60_000 > now;
}

/**
 * The socket, wrapped so the link can assign its handlers after it is created.
 *
 * The first frame is the `hello` the contract asks for, sent as soon as the socket opens: the
 * central will not route an offer from a connection that has not said who it is and which computer
 * it wants.
 */
export function openSignalingSocket(
  credentials: SignalingCredentials,
  hello: { deviceId: string; computerId: string },
  options: { socket?: (url: string) => WebSocket } = {},
): SignalingSocket {
  const url = `${credentials.signalingUrl}?token=${encodeURIComponent(credentials.token)}`;
  const socket = options.socket ? options.socket(url) : new WebSocket(url);
  const wrapper: SignalingSocket = {
    send: (message) => {
      if (socket.readyState !== WebSocket.OPEN) return;
      socket.send(JSON.stringify(message));
    },
    close: () => socket.close(),
    onMessage: undefined,
    onClose: undefined,
  };
  socket.onopen = () => {
    wrapper.send({
      v: 1,
      type: "hello",
      // The computer is not named here: the token carries the room and the id it was signed for,
      // and a `hello` that tried to name another one is refused by the central.
      body: {
        role: "phone",
        deviceId: hello.deviceId,
        // The token signs the account and the device, not a computer, so the phone names the
        // computer it chose; without it the central closes 4403 `phone_mismatch`.
        computerId: hello.computerId,
      },
    });
  };
  socket.onmessage = (event) => {
    let parsed: SignalingMessage | undefined;
    try {
      parsed = JSON.parse(String(event.data)) as SignalingMessage;
    } catch {
      return;
    }
    if (parsed) wrapper.onMessage?.(parsed);
  };
  socket.onclose = (event) => {
    wrapper.onClose?.(`signalling closed (${event.code})`);
  };
  socket.onerror = () => {
    wrapper.onClose?.("signalling error");
  };
  return wrapper;
}

/**
 * The route that lists the person's computers, with each key.
 *
 * It is the account server's, not the central's: the central's `/v1/computers` wants a bearer, and
 * the page must not hold a second credential. The server mints a short phone token for this account
 * and this device and relays the central's answer (#302, brief 2).
 */
export const COMPUTERS_PATH = "/api/connect/computers";

/**
 * The person's computers, as the account lists them.
 *
 * The key is the account's answer, and the phone pins it (`trust.ts`). A list that cannot be read is
 * not an empty list: an empty list would tell the screen "no computer yet", which is a different and
 * possibly untrue thing.
 */
export async function fetchComputers(
  get: typeof fetch,
  deviceId?: string,
): Promise<
  { computerId: string; name?: string; publicKey: string }[] | SignalingFailure
> {
  let response: Response;
  try {
    response = await get(
      `${COMPUTERS_PATH}${deviceId ? `?deviceId=${encodeURIComponent(deviceId)}` : ""}`,
    );
  } catch {
    return { kind: "offline" };
  }
  if (response.status === 401 || response.status === 403)
    return { kind: "signed-out" };
  if (response.status === 503) {
    const refusal = (await response.json().catch(() => undefined)) as
      | { code?: unknown; message?: unknown }
      | undefined;
    if (refusal?.code === "two_factor_required")
      return {
        kind: "two-factor",
        ...(typeof refusal.message === "string"
          ? { message: refusal.message }
          : {}),
      };
    return {
      kind: "refused",
      ...(typeof refusal?.message === "string"
        ? { message: refusal.message }
        : {}),
    };
  }
  if (!response.ok) return { kind: "refused" };
  const body = (await response.json().catch(() => undefined)) as
    | { computers?: unknown }
    | undefined;
  const list = Array.isArray(body?.computers) ? body.computers : [];
  const computers = list.flatMap((entry) => {
    if (typeof entry !== "object" || entry === null) return [];
    const record = entry as Record<string, unknown>;
    const computerId =
      typeof record.computerId === "string" ? record.computerId : "";
    const publicKey = keyOf(record.publicKeyJwk);
    // A computer with no key is one the phone cannot pin, so it is not offered: accepting it would
    // mean trusting whatever arrived next.
    if (!computerId || !publicKey) return [];
    return [
      {
        computerId,
        publicKey,
        ...(typeof record.name === "string" ? { name: record.name } : {}),
      },
    ];
  });
  return computers;
}

/**
 * The computer's key, as one stable string.
 *
 * The account sends a JWK (`{kty:"EC",crv:"P-256",x,y}`), and a JWK is a JSON object: two readings
 * of the same key can differ in field order, and comparing them as text would report a change that
 * did not happen. So the pin is `EC.P-256.<x>.<y>` — the same key, in an order the format fixes.
 */
export function keyOf(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const jwk = value as Record<string, unknown>;
  if (jwk.kty !== "EC" || jwk.crv !== "P-256") return undefined;
  const x = typeof jwk.x === "string" ? jwk.x : "";
  const y = typeof jwk.y === "string" ? jwk.y : "";
  if (!x || !y) return undefined;
  return `EC.P-256.${x}.${y}`;
}
