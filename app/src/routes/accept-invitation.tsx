import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { EntradaButton, EntradaField } from "@/components/auth/entrada-form";
import { RecoveryShell } from "@/components/auth/recovery-shell";
import { Skeleton } from "@/components/ui/skeleton";
import { signOutMutationOptions } from "@/lib/auth/mutations";
import {
  authKeys,
  authProvidersQueryOptions,
  currentUserQueryOptions,
} from "@/lib/auth/queries";
import { tryClient } from "@/lib/client";
import { searchTextEntry } from "@/lib/search-text";

/**
 * Whether this invitation link is still live, answered before the person types anything.
 *
 * A spent or made-up token used to draw the whole form — name, password, confirmation — and only
 * refuse after the button, so the work was lost (#377, D18). The screen asks this first and, when
 * the answer is no, says the link is gone and offers the way back.
 */
async function readInvitation(
  token: string,
): Promise<{ email: string } | null> {
  const response = await fetch(
    `/api/invitations?token=${encodeURIComponent(token)}`,
    { credentials: "include", headers: { accept: "application/json" } },
  );
  if (!response.ok) return null;
  const body = (await response.json().catch(() => null)) as {
    email?: unknown;
  } | null;
  return typeof body?.email === "string" ? { email: body.email } : null;
}

export const Route = createFileRoute("/accept-invitation")({
  validateSearch: (search: Record<string, unknown>): { token?: string } =>
    searchTextEntry("token", search.token),
  component: AcceptInvitationScreen,
});

