/**
 * The computer's side of the "Access from a phone" screen (#302).
 *
 * The screen asks one question — who may reach this computer from a phone, and may they right now —
 * and this router answers it in the screen's own shape. It is not the central's list and it is not
 * the bridge's registry: the authority is this server, in front of the devices the Mac approved.
 *
 * TWO SURFACES, TWO RULES. The computer's own window may do everything. An **approved phone** may
 * read the list — it is useful to see who else is connected — but since 28/11 it may not approve or
 * refuse a request: the approval of a new phone is the second factor, so it must happen on the
 * computer itself (and never on the web, whose request reaches this router as local). Pause, resume
 * and revoke stay local too, and so does the remote switch.
 *
 * THE SWITCH IS ONE LOCAL ACTION SINCE 28/11. The account's 2FA is optional and the gate for a new
 * phone is the approval on this computer, so `POST /remote` sets the flag without an attestation;
 * `DELETE /remote` remains the emergency exit and closes every open channel. Both are local only.
 */

import type { Context, MiddlewareHandler } from "hono";
import { Hono } from "hono";
import type { AppVariables } from "../auth/guards";
import { PENDING_WINDOW_MS } from "./devices";
import { disableRemoteForPerson } from "./disable";
import { requireLocalSurface } from "./gate";
import type { RemoteSurfaceService } from "./service";
import { closeRemoteSockets } from "./sockets";
import { surfaceOf, trustedRemoteDevice } from "./surface";

/** How long a request waits before it is refused by the clock. Same window as the supervisor. */

type PhoneRoute = "direct" | "relay" | "paused";
type PhoneState = "approved" | "paused";

type PhoneDevice = {
  id: string;
  name: string;
  system: string;
  lastSeenAt: string;
  route: PhoneRoute;
  /** The stored state, beside the route: a paused phone is not an offline one. */
  state: PhoneState;
};

type PhoneRequest = {
  id: string;
  name: string;
  system: string;
  city?: string;
  /** True when this is a known phone whose key changed: the screen says "new key". */
  keyChanged?: boolean;
  expiresAt: string;
};

type PhoneList = {
  pending: PhoneRequest | null;
  devices: PhoneDevice[];
};

function answer(
  context: Context<{ Variables: AppVariables }>,
  status: 401 | 403 | 404 | 409 | 422 | 503,
  code: string,
  message: string,
) {
  return context.json({ error: message, code }, status);
}

/** A local request, or one from a phone the bridge proved. */
const localOrDevice: MiddlewareHandler<{ Variables: AppVariables }> = async (
  context,
  next,
) => {
  if (surfaceOf(context) === "local") return next();
  return trustedRemoteDevice(context.req.raw)
    ? next()
    : answer(
        context,
        403,
        "device_not_approved",
        "Only an approved phone may do this.",
      );
};

function listOf(
  rows: Awaited<ReturnType<RemoteSurfaceService["list"]>>,
  now: Date,
): PhoneList {
  let pending: PhoneRequest | null = null;
  const devices: PhoneDevice[] = [];
  for (const row of rows) {
    if (row.status === "pending") {
      const expiresAt = new Date(Date.parse(row.createdAt) + PENDING_WINDOW_MS);
      if (expiresAt.getTime() <= now.getTime()) continue;
      // The oldest waiting request is the one the screen shows; a second is a queue, not a choice.
      if (!pending)
        pending = {
          id: row.id,
          name: row.name,
          system: row.system || "Unknown",
          ...(row.city ? { city: row.city } : {}),
          ...(row.keyChanged ? { keyChanged: true } : {}),
          expiresAt: expiresAt.toISOString(),
        };
      continue;
    }
    if (row.status !== "approved" && row.status !== "paused") continue;
    devices.push({
      id: row.id,
      name: row.name,
      system: row.system || "Unknown",
      lastSeenAt: row.lastSeenAt ?? row.approvedAt ?? row.createdAt,
      route: row.status === "paused" ? "paused" : (row.lastRoute ?? "direct"),
      state: row.status,
    });
  }
  devices.sort((a, b) => Date.parse(b.lastSeenAt) - Date.parse(a.lastSeenAt));
  return { pending, devices };
}

