import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { electron } from "@better-auth/electron";
import { expo } from "@better-auth/expo";
import { scim } from "@better-auth/scim";
import { sso } from "@better-auth/sso";
import { betterAuth } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { genericOAuth, okta, oneTimeToken } from "better-auth/plugins";
import { and, eq, isNull, sql } from "drizzle-orm";
import { createEnterpriseStore } from "../admin/settings-store";
import type { AuditEventInput, AuditStore } from "../audit";
import { recordAuditEvent } from "../audit";
import { invitationRefusalMessage } from "../beta/waitlist-approval";
import type { DeploymentConfig } from "../config";
import type { Database } from "../db/client";
import {
  accounts,
  peopleInvitations,
  scimConnectionBindings,
  scimGroupMembers,
  scimGroups,
  scimIdentityTombstones,
  scimProjectionGrants,
  scimSubjects,
  scimUsers,
  sessions,
  ssoProviders,
  users,
  verifications,
} from "../db/schema";
import type { EmailService } from "../email";
import {
  BETA_INVITE_REFUSAL_REASON,
  betaInviteLocale,
  betaInviteRefusalMessage,
  enforceBetaInvite,
} from "./beta-invite";
import { DOMAIN_REFUSAL_MESSAGE, emailDomainAllowed } from "./email-domain";
import { encryptSsoConfig } from "./encrypt-sso-config";
import { SIGN_OUT_UNFINISHED } from "./organization";
import {
  applyConfiguredAdmin,
  isConfiguredAdmin,
  seedRoleIfAllowed,
} from "./roles";
import { recordProvisioned, scimOptions } from "./scim";

/** What a person sees when SSO is required and they tried another way in. */
/**
 * The native app's own scheme, as `mobile/app.config.ts` declares it (`MOBILE-APP` #122). The app is
 * Turno now, so the scheme is Turno's; the old one stays trusted while a build carrying it is still
 * out there, and goes when none is.
 */
const NATIVE_APP_ORIGINS = ["turno://", "openbotmobile://"] as const;

export const SSO_REQUIRED_MESSAGE =
  "This deployment requires signing in through your company's identity provider. Enter your work email to continue.";

/**
 * SSO-required mode, decided on every sign-in, account link and account creation.
 *
 * Better Auth's `validateUserInfo` is told how the identity arrived (`oauth` for Google, Microsoft
 * and Okta-by-OAuth; `sso-oidc` / `sso-saml` for a registered enterprise provider; `scim` for a
 * directory). While `sso_required` is on, only the last three are admitted.
 *
 * BREAK-GLASS: an address in INITIAL_ADMIN_EMAILS may still sign in another way, so a broken or
 * misconfigured identity provider cannot lock every administrator out. Each such sign-in is written
 * as `session.break_glass`. Fails closed: settings that cannot be read refuse the sign-in.
 */
export async function decideSignInMethod(input: {
  method: string;
  email: string | undefined;
  ssoRequired: () => Promise<boolean>;
  initialAdminEmails: readonly string[];
}): Promise<"allow" | "break_glass" | "refuse"> {
  if (["sso-oidc", "sso-saml", "scim"].includes(input.method)) return "allow";
  let required: boolean;
  try {
    required = await input.ssoRequired();
  } catch {
    required = true;
  }
  if (!required) return "allow";
  if (input.email && isConfiguredAdmin(input.email, input.initialAdminEmails)) {
    return "break_glass";
  }
  return "refuse";
}

/**
 * Write a row about a sign-in, and never let the writing of it stop one.
 *
 * These run inside Better Auth's own hooks, where a thrown error becomes a refused sign-in. A trail
 * that is briefly unavailable must not lock everybody out of the deployment, so the failure is
 * logged where an operator will see it and the sign-in continues.
 */
async function record(
  auditStore: AuditStore | undefined,
  event: AuditEventInput,
): Promise<void> {
  if (!auditStore) return;
  try {
    await recordAuditEvent(auditStore, event);
  } catch (error) {
    console.error(
      JSON.stringify({
        type: "sign-in-audit-write-failed",
        eventType: event.eventType,
        error: String(error),
      }),
    );
  }
}

export async function stampSignIn(
  database: Database,
  userId: string,
  at: Date,
): Promise<void> {
  try {
    await database
      .update(users)
      .set({
        lastSignedInAt: sql`greatest(coalesce(${users.lastSignedInAt}, ${at}), ${at})`,
        updatedAt: new Date(),
      })
      .where(eq(users.id, userId));
  } catch (error) {
    console.error(
      JSON.stringify({
        type: "sign-in-stamp-write-failed",
        userId,
        error: String(error),
      }),
    );
  }
}

