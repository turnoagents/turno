import { IconEye, IconEyeOff } from "@tabler/icons-react";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  EntradaFieldError,
  EntradaNotice,
  entradaSpinner,
} from "@/components/auth/entrada";
import { EMAIL_ALREADY_HAS_ACCOUNT, signUpWithEmail } from "@/lib/auth/client";

/**
 * Creating an account with a name, an email address and a password, in the "Entrada" system (#309).
 *
 * Only drawn where the server announces `emailSignUp`; the server refuses it otherwise, and a form
 * that can only be refused is not offered. An address that already has an account is said under the
 * email, where the fix is; anything else is said above the button.
 *
 * `submitSignUp` is injectable for the reason `PasswordSignIn`'s is.
 */
export function EmailSignUp({
  resumeUrl,
  onSignedUp,
  submitSignUp = signUpWithEmail,
  disabled = false,
}: {
  resumeUrl: string;
  onSignedUp: () => void;
  submitSignUp?: (
    name: string,
    email: string,
    password: string,
    callbackURL: string,
  ) => Promise<void>;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ready =
    !disabled &&
    !sending &&
    name.trim().length > 0 &&
    email.trim().length > 0 &&
    password.length >= 8;
  const taken = error === EMAIL_ALREADY_HAS_ACCOUNT;

  async function submit(submission: React.FormEvent) {
    submission.preventDefault();
    if (!ready) return;
    setSending(true);
    setError(null);
    try {
      await submitSignUp(name.trim(), email.trim(), password, resumeUrl);
      onSignedUp();
    } catch (caughtError) {
      setError(
        caughtError instanceof Error
          ? caughtError.message
          : "Couldn't create the account. Try again.",
      );
      setSending(false);
    }
  }

  const held = sending || disabled;
  return (
    <form className="ent-bloco" noValidate onSubmit={submit}>
      <div className="ent-campo">
        <div className="ent-linha">
          <label htmlFor={`${id}-name`}>{t("Name")}</label>
        </div>
        <div className={`ent-caixa${held ? " off" : ""}`}>
          <input
            autoComplete="name"
            disabled={held}
            id={`${id}-name`}
            name="name"
            onChange={(event) => setName(event.target.value)}
            placeholder={t("What should we call you")}
            required
            type="text"
            value={name}
          />
        </div>
      </div>
      <div className="ent-campo">
        <div className="ent-linha">
          <label htmlFor={`${id}-email`}>{t("Email")}</label>
        </div>
        <div
          className={`ent-caixa${taken ? " erro" : ""}${held ? " off" : ""}`}
        >
          <input
            aria-describedby={taken ? `${id}-taken` : undefined}
            aria-invalid={taken || undefined}
            autoComplete="email"
            disabled={held}
            id={`${id}-email`}
            name="email"
            onChange={(event) => setEmail(event.target.value)}
            placeholder={t("you@company.com")}
            required
            type="email"
            value={email}
          />
        </div>
        {taken ? (
          <EntradaFieldError id={`${id}-taken`}>{t(error)}</EntradaFieldError>
        ) : null}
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
            name="password"
            onChange={(event) => setPassword(event.target.value)}
            placeholder={t("At least 8 characters")}
            required
            type={showPassword ? "text" : "password"}
            value={password}
          />
          <button
            aria-label={showPassword ? t("Hide password") : t("Show password")}
            className="ent-olho"
            disabled={held}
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
        <div className="ent-dica" id={`${id}-hint`}>
          {t("At least 8 characters.")}
        </div>
      </div>
      {error && !taken ? <EntradaNotice>{t(error)}</EntradaNotice> : null}
      <button
        className={`ent-btn primario${sending ? " carregando" : ""}`}
        disabled={!ready}
        style={{ marginTop: 6 }}
        type="submit"
      >
        {sending ? entradaSpinner : null}
        <span>
          {sending ? t("Creating your account…") : t("Create account")}
        </span>
      </button>
    </form>
  );
}
