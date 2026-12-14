import { ssoClient } from "@better-auth/sso/client";
import { createAuthClient } from "better-auth/react";
import i18n from "@/i18n";
import type { AuthProviderId } from "./queries";

export const authClient = createAuthClient({ plugins: [ssoClient()] });

/** What each provider is called on the button, since none of them are called by their id. */
const PROVIDER_NAMES: Record<AuthProviderId, string> = {
  google: "Google",
  microsoft: "Microsoft",
  okta: "Okta",
};

export function providerName(provider: AuthProviderId): string {
  return PROVIDER_NAMES[provider];
}

/** What a sign-in attempt came back with, which is either nothing or a reason. */
type SocialResult = { error?: { message?: string } | null };

/**
 * Start sign-in with one provider.
 *
 * One call for all three, including Okta. Okta is served by the generic OAuth plugin rather than as
 * a named provider, but the plugin registers under a provider id like any other, so the browser does
 * not need to know which kind it is asking for. Keeping that distinction on the server is the point:
 * a deployment can gain a provider without the app being rebuilt.
 *
 * `start` is injectable because Better Auth's client is a proxy, so a test cannot replace the method
 * on it. Named so it cannot shadow anything it defaults to.
 */
export async function signInWith(
  provider: AuthProviderId,
  start: (input: {
    provider: string;
    callbackURL: string;
    loginHint?: string;
  }) => Promise<SocialResult> = (input) =>
    authClient.signIn.social(input as never) as Promise<SocialResult>,
  // Where the browser returns to. Defaults to the origin, which is what every caller without
  // somewhere particular to resume has always got. Same origin as the app, so Better Auth's
  // trusted-origin check treats it as it treated the bare origin.
  callbackURL: string = window.location.origin,
  // A provider's account chooser can start on the invited address. It is a hint for the screen,
  // not a permission: the server still refuses an account with another address.
  loginHint?: string,
) {
  const result = await start({
    provider,
    callbackURL,
    ...(loginHint ? { loginHint } : {}),
  });

  if (result.error) {
    // Naming the provider matters more with three buttons than it did with one: "Could not start
    // sign-in" leaves somebody looking at three of them with no idea which one refused.
    throw new Error(
      result.error.message ||
        `Could not start ${providerName(provider)} sign-in.`,
    );
  }
}

/** What an email-and-password attempt came back with, which is either nothing or a reason. */
type EmailResult = {
  error?: {
    message?: string;
    status?: number;
    code?: string;
  } | null;
};

/**
 * The one sentence a wrong address or password gets.
 *
 * An address with no account and an address with the wrong password answer the same, so the form
 * never says whether somebody has an account here. The server's own message is already generic;
 * this is the screen's copy, kept apart from it so a provider's wording cannot become the account
 * oracle the rule exists to prevent.
 */
export const WRONG_CREDENTIALS = "Wrong email or password.";

/**
 * Sign in with the email address and password a deployment's seed created.
 *
 * `start` is injectable for the same reason the provider call is: Better Auth's client is a proxy,
 * so a test cannot replace the method on it. The password lives in this call and nowhere else; it
 * is never stored, logged or put in the URL.
 */
export async function signInWithPassword(
  email: string,
  password: string,
  callbackURL: string = window.location.origin,
  start: (input: {
    email: string;
    password: string;
    callbackURL: string;
  }) => Promise<EmailResult> = (input) =>
    (
      authClient as unknown as {
        signIn: { email: (i: unknown) => Promise<EmailResult> };
      }
    ).signIn.email(input),
) {
  let result: EmailResult;
  try {
    result = await start({ email, password, callbackURL });
  } catch {
    // A fetch that never reached the server, not a refusal it sent back. Nothing about this is
    // the person's address or password, so it is said in the terms they can act on.
    throw new Error(
      // Fixed text so the sign-in screen can translate it; the brand name is put in there.
      "Couldn't reach OpenBot. Check your connection and try again.",
    );
  }

  if (!result.error) return;

  const status = result.error.status;
  if (status === 429)
    throw new Error("Too many attempts. Wait a moment and try again.");
  if (
    status === 400 ||
    status === 401 ||
    status === 403 ||
    result.error.code === "INVALID_EMAIL_OR_PASSWORD" ||
    result.error.code === "INVALID_CREDENTIALS"
  )
    throw new Error(WRONG_CREDENTIALS);
  throw new Error("Couldn't sign in. Try again.");
}

/** The sentences a refused sign-up is said in, so the form can translate them. */
export const EMAIL_ALREADY_HAS_ACCOUNT =
  "This email already has an account. Sign in with it.";
export const SIGN_UP_CLOSED =
  "Creating an account with email isn't open yet. Continue with Google or Microsoft.";

/**
 * Create an account with a name, an email address and a password.
 *
 * Only drawn where the server says it is open (`emailSignUp` in `/api/capabilities`); a server that
 * keeps sign-up closed answers 400/403 here and the sentence says so rather than "wrong password".
 * `start` is injectable for the reason the sign-in one is: Better Auth's client is a proxy.
 */
