import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import type { AuthenticatedActor } from "../auth/guards";
import {
  MAX_PENDING_DEVICES,
  PENDING_WINDOW_MS,
  type RemoteDevice,
  type RemoteStore,
} from "./devices";
import { bridgeIdentity, type RemoteSurfaceSettings } from "./surface";

/**
 * Who the 3002 bridge is speaking for (#302).
 *
 * The Mac app authenticates the phone on the DataChannel and only then states the person and the
 * device to this server. The bridge presents a per-run secret; the backend loads the device row and
 * refuses a pending, revoked or mismatched device on every request. The phone's credential and
 * cookie never reach this layer.
 *
 * THE SECRET IS NOT AN ADMINISTRATOR. It authenticates the bridge, not a person: a request still
 * needs an approved device row for the person it names, and the 3002 routes are the app's, not the
 * local or admin ones.
 */

export type RemoteActor = AuthenticatedActor;

export type RemoteDeviceView = {
  id: string;
  name: string;
  system: string;
  city: string | null;
  publicKeyThumbprint: string;
  status: RemoteDevice["status"];
  /** True when an existing phone came back with a new key and waits for a new approval. */
  keyChanged: boolean;
  /** The last transport the bridge reported, or null before the first connection. */
  lastRoute: RemoteDevice["lastRoute"];
  /** The approved device that allowed this one, when it was not the computer's window. */
  approvedByDeviceId: string | null;
  createdAt: string;
  approvedAt: string | null;
  lastSeenAt: string | null;
  revokedAt: string | null;
};

export type RemoteFailure = {
  ok: false;
  status: 400 | 401 | 403 | 404 | 409 | 422 | 429;
  code: string;
  message: string;
};

export type RemoteResult<T> = { ok: true; value: T } | RemoteFailure;

export type RemoteSurfaceService = {
  settings: RemoteSurfaceSettings;
  ready(): Promise<void>;
  close(): Promise<void>;
  /**
   * Local-only: the bridge registers the hash of a secret it generated and keeps in memory. The
   * server never sees, returns or logs the secret itself.
   */
  registerEndpoint(
    actor: { id: string },
    input: unknown,
  ): Promise<RemoteResult<{ endpointId: string; createdAt: string }>>;
  /**
   * Validates the bridge secret and the person/device it states; null is a 401. The secret is
   * checked before the device row is read.
   */
  authenticate(request: Request): Promise<{
    actor: RemoteActor;
    deviceId: string;
  } | null>;
  /** Local-only: the Mac app registers a device it just paired. */
  registerDevice(
    actor: { id: string },
    input: unknown,
  ): Promise<RemoteResult<RemoteDeviceView>>;
  list(actor: { id: string }): Promise<RemoteDeviceView[]>;
  get(
    actor: { id: string },
    deviceId: string,
  ): Promise<RemoteDeviceView | null>;
  approve(
    actor: { id: string },
    deviceId: string,
    byDeviceId?: string,
  ): Promise<RemoteResult<RemoteDeviceView>>;
  resume(
    actor: { id: string },
    deviceId: string,
  ): Promise<RemoteResult<RemoteDeviceView>>;
  refuse(
    actor: { id: string },
    deviceId: string,
  ): Promise<RemoteResult<RemoteDeviceView>>;
  /** The bridge reports the path it actually used; idempotent and local to the device. */
  setRoute(deviceId: string, route: RemoteDevice["lastRoute"]): Promise<void>;
  /** The person's remote switch. */
  remoteAccess(actor: { id: string }): Promise<{ enabled: boolean }>;
  /** Marks requests older than ten minutes as refused; returns how many. */
  expirePending(actor: { id: string }, before: Date): Promise<number>;
  setRemoteAccess(
    actor: { id: string },
    enabled: boolean,
  ): Promise<{ enabled: boolean }>;
  pause(
    actor: { id: string },
    deviceId: string,
  ): Promise<RemoteResult<RemoteDeviceView>>;
  revoke(
    actor: { id: string },
    deviceId: string,
  ): Promise<RemoteResult<RemoteDeviceView>>;
};

const MAX_NAME = 80;
const MAX_ID = 200;

function failure(
  status: RemoteFailure["status"],
  code: string,
  message: string,
): RemoteFailure {
  return { ok: false, status, code, message };
}

function view(device: RemoteDevice): RemoteDeviceView {
  return {
    id: device.id,
    name: device.name,
    system: device.system ?? "",
    city: device.city ?? null,
    publicKeyThumbprint: device.publicKeyThumbprint,
    status: device.status,
    keyChanged: Boolean(device.keyChanged),
    lastRoute: device.lastRoute ?? null,
    approvedByDeviceId: device.approvedByDeviceId ?? null,
    createdAt: device.createdAt,
    approvedAt: device.approvedAt,
    lastSeenAt: device.lastSeenAt,
    revokedAt: device.revokedAt,
  };
}

