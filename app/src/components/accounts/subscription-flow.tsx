import { IconClipboard, IconLoader2 } from "@tabler/icons-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Input } from "@/components/ui/input";
import {
  type AccountProvider,
  accountName,
  brandName,
} from "@/lib/accounts/catalogue";
import {
  cancelSubscription,
  readSubscription,
  type Scope,
  type StartResult,
  type SubscriptionLogin,
  startSubscription,
  submitSubscriptionCode,
} from "@/lib/accounts/queries";
import { desktopShell } from "@/lib/desktop/shell";
import {
  Actions,
  ExternalLink,
  Notice,
  PendingDot,
  Primary,
  Secondary,
  TextLink,
} from "../first-run/parts";
import {
  extractStateFromUrl,
  looksLikeOAuthCode,
  OAuthCallbackWaiting,
  readClipboardText,
  useOAuthCallbackRelay,
} from "./oauth-callback-flow";
import { usePendingSlow } from "./use-pending-slow";

type Phase =
  | { kind: "starting" }
  | { kind: "waiting"; login: SubscriptionLogin }
  | { kind: "stopped"; why: "expired" | "cancelled" | "failed" | "gone" }
  | { kind: "refused"; why: Exclude<StartResult["kind"], "started"> };

/**
 * Sign in with the plan: choosing it starts the provider's own sign-in at once (CEO, 14/11: no risk
 * step, connecting a plan is only authorizing it). The person opens the provider's page and types the
 * code there; this app never sees a password or a token, only the page, the code and the result.
 */
