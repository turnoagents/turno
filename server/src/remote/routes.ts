import type { Context, MiddlewareHandler } from "hono";
import { Hono } from "hono";
import type { AppVariables } from "../auth/guards";
import { requireLocalSurface } from "./gate";
import type { RemoteFailure, RemoteSurfaceService } from "./service";
import { closeRemoteSockets } from "./sockets";

/**
 * The local side of the remote surface (#302).
 *
 * The Mac app registers the phone it paired, lists devices, approves and revokes. The bridge asks
 * here for its endpoint secret before it starts delivering to 3002. All of it is 3001-only, with the
 * computer's own sign-in and install token; a phone never reaches these routes, and 3002 does not
 * expose them.
 */

function answer(
  context: Context<{ Variables: AppVariables }>,
  failure: RemoteFailure,
) {
  return context.json(
    { error: failure.message, code: failure.code },
    failure.status,
  );
}

export function createRemoteSurfaceRoutes(options: {
  service: RemoteSurfaceService;
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
}) {
  const routes = new Hono<{ Variables: AppVariables }>();

  routes.post(
    "/endpoint",
    requireLocalSurface,
    options.requireUser,
    async (context) => {
      const body = await context.req.json().catch(() => null);
      const result = await options.service.registerEndpoint(
        context.var.actor,
        body,
      );
      return result.ok
        ? context.json(result.value, 201)
        : answer(context, result);
    },
  );

  routes.get(
    "/devices",
    requireLocalSurface,
    options.requireUser,
    async (context) =>
      context.json({ devices: await options.service.list(context.var.actor) }),
  );

  routes.get(
    "/devices/:deviceId",
    requireLocalSurface,
    options.requireUser,
    async (context) => {
      const device = await options.service.get(
        context.var.actor,
        context.req.param("deviceId"),
      );
      return device
        ? context.json({ device })
        : context.json(
            {
              error: "There is no such phone on this computer.",
              code: "device_not_found",
            },
            404,
          );
    },
  );

  routes.post(
    "/devices",
    requireLocalSurface,
    options.requireUser,
    async (context) => {
      const body = await context.req.json().catch(() => null);
      const result = await options.service.registerDevice(
        context.var.actor,
        body,
      );
      return result.ok
        ? context.json({ device: result.value }, 201)
        : answer(context, result);
    },
  );

  routes.post(
    "/devices/:deviceId/approve",
    requireLocalSurface,
    options.requireUser,
    async (context) => {
      const result = await options.service.approve(
        context.var.actor,
        context.req.param("deviceId"),
      );
      return result.ok
        ? context.json({ device: result.value })
        : answer(context, result);
    },
  );

  routes.post(
    "/devices/:deviceId/pause",
    requireLocalSurface,
    options.requireUser,
    async (context) => {
      const deviceId = context.req.param("deviceId");
      const result = await options.service.pause(context.var.actor, deviceId);
      if (!result.ok) return answer(context, result);
      closeRemoteSockets(deviceId, 4401, "device paused");
      return context.json({ device: result.value });
    },
  );

  routes.post(
    "/devices/:deviceId/revoke",
    requireLocalSurface,
    options.requireUser,
    async (context) => {
      const deviceId = context.req.param("deviceId");
      const result = await options.service.revoke(context.var.actor, deviceId);
      if (!result.ok) return answer(context, result);
      closeRemoteSockets(deviceId, 4403, "device revoked");
      return context.json({ device: result.value });
    },
  );

  return routes;
}
