import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { EmailSignUp } from "@/components/auth/email-sign-up";
import {
  EntradaDivider,
  EntradaLogo,
  EntradaMarca,
  EntradaNotice,
  EntradaShell,
  entradaSpinner,
} from "@/components/auth/entrada";
import { InviteSignUp } from "@/components/auth/invite-sign-up";
import { PasswordSignIn } from "@/components/auth/password-sign-in";
import { ProviderLogo } from "@/components/auth/provider-logo";
import {
  providerName,
  signInWith,
  signInWithEmailDomain,
} from "@/lib/auth/client";
import { resumeUrlFor, verifierPathFor } from "@/lib/auth/resume";
import { appConfig } from "@/lib/generated/application-config";
import { searchTextEntry } from "@/lib/search-text";
import {
  type AuthProviderId,
  authKeys,
  authProvidersQueryOptions,
  currentUserQueryOptions,
} from "../lib/auth/queries";

/** The providers the desktop's buttons can ask for by name: `/sign?provider=google` starts that one. */
const HINTABLE: readonly AuthProviderId[] = ["google", "microsoft"];

/**
 * The path an app's authorization request is on, and nowhere else.
 *
 * `returnTo` is the other half of the sign-in detour the authorization server makes: a person who
 * arrives from the desktop's browser without a session is sent here with the request they were on
 * so that signing in can finish it. The value is a URL parameter, so it is somebody else's input;
 * it may only ever name this app's own authorize endpoint, as a path, on this origin. A scheme, a
 * host, a backslash or a fragment turns it into no return at all, and the person goes home instead.
 */
export function sameOriginReturnTo(
  value: string | undefined,
  origin: string,
): string | null {
  if (!value || value.length > 4096) return null;
  if (!value.startsWith("/") || value.startsWith("//")) return null;
  if (value.includes("\\") || value.includes("#")) return null;
  if ([...value].some((character) => character.charCodeAt(0) < 32)) return null;
  try {
    const url = new URL(value, origin);
    if (url.origin !== origin) return null;
    if (url.pathname !== "/api/auth/oauth2/authorize") return null;
    return `${url.pathname}${url.search}`;
  } catch {
    return null;
  }
}

export const Route = createFileRoute("/sign")({
  /*
   * `?flow_id=` is the handle a brokered authorization arrived with, sent here when its session had
   * lapsed. It is a value to carry back, never a place to go: see `resumeUrlFor`.
   *
   * `?returnTo=` is the app authorization request the desktop sent the browser to. It is held to
   * `sameOriginReturnTo` before it is used, for the same reason: a return address somebody else
   * gets a say in is an open redirect.
   *
   * READ AS TEXT WHATEVER THE ROUTER PARSED IT INTO, which is what `searchText` is for: a handle
   * made of digits arrives here as a number and a JSON-shaped one as an object, so a `typeof`
   * guard would drop the correlation for whichever handles the vendor's generator happens to emit
   * — working in testing and losing the return leg's binding in production.
   *
   * The keys are omitted rather than set to undefined, for the reason the connected-accounts screen
   * gives for `?connected=`: present-but-undefined makes `search` a required prop on every Link to
   * this route, which is a lot of ripple for a parameter only a callback sets.
   */
  validateSearch: (
    search: Record<string, unknown>,
  ): {
    flow_id?: string;
    returnTo?: string;
    provider?: AuthProviderId;
    mode?: "signup";
    invite?: string;
  } => ({
    ...searchTextEntry("flow_id", search.flow_id),
    ...searchTextEntry("returnTo", search.returnTo),
    // A hint, never a destination: only a provider this screen knows by name is kept, and the
    // screen starts it only if the server has it configured.
    ...(HINTABLE.includes(search.provider as AuthProviderId)
      ? { provider: search.provider as AuthProviderId }
      : {}),
    ...(search.mode === "signup" ? { mode: "signup" as const } : {}),
    // The invitation token is somebody else's input: read as text, sent as a value, never a place to go.
    ...searchTextEntry("invite", search.invite),
  }),
  beforeLoad: async ({ context, search }) => {
    const user = await context.queryClient.ensureQueryData(
      currentUserQueryOptions(),
    );
    if (user) {
      /*
       * Signed in already, so the handle has nowhere to be lost between here and the verifier.
       *
       * `href` rather than `to` because the verifier is an API path, not a router route — and
       * `reloadDocument` because of what follows from that. A redirect the router is left to
       * handle is a navigation INSIDE the app: it resolves the href against the route tree, finds
       * nothing (there is no route for `/api/…`, and there cannot be — the verifier is served by
       * the server, not this build), and `__root.tsx` sends an address it does not know home. The
       * person who was part-way through connecting an app would be dropped on the home screen with
       * the authorization they started abandoned and nothing said about it, because no request for
       * the verifier was ever made. `reloadDocument` makes this a document navigation, which is
       * the only kind that leaves the app and therefore the only kind that arrives.
       */
      const returnTo = sameOriginReturnTo(
        search.returnTo,
        window.location.origin,
      );
      if (returnTo) throw redirect({ href: returnTo, reloadDocument: true });
      const verifier = verifierPathFor(search.flow_id);
      throw verifier
        ? redirect({ href: verifier, reloadDocument: true })
        : redirect({ to: "/" });
    }
    // Loaded here so the screen paints with its buttons rather than painting empty and then
    // growing them, which reads as "no providers" for exactly as long as the request takes.
    await context.queryClient.ensureQueryData(authProvidersQueryOptions());
  },
  component: SignScreen,
});

