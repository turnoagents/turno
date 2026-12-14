/**
 * The rules of #476, without HTTP and without a database.
 *
 * The account server is the one place that can say "this person proved a code". A sensitive action
 * mints a two-minute challenge, the person confirms a fresh TOTP code against it, and the server
 * returns a signed attestation. The challenge is consumed once, the TOTP step is accepted once,
 * and a recovery code only ever re-enrolls the factor — it never approves a device.
 *
 * The clock is injected. Tests move it; production passes Date.now.
 */

import { randomBytes } from "node:crypto";
import type { TwoFactorAction } from "../db/schema/two-factor";
import {
  createEmailRateLimiter,
  type EmailRateLimiter,
} from "../email/rate-limit";
import {
  TwoFactorAccountLockedError,
  type TwoFactorAccountRateLimiter,
} from "./lockout";
import { type LocalPresenceVerifier, localPresencePayload } from "./presence";
import type { TwoFactorStore } from "./store";
import {
  type ActionAttestation,
  generateEmailCode,
  generateRecoveryCodes,
  generateTotpSecret,
  hashEmailCode,
  hashRecoveryCode,
  matchedTotpStep,
  mintActionAttestation,
  openTotpSecret,
  otpauthUrl,
  sealTotpSecret,
} from "./totp";

export const CHALLENGE_TTL_MS = 2 * 60 * 1000;
export const EMAIL_CODE_TTL_MS = 10 * 60 * 1000;
export const MAX_TOTP_FAILURES = 10;
export const LOCK_MS = 15 * 60 * 1000;
export const MAX_EMAIL_CODE_FAILURES = 5;
export const EMAIL_CODE_ACCOUNT_MAX = 3;
export const EMAIL_CODE_ACCOUNT_WINDOW_MS = 15 * 60 * 1_000;
export const EMAIL_CODE_IP_MAX = 10;
export const EMAIL_CODE_IP_WINDOW_MS = 60 * 60 * 1_000;
export const ATTESTATION_TTL_SECONDS = 2 * 60;

export type TwoFactorErrorCode =
  | "authentication_required"
  | "already_enabled"
  | "not_enabled"
  | "not_pending"
  | "invalid_code"
  | "code_replayed"
  | "account_locked"
  | "reauth_required"
  | "invalid_password"
  | "invalid_email_code"
  | "email_code_too_many"
  | "email_code_rate_limited"
  | "action_invalid"
  | "challenge_expired"
  | "local_confirmation_required"
  | "local_confirmation_invalid"
  | "factor_unreadable";

export class TwoFactorError extends Error {
  constructor(
    readonly code: TwoFactorErrorCode,
    readonly status: number,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "TwoFactorError";
  }
}

export type TwoFactorReauth = {
  /** Whether the account has a password to confirm. Passwordless accounts get a mailed code. */
  hasPassword(userId: string): Promise<boolean>;
  /** Better Auth's own password check for the current session. */
  verifyPassword(input: {
    headers: Headers;
    password: string;
  }): Promise<boolean>;
};

export type TwoFactorNotifier = {
  emailCode(input: {
    to: string;
    code: string;
    purpose: string;
    locale?: string;
  }): Promise<void>;
  notice(input: {
    to: string;
    event: "enabled" | "disabled" | "recovery_regenerated" | "account_locked";
    locale?: string;
  }): Promise<void>;
};

export type TwoFactorService = ReturnType<typeof createTwoFactorService>;

