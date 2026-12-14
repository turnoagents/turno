import { Database } from "bun:sqlite";
import { createHash, createHmac } from "node:crypto";

/**
 * The TURN daily allowance (#302), applied rather than only measured.
 *
 * The coturn logs `peer usage` lines per session with the device in the username. This module
 * turns those lines into a per-device, per-UTC-day byte count and refuses a new TURN credential
 * once the device reaches 50 GB. The direct WebRTC path is not touched: a device over the limit
 * still connects directly; it simply stops being relayed until the UTC day turns.
 *
 * THE LIMIT IS CHECKED AT ISSUANCE, NOT AT CONNECT TIME. A credential already handed out lives for
 * ten minutes and coturn enforces 8 Mbit/s; the collector runs continuously, so the overshoot is at
 * most the traffic between two ingests plus that one session. This is stated in the README, not
 * hidden.
 */

/** 50 GB decimal, the number the product promises. */
export const TURN_DAILY_LIMIT_BYTES = 50_000_000_000;

export const TURN_CREDENTIAL_TTL_SECONDS = 600;

export type TurnUsageStore = {
  /**
   * Adds one log line's bytes. Returns false when the same line was already ingested; the event
   * hash is the deduplication key, so replaying a log file cannot double-count.
   */
  add(input: {
    deviceId: string;
    day: string;
    bytes: number;
    lineHash: string;
    at: string;
  }): boolean;
  bytes(deviceId: string, day: string): number;
  close(): void;
};

/** The UTC day a byte belongs to; the limit resets at 00:00 UTC. */
export function utcDay(now: number = Date.now()): string {
  return new Date(now).toISOString().slice(0, 10);
}

/** When the device may ask for TURN again: the next UTC midnight. */
export function nextUtcMidnight(now: number = Date.now()): string {
  const date = new Date(now);
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1),
  ).toISOString();
}

export function openTurnUsageStore(path: string): TurnUsageStore {
  const db = new Database(path);
  db.run("PRAGMA journal_mode = WAL");
  db.run(`
    CREATE TABLE IF NOT EXISTS turn_usage (
      device_id  text NOT NULL,
      day        text NOT NULL,
      bytes      integer NOT NULL DEFAULT 0,
      updated_at text NOT NULL,
      PRIMARY KEY (device_id, day)
    )`);
  db.run(`
    CREATE TABLE IF NOT EXISTS turn_usage_events (
      line_hash text PRIMARY KEY,
      device_id text NOT NULL,
      day       text NOT NULL,
      bytes     integer NOT NULL,
      at        text NOT NULL
    )`);

  const insertEvent = db.prepare(`
    INSERT OR IGNORE INTO turn_usage_events (line_hash, device_id, day, bytes, at)
    VALUES (?, ?, ?, ?, ?)`);
  const addUsage = db.prepare(`
    INSERT INTO turn_usage (device_id, day, bytes, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT (device_id, day) DO UPDATE SET
      bytes = turn_usage.bytes + excluded.bytes,
      updated_at = excluded.updated_at`);
  const readUsage = db.prepare(`
    SELECT bytes FROM turn_usage WHERE device_id = ? AND day = ?`);

  return {
    add(input) {
      if (!Number.isSafeInteger(input.bytes) || input.bytes <= 0) return false;
      const result = insertEvent.run(
        input.lineHash,
        input.deviceId,
        input.day,
        input.bytes,
        input.at,
      );
      if (result.changes === 0) return false;
      addUsage.run(input.deviceId, input.day, input.bytes, input.at);
      return true;
    },
    bytes(deviceId, day) {
      const row = readUsage.get(deviceId, day) as { bytes: number } | null;
      return row?.bytes ?? 0;
    },
    close() {
      db.close();
    },
  };
}

export type PeerUsage = {
  deviceId: string;
  bytes: number;
  lineHash: string;
};

/**
 * One coturn line:
 * `session …: peer usage: realm=<turnoagents.com>, username=<1795777830:phone-1>, rp=3, rb=300, sp=3, sb=300`
 *
 * `rb + sb` counts the relayed bytes in both directions; the device id is the part after the
 * credential's expiry. Lines that are not `peer usage` or do not carry both byte counts are
 * ignored, not guessed.
 */
export function parsePeerUsageLine(line: string): PeerUsage | null {
  if (!line.includes("peer usage:")) return null;
  const match = /username=<([^>]+)>.*?\brb=(\d+).*?\bsb=(\d+)/.exec(line);
  if (!match) return null;
  const [, username, received, sent] = match as unknown as [
    string,
    string,
    string,
    string,
  ];
  const separator = username.indexOf(":");
  if (separator <= 0) return null;
  const expiry = username.slice(0, separator);
  const deviceId = username.slice(separator + 1);
  if (!/^\d+$/.test(expiry) || !deviceId || /[\s:]/.test(deviceId)) return null;
  const bytes = Number(received) + Number(sent);
  if (!Number.isSafeInteger(bytes) || bytes <= 0) return null;
  return {
    deviceId,
    bytes,
    lineHash: createHash("sha256").update(line).digest("hex"),
  };
}

