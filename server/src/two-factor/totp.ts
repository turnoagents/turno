/**
 * The TOTP half of #476.
 *
 * The algorithm and the authenticator URL come from Better Auth's own OTP utility, the one its
 * `twoFactor` plugin uses; only the state and the rules are ours. A code is six digits, thirty
 * seconds, one step of tolerance, and the matched step is returned so the caller can refuse a
 * replay instead of accepting the same digits twice inside the window.
 */

import { createHash, createHmac, randomInt } from "node:crypto";
import { createOTP } from "@better-auth/utils/otp";
import {
  constantTimeEqual,
  generateRandomString,
  symmetricDecrypt,
  symmetricEncrypt,
} from "better-auth/crypto";

export const TOTP_DIGITS = 6;
export const TOTP_PERIOD_SECONDS = 30;
/** One step either side, the same tolerance the library defaults to. */
export const TOTP_WINDOW = 1;

export const RECOVERY_CODE_COUNT = 10;
const RECOVERY_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";

/** A string used as the HMAC key; the QR encodes its UTF-8 bytes, exactly as the library expects. */
export function generateTotpSecret(): string {
  return generateRandomString(32);
}

export function totpFor(secret: string) {
  return createOTP(secret, {
    digits: TOTP_DIGITS,
    period: TOTP_PERIOD_SECONDS,
  });
}

export function otpauthUrl(input: {
  secret: string;
  issuer: string;
  account: string;
}): string {
  return totpFor(input.secret).url(input.issuer, input.account);
}

/** The TOTP counter for an instant, which is also the replay unit. */
export function totpStep(now: number): number {
  return Math.floor(now / 1000 / TOTP_PERIOD_SECONDS);
}

/**
 * The counter a code belongs to, or null.
 *
 * All candidates in the window are computed and compared in constant time; the highest match is
 * returned so a code from the future cannot be replayed as an older one.
 */
export async function matchedTotpStep(input: {
  secret: string;
  code: string;
  now: number;
}): Promise<number | null> {
  const normalized = input.code.replace(/\s/g, "");
  if (!new RegExp(`^\\d{${TOTP_DIGITS}}$`).test(normalized)) return null;
  const otp = totpFor(input.secret);
  const current = totpStep(input.now);
  let matched: number | null = null;
  for (let offset = -TOTP_WINDOW; offset <= TOTP_WINDOW; offset++) {
    const step = current + offset;
    if (step < 0) continue;
    const expected = await otp.hotp(step);
    if (constantTimeEqual(normalized, expected)) matched = step;
  }
  return matched;
}

/**
 * The secret as stored: an authenticated envelope under the deployment secret.
 *
 * The return value is never logged. A row copied out of a backup without the deployment secret
 * cannot be turned back into a working factor.
 */
export async function sealTotpSecret(input: {
  secret: string;
  key: string;
}): Promise<string> {
  return symmetricEncrypt({ key: input.key, data: input.secret });
}

export async function openTotpSecret(input: {
  ciphertext: string;
  key: string;
}): Promise<string> {
  return symmetricDecrypt({ key: input.key, data: input.ciphertext });
}

/** A recovery code as the person copies it: two groups of five, no ambiguous characters. */
export function generateRecoveryCodes(
  count = RECOVERY_CODE_COUNT,
): Array<{ code: string; hash: string }> {
  const seen = new Set<string>();
  const codes: Array<{ code: string; hash: string }> = [];
  while (codes.length < count) {
    let raw = "";
    for (let i = 0; i < 10; i++)
      raw += RECOVERY_ALPHABET[randomInt(RECOVERY_ALPHABET.length)];
    if (seen.has(raw)) continue;
    seen.add(raw);
    const code = `${raw.slice(0, 5)}-${raw.slice(5)}`;
    codes.push({ code, hash: hashRecoveryCode(code) });
  }
  return codes;
}

/** Case, spaces and the dash are presentation; the hash always sees the same ten characters. */
export function normalizeRecoveryCode(code: string): string {
  return code.toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function hashRecoveryCode(code: string): string {
  return createHash("sha256").update(normalizeRecoveryCode(code)).digest("hex");
}

/** Six digits, mailed once. Not a factor: the proof that the person still owns the mailbox. */
export function generateEmailCode(): string {
  return randomInt(0, 1_000_000).toString().padStart(6, "0");
}

export function hashEmailCode(code: string): string {
  return createHash("sha256").update(code.replace(/\s/g, "")).digest("hex");
}

/**
 * The signed result of a confirmed action.
 *
 * The account server is the only place that can mint it, and a caller that later needs to prove an
 * action happened (the computer's backend, for one) can verify the signature without asking the
 * database again. It is short-lived by construction: the challenge it names already expired, and
 * the attestation carries its own expiry.
 */
export type ActionAttestation = {
  v: 1;
  accountId: string;
  action: string;
  deviceKeyThumbprint: string;
  challengeId: string;
  confirmedAt: number;
  expiresAt: number;
};

function attestationPayload(attestation: ActionAttestation): string {
  return Buffer.from(JSON.stringify(attestation)).toString("base64url");
}

function attestationSignature(payload: string, key: string): string {
  return createHmac("sha256", key).update(payload).digest("base64url");
}

export function mintActionAttestation(input: {
  attestation: ActionAttestation;
  key: string;
}): string {
  const payload = attestationPayload(input.attestation);
  return `${payload}.${attestationSignature(payload, input.key)}`;
}

export function verifyActionAttestation(input: {
  token: string;
  key: string;
  now?: number;
}): ActionAttestation | null {
  const [payload, signature] = input.token.split(".");
  if (!payload || !signature) return null;
  const expected = attestationSignature(payload, input.key);
  if (!constantTimeEqual(signature, expected)) return null;
  try {
    const parsed = JSON.parse(
      Buffer.from(payload, "base64url").toString("utf8"),
    ) as ActionAttestation;
    if (parsed.v !== 1) return null;
    if (parsed.expiresAt * 1000 <= (input.now ?? Date.now())) return null;
    return parsed;
  } catch {
    return null;
  }
}
