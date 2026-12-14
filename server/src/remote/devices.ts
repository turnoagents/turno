import { SQL } from "bun";
import { addressOf } from "../db/client";

/**
 * The devices the Mac app has paired, and the bridge endpoints that may speak for them (#302).
 *
 * THE SERVER KEEPS A COPY, NOT THE AUTHORITY. The Mac app approves with local presence and holds the
 * phone's credential; this table exists so every request through 3002 can be checked against a row
 * that says `approved` and not `revoked`. Revoking is one update, effective on the next request.
 *
 * THE ENDPOINT ROW IS THE BRIDGE'S DOOR. A per-run secret is stored as a hash; the bridge sends the
 * secret and its endpoint id on every request. A local process that finds 3002 does not have it.
 */
export type RemoteDeviceStatus = "pending" | "approved" | "paused" | "revoked";

/// How long a pending request may be approved. The GET/list path expires older ones; the approve
/// path must refuse them too, or calling approve by id would accept a request the screen no longer
/// offers.
export const PENDING_WINDOW_MS = 10 * 60 * 1000;

/**
 * How many phones may wait for approval at once on one account (28/11).
 *
 * The phone's second factor is the approval on the computer, so a stolen password must not be able
 * to fill the screen with requests: each new device id is one "Permitir" and the person cannot tell
 * which one is theirs. The cap is per account; a single device is capped separately (one pending
 * request at a time in `registerDevice`), and the ten-minute window retires what nobody answered.
 */
export const MAX_PENDING_DEVICES = 3;

export type RemoteRoute = "direct" | "relay";

export type RemoteDevice = {
  id: string;
  userId: string;
  name: string;
  /** The phone's own label, `iOS 19` / `Android 16`; empty when it did not say. */
  system?: string;
  /** A coarse city from the central by IP; absent when unknown. */
  city?: string | null;
  publicKeyThumbprint: string;
  status: RemoteDeviceStatus;
  /** True when a known device came back with a different key and must be approved again. */
  keyChanged?: boolean;
  endpointId: string | null;
  /** The last transport the phone used; null until it connects once. */
  lastRoute?: RemoteRoute | null;
  /** The approved device that allowed this one, when it was not the computer's window. */
  approvedByDeviceId?: string | null;
  createdAt: string;
  approvedAt: string | null;
  lastSeenAt: string | null;
  revokedAt: string | null;
};

export type RemoteEndpoint = {
  id: string;
  secretHash: string;
  createdAt: string;
  lastSeenAt: string | null;
};

export type RemoteStore = {
  ready(): Promise<void>;
  createEndpoint(input: {
    id: string;
    secretHash: string;
  }): Promise<RemoteEndpoint>;
  endpoint(id: string): Promise<RemoteEndpoint | null>;
  /** A restart invalidates every bridge secret; the bridge registers again. */
  clearEndpoints(): Promise<void>;
  touchEndpoint(id: string): Promise<void>;
  upsertDevice(input: {
    id: string;
    userId: string;
    name: string;
    system?: string;
    city?: string;
    publicKeyThumbprint: string;
    endpointId?: string;
    /** The status the caller decided; absent keeps the row's status (pending for a new row). */
    status?: RemoteDeviceStatus;
    /** True when this upsert is a new key for an existing device and approval is required. */
    keyChanged?: boolean;
  }): Promise<RemoteDevice>;
  device(id: string): Promise<RemoteDevice | null>;
  listDevices(userId: string): Promise<RemoteDevice[]>;
  approve(
    userId: string,
    id: string,
    byDeviceId?: string,
  ): Promise<RemoteDevice | null>;
  pause(userId: string, id: string): Promise<RemoteDevice | null>;
  revoke(userId: string, id: string): Promise<RemoteDevice | null>;
  touchDevice(id: string): Promise<void>;
  close(): Promise<void>;
  /**
   * The screen's own verbs (#302). Optional on the interface so a test store written before the
   * screen still satisfies it; the Postgres store implements every one.
   */
  resume?(userId: string, id: string): Promise<RemoteDevice | null>;
  /** Refuses a request that is still pending; an approved device is revoked, not refused. */
  refuse?(userId: string, id: string): Promise<RemoteDevice | null>;
  /** Records the transport the bridge actually used, and touches `last_seen_at`. */
  setRoute?(id: string, route: RemoteRoute): Promise<void>;
  /** Whether the person has the remote switch on. Absent means "not constrained" (old tests). */
  remoteAccess?(userId: string): Promise<{ enabledAt: string | null }>;
  setRemoteAccess?(
    userId: string,
    enabled: boolean,
  ): Promise<{ enabledAt: string | null }>;
  /** Marks pending requests older than `before` as revoked; returns how many. */
  expirePending?(userId: string, before: Date): Promise<number>;
};

