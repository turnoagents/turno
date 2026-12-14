import {
  IconCheck,
  IconDeviceMobileMessage,
  IconExternalLink,
  IconKey,
  IconLoader2,
  IconLock,
  IconPointer,
  IconShieldCheck,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { ClientError } from "@/lib/client";
import {
  cancelSignInMutationOptions,
  checkSignInMutationOptions,
  confirmSavedLoginMutationOptions,
  finishSignInMutationOptions,
  submitSignInCodeMutationOptions,
  submitSignInMutationOptions,
  takeOverSignInMutationOptions,
} from "@/lib/passwords/mutations";
import {
  FINAL_SIGN_IN,
  type SignInRequest,
  signInRequestQueryOptions,
  signInSite,
} from "@/lib/passwords/queries";
import { queryClient } from "@/query-client";

/**
 * How often an approval waiting on the person's phone is looked at again.
 */
const APPROVAL_CHECK_MS = 5_000;

/** The statuses the login form answers. Any other open status has a step of its own. */
const LOGIN_STEP = ["pending", "filling"];

function approvalKind(request: SignInRequest): "link" | "approve" | "other" {
  const kind = request.challenge?.kind;
  return kind === "link" || kind === "approve" ? kind : "other";
}

/**
 * The private sign-in form (#3341, #3344).
 *
 * Outside the conversation on purpose: what is typed here goes to the server in one request and from
 * there straight into the agent's browser. Never strands the person on an unknown or follow-up step,
 * and shows any refusal once, in one place.
 */
export function SignInForm({
  requestId,
  inDialog = false,
  onOpenBrowser,
}: {
  requestId: string;
  /** Drawn in the chat's sign-in dialog rather than on the page of its own. */
  inDialog?: boolean;
  /** Optional callback to open the agent's browser in place without leaving the chat (#790). */
  onOpenBrowser?: (botId: string) => void;
}) {
  const { t } = useTranslation();
  const request = useQuery({
    ...signInRequestQueryOptions(requestId),
    // Polled so a takeover finishing elsewhere, or the request expiring, shows here.
    refetchInterval: (query) =>
      query.state.data && FINAL_SIGN_IN.includes(query.state.data.status)
        ? false
        : 3_000,
  });
  const submit = useMutation(submitSignInMutationOptions(queryClient));
  const submitCode = useMutation(submitSignInCodeMutationOptions(queryClient));
  const confirmSaved = useMutation(
    confirmSavedLoginMutationOptions(queryClient),
  );
  const takeOver = useMutation(takeOverSignInMutationOptions(queryClient));
  const finish = useMutation(finishSignInMutationOptions(queryClient));
  const cancel = useMutation(cancelSignInMutationOptions(queryClient));
  const check = useMutation(checkSignInMutationOptions(queryClient));
  // Quiet background poll for phone approval so a transient error never disables buttons or shows an alert.
  const lookAgain = useMutation(checkSignInMutationOptions(queryClient));
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [link, setLink] = useState("");
  const [save, setSave] = useState(false);
  const id = useId();

  const approving =
    request.data?.status === "approval_required" &&
    approvalKind(request.data) === "approve";
  const looks = useRef({ lookAgain, check });
  looks.current = { lookAgain, check };
  useEffect(() => {
    if (!approving) return;
    const timer = setInterval(() => {
      const { lookAgain: quiet, check: manual } = looks.current;
      if (quiet.isPending || manual.isPending) return;
      quiet.mutate({ id: requestId });
    }, APPROVAL_CHECK_MS);
    return () => clearInterval(timer);
  }, [approving, requestId]);

  const section = inDialog ? "mt-0" : undefined;

  if (request.isPending) return null;
  if (request.error)
    return (
      <p className="text-destructive text-sm" role="alert">
        {request.error.message}
      </p>
    );
  const data = request.data;
  const answers = [
    submit,
    submitCode,
    confirmSaved,
    takeOver,
    finish,
    cancel,
    check,
  ];
  const pressing = (chosen: (typeof answers)[number]) => {
    for (const answer of answers) {
      if (answer !== chosen && answer.error) answer.reset();
    }
  };
  const busy = answers.some((answer) => answer.isPending);
  const failure =
    check.error ??
    submitCode.error ??
    submit.error ??
    confirmSaved.error ??
    takeOver.error ??
    finish.error ??
    cancel.error;

  if (FINAL_SIGN_IN.includes(data.status))
    return (
      <PageSection
        className={section}
        title={data.status === "signed_in" ? t("Signed in") : t("Closed")}
      >
        <p className="text-muted-foreground text-sm">
          {data.outcome ?? t("This sign-in has ended.")}
        </p>
      </PageSection>
    );

  const site = signInSite(data.origin);
  const stepAlert =
    failure || data.outcome ? (
      <p className="text-destructive text-sm" role="alert">
        {failure ? failure.message : data.outcome}
      </p>
    ) : null;
  const cancelButton = (
    <Button
      size="sm"
      type="button"
      variant="ghost"
      disabled={busy}
      onClick={() => {
        pressing(cancel);
        cancel.mutate(requestId);
      }}
    >
      {t("Cancel")}
    </Button>
  );
  const takeOverButton = (
    <Button
      size="sm"
      type="button"
      variant="outline"
      disabled={busy}
      onClick={() => {
        pressing(takeOver);
        takeOver.mutate(requestId);
      }}
    >
      <IconPointer />
      {t("Take over to finish")}
    </Button>
  );

  if (data.status === "approval_required") {
    const kind = approvalKind(data);
    if (kind === "link")
      return (
        <PageSection
          className={section}
          title={t("Open the link {{site}} emailed you", { site })}
          description={t(
            "{{site}} sent you an email with a sign-in link. It has to open in the agent's browser. Copy the link from the email and paste it here.",
            { site },
          )}
        >
          <form
            className="mt-4 flex flex-col gap-3"
            autoComplete="off"
            onSubmit={(event) => {
              event.preventDefault();
              const value = link.trim();
              if (!value) return;
              pressing(check);
              check.mutate(
                { id: requestId, link: value },
                { onSettled: () => setLink("") },
              );
            }}
          >
            <label
              className="flex flex-col gap-1 text-sm"
              htmlFor={`${id}-link`}
            >
              {t("Sign-in link")}
              <Input
                id={`${id}-link`}
                autoComplete="off"
                inputMode="url"
                name="link"
                type="url"
                required
                autoFocus
                spellCheck={false}
                placeholder={`https://${site}/…`}
                value={link}
                onChange={(event) => setLink(event.target.value)}
              />
            </label>
            {stepAlert}
            <div className="flex flex-wrap justify-end gap-2">
              {cancelButton}
              {takeOverButton}
              <Button size="sm" type="submit" disabled={busy || !link.trim()}>
                <IconExternalLink />
                {check.isPending
                  ? t("Opening…")
                  : t("Open in the agent's browser")}
              </Button>
            </div>
          </form>
        </PageSection>
      );

    if (kind === "approve") {
      const byEmail = data.challenge?.channel === "email";
      return (
        <PageSection
          className={section}
          title={
            byEmail
              ? t("Approve the sign-in from your email")
              : t("Approve the sign-in on your phone")
          }
          description={
            byEmail
              ? t(
                  "{{site}} emailed you a request to approve this sign-in. Approve it, and the agent carries on by itself.",
                  { site },
                )
              : t(
                  "{{site}} sent a request to approve this sign-in. Approve it on your phone, and the agent carries on by itself.",
                  { site },
                )
          }
        >
          <Item className="mt-4" size="sm" variant="muted">
            <ItemMedia variant="icon">
              <IconDeviceMobileMessage />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>{t("Waiting for your approval")}</ItemTitle>
              <ItemDescription>
                {t("Checks every few seconds until you approve.")}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <IconLoader2
                aria-hidden
                className="size-4 text-muted-foreground motion-safe:animate-spin"
              />
            </ItemActions>
          </Item>
          {stepAlert ? <div className="mt-3">{stepAlert}</div> : null}
          <div className="mt-4 flex flex-wrap justify-end gap-2">
            {cancelButton}
            {takeOverButton}
            <Button
              size="sm"
              disabled={busy}
              onClick={() => {
                pressing(check);
                check.mutate({ id: requestId });
              }}
            >
              <IconCheck />
              {check.isPending ? t("Checking…") : t("I've approved it")}
            </Button>
          </div>
        </PageSection>
      );
    }

    return (
      <PageSection
        className={section}
        title={t("Finish the step {{site}} asked for", { site })}
        description={t(
          "{{site}} asked for one more step to finish signing in. Do it, then choose I've done it. Or take over the agent's browser and finish it there.",
          { site },
        )}
      >
        {stepAlert ? <div className="mt-3">{stepAlert}</div> : null}
        <div className="mt-4 flex flex-wrap justify-end gap-2">
          {cancelButton}
          {takeOverButton}
          <Button
            size="sm"
            disabled={busy}
            onClick={() => {
              pressing(check);
              check.mutate({ id: requestId });
            }}
          >
            <IconCheck />
            {check.isPending ? t("Checking…") : t("I've done it")}
          </Button>
        </div>
      </PageSection>
    );
  }

  if (data.status === "code_required") {
    const channel = data.challenge?.channel;
    const title =
      channel === "email"
        ? t("Enter the code {{site}} emailed you", { site })
        : channel === "sms"
          ? t("Enter the code {{site}} texted you", { site })
          : channel === "app"
            ? t("Enter the code from your authenticator app")
            : t("Enter the verification code");
    const description =
      channel === "email"
        ? t(
            "Check your email for the code, then enter it here to finish signing in.",
          )
        : channel === "sms"
          ? t(
              "Check your text messages for the code, then enter it here to finish signing in.",
            )
          : channel === "app"
            ? t(
                "Open your authenticator app and enter the code it shows for {{site}}.",
                { site },
              )
            : t(
                "The site sent a verification code. Enter it to finish signing in.",
              );
    return (
      <PageSection className={section} title={title} description={description}>
        <form
          className="mt-4 flex flex-col gap-3"
          autoComplete="off"
          onSubmit={(event) => {
            event.preventDefault();
            const value = code.trim();
            if (!value) return;
            pressing(submitCode);
            submitCode.mutate(
              { id: requestId, code: value },
              { onSettled: () => setCode("") },
            );
          }}
        >
          <label className="flex flex-col gap-1 text-sm" htmlFor={`${id}-code`}>
            {t("Verification code")}
            <Input
              id={`${id}-code`}
              autoComplete="one-time-code"
              inputMode="numeric"
              name="code"
              required
              autoFocus
              value={code}
              onChange={(event) => setCode(event.target.value)}
            />
          </label>
          {stepAlert}
          <div className="flex flex-wrap justify-end gap-2">
            {cancelButton}
            {takeOverButton}
            <Button size="sm" type="submit" disabled={busy || !code.trim()}>
              <IconShieldCheck />
              {submitCode.isPending ? t("Checking…") : t("Finish signing in")}
            </Button>
          </div>
        </form>
      </PageSection>
    );
  }

  if (data.status === "taken_over") {
    const refused =
      failure && failure.message !== data.outcome ? failure.message : null;
    return (
      <PageSection
        className={section}
        title={t("Sign in by hand")}
        description={t(
          "Open the agent's browser and sign in yourself. Then choose I've signed in and the agent carries on.",
        )}
      >
        <div className="mt-4 flex flex-wrap justify-end gap-2">
          {cancelButton}
          {onOpenBrowser ? (
            <Button
              size="sm"
              type="button"
              variant="outline"
              onClick={() => onOpenBrowser(data.botId)}
            >
              {t("Open the agent's browser")}
            </Button>
          ) : (
            <Button
              size="sm"
              variant="outline"
              render={
                <Link
                  to="/bot"
                  search={{ agent: data.botId, watch: true }}
                  target={inDialog ? "_blank" : undefined}
                  rel={inDialog ? "noopener noreferrer" : undefined}
                />
              }
            >
              {t("Open the agent's browser")}
            </Button>
          )}
          <Button
            size="sm"
            disabled={busy}
            onClick={() => {
              pressing(finish);
              finish.mutate(requestId);
            }}
          >
            {finish.isPending ? t("Finishing…") : t("I've signed in")}
          </Button>
        </div>
        {refused ? (
          <p className="mt-2 text-destructive text-sm" role="alert">
            {refused}
          </p>
        ) : null}
      </PageSection>
    );
  }

  // Any open status this UI doesn't know yet: never strand the person on the password form.
  if (!LOGIN_STEP.includes(data.status))
    return (
      <PageSection
        className={section}
        title={t("Finish signing in to {{site}}", { site })}
        description={t(
          "{{site}} is waiting on one more step. Take over the agent's browser to finish signing in there.",
          { site },
        )}
      >
        {stepAlert ? <div className="mt-3">{stepAlert}</div> : null}
        <div className="mt-4 flex flex-wrap justify-end gap-2">
          {cancelButton}
          {takeOverButton}
        </div>
      </PageSection>
    );

  // Said once, in one place, beside the buttons the person just pressed (#3344).
  const fromServer = failure instanceof ClientError;
  const outcome =
    data.outcome &&
    (!failure ||
      (!fromServer && failure.message.trim() !== data.outcome.trim()))
      ? data.outcome
      : null;

  return (
    <>
      {data.savedLogins.length > 0 ? (
        <PageSection
          className={section}
          title={t("Use a saved login")}
          description={t("Pick one to use it for this sign-in to {{origin}}.", {
            origin: data.origin,
          })}
        >
          <PageRows>
            {data.savedLogins.map((login, index) => (
              <div key={login.id}>
                {index > 0 ? <Separator /> : null}
                <Item size="sm">
                  <ItemMedia variant="icon">
                    <IconKey />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle>{login.username}</ItemTitle>
                    <ItemDescription>{data.origin}</ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <Button
                      size="sm"
                      disabled={busy}
                      onClick={() => {
                        pressing(confirmSaved);
                        confirmSaved.mutate({
                          id: requestId,
                          loginId: login.id,
                        });
                      }}
                    >
                      {t("Confirm and sign in")}
                    </Button>
                  </ItemActions>
                </Item>
              </div>
            ))}
          </PageRows>
        </PageSection>
      ) : null}
      <PageSection
        className={section}
        title={t("Enter your login")}
        description={t(
          "This goes straight into the agent's browser. The agent only learns whether it worked.",
        )}
      >
        <form
          className="mt-4 flex flex-col gap-3"
          autoComplete="off"
          onSubmit={(event) => {
            event.preventDefault();
            if (!password) return;
            pressing(submit);
            submit.mutate(
              {
                id: requestId,
                input: {
                  ...(username ? { username } : {}),
                  password,
                  save,
                },
              },
              {
                onSettled: () => setPassword(""),
              },
            );
          }}
        >
          <label
            className="flex flex-col gap-1 text-sm"
            htmlFor={`${id}-username`}
          >
            {t("Username or email")}
            <Input
              id={`${id}-username`}
              autoComplete="username"
              name="username"
              value={username}
              onChange={(event) => setUsername(event.target.value)}
            />
          </label>
          <label
            className="flex flex-col gap-1 text-sm"
            htmlFor={`${id}-password`}
          >
            {t("Password")}
            <Input
              id={`${id}-password`}
              autoComplete="current-password"
              name="password"
              type="password"
              required
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          </label>
          {data.passwordManager ? (
            <label
              className="flex items-center gap-2 text-sm"
              htmlFor={`${id}-save`}
            >
              <Checkbox
                id={`${id}-save`}
                checked={save}
                onCheckedChange={(checked) => setSave(checked === true)}
              />
              {t("Save to Passwords")}
            </label>
          ) : null}
          {outcome ? (
            <p className="text-destructive text-sm" role="alert">
              {outcome}
            </p>
          ) : null}
          {failure ? (
            <p className="text-destructive text-sm" role="alert">
              {failure.message}
            </p>
          ) : null}
          <div className="flex flex-wrap justify-end gap-2">
            {cancelButton}
            <Button
              size="sm"
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => {
                pressing(takeOver);
                takeOver.mutate(requestId);
              }}
            >
              <IconPointer />
              {t("Take over")}
            </Button>
            <Button size="sm" type="submit" disabled={busy || !password}>
              <IconLock />
              {submit.isPending ? t("Signing in…") : t("Sign in")}
            </Button>
          </div>
        </form>
      </PageSection>
    </>
  );
}