export type IngestResult =
  | { ok: true; deviceId: string; bytes: number; duplicate: boolean }
  | { ok: false; reason: "not_peer_usage" | "malformed" };

export function ingestCoturnLine(
  store: TurnUsageStore,
  line: string,
  now: number = Date.now(),
): IngestResult {
  const clean = line.replace(/\r$/, "");
  const parsed = parsePeerUsageLine(clean);
  if (!parsed) {
    return {
      ok: false,
      reason: clean.includes("peer usage:") ? "malformed" : "not_peer_usage",
    };
  }
  const duplicate = !store.add({
    deviceId: parsed.deviceId,
    day: utcDay(now),
    bytes: parsed.bytes,
    lineHash: parsed.lineHash,
    at: new Date(now).toISOString(),
  });
  return {
    ok: true,
    deviceId: parsed.deviceId,
    bytes: parsed.bytes,
    duplicate,
  };
}

export function ingestCoturnLog(
  store: TurnUsageStore,
  log: string,
  now: number = Date.now(),
): { lines: number; ingested: number; duplicates: number; ignored: number } {
  let ingested = 0;
  let duplicates = 0;
  let ignored = 0;
  const lines = log.split("\n");
  for (const line of lines) {
    const result = ingestCoturnLine(store, line, now);
    if (!result.ok) ignored++;
    else if (result.duplicate) duplicates++;
    else ingested++;
  }
  return { lines: lines.length, ingested, duplicates, ignored };
}

export type TurnAllowance = {
  deviceId: string;
  day: string;
  usedBytes: number;
  limitBytes: number;
  exhausted: boolean;
  retryAt: string;
};

export function turnAllowance(
  store: TurnUsageStore,
  deviceId: string,
  now: number = Date.now(),
): TurnAllowance {
  const day = utcDay(now);
  const usedBytes = store.bytes(deviceId, day);
  return {
    deviceId,
    day,
    usedBytes,
    limitBytes: TURN_DAILY_LIMIT_BYTES,
    exhausted: usedBytes >= TURN_DAILY_LIMIT_BYTES,
    retryAt: nextUtcMidnight(now),
  };
}

export type TurnUrls = {
  urls: string[];
};

// WebKit rejects a query string on a TURN URL ("Invalid TURN URL query string"); the transport
// defaults are UDP for `turn:` and TLS/TCP for `turns:`.
export const DEFAULT_TURN_URLS = [
  "turn:turn.turnoagents.com:3478",
  "turns:turn.turnoagents.com:5349",
];

/** Our STUN, never a public third party; the same host coturn answers on. */
export const DEFAULT_STUN_URL = "stun:turn.turnoagents.com:3478";

export type TurnFailure = {
  ok: false;
  status: 429;
  code: "turn_daily_limit";
  message: string;
  retryAt: string;
  usedBytes: number;
  limitBytes: number;
};

export type TurnCredential = {
  urls: string[];
  username: string;
  credential: string;
  ttl: number;
  expiresAt: string;
  usedBytes: number;
  limitBytes: number;
};

/**
 * The credential the phone puts in its `iceServers`, or the daily-limit refusal.
 *
 * The direct path is not part of this decision: a refused TURN credential means no relay, not no
 * connection. The app must keep trying `direct` and show the refusal text while it does.
 */
export function issueTurnCredential(input: {
  store: TurnUsageStore;
  secret: string;
  deviceId: string;
  now?: number;
  ttlSeconds?: number;
  urls?: string[];
}): { ok: true; value: TurnCredential } | TurnFailure {
  const now = input.now ?? Date.now();
  const deviceId = input.deviceId.trim();
  if (!deviceId || /[\s:]/.test(deviceId))
    throw new Error("A device id without spaces or colons is required.");
  if (!input.secret) throw new Error("The TURN shared secret is required.");
  const ttl = input.ttlSeconds ?? TURN_CREDENTIAL_TTL_SECONDS;
  if (!Number.isInteger(ttl) || ttl < 60 || ttl > 3600)
    throw new Error(
      "The TURN credential TTL must be between 60 and 3600 seconds.",
    );
  const allowance = turnAllowance(input.store, deviceId, now);
  if (allowance.exhausted) {
    return {
      ok: false,
      status: 429,
      code: "turn_daily_limit",
      message:
        "O limite diário de 50 GB do TURN foi atingido neste aparelho. A ligação direta continua; o TURN volta a funcionar em " +
        new Date(allowance.retryAt).toLocaleString("pt-BR", {
          timeZone: "UTC",
          dateStyle: "short",
          timeStyle: "short",
        }) +
        " (UTC).",
      retryAt: allowance.retryAt,
      usedBytes: allowance.usedBytes,
      limitBytes: allowance.limitBytes,
    };
  }
  const expires = Math.floor(now / 1000) + ttl;
  const username = `${expires}:${deviceId}`;
  const credential = createHmac("sha1", input.secret)
    .update(username)
    .digest("base64");
  return {
    ok: true,
    value: {
      urls: input.urls ?? DEFAULT_TURN_URLS,
      username,
      credential,
      ttl,
      expiresAt: new Date(expires * 1000).toISOString(),
      usedBytes: allowance.usedBytes,
      limitBytes: allowance.limitBytes,
    },
  };
}
