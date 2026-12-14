import { queryOptions } from "@tanstack/react-query";
import { ClientError, client, tryClient } from "@/lib/client";
import { installRefusalMessage, ONLY_ITS_OWN_APP } from "@/lib/desktop/install";
import {
  readRemoteOfflineProfile,
  saveRemoteOfflineProfile,
} from "@/lib/remote/offline-cache";
import {
  getRemoteOfflineScope,
  isRemoteComputerAsleep,
  isRemoteOnline,
  setRemoteSessionUser,
} from "@/lib/remote/session";

/**
 * Where this person is in first-run onboarding.
 *
 * On the user rather than its own query, so the `_authed` gate learns it from the request it
 * already makes. A null `completedAt` is what sends the app to /onboarding.
 */
export type OnboardingStatus = {
  step: number;
  completedAt: string | null;
  /** When the first-run celebration was seen (#504); absent on an older server. */
  celebratedAt?: string | null;
};

/**
 * Who is signed in.
 *
 * `role` IS OPTIONAL, AND THAT IS THE CONTRACT (#448, `448-vertice/CONTRATO-TELA.md`). A guest —
 * an invited account that has only an identity — is answered with `user.role` **absent**, never
 * null and never a third value. Absent is what the gate reads to draw the guest's page instead of
 * the app; a `"guest"` role would have made every existing `role === "admin"` comparison fall
 * through silently. Everything else on this type stays a member's, so a guest's answer carries
 * less, and the fields it does not carry are absent rather than invented here.
 */
export type AuthenticatedUser = {
  id: string;
  email: string;
  name?: string | null;
  needsName?: boolean;
  image?: string | null;
  role?: "admin" | "user";
  /** A member's administrator, by display name, so a missing AI account has somebody to ask (#560). */
  adminName?: string | null;
  /** Null means this deployment does not track onboarding, which reads as nothing to finish. */
  onboarding?: OnboardingStatus | null;
  /**
   * The OpenBot release the server runs, such as "v0.3.1", drawn small under this person's name.
   * Not the person's: /api/me carries it beside them, and it rides here so the request the
   * `_authed` gate already makes brings it. Null when the server was built without one.
   */
  openbotVersion?: string | null;
};

/** Whether this account has only an identity and no role: the guest's page, and nothing else. */
export function isGuest(user: AuthenticatedUser): boolean {
  return user.role === undefined;
}

/** Whether the gate holds: there is an onboarding to do and this person has not finished it. */
export function needsOnboarding(user: AuthenticatedUser): boolean {
  return (
    user.onboarding !== null &&
    user.onboarding !== undefined &&
    user.onboarding.completedAt === null
  );
}

export const authKeys = {
  all: ["auth"] as const,
  currentUser: () => [...authKeys.all, "current-user"] as const,
  providers: () => [...authKeys.all, "providers"] as const,
};

/** An identity provider this deployment can sign somebody in with. */
export type AuthProviderId = "google" | "microsoft" | "okta";

/** What the sign-in screen may offer, answered by the process that knows. */
export type SignInOptions = {
  providers: AuthProviderId[];
  /**
   * Whether any enterprise identity provider is registered.
   *
   * A boolean, not a list: naming them would tell anybody who loads the sign-in page which companies
   * use this deployment, before they have signed in.
   */
  sso: boolean;
  /** An administrator requires SSO; social sign-in stays only as the administrators' break-glass. */
  ssoRequired: boolean;
  /**
   * Whether this deployment signs people in with an email address and a password Better Auth
   * stores. A deployment with no directory to point at answers true, and the screen draws the form.
   */
  passwordAuth: boolean;
  /** Whether the deployment exposes the admin create/invite people routes. */
  peopleProvisioning: boolean;
  /**
   * Whether anyone may create an account with an email address and a password. Absent from a server
   * that does not say, which reads as no: the server refuses sign-up unless it announces it, and a
   * form that can only be refused is not drawn.
   */
  emailSignUp?: boolean;
};