/**
 * An address for somebody arriving from Entra, whatever claim it turned up in.
 *
 * Entra does not always send `email`. Microsoft return it only when the profile carries an email
 * attribute, and for a multi-tenant application optional claims may not arrive at all, because an
 * external user's token is minted by their own tenant and does not inherit this application's claim
 * configuration. `common`, the default tenant here, is multi-tenant.
 *
 * Better Auth maps `email` straight through with no fallback, so on those deployments it is
 * undefined. That matters more here than in most products: every authorization decision OpenBot
 * makes about a person is keyed on their address. `INITIAL_ADMIN_EMAILS`, the role, the deny list
 * and the People screen all read it, so an absent address is not a cosmetic gap. Somebody would
 * sign in successfully, match no administrator, and land as a plain user with nothing on any screen
 * explaining why.
 *
 * `upn` first because it is the directory's own name for the account, then `preferred_username`,
 * which the OIDC spec explicitly does not promise is an address but which Entra populates with the
 * UPN in practice. Returning nothing when neither is present is deliberate: Better Auth then
 * refuses the sign-in, and being refused is a far better answer than being quietly admitted as
 * somebody the deployment cannot recognise.
 */
export function mapEntraProfile(profile: Record<string, unknown>) {
  const claim = (name: string) => {
    const value = profile[name];
    return typeof value === "string" && value.includes("@") ? value : undefined;
  };

  const email = claim("email") ?? claim("upn") ?? claim("preferred_username");
  if (!email) {
    console.error(
      JSON.stringify({
        type: "entra-profile-missing-email",
        note: "Entra returned no email, upn or preferred_username claim, so this person cannot be identified. Add `email` as an optional claim on the app registration, or use a single-tenant MICROSOFT_OAUTH_TENANT_ID.",
        claims: Object.keys(profile),
      }),
    );
    return {};
  }

  return { email };
}

