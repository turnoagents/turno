/**
 * The first thing said on the channel, and the only thing that decides whether it is trusted.
 *
 * Two proofs, both needed, doing different jobs (Nexus §2.3):
 *
 * - the **DTLS fingerprint** in the Mac's SDP must equal the one the pairing code carried. This is
 *   what stops a signalling service that lies: the media path's certificate cannot be swapped without
 *   changing that value, and the phone aborts before the channel opens.
 * - the **auth frame** proves the phone is the one that paired: an HMAC over the pairing secret (`s`)
 *   on first pairing, and always an ECDSA signature from the phone's non-extractable key over the
 *   session, the nonce **and the Mac's fingerprint**. Because the fingerprint is inside the signed
 *   bytes, a signature recorded against another Mac is worthless here.
 *
 * `auth-ok` carries the device credential — 32 bytes the Mac issues, bound to the person, checked by
 * the Mac's own backend on every request. It is not a cookie and never becomes one.
 */
import {
  type Bytes,
  fromBase64Url,
  joined,
  randomBytes,
  toBase64Url,
  utf8,
} from "./bytes";
import { NAME_LIMIT, SYSTEM_LIMIT, within } from "./device";
import type { Identity } from "./identity";
import { PROTOCOL } from "./protocol";

/** The sentence every proof in the handshake covers, so a proof cannot be reused elsewhere. */
export const AUTH_SCOPE = "turno-auth-v1";

/** The first thing on stream 1, before anything is proved: who this app is and what it speaks. */
export type HelloFrame = { t: "hello"; app: string; api: number };

/** What the computer answers, or its refusal when the two cannot talk. */
export type HelloOkFrame = {
  t: "hello-ok";
  app: string;
  api: number;
  minApi: number;
};

/** The hello this app sends. */
export function helloFrame(appVersion: string): HelloFrame {
  return { t: "hello", app: appVersion, api: PROTOCOL };
}

/**
 * The answer to the hello.
 *
 * A computer that speaks a newer protocol than this app knows, or one older than this app needs, is
 * refused here — before any key is used and before anything is asked of it. Half-connecting to a
 * computer that cannot read the next frame would show a screen that says "connected" and then fails
 * on the first request, which is the failure this check exists to prevent.
 */
export function readHelloOk(
  frame: unknown,
): HelloOkFrame | { t: "error"; code: "update_required"; message: string } {
  if (!isRecord(frame) || frame.t !== "hello-ok")
    return {
      t: "error",
      code: "update_required",
      message: "The computer did not answer the hello.",
    };
  const api = Number(frame.api ?? 0);
  const minApi = Number(frame.minApi ?? 0);
  if (!Number.isInteger(api) || api < PROTOCOL)
    return {
      t: "error",
      code: "update_required",
      message: "The computer speaks an older protocol.",
    };
  if (minApi > PROTOCOL)
    return {
      t: "error",
      code: "update_required",
      message: "This app is older than the computer's protocol.",
    };
  return {
    t: "hello-ok",
    app: String(frame.app ?? ""),
    api,
    minApi,
  };
}

/** What the phone says first. */
export type AuthFrame = {
  t: "auth";
  deviceId: string;
  /** The public half, as a JWK, so the Mac can bind this device to the person. */
  pubKey: JsonWebKey;
  nonce: string;
  /** What the computer shows in the approval list: `iPhone`, and `iOS 18`. */
  name?: string;
  system?: string;
  /** HMAC-SHA256 of the pairing secret. Absent once the device is paired. */
  proof?: string;
  /** ECDSA P-256 signature from the phone's key. */
  sig: string;
  protocol: number;
  appVersion: string;
  shellVersion: string;
};

/** What the Mac answers when it accepts the phone. */
export type AuthOkFrame = {
  t: "auth-ok";
  /** 32 bytes, base64url. Sent on every request as `Authorization: Device <credential>`. */
  credential: string;
  /** Epoch milliseconds. */
  expiresAt: number;
  protocol: number;
  minProtocol: number;
  serverVersion: string;
  appVersion: string;
  /** The Mac proving it holds `s` too, on first pairing. */
  proof?: string;
};