function text(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const clean = value.trim();
  return clean.length > 0 && clean.length <= max ? clean : null;
}

function sameHash(left: string, right: string): boolean {
  const a = Buffer.from(left, "hex");
  const b = Buffer.from(right, "hex");
  return a.length === 32 && b.length === 32 && timingSafeEqual(a, b);
}

function hashSecret(secret: string): string {
  return createHash("sha256").update(secret).digest("hex");
}

export function createRemoteSurfaceService(options: {
  settings: RemoteSurfaceSettings;
  store: RemoteStore;
  /** The person a `X-Turno-Person` id belongs to, or null when that account is gone. */
  actorFor: (userId: string) => Promise<RemoteActor | null>;
}): RemoteSurfaceService {
  const service: RemoteSurfaceService = {
    settings: options.settings,

    async ready() {
      await options.store.ready();
      // A server restart is a new bridge run. The old secret must not survive it.
      await options.store.clearEndpoints();
    },

    async close() {
      await options.store.close();
    },

    async registerEndpoint(actor, input) {
      if (!input || typeof input !== "object" || Array.isArray(input))
        return failure(400, "invalid_body", "Send the secret hash.");
      const secretHash = text(
        (input as Record<string, unknown>).secretHash,
        64,
      );
      if (!secretHash || !/^[0-9a-f]{64}$/i.test(secretHash))
        return failure(
          422,
          "secret_hash_invalid",
          "The secret hash must be a SHA-256 hex digest.",
        );
      const endpointId = randomUUID();
      const created = await options.store.createEndpoint({
        id: endpointId,
        secretHash: secretHash.toLowerCase(),
      });
      void actor;
      return {
        ok: true,
        value: {
          endpointId,
          createdAt: created.createdAt,
        },
      };
    },

    async authenticate(request) {
      const identity = bridgeIdentity(request);
      if (!identity.endpointId || !identity.secret) return null;
      if (!identity.personId || !identity.deviceId) return null;
      const endpoint = await options.store.endpoint(identity.endpointId);
      if (!endpoint) return null;
      if (!sameHash(endpoint.secretHash, hashSecret(identity.secret)))
        return null;
      const device = await options.store.device(identity.deviceId);
      if (!device) return null;
      if (device.userId !== identity.personId) return null;
      if (device.status !== "approved") return null;
      if (options.store.remoteAccess) {
        const access = await options.store.remoteAccess(device.userId);
        if (!access.enabledAt) return null;
      }
      const actor = await options.actorFor(identity.personId);
      if (!actor || actor.id !== identity.personId) return null;
      // The bridge reports the path the selected ICE pair took. Only the two known values are
      // recorded; anything else is a malformed report and changes nothing.
      const route = request.headers.get("x-turno-route");
      if (route === "direct" || route === "relay") {
        void options.store.setRoute?.(device.id, route).catch(() => undefined);
      }
      void options.store
        .touchEndpoint(identity.endpointId)
        .catch(() => undefined);
      void options.store.touchDevice(device.id).catch(() => undefined);
      return { actor, deviceId: device.id };
    },

    async registerDevice(actor, input) {
      if (!input || typeof input !== "object" || Array.isArray(input))
        return failure(
          400,
          "invalid_body",
          "Send the device's id, name and key thumbprint.",
        );
      const body = input as Record<string, unknown>;
      const id = text(body.id, MAX_ID);
      const name = text(body.name, MAX_NAME);
      const system = text(body.system, 60) ?? "";
      const city = text(body.city, 80);
      const rawThumbprint = text(body.publicKeyThumbprint, MAX_ID);
      if (!id)
        return failure(422, "device_id_invalid", "The device id is missing.");
      if (!name)
        return failure(
          422,
          "device_name_invalid",
          "Give the phone a name of up to 80 characters.",
        );
      if (!rawThumbprint)
        return failure(
          400,
          "device_key_missing",
          "The device's public key thumbprint is missing.",
        );
      const thumbprint = rawThumbprint.toLowerCase();
      if (!/^[0-9a-f]{64}$/.test(thumbprint))
        return failure(
          422,
          "device_key_invalid",
          "The device's public key thumbprint must be a SHA-256 hex digest.",
        );
      const previous = await options.store.device(id);
      if (previous && previous.userId !== actor.id)
        return failure(
          409,
          "device_owned",
          "This phone id already belongs to another account.",
        );
      const sameKey =
        previous?.publicKeyThumbprint.toLowerCase() === thumbprint;
      /*
       * THE KEY IS THE DEVICE'S IDENTITY. An approved phone that comes back with another key is a
       * new request, not the same phone: the row goes back to `pending` with the new key, and the
       * person approves it again. A revoked phone stays revoked; a new id starts pending.
       */
      let status: RemoteDevice["status"] = "pending";
      let keyChanged = false;
      if (previous) {
        if (previous.status === "revoked") {
          status = "revoked";
          keyChanged = Boolean(previous.keyChanged);
        } else if (sameKey) {
          status = previous.status;
          keyChanged = Boolean(previous.keyChanged);
        } else {
          status = "pending";
          keyChanged = true;
        }
      }
      /*
       * A WAITING REQUEST IS THE PHONE'S SECOND FACTOR, SO IT HAS A CEILING (28/11). A stolen
       * password can open a new device id per attempt; without a cap the screen fills with
       * "Permitir" and the person cannot tell which one is theirs.
       *
       * Per device: one pending key change at a time. The same key is idempotent (a retry), and a
       * request older than the ten-minute window may be replaced. Per account: MAX_PENDING_DEVICES
       * distinct devices. Approving or refusing one makes room for the next.
       */
      if (
        status === "pending" &&
        !(
          previous?.status === "pending" &&
          previous.publicKeyThumbprint.toLowerCase() === thumbprint
        )
      ) {
        const at = Date.now();
        if (
          previous?.status === "pending" &&
          previous.publicKeyThumbprint.toLowerCase() !== thumbprint &&
          Date.parse(previous.createdAt) + PENDING_WINDOW_MS > at
        )
          return failure(
            429,
            "device_pending",
            "This phone already has a request waiting for approval.",
          );
        const waiting = (await options.store.listDevices(actor.id)).filter(
          (candidate) =>
            candidate.id !== id &&
            candidate.status === "pending" &&
            Date.parse(candidate.createdAt) + PENDING_WINDOW_MS > at,
        );
        if (waiting.length >= MAX_PENDING_DEVICES)
          return failure(
            429,
            "too_many_pending",
            "This computer already has phones waiting for approval. Approve or refuse one first.",
          );
      }
      const device = await options.store.upsertDevice({
        id,
        userId: actor.id,
        name,
        system,
        ...(city ? { city } : {}),
        publicKeyThumbprint: thumbprint,
        status,
        keyChanged,
      });
      return { ok: true, value: view(device) };
    },

    async list(actor) {
      return (await options.store.listDevices(actor.id)).map(view);
    },

    async get(actor, deviceId) {
      const device = await options.store.device(deviceId);
      return device && device.userId === actor.id ? view(device) : null;
    },

    async approve(actor, deviceId, byDeviceId) {
      const device = await options.store.approve(
        actor.id,
        deviceId,
        byDeviceId,
      );
      return device
        ? { ok: true, value: view(device) }
        : failure(
            404,
            "device_not_found",
            "There is no such phone waiting on this computer.",
          );
    },

    async resume(actor, deviceId) {
      const device = options.store.resume
        ? await options.store.resume(actor.id, deviceId)
        : await options.store.approve(actor.id, deviceId);
      return device
        ? { ok: true, value: view(device) }
        : failure(
            404,
            "device_not_found",
            "There is no paused phone on this computer.",
          );
    },

    async refuse(actor, deviceId) {
      const device = options.store.refuse
        ? await options.store.refuse(actor.id, deviceId)
        : await options.store.revoke(actor.id, deviceId);
      return device
        ? { ok: true, value: view(device) }
        : failure(
            404,
            "device_not_found",
            "There is no such phone waiting on this computer.",
          );
    },

    async setRoute(deviceId, route) {
      if (!route) return;
      await options.store.setRoute?.(deviceId, route);
    },

    async remoteAccess(actor) {
      const access = await options.store.remoteAccess?.(actor.id);
      return { enabled: access ? Boolean(access.enabledAt) : true };
    },

    async expirePending(actor, before) {
      return (await options.store.expirePending?.(actor.id, before)) ?? 0;
    },

    async setRemoteAccess(actor, enabled) {
      const access = await options.store.setRemoteAccess?.(actor.id, enabled);
      return { enabled: access ? Boolean(access.enabledAt) : enabled };
    },

    async pause(actor, deviceId) {
      const device = await options.store.pause(actor.id, deviceId);
      return device
        ? { ok: true, value: view(device) }
        : failure(
            404,
            "device_not_found",
            "There is no such phone on this computer.",
          );
    },

    async revoke(actor, deviceId) {
      const device = await options.store.revoke(actor.id, deviceId);
      return device
        ? { ok: true, value: view(device) }
        : failure(
            404,
            "device_not_found",
            "There is no such phone on this computer.",
          );
    },
  };

  return service;
}
