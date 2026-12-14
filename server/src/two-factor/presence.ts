/**
 * #425 etapa 2 — the local confirmation, without the native half.
 *
 * The computer signs a short, canonical string after the operating system proves the person is
 * there (Secure Enclave + Touch ID on macOS, TPM + Windows Hello on Windows). This module owns the
 * string and the seam: the server never trusts a bare boolean from the page, and a deployment
 * without a verifier keeps re-enrollment refused. The native key and sheet are a later step.
 *
 * The signature covers the recovery code's HASH, never the code: the local window can show the
 * action without ever seeing the secret.
 */

export const LOCAL_PRESENCE_VERSION = "425-local-v1";

export type LocalPresenceAction = "re_enroll";

/**
 * What the browser or the desktop hands back after the native sheet. The signature is ECDSA
 * P-256/SHA-256 over the UTF-8 payload; the thumbprint names the pinned key that signed it.
 */
export type LocalPresenceProof = {
  payload: string;
  signature: string;
  publicKeyThumbprint: string;
};

/**
 * The seam. Production has no implementation until the app is signed with an Apple team (and the
 * Windows equivalent); tests use a software P-256 key. A verifier answers only for the account it
 * pinned the key to, and a false answer is a refusal, never a fallback.
 */
export type LocalPresenceVerifier = {
  verify(input: {
    accountId: string;
    payload: string;
    signature: string;
    publicKeyThumbprint: string;
  }): Promise<boolean> | boolean;
};

/** The one canonical string the native sheet signs. Field order is part of the contract. */
export function localPresencePayload(input: {
  accountId: string;
  action: LocalPresenceAction;
  challengeId: string;
  nonce: string;
  recoveryCodeHash: string;
}): string {
  return [
    LOCAL_PRESENCE_VERSION,
    input.action,
    input.accountId,
    input.challengeId,
    input.nonce,
    input.recoveryCodeHash,
  ].join("|");
}