/** What the Mac answers when it does not. */
export type AuthErrorFrame = { t: "error"; code: string; message?: string };

/**
 * What the computer says while a device is not approved yet.
 *
 * The CEO's decision (27/11): a device the computer has never seen is put in `pending`, the computer
 * shows "wants to access your Turno" to the person, and only "Allow" produces `auth-ok`. A refusal,
 * or ten minutes of silence, ends it. The phone never gets a credential before that.
 */
/**
 * Why the computer said no (Vértice, 27/11): a fixed vocabulary, so the screen can say something
 * true instead of a generic "it didn't work".
 *
 * - `declined`: a person pressed Refuse on the computer.
 * - `expired`: nobody answered within ten minutes.
 * - `revoked`: this device was removed from the computer's list.
 * - `replaced`: another phone took the slot.
 */
export type Refusal = "declined" | "expired" | "revoked" | "replaced";

export const REFUSALS: Refusal[] = [
  "declined",
  "expired",
  "revoked",
  "replaced",
];

export type ApprovalFrame =
  | { t: "pending"; expiresAt?: number }
  | { t: "refused"; reason?: Refusal };

export type AuthReply = AuthOkFrame | AuthErrorFrame | ApprovalFrame;

export type AuthInput = {
  identity: Identity;
  /** The pairing secret from the code. Absent for a device that has paired before. */
  secret?: Bytes;
  sessionId: string;
  /** The Mac's DTLS fingerprint, hex, as the pairing code carried it. */
  macFingerprint: string;
  nonce?: Bytes;
  appVersion: string;
  shellVersion: string;
  /** Defaults to what the browser says it is; a person may name the device better later. */
  name?: string;
  system?: string;
};

/** The frame the phone sends, with both proofs already made. */
export async function authFrame(input: AuthInput): Promise<AuthFrame> {
  const nonce = input.nonce ?? randomBytes(16);
  const nonceText = toBase64Url(nonce);
  const signed = joined(
    AUTH_SCOPE,
    input.sessionId,
    nonceText,
    normaliseFingerprint(input.macFingerprint),
  );
  const signature = await signWithKey(input.identity.privateKey, signed);
  const frame: AuthFrame = {
    t: "auth",
    deviceId: input.identity.deviceId,
    pubKey: input.identity.publicKey,
    nonce: nonceText,
    sig: toBase64Url(new Uint8Array(signature)),
    protocol: PROTOCOL,
    appVersion: input.appVersion,
    shellVersion: input.shellVersion,
    ...(input.name ? { name: within(input.name, NAME_LIMIT) } : {}),
    ...(input.system ? { system: within(input.system, SYSTEM_LIMIT) } : {}),
  };
  if (input.secret) frame.proof = toBase64Url(await hmac(input.secret, signed));
  return frame;
}

/**
 * The Mac's answer, or a sentence that says what to do.
 *
 * A Mac that speaks a protocol this phone does not understand answers `update_required`, and the
 * screen says "atualize o Turno no seu computador" instead of half-connecting.
 */
export function readAuthReply(frame: unknown): AuthReply {
  if (!isRecord(frame)) return { t: "error", code: "unreadable" };
  if (frame.t === "pending") {
    const expiresAt = expiryOf(frame.expiresAt);
    return { t: "pending", ...(expiresAt ? { expiresAt } : {}) };
  }
  if (frame.t === "refused")
    return {
      t: "refused",
      ...(typeof frame.reason === "string" &&
      REFUSALS.includes(frame.reason as Refusal)
        ? { reason: frame.reason as Refusal }
        : {}),
    };
  if (frame.t === "auth-ok") {
    const protocol = Number(frame.protocol ?? 0);
    const minProtocol = Number(frame.minProtocol ?? 0);
    if (!Number.isInteger(protocol) || protocol < PROTOCOL)
      return {
        t: "error",
        code: "update_required",
        message: "The computer speaks an older protocol.",
      };
    if (minProtocol > PROTOCOL)
      return {
        t: "error",
        code: "update_required",
        message: "This app is older than the computer's protocol.",
      };
    const credential =
      typeof frame.credential === "string" ? frame.credential : "";
    if (credential.length === 0) return { t: "error", code: "no-credential" };
    return {
      t: "auth-ok",
      credential,
      expiresAt: Number(frame.expiresAt ?? 0),
      protocol,
      minProtocol,
      serverVersion: String(frame.serverVersion ?? ""),
      appVersion: String(frame.appVersion ?? ""),
      ...(typeof frame.proof === "string" ? { proof: frame.proof } : {}),
    };
  }
  return {
    t: "error",
    code: typeof frame.code === "string" ? frame.code : "refused",
    ...(typeof frame.message === "string" ? { message: frame.message } : {}),
  };
}

