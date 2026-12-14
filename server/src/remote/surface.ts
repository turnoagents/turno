import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Context } from "hono";
import type { AuthenticatedActor } from "../auth/guards";

/**
 * The remote surface (#302), marked by the listener and never by a header the caller writes.
 *
 * THE 3002 LISTENER IS REMOTE BY CONSTRUCTION. There is no "local mode" on it, no fallback to the
 * local administrator, and no route that only exists because the peer is loopback. The bridge that
 * the Mac app runs is the only caller; it authenticates with a per-run secret and, after the
 * DataChannel's `auth-ok`, states which person and device the request is for. This module carries
 * that statement to the app and checks that it was written by this process, not by a client.
 */

export type Surface = "local" | "remote";

export type RemoteSurfaceSettings = {
  /** The port the Mac bridge delivers to; 3002 by default. */
  port: number;
  /** The logical name the phone opened; the Host must be exactly this on the remote surface. */
  host: string;
  /** The address the listener binds. Loopback by default; the bridge is on the same machine. */
  bind: string;
};

export type RemoteGrant = {
  actor: AuthenticatedActor;
  deviceId: string;
};

const SURFACE_HEADER = "x-openbot-surface";
const SURFACE_PROOF_HEADER = "x-openbot-surface-proof";
const ACTOR_HEADER = "x-openbot-remote-actor";
const ACTOR_PROOF_HEADER = "x-openbot-remote-actor-proof";

/** The bridge's own headers. They never reach the app after the gate; the app reads the actor. */
export const BRIDGE_SECRET_HEADER = "x-turno-remote";
export const BRIDGE_ENDPOINT_HEADER = "x-turno-endpoint";
export const BRIDGE_PERSON_HEADER = "x-turno-person";
export const BRIDGE_DEVICE_HEADER = "x-turno-device";

const FRONT_DOOR_PROOF = randomBytes(32).toString("base64url");

/**
 * A WebSocket upgrade cannot carry a copied request: Bun's `server.upgrade` needs the request the
 * socket arrived on. For those, the actor travels beside the request instead of in a header.
 */
const IN_PLACE = new WeakMap<Request, RemoteGrant>();

function clean(headers: Headers, names: readonly string[]): Headers {
  const next = new Headers(headers);
  for (const name of names) next.delete(name);
  return next;
}

/**
 * What the app sees: which listener accepted the request, with the caller's own claims removed.
 *
 * The bridge headers are removed here too: after the gate has checked the secret and the device,
 * the app gets the actor, not a header a route could mistake for one more thing to trust.
 */
export function markSurface(request: Request, surface: Surface): Request {
  const headers = clean(request.headers, [
    SURFACE_HEADER,
    SURFACE_PROOF_HEADER,
    ACTOR_HEADER,
    ACTOR_PROOF_HEADER,
    BRIDGE_SECRET_HEADER,
    BRIDGE_ENDPOINT_HEADER,
    BRIDGE_PERSON_HEADER,
    BRIDGE_DEVICE_HEADER,
  ]);
  headers.set(SURFACE_HEADER, surface);
  headers.set(SURFACE_PROOF_HEADER, FRONT_DOOR_PROOF);
  return new Request(request, { headers });
}

/** The request the app gets once the gate has resolved the actor. */
export function markRemoteActor(
  request: Request,
  actor: AuthenticatedActor,
  deviceId: string,
): Request {
  const headers = clean(request.headers, [
    SURFACE_HEADER,
    SURFACE_PROOF_HEADER,
    ACTOR_HEADER,
    ACTOR_PROOF_HEADER,
    BRIDGE_SECRET_HEADER,
    BRIDGE_ENDPOINT_HEADER,
    BRIDGE_PERSON_HEADER,
    BRIDGE_DEVICE_HEADER,
    // A phone's session cookie and device credential must not reach the local server.
    "cookie",
    "authorization",
    "origin",
    "referer",
    "sec-fetch-site",
    "x-forwarded-for",
    "x-forwarded-host",
  ]);
  headers.set(SURFACE_HEADER, "remote");
  headers.set(SURFACE_PROOF_HEADER, FRONT_DOOR_PROOF);
  const payload = Buffer.from(JSON.stringify({ actor, deviceId })).toString(
    "base64url",
  );
  headers.set(ACTOR_HEADER, payload);
  headers.set(
    ACTOR_PROOF_HEADER,
    createHmac("sha256", FRONT_DOOR_PROOF).update(payload).digest("base64url"),
  );
  return new Request(request, { headers });
}

export function markRemoteActorInPlace(
  request: Request,
  actor: AuthenticatedActor,
  deviceId: string,
): Request {
  IN_PLACE.set(request, { actor, deviceId });
  return request;
}

