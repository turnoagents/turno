import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { EntradaButton, EntradaField } from "@/components/auth/entrada-form";
import { RecoveryShell } from "@/components/auth/recovery-shell";
import { requestPasswordReset } from "@/lib/auth/client";

export const Route = createFileRoute("/forgot-password")({
  component: ForgotPasswordScreen,
});

function ForgotPasswordScreen() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(submission: React.FormEvent) {
    submission.preventDefault();
    if (sending || email.trim().length === 0) return;
    setSending(true);
    setError(null);
    try {
      // The answer is deliberately the same whether or not the address exists, so the screen says
      // one sentence and never becomes an account oracle.
      await requestPasswordReset(
        email,
        `${window.location.origin}/reset-password`,
      );
      setSent(true);
    } catch (caughtError) {
      setError(
        caughtError instanceof Error
          ? caughtError.message
          : "Couldn't send the reset email. Try again.",
      );
    } finally {
      setSending(false);
    }
  }

  return (
    <RecoveryShell
      title={t("Reset your password")}
      description={t(
        "Enter the email you use to sign in. If it has an account here, a reset link will arrive shortly.",
      )}
    >
      {sent ? (
        <div className="flex flex-col gap-4">
          <p className="text-sm" role="status">
            {t(
              "If that email has an account, the link is on its way. It is valid for one hour and can be used only once.",
            )}
          </p>
          <EntradaButton
            onClick={() => void navigate({ to: "/sign" })}
            primary={false}
          >
            {t("Back to sign in")}
          </EntradaButton>
        </div>
      ) : (
        <form className="flex flex-col gap-3" onSubmit={submit}>
          <EntradaField htmlFor="reset-email" label={t("Email")}>
            <input
              autoComplete="email"
              disabled={sending}
              id="reset-email"
              onChange={(event) => setEmail(event.target.value)}
              required
              type="email"
              value={email}
            />
          </EntradaField>
          {error ? (
            <p className="ent-msg-erro" role="alert">
              {t(error)}
            </p>
          ) : null}
          <EntradaButton
            disabled={sending || email.trim().length === 0}
            type="submit"
          >
            {sending ? t("Sending…") : t("Send reset link")}
          </EntradaButton>
          <Link className="ent-link text-center" to="/sign">
            {t("Back to sign in")}
          </Link>
        </form>
      )}
    </RecoveryShell>
  );
}