export function createPhoneAccessRoutes(options: {
  service: RemoteSurfaceService;
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
  now?: () => number;
}): Hono<{ Variables: AppVariables }> {
  const routes = new Hono<{ Variables: AppVariables }>();
  const now = options.now ?? Date.now;
  routes.use("/*", options.requireUser);

  routes.get("/", localOrDevice, async (context) => {
    const actor = context.var.actor;
    await options.service.expirePending(
      actor,
      new Date(now() - PENDING_WINDOW_MS),
    );
    return context.json(
      listOf(await options.service.list(actor), new Date(now())),
    );
  });

  routes.get("/remote", requireLocalSurface, async (context) =>
    context.json(await options.service.remoteAccess(context.var.actor)),
  );

  /*
   * THE SWITCH IS LOCAL AND DOES NOT ASK FOR A CODE (28/11, CEO). The account's 2FA is optional; the
   * gate for a new phone is the approval on this computer, so turning the computer's remote access
   * on is one local action. The phone's bridge reaches 3002, never this listener.
   */
  routes.post("/remote", requireLocalSurface, async (context) =>
    context.json(
      await options.service.setRemoteAccess(context.var.actor, true),
    ),
  );

  /** Emergency exit: no code, and every open phone socket closes with it. */
  routes.delete("/remote", requireLocalSurface, async (context) => {
    await disableRemoteForPerson(
      options.service,
      context.var.actor.id,
      "remote access turned off",
    );
    return context.json({ enabled: false });
  });

  /*
   * THE APPROVAL IS THE COMPUTER'S OWN ACT (28/11, CEO). It is the phone's second factor, so a
   * request from the phone's channel, from the web or from another approved phone must be refused.
   * `requireLocalSurface` is the same lock the pause/revoke routes use; the phone's bridge reaches
   * 3002, never 3001.
   */
  routes.post("/:id/approve", requireLocalSurface, async (context) => {
    const result = await options.service.approve(
      context.var.actor,
      context.req.param("id") ?? "",
    );
    return result.ok
      ? context.json({ device: result.value })
      : context.json(
          { error: result.message, code: result.code },
          result.status,
        );
  });

  routes.post("/:id/refuse", requireLocalSurface, async (context) => {
    const result = await options.service.refuse(
      context.var.actor,
      context.req.param("id") ?? "",
    );
    return result.ok
      ? context.json({ device: result.value })
      : context.json(
          { error: result.message, code: result.code },
          result.status,
        );
  });

  routes.post("/:id/pause", requireLocalSurface, async (context) => {
    const deviceId = context.req.param("id") ?? "";
    const result = await options.service.pause(context.var.actor, deviceId);
    if (!result.ok)
      return context.json(
        { error: result.message, code: result.code },
        result.status,
      );
    closeRemoteSockets(deviceId, 4401, "device paused");
    return context.json({ device: result.value });
  });

  routes.post("/:id/resume", requireLocalSurface, async (context) => {
    const result = await options.service.resume(
      context.var.actor,
      context.req.param("id") ?? "",
    );
    return result.ok
      ? context.json({ device: result.value })
      : context.json(
          { error: result.message, code: result.code },
          result.status,
        );
  });

  routes.delete("/:id", requireLocalSurface, async (context) => {
    const deviceId = context.req.param("id") ?? "";
    const result = await options.service.revoke(context.var.actor, deviceId);
    if (!result.ok)
      return context.json(
        { error: result.message, code: result.code },
        result.status,
      );
    closeRemoteSockets(deviceId, 4403, "device revoked");
    return context.json({ device: result.value });
  });

  return routes;
}