/**
 * Whether the Mac proved it holds the pairing secret too.
 *
 * Only checked on first pairing; later the pinned fingerprint is the Mac's proof, and `s` is gone.
 * A frame without a proof is not an error for a paired device — the Mac is entitled not to send one —
 * so this returns `true` when there is nothing to check.
 */
export async function macProofHolds(
  reply: AuthOkFrame,
  secret: Bytes | undefined,
  sessionId: string,
  nonce: string,
): Promise<boolean> {
  if (!secret || !reply.proof) return true;
  const expected = await hmac(secret, joined(AUTH_SCOPE, sessionId, nonce));
  return constantTimeEqual(fromBase64Url(reply.proof), expected);
}

/**
 * The pending window as milliseconds.
 *
 * The contract writes it ISO-8601; a number of milliseconds is accepted too, because an older
 * connector sent one and refusing the value would show "expires never" for a request that expires.
 */
function expiryOf(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value !== "string" || value.length === 0) return undefined;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/** The `a=fingerprint:sha-256 …` value inside an SDP, normalised, or `undefined`. */
export function fingerprintOfSdp(sdp: string): string | undefined {
  const match = /a=fingerprint:sha-256\s+([0-9a-f:]+)/i.exec(sdp);
  return match ? normaliseFingerprint(match[1]) : undefined;
}

/**
 * Whether the Mac offering this SDP is the one the pairing code named.
 *
 * Compared as hex without separators: the SDP writes `AB:CD:…` and a pairing code may write either.
 * A missing fingerprint is a refusal, never "no opinion".
 */
export function fingerprintsMatch(
  fromSdp: string | undefined,
  pinned: string,
): boolean {
  if (!fromSdp) return false;
  const left = normaliseFingerprint(fromSdp);
  const right = normaliseFingerprint(pinned);
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1)
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  return difference === 0;
}

/** Hex, lowercase, no separators. */
export function normaliseFingerprint(fingerprint: string): string {
  return fingerprint.replace(/[^0-9a-f]/gi, "").toLowerCase();
}

/** HMAC-SHA256, which the browser has natively. */
export async function hmac(secret: Bytes, message: Bytes): Promise<Bytes> {
  const key = await crypto.subtle.importKey(
    "raw",
    secret,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, message);
  return new Uint8Array(signature) as Bytes;
}

/** ECDSA P-256 over SHA-256, the phone's own key. */
function signWithKey(key: CryptoKey, bytes: Bytes): Promise<ArrayBuffer> {
  return crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, bytes);
}

/** Bytes compared without an early exit, so the time does not say how much matched. */
export function constantTimeEqual(
  left: Uint8Array,
  right: Uint8Array,
): boolean {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1)
    difference |= left[index] ^ right[index];
  return difference === 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** Kept for the tests that build a frame by hand. */
export function decodeAuthFrame(bytes: Uint8Array): AuthFrame {
  return JSON.parse(new TextDecoder().decode(bytes)) as AuthFrame;
}

/** The bytes of an auth sentence, for a test that wants to sign without the helper. */
export function authSentence(
  sessionId: string,
  nonce: string,
  macFingerprint: string,
): Bytes {
  return joined(
    AUTH_SCOPE,
    sessionId,
    nonce,
    normaliseFingerprint(macFingerprint),
  );
}

/** A nonce as text, for a caller that already has bytes. */
export function nonceText(bytes: Bytes): string {
  return toBase64Url(bytes);
}

/** Strings as bytes, re-exported so callers of this module need one import. */
export { utf8 };