export async function signUpWithEmail(
  name: string,
  email: string,
  password: string,
  callbackURL: string = window.location.origin,
  start: (input: {
    name: string;
    email: string;
    password: string;
    callbackURL: string;
  }) => Promise<EmailResult> = (input) =>
    (
      authClient as unknown as {
        signUp: { email: (i: unknown) => Promise<EmailResult> };
      }
    ).signUp.email(input),
) {
  let result: EmailResult;
  try {
    result = await start({ name, email, password, callbackURL });
  } catch {
    throw new Error(
      "Couldn't reach OpenBot. Check your connection and try again.",
    );
  }
  if (!result.error) return;
  const status = result.error.status;
  const code = result.error.code ?? "";
  if (status === 429)
    throw new Error("Too many attempts. Wait a moment and try again.");
  if (code === "USER_ALREADY_EXISTS" || code.includes("ALREADY_EXISTS"))
    throw new Error(EMAIL_ALREADY_HAS_ACCOUNT);
  if (code === "PASSWORD_TOO_SHORT") throw new Error(PASSWORD_TOO_SHORT);
  if (code.includes("SIGN_UP_DISABLED") || status === 403)
    throw new Error(SIGN_UP_CLOSED);
  throw new Error("Couldn't create the account. Try again.");
}

/** Ask for a reset link. The server answers the same whether or not the address exists. */
export async function requestPasswordReset(
  email: string,
  redirectTo: string,
  start: (input: {
    email: string;
    redirectTo: string;
  }) => Promise<{ error?: { message?: string } | null }> = (input) =>
    (
      authClient as unknown as {
        requestPasswordReset: (i: unknown) => Promise<{
          error?: { message?: string } | null;
        }>;
      }
    ).requestPasswordReset(input),
): Promise<void> {
  try {
    await start({ email: email.trim(), redirectTo });
  } catch {
    throw new Error(
      // Fixed text so the sign-in screen can translate it; the brand name is put in there.
      "Couldn't reach OpenBot. Check your connection and try again.",
    );
  }
}

/** Set the new password a reset link names. */
export async function resetPassword(
  token: string,
  newPassword: string,
  start: (input: {
    token: string;
    newPassword: string;
  }) => Promise<{ error?: { message?: string; code?: string } | null }> = (
    input,
  ) =>
    (
      authClient as unknown as {
        resetPassword: (i: unknown) => Promise<{
          error?: { message?: string; code?: string } | null;
        }>;
      }
    ).resetPassword(input),
): Promise<void> {
  let result: { error?: { message?: string; code?: string } | null };
  try {
    result = await start({ token, newPassword });
  } catch {
    // A fetch that never reached the server. Fixed text so the screen can translate it; the
    // server's own message is not shown here because it may be a provider sentence in another
    // language, and this screen only has the app's words.
    throw new Error("Couldn't set your password. Ask for a new link.");
  }
  if (!result.error) return;
  if (result.error.code === "INVALID_TOKEN")
    throw new Error("This reset link is no longer valid. Ask for a new one.");
  if (result.error.code === "PASSWORD_TOO_SHORT")
    throw new Error(PASSWORD_TOO_SHORT);
  throw new Error("Couldn't set your password. Ask for a new link.");
}

/** What a password change came back with, which is either nothing or a reason. */
type ChangePasswordResult = {
  error?: { message?: string; code?: string; status?: number } | null;
};

/** The sentences a refused password change is said in, so the form can translate them. */
export const WRONG_CURRENT_PASSWORD = "That current password is not right.";
export const NO_PASSWORD_ACCOUNT =
  "This account has no password to change. It signs in through an identity provider.";
export const PASSWORD_TOO_SHORT = "Use at least 8 characters.";

/**
 * Change the password this account signs in with.
 *
 * Better Auth's own `/change-password` route, which exists whenever email and password are enabled.
 * `revokeOtherSessions` is on: a password change is also the moment somebody who thinks another
 * person knows the old one wants that person out.
 *
 * `start` is injectable for the same reason the sign-in calls are: the client is a proxy, so a test
 * cannot replace the method on it.
 */
export async function changePassword(
  currentPassword: string,
  newPassword: string,
  start: (input: {
    currentPassword: string;
    newPassword: string;
    revokeOtherSessions: boolean;
  }) => Promise<ChangePasswordResult> = (input) =>
    (
      authClient as unknown as {
        changePassword: (i: unknown) => Promise<ChangePasswordResult>;
      }
    ).changePassword(input),
) {
  let result: ChangePasswordResult;
  try {
    result = await start({
      currentPassword,
      newPassword,
      revokeOtherSessions: true,
    });
  } catch {
    throw new Error(
      i18n.t("Couldn't reach OpenBot. Check your connection and try again."),
    );
  }
  if (!result.error) return;

  const code = result.error.code;
  if (
    code === "INVALID_PASSWORD" ||
    /invalid password/i.test(result.error.message ?? "")
  )
    throw new Error(WRONG_CURRENT_PASSWORD);
  if (code === "CREDENTIAL_ACCOUNT_NOT_FOUND")
    throw new Error(NO_PASSWORD_ACCOUNT);
  if (code === "PASSWORD_TOO_SHORT") throw new Error(PASSWORD_TOO_SHORT);
  throw new Error("Couldn't change your password. Try again.");
}

/**
 * Start sign-in through whichever identity provider covers this address.
 *
 * The email is not a credential here and no password is asked for: only the part after the @ is
 * used, to decide which registered provider to hand somebody to. A company with two IdPs mid-merger
 * has two domains, and this is how somebody reaches theirs without being asked which one they are.
 *
 * Injectable for the same reason as `signInWith`: the Better Auth client is a proxy.
 */
export async function signInWithEmailDomain(
  email: string,
  start: (input: {
    email: string;
    callbackURL: string;
  }) => Promise<SocialResult> = (input) =>
    (
      authClient as unknown as {
        signIn: { sso: (i: unknown) => Promise<SocialResult> };
      }
    ).signIn.sso(input),
  callbackURL: string = window.location.origin,
) {
  const result = await start({ email, callbackURL });

  if (result.error) {
    throw new Error(
      result.error.message ||
        "No identity provider is registered for that address.",
    );
  }
}
