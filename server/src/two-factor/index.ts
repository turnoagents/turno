/**
 * #476: the account's second factor.
 *
 * One factory so the server, the tests and a local deployment build the same thing. It is
 * deliberately independent of HTTP: the caller supplies the password check, the mailer and (when
 * #425 etapa 2 exists) the local confirmation, and gets back the service plus the session-guarded
 * routes.
 */

import type { AuditStore } from "../audit";
import type { Database } from "../db/client";
import {
  ATTEMPTS_BEFORE_LOCKOUT,
  BACKOFF_SECONDS_SCHEDULE,
  backoffSecondsForLevel,
  createPostgresTwoFactorLockoutStore,
  createTwoFactorAccountRateLimiter,
  TwoFactorAccountLockedError,
  type TwoFactorAccountRateLimiter,
  type TwoFactorLockoutRow,
  type TwoFactorLockoutStore,
} from "./lockout";
import type { LocalPresenceVerifier } from "./presence";
import {
  createTwoFactorService,
  type TwoFactorNotifier,
  type TwoFactorReauth,
  type TwoFactorService,
} from "./service";
import { createTwoFactorStore, type TwoFactorStore } from "./store";
import { type ActionAttestation, verifyActionAttestation } from "./totp";

export type TwoFactor = {
  service: TwoFactorService;
  store: TwoFactorStore;
  rateLimiter: TwoFactorAccountRateLimiter;
  /** The #302 door: true only for an account whose factor is confirmed. */
  isEnabled(userId: string): Promise<boolean>;
  /** A signed action result, or null when it was not minted here or has expired. */
  verifyAttestation(token: string): ActionAttestation | null;
};

export function createTwoFactor(options: {
  database: Database;
  /** The deployment secret; seals the TOTP secret and signs action attestations. */
  key: string;
  issuer: string;
  reauth: TwoFactorReauth;
  notifier?: TwoFactorNotifier;
  auditStore?: AuditStore;
  lockoutStore?: TwoFactorLockoutStore;
  /** #425 etapa 2. Absent in production until the signed app exists; tests pass a software key. */
  localPresence?: LocalPresenceVerifier;
  onDisabled?: (userId: string) => Promise<void>;
  now?: () => number;
}): TwoFactor {
  const store = createTwoFactorStore(options.database);
  const lockoutStore =
    options.lockoutStore ??
    createPostgresTwoFactorLockoutStore(options.database);
  const rateLimiter = createTwoFactorAccountRateLimiter({
    store: lockoutStore,
    ...(options.auditStore ? { auditStore: options.auditStore } : {}),
    ...(options.now
      ? { now: () => new Date((options.now as () => number)()) }
      : {}),
  });
  const service = createTwoFactorService({
    store,
    key: options.key,
    issuer: options.issuer,
    reauth: options.reauth,
    accountRateLimiter: rateLimiter,
    ...(options.notifier ? { notifier: options.notifier } : {}),
    ...(options.localPresence ? { localPresence: options.localPresence } : {}),
    ...(options.onDisabled ? { onDisabled: options.onDisabled } : {}),
    ...(options.now ? { now: options.now } : {}),
  });
  return {
    service,
    store,
    rateLimiter,
    isEnabled: (userId) => service.isEnabled(userId),
    verifyAttestation: (token) =>
      verifyActionAttestation({ token, key: options.key }),
  };
}

export {
  type LocalPresenceProof,
  type LocalPresenceVerifier,
  localPresencePayload,
} from "./presence";
export { createTwoFactorRoutes } from "./routes";
export {
  ATTESTATION_TTL_SECONDS,
  CHALLENGE_TTL_MS,
  createTwoFactorService,
  EMAIL_CODE_TTL_MS,
  LOCK_MS,
  MAX_EMAIL_CODE_FAILURES,
  MAX_TOTP_FAILURES,
  TwoFactorError,
  type TwoFactorNotifier,
  type TwoFactorReauth,
  type TwoFactorService,
} from "./service";
export {
  createTwoFactorStore,
  type TwoFactorStore,
  twoFactorEnabled,
} from "./store";
export {
  matchedTotpStep,
  mintActionAttestation,
  otpauthUrl,
  verifyActionAttestation,
} from "./totp";
export {
  ATTEMPTS_BEFORE_LOCKOUT,
  BACKOFF_SECONDS_SCHEDULE,
  backoffSecondsForLevel,
  createPostgresTwoFactorLockoutStore,
  createTwoFactorAccountRateLimiter,
  TwoFactorAccountLockedError,
  type TwoFactorAccountRateLimiter,
  type TwoFactorLockoutRow,
  type TwoFactorLockoutStore,
};