async function signInOptions(): Promise<SignInOptions> {
  // The whole body, so both fields arrive together. Reading a field off the Response `client`
  // returns without a key quietly yields undefined: the screen would say no provider is configured
  // while the server was saying it has one.
  const body = (await (
    await client("/api/capabilities", { fallback: "Could not load sign-in" })
  ).json()) as {
    authProviders?: AuthProviderId[];
    ssoConfigured?: boolean;
    ssoRequired?: boolean;
    passwordAuth?: boolean;
    peopleProvisioning?: boolean;
    emailSignUp?: boolean;
  };

  return {
    providers: body.authProviders ?? [],
    sso: body.ssoConfigured === true,
    ssoRequired: body.ssoRequired === true,
    passwordAuth: body.passwordAuth === true,
    peopleProvisioning: body.peopleProvisioning === true,
    emailSignUp: body.emailSignUp === true,
  };
}

/**
 * Which providers the sign-in screen may offer.
 *
 * From the server rather than from the build. The image is built once with no deployment
 * environment, so a list compiled into the bundle can only ever describe the build machine.
 */
export function authProvidersQueryOptions() {
  return queryOptions({
    queryKey: authKeys.providers(),
    queryFn: signInOptions,
    // Configuration, not data. It cannot change without the process restarting.
    staleTime: Number.POSITIVE_INFINITY,
  });
}

async function currentUser(): Promise<AuthenticatedUser | null> {
  if (isRemoteComputerAsleep()) {
    const scope = getRemoteOfflineScope();
    if (scope) {
      const profile = await readRemoteOfflineProfile(scope.computerId);
      if (profile) {
        return {
          id: profile.userId,
          email: profile.email,
          name: profile.name,
          role: profile.role,
        };
      }
    }
  }
  /*
   * `tryClient` rather than `client`: not being signed in is an answer here, not a failure, and it
   * arrives as a 401 that has to be read before anything decides the request went wrong.
   */
  const response = await tryClient("/api/me");
  if (response.status === 401) {
    return null;
  }
  if (!response.ok) {
    /*
     * The single-user Turno that only answers its app says so with a sentence (#425). Keep it on a
     * ClientError so the route's error boundary can tell that refusal from every other 403, which
     * keeps the router's own error screen.
     */
    const body = (await response.json().catch(() => undefined)) as
      | { error?: string }
      | undefined;
    if (response.status === 403 && body?.error === ONLY_ITS_OWN_APP)
      throw new ClientError(403, installRefusalMessage(), body);
    throw new Error(`Could not load the current user (${response.status})`);
  }

  const body = (await response.json()) as {
    user: AuthenticatedUser;
    version?: string | null;
  };
  const resolved: AuthenticatedUser = {
    ...body.user,
    openbotVersion: body.version ?? null,
  };
  if (isRemoteOnline() && resolved.role !== undefined) {
    setRemoteSessionUser(resolved.id);
    const scope = getRemoteOfflineScope();
    if (scope) {
      void saveRemoteOfflineProfile({
        computerId: scope.computerId,
        userId: resolved.id,
        name: resolved.name ?? null,
        email: resolved.email,
        role: resolved.role,
      });
    }
  }
  /*
   * RETURNED AS THE SERVER SENT IT. A guest's answer carries `id`, `email` and `name`, and no
   * `role`; a member's carries the rest. Nothing is filled in here: inventing an `onboarding` for a
   * guest would be inventing a fact the server deliberately did not send.
   */
  return resolved;
}

export function currentUserQueryOptions() {
  return queryOptions({
    queryKey: authKeys.currentUser(),
    queryFn: currentUser,
    staleTime: 60_000,
  });
}

/** Whether a failure is that one, so the window can show the app link instead of the router's error. */
export function refusedForNotBeingItsApp(error: unknown): boolean {
  if (!(error instanceof ClientError) || error.status !== 403) return false;
  const body = error.body as { error?: unknown } | undefined;
  return (
    body?.error === ONLY_ITS_OWN_APP ||
    error.message === ONLY_ITS_OWN_APP ||
    error.message === installRefusalMessage()
  );
}