function AcceptInvitationScreen() {
  const { t } = useTranslation();
  const { token } = Route.useSearch();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const options = useQuery(authProvidersQueryOptions());
  const user = useQuery(currentUserQueryOptions());
  const signOut = useMutation(signOutMutationOptions(queryClient));
  const passwordAuth = options.data?.passwordAuth === true;
  const invitation = useQuery({
    queryKey: ["invitation", token],
    queryFn: () => readInvitation(token ?? ""),
    enabled: Boolean(token) && !user.data,
    retry: false,
    staleTime: 60_000,
  });
  /*
   * Only a definite "no" counts: while the read is in flight the form is not drawn either, so the
   * page never flashes a password field for a link that is already gone.
   */
  const gone = invitation.isSuccess && invitation.data === null;
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [signOutFailed, setSignOutFailed] = useState(false);
  const mismatch = confirmation.length > 0 && confirmation !== password;
  const ready =
    !saving &&
    Boolean(token) &&
    (!passwordAuth || (password.length >= 8 && confirmation === password));
  /*
   * THE BUTTON IS NOT HELD DISABLED FOR AN INCOMPLETE FORM (#377, D07). A disabled button swallows
   * the click, so nothing said which field was missing. It submits; the screen answers. Only the
   * request in flight, and the options still loading, hold it.
   */
  const person = user.data?.name?.trim() || user.data?.email || "";

  async function leaveAccount() {
    setSignOutFailed(false);
    try {
      await signOut.mutateAsync();
      // The invitation still belongs to the URL; the form is now the next thing on this page.
      queryClient.setQueryData(authKeys.currentUser(), null);
    } catch {
      setSignOutFailed(true);
    }
  }

  async function submit(submission: React.FormEvent) {
    submission.preventDefault();
    // Never accept the invitation while somebody else's session is still the browser's.
    if (!ready || !token || user.data) {
      if (!token)
        setError(t("This invitation link is not valid or has expired."));
      else if (passwordAuth && password.length < 8)
        setError(t("Use at least 8 characters."));
      else if (passwordAuth && confirmation !== password)
        setError(t("The two passwords don't match."));
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const response = await tryClient("/api/invitations/accept", {
        method: "POST",
        body: {
          token,
          ...(name.trim() ? { name: name.trim() } : {}),
          ...(passwordAuth ? { password } : {}),
        },
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as {
          code?: string;
          message?: string;
          error?: string;
        } | null;
        /*
         * A session that appeared between the first read and the submit (another tab signed in,
         * or a cookie restored by the browser) is the same refusal the first screen makes. Read
         * who it is again and let that screen take over; accepting here would keep that session.
         */
        if (body?.code === "signed_in_as_other") {
          await user.refetch();
          return;
        }
        throw new Error(
          body?.message ??
            body?.error ??
            t("This invitation link is not valid or has expired."),
        );
      }
      setDone(true);
    } catch {
      /*
       * The server's invitation errors are codes and English sentences; this screen owns the
       * sentence a person reads, in their language, so the code never reaches the page.
       */
      setError(t("This invitation link is not valid or has expired."));
    } finally {
      setSaving(false);
    }
  }

  if (user.isPending)
    return (
      <RecoveryShell
        title={t("Checking your session…")}
        description={t("One moment.")}
      >
        <div aria-busy="true" className="w-full">
          <Skeleton className="mx-auto h-11 w-48" />
        </div>
      </RecoveryShell>
    );

  if (user.isError)
    return (
      <RecoveryShell
        title={t("Couldn't check who is signed in")}
        description={t("Reload the page and try again.")}
      >
        <EntradaButton onClick={() => void user.refetch()}>
          {t("Try again")}
        </EntradaButton>
      </RecoveryShell>
    );

  if (!token)
    return (
      <RecoveryShell
        title={t("Invitation link missing")}
        description={t(
          "Open the link from the invitation email again, or ask an administrator for a new one.",
        )}
      >
        <EntradaButton onClick={() => void navigate({ to: "/sign" })}>
          {t("Go to sign in")}
        </EntradaButton>
      </RecoveryShell>
    );

  if (user.data)
    return (
      <RecoveryShell
        title={t("You're signed in as {{person}}", { person })}
        description={t(
          "To accept this invitation, sign out of this account first.",
        )}
      >
        <div className="flex w-full flex-col gap-2">
          <EntradaButton
            disabled={signOut.isPending}
            onClick={() => void leaveAccount()}
          >
            {signOut.isPending ? t("Signing out…") : t("Sign out and continue")}
          </EntradaButton>
          <EntradaButton
            primary={false}
            onClick={() => void navigate({ to: "/" })}
          >
            {t("Back to app")}
          </EntradaButton>
          {signOutFailed ? (
            <p className="ent-msg-erro" role="alert">
              {t("Signing out did not finish. Try again.")}
            </p>
          ) : null}
        </div>
      </RecoveryShell>
    );

  if (done)
    return (
      <RecoveryShell
        title={t("Invitation accepted")}
        description={
          passwordAuth
            ? t(
                "Your account is ready. Sign in with the password you just set.",
              )
            : t("Your account is ready. Sign in with your company account.")
        }
      >
        <EntradaButton onClick={() => void navigate({ to: "/sign" })}>
          {t("Go to sign in")}
        </EntradaButton>
      </RecoveryShell>
    );

  /*
   * THE LINK IS READ BEFORE THE FORM IS DRAWN (#377, D18). While the answer is on its way, and when
   * it is "not valid", the person gets that instead of a password field that would refuse them
   * afterwards.
   */
  if (invitation.isPending)
    return (
      <RecoveryShell
        title={t("Checking the invitation…")}
        description={t("One moment.")}
      >
        <div aria-busy="true" className="w-full">
          <Skeleton className="mx-auto h-11 w-48" />
        </div>
      </RecoveryShell>
    );

  if (gone)
    return (
      <RecoveryShell
        title={t("Invitation link no longer valid")}
        description={t(
          "This invitation has expired or was already used. Ask an administrator for a new one.",
        )}
      >
        <EntradaButton onClick={() => void navigate({ to: "/sign" })}>
          {t("Go to sign in")}
        </EntradaButton>
      </RecoveryShell>
    );

  return (
    <RecoveryShell
      title={t("Join this deployment")}
      description={
        options.isPending
          ? t("Loading…")
          : passwordAuth
            ? t("Set your name and a password to finish.")
            : t(
                "Confirm your invitation, then sign in with your company account.",
              )
      }
    >
      <form className="flex flex-col gap-3" onSubmit={submit}>
        <EntradaField htmlFor="invite-name" label={t("Name")}>
          <input
            autoComplete="name"
            disabled={saving}
            id="invite-name"
            onChange={(event) => setName(event.target.value)}
            placeholder={t("Your name")}
            value={name}
          />
        </EntradaField>
        {passwordAuth ? (
          <>
            <EntradaField
              hint={t("At least 8 characters.")}
              htmlFor="invite-password"
              label={t("Password")}
            >
              <input
                autoComplete="new-password"
                disabled={saving}
                id="invite-password"
                minLength={8}
                onChange={(event) => setPassword(event.target.value)}
                required
                type="password"
                value={password}
              />
            </EntradaField>
            <EntradaField
              htmlFor="invite-confirm"
              label={t("Confirm password")}
            >
              <input
                autoComplete="new-password"
                disabled={saving}
                id="invite-confirm"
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
          </>
        ) : null}
        {error ? (
          <p className="ent-msg-erro" role="alert">
            {error}
          </p>
        ) : null}
        <EntradaButton disabled={saving || options.isPending} type="submit">
          {saving ? t("Joining…") : t("Accept invitation")}
        </EntradaButton>
      </form>
    </RecoveryShell>
  );
}