export function requestSurface(request: Request): Surface {
  if (IN_PLACE.has(request)) return "remote";
  const proof = request.headers.get(SURFACE_PROOF_HEADER);
  if (proof === null || proof !== FRONT_DOOR_PROOF) return "local";
  return request.headers.get(SURFACE_HEADER) === "remote" ? "remote" : "local";
}

export function surfaceOf(context: Context): Surface {
  return requestSurface(context.req.raw);
}

function actor(value: unknown): AuthenticatedActor | null {
  try {
    const parsed =
      typeof value === "string"
        ? (JSON.parse(
            Buffer.from(value, "base64url").toString("utf8"),
          ) as unknown)
        : value;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      return null;
    const record = parsed as Record<string, unknown>;
    const id = record.id;
    const name = record.name;
    const email = record.email;
    const role = record.role;
    if (typeof id !== "string" || !id) return null;
    if (typeof name !== "string" || !name) return null;
    if (typeof email !== "string" || !email) return null;
    if (role !== "admin" && role !== "user") return null;
    return { id, name, email, role };
  } catch {
    return null;
  }
}

/**
 * The actor this front door proved for a remote request, or null.
 *
 * The proof is the process's own secret, so a request built in-process or forwarded by another
 * server cannot pretend to be this one. A request without it is local, which is the shape every
 * existing test and internal call has.
 */
function grantOf(request: Request): RemoteGrant | null {
  const inPlace = IN_PLACE.get(request);
  if (inPlace) return inPlace;
  if (requestSurface(request) !== "remote") return null;
  const payload = request.headers.get(ACTOR_HEADER);
  const proof = request.headers.get(ACTOR_PROOF_HEADER);
  if (!payload || !proof) return null;
  const expected = createHmac("sha256", FRONT_DOOR_PROOF)
    .update(payload)
    .digest("base64url");
  const given = Buffer.from(proof);
  const wanted = Buffer.from(expected);
  if (given.length !== wanted.length || !timingSafeEqual(given, wanted))
    return null;
  try {
    const parsed = JSON.parse(
      Buffer.from(payload, "base64url").toString("utf8"),
    ) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      return null;
    const record = parsed as Record<string, unknown>;
    const actorValue = record.actor;
    const deviceId = record.deviceId;
    if (typeof deviceId !== "string" || !deviceId) return null;
    const parsedActor = actor(actorValue);
    return parsedActor ? { actor: parsedActor, deviceId } : null;
  } catch {
    return null;
  }
}

export function trustedRemoteActor(
  request: Request,
): AuthenticatedActor | null {
  return grantOf(request)?.actor ?? null;
}

export function trustedRemoteDevice(request: Request): string | null {
  return grantOf(request)?.deviceId ?? null;
}

/** The bridge may state a person and a device; only the gate reads these. */
export function bridgeIdentity(request: Request): {
  secret: string | null;
  endpointId: string | null;
  personId: string | null;
  deviceId: string | null;
} {
  return {
    secret: request.headers.get(BRIDGE_SECRET_HEADER),
    endpointId: request.headers.get(BRIDGE_ENDPOINT_HEADER),
    personId: request.headers.get(BRIDGE_PERSON_HEADER),
    deviceId: request.headers.get(BRIDGE_DEVICE_HEADER),
  };
}

function hostName(request: Request): string | null {
  const raw = request.headers.get("host")?.trim().toLowerCase();
  if (!raw) return null;
  const match = /^(\[[0-9a-f:.]+\]|[a-z0-9._-]+)(?::\d{1,5})?$/.exec(raw);
  return match?.[1]?.replace(/\.+$/, "") ?? null;
}

/**
 * The Host rule: the logical name is accepted only on the listener that owns it, and the remote
 * listener accepts no other name. A `Host: 127.0.0.1` that arrives through the bridge is 421.
 */
export function hostRefusal(
  request: Request,
  surface: Surface,
  remote: Pick<RemoteSurfaceSettings, "host">,
): string | null {
  const host = hostName(request);
  if (host === null) return "This Turno does not answer without a Host.";
  if (surface === "remote")
    return host === remote.host
      ? null
      : `This Turno only answers at ${remote.host} remotely.`;
  return host === remote.host
    ? `This Turno answers at ${remote.host} only through its remote surface.`
    : null;
}

/** A remote surface is an HTTP app, not a proxy; it has no reason to accept CONNECT. */
export function tunnelRefusal(request: Request): string | null {
  return request.method.toUpperCase() === "CONNECT"
    ? "This server does not accept CONNECT."
    : null;
}
