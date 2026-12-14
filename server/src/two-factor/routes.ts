/**
 * The account's two-step verification door (#476).
 *
 * Mounted under `/api/account`. Every path is behind the same session guard as the rest of the
 * app, and every answer is `no-store`: a secret, a recovery code or a challenge never sits in a
 * shared cache. The bodies are small and explicit because the caller is our own app, not a
 * general-purpose API.
 */

import type { Context, MiddlewareHandler } from "hono";
import { Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { AppVariables, AuthenticatedAccount } from "../auth/guards";
import {
  TWO_FACTOR_ACTIONS,
  type TwoFactorAction,
} from "../db/schema/two-factor";
import { TwoFactorError, type TwoFactorService } from "./service";

const CODE = /^\d{6}$/;

function isAction(value: string): value is TwoFactorAction {
  // `re_enroll` has its own recovery flow (recovery code + local signature), not the TOTP one.
  return (
    value !== "re_enroll" &&
    (TWO_FACTOR_ACTIONS as readonly string[]).includes(value)
  );
}

function text(value: unknown, max = 200): string | undefined {
  return typeof value === "string" && value.trim()
    ? value.trim().slice(0, max)
    : undefined;
}

function code(value: unknown): string | undefined {
  const trimmed = text(value, 12)?.replace(/\s/g, "");
  return trimmed && CODE.test(trimmed) ? trimmed : undefined;
}

function noStore(context: {
  header: (name: string, value: string) => void;
}): void {
  context.header("cache-control", "no-store");
}

function refusal(error: unknown): {
  body: Record<string, unknown>;
  status: number;
} {
  if (error instanceof TwoFactorError)
    return {
      status: error.status,
      body: {
        error: error.message,
        code: error.code,
        ...(error.details ?? {}),
      },
    };
  return {
    status: 500,
    body: {
      error: "Two-step verification is unavailable right now.",
      code: "two_factor_unavailable",
    },
  };
}

export function createTwoFactorRoutes(options: {
  /**
   * The workspace guard. Every route that disables, regenerates or confirms a sensitive action
   * stays here: a role-less account must not be able to turn its own factor off or replace the
   * recovery codes.
   */
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
  /**
   * The account guard for activation only (#476, brief 3). A guest can turn the factor **on** and
   * prove it, because that is exactly what makes the invitation account ready; it cannot do
   * anything else with it.
   *
   * Absent falls back to `requireUser`, so every existing caller keeps its old behaviour.
   */
  requireAccount?: MiddlewareHandler<{ Variables: AppVariables }>;
  service: TwoFactorService;
  /**
   * The address used by the persistent account rate limit (#772). The app passes the same resolver
   * as the other /api limits (`clientAddressForLimits`, which only trusts X-Forwarded-For from a
   * configured proxy); absent means "unknown", never a header the caller can write.
   */
  clientAddress?: (context: Context<{ Variables: AppVariables }>) => string;
}): Hono<{ Variables: AppVariables }> {
  const routes = new Hono<{ Variables: AppVariables }>();
  const activationGuard = options.requireAccount ?? options.requireUser;
  const addressOf = (context: Context<{ Variables: AppVariables }>): string =>
    options.clientAddress?.(context) ?? "unknown";

  /** The account the request belongs to: the actor, or the role-less identity the guard accepted. */
  const accountOf = (
    context: Context<{ Variables: AppVariables }>,
  ): AuthenticatedAccount | undefined =>
    context.var.account ??
    (context.var.actor
      ? {
          id: context.var.actor.id,
          email: context.var.actor.email,
          name: context.var.actor.name,
          image: context.var.actor.image,
          role: context.var.actor.role,
        }
      : undefined);

  const accountOrThrow = (context: Context<{ Variables: AppVariables }>) => {
    const account = accountOf(context);
    if (!account)
      throw new TwoFactorError(
        "authentication_required",
        401,
        "Authentication required.",
      );
    return account;
  };

  const guarded = (
    handler: (
      context: Context<{ Variables: AppVariables }>,
    ) => Promise<unknown>,
  ) => {
    return async (context: Context<{ Variables: AppVariables }>) => {
      try {
        const result = await handler(context);
        noStore(context);
        return context.json(result);
      } catch (error) {
        noStore(context);
        const answer = refusal(error);
        if (
          answer.status === 429 &&
          typeof answer.body.retryAfterSeconds === "number"
        ) {
          context.header("Retry-After", String(answer.body.retryAfterSeconds));
        }
        return context.json(answer.body, answer.status as ContentfulStatusCode);
      }
    };
  };

  /*
   * ACTIVATION (#476, brief 3). A role-less invitation account reaches these four and nothing
   * else: status, start, prove, and the mailed proof for starting. Deciding whether it is on is
   * not a workspace power, and the account needs the answer to leave the invitation step.
   */
  routes.get(
    "/2fa",
    activationGuard,
    guarded(async (context) => {
      const account = accountOrThrow(context);
      return options.service.status(account.id);
    }),
  );

  routes.post(
    "/2fa/enroll",
    activationGuard,
    guarded(async (context) => {
      const account = accountOrThrow(context);
      const body = (await context.req.json().catch(() => ({}))) as Record<
        string,
        unknown
      >;
      const password = text(body.password, 200);
      const emailCode = code(body.emailCode);
      return options.service.enroll({
        userId: account.id,
        email: account.email,
        headers: context.req.raw.headers,
        ...(password ? { password } : {}),
        ...(emailCode ? { emailCode } : {}),
      });
    }),
  );

  routes.post(
    "/2fa/verify",
    activationGuard,
    guarded(async (context) => {
      const account = accountOrThrow(context);
      const body = (await context.req.json().catch(() => ({}))) as Record<
        string,
        unknown
      >;
      const value = code(body.code);
      if (!value)
        throw new TwoFactorError(
          "invalid_code",
          422,
          "Enter the six-digit code from your authenticator app.",
        );
      return options.service.verifyEnrollment({
        userId: account.id,
        email: account.email,
        code: value,
        ipAddress: addressOf(context),
      });
    }),
  );

  routes.post(
    "/2fa/email-code",
    activationGuard,
    guarded(async (context) => {
      const account = accountOrThrow(context);
      const body = (await context.req.json().catch(() => ({}))) as Record<
        string,
        unknown
      >;
      const purpose = text(body.purpose, 40) ?? "enroll_2fa";
      /*
       * A ROLE-LESS ACCOUNT ASKS FOR THE ENROLLMENT PROOF AND NOTHING ELSE. The other purposes
       * belong to an action on an existing factor (disable, regenerate, confirm an action), and
       * those routes stay behind `requireUser`; mailing a code for one here would be a door with
       * no room behind it, so it is refused at the purpose.
       */
      if (purpose !== "enroll_2fa" && !context.var.actor)
        throw new TwoFactorError(
          "action_invalid",
          403,
          "This action needs an account with a workspace role.",
        );
      if (
        purpose !== "enroll_2fa" &&
        purpose !== "re_enroll" &&
        !isAction(purpose)
      )
        throw new TwoFactorError(
          "action_invalid",
          422,
          "That proof is not for a known action.",
        );
      return options.service.requestEmailCode({
        userId: account.id,
        email: account.email,
        purpose,
        ipAddress: addressOf(context),
      });
    }),
  );

  routes.post(
    "/2fa/disable",
    options.requireUser,
    guarded(async (context) => {
      const body = (await context.req.json().catch(() => ({}))) as Record<
        string,
        unknown
      >;
      const challengeId = text(body.challengeId, 80);
      const value = code(body.code);
      if (!challengeId || !value)
        throw new TwoFactorError(
          "challenge_expired",
          422,
          "Confirm the action with a fresh code first.",
        );
      return options.service.disable({
        userId: context.var.actor.id,
        email: context.var.actor.email,
        challengeId,
        code: value,
        ipAddress: addressOf(context),
      });
    }),
  );

  routes.post(
    "/2fa/recovery/regenerate",
    options.requireUser,
    guarded(async (context) => {
      const body = (await context.req.json().catch(() => ({}))) as Record<
        string,
        unknown
      >;
      const challengeId = text(body.challengeId, 80);
      const value = code(body.code);
      if (!challengeId || !value)
        throw new TwoFactorError(
          "challenge_expired",
          422,
          "Confirm the action with a fresh code first.",
        );
      return options.service.regenerateRecovery({
        userId: context.var.actor.id,
        email: context.var.actor.email,
        challengeId,
        code: value,
        ipAddress: addressOf(context),
      });
    }),
  );

  routes.post(
    "/2fa/recovery/re-enroll/challenge",
    options.requireUser,
    guarded(async (context) => {
      const body = (await context.req.json().catch(() => ({}))) as Record<
        string,
        unknown
      >;
      const recoveryCode = text(body.recoveryCode, 40);
      if (!recoveryCode)
        throw new TwoFactorError(
          "invalid_code",
          422,
          "Enter one of your recovery codes.",
        );
      const publicKeyThumbprint = text(body.publicKeyThumbprint, 200);
      const password = text(body.password, 200);
      const emailCode = text(body.emailCode, 12);
      return options.service.createReEnrollChallenge({
        userId: context.var.actor.id,
        email: context.var.actor.email,
        recoveryCode,
        headers: context.req.raw.headers,
        ipAddress: addressOf(context),
        ...(publicKeyThumbprint ? { publicKeyThumbprint } : {}),
        ...(password ? { password } : {}),
        ...(emailCode ? { emailCode } : {}),
      });
    }),
  );

  /*
   * THE WAY BACK FOR THE BETA (28/11, Atlas). The computer confirmation of #425 etapa 2 is still
   * not in the build, and a person who lost the authenticator had no way to configure it again.
   * The password plus one unused recovery code start a new pending secret; the code is spent in
   * the same transaction that replaces the old factor, and the new factor only turns on with the
   * first code from the new authenticator. The challenge route above stays for the day the local
   * confirmation exists.
   */
  routes.post(
    "/2fa/recovery/re-enroll",
    options.requireUser,
    guarded(async (context) => {
      const body = (await context.req.json().catch(() => ({}))) as Record<
        string,
        unknown
      >;
      const recoveryCode = text(body.recoveryCode, 40);
      if (!recoveryCode)
        throw new TwoFactorError(
          "invalid_code",
          422,
          "Enter one of your recovery codes.",
        );
      const password = text(body.password, 200);
      const emailCode = code(body.emailCode);
      return options.service.reEnrollWithRecovery({
        userId: context.var.actor.id,
        email: context.var.actor.email,
        headers: context.req.raw.headers,
        recoveryCode,
        ipAddress: addressOf(context),
        ...(password ? { password } : {}),
        ...(emailCode ? { emailCode } : {}),
      });
    }),
  );

  routes.post(
    "/actions/:action/challenge",
    options.requireUser,
    guarded(async (context) => {
      const action = context.req.param("action") ?? "";
      if (!isAction(action))
        throw new TwoFactorError(
          "action_invalid",
          422,
          "That action is not confirmed by a code.",
        );
      const body = (await context.req.json().catch(() => ({}))) as Record<
        string,
        unknown
      >;
      const accountAction =
        action === "disable_2fa" || action === "regenerate_recovery";
      const thumbprint =
        text(body.deviceKeyThumbprint, 200) ??
        (accountAction ? "account" : undefined);
      if (!thumbprint)
        throw new TwoFactorError(
          "action_invalid",
          422,
          "Name the device the action applies to.",
        );
      const password = text(body.password, 200);
      const emailCode = code(body.emailCode);
      return options.service.createChallenge({
        userId: context.var.actor.id,
        action,
        deviceKeyThumbprint: thumbprint,
        headers: context.req.raw.headers,
        ipAddress: addressOf(context),
        ...(password ? { password } : {}),
        ...(emailCode ? { emailCode } : {}),
      });
    }),
  );

  routes.post(
    "/actions/:action/confirm",
    options.requireUser,
    guarded(async (context) => {
      const action = context.req.param("action") ?? "";
      if (!isAction(action))
        throw new TwoFactorError(
          "action_invalid",
          422,
          "That action is not confirmed by a code.",
        );
      const body = (await context.req.json().catch(() => ({}))) as Record<
        string,
        unknown
      >;
      const challengeId = text(body.challengeId, 80);
      const value = code(body.code);
      if (!challengeId || !value)
        throw new TwoFactorError(
          "challenge_expired",
          422,
          "Confirm the action with a fresh code first.",
        );
      return options.service.confirmChallenge({
        userId: context.var.actor.id,
        email: context.var.actor.email,
        action,
        challengeId,
        code: value,
        ipAddress: addressOf(context),
      });
    }),
  );

  return routes;
}
