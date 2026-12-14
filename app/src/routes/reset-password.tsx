import { useQuery } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { EntradaButton, EntradaField } from "@/components/auth/entrada-form";
import { RecoveryShell } from "@/components/auth/recovery-shell";
import { Skeleton } from "@/components/ui/skeleton";
import { resetPassword } from "@/lib/auth/client";
import { searchTextEntry } from "@/lib/search-text";

/**
 * Whether the reset link is still live, answered before the password form is drawn.
 *
 * Better Auth reads a reset token on `GET /api/auth/reset-password/:token?callbackURL=…` and
 * redirects straight back with `?token=…` when it is good, or `?error=INVALID_TOKEN` when it is
 * spent or made up. The token is not consumed by that read, so this is safe to do on arrival
 * (#377, D18). A token typed into the address bar is otherwise indistinguishable from a real one
 * until the person has chosen a password and pressed the button.
 *
 * `redirect: "manual"` WAS THE BUG (#452). The browser answers a manual redirect to a cross-origin
 * request with an OPAQUE response: `type` is `"opaqueredirect"`, `status` is 0, and every header
 * reads `null`. So `location` was always null, every link — live or not — was declared invalid, and
 * the form never appeared. Following the redirect instead gives the final URL in `response.url`,
 * which is where the answer actually is. The path is the same one this screen lives on, so nothing
 * leaves the app: the call returns to `/reset-password` with either `token` or `error`.
 */
async function resetLinkIsLive(token: string): Promise<boolean> {
  const callback = "/reset-password";
  const response = await fetch(
    `/api/auth/reset-password/${encodeURIComponent(token)}?callbackURL=${encodeURIComponent(callback)}`,
    { credentials: "include", redirect: "follow" },
  );
  if (response.status === 429 || response.status >= 500) {
    throw new Error(`HTTP ${response.status}`);
  }
  if (!response.ok) return false;
  // The final address is the answer; a body is never read.
  const target = new URL(response.url, window.location.origin);
  if (target.searchParams.get("error") === "INVALID_TOKEN") return false;
  /*
   * A live link comes back carrying its own token again. Requiring it is what keeps a page that
   * redirected somewhere else — a proxy's error page, an HTML fallback — from reading as valid.
   */
  return Boolean(target.searchParams.get("token"));
}

export const Route = createFileRoute("/reset-password")({
  validateSearch: (
    search: Record<string, unknown>,
  ): { token?: string; error?: string } => ({
    ...searchTextEntry("token", search.token),
    ...searchTextEntry("error", search.error),
  }),
  component: ResetPasswordScreen,
});

function ResetPasswordScreen() {
  const { t } = useTranslation();
  const { token, error: linkError } = Route.useSearch();
  const navigate = useNavigate();
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const link = useQuery({
    queryKey: ["reset-link", token],
    queryFn: () => resetLinkIsLive(token ?? ""),
    enabled: Boolean(token) && linkError !== "INVALID_TOKEN",
    retry: false,
    staleTime: 60_000,
  });
  const invalid =
    !token || linkError === "INVALID_TOKEN" || link.data === false;
  const mismatch = confirmation.length > 0 && confirmation !== password;
  const ready =
    !saving && password.length >= 8 && confirmation === password && !invalid;

  async function submit(submission: React.FormEvent) {
    submission.preventDefault();
    if (!ready || !token) return;
    setSaving(true);
    setError(null);
    try {
      await resetPassword(token, password);
      setDone(true);
    } catch (caughtError) {
      setError(
        caughtError instanceof Error
          ? caughtError.message
          : "Couldn't set your password. Ask for a new link.",
      );
    } finally {
      setSaving(false);
    }
  }

  if (link.isPending && !invalid)
    return (
      <RecoveryShell
        title={t("Checking the link…")}
        description={t("One moment.")}
      >
        <div aria-busy="true" className="w-full">
          <Skeleton className="mx-auto h-11 w-48" />
        </div>
      </RecoveryShell>
    );

  if (link.isError && !invalid)
    return (
      <RecoveryShell
        title={t("Couldn't check the link")}
        description={t(
          "Couldn't verify the link right now. Try again in a moment.",
        )}
      >
        <EntradaButton
          disabled={link.isFetching}
          onClick={() => void link.refetch()}
        >
          {link.isFetching ? t("Checking…") : t("Try again")}
        </EntradaButton>
      </RecoveryShell>
    );

  if (invalid)
    return (
      <RecoveryShell
        title={t("Link no longer valid")}
        description={t(
          "This reset link has expired or was already used. Ask for a new one.",
        )}
      >
        <EntradaButton
          onClick={() => void navigate({ to: "/forgot-password" })}
        >
          {t("Ask for a new link")}
        </EntradaButton>
      </RecoveryShell>
    );

  if (done)
    return (
      <RecoveryShell
        title={t("Password changed")}
        description={t("Your password is set. Sign in with the new one.")}
      >
        <EntradaButton onClick={() => void navigate({ to: "/sign" })}>
          {t("Go to sign in")}
        </EntradaButton>
      </RecoveryShell>
    );

  return (
    <RecoveryShell
      title={t("Set a new password")}
      description={t(
        "Use at least 8 characters. This link works once and then stops.",
      )}
    >
      <form className="flex flex-col gap-3" onSubmit={submit}>
        <EntradaField
          hint={t("At least 8 characters.")}
          htmlFor="new-password"
          label={t("New password")}
        >
          <input
            autoComplete="new-password"
            disabled={saving}
            id="new-password"
            minLength={8}
            onChange={(event) => setPassword(event.target.value)}
            required
            type="password"
            value={password}
          />
        </EntradaField>
        <EntradaField htmlFor="confirm-password" label={t("Confirm password")}>
          <input
            autoComplete="new-password"
            disabled={saving}
            id="confirm-password"
            minLength={8}
            onChange={(event) => setConfirmation(event.target.value)}
            required
            type="password"
            value={confirmation}
          />
        </EntradaField>
        {mismatch ? (
          <p className="ent-msg-erro" role="alert">
            {t("The two passwords don't match.")}
          </p>
        ) : null}
        {error ? (
          <p className="ent-msg-erro" role="alert">
            {t(error)}
          </p>
        ) : null}
        <EntradaButton disabled={!ready} type="submit">
          {saving ? t("Saving…") : t("Set password")}
        </EntradaButton>
      </form>
    </RecoveryShell>
  );
}
