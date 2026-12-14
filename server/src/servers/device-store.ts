import { createHash, randomBytes } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { Database } from "../db/client";
import {
  type ComputerDevicePlatform,
  computerDevices,
} from "../db/schema/computer-devices";

/**
 * The person's own computers, as devices (#389, etapa 1).
 *
 * THE SAME DISCIPLINE AS `servers/store.ts` (#392), for the other half of the idea. A token is
 * minted once, returned once, and kept only as a SHA-256: nothing in this table can be used to
 * speak for a Mac, and revoking stamps the row. A device is found BY THE HASH OF ITS TOKEN, never
 * by an id the caller names, so a request cannot choose which row it is talking about.
 *
 * THE CLOCK IS A DEPENDENCY, as in that store: expiry is the one rule a row cannot show, and a test
 * that waited 180 days would never run.
 *
 * EVERY WRITE THAT CAN RACE IS IN A TRANSACTION. The 5-device ceiling is a count followed by an
 * insert, and ten parallel registrations would make ten inserts see a count of four (found in
 * review, ponto 7); the same transaction serialises them, and the unique index is the last word.
 */

/** How long a registration lives, counted from when it was made and never extended. */
export const DEVICE_MAX_AGE_MS = 180 * 24 * 60 * 60_000;
/** How many live devices one person may have registered at once. */
export const MAX_DEVICES_PER_PERSON = 5;
/**
 * How often a heartbeat may write `last_seen_at`.
 *
 * The socket may say hello every 30 seconds; a write per device per 30 seconds is 2.880 rows a day
 * for one Mac, for a column the list reads to the minute. Once a minute is enough for the screen and
 * a tenth of the writes.
 */
export const LAST_SEEN_MIN_INTERVAL_MS = 60_000;

const TOKEN_PREFIX = "cd_";

export class DeviceLimitError extends Error {
  override name = "DeviceLimitError";
  constructor() {
    super(
      `This account already has ${MAX_DEVICES_PER_PERSON} computers registered. Remove one first.`,
    );
  }
}

export class DeviceLabelError extends Error {
  override name = "DeviceLabelError";
  constructor() {
    super("Name this computer in one line, up to 60 characters.");
  }
}

/**
 * Why a heartbeat was refused, as the one number the socket sends with `close`.
 *
 * 4401 is the code the tunnel uses for "this device is not allowed any more": revoked or expired.
 * 1011 is the server's own failure — an id that is not an id, a row that could not be read — and a
 * socket that cannot decide must close rather than stay open serving nothing (ponto 8).
 */
export type DeviceRefusal = 4401;

export type ComputerDevice = {
  id: string;
  label: string;
  platform: ComputerDevicePlatform;
  confirmed: boolean;
  lastSeenAt: string;
  expiresAt: string;
  createdAt: string;
};

export type RegisteredDevice = {
  device: ComputerDevice;
  /** The token, once. Never stored, never returned again. */
  token: string;
  /**
   * The live devices this registration replaced, by id.
   *
   * An account has one computer per name, so registering a name that is live revokes the row that
   * held it. The route closes those devices' sockets: a Mac whose token was replaced this way is
   * not connected to anything any more, and it only learns that from its next heartbeat otherwise
   * (review, prova G).
   */
  replaced: string[];
};

const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");

/**
 * One line, no control characters, 1 to 60 characters.
 *
 * Tested codepoint by codepoint rather than with a regex over a range, which reads as what it is
 * and does not lean on an escape sequence in the source.
 */
function cleanLabel(value: unknown): string {
  if (typeof value !== "string") throw new DeviceLabelError();
  if (
    [...value].some((character) => {
      const code = character.codePointAt(0) ?? 0;
      return code < 0x20 || code === 0x7f;
    })
  )
    throw new DeviceLabelError();
  const label = value.trim();
  if (label.length === 0 || label.length > 60) throw new DeviceLabelError();
  return label;
}

const PLATFORMS: readonly ComputerDevicePlatform[] = [
  "macos",
  "windows",
  "linux",
];

function cleanPlatform(value: unknown): ComputerDevicePlatform {
  return PLATFORMS.includes(value as ComputerDevicePlatform)
    ? (value as ComputerDevicePlatform)
    : "macos";
}

const dto = (row: {
  id: string;
  label: string;
  platform: ComputerDevicePlatform;
  confirmedAt: Date | null;
  lastSeenAt: Date;
  expiresAt: Date;
  createdAt: Date;
}): ComputerDevice => ({
  id: row.id,
  label: row.label,
  platform: row.platform,
  confirmed: row.confirmedAt !== null,
  lastSeenAt: row.lastSeenAt.toISOString(),
  expiresAt: row.expiresAt.toISOString(),
  createdAt: row.createdAt.toISOString(),
});

