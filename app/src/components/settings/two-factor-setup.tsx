/**
 * The account's two-step verification, from Iris's design (28/11, #476).
 *
 * ONE COMPONENT, ONE RECIPIENT: the Settings dialog. The invitation step was removed on 28/11 when
 * the CEO made the factor optional for the phone — the phone's second factor is the approval on the
 * computer. This component is only the account's own protection, and it is the same body the design
 * package drew: proof, authenticator, recovery codes.
 *
 * WHAT IT OWNS. The order of the calls and the one rule that cannot be relaxed: `enroll` is called
 * once per screen. Every call replaces the secret, so a second call would invalidate a QR somebody
 * is already scanning (React StrictMode, a remount, a focus change). The key shown is the `secret`
 * parameter of `otpauthUrl`, which is the base32 the authenticator expects.
 *
 * CHANGING A FACTOR THAT ALREADY EXISTS asks for the password and one unused recovery code, and the
 * code is spent on the way in. This is the temporary way back while the computer confirmation of
 * #425 etapa 2 does not exist; a session alone can never replace an existing factor.
 */
import { QRCodeSVG } from "qrcode.react";
import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Aviso } from "@/components/ui/aviso";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";

type Method = "password" | "email_code";
type Mode = "activate" | "replace";

type Step =
  | { at: "loading" }
  | { at: "manage" }
  | { at: "proof"; method: Method; mode: Mode }
  | { at: "scan"; otpauthUrl: string; mode: Mode }
  | { at: "codes"; codes: string[] }
  | { at: "done" };

type Refusal = {
  code?: string;
  method?: Method;
  retryAt?: string;
};

type Status = {
  enabled: boolean;
  recoveryCodesRemaining: number;
};

