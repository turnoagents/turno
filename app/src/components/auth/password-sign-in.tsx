import { IconEye, IconEyeOff } from "@tabler/icons-react";
import { useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  EntradaFieldError,
  EntradaNotice,
  entradaSpinner,
} from "@/components/auth/entrada";
import { signInWithPassword, WRONG_CREDENTIALS } from "@/lib/auth/client";

/**
 * The way in with an email address and a password, in the "Entrada" system (#309).
 *
 * Sign-up is a separate screen (`EmailSignUp`) and only where the server opens it; recovery is a
 * separate screen, reached by the link on the password's row. A wrong address and a wrong password
 * are one sentence (see `WRONG_CREDENTIALS`) and it sits under the password, as the form's one error;
 * a request that never reached the server is a different one, because it is something the person
 * can retry, and it is said above the button.
 *
 * `submitSignIn` is injectable so the form's states can be exercised without the Better Auth
 * client, which is a proxy and cannot have a method replaced.
 */
export function PasswordSignIn({
  resumeUrl,
  onSignedIn,
  submitSignIn = signInWithPassword,
  disabled = false,
}: {
  /** Where the browser returns after the session exists: the origin, or a verifier it was on. */
  resumeUrl: string;
  onSignedIn: () => void;
  submitSignIn?: (
    email: string,
    password: string,
    callbackURL: string,
  ) => Promise<void>;
  /** Held while another way in (a provider) is opening. */
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /*
   * THE BUTTON IS NOT HELD DISABLED FOR THE FORM TO BE EMPTY (#377, D07). A disabled button swallows
   * the click, so a person who pressed Enter with both fields blank got nothing at all: no sentence,
   * no caret, no reason. It submits, and the missing field is what the form answers with, the focus
   * going to it. Only a request in flight holds it, which is a different fact.
   */
  const [missing, setMissing] = useState<"email" | "password" | null>(null);
  const emailField = useRef<HTMLInputElement>(null);
  const passwordField = useRef<HTMLInputElement>(null);
  const wrong = error === WRONG_CREDENTIALS;

  async function submit(submission: React.FormEvent) {
    submission.preventDefault();
    if (disabled || sending) return;
    if (email.trim().length === 0) {
      setMissing("email");
      setError(null);
      emailField.current?.focus();
      return;
    }
    if (password.length === 0) {
      setMissing("password");
      setError(null);
      passwordField.current?.focus();
      return;
    }
    setMissing(null);
    setSending(true);
    setError(null);
    try {
      await submitSignIn(email.trim(), password, resumeUrl);
      // Left sending: the screen is on its way out, and a button that flickers back to "Sign in"
      // reads as a refusal of the attempt that just worked.
      onSignedIn();
    } catch (caughtError) {
      setError(
        caughtError instanceof Error
          ? caughtError.message
          : "Couldn't sign in. Try again.",
      );
      setSending(false);
    }
  }

  return (
    <form className="ent-bloco" noValidate onSubmit={submit}>
      <div className="ent-campo">
        <div className="ent-linha">
          <label htmlFor={`${id}-email`}>{t("Email")}</label>
        </div>
        <div
          className={`ent-caixa${missing === "email" ? " erro" : ""}${sending || disabled ? " off" : ""}`}
        >
          <input
            aria-describedby={missing === "email" ? `${id}-missing` : undefined}
            aria-invalid={missing === "email" || undefined}
            autoComplete="email"
            disabled={sending || disabled}
            id={`${id}-email`}
            name="email"
            onChange={(event) => {
              setEmail(event.target.value);
              if (missing === "email" && event.target.value.trim())
                setMissing(null);
            }}
            placeholder={t("you@company.com")}
            ref={emailField}
            required
            type="email"
            value={email}
          />
        </div>
        {missing === "email" ? (
          <EntradaFieldError id={`${id}-missing`}>
            {t("Enter your email.")}
          </EntradaFieldError>
        ) : null}
      </div>
      <div className="ent-campo">
        <div className="ent-linha">
          <label htmlFor={`${id}-password`}>{t("Password")}</label>
        </div>
        <div
          className={`ent-caixa${wrong || missing === "password" ? " erro" : ""}${sending || disabled ? " off" : ""}`}
        >
          <input
            aria-describedby={
              wrong
                ? `${id}-wrong`
                : missing === "password"
                  ? `${id}-missing`
                  : undefined
            }
            aria-invalid={wrong || missing === "password" || undefined}
            autoComplete="current-password"
            disabled={sending || disabled}
            id={`${id}-password`}
            name="password"
            onChange={(event) => {
              setPassword(event.target.value);
              if (missing === "password" && event.target.value)
                setMissing(null);
            }}
            placeholder={t("Your password")}
            ref={passwordField}
            required
            type={showPassword ? "text" : "password"}
            value={password}
          />
          <button
            aria-label={showPassword ? t("Hide password") : t("Show password")}
            className="ent-olho"
            disabled={sending || disabled}
            onClick={() => setShowPassword((value) => !value)}
            type="button"
          >
            {showPassword ? (
              <IconEyeOff size={18} stroke={1.75} />
            ) : (
              <IconEye size={18} stroke={1.75} />
            )}
          </button>
        </div>
        {wrong ? (
          <EntradaFieldError id={`${id}-wrong`}>{t(error)}</EntradaFieldError>
        ) : missing === "password" ? (
          <EntradaFieldError id={`${id}-missing`}>
            {t("Enter your password.")}
          </EntradaFieldError>
        ) : null}
        <div className="ent-esqueci-linha">
          <a className="ent-link ent-esqueci-link" href="/forgot-password">
            {t("Forgot password")}
          </a>
        </div>
      </div>
      {error && !wrong ? <EntradaNotice>{t(error)}</EntradaNotice> : null}
      <button
        className={`ent-btn primario${sending ? " carregando" : ""}`}
        disabled={sending || disabled}
        style={{ marginTop: 6 }}
        type="submit"
      >
        {sending ? entradaSpinner : null}
        <span>{sending ? t("Signing in…") : t("Sign in")}</span>
      </button>
    </form>
  );
}