/** Whether a string is a uuid the database will accept, before it is asked. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isDeviceId = (value: string) => UUID.test(value);

export type ComputerDeviceStore = {
  /**
   * Register this person's computer, revoking any live one with the same name.
   *
   * A revoked name is free again (the unique index is partial), and registering under a name that
   * is live revokes the old row and mints a new one in the same transaction: a person who lost the
   * token has a way back, which the first draft did not have (ponto 6).
   */
  register(
    userId: string,
    input: { label?: unknown; platform?: unknown },
  ): Promise<RegisteredDevice>;
  /** This person's live devices, newest first. A revoked row is not a computer any more. */
  list(userId: string): Promise<ComputerDevice[]>;
  /** Revoke one, answering false for somebody else's id as for an unknown one. */
  revoke(
    userId: string,
    id: string,
  ): Promise<{ revoked: boolean; userId?: string }>;
  /**
   * The device this token names, or why it may not serve.
   *
   * Reads the row **by token hash**, never by an id the caller names (ponto 10), and then re-checks
   * what a long-lived socket can outlive — revoked, expired — because a socket that is already open
   * learns nothing from a row that changed. Writes `last_seen_at` at most once a minute.
   */
  heartbeat(
    presented: string,
  ): Promise<
    | { ok: true; device: ComputerDevice; userId: string }
    | { ok: false; refusal: DeviceRefusal; reason: string }
  >;
  /** Whether the device this token names may still serve, without writing anything. */
  live(presented: string): Promise<ComputerDevice | null>;
};

export function createComputerDeviceStore(
  database: Database,
  now: () => number = Date.now,
): ComputerDeviceStore {
  const at = () => new Date(now());
  const expires = () => new Date(now() + DEVICE_MAX_AGE_MS);

  /** The live row a token names, or null. A revoked or expired one is not live. */
  const liveRowOf = async (presented: string) => {
    const token = presented.trim();
    if (!token) return null;
    const [row] = await database
      .select()
      .from(computerDevices)
      .where(eq(computerDevices.tokenHash, hash(token)))
      .limit(1);
    if (!row || row.revokedAt !== null) return null;
    if (row.expiresAt.getTime() <= now()) return null;
    return row;
  };

  return {
    async register(userId, input) {
      const label = cleanLabel(input.label);
      const platform = cleanPlatform(input.platform);
      const token = `${TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;

      /*
       * One transaction, AND A LOCK ON THE PERSON. A transaction alone does not serialise a count
       * followed by an insert under READ COMMITTED: ten parallel registrations all read five and all
       * insert, and the ceiling becomes decoration (measured: six rows for a ceiling of five). The
       * advisory lock is keyed by the person, so two registrations for one account queue and two
       * accounts never wait for each other.
       */
      let replacedId: string | undefined;
      const row = await database.transaction(async (transaction) => {
        await transaction.execute(
          sql`select pg_advisory_xact_lock(hashtext(${userId}))`,
        );
        const [{ count }] = await transaction
          .select({ count: sql<number>`count(*)::int` })
          .from(computerDevices)
          .where(
            and(
              eq(computerDevices.userId, userId),
              isNull(computerDevices.revokedAt),
            ),
          );
        // The same name is a re-registration, not a sixth computer.
        const [sameName] = await transaction
          .select({ id: computerDevices.id })
          .from(computerDevices)
          .where(
            and(
              eq(computerDevices.userId, userId),
              eq(computerDevices.label, label),
              isNull(computerDevices.revokedAt),
            ),
          )
          .limit(1);
        if (count >= MAX_DEVICES_PER_PERSON && !sameName)
          throw new DeviceLimitError();
        replacedId = sameName?.id;

        if (sameName) {
          await transaction
            .update(computerDevices)
            .set({ revokedAt: at() })
            .where(eq(computerDevices.id, sameName.id));
        }
        const [inserted] = await transaction
          .insert(computerDevices)
          .values({
            userId,
            label,
            platform,
            tokenHash: hash(token),
            createdAt: at(),
            lastSeenAt: at(),
            expiresAt: expires(),
          })
          .returning();
        return inserted;
      });
      return {
        device: dto(row),
        token,
        replaced: replacedId ? [replacedId] : [],
      };
    },

    async list(userId) {
      const rows = await database
        .select()
        .from(computerDevices)
        .where(
          and(
            eq(computerDevices.userId, userId),
            isNull(computerDevices.revokedAt),
          ),
        )
        .orderBy(sql`${computerDevices.createdAt} desc`);
      return rows.map(dto);
    },

    async revoke(userId, id) {
      if (!isDeviceId(id)) return { revoked: false };
      const [row] = await database
        .update(computerDevices)
        .set({ revokedAt: at() })
        .where(
          and(
            eq(computerDevices.id, id),
            eq(computerDevices.userId, userId),
            isNull(computerDevices.revokedAt),
          ),
        )
        .returning({ id: computerDevices.id, userId: computerDevices.userId });
      return row ? { revoked: true, userId: row.userId } : { revoked: false };
    },

    async heartbeat(presented) {
      const row = await liveRowOf(presented);
      if (!row) return { ok: false, refusal: 4401, reason: "unauthorized" };

      if (now() - row.lastSeenAt.getTime() >= LAST_SEEN_MIN_INTERVAL_MS) {
        const seen = at();
        await database
          .update(computerDevices)
          .set({ lastSeenAt: seen })
          .where(eq(computerDevices.id, row.id));
        row.lastSeenAt = seen;
      }
      const device = dto(row);
      return { ok: true, device, userId: row.userId };
    },

    async live(presented) {
      const row = await liveRowOf(presented);
      return row ? dto(row) : null;
    },
  };
}