const DDL = `
CREATE TABLE IF NOT EXISTS remote_endpoints (
  id            text PRIMARY KEY,
  secret_hash   text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz
);
CREATE TABLE IF NOT EXISTS remote_devices (
  id                     text PRIMARY KEY,
  user_id                text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name                   text NOT NULL,
  system                 text NOT NULL DEFAULT '',
  city                   text,
  public_key_thumbprint  text NOT NULL,
  status                 text NOT NULL DEFAULT 'pending',
  key_changed            boolean NOT NULL DEFAULT false,
  endpoint_id            text REFERENCES remote_endpoints(id) ON DELETE SET NULL,
  last_route             text,
  approved_by_device_id  text,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  approved_at            timestamptz,
  last_seen_at           timestamptz,
  revoked_at             timestamptz,
  CONSTRAINT remote_devices_status_check CHECK (status IN ('pending', 'approved', 'paused', 'revoked'))
);
CREATE INDEX IF NOT EXISTS remote_devices_user_status_idx
  ON remote_devices (user_id, status, created_at DESC);
-- The table predates the screen (#302). Adding the columns here keeps an existing database usable
-- without a separate migration step: IF NOT EXISTS is idempotent on Postgres.
ALTER TABLE remote_devices ADD COLUMN IF NOT EXISTS system text NOT NULL DEFAULT '';
ALTER TABLE remote_devices ADD COLUMN IF NOT EXISTS city text;
ALTER TABLE remote_devices ADD COLUMN IF NOT EXISTS key_changed boolean NOT NULL DEFAULT false;
ALTER TABLE remote_devices ADD COLUMN IF NOT EXISTS last_route text;
ALTER TABLE remote_devices ADD COLUMN IF NOT EXISTS approved_by_device_id text;
CREATE TABLE IF NOT EXISTS remote_access (
  user_id     text PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  enabled_at  timestamptz,
  updated_at  timestamptz NOT NULL DEFAULT now()
);
`;

type DeviceRow = {
  id: string;
  user_id: string;
  name: string;
  system: string;
  city: string | null;
  public_key_thumbprint: string;
  status: RemoteDeviceStatus;
  key_changed: boolean;
  endpoint_id: string | null;
  last_route: RemoteRoute | null;
  approved_by_device_id: string | null;
  created_at: Date;
  approved_at: Date | null;
  last_seen_at: Date | null;
  revoked_at: Date | null;
};

type EndpointRow = {
  id: string;
  secret_hash: string;
  created_at: Date;
  last_seen_at: Date | null;
};

function iso(value: Date | string | null): string | null {
  return value === null ? null : new Date(value).toISOString();
}

function device(row: DeviceRow): RemoteDevice {
  return {
    id: row.id,
    userId: row.user_id,
    name: row.name,
    system: row.system ?? "",
    city: row.city ?? null,
    publicKeyThumbprint: row.public_key_thumbprint,
    status: row.status,
    keyChanged: row.key_changed,
    endpointId: row.endpoint_id,
    lastRoute: row.last_route ?? null,
    approvedByDeviceId: row.approved_by_device_id ?? null,
    createdAt: new Date(row.created_at).toISOString(),
    approvedAt: iso(row.approved_at),
    lastSeenAt: iso(row.last_seen_at),
    revokedAt: iso(row.revoked_at),
  };
}

function endpoint(row: EndpointRow): RemoteEndpoint {
  return {
    id: row.id,
    secretHash: row.secret_hash,
    createdAt: new Date(row.created_at).toISOString(),
    lastSeenAt: iso(row.last_seen_at),
  };
}

const shared = new Map<string, RemoteStore>();

