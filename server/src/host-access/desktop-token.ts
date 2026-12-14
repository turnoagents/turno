/**
 * The member's desktop worker token (#551).
 *
 * The installation token (`OPENBOT_DESKTOP_HOST_TOKEN`) says "this is the desktop of this server";
 * it cannot say WHICH member. In a company, several members' computers reach one server, and a
 * worker that could poll another member's `choose_folder` or restore their grants would turn the
 * admin's registry into a fiction. This token is bound to `{actorId, desktopId}` and is the only
 * thing the worker route trusts; the body never names the actor.
 *
 * It is deliberately short-lived and signed with the installation's key, with a domain prefix so a
 * token from another feature cannot be replayed here. The desktop keeps it in its vault, never in a
 * log or in the page.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export const DESKTOP_TOKEN_TTL_MS = 60 * 60 * 1000;
const PREFIX = "openbot-host-desktop-v1";
const ID_LIMIT = 200;

export type DesktopTokenClaims = {
  actorId: string;
  desktopId: string;
  /** Milliseconds since the Unix epoch. */
  expiresAt: number;
};

type Payload = {
  sub: string;
  did: string;
  exp: number;
};

function signature(payload: string, secret: string): string {
  return createHmac("sha256", `${PREFIX}:${secret}`)
    .update(payload)
    .digest("base64url");
}

function hasControlCharacters(value: string): boolean {
  for (const character of value) {
    const code = character.charCodeAt(0);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

export function validDesktopId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= ID_LIMIT &&
    !hasControlCharacters(value)
  );
}

const validId = validDesktopId;

export function mintDesktopToken(input: {
  actorId: string;
  desktopId: string;
  secret: string;
  now?: number;
  ttlMs?: number;
}): { token: string; expiresAt: number } {
  if (!validId(input.actorId) || !validId(input.desktopId))
    throw new Error("A desktop token needs a member and a desktop id.");
  const expiresAt =
    (input.now ?? Date.now()) + (input.ttlMs ?? DESKTOP_TOKEN_TTL_MS);
  const payload: Payload = {
    sub: input.actorId,
    did: input.desktopId,
    exp: Math.floor(expiresAt / 1000),
  };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url",
  );
  return {
    token: `${encoded}.${signature(encoded, input.secret)}`,
    expiresAt,
  };
}

/** The claims of a token this server signed and has not expired, or null. */
export function verifyDesktopToken(
  token: string,
  secret: string,
  now: number = Date.now(),
): DesktopTokenClaims | null {
  if (!secret || !token.includes(".")) return null;
  const [encoded, offered] = token.split(".", 2);
  if (!encoded || !offered) return null;
  const expected = signature(encoded, secret);
  const offeredBuffer = Buffer.from(offered, "base64url");
  const expectedBuffer = Buffer.from(expected, "base64url");
  if (
    offeredBuffer.length !== expectedBuffer.length ||
    !timingSafeEqual(offeredBuffer, expectedBuffer)
  )
    return null;
  try {
    const payload = JSON.parse(
      Buffer.from(encoded, "base64url").toString("utf8"),
    ) as Partial<Payload>;
    if (
      !validId(payload.sub) ||
      !validId(payload.did) ||
      typeof payload.exp !== "number" ||
      !Number.isFinite(payload.exp)
    )
      return null;
    if (payload.exp * 1000 <= now) return null;
    return {
      actorId: payload.sub,
      desktopId: payload.did,
      expiresAt: payload.exp * 1000,
    };
  } catch {
    return null;
  }
}