export function SubscriptionFlow({
  provider,
  scope,
  onAdded,
  onBack,
  defaultName,
  slowAfterMs,
}: {
  provider: AccountProvider;
  scope: Scope;
  onAdded: (label: string) => void;
  onBack: () => void;
  /** The name the new account gets while its owner has not given it one. */
  defaultName: string;
  /** How long before "Still connecting…" appears; tests shorten it, the screen uses 20 s. */
  slowAfterMs?: number;
}) {
  const { t } = useTranslation();
  const name = brandName(provider, t);
  const target = provider.subscriptionProvider ?? provider.vendor;
  const [phase, setPhase] = useState<Phase>({ kind: "starting" });
  const agreeId = useId();
  const [pasted, setPasted] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState(false);
  const slow = usePendingSlow(
    submitting ||
      (phase.kind === "waiting" && phase.login.status === "starting"),
    slowAfterMs,
  );
  /*
   * Whether this login is a browser flow that asks for the pasted code (Claude), as opposed to a
   * device code the person types on the provider's page. It is kept across the poll that follows a
   * submit: the helper reports `starting` while it exchanges the code, and without this the screen
   * fell back to the device-code layout and asked for a code that does not exist.
   */
  const [pastedFlow, setPastedFlow] = useState(false);
  const [callbackFlow, setCallbackFlow] = useState(false);
  const [forceCodeMode, setForceCodeMode] = useState(false);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">(
    "idle",
  );
  const copyTimer = useRef<number | null>(null);
  const login = useRef<string | null>(null);
  const added = useRef(onAdded);
  added.current = onAdded;
  const supportsCallback = target === "openai-codex" && Boolean(desktopShell());

  useEffect(
    () => () => {
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
    },
    [],
  );

  const copyCode = async (code: string) => {
    if (!navigator.clipboard?.writeText) {
      setCopyState("failed");
      return;
    }
    try {
      await navigator.clipboard.writeText(code);
      setCopyState("copied");
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopyState("idle"), 2_000);
    } catch {
      setCopyState("failed");
    }
  };

  const start = useCallback(
    async (modeOverride?: "default" | "callback") => {
      setPhase({ kind: "starting" });
      setPastedFlow(false);
      setCallbackFlow(false);
      const chosenMode =
        modeOverride ??
        (supportsCallback && !forceCodeMode ? "callback" : "default");
      const result = await startSubscription(scope, {
        provider: target,
        label: defaultName,
        ...(chosenMode === "callback" ? { mode: "callback" } : {}),
      });
      if (result.kind !== "started") {
        setPhase({ kind: "refused", why: result.kind });
        return;
      }
      login.current = result.login.id;
      const isCallback =
        result.login.status === "authorize" &&
        Boolean(result.login.callbackPort);
      setCallbackFlow(isCallback);
      setPastedFlow(result.login.status === "authorize" && !isCallback);
      setPhase({ kind: "waiting", login: result.login });
    },
    [scope, target, defaultName, supportsCallback, forceCodeMode],
  );

  const switchToDeviceCode = useCallback(async () => {
    const id = login.current;
    login.current = null;
    setForceCodeMode(true);
    setCallbackFlow(false);
    if (id) await cancelSubscription(scope, id);
    await start("default");
  }, [scope, start]);

  const waitingLogin = phase.kind === "waiting" ? phase.login : null;
  const relay = useOAuthCallbackRelay({
    target: "chatgpt",
    active:
      callbackFlow &&
      Boolean(waitingLogin?.callbackPort) &&
      waitingLogin?.status === "authorize",
    loginId: waitingLogin?.id ?? null,
    port: waitingLogin?.callbackPort ?? null,
    scope,
    expectedState: extractStateFromUrl(waitingLogin?.url),
    onUnavailable: () => {
      void switchToDeviceCode();
    },
  });

  // Choosing the plan is the decision: the sign-in starts as the screen opens, once.
  const started = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once, when the screen opens
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void start();
  }, []);

  const waiting = phase.kind === "waiting";
  useEffect(() => {
    if (!waiting) return;
    const poll = () => {
      if (document.hidden) return;
      const id = login.current;
      if (!id) return;
      void readSubscription(scope, id)
        .then((next) => {
          if (!next) return setPhase({ kind: "stopped", why: "gone" });
          if (next.status === "done") {
            login.current = null;
            added.current(next.account ? accountName(next.account) : name);
          } else if (
            next.status === "pending" ||
            next.status === "starting" ||
            next.status === "authorize"
          ) {
            const isCallback =
              next.status === "authorize" && Boolean(next.callbackPort);
            if (isCallback) setCallbackFlow(true);
            else if (next.status === "authorize") setPastedFlow(true);
            setPhase((current) =>
              current.kind === "waiting"
                ? { kind: "waiting", login: next }
                : current,
            );
          } else {
            setPastedFlow(false);
            setCallbackFlow(false);
            setPhase({ kind: "stopped", why: next.status });
          }
        })
        .catch(() => undefined);
    };
    const timer = window.setInterval(poll, 3000);
    const onVisibility = () => {
      if (!document.hidden) poll();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [waiting, scope, name]);

  const cancel = async () => {
    await relay.stop();
    const id = login.current;
    login.current = null;
    if (id) await cancelSubscription(scope, id);
    onBack();
  };

  if (phase.kind === "starting")
    return (
      <p
        className="flex items-center gap-3 text-base text-muted-foreground"
        role="status"
      >
        <PendingDot />
        {supportsCallback && !forceCodeMode
          ? t("Opening ChatGPT…")
          : t("Getting your code…")}
      </p>
    );
  if (phase.kind === "waiting" && callbackFlow) {
    if (phase.login.status === "starting")
      return (
        <p
          className="flex items-center gap-3 text-base text-muted-foreground"
          role="status"
        >
          <PendingDot />
          {slow ? t("Still connecting…") : t("Confirming with ChatGPT…")}
        </p>
      );
    return (
      <OAuthCallbackWaiting
        actionLabel={t("Authorize in ChatGPT")}
        description={t("Authorize Turno on the ChatGPT page.")}
        onCancel={() => void cancel()}
        onUseCode={() => {
          void relay.stop();
          void switchToDeviceCode();
        }}
        openingLabel={t("Opening ChatGPT…")}
        relayReady={relay.status === "ready"}
        url={relay.status === "ready" ? phase.login.url : null}
      />
    );
  }
  if (
    phase.kind === "waiting" &&
    (pastedFlow || phase.login.status === "authorize")
  ) {
    /*
     * Claude's flow. The page opens with the authorization; the person signs in there and the
     * provider shows a code, which comes back here and goes to the helper, never to storage. The
     * wording is the flow's, not a device code's: there is no code to read out.
     *
     * After the code is sent the helper reports `starting` while it exchanges it: there is nothing
     * more to type, so only the pending line stays.
     */
    const { url } = phase.login;
    const sent = phase.login.status === "starting";
    const submit = async (override?: string) => {
      const id = login.current;
      const value = (override ?? pasted).trim();
      if (!id || !value) return;
      setSubmitting(true);
      setSubmitError(false);
      const accepted = await submitSubscriptionCode(scope, id, value);
      setSubmitting(false);
      if (accepted) setPasted("");
      else setSubmitError(true);
    };
    const pasteFromClipboard = async () => {
      const text = await readClipboardText();
      if (!text) {
        document.getElementById(`${agreeId}-code`)?.focus();
        return;
      }
      setPasted(text);
      setSubmitError(false);
      if (looksLikeOAuthCode(text)) {
        void submit(text);
      }
    };
    if (sent)
      return (
        <p
          className="flex items-center gap-3 text-base text-muted-foreground"
          role="status"
        >
          <PendingDot />
          {slow ? t("Still connecting…") : t("Confirming with Claude…")}
        </p>
      );
    return (
      <>
        <p className="mb-4 max-w-[46ch] text-base text-muted-foreground">
          {t(
            "Open the Claude page, sign in, approve the access, and paste below the code the page shows.",
          )}
        </p>
        <Actions>
          {url ? (
            <ExternalLink href={url}>
              {t("Open the Claude page")} ↗
            </ExternalLink>
          ) : null}
        </Actions>
        <label
          className="mt-5 mb-1.5 block text-sm font-medium"
          htmlFor={`${agreeId}-code`}
        >
          {t("Paste the code that appeared")}
        </label>
        <div className="mb-4 flex max-w-[460px] flex-wrap items-center gap-2">
          <Input
            aria-label={t("Paste the code that appeared")}
            autoComplete="off"
            className="min-w-[180px] flex-1"
            disabled={submitting}
            id={`${agreeId}-code`}
            onChange={(event) => {
              setPasted(event.target.value);
              setSubmitError(false);
            }}
            onPaste={(event) => {
              const text = event.clipboardData.getData("text").trim();
              if (!looksLikeOAuthCode(text)) return;
              event.preventDefault();
              setPasted(text);
              setSubmitError(false);
              void submit(text);
            }}
            value={pasted}
          />
          <Secondary
            disabled={submitting}
            onClick={() => void pasteFromClipboard()}
            type="button"
          >
            <IconClipboard aria-hidden="true" className="size-4" />
            {t("Paste")}
          </Secondary>
          <Primary
            aria-busy={submitting}
            disabled={submitting || pasted.trim().length === 0}
            onClick={() => void submit()}
          >
            {submitting ? (
              <>
                <IconLoader2
                  aria-hidden="true"
                  className="size-4 motion-safe:animate-spin"
                />
                {t("Connecting…")}
              </>
            ) : (
              t("Send code")
            )}
          </Primary>
        </div>
        {submitError ? (
          <p role="alert" className="mb-4 text-sm text-destructive">
            {t(
              "The code wasn't accepted. Generate a new one in Claude and paste it again.",
            )}
          </p>
        ) : null}
        {submitting && slow ? (
          <p className="mb-4 text-sm text-muted-foreground" role="status">
            {t("Still connecting…")}
          </p>
        ) : null}
        <p
          className="mb-5 flex items-center gap-3 text-base text-muted-foreground"
          role="status"
        >
          <PendingDot />
          {t("Waiting for you to approve it in the browser…")}
        </p>
        <Actions>
          <TextLink
            className="disabled:pointer-events-none disabled:opacity-50"
            disabled={submitting}
            onClick={() => void cancel()}
          >
            {t("Cancel")}
          </TextLink>
        </Actions>
      </>
    );
  }
  if (phase.kind === "waiting") {
    const { url, code } = phase.login;
    return (
      <>
        <p className="mb-4 max-w-[46ch] text-base text-muted-foreground">
          {t(
            "Open the official sign-in page, sign in and type this code there.",
          )}
        </p>
        <p
          className="mb-1.5 font-mono text-[38px] leading-none font-semibold tracking-[0.06em]"
          data-testid="subscription-code"
        >
          {code}
        </p>
        <div className="mb-5 flex items-center gap-[18px]">
          <TextLink onClick={() => code && void copyCode(code)}>
            {copyState === "copied"
              ? t("Copied")
              : copyState === "failed"
                ? t("Couldn't copy. Select the code instead.")
                : t("Copy code")}
          </TextLink>
          <span className="sr-only" role="status">
            {copyState === "copied"
              ? t("Copied")
              : copyState === "failed"
                ? t("Couldn't copy. Select the code instead.")
                : ""}
          </span>
          <span className="text-sm text-muted-foreground/80">
            {t("Valid for 15 minutes")}
          </span>
        </div>
        <p
          className="mb-5 flex items-center gap-3 text-base text-muted-foreground"
          role="status"
        >
          <PendingDot />
          {t("Waiting for you to confirm…")}
        </p>
        <Actions>
          {url ? (
            <ExternalLink href={url}>{t("Open the page")} ↗</ExternalLink>
          ) : null}
          <TextLink onClick={() => void cancel()}>{t("Cancel")}</TextLink>
        </Actions>
      </>
    );
  }
  const retry = () => {
    void start();
  };
  const text: Record<string, [string, string]> = {
    expired: [
      t("The code expired."),
      t("It is valid for 15 minutes. Get a new one and try again."),
    ],
    cancelled: [
      t("The sign-in was cancelled."),
      t("Nothing was connected. Try again whenever you like."),
    ],
    failed: [
      t("The sign-in didn't finish."),
      t("Something went wrong on the way. Try again, or use a key."),
    ],
    gone: [
      t("The sign-in was lost."),
      t("It can happen when the server restarts. Start again."),
    ],
    "in-progress": [
      t("There's already a sign-in in progress."),
      t("Finish or cancel it, then try again."),
    ],
    unavailable: [
      t("{{name}} doesn't sign in with a plan here.", { name }),
      t("Use a key instead."),
    ],
    invalid: [t("Check the details."), t("Try again in a moment.")],
    offline: [
      t("I couldn't reach {{name}}.", { name }),
      t("Check your internet connection and try again, or use a key."),
    ],
  };
  const key =
    phase.kind === "stopped" || phase.kind === "refused" ? phase.why : "failed";
  const [title, detail] = text[key] ?? text.failed ?? ["", ""];
  return (
    <>
      <Notice tone="bad">
        <b className="block font-medium">{title}</b>
        {detail}
      </Notice>
      <Actions>
        {key === "unavailable" ? null : (
          <Primary onClick={retry}>{t("Try again")}</Primary>
        )}
        <TextLink onClick={onBack}>{t("Use a key instead")}</TextLink>
      </Actions>
    </>
  );
}