async function call(path: string, body?: unknown) {
  const response = await fetch(`/api/account${path}`, {
    method: body === undefined ? "GET" : "POST",
    credentials: "include",
    headers:
      body === undefined
        ? { accept: "application/json" }
        : {
            "content-type": "application/json",
          },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const json = await response.json().catch(() => ({}));
  if (!response.ok) throw json as Refusal;
  return json as Record<string, unknown>;
}

/** How the server's codes read to a person; unknown ones stay generic. */
const MESSAGE_KEYS: Record<string, string> = {
  invalid_password: "That password isn’t correct.",
  invalid_email_code: "That code is invalid or expired. Ask for a new one.",
  email_code_too_many: "Too many tries. Ask for a new code.",
  code_replayed: "That code was already used. Wait for the next one.",
  not_pending: "Something changed. Start again.",
  factor_unreadable: "Something changed. Start again.",
  invalid_code:
    "Wrong code. Wait for the next one and check your device’s clock.",
};

function minutesUntil(iso: string | undefined): number {
  if (!iso) return 15;
  const left = Date.parse(iso) - Date.now();
  return Math.max(1, Math.ceil(left / 60_000));
}

export function TwoFactorSetup({
  onDone,
  onLockedChange,
}: {
  onDone: () => void;
  /** The container hides its close/cancel from the recovery-codes step onwards. */
  onLockedChange?: (locked: boolean) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [step, setStep] = useState<Step>({ at: "loading" });
  const [value, setValue] = useState("");
  const [recoveryCode, setRecoveryCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [lockedUntil, setLockedUntil] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [resendingEmail, setResendingEmail] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copiedCodes, setCopiedCodes] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const started = useRef(false);

  const go = (next: Step) => {
    setValue("");
    setError(null);
    setErrorCode(null);
    setCopyError(null);
    setStep(next);
    onLockedChange?.(next.at === "codes" || next.at === "done");
  };

  const fail = (refusal: Refusal) => {
    if (refusal.code === "account_locked") {
      setLockedUntil(refusal.retryAt ?? null);
      return;
    }
    if (refusal.code === "reauth_required" && refusal.method) {
      void beginProof(refusal.method, "activate");
      return;
    }
    setErrorCode(refusal.code ?? null);
    setError(
      MESSAGE_KEYS[refusal.code ?? ""] ??
        "Couldn’t turn it on right now. Try again.",
    );
  };

  /** Starts the enrollment and asks for the proof the server names. Never called twice. */
  const beginEnroll = async (mode: Mode) => {
    try {
      const out = (await call("/2fa/enroll", {})) as {
        otpauthUrl?: unknown;
      };
      if (typeof out.otpauthUrl !== "string") throw { code: "unavailable" };
      go({ at: "scan", otpauthUrl: out.otpauthUrl, mode });
    } catch (caught) {
      const refusal = caught as Refusal;
      if (refusal.code === "reauth_required" && refusal.method) {
        void beginProof(refusal.method, mode);
        return;
      }
      if (refusal.code === "already_enabled") {
        go({ at: "manage" });
        return;
      }
      fail(refusal);
    }
  };

  const sendEmailCode = async (mode: Mode) => {
    setResendingEmail(true);
    try {
      await call("/2fa/email-code", {
        purpose: mode === "replace" ? "re_enroll" : "enroll_2fa",
      });
      setError(null);
      setErrorCode(null);
      return true;
    } catch (caught) {
      const refusal = caught as Refusal;
      setErrorCode(refusal.code ?? "email_code_failed");
      setError(
        MESSAGE_KEYS[refusal.code ?? ""] ??
          "Couldn't send the email code. Try again.",
      );
      return false;
    } finally {
      setResendingEmail(false);
    }
  };

  const beginProof = async (method: Method, mode: Mode) => {
    setRecoveryCode("");
    go({ at: "proof", method, mode });
    if (method === "email_code") {
      await sendEmailCode(mode);
    }
  };

  const load = async () => {
    setError(null);
    setErrorCode(null);
    try {
      const read = (await call("/2fa")) as unknown as Status;
      setStatus(read);
      if (read.enabled) {
        go({ at: "manage" });
        return;
      }
      go({ at: "loading" });
      await beginEnroll("activate");
    } catch (caught) {
      fail(caught as Refusal);
    }
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: the boot runs once; the helpers are local setters, not inputs.
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void load();
  }, []);

  async function submitProof(submission: React.FormEvent) {
    submission.preventDefault();
    if (step.at !== "proof" || busy) return;
    setBusy(true);
    setError(null);
    try {
      if (step.mode === "replace") {
        const out = (await call("/2fa/recovery/re-enroll", {
          ...(step.method === "password"
            ? { password: value }
            : { emailCode: value }),
          recoveryCode,
        })) as { otpauthUrl?: unknown };
        if (typeof out.otpauthUrl !== "string") throw { code: "unavailable" };
        go({ at: "scan", otpauthUrl: out.otpauthUrl, mode: "replace" });
      } else {
        const out = (await call("/2fa/enroll", {
          ...(step.method === "password"
            ? { password: value }
            : { emailCode: value }),
        })) as { otpauthUrl?: unknown };
        if (typeof out.otpauthUrl !== "string") throw { code: "unavailable" };
        go({ at: "scan", otpauthUrl: out.otpauthUrl, mode: "activate" });
      }
    } catch (caught) {
      const refusal = caught as Refusal;
      if (refusal.code === "already_enabled") {
        go({ at: "manage" });
      } else if (refusal.code === "reauth_required" && refusal.method) {
        await beginProof(refusal.method, step.mode);
      } else {
        fail(refusal);
      }
    } finally {
      setBusy(false);
    }
  }

  async function verify() {
    setBusy(true);
    setError(null);
    setLockedUntil(null);
    try {
      const out = (await call("/2fa/verify", {
        code: value.replace(/\s/g, ""),
      })) as { recoveryCodes?: unknown };
      const codes = Array.isArray(out.recoveryCodes)
        ? out.recoveryCodes.filter(
            (code): code is string => typeof code === "string",
          )
        : [];
      go({ at: "codes", codes });
    } catch (caught) {
      fail(caught as Refusal);
    } finally {
      setBusy(false);
    }
  }

  // The factor is on and the codes only exist now: the container must not close behind them.
  useEffect(() => {
    if (step.at !== "codes") return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [step.at]);

  if (step.at === "loading")
    return error ? (
      <div className="flex flex-col items-center gap-3 py-6 text-center">
        <p className="text-sm text-destructive" role="alert">
          {t(error)}
        </p>
        <Button
          onClick={() => void load()}
          size="sm"
          type="button"
          variant="outline"
        >
          {t("Try again")}
        </Button>
      </div>
    ) : (
      <p
        className="py-6 text-center text-sm text-muted-foreground"
        role="status"
      >
        {t("Loading…")}
      </p>
    );

  if (step.at === "manage")
    return (
      <div className="flex flex-col items-center gap-4 py-2 text-center">
        <h2 className="text-[22px]/7 font-semibold">
          {t("Two-step verification is on")}
        </h2>
        <p className="text-sm/[22px] text-muted-foreground">
          {status && status.recoveryCodesRemaining > 0
            ? t("{{count}} recovery codes are still unused.", {
                count: status.recoveryCodesRemaining,
              })
            : t("Your account is protected by the authenticator app.")}
        </p>
        <div className="flex w-full flex-col gap-2">
          <Button
            onClick={() => {
              setError(null);
              go({ at: "proof", method: "password", mode: "replace" });
            }}
            size="xl"
          >
            {t("Replace authenticator")}
          </Button>
          <Button onClick={onDone} size="xl" variant="outline">
            {t("Back")}
          </Button>
        </div>
      </div>
    );

  if (step.at === "proof") {
    const mail = step.method === "email_code";
    const replace = step.mode === "replace";
    return (
      <form className="flex flex-col gap-4" onSubmit={submitProof}>
        <header className="space-y-1">
          <p className="text-xs text-muted-foreground">{t("Step 1 of 3")}</p>
          <h2 className="text-[22px]/7 font-semibold">
            {mail
              ? t("Confirm your email")
              : replace
                ? t("Replace your authenticator")
                : t("Confirm it’s you")}
          </h2>
          {mail ? (
            <p className="text-sm/[22px] text-muted-foreground">
              {t("We sent a code to your email. It’s valid for 10 minutes.")}
            </p>
          ) : (
            <p className="text-sm/[22px] text-muted-foreground">
              {replace
                ? t(
                    "Enter your password and one unused recovery code. The code is used up when the new authenticator is set up.",
                  )
                : t(
                    "Before turning on two-step verification, enter your password.",
                  )}
            </p>
          )}
        </header>
        <label
          className="space-y-1.5 text-xs font-medium"
          htmlFor={`${id}-proof`}
        >
          {mail ? t("Email code") : t("Password")}
        </label>
        <Input
          autoComplete={mail ? "one-time-code" : "current-password"}
          id={`${id}-proof`}
          inputMode={mail ? "numeric" : undefined}
          onChange={(event) => setValue(event.target.value)}
          size="xl"
          type={mail ? "text" : "password"}
          value={value}
        />
        {replace ? (
          <>
            <label
              className="space-y-1.5 text-xs font-medium"
              htmlFor={`${id}-recovery`}
            >
              {t("Recovery code")}
            </label>
            <Input
              autoComplete="off"
              id={`${id}-recovery`}
              onChange={(event) => setRecoveryCode(event.target.value)}
              placeholder="abcde-fghij"
              size="xl"
              type="text"
              value={recoveryCode}
            />
          </>
        ) : null}
        {error ? <Aviso>{t(error)}</Aviso> : null}
        <Button disabled={busy || resendingEmail} size="xl" type="submit">
          {busy ? t("Continuing…") : t("Continue")}
        </Button>
        {mail ? (
          <Button
            disabled={busy || resendingEmail}
            onClick={() => void sendEmailCode(step.mode)}
            size="sm"
            type="button"
            variant="ghost"
          >
            {resendingEmail ? t("Sending…") : t("Send new code")}
          </Button>
        ) : null}
      </form>
    );
  }

  if (step.at === "scan") {
    const key = new URL(step.otpauthUrl).searchParams.get("secret") ?? "";
    const touch = key.match(/.{1,4}/g)?.join(" ") ?? key;
    return (
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void verify();
        }}
      >
        <header className="space-y-1">
          <p className="text-xs text-muted-foreground">{t("Step 2 of 3")}</p>
          <h2 className="text-[22px]/7 font-semibold">
            {t("Turn on two-step verification")}
          </h2>
          <p className="text-sm/[22px] text-muted-foreground">
            {t(
              "Add Turno to an authenticator app, such as Google Authenticator, Microsoft Authenticator or 1Password.",
            )}
          </p>
        </header>
        <Button
          className="min-[900px]:hidden"
          render={<a href={step.otpauthUrl} />}
          size="xl"
          variant="outline"
        >
          {t("Open in authenticator app")}
        </Button>
        <div className="@container flex flex-col gap-3">
          <div className="flex flex-col items-center gap-3 @min-[480px]:flex-row @min-[480px]:items-start">
            <div className="order-2 shrink-0 rounded-xl border bg-white p-3 @min-[480px]:order-1">
              <QRCodeSVG size={168} value={step.otpauthUrl} />
            </div>
            <div className="order-1 w-full space-y-2 rounded-xl border bg-muted/40 p-3 @min-[480px]:order-2">
              <p className="text-xs font-medium text-muted-foreground">
                {t("Or type the key")}
              </p>
              <p className="break-words font-mono text-sm">{touch}</p>
              <Button
                onClick={() => {
                  setCopyError(null);
                  if (!navigator.clipboard?.writeText) {
                    setCopyError(t("Couldn't copy. Copy it manually."));
                    return;
                  }
                  void navigator.clipboard
                    .writeText(key)
                    .then(() => {
                      setCopied(true);
                      window.setTimeout(() => setCopied(false), 1_500);
                    })
                    .catch(() => {
                      setCopyError(t("Couldn't copy. Copy it manually."));
                    });
                }}
                size="sm"
                type="button"
                variant="outline"
              >
                {copied ? t("Copied") : t("Copy key")}
              </Button>
              {copyError ? (
                <p className="text-xs text-destructive" role="alert">
                  {copyError}
                </p>
              ) : null}
            </div>
          </div>
        </div>
        {lockedUntil ? (
          <Aviso>
            {t("Too many wrong codes. Try again in {{minutes}} min.", {
              minutes: minutesUntil(lockedUntil),
            })}
          </Aviso>
        ) : null}
        <label
          className="space-y-1.5 text-xs font-medium"
          htmlFor={`${id}-code`}
        >
          {t("6-digit code")}
        </label>
        <Input
          aria-invalid={errorCode === "invalid_code"}
          autoComplete="one-time-code"
          id={`${id}-code`}
          inputMode="numeric"
          maxLength={7}
          onChange={(event) => setValue(event.target.value)}
          placeholder="000 000"
          size="xl"
          value={value}
        />
        {error && !lockedUntil ? <Aviso>{t(error)}</Aviso> : null}
        <Button
          disabled={
            busy ||
            Boolean(lockedUntil) ||
            value.replace(/\D/g, "").length !== 6
          }
          size="xl"
          type="submit"
        >
          {busy ? t("Turning on…") : t("Turn on")}
        </Button>
      </form>
    );
  }

  if (step.at === "codes") {
    const text = step.codes.join("\n");
    const download = () => {
      const url = URL.createObjectURL(
        new Blob([`${text}\n`], { type: "text/plain" }),
      );
      const link = document.createElement("a");
      link.href = url;
      link.download = "turno-recovery-codes.txt";
      link.click();
      URL.revokeObjectURL(url);
    };
    return (
      <div className="flex flex-col gap-4">
        <header className="space-y-1">
          <p className="text-xs text-muted-foreground">{t("Step 3 of 3")}</p>
          <h2 className="text-[22px]/7 font-semibold">
            {t("Save your recovery codes")}
          </h2>
          <p className="text-sm/[22px] text-muted-foreground">
            {t(
              "They are shown only now, and each works once. If you lose the authenticator app, they let you set it up again with your password.",
            )}
          </p>
        </header>
        <ol className="grid grid-flow-col grid-rows-5 gap-2 rounded-xl border bg-muted/40 p-4 text-center font-mono text-sm">
          {step.codes.map((code) => (
            <li key={code}>{code}</li>
          ))}
        </ol>
        <div className="grid grid-cols-2 gap-2">
          <Button
            onClick={() => {
              setCopyError(null);
              if (!navigator.clipboard?.writeText) {
                setCopyError(t("Couldn't copy. Copy it manually."));
                return;
              }
              void navigator.clipboard
                .writeText(text)
                .then(() => {
                  setCopiedCodes(true);
                  window.setTimeout(() => setCopiedCodes(false), 1_500);
                })
                .catch(() => {
                  setCopyError(t("Couldn't copy. Copy it manually."));
                });
            }}
            size="xl"
            type="button"
            variant="outline"
          >
            {copiedCodes ? t("Copied") : t("Copy")}
          </Button>
          <Button onClick={download} size="xl" type="button" variant="outline">
            {t("Download")}
          </Button>
        </div>
        {copyError ? (
          <p className="text-xs text-destructive" role="alert">
            {copyError}
          </p>
        ) : null}
        <div className="flex min-h-11 items-center gap-2 text-sm">
          <Checkbox
            checked={saved}
            id={`${id}-saved`}
            onCheckedChange={(checked) => setSaved(checked === true)}
          />
          <label htmlFor={`${id}-saved`}>
            {t("I saved the codes somewhere safe")}
          </label>
        </div>
        <Button disabled={!saved} onClick={() => go({ at: "done" })} size="xl">
          {t("Finish")}
        </Button>
      </div>
    );
  }

  return (
    <div className="flex flex-col items-center gap-4 py-4 text-center">
      <h2 className="text-[22px]/7 font-semibold">
        {t("Two-step verification is on")}
      </h2>
      <p className="text-sm/[22px] text-muted-foreground">
        {t("Your account is protected by the authenticator app.")}
      </p>
      <Button onClick={onDone} size="xl">
        {t("Back")}
      </Button>
    </div>
  );
}
