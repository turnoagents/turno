import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * The short-lived token that lets the account's own app open the signaling socket and the pairing
 * routes on the central (#302).
 *
 * IT IS ISSUED BY THE ACCOUNT SERVER, NOT BY THE CENTRAL. The route that mints it sits behind the
 * same sign-in the app already uses (Better Auth cookie or the app's OAuth bearer), so a token only
 * exists for a signed-in person. The central only verifies the HMAC; it never has a session table
 * or a placeholder bearer.
 *
 * The token is deliberately short-lived: it authorizes joining a room and resolving a pairing code,
 * not a long conversation. The socket it opened stays open after the token expires; revoking the
 * device closes it.
 */

export type SignalingRole = "computer" | "phone";

export type SignalingIdentity = {
  accountId: string;
  /** The signaling slot this token may occupy, signed by the account server. */
  role: SignalingRole;
  /** Present on a computer token: the computer this connector belongs to. */
  computerId?: string;
  /** Present on a phone token: the device this PWA is. */
  deviceId?: string;
  name?: string;
  /** The account's product role, not the signaling role. */
  accountRole?: "admin" | "user";
};

export type SignalingToken = {
  token: string;
  expiresAt: string;
};

const AUDIENCE = "turno-signaling";
const VERSION = 1;
const DEFAULT_TTL_SECONDS = 120;

function b64(value: Buffer | string): string {
  return Buffer.from(value).toString("base64url");
}

function sign(body: string, secret: string): string {
  return b64(
    createHmac("sha256", secret).update(`turno-signaling-v1:${body}`).digest(),
  );
}

export function mintSignalingToken(input: {
  accountId: string;
  secret: string;
  role: SignalingRole;
  computerId?: string;
  deviceId?: string;
  name?: string;
  accountRole?: "admin" | "user";
  now?: number;
  ttlSeconds?: number;
}): SignalingToken {
  const now = input.now ?? Date.now();
  const ttl = input.ttlSeconds ?? DEFAULT_TTL_SECONDS;
  if (!input.accountId) throw new Error("An account id is required.");
  if (!input.secret) throw new Error("The account signing secret is required.");
  if (!Number.isInteger(ttl) || ttl < 30 || ttl > 300)
    throw new Error(
      "The signaling token TTL must be between 30 and 300 seconds.",
    );
  const exp = Math.floor(now / 1000) + ttl;
  const claims: Record<string, unknown> = {
    v: VERSION,
    aud: AUDIENCE,
    sub: input.accountId,
    iat: Math.floor(now / 1000),
    exp,
    jti: randomBytes(18).toString("base64url"),
    role: input.role,
    ...(input.computerId ? { cid: input.computerId } : {}),
    ...(input.deviceId ? { did: input.deviceId } : {}),
    ...(input.name ? { name: input.name } : {}),
    ...(input.accountRole ? { accountRole: input.accountRole } : {}),
  };
  const body = b64(JSON.stringify(claims));
  return {
    token: `${body}.${sign(body, input.secret)}`,
    expiresAt: new Date(exp * 1000).toISOString(),
  };
}

export function readSignalingToken(
  token: string,
  secret: string,
  now: number = Date.now(),
): SignalingIdentity | null {
  if (!token || !secret) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [body, signature] = parts as [string, string];
  const expected = sign(body, secret);
  const given = Buffer.from(signature);
  const wanted = Buffer.from(expected);
  if (given.length !== wanted.length || !timingSafeEqual(given, wanted))
    return null;
  let claims: Record<string, unknown>;
  try {
    claims = JSON.parse(
      Buffer.from(body, "base64url").toString("utf8"),
    ) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (claims.v !== VERSION || claims.aud !== AUDIENCE) return null;
  const sub = claims.sub;
  const exp = claims.exp;
  const role = claims.role;
  if (typeof sub !== "string" || !sub) return null;
  if (typeof exp !== "number" || exp * 1000 <= now) return null;
  if (role !== "computer" && role !== "phone") return null;
  const computerId =
    typeof claims.cid === "string" && claims.cid ? claims.cid : undefined;
  const deviceId =
    typeof claims.did === "string" && claims.did ? claims.did : undefined;
  if (role === "computer" && !computerId) return null;
  if (role === "phone" && !deviceId) return null;
  return {
    accountId: sub,
    role,
    ...(computerId ? { computerId } : {}),
    ...(deviceId ? { deviceId } : {}),
    ...(typeof claims.name === "string" ? { name: claims.name } : {}),
    ...(claims.accountRole === "admin" || claims.accountRole === "user"
      ? { accountRole: claims.accountRole }
      : {}),
  };
}

/** The bearer a pair route expects, or the token in a WebSocket query. */
export function signalingTokenFrom(request: Request, url: URL): string | null {
  const header = request.headers.get("authorization") ?? "";
  if (header.startsWith("Bearer ")) return header.slice(7).trim() || null;
  const query = url.searchParams.get("token");
  return query?.trim() || null;
}
