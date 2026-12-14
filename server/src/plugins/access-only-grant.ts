/** A tagged value encrypted by the credential vault; older refresh tokens stay unchanged. */
const PREFIX = "openbot-access-only-v1:";

export type AccessOnlyGrant = {
  accessToken: string;
  expiresAt: number | null;
};

export function encodeAccessOnlyGrant(grant: AccessOnlyGrant): string {
  return PREFIX + JSON.stringify(grant);
}

/** Null means an older, untagged refresh token. A malformed tagged value is refused. */
export function decodeAccessOnlyGrant(value: string): AccessOnlyGrant | null {
  if (!value.startsWith(PREFIX)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value.slice(PREFIX.length));
  } catch {
    throw new Error("Invalid stored access grant");
  }
  if (
    !parsed ||
    typeof parsed !== "object" ||
    !("accessToken" in parsed) ||
    typeof parsed.accessToken !== "string" ||
    !parsed.accessToken ||
    !("expiresAt" in parsed) ||
    (parsed.expiresAt !== null &&
      (typeof parsed.expiresAt !== "number" ||
        !Number.isFinite(parsed.expiresAt)))
  ) {
    throw new Error("Invalid stored access grant");
  }
  return { accessToken: parsed.accessToken, expiresAt: parsed.expiresAt };
}

/** The expiry is non-secret metadata so lists can show reconnect without decrypting every token. */
export function accessGrantExpired(
  metadata: unknown,
  now = Date.now(),
): boolean {
  if (
    !metadata ||
    typeof metadata !== "object" ||
    !("accessOnlyExpiresAt" in metadata)
  )
    return false;
  const expiry = metadata.accessOnlyExpiresAt;
  return typeof expiry === "number" && Number.isFinite(expiry) && expiry <= now;
}
