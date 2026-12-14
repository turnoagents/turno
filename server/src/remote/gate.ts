import type { MiddlewareHandler } from "hono";
import type { AppVariables, AuthenticatedActor } from "../auth/guards";
import type { RemoteSurfaceService } from "./service";
import {
  hostRefusal,
  markRemoteActor,
  markRemoteActorInPlace,
  surfaceOf,
  tunnelRefusal,
} from "./surface";

/**
 * The door on 3002 (#302).
 *
 * Every request is remote by construction: this gate is only ever called by the remote listener.
 * It checks the bridge's secret and the person/device it states, loads the device row, and hands the
 * app an actor this process signed. A request without the bridge secret is 401 and never becomes
 * local; a pending or revoked device is 401 even if the bridge is legitimate.
 */

/** Routes the app has that a remote surface must not expose. */
const BLOCKED = [
  "/internal",
  "/api/admin",
  "/api/install",
  "/api/desktop",
  "/api/host-access",
  "/api/recorder",
  "/api/remote",
  "/api/mcp",
  "/api/hermes-runs",
  "/api/worker",
  "/api/delivery/webhooks",
] as const;

export function blockedRemotePath(pathname: string): boolean {
  return BLOCKED.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

export type GatedRequest = {
  request: Request;
  actor: AuthenticatedActor;
  deviceId: string;
};

export function createRemoteBridgeGate(service: RemoteSurfaceService) {
  return async (request: Request): Promise<GatedRequest | Response> => {
    const refused = tunnelRefusal(request);
    if (refused)
      return Response.json(
        { error: refused, code: "tunnel_refused" },
        { status: 405 },
      );
    const host = hostRefusal(request, "remote", service.settings);
    if (host)
      return Response.json(
        { error: host, code: "host_refused" },
        { status: 421 },
      );
    const pathname = new URL(request.url).pathname;
    if (blockedRemotePath(pathname)) return new Response(null, { status: 404 });
    const grant = await service.authenticate(request);
    if (!grant)
      return Response.json(
        {
          error:
            "This request is not from the paired computer. Pair the phone and approve it on the computer first.",
          code: "bridge_not_authorized",
        },
        { status: 401 },
      );
    const upgrade =
      request.headers.get("upgrade")?.toLowerCase() === "websocket";
    return {
      request: upgrade
        ? markRemoteActorInPlace(request, grant.actor, grant.deviceId)
        : markRemoteActor(request, grant.actor, grant.deviceId),
      actor: grant.actor,
      deviceId: grant.deviceId,
    };
  };
}

/**
 * A route only the computer may call: registering/approving/revoking a device and getting the
 * bridge's endpoint secret. A phone never reaches these, and a remote request is refused whatever
 * its device status.
 */
export const requireLocalSurface: MiddlewareHandler<{
  Variables: AppVariables;
}> = async (context, next) => {
  if (surfaceOf(context) === "remote")
    return context.json(
      {
        error: "This can only be done on the computer.",
        code: "local_only",
      },
      403,
    );
  return next();
};