function SignScreen() {
  const { t } = useTranslation();
  const product = appConfig.brand.productName;
  const {
    flow_id: flowId,
    returnTo: returnToParam,
    provider: providerHint,
    mode: modeParam,
    invite,
  } = Route.useSearch();
  const returnTo = sameOriginReturnTo(returnToParam, window.location.origin);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  // Which provider is being opened, rather than whether one is: with three buttons, a single
  // boolean would put "Opening…" on all of them.
  const [opening, setOpening] = useState<AuthProviderId | "sso" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { data: options } = useQuery(authProvidersQueryOptions());
  const providers = options?.providers ?? [];
  const [email, setEmail] = useState("");
  const resumeUrl = returnTo
    ? `${window.location.origin}${returnTo}`
    : resumeUrlFor(window.location.origin, flowId);
  const passwordAuth = options?.passwordAuth === true && !options?.ssoRequired;
  const emailSignUp = options?.emailSignUp === true && !options?.ssoRequired;
  const [inviteGone, setInviteGone] = useState(false);
  const signUp = modeParam === "signup" || Boolean(invite);
  const canCreate =
    !options?.ssoRequired && (providers.length > 0 || emailSignUp);

  /**
   * Sign in through whichever identity provider covers this address.
   *
   * No password is asked for and none is checked here: only the part after the @ is used, to decide
   * which registered provider to hand somebody to.
   */
  async function handleDomainSignIn(submission: React.FormEvent) {
    submission.preventDefault();
    setError(null);
    setOpening("sso");

    try {
      await signInWithEmailDomain(email, undefined, resumeUrl);
    } catch (caughtError) {
      setError(
        caughtError instanceof Error
          ? caughtError.message
          : t("No company sign-in is set up for that address."),
      );
      setOpening(null);
    }
  }

  async function handleSignIn(provider: AuthProviderId, loginHint?: string) {
    setError(null);
    setOpening(provider);

    try {
      await signInWith(provider, undefined, resumeUrl, loginHint);
    } catch (caughtError) {
      setError(
        caughtError instanceof Error
          ? caughtError.message
          : t("Couldn't open {{provider}} sign-in. Try again.", {
              provider: providerName(provider),
            }),
      );
      setOpening(null);
    }
  }

  /*
   * THE DESKTOP'S GOOGLE AND MICROSOFT BUTTONS arrive here as `?provider=…`: that provider's
   * sign-in starts at once, as if the button had been pressed, so the person is not asked twice. It
   * starts only for a provider this server has configured (the button would not exist otherwise),
   * and only once: a failure leaves the buttons for another try instead of starting again.
   */
  const hinted = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: starts once, for the hint it arrived with.
  useEffect(() => {
    if (hinted.current || !providerHint || !options) return;
    if (options.ssoRequired || !options.providers.includes(providerHint))
      return;
    hinted.current = true;
    void handleSignIn(providerHint);
  }, [providerHint, options]);

  /**
   * The session exists. Clear the null the route's own check cached, then go where the person was
   * going: the verifier for a lapsed authorization, or home. A verifier is an API path rather than
   * a route, so it leaves the app as a document navigation, as the signed-in arrival does.
   */
  const signedIn = () => {
    queryClient.removeQueries({ queryKey: authKeys.all });
    if (returnTo) {
      window.location.assign(returnTo);
      return;
    }
    const verifier = verifierPathFor(flowId);
    if (verifier) {
      window.location.assign(verifier);
      return;
    }
    void navigate({ to: "/" });
  };

  function switchTo(next: "signin" | "signup") {
    setError(null);
    void navigate({
      to: "/sign",
      replace: true,
      search: (previous: Record<string, unknown>) => {
        const { mode: _dropped, ...rest } = previous;
        return next === "signup" ? { ...rest, mode: "signup" } : rest;
      },
    } as never);
  }

  const providerButtons = (
    <div
      className={
        providers.length > 1 ? "ent-providers-row multi" : "ent-providers-row"
      }
    >
      {providers.map((provider) => (
        <button
          className={`ent-btn ${provider === "okta" ? "contorno" : provider}${opening === provider ? " carregando" : ""}`}
          disabled={opening !== null}
          key={provider}
          onClick={() => handleSignIn(provider)}
          type="button"
        >
          {opening === provider ? (
            entradaSpinner
          ) : (
            <ProviderLogo className="ent-mk" provider={provider} />
          )}
          <span>
            {opening === provider
              ? t("Opening {{provider}}…", { provider: providerName(provider) })
              : t("Continue with {{provider}}", {
                  provider: providerName(provider),
                })}
          </span>
        </button>
      ))}
    </div>
  );

  const showSocial = providers.length > 0 && !options?.ssoRequired;
  const showEmail = signUp ? emailSignUp : passwordAuth;
  const marca = <EntradaMarca label={product} />;

  return (
    <EntradaShell
      action={
        <>
          <EntradaLogo label={product} />
          <h1>
            {invite && inviteGone
              ? t("Invitation expired")
              : signUp
                ? t("Create account")
                : t("Welcome to {{product}}.", { product })}
          </h1>
          <p className="ent-sub">
            {invite && inviteGone
              ? t("Ask for a new invitation to join the beta.")
              : invite
                ? t("You've been invited. Create your account below.")
                : signUp
                  ? t("Takes less than a minute.")
                  : t("Sign in to meet your team. They're ready to start.")}
          </p>
          {error ? <EntradaNotice>{t(error)}</EntradaNotice> : null}
          {invite ? (
            <InviteSignUp
              onGone={setInviteGone}
              onProvider={handleSignIn}
              onSignedIn={signedIn}
              opening={opening}
              providers={providers}
              token={invite}
            />
          ) : (
            <>
              {options?.ssoRequired ? (
                <div className="ent-bloco">
                  <p className="ent-dica" style={{ textAlign: "center" }}>
                    {t(
                      "Your organization requires you to sign in with your company account.",
                    )}
                  </p>
                </div>
              ) : null}
              {showEmail && signUp ? (
                <EmailSignUp
                  disabled={opening !== null}
                  onSignedUp={signedIn}
                  resumeUrl={resumeUrl}
                />
              ) : null}
              {showEmail && !signUp ? (
                <PasswordSignIn
                  disabled={opening !== null}
                  onSignedIn={signedIn}
                  resumeUrl={resumeUrl}
                />
              ) : null}
              {showSocial && showEmail ? (
                <div className="ent-bloco ent-bloco-sep">
                  <EntradaDivider>{t("or")}</EntradaDivider>
                </div>
              ) : null}
              {showSocial ? (
                <div
                  className={
                    showEmail ? "ent-bloco ent-bloco-social" : "ent-bloco"
                  }
                >
                  {providerButtons}
                </div>
              ) : null}
              {signUp && !showEmail && providers.length === 0 ? (
                <EntradaNotice>
                  {t(
                    "Creating an account here isn't open yet. Ask an administrator to invite you.",
                  )}
                </EntradaNotice>
              ) : null}
              {/*
               * The way in for a company that runs its own identity provider.
               *
               * Below the buttons, because a deployment with both has more people arriving through the
               * buttons: the registered providers are for the companies whose IdP was added by hand.
               */}
              {options?.sso && !signUp ? (
                <>
                  {!options.ssoRequired &&
                  (providers.length > 0 || passwordAuth) ? (
                    <div className="ent-bloco ent-bloco-sep">
                      <EntradaDivider>{t("or")}</EntradaDivider>
                    </div>
                  ) : null}
                  <form
                    className="ent-bloco ent-bloco-social"
                    onSubmit={handleDomainSignIn}
                  >
                    <div className="ent-campo">
                      <div className="ent-caixa">
                        <input
                          autoComplete="email"
                          onChange={(event) => setEmail(event.target.value)}
                          placeholder={t("you@company.com")}
                          required
                          type="email"
                          value={email}
                        />
                      </div>
                    </div>
                    <button
                      className="ent-btn contorno"
                      disabled={opening !== null || email.trim().length === 0}
                      type="submit"
                    >
                      {opening === "sso"
                        ? t("Opening…")
                        : t("Continue with your company account")}
                    </button>
                  </form>
                </>
              ) : null}
              {providers.length === 0 &&
              !passwordAuth &&
              !options?.sso &&
              !options?.ssoRequired &&
              !signUp ? (
                <p className="ent-sub" style={{ textAlign: "center" }}>
                  {t(
                    "Sign-in isn't set up yet. An admin has to set it up first.",
                  )}
                </p>
              ) : null}
              {/* The administrators' audited break-glass while SSO is required; everybody else is refused. */}
              {options?.ssoRequired && providers.length > 0 ? (
                <details className="ent-bloco" style={{ marginTop: 16 }}>
                  <summary
                    className="ent-dica"
                    style={{ cursor: "pointer", textAlign: "center" }}
                  >
                    {t("Admin sign-in")}
                  </summary>
                  <div className="ent-bloco" style={{ marginTop: 12 }}>
                    {providerButtons}
                  </div>
                </details>
              ) : null}
              {canCreate ? (
                <p className="ent-rodape-form">
                  {signUp
                    ? t("Already have an account?")
                    : t("Don't have an account?")}{" "}
                  <button
                    className="ent-link ent-link-strong"
                    disabled={opening !== null}
                    onClick={() => switchTo(signUp ? "signin" : "signup")}
                    type="button"
                  >
                    {signUp ? t("Sign in") : t("Create account")}
                  </button>
                </p>
              ) : null}
              <p className="ent-termos">
                {t(
                  "By continuing, you accept {{product}}'s Terms of Use and Privacy Policy.",
                  { product },
                )}
              </p>
            </>
          )}
        </>
      }
      marca={marca}
    />
  );
}