export function createAuth(
  config: DeploymentConfig,
  database: Database,
  /**
   * Whether an administrator has removed this address.
   *
   * Checked here rather than only in the request guard, because a removed person whose sign-in
   * still succeeds gets a session, a user row and a place in the list: the removal would read as
   * having worked while quietly not having.
   */
  isRevoked?: (email: string) => Promise<boolean>,
  /**
   * Where getting in, and being turned away, are written down.
   *
   * Sign-in was the one thing this deployment did that left no trace. Two questions could not be
   * answered at all: who granted themselves the administrator role by editing the configuration, and
   * whether a person somebody has just removed had ever been here, because removing them deletes the
   * sessions that were the only evidence.
   *
   * Optional and never fatal. A trail that is unavailable must not stop somebody signing in, so every
   * write below is guarded and its failure is logged rather than raised.
   */
  auditStore?: AuditStore,
  options: {
    /**
     * Ends what else a person is signed in with here (their Recorder connections, index.ts) whenever their sign-in ends:
     * before a sign-out, and before any live session of theirs is deleted. Throws when it could not, and then the
     * session is not ended either: see `endRecordersOrRefuse`.
     */
    signOutRecorders?: (userId: string, ending: string) => Promise<void>;
    /**
     * Whether an address is on the beta guest list. Consulted only when `SIGNUP_INVITE_ONLY` is on
     * and a user row is about to be created; an existing person never asks again.
     */
    isInvited?: (email: string) => Promise<boolean>;
    /**
     * A new person exists (SSO, SCIM, password, configured admin). The shared-computer gate
     * re-counts active people so a second person blocks the computer immediately (#772 r2).
     */
    onPersonProvisioned?: () => unknown;
    /** Reads a single-use waitlist invitation without consuming it. */
    lookupInviteToken?: (
      token: string,
    ) => Promise<{ email: string; expiresAt: Date } | null>;
    /** Burns the token after Better Auth has created the account. */
    consumeInviteToken?: (token: string, email: string) => Promise<boolean>;
    /**
     * Whether `auth/entra.ts` has just verified this Entra token, for the one sign-in it starts with
     * one: somebody arriving from their app's token whom OpenBot has not seen before.
     *
     * Better Auth's own check of a Microsoft token cannot pass against Entra's real keys, which
     * publish no `alg`, so its id-token sign-in is answered here instead. Only a token verified a
     * moment ago on that path passes: `/sign-in/social` with a token from anywhere else is refused,
     * as it always has been.
     */
    vouchesForMicrosoftToken?: (token: string) => boolean;
    /**
     * Where password-reset and verification links go out. Absent leaves those two flows without a
     * sender, which is what a caller that has not wired email wants: the routes refuse rather than
     * pretend a message was sent.
     */
    email?: EmailService;
    companyFeaturesAllowed?: () => Promise<boolean>;
  } = {},
) {
  const authConfig = config.auth;
  if (!authConfig) {
    throw new Error("No identity provider is configured.");
  }

  /*
   * Okta goes through the generic OAuth plugin, the other two do not.
   *
   * Google and Entra are named providers that Better Auth knows the endpoints of. Okta is not one
   * place: every customer has their own issuer, so it is OIDC discovery against a URL rather than a
   * provider with a fixed address. The plugin is only registered when Okta is configured, so a
   * deployment that does not use it carries no extra routes.
   *
   * They converge again at the browser: `signIn.social({ provider })` starts all three, so the
   * sign-in screen has one code path and does not need to know which kind each provider is.
   */
  const scimDeps = {
    database,
    initialAdminEmails: authConfig.initialAdminEmails,
    ...(auditStore ? { auditStore } : {}),
    ...(options.onPersonProvisioned
      ? { onPersonActivated: options.onPersonProvisioned }
      : {}),
  };
  const scimPluginOptions = scimOptions(scimDeps);
  const enterpriseStore = createEnterpriseStore(database);

  /*
   * One writer for the two Better Auth callbacks. A message that cannot go out must not turn a
   * password-reset request into an error that says whether the address exists, so the failure is
   * recorded by template name and error class — never the recipient, the URL or the token.
   */
  const sendAuthEmail = async (
    template: "reset-password" | "verify-email",
    input: { to: string; name?: string | null; url: string },
  ): Promise<void> => {
    if (!options.email) return;
    try {
      await options.email.sendTemplate(template, input);
    } catch (error) {
      console.error(
        JSON.stringify({
          type: "auth-email-send-failed",
          template,
          error: error instanceof Error ? error.name : "unknown",
        }),
      );
    }
  };

  /*
   * The native app signs in through its custom scheme, and the Expo plugin appends the session cookie
   * to that redirect. Any Android app can register the same scheme, so the scheme is trusted only on
   * a deployment that runs the native app (EXPO_PROJECT_ID, as for push). Elsewhere a sign-in can
   * never be sent there.
   */
  const nativeApp = Boolean(process.env.EXPO_PROJECT_ID?.trim());
  const plugins = [
    ...(nativeApp ? [expo()] : []),
    /*
     * THE PHONE PAIRS WITH A CODE, NOT A PASSWORD (`MOBILE-APP` #122). The desktop asks for a code
     * while signed in; the phone trades it for a session of its own, once, within a few minutes.
     * The plugin owns both halves and the store, so nothing here invents a token format:
     * `auth.api.generateOneTimeToken` needs a session, `verifyOneTimeToken` needs the code and no
     * session, and a used or expired code is refused by the plugin itself.
     */
    oneTimeToken({
      // Long enough to walk to the phone and type nothing — the phone only scans — and short
      // enough that a screenshot left in a chat stops working.
      expiresIn: 5 * 60,
    }),
    /*
     * SCIM 2.0 at /api/auth/scim/v2, only when SCIM_BEARER_TOKEN is set. See scim.ts.
     */
    ...(scimPluginOptions ? [scim(scimPluginOptions)] : []),
    electron({ clientID: "openbot-desktop", codeExpiresIn: 120 }),
    ...(authConfig.okta
      ? [
          genericOAuth({
            config: [
              okta({
                clientId: authConfig.okta.clientId,
                clientSecret: authConfig.okta.clientSecret,
                issuer: authConfig.okta.issuer,
              }),
            ],
          }),
        ]
      : []),
    /*
     * Identity providers a company registers while this is running, by SAML or OIDC.
     *
     * Always on, unlike the three above, because it has nothing to configure: what it can do
     * depends entirely on what an administrator has registered, and an empty table means it offers
     * nothing. Turning it on and off would only mean a deployment could hold a registered IdP that
     * silently stopped working.
     *
     * `provisionUser` runs when somebody arrives through one of them. Their role has to be written
     * here or they land with no role at all and the request guard refuses them with a 403, which
     * reads as a broken deployment rather than a first sign-in.
     */
    sso({
      provisionUser: async ({ user }) => {
        /*
         * A role only if this deployment gives any (#448): an identity-only account is a sign-in,
         * and `seedRoleIfAllowed` answers false for it rather than throwing here, where a throw
         * would fail a sign-in that did nothing wrong.
         */
        await seedRoleIfAllowed(
          database,
          user.id,
          user.email,
          authConfig.initialAdminEmails,
          authConfig.accountsIdentityOnly === true,
        );
        // The gate reads the database with a 2 s cache; this only makes the next request count.
        options.onPersonProvisioned?.();
      },
    }),
    /*
     * ONE CAST, FOR A DUPLICATED TYPE (#408). Bun links one physical copy of `@better-auth/core`
     * for `better-auth` and another for the plugins above; the files are identical and only the
     * type identities differ. These are the library's own plugin values either way.
     */
  ] as Parameters<typeof betterAuth>[0]["plugins"];

  /*
   * A person's sessions and their Recorder connections end together or not at all. They are one sign-in, and ending
   * access here is never reported done while half of it stands: a removal ends sessions and deny-lists in one
   * transaction (people/store.ts), a removed person's linked accounts are retired in one transaction with their rows
   * (identity/retire.ts), and a connection ends exactly when its row is written (recorder/connections.ts). So when the
   * Recorders cannot be ended (signOutRecorders has retried and written `recorder.sign_out_failed`), the session is
   * left as it is and whoever was ending it is told: the person stays signed in and can sign out again. Answering
   * success would have left a Recorder recording as somebody who believes they signed out, for as long as it is used.
   */
  const endRecordersOrRefuse = async (userId: string, ending: string) => {
    if (!options.signOutRecorders) return;
    try {
      await options.signOutRecorders(userId, ending);
    } catch {
      throw new APIError("SERVICE_UNAVAILABLE", {
        message: SIGN_OUT_UNFINISHED,
      });
    }
  };

  return betterAuth({
    /*
     * A sign-out ends the Recorders before Better Auth ends the session, here rather than in the session's delete hook
     * below: the sign-out route goes on when deleting the session throws (it logs, clears the cookie and answers
     * success), so only a refusal made before it starts reaches the person. The session is the one the route itself
     * would end, found the way it finds it (the signed cookie, then the row, expired or not).
     */
    hooks: {
      before: createAuthMiddleware(async (context) => {
        /*
         * Password sign-up is open only through an invitation. The public endpoint exists when
         * SIGNUP_INVITE_ONLY is on, so this is the seam that keeps it from being a public door:
         * the token travels in a header from our invite route, is checked against the hashed row,
         * and must belong to the address being created. Google does not come through here; the
         * guest-list hook below admits the same address for any provider.
         */
        if (context.path === "/sign-up/email" && authConfig.signupInviteOnly) {
          // The form sends the header; a provider round trip leaves the HttpOnly cookie. Either
          // way this is the token the invite screen read, and it must name this address.
          const token =
            context.getHeader("x-openbot-invite-token") ||
            context.getCookie("openbot_beta_invite") ||
            "";
          const email =
            typeof context.body?.email === "string" ? context.body.email : "";
          /*
           * No token at all is not a spent invitation: it is somebody arriving at the door without
           * one. That is the closed-beta refusal, the same sentence and audit reason every other
           * provider gets, not the "expired or already used" sentence that would leave a person who
           * never had an invitation looking for a link they never received.
           */
          if (!token) {
            await record(auditStore, {
              eventType: "session.refused",
              targetType: "person",
              payload: {
                email,
                reason: BETA_INVITE_REFUSAL_REASON,
              },
            });
            throw new APIError("FORBIDDEN", {
              message: betaInviteRefusalMessage(
                betaInviteLocale(context.getHeader("accept-language")),
                authConfig.signupInviteRequestUrl,
              ),
            });
          }
          const found = await options.lookupInviteToken?.(token);
          if (!found)
            throw new APIError("FORBIDDEN", {
              message: invitationRefusalMessage(
                "invalid",
                context.getHeader("accept-language"),
              ),
            });
          if (found.email !== email.trim().toLowerCase())
            throw new APIError("FORBIDDEN", {
              message: invitationRefusalMessage(
                "email",
                context.getHeader("accept-language"),
              ),
            });
          return;
        }
        if (context.path !== "/sign-out" || !options.signOutRecorders) return;
        const token = await context.getSignedCookie(
          context.context.authCookies.sessionToken.name,
          context.context.secret,
        );
        if (!token) return;
        const found = await context.context.internalAdapter.findSession(token);
        if (found)
          await endRecordersOrRefuse(found.session.userId, "/sign-out");
      }),
    },
    user: {
      additionalFields: {
        preferences: {
          type: "json",
          required: false,
          // Settings validates and patches this field for both SSO and single-user mode.
          input: false,
        },
        /*
         * Directory groups, written by SCIM's projection (scim.ts) and read by the per-group
         * capability switches and network policies. Never accepted from a sign-in request.
         */
        groups: {
          type: "string[]",
          required: false,
          input: false,
        },
      },
      validateUserInfo: async ({ user, source }) => {
        const verdict = await decideSignInMethod({
          method: source.method,
          email: typeof user.email === "string" ? user.email : undefined,
          ssoRequired: async () =>
            (!options.companyFeaturesAllowed ||
              (await options.companyFeaturesAllowed())) &&
            (await enterpriseStore.settings()).ssoRequired,
          initialAdminEmails: authConfig.initialAdminEmails,
        });
        if (verdict === "allow") return;
        const provider = source.oauth?.providerId ?? source.method;
        if (verdict === "break_glass") {
          await record(auditStore, {
            eventType: "session.break_glass",
            targetType: "person",
            payload: {
              email: user.email,
              provider,
              action: source.action,
              reason:
                "SSO is required, and this address is named in INITIAL_ADMIN_EMAILS, so it was let in another way",
            },
          });
          return;
        }
        await record(auditStore, {
          eventType: "session.refused",
          targetType: "person",
          payload: {
            email: user.email,
            provider,
            reason: "SSO is required on this deployment",
          },
        });
        return {
          error: "sso_required",
          errorDescription: SSO_REQUIRED_MESSAGE,
        };
      },
    },
    baseURL: authConfig.baseUrl,
    secret: authConfig.secret,
    trustedOrigins: [
      ...authConfig.trustedOrigins,
      ...(nativeApp ? [...NATIVE_APP_ORIGINS] : []),
    ],
    /*
     * Wrapped, so a company's client secret is ciphertext in the column.
     *
     * The SSO plugin writes `oidc_config` and `saml_config` as plaintext JSON, and the client secret
     * for a customer's directory is inside them. Every other secret this deployment keeps goes
     * through `KEY_ENCRYPTION_KEY`; these two were the exception. See encrypt-sso-config.ts.
     */
    database: encryptSsoConfig(
      drizzleAdapter(database, {
        provider: "pg",
        usePlural: true,
        schema: {
          users,
          sessions,
          accounts,
          verifications,
          ssoProviders,
          scimConnectionBindings,
          scimIdentityTombstones,
          scimSubjects,
          scimUsers,
          scimProjectionGrants,
          scimGroups,
          scimGroupMembers,
        },
        // The SCIM plugin needs interactive transactions; nothing else here asked for them.
        transaction: Boolean(scimPluginOptions),
      }),
      config.keyEncryptionKey,
    ),
    account: {
      /*
       * The provider's access and refresh tokens, encrypted at rest.
       *
       * Better Auth's own mechanism, which uses `BETTER_AUTH_SECRET` rather than
       * `KEY_ENCRYPTION_KEY`. Deliberately theirs: it encrypts on the way into storage and decrypts
       * on the way out, in the one place that knows every path a token takes, and hand-rolling that
       * inside somebody else's storage layer is how rows become permanently unreadable. It also
       * tolerates the plaintext already in the column, so switching it on does not invalidate the
       * accounts of everybody who has already signed in.
       */
      encryptOAuthTokens: true,
      /*
       * ACCOUNT LINKING, AND WHY `trustedProviders` IS ABSENT (#448, point 2).
       *
       * The library's own linking condition (`oauth2/link-account.mjs:172`) is
       *
       *   !isTrustedProvider && !userInfo.emailVerified || requireLocalEmailVerified && !user.emailVerified
       *
       * so a TRUSTED provider links even when it reports the address as unverified — the opposite of
       * what a guest account needs, where the address is the entire identity. Leaving
       * `trustedProviders` unset makes `isTrustedProvider` false, which means the provider's own
       * `email_verified` is required, and `requireLocalEmailVerified: true` adds the other half: the
       * local account must already have a confirmed address. Together they are the strict answer,
       * and the default is already strict — naming providers would only weaken it.
       *
       * `allowDifferentEmails: false` is the same rule from the other side: an account for one
       * address is never linked to a provider account for another.
       */
      ...(authConfig.accountsIdentityOnly
        ? {
            accountLinking: {
              enabled: true,
              allowDifferentEmails: false,
              requireLocalEmailVerified: true,
            },
          }
        : {}),
    },
    /*
     * Email and password, only where the deployment asked for it. Sign-up stays closed: accounts
     * are made by a seed or an administrator, never by whoever reaches the form. Every other
     * deployment keeps Better Auth's default, which is no password route at all.
     */
    ...(authConfig.password
      ? {
          emailAndPassword: {
            enabled: true,
            // Closed unless the beta is invite-only: then the endpoint exists, and the before hook
            // above admits only a request carrying a live invitation token.
            disableSignUp: authConfig.signupInviteOnly !== true,
            // Same one-hour window Better Auth uses by default, stated because the template says so.
            resetPasswordTokenExpiresIn: 60 * 60,
            // A recovery is often the moment somebody believes another person has their password.
            revokeSessionsOnPasswordReset: true,
            sendResetPassword: async ({ user, url }) => {
              await sendAuthEmail("reset-password", {
                to: user.email,
                name: user.name,
                url,
              });
            },
          },
        }
      : {}),
    emailVerification: {
      sendVerificationEmail: async ({ user, url }) => {
        await sendAuthEmail("verify-email", {
          to: user.email,
          name: user.name,
          url,
        });
      },
      // An invitation is the one path that signs somebody up here, and it sends its own
      // verification link. Keeping this on is harmless for every other flow and makes the
      // semantics explicit: a new address is unverified until it clicks.
      sendOnSignUp: true,
      expiresIn: 60 * 60 * 24,
      afterEmailVerification: async (user) => {
        // An SSO invitation is accepted by the click that proves the address; the open row must not
        // stay open forever and block the next invitation.
        await database
          .update(peopleInvitations)
          .set({ acceptedAt: new Date() })
          .where(
            and(
              sql`lower(${peopleInvitations.email}) = lower(${user.email})`,
              isNull(peopleInvitations.acceptedAt),
            ),
          );
      },
    },
    /*
     * Better Auth's own limiter. `request-password-reset` is the route a stranger can hit without a
     * session, so it gets the tightest window; the rest keep a broad ceiling.
     */
    rateLimit: {
      enabled: true,
      window: 60,
      max: 100,
      customRules: {
        "/request-password-reset": { window: 15 * 60, max: 3 },
        "/send-verification-email": { window: 15 * 60, max: 3 },
      },
    },
    plugins,
    socialProviders: {
      ...(authConfig.google ? { google: authConfig.google } : {}),
      ...(authConfig.microsoft
        ? {
            microsoft: {
              clientId: authConfig.microsoft.clientId,
              clientSecret: authConfig.microsoft.clientSecret,
              tenantId: authConfig.microsoft.tenantId,
              mapProfileToUser: mapEntraProfile,
              verifyIdToken: async (token: string) =>
                options.vouchesForMicrosoftToken?.(token) ?? false,
            },
          }
        : {}),
    },
    databaseHooks: {
      user: {
        create: {
          /*
           * Refuse before the account exists.
           *
           * Somebody removed and then signing in again would otherwise arrive as a brand-new person
           * with a fresh id, no role and no memory of having been removed, which is why the deny
           * list is keyed on the address rather than the id.
           */
          before: async (user, context) => {
            /*
             * A GUEST'S ADDRESS HAS TO BE PROVED, WHATEVER ROUTE MADE THE ACCOUNT (#448).
             *
             * This used to name the provider callbacks it knew — `/callback/`, `/oauth2/callback/`,
             * `/sso/callback/` — and a sign-up that created the person another way walked past it:
             * `POST /api/auth/sign-in/social` with an `idToken`, for one. The worst case was an
             * `INITIAL_ADMIN_EMAILS` address with no account yet, born an administrator on an
             * unverified address.
             *
             * So the condition is inverted: with guest accounts on, an unverified address may only
             * create an account through a route that proves it some other way —
             *
             *   - a password sign-up, where the invitation link the request carries proved the
             *     address (the hook below marks it verified when it spends the token);
             *   - a server-side creation with no request at all: the seed, and an administrator's
             *     `createPerson`, neither of which is somebody claiming an address.
             *
             * Everything else with `emailVerified !== true` is refused. Off is today's behaviour:
             * nothing here runs, because none of it is about a deployment without guests.
             */
            const path = context?.path ?? "";
            /*
             * No path means no HTTP route: the seed and the admin's createPerson run `before` with
             * no endpoint context. A password sign-up is `/sign-up/email`, and the invitation it
             * carries is what proves the address.
             */
            const where = path || "(no route)";
            const selfProving =
              path === "" ||
              path === "/sign-up/email" ||
              path.startsWith("/sign-up/email/");
            if (
              authConfig.accountsIdentityOnly === true &&
              user.emailVerified !== true &&
              !selfProving
            ) {
              await record(auditStore, {
                eventType: "session.refused",
                targetType: "person",
                payload: {
                  email: user.email,
                  reason: `unverified address on ${where}`,
                },
              });
              throw new APIError("FORBIDDEN", {
                message:
                  "This sign-in did not confirm your email address, so no account was created. Confirm it with the provider, or use the link in your invitation.",
              });
            }
            /*
             * Asked before the deny list because it needs no query, and before the account exists
             * because an address this deployment does not admit must not leave a user row behind.
             */
            if (
              !emailDomainAllowed(user.email, authConfig.allowedEmailDomains)
            ) {
              await record(auditStore, {
                eventType: "session.refused",
                targetType: "person",
                payload: {
                  email: user.email,
                  reason: "email domain not admitted by this deployment",
                },
              });
              throw new APIError("FORBIDDEN", {
                message: DOMAIN_REFUSAL_MESSAGE,
              });
            }
            if (await isRevoked?.(user.email)) {
              // The row a removed person coming back produces. Nothing else records the attempt:
              // no user row is written and no session exists to look at afterwards.
              await record(auditStore, {
                eventType: "session.refused",
                targetType: "person",
                payload: {
                  email: user.email,
                  reason: "access removed by an administrator",
                },
              });
              throw new APIError("FORBIDDEN", {
                message: "Your access to Turno has been removed.",
              });
            }
            /*
             * The beta guest list, at the same seam as the domain and revocation filters and for
             * the same reason: an address this deployment does not admit must not leave a user row
             * behind. An existing person never reaches this hook; their session hook below neither
             * knows nor asks about the guest list, so closing the beta does not sign them out.
             */
            await enforceBetaInvite({
              email: user.email,
              inviteOnly: authConfig.signupInviteOnly === true,
              initialAdminEmails: authConfig.initialAdminEmails,
              isInvited: options.isInvited,
              requestUrl: authConfig.signupInviteRequestUrl,
              acceptLanguage: context?.getHeader("accept-language"),
              recordRefusal: (reason) =>
                record(auditStore, {
                  eventType: "session.refused",
                  targetType: "person",
                  payload: {
                    email: user.email,
                    reason,
                  },
                }),
            });
            return { data: user };
          },
          after: async (user, context) => {
            /*
             * Who is an administrator is decided by email, not by which provider signed them in. A
             * deployment mid-migration has the same person arriving through Entra one week and
             * Okta the next, and they are the same person to this list.
             */
            /*
             * The role, when this deployment gives one (#448). The SSO hook above covers accounts a
             * provider creates; this covers the create hook every provider shares, including a
             * password seed and a Google sign-in.
             */
            await seedRoleIfAllowed(
              database,
              user.id,
              user.email,
              authConfig.initialAdminEmails,
              authConfig.accountsIdentityOnly === true,
            );
            /*
             * The account exists, so the invitation link is spent. Marked rather than deleted: the
             * row is the guest-list entry Google and later sign-ins still use, and the used time is
             * part of the invitation's trail. A failure here does not undo an account that Better
             * Auth has already created; it is logged and the link stays spent by the next attempt.
             *
             * The password form carries the token in a header; a provider round trip carries the
             * HttpOnly cookie the invite screen set, so Google spends the same link. The token must
             * still name this address: an unrelated account created while the cookie is present is
             * not the invitation's.
             */
            const invite =
              context?.getHeader("x-openbot-invite-token") ||
              context?.getCookie("openbot_beta_invite") ||
              "";
            if (invite) {
              try {
                const found = await options.lookupInviteToken?.(invite);
                if (found && found.email === user.email.trim().toLowerCase()) {
                  // The link proves the address: the person received it there. Marking it verified
                  // here is what lets a deployment that signs in only by email treat the account as
                  // real without a second message.
                  await database
                    .update(users)
                    .set({ emailVerified: true, updatedAt: new Date() })
                    .where(eq(users.id, user.id));
                  await options.consumeInviteToken?.(invite, user.email);
                }
              } catch (error) {
                console.error(
                  JSON.stringify({
                    type: "beta-invite-consume-failed",
                    error: error instanceof Error ? error.name : "unknown",
                  }),
                );
              }
            }
            if (context?.path?.startsWith("/scim")) {
              await recordProvisioned(scimDeps, user);
            }
            options.onPersonProvisioned?.();
          },
        },
      },
      session: {
        create: {
          /*
           * And again for somebody who already has an account. The user hook above only fires for a
           * new one, so without this a removed person signs straight back in.
           */
          before: async (session) => {
            const [user] = await database
              .select({ email: users.email })
              .from(users)
              .where(eq(users.id, session.userId))
              .limit(1);
            /*
             * And again for an account that already exists, for the reason the deny list is checked
             * twice: the user hook fires only for a new one, so a domain later removed from the
             * list would otherwise keep admitting everybody who had already signed in once.
             */
            if (
              user &&
              !emailDomainAllowed(user.email, authConfig.allowedEmailDomains)
            ) {
              await record(auditStore, {
                eventType: "session.refused",
                targetType: "person",
                targetId: session.userId,
                actorUserId: session.userId,
                payload: {
                  email: user.email,
                  reason: "email domain not admitted by this deployment",
                },
              });
              throw new APIError("FORBIDDEN", {
                message: DOMAIN_REFUSAL_MESSAGE,
              });
            }
            if (user && (await isRevoked?.(user.email))) {
              await record(auditStore, {
                eventType: "session.refused",
                targetType: "person",
                targetId: session.userId,
                actorUserId: session.userId,
                payload: {
                  email: user.email,
                  reason: "access removed by an administrator",
                },
              });
              throw new APIError("FORBIDDEN", {
                message: "Your access to Turno has been removed.",
              });
            }
            return { data: session };
          },
          after: async (session) => {
            await stampSignIn(database, session.userId, session.createdAt);

            /*
             * The configured floor, re-applied on every sign-in. Editing the list has to mean
             * something for people already in the table, or adding yourself after you first signed
             * in silently does nothing. Only promotes, and only addresses the list names: everybody
             * else's role belongs to the admin screen.
             */
            const promoted = await applyConfiguredAdmin(
              database,
              session.userId,
              authConfig.initialAdminEmails,
            );

            const [user] = await database
              .select({ email: users.email })
              .from(users)
              .where(eq(users.id, session.userId))
              .limit(1);

            /*
             * The promotion, on the trail.
             *
             * The floor is applied silently by design, which meant anybody who could edit
             * `INITIAL_ADMIN_EMAILS` made themselves an administrator and nothing anywhere said so.
             * Written only when the role actually changed, so a returning administrator does not
             * produce one of these on every sign-in.
             */
            if (promoted) {
              await record(auditStore, {
                eventType: "person.admin_by_configuration",
                targetType: "person",
                targetId: session.userId,
                actorUserId: session.userId,
                payload: {
                  email: user?.email,
                  reason:
                    "this address is named in INITIAL_ADMIN_EMAILS, so the configuration granted it",
                },
              });
            }

            await record(auditStore, {
              eventType: "session.signed_in",
              targetType: "person",
              targetId: session.userId,
              actorUserId: session.userId,
              payload: { email: user?.email },
            });
          },
        },
        delete: {
          /*
           * Every other way a live session ends: signing out everywhere (`/revoke-sessions`), ending one session or
           * all the others (`/revoke-session`, `/revoke-other-sessions`), a password reset or change that signs out
           * other sessions, the directory deactivating the person (SCIM), the identity provider's single logout,
           * another account proving the address. Better Auth deletes sessions through this hook on every one of them.
           * Before the delete, so a refusal leaves the session where it was and the caller is told. Not a sign-out,
           * whose Recorders ended in the hook above, and not a session Better Auth finds expired and tidies away:
           * nobody ended that one, and a Recorder lasts its own lifetime.
           */
          before: async (session, context) => {
            if (context?.path === "/sign-out") return;
            if (new Date(session.expiresAt).getTime() <= Date.now()) return;
            await endRecordersOrRefuse(
              session.userId,
              context?.path ?? "sessions-ended",
            );
          },
        },
      },
    },
  });
}

/**
 * How long a session here lasts unused, in milliseconds: Better Auth's `session.expiresIn` as this instance resolved it.
 * OpenBot sets none, so it is Better Auth's own default, and it is read rather than restated so the two cannot drift.
 * Better Auth moves a session's expiry to this long from now whenever it is used (at most once per `updateAge`).
 */
export async function sessionLifetimeMs(
  auth: ReturnType<typeof createAuth>,
): Promise<number> {
  return (await auth.$context).sessionConfig.expiresIn * 1_000;
}