export function createRemoteStore(databaseUrl: string): RemoteStore {
  const existing = shared.get(databaseUrl);
  if (existing) return existing;
  const sql = new SQL({ ...addressOf(databaseUrl), max: 3 });
  let ready: Promise<void> | undefined;

  const store: RemoteStore = {
    ready() {
      ready ??= sql.unsafe(DDL).catch((error: unknown) => {
        ready = undefined;
        throw error;
      });
      return ready;
    },

    async createEndpoint(input) {
      await store.ready();
      const rows = (await sql`
        INSERT INTO remote_endpoints (id, secret_hash)
        VALUES (${input.id}, ${input.secretHash})
        RETURNING *`) as EndpointRow[];
      return endpoint(rows[0] as EndpointRow);
    },

    async endpoint(id) {
      await store.ready();
      const rows = (await sql`
        SELECT * FROM remote_endpoints WHERE id = ${id} LIMIT 1`) as EndpointRow[];
      return rows[0] ? endpoint(rows[0]) : null;
    },

    async clearEndpoints() {
      await store.ready();
      await sql`DELETE FROM remote_endpoints`;
    },

    async touchEndpoint(id) {
      await store.ready();
      await sql`
        UPDATE remote_endpoints SET last_seen_at = now()
        WHERE id = ${id}
          AND (last_seen_at IS NULL OR last_seen_at < now() - interval '1 minute')`;
    },

    async upsertDevice(input) {
      await store.ready();
      const rows = (await sql`
        INSERT INTO remote_devices (
          id, user_id, name, system, city, public_key_thumbprint, status,
          key_changed, endpoint_id
        ) VALUES (
          ${input.id}, ${input.userId}, ${input.name}, ${input.system ?? ""},
          ${input.city ?? null}, ${input.publicKeyThumbprint},
          ${input.status ?? "pending"}, ${input.keyChanged ?? false},
          ${input.endpointId ?? null}
        )
        ON CONFLICT (id) DO UPDATE SET
          name = EXCLUDED.name,
          system = CASE WHEN EXCLUDED.system <> '' THEN EXCLUDED.system ELSE remote_devices.system END,
          city = COALESCE(EXCLUDED.city, remote_devices.city),
          -- A revoked device stays revoked and keeps the key it was revoked with. Any other
          -- device that comes back with another key is pending again, never silently swapped in.
          public_key_thumbprint = CASE
            WHEN EXCLUDED.status = 'revoked' THEN remote_devices.public_key_thumbprint
            ELSE EXCLUDED.public_key_thumbprint
          END,
          status = EXCLUDED.status,
          key_changed = CASE
            WHEN EXCLUDED.status = 'revoked' THEN remote_devices.key_changed
            ELSE EXCLUDED.key_changed
          END,
          -- A new key starts a new pending request now, so the ten-minute window and the
          -- screen's "requested now" are about this key, not the row's first sighting.
          created_at = CASE
            WHEN EXCLUDED.key_changed THEN now()
            ELSE remote_devices.created_at
          END,
          endpoint_id = COALESCE(EXCLUDED.endpoint_id, remote_devices.endpoint_id),
          approved_at = CASE
            WHEN EXCLUDED.status = 'approved' THEN remote_devices.approved_at
            ELSE NULL
          END,
          approved_by_device_id = CASE
            WHEN EXCLUDED.status = 'approved' THEN remote_devices.approved_by_device_id
            ELSE NULL
          END,
          revoked_at = CASE
            WHEN EXCLUDED.status = 'revoked' THEN remote_devices.revoked_at
            ELSE NULL
          END,
          updated_at = now()
        RETURNING *`) as DeviceRow[];
      return device(rows[0] as DeviceRow);
    },

    async device(id) {
      await store.ready();
      const rows = (await sql`
        SELECT * FROM remote_devices WHERE id = ${id} LIMIT 1`) as DeviceRow[];
      return rows[0] ? device(rows[0]) : null;
    },

    async listDevices(userId) {
      await store.ready();
      const rows = (await sql`
        SELECT * FROM remote_devices
        WHERE user_id = ${userId}
        ORDER BY created_at DESC
        LIMIT 200`) as DeviceRow[];
      return rows.map(device);
    },

    async approve(userId, id, byDeviceId) {
      await store.ready();
      const rows = (await sql`
        UPDATE remote_devices
        SET status = 'approved',
            key_changed = false,
            approved_at = COALESCE(approved_at, now()),
            approved_by_device_id = COALESCE(${byDeviceId ?? null}, approved_by_device_id),
            revoked_at = NULL,
            updated_at = now()
        WHERE id = ${id}
          AND user_id = ${userId}
          AND status IN ('pending', 'approved', 'paused')
          AND (
            status <> 'pending'
            OR created_at > ${new Date(Date.now() - PENDING_WINDOW_MS).toISOString()}::timestamptz
          )
        RETURNING *`) as DeviceRow[];
      return rows[0] ? device(rows[0]) : null;
    },

    async resume(userId, id) {
      await store.ready();
      const rows = (await sql`
        UPDATE remote_devices
        SET status = 'approved',
            key_changed = false,
            updated_at = now()
        WHERE id = ${id}
          AND user_id = ${userId}
          AND status = 'paused'
        RETURNING *`) as DeviceRow[];
      return rows[0] ? device(rows[0]) : null;
    },

    async refuse(userId, id) {
      await store.ready();
      const rows = (await sql`
        UPDATE remote_devices
        SET status = 'revoked',
            revoked_at = COALESCE(revoked_at, now()),
            updated_at = now()
        WHERE id = ${id}
          AND user_id = ${userId}
          AND status = 'pending'
        RETURNING *`) as DeviceRow[];
      return rows[0] ? device(rows[0]) : null;
    },

    async setRoute(id, route) {
      await store.ready();
      await sql`
        UPDATE remote_devices
        SET last_route = ${route}, last_seen_at = now(), updated_at = now()
        WHERE id = ${id} AND status = 'approved'`;
    },

    async remoteAccess(userId) {
      await store.ready();
      const rows = (await sql`
        SELECT enabled_at FROM remote_access WHERE user_id = ${userId} LIMIT 1`) as Array<{
        enabled_at: Date | null;
      }>;
      return { enabledAt: iso(rows[0]?.enabled_at ?? null) };
    },

    async setRemoteAccess(userId, enabled) {
      await store.ready();
      const rows = (await sql`
        INSERT INTO remote_access (user_id, enabled_at)
        VALUES (${userId}, ${enabled ? sql`now()` : null})
        ON CONFLICT (user_id) DO UPDATE SET
          enabled_at = EXCLUDED.enabled_at,
          updated_at = now()
        RETURNING enabled_at`) as Array<{ enabled_at: Date | null }>;
      return { enabledAt: iso(rows[0]?.enabled_at ?? null) };
    },

    async expirePending(userId, before) {
      await store.ready();
      const rows = (await sql`
        UPDATE remote_devices
        SET status = 'revoked',
            revoked_at = COALESCE(revoked_at, now()),
            updated_at = now()
        WHERE user_id = ${userId}
          AND status = 'pending'
          AND created_at < ${before.toISOString()}::timestamptz
        RETURNING id`) as Array<{ id: string }>;
      return rows.length;
    },

    async pause(userId, id) {
      await store.ready();
      const rows = (await sql`
        UPDATE remote_devices
        SET status = 'paused',
            updated_at = now()
        WHERE id = ${id}
          AND user_id = ${userId}
          AND status = 'approved'
        RETURNING *`) as DeviceRow[];
      return rows[0] ? device(rows[0]) : null;
    },

    async revoke(userId, id) {
      await store.ready();
      const rows = (await sql`
        UPDATE remote_devices
        SET status = 'revoked',
            revoked_at = COALESCE(revoked_at, now()),
            updated_at = now()
        WHERE id = ${id} AND user_id = ${userId}
        RETURNING *`) as DeviceRow[];
      return rows[0] ? device(rows[0]) : null;
    },

    async touchDevice(id) {
      await store.ready();
      await sql`
        UPDATE remote_devices SET last_seen_at = now()
        WHERE id = ${id}
          AND status = 'approved'
          AND (last_seen_at IS NULL OR last_seen_at < now() - interval '1 minute')`;
    },

    async close() {
      shared.delete(databaseUrl);
      await sql.close();
    },
  };

  shared.set(databaseUrl, store);
  return store;
}