export function createTwoFactorService(options: {
  store: TwoFactorStore;
  /** The deployment secret that seals the TOTP secret and signs action attestations. */
  key: string;
  issuer: string;
  reauth: TwoFactorReauth;
  notifier?: TwoFactorNotifier;
  /**
   * #772 (A-01): Persistent per-account rate limiter in Postgres with exponential backoff,
   * multi-IP tracking, audit recording, and automatic cooldown release.
   */
  accountRateLimiter?: TwoFactorAccountRateLimiter;
  /**
   * #425 etapa 2. Re-enrolling with a recovery code must be confirmed on the person's own
   * computer, out of the agent's reach. Production has no verifier until the app is signed; the
   * route then refuses and never falls back to the recovery code alone. Tests pass a software
   * P-256 verifier through this seam.
   */
  localPresence?: LocalPresenceVerifier;
  /** Called after a confirmed disable, so #302 can close what the factor was protecting. */
  onDisabled?: (userId: string) => Promise<void>;
  /** #776: optional overrides for per-account (3/15m) and per-IP (10/1h) email code limiters. */
  emailCodeAccountLimiter?: EmailRateLimiter;
  emailCodeIpLimiter?: EmailRateLimiter;
  locale?: "pt-BR" | "en";
  now?: () => number;
}) {
  const store = options.store;
  const now = options.now ?? Date.now;
  const at = () => new Date(now());
  const emailCodeAccountLimiter =
    options.emailCodeAccountLimiter ??
    createEmailRateLimiter({
      max: EMAIL_CODE_ACCOUNT_MAX,
      windowMs: EMAIL_CODE_ACCOUNT_WINDOW_MS,
      now,
    });
  const emailCodeIpLimiter =
    options.emailCodeIpLimiter ??
    createEmailRateLimiter({
      max: EMAIL_CODE_IP_MAX,
      windowMs: EMAIL_CODE_IP_WINDOW_MS,
      now,
    });

  function retryAt(date: Date): string {
    return date.toISOString();
  }

  async function factorOrThrow(userId: string) {
    const factor = await store.factor(userId);
    if (!factor?.enabledAt)
      throw new TwoFactorError(
        "not_enabled",
        409,
        "Two-step verification is not enabled for this account.",
      );
    return factor;
  }

  /** Per-user lock serializing legacy store.attempts + store.recordFailure reservations. */
  const legacyReserveLocks = new Map<string, Promise<void>>();
  async function withLegacyLock<T>(
    userId: string,
    work: () => Promise<T>,
  ): Promise<T> {
    const previous = legacyReserveLocks.get(userId) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => next);
    legacyReserveLocks.set(userId, tail);
    await previous;
    try {
      return await work();
    } finally {
      release();
      if (legacyReserveLocks.get(userId) === tail) {
        legacyReserveLocks.delete(userId);
      }
    }
  }

  type AttemptReservation = {
    rejectWrongCode: () => Promise<never>;
    /** Refunds the tentative reservation after a valid proof (never a wrong code). */
    release: () => Promise<void>;
  };

  /**
   * Reserves one verification attempt BEFORE checking any code (#772 burst fix).
   * - Account rate limiter: atomic SELECT ... FOR UPDATE (or per-user lock) increments first and
   *   rejects with 429 account_locked if already locked.
   * - Legacy store: serialized per-user check + increment before code check.
   * On success the caller clears the counters via store.clearFailures + accountRateLimiter.recordSuccess.
   */
  async function reserveVerificationAttempt(
    userId: string,
    failureContext?: {
      ipAddress?: string | null;
      kind?: "totp" | "recovery" | "reauth";
      email?: string;
      pendingEnrollment?: boolean;
      skipLegacy?: boolean;
    },
  ): Promise<AttemptReservation> {
    const kind = failureContext?.kind ?? "totp";
    let accountReservation:
      | Awaited<
          ReturnType<
            NonNullable<typeof options.accountRateLimiter>["reserveAttempt"]
          >
        >
      | undefined;

    if (options.accountRateLimiter && !failureContext?.pendingEnrollment) {
      try {
        accountReservation = await options.accountRateLimiter.reserveAttempt({
          userId,
          ipAddress: failureContext?.ipAddress,
          kind,
        });
      } catch (error) {
        if (error instanceof TwoFactorAccountLockedError)
          throw new TwoFactorError(
            "account_locked",
            429,
            "Too many wrong codes. Try again later.",
            {
              retryAt: retryAt(error.lockedUntil),
              retryAfterSeconds: error.retryAfterSeconds,
            },
          );
        throw error;
      }
    }

    const legacyResult = failureContext?.skipLegacy
      ? { failures: 0, lockedUntil: null as Date | null }
      : await withLegacyLock(userId, async () => {
          const attempts = await store.attempts(userId);
          if (attempts.lockedUntil && attempts.lockedUntil.getTime() > now()) {
            throw new TwoFactorError(
              "account_locked",
              429,
              "Too many wrong codes. Try again later.",
              { retryAt: retryAt(attempts.lockedUntil) },
            );
          }
          return store.recordFailure({
            userId,
            now: at(),
            maxFailures: MAX_TOTP_FAILURES,
            lockMs: LOCK_MS,
          });
        });

    return {
      rejectWrongCode: async () => {
        if (accountReservation) {
          await accountReservation.onFailure();
          if (accountReservation.locked) {
            if (accountReservation.notified && failureContext?.email) {
              await notice({
                to: failureContext.email,
                event: "account_locked",
              });
            }
            const lockedUntil =
              accountReservation.lockedUntil ??
              new Date(now() + accountReservation.retryAfterSeconds * 1000);
            throw new TwoFactorError(
              "account_locked",
              429,
              "Too many wrong codes. Try again later.",
              {
                retryAt: retryAt(lockedUntil),
                retryAfterSeconds: accountReservation.retryAfterSeconds,
              },
            );
          }
        }
        if (
          legacyResult.lockedUntil &&
          legacyResult.lockedUntil.getTime() > now()
        ) {
          throw new TwoFactorError(
            "account_locked",
            429,
            "Too many wrong codes. Try again later.",
            { retryAt: retryAt(legacyResult.lockedUntil) },
          );
        }
        throw new TwoFactorError(
          "invalid_code",
          401,
          kind === "recovery"
            ? "That recovery code is not valid or was already used."
            : "That code is not valid.",
        );
      },
      release: async () => {
        if (!accountReservation) return;
        await options.accountRateLimiter?.releaseAttempt(userId, {
          createdLock: accountReservation.locked,
          expectedFailedAttempts: accountReservation.failedAttempts,
        });
      },
    };
  }

  async function assertNotLocked(userId: string): Promise<void> {
    if (options.accountRateLimiter) {
      try {
        await options.accountRateLimiter.assertNotLocked(userId);
      } catch (error) {
        if (error instanceof TwoFactorAccountLockedError)
          throw new TwoFactorError(
            "account_locked",
            429,
            "Too many wrong codes. Try again later.",
            {
              retryAt: retryAt(error.lockedUntil),
              retryAfterSeconds: error.retryAfterSeconds,
            },
          );
        throw error;
      }
    }
    const attempts = await store.attempts(userId);
    if (attempts.lockedUntil && attempts.lockedUntil.getTime() > now())
      throw new TwoFactorError(
        "account_locked",
        429,
        "Too many wrong codes. Try again later.",
        { retryAt: retryAt(attempts.lockedUntil) },
      );
  }

  /** Opens the sealed secret; a rotated deployment secret is an error, not a silent bypass. */
  async function secretOf(userId: string): Promise<string> {
    const factor = await factorOrThrow(userId);
    try {
      return await openTotpSecret({
        ciphertext: factor.secretCiphertext,
        key: options.key,
      });
    } catch {
      throw new TwoFactorError(
        "factor_unreadable",
        500,
        "The stored factor cannot be read. Contact support.",
      );
    }
  }

  /**
   * Verifies a TOTP code once. A wrong code spends the account budget; a replayed one is refused
   * without being counted as a new guess.
   */
  async function proveCode(
    userId: string,
    code: string,
    contextInfo?: { ipAddress?: string | null; email?: string },
  ): Promise<void> {
    const reservation = await reserveVerificationAttempt(userId, {
      ...contextInfo,
      kind: "totp",
    });
    let secret: string;
    try {
      secret = await secretOf(userId);
    } catch (error) {
      // The code was never checked: do not charge the person for a server-side read failure.
      await reservation.release();
      throw error;
    }
    const step = await matchedTotpStep({ secret, code, now: now() });
    if (step === null) await reservation.rejectWrongCode();
    const accepted = await store.acceptStep({
      userId,
      step: step as number,
      now: at(),
    });
    if (!accepted) {
      // A replayed code was correct once; it is not a new guess and must not spend the budget.
      await reservation.release();
      throw new TwoFactorError(
        "code_replayed",
        409,
        "That code was already used. Wait for the next one.",
      );
    }
    await store.clearFailures(userId);
    await options.accountRateLimiter?.recordSuccess(userId);
  }

  /**
   * The proof that the person is still the person: the account password, or a mailed code for an
   * account that has no password. Never the mere fact of a live session.
   */
  async function proveReauth(input: {
    userId: string;
    headers: Headers;
    purpose: string;
    password?: string;
    emailCode?: string;
  }): Promise<void> {
    const hasPassword = await options.reauth.hasPassword(input.userId);
    if (hasPassword) {
      if (!input.password)
        throw new TwoFactorError(
          "reauth_required",
          401,
          "Confirm your password to continue.",
          { method: "password" },
        );
      const ok = await options.reauth
        .verifyPassword({ headers: input.headers, password: input.password })
        .catch(() => false);
      if (!ok)
        throw new TwoFactorError(
          "invalid_password",
          401,
          "That password is not correct.",
        );
      return;
    }
    if (!input.emailCode)
      throw new TwoFactorError(
        "reauth_required",
        401,
        "Confirm the code sent to your email to continue.",
        { method: "email_code" },
      );
    const result = await store.consumeEmailCode({
      userId: input.userId,
      purpose: input.purpose,
      codeHash: hashEmailCode(input.emailCode),
      now: at(),
      maxFailures: MAX_EMAIL_CODE_FAILURES,
    });
    if (result === "ok") return;
    if (result === "too_many")
      throw new TwoFactorError(
        "email_code_too_many",
        429,
        "Too many wrong codes. Ask for a new one.",
      );
    if (result === "invalid")
      throw new TwoFactorError(
        "invalid_email_code",
        401,
        "That code is not valid.",
      );
    throw new TwoFactorError(
      "invalid_email_code",
      401,
      "That code expired. Ask for a new one.",
    );
  }

  /** A notice is information, never the action itself; a mail failure must not undo the factor. */
  async function notice(input: {
    to: string;
    event: "enabled" | "disabled" | "recovery_regenerated" | "account_locked";
    locale?: string;
  }): Promise<void> {
    try {
      await options.notifier?.notice(input);
    } catch {
      // The action already succeeded; the account server's mail failure is not the person's.
    }
  }

  async function requestEmailCode(input: {
    userId: string;
    email: string;
    purpose: string;
    ipAddress?: string | null;
    locale?: string;
  }): Promise<{ expiresAt: string }> {
    const accountKey = `2fa-email:account:${input.userId}`;
    const ip =
      typeof input.ipAddress === "string" &&
      input.ipAddress.trim() &&
      input.ipAddress.trim() !== "unknown"
        ? input.ipAddress.trim()
        : null;
    const ipKey = ip ? `2fa-email:ip:${ip}` : null;

    const accountReservation = emailCodeAccountLimiter.reserve(accountKey);
    const ipReservation = ipKey
      ? emailCodeIpLimiter.reserve(ipKey)
      : { allowed: true as const, release: () => undefined };

    if (!accountReservation.allowed || !ipReservation.allowed) {
      if (accountReservation.allowed) accountReservation.release();
      if (ipReservation.allowed) ipReservation.release();
      const retryAfterSeconds = !accountReservation.allowed
        ? accountReservation.retryAfterSeconds
        : !ipReservation.allowed
          ? ipReservation.retryAfterSeconds
          : 60;
      const lang = input.locale ?? options.locale ?? "pt-BR";
      const message = lang.startsWith("en")
        ? "Too many verification codes requested. Try again later."
        : "Muitos códigos solicitados. Tente novamente mais tarde.";
      throw new TwoFactorError("email_code_rate_limited", 429, message, {
        retryAfterSeconds,
      });
    }

    const code = generateEmailCode();
    const expiresAt = new Date(now() + EMAIL_CODE_TTL_MS);
    try {
      await store.createEmailCode({
        userId: input.userId,
        purpose: input.purpose,
        codeHash: hashEmailCode(code),
        now: at(),
        expiresAt,
      });
      await options.notifier?.emailCode({
        to: input.email,
        code,
        purpose: input.purpose,
        ...(input.locale ? { locale: input.locale } : {}),
      });
    } catch (error) {
      accountReservation.release();
      ipReservation.release();
      throw error;
    }
    return { expiresAt: expiresAt.toISOString() };
  }

  async function confirmChallenge(input: {
    userId: string;
    email?: string;
    action: TwoFactorAction;
    challengeId: string;
    code: string;
    ipAddress?: string | null;
  }) {
    await factorOrThrow(input.userId);
    const challenge = await store.challenge(input.userId, input.challengeId);
    if (!challenge || challenge.action !== input.action)
      throw new TwoFactorError(
        "challenge_expired",
        409,
        "This request expired. Start the action again.",
      );
    if (challenge.consumedAt || challenge.expiresAt.getTime() <= now())
      throw new TwoFactorError(
        "challenge_expired",
        409,
        "This request expired. Start the action again.",
      );
    await proveCode(input.userId, input.code, {
      ipAddress: input.ipAddress,
      email: input.email,
    });
    const consumed = await store.consumeChallenge({
      userId: input.userId,
      id: challenge.id,
      action: input.action,
      now: at(),
    });
    if (!consumed)
      throw new TwoFactorError(
        "challenge_expired",
        409,
        "This request expired. Start the action again.",
      );
    const confirmedAt = Math.floor(now() / 1000);
    const attestation: ActionAttestation = {
      v: 1,
      accountId: input.userId,
      action: input.action,
      deviceKeyThumbprint: challenge.deviceKeyThumbprint,
      challengeId: challenge.id,
      confirmedAt,
      expiresAt: confirmedAt + ATTESTATION_TTL_SECONDS,
    };
    return {
      attestation,
      token: mintActionAttestation({ attestation, key: options.key }),
    };
  }

  return {
    async isEnabled(userId: string) {
      return Boolean((await store.factor(userId))?.enabledAt);
    },

    async status(userId: string) {
      const factor = await store.factor(userId);
      const attempts = await store.attempts(userId);
      // The persistent account lock is the one a reload must show; the legacy row is the fallback
      // for a deployment/test without the new limiter (#772 r2, P3).
      const rate = options.accountRateLimiter
        ? await options.accountRateLimiter.status(userId)
        : null;
      const legacyLocked =
        attempts.lockedUntil && attempts.lockedUntil.getTime() > now()
          ? attempts.lockedUntil
          : null;
      const lockedUntil = rate?.lockedUntil ?? legacyLocked;
      return {
        enabled: Boolean(factor?.enabledAt),
        pending: Boolean(factor && !factor.enabledAt),
        recoveryCodesRemaining: factor?.enabledAt
          ? await store.recoveryCodeCount(userId)
          : 0,
        lockedUntil: lockedUntil ? lockedUntil.toISOString() : null,
      };
    },

    /**
     * Starts (or restarts) an enrollment. The secret is returned once; the row keeps only its
     * sealed form. A person must prove the password (or the mailed code) first, so a stolen
     * session cannot quietly add a factor of its own.
     */
    async enroll(input: {
      userId: string;
      email: string;
      headers: Headers;
      password?: string;
      emailCode?: string;
    }) {
      const existing = await store.factor(input.userId);
      if (existing?.enabledAt)
        throw new TwoFactorError(
          "already_enabled",
          409,
          "Two-step verification is already on. Disable it with a code first.",
        );
      await proveReauth({
        userId: input.userId,
        headers: input.headers,
        purpose: "enroll_2fa",
        ...(input.password ? { password: input.password } : {}),
        ...(input.emailCode ? { emailCode: input.emailCode } : {}),
      });
      const secret = generateTotpSecret();
      const saved = await store.savePending({
        userId: input.userId,
        secretCiphertext: await sealTotpSecret({ secret, key: options.key }),
        now: at(),
      });
      if (!saved)
        throw new TwoFactorError(
          "already_enabled",
          409,
          "Two-step verification is already on.",
        );
      return {
        secret,
        otpauthUrl: otpauthUrl({
          secret,
          issuer: options.issuer,
          account: input.email,
        }),
      };
    },

    /**
     * Confirms the pending secret. Recovery codes are returned once, in the same answer that turns
     * the factor on; only their hashes are stored.
     */
    async verifyEnrollment(input: {
      userId: string;
      email: string;
      code: string;
      ipAddress?: string | null;
    }) {
      const factor = await store.factor(input.userId);
      if (!factor)
        throw new TwoFactorError(
          "not_pending",
          409,
          "Start the enrollment first.",
        );
      if (factor.enabledAt)
        throw new TwoFactorError(
          "already_enabled",
          409,
          "Two-step verification is already on.",
        );
      const reservation = await reserveVerificationAttempt(input.userId, {
        kind: "totp",
        pendingEnrollment: true,
      });
      let secret: string;
      try {
        secret = await openTotpSecret({
          ciphertext: factor.secretCiphertext,
          key: options.key,
        });
      } catch {
        await reservation.release();
        throw new TwoFactorError(
          "factor_unreadable",
          500,
          "The stored secret cannot be read. Start again.",
        );
      }
      const step = await matchedTotpStep({
        secret,
        code: input.code,
        now: now(),
      });
      if (step === null) await reservation.rejectWrongCode();
      const accepted = await store.acceptStep({
        userId: input.userId,
        step: step as number,
        now: at(),
      });
      if (!accepted) {
        await reservation.release();
        throw new TwoFactorError(
          "code_replayed",
          409,
          "That code was already used. Wait for the next one.",
        );
      }
      const enabled = await store.enable({ userId: input.userId, now: at() });
      if (!enabled) {
        await reservation.release();
        throw new TwoFactorError(
          "not_pending",
          409,
          "The enrollment changed. Start again.",
        );
      }
      const codes = generateRecoveryCodes();
      await store.saveRecoveryCodes({
        userId: input.userId,
        codeHashes: codes.map((entry) => entry.hash),
        now: at(),
      });
      await store.clearFailures(input.userId);
      await options.accountRateLimiter?.recordSuccess(input.userId);
      await notice({ to: input.email, event: "enabled" });
      return { recoveryCodes: codes.map((entry) => entry.code) };
    },

    /** Mails a one-time proof to a passwordless account. The code is never returned. */
    requestEmailCode,

    /**
     * Creates a two-minute action challenge. The reauthentication proof is spent here, before the
     * code; the TOTP code itself is spent on confirm.
     */
    async createChallenge(input: {
      userId: string;
      action: TwoFactorAction;
      deviceKeyThumbprint: string;
      headers: Headers;
      password?: string;
      emailCode?: string;
      ipAddress?: string | null;
    }) {
      await factorOrThrow(input.userId);
      const thumbprint = input.deviceKeyThumbprint.trim();
      if (!thumbprint || thumbprint.length > 200)
        throw new TwoFactorError(
          "action_invalid",
          422,
          "Name the device the action applies to.",
        );
      const hasReauthProof = Boolean(input.password || input.emailCode);
      if (hasReauthProof) {
        await assertNotLocked(input.userId);
        const reservation = await reserveVerificationAttempt(input.userId, {
          kind: "reauth",
          skipLegacy: true,
          ipAddress: input.ipAddress,
        });
        try {
          await proveReauth({
            userId: input.userId,
            headers: input.headers,
            purpose: input.action,
            ...(input.password ? { password: input.password } : {}),
            ...(input.emailCode ? { emailCode: input.emailCode } : {}),
          });
        } catch (error) {
          if (
            error instanceof TwoFactorError &&
            (error.code === "invalid_password" ||
              error.code === "invalid_email_code" ||
              error.code === "email_code_too_many")
          ) {
            await reservation.rejectWrongCode().catch((lockErr) => {
              if (
                lockErr instanceof TwoFactorError &&
                lockErr.code === "account_locked"
              ) {
                throw lockErr;
              }
              throw error;
            });
          }
          // No proof was spent (for example `reauth_required`): do not leave the person with a
          // reservation they never used.
          await reservation.release();
          throw error;
        }
        await reservation.release();
      } else {
        await assertNotLocked(input.userId);
        await proveReauth({
          userId: input.userId,
          headers: input.headers,
          purpose: input.action,
        });
      }
      const challenge = await store.createChallenge({
        userId: input.userId,
        action: input.action,
        deviceKeyThumbprint: thumbprint,
        nonce: randomBytes(18).toString("base64url"),
        now: at(),
        expiresAt: new Date(now() + CHALLENGE_TTL_MS),
      });
      return {
        challengeId: challenge.id,
        action: challenge.action,
        deviceKeyThumbprint: challenge.deviceKeyThumbprint,
        nonce: challenge.nonce,
        expiresAt: challenge.expiresAt.toISOString(),
      };
    },

    /** Spends one code against one challenge; see `confirmChallenge` above. */
    confirmChallenge,
    /**
     * Turns the factor off. It is deliberately not a single call with a code: the client first
     * creates the `disable_2fa` challenge (with reauth), then confirms it here.
     */
    async disable(input: {
      userId: string;
      email: string;
      challengeId: string;
      code: string;
      ipAddress?: string | null;
    }): Promise<{ disabled: true }> {
      await factorOrThrow(input.userId);
      await confirmChallenge({
        userId: input.userId,
        email: input.email,
        action: "disable_2fa",
        challengeId: input.challengeId,
        code: input.code,
        ipAddress: input.ipAddress,
      });
      await store.disable(input.userId);
      await options.onDisabled?.(input.userId);
      await notice({ to: input.email, event: "disabled" });
      return { disabled: true };
    },

    /** Replaces the recovery codes after a fresh `regenerate_recovery` confirmation. */
    async regenerateRecovery(input: {
      userId: string;
      email: string;
      challengeId: string;
      code: string;
      ipAddress?: string | null;
    }) {
      await factorOrThrow(input.userId);
      await confirmChallenge({
        userId: input.userId,
        email: input.email,
        action: "regenerate_recovery",
        challengeId: input.challengeId,
        code: input.code,
        ipAddress: input.ipAddress,
      });
      const codes = generateRecoveryCodes();
      await store.saveRecoveryCodes({
        userId: input.userId,
        codeHashes: codes.map((entry) => entry.hash),
        now: at(),
      });
      await notice({
        to: input.email,
        event: "recovery_regenerated",
      });
      return { recoveryCodes: codes.map((entry) => entry.code) };
    },

    /**
     * First half of recovery: binds a still-unused recovery code to a two-minute challenge and
     * returns the canonical string the computer must sign. The code is checked, not spent.
     */
    async createReEnrollChallenge(input: {
      userId: string;
      email?: string;
      recoveryCode: string;
      publicKeyThumbprint?: string;
      ipAddress?: string | null;
      headers?: Headers;
      password?: string;
      emailCode?: string;
    }) {
      await factorOrThrow(input.userId);
      await assertNotLocked(input.userId);
      // Without the local confirmation this build cannot finish the flow: say so before asking for
      // a password/email code, so no reauthentication proof is spent on a 503 (#772 r3).
      if (!options.localPresence)
        throw new TwoFactorError(
          "local_confirmation_required",
          503,
          "Re-enrolling needs confirmation on your own computer, which this build cannot do yet.",
        );
      const hasReauthProof = Boolean(input.password || input.emailCode);
      if (!hasReauthProof) {
        await proveReauth({
          userId: input.userId,
          headers: input.headers ?? new Headers(),
          purpose: "re_enroll",
        });
      }
      // Reserve atomically BEFORE verifying reauth + recovery code (#772 burst fix).
      const reservation = await reserveVerificationAttempt(input.userId, {
        ipAddress: input.ipAddress,
        email: input.email,
        kind: "recovery",
      });
      try {
        await proveReauth({
          userId: input.userId,
          headers: input.headers ?? new Headers(),
          purpose: "re_enroll",
          ...(input.password ? { password: input.password } : {}),
          ...(input.emailCode ? { emailCode: input.emailCode } : {}),
        });
      } catch (error) {
        if (
          error instanceof TwoFactorError &&
          (error.code === "invalid_password" ||
            error.code === "invalid_email_code" ||
            error.code === "email_code_too_many")
        ) {
          await reservation.rejectWrongCode().catch((lockErr) => {
            if (
              lockErr instanceof TwoFactorError &&
              lockErr.code === "account_locked"
            ) {
              throw lockErr;
            }
            throw error;
          });
        }
        // No proof was spent (for example `reauth_required`): do not leave the person with a
        // reservation they never used.
        await reservation.release();
        throw error;
      }
      const codeHash = hashRecoveryCode(input.recoveryCode);
      if (!(await store.hasUnusedRecoveryCode(input.userId, codeHash)))
        await reservation.rejectWrongCode();
      await store.clearFailures(input.userId);
      await options.accountRateLimiter?.recordSuccess(input.userId);
      const challenge = await store.createChallenge({
        userId: input.userId,
        action: "re_enroll",
        deviceKeyThumbprint:
          input.publicKeyThumbprint?.trim() || "local-presence",
        nonce: randomBytes(18).toString("base64url"),
        recoveryCodeHash: codeHash,
        now: at(),
        expiresAt: new Date(now() + CHALLENGE_TTL_MS),
      });
      return {
        challengeId: challenge.id,
        action: "re_enroll" as const,
        nonce: challenge.nonce,
        payload: localPresencePayload({
          accountId: input.userId,
          action: "re_enroll",
          challengeId: challenge.id,
          nonce: challenge.nonce,
          recoveryCodeHash: codeHash,
        }),
        expiresAt: challenge.expiresAt.toISOString(),
      };
    },

    /**
     * Second half: verifies the computer's signature over the exact challenge, consumes the
     * challenge once, then spends the recovery code and starts a new pending secret. A recovery
     * code alone never re-enrolls, and a valid signature for another action/code does not pass.
     */
    async reEnroll(input: {
      userId: string;
      email: string;
      recoveryCode: string;
      challengeId: string;
      signature: string;
      publicKeyThumbprint: string;
      ipAddress?: string | null;
    }) {
      await factorOrThrow(input.userId);
      await assertNotLocked(input.userId);
      const codeHash = hashRecoveryCode(input.recoveryCode);
      const challenge = await store.challenge(input.userId, input.challengeId);
      if (!challenge)
        throw new TwoFactorError(
          "challenge_expired",
          409,
          "This recovery request expired. Start it again.",
        );
      if (
        challenge.action !== "re_enroll" ||
        challenge.consumedAt ||
        challenge.expiresAt.getTime() <= now() ||
        challenge.recoveryCodeHash !== codeHash
      )
        throw new TwoFactorError(
          "challenge_expired",
          409,
          "This recovery request expired. Start it again.",
        );
      if (!options.localPresence)
        throw new TwoFactorError(
          "local_confirmation_required",
          503,
          "Re-enrolling needs confirmation on your own computer, which this build cannot do yet.",
        );
      /*
       * The challenge is bound to the key that opened it. A verifier that trusts more than one key
       * (a rotation window) must still not let the old key finish a challenge the new one opened.
       */
      if (
        challenge.deviceKeyThumbprint &&
        challenge.deviceKeyThumbprint !== input.publicKeyThumbprint
      )
        throw new TwoFactorError(
          "local_confirmation_invalid",
          401,
          "The confirmation on the computer is not valid.",
        );
      const payload = localPresencePayload({
        accountId: input.userId,
        action: "re_enroll",
        challengeId: challenge.id,
        nonce: challenge.nonce,
        recoveryCodeHash: codeHash,
      });
      const verified = await Promise.resolve(
        options.localPresence.verify({
          accountId: input.userId,
          payload,
          signature: input.signature,
          publicKeyThumbprint: input.publicKeyThumbprint,
        }),
      ).catch(() => false);
      if (!verified)
        throw new TwoFactorError(
          "local_confirmation_invalid",
          401,
          "The confirmation on the computer is not valid.",
        );
      const reservation = await reserveVerificationAttempt(input.userId, {
        ipAddress: input.ipAddress,
        email: input.email,
        kind: "recovery",
      });
      const secret = generateTotpSecret();
      const outcome = await store.consumeReEnroll({
        userId: input.userId,
        challengeId: challenge.id,
        codeHash,
        secretCiphertext: await sealTotpSecret({ secret, key: options.key }),
        now: at(),
      });
      if (outcome === "code_spent") await reservation.rejectWrongCode();
      if (outcome === "challenge_expired")
        throw new TwoFactorError(
          "challenge_expired",
          409,
          "This recovery request expired. Start it again.",
        );
      if (outcome === "not_enabled")
        throw new TwoFactorError(
          "not_enabled",
          409,
          "Two-step verification is not enabled for this account.",
        );
      await store.clearFailures(input.userId);
      await options.accountRateLimiter?.recordSuccess(input.userId);
      return {
        secret,
        otpauthUrl: otpauthUrl({
          secret,
          issuer: options.issuer,
          account: input.email,
        }),
      };
    },

    /**
     * Recovery re-enrollment after the computer confirmation was postponed (28/11).
     *
     * The person who lost the authenticator proves the password and spends one unused recovery
     * code; that starts a new pending secret. The old factor is replaced only in the same
     * transaction that spends the code, so a wrong password or a spent code leaves everything as
     * it was. The new factor is not active until `verifyEnrollment` accepts the first code, and
     * that answer carries a new set of recovery codes.
     *
     * This is deliberately weaker than #425 etapa 2 (which also asks the computer to sign the
     * challenge); it is the temporary way back for the beta, with the computer confirmation still
     * to come.
     */
    async reEnrollWithRecovery(input: {
      userId: string;
      email: string;
      headers: Headers;
      recoveryCode: string;
      password?: string;
      emailCode?: string;
      ipAddress?: string | null;
    }) {
      await factorOrThrow(input.userId);
      await assertNotLocked(input.userId);
      const recoveryCode = input.recoveryCode.trim();
      if (!recoveryCode)
        throw new TwoFactorError(
          "invalid_code",
          422,
          "Enter one of your recovery codes.",
        );
      const hasReauthProof = Boolean(input.password || input.emailCode);
      if (!hasReauthProof) {
        await proveReauth({
          userId: input.userId,
          headers: input.headers,
          purpose: "re_enroll",
        });
      }
      // Reserve atomically BEFORE verifying reauth + recovery code (#772 burst fix).
      const reservation = await reserveVerificationAttempt(input.userId, {
        ipAddress: input.ipAddress,
        email: input.email,
        kind: "recovery",
      });
      try {
        await proveReauth({
          userId: input.userId,
          headers: input.headers,
          purpose: "re_enroll",
          ...(input.password ? { password: input.password } : {}),
          ...(input.emailCode ? { emailCode: input.emailCode } : {}),
        });
      } catch (error) {
        if (
          error instanceof TwoFactorError &&
          (error.code === "invalid_password" ||
            error.code === "invalid_email_code" ||
            error.code === "email_code_too_many")
        ) {
          await reservation.rejectWrongCode().catch((lockErr) => {
            if (
              lockErr instanceof TwoFactorError &&
              lockErr.code === "account_locked"
            ) {
              throw lockErr;
            }
            throw error;
          });
        }
        // No proof was spent (for example `reauth_required`): do not leave the person with a
        // reservation they never used.
        await reservation.release();
        throw error;
      }
      const secret = generateTotpSecret();
      const outcome = await store.consumeRecoveryAndReplace({
        userId: input.userId,
        codeHash: hashRecoveryCode(recoveryCode),
        secretCiphertext: await sealTotpSecret({ secret, key: options.key }),
        now: at(),
      });
      if (outcome === "code_spent") await reservation.rejectWrongCode();
      if (outcome === "not_enabled")
        throw new TwoFactorError(
          "not_enabled",
          409,
          "Two-step verification is not enabled for this account.",
        );
      await store.clearFailures(input.userId);
      await options.accountRateLimiter?.recordSuccess(input.userId);
      return {
        secret,
        otpauthUrl: otpauthUrl({
          secret,
          issuer: options.issuer,
          account: input.email,
        }),
      };
    },
  };
}
