import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  EntradaDivider,
  EntradaNotice,
  entradaSpinner,
} from "@/components/auth/entrada";
import { ProviderLogo } from "@/components/auth/provider-logo";
import { providerName } from "@/lib/auth/client";
import { readSignupInvite, signUpWithInvite } from "@/lib/auth/invite";
import type { AuthProviderId } from "@/lib/auth/queries";

/**
 * The screen an invitation link opens: the address is fixed, the password is new, and the
 * providers are offered only for that same address.
 *
 * The server still refuses a different address, for Google as much as for the password form; this
 * screen makes the rule visible before somebody chooses the wrong account.
 *
 * Drawn in the "Entrada" system (#309): the same block, width and axis as the sign-in's buttons.
 * Token, cookie and the `/api/auth/invite` calls are unchanged.
 */
export function InviteSignUp({
  token,
  onSignedIn,
  onProvider,
  opening,
  providers,
  onGone,
}: {
  token: string;
  onSignedIn: () => void;
  onProvider: (provider: AuthProviderId, email: string) => void;
  opening: AuthProviderId | "sso" | null;
  providers: AuthProviderId[];
  /** Tells the screen the invitation is spent, so its title and subtitle stop saying "create account". */
  onGone?: (gone: boolean) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [checking, setChecking] = useState(true);
  const [invite, setInvite] = useState<{ email: string } | null>(null);
  const [problem, setProblem] = useState<{
    message: string;
    requestUrl?: string;
  } | null>(null);
  const [password, setPassword] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const gone = !checking && problem !== null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: tells the parent when `gone` changes, not when its callback does.
  useEffect(() => {
    onGone?.(gone);
  }, [gone]);

  useEffect(() => {
    let live = true;
    setChecking(true);
    readSignupInvite(token)
      .then((read) => {
        if (!live) return;
        if (read.valid) {
          setInvite({ email: read.email });
          setProblem(null);
        } else {
          setInvite(null);
          setProblem({
            message: read.message,
            ...(read.requestUrl ? { requestUrl: read.requestUrl } : {}),
          });
        }
      })
      .catch(() => {
        if (!live) return;
        setInvite(null);
        setProblem({
          message: "Couldn't check the invitation. Try again.",
        });
      })
      .finally(() => {
        if (live) setChecking(false);
      });
    return () => {
      live = false;
    };
  }, [token]);

  async function submit(submission: React.FormEvent) {
    submission.preventDefault();
    if (!invite || password.length < 8 || sending) return;
    setSending(true);
    setError(null);
    try {
      await signUpWithInvite({
        token,
        email: invite.email,
        password,
      });
      onSignedIn();
    } catch (caughtError) {
      setError(
        caughtError instanceof Error
          ? caughtError.message
          : "Couldn't create your account. Try again.",
      );
      setSending(false);
    }
  }

  if (checking)
    return (
      <div className="ent-bloco" role="status">
        <p
          className="ent-dica"
          style={{
            alignItems: "center",
            display: "flex",
            gap: 10,
            justifyContent: "center",
          }}
        >
          {entradaSpinner}
          {t("Checking your invitation…")}
        </p>
      </div>
    );

  if (problem)
    return (
      <div className="ent-bloco" style={{ marginTop: 24 }}>
        <div className="ent-aviso sem-margem" role="alert">
          <span>{t(problem.message)}</span>
        </div>
        {problem.requestUrl ? (
          <a
            className="ent-btn primario"
            href={problem.requestUrl}
            style={{ textDecoration: "none" }}
          >
            <span>{t("Request a new invitation")}</span>
          </a>
        ) : null}
        <p className="ent-rodape-form" style={{ marginTop: 12 }}>
          <a className="ent-link" href="/sign">
            {t("Already have an account? Sign in")}
          </a>
        </p>
      </div>
    );

  if (!invite) return null;

  const held = sending || opening !== null;
  return (
    <>
      <form className="ent-bloco" noValidate onSubmit={submit}>
        <div className="ent-campo">
          <div className="ent-linha">
            <label htmlFor={`${id}-email`}>{t("Email")}</label>
          </div>
          <div className="ent-caixa leitura">
            <input
              aria-readonly="true"
              id={`${id}-email`}
              name="email"
              readOnly
              type="email"
              value={invite.email}
            />
            <svg
              aria-hidden="true"
              fill="none"
              height="16"
              stroke="currentColor"
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth="1.75"
              viewBox="0 0 24 24"
              width="16"
            >
              <rect height="10" rx="2" width="14" x="5" y="11" />
              <path d="M8 11V8a4 4 0 0 1 8 0v3" />
            </svg>
          </div>
        </div>
        <div className="ent-campo">
          <div className="ent-linha">
            <label htmlFor={`${id}-password`}>{t("Password")}</label>
          </div>
          <div className={`ent-caixa${held ? " off" : ""}`}>
            <input
              aria-describedby={`${id}-hint`}
              autoComplete="new-password"
              disabled={held}
              id={`${id}-password`}
              minLength={8}
              name="password"
              onChange={(event) => setPassword(event.target.value)}
              required
              type="password"
              value={password}
            />
          </div>
          <div className="ent-dica" id={`${id}-hint`}>
            {t("Use at least 8 characters.")}
          </div>
        </div>
        {error ? <EntradaNotice>{t(error)}</EntradaNotice> : null}
        <button
          className={`ent-btn primario${sending ? " carregando" : ""}`}
          disabled={held || password.length < 8}
          style={{ marginTop: 6 }}
          type="submit"
        >
          {sending ? entradaSpinner : null}
          <span>{sending ? t("Creating account…") : t("Create account")}</span>
        </button>
      </form>
      {providers.length > 0 ? (
        <>
          <div className="ent-bloco" style={{ marginTop: 10 }}>
            <EntradaDivider>{t("or")}</EntradaDivider>
          </div>
          <div className="ent-bloco" style={{ marginTop: 10 }}>
            {providers.map((provider) => (
              <button
                className={`ent-btn ${provider}${opening === provider ? " carregando" : ""}`}
                disabled={held}
                key={provider}
                onClick={() => onProvider(provider, invite.email)}
                type="button"
              >
                {opening === provider ? (
                  entradaSpinner
                ) : (
                  <ProviderLogo className="ent-mk" provider={provider} />
                )}
                <span>
                  {opening === provider
                    ? t("Opening {{provider}}…", {
                        provider: providerName(provider),
                      })
                    : t("Continue with {{provider}}", {
                        provider: providerName(provider),
                      })}
                </span>
              </button>
            ))}
            <p className="ent-nota">
              {t(
                "This invitation is for {{email}}. Use the same address if you continue with a provider.",
                { email: invite.email },
              )}
            </p>
          </div>
        </>
      ) : null}
      <p className="ent-rodape-form" style={{ marginTop: 20 }}>
        {t("Already have an account?")}{" "}
        <a className="ent-link" href="/sign">
          {t("Sign in")}
        </a>
      </p>
    </>
  );
}
