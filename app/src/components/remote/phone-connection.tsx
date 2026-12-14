/**
 * The phone, before it has a conversation: which computer, and whether that computer let it in.
 *
 * Five screens, and each one says one thing (Iris, 27/11):
 *
 * - **choose**: the person's computers, from the account. One is a button, not a menu.
 * - **waiting**: the request is on the computer and a person has to press Allow. The countdown is
 *   the computer's window; when it runs out the screen says so rather than spinning.
 * - **refused / expired**: the request ended, and the way back is a new request — never a retry of
 *   the same one.
 * - **identity-changed**: the computer's key is not the one this phone saw first. That is the one
 *   sentence this phone must not soften: it is either a reinstall or a substitution, and only the
 *   person can decide.
 *
 * Nothing here invents a device or a computer: an empty list is drawn as an empty list.
 */
import {
  IconAlertTriangle,
  IconClock,
  IconDeviceLaptop,
  IconDeviceMobile,
  IconInfoCircle,
  IconLoader2,
  IconMoodSad,
  IconShieldExclamation,
} from "@tabler/icons-react";
import * as React from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import type { Computer } from "@/lib/remote/trust";

/**
 * The computer's window in minutes, rounded up, as Iris corrected it (#302): "9:00" reads like a
 * clock time; "10 min" is the duration a person is actually waiting. Below a minute, less than one.
 */
export function countdown(ms: number): number {
  return Math.ceil(Math.max(0, ms) / 60_000);
}

/**
 * The computer's ten minutes, counting.
 *
 * It has to move: a number that is right when the screen opens and wrong a minute later is worse
 * than no number, because the person waits on it. The tick stops at zero instead of going negative.
 */
function Expiry({ expiresAt }: { expiresAt: number }) {
  const { t } = useTranslation();
  const [left, setLeft] = React.useState(() =>
    Math.max(0, expiresAt - Date.now()),
  );
  React.useEffect(() => {
    if (left <= 0) return;
    const timer = setInterval(() => {
      const next = Math.max(0, expiresAt - Date.now());
      setLeft(next);
    }, 1_000);
    return () => clearInterval(timer);
  }, [expiresAt, left]);
  return (
    <p className="flex items-center justify-center gap-1.5 text-[13px] text-muted-foreground">
      <IconClock aria-hidden className="size-4" />
      {left === 0
        ? t("The request expired")
        : countdown(left) === 0
          ? t("The request expires in less than 1 min")
          : t("The request expires in {{minutes}} min", {
              minutes: countdown(left),
            })}
    </p>
  );
}

export type PhoneScreen =
  /** The boot itself: reading the account's computers, or opening the channel. */
  | { kind: "connecting" }
  | { kind: "choose"; computers: Computer[] }
  | { kind: "waiting"; deviceName: string; expiresAt?: number }
  | { kind: "refused"; reason?: string }
  | { kind: "expired" }
  | { kind: "identity-changed" }
  /** The account has not turned the second factor on, which remote access requires (#476). */
  /** The channel failed for a reason that is not a refusal: no network, no peer, a closed socket. */
  | { kind: "error"; reason?: string }
  /** Proved and authenticated: the app is about to replace this page. */
  | { kind: "connected" };

export function PhoneConnectionScreen({
  screen,
  onPick,
  onCancel,
  onAskAgain,
  onForget,
}: {
  screen: PhoneScreen;
  onPick?: (computer: Computer) => void;
  onCancel?: () => void;
  /** A new request, after a refusal or an expiry. */
  onAskAgain?: () => void;
  /** Forget the key this phone knew, after the computer changed identity. */
  onForget?: () => void;
}) {
  const { t } = useTranslation();

  if (screen.kind === "choose") {
    return (
      <Frame title={t("Access to the computer")}>
        <h1 className="text-center text-[22px] leading-7 font-semibold text-foreground">
          {t("Which computer?")}
        </h1>
        <p className="text-center text-[14px] leading-5 text-muted-foreground">
          {t("These are the computers on your account.")}
        </p>
        {screen.computers.length === 0 ? (
          <p className="rounded-xl border border-border bg-card px-4 py-3 text-center text-[13px] text-muted-foreground">
            {t("No computer on this account yet. Install Turno on it first.")}
          </p>
        ) : (
          <ul className="flex flex-col gap-2">
            {screen.computers.map((computer) => (
              <li key={computer.computerId}>
                <button
                  type="button"
                  onClick={() => onPick?.(computer)}
                  className="flex w-full items-center gap-3 rounded-xl border border-border bg-card px-4 py-3 text-left"
                >
                  <IconDeviceLaptop
                    aria-hidden
                    className="size-4 text-muted-foreground"
                  />
                  <span className="text-[14px] font-medium text-foreground">
                    {computer.name ?? computer.computerId}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <Button variant="secondary" className="h-11 w-full" onClick={onCancel}>
          {t("Cancel")}
        </Button>
      </Frame>
    );
  }

  if (screen.kind === "connected") {
    return (
      <Frame title={t("Access to the computer")}>
        <span className="mx-auto grid size-16 place-items-center rounded-full bg-muted">
          <IconLoader2
            aria-hidden
            className="size-6 animate-spin text-muted-foreground"
          />
        </span>
        <h1 className="text-center text-[22px] leading-7 font-semibold text-foreground">
          {t("Opening Turno")}
        </h1>
        <p className="text-center text-[14px] leading-5 text-muted-foreground">
          {t("The computer let this phone in.")}
        </p>
      </Frame>
    );
  }

  if (screen.kind === "connecting") {
    return (
      <Frame title={t("Access to the computer")}>
        <span className="mx-auto grid size-16 place-items-center rounded-full bg-muted">
          <IconLoader2
            aria-hidden
            className="size-6 animate-spin text-muted-foreground"
          />
        </span>
        <h1 className="text-center text-[22px] leading-7 font-semibold text-foreground">
          {t("Connecting to your computer")}
        </h1>
        <p className="text-center text-[14px] leading-5 text-muted-foreground">
          {t("This can take a few seconds.")}
        </p>
      </Frame>
    );
  }

  if (screen.kind === "error") {
    return (
      <Frame title={t("Access to the computer")}>
        <span className="mx-auto grid size-16 place-items-center rounded-full bg-muted">
          <IconAlertTriangle
            aria-hidden
            className="size-6 text-muted-foreground"
          />
        </span>
        <h1 className="text-center text-[22px] leading-7 font-semibold text-foreground">
          {t("The computer did not answer")}
        </h1>
        <p className="text-center text-[14px] leading-5 text-muted-foreground">
          {screen.reason
            ? screen.reason
            : t(
                "Check that your computer is on and connected to the internet.",
              )}
        </p>
        <div className="mt-auto flex flex-col gap-2">
          <Button className="h-11 w-full" onClick={onAskAgain}>
            {t("Try again")}
          </Button>
          <Button
            variant="secondary"
            className="h-11 w-full"
            onClick={onCancel}
          >
            {t("Cancel")}
          </Button>
        </div>
      </Frame>
    );
  }

  if (screen.kind === "waiting") {
    return (
      <Frame title={t("Access to the computer")}>
        <span className="mx-auto grid size-16 place-items-center rounded-full bg-muted">
          <IconDeviceMobile
            aria-hidden
            className="size-6 text-muted-foreground"
          />
        </span>
        <h1 className="text-center text-[22px] leading-7 font-semibold text-foreground">
          {t("Waiting for approval on your computer")}
        </h1>
        <p className="text-center text-[14px] leading-5 text-muted-foreground">
          {t(
            "We asked the computer for permission. Open Turno there and tap Allow.",
          )}
        </p>
        {screen.expiresAt ? <Expiry expiresAt={screen.expiresAt} /> : null}
        <div className="rounded-xl border border-border bg-card px-4 py-3">
          <p className="text-[12px] text-muted-foreground">
            {t("This device")}
          </p>
          <p className="text-[14px] font-medium text-foreground">
            {screen.deviceName}
          </p>
        </div>
        <p className="flex items-start gap-1.5 text-[13px] leading-5 text-muted-foreground">
          <IconInfoCircle aria-hidden className="mt-0.5 size-4 shrink-0" />
          {t("Only the computer can approve this request.")}
        </p>
        <Button
          variant="secondary"
          className="mt-auto h-11 w-full"
          onClick={onCancel}
        >
          {t("Cancel")}
        </Button>
      </Frame>
    );
  }

  const copy =
    screen.kind === "refused"
      ? {
          icon: (
            <IconMoodSad aria-hidden className="size-6 text-muted-foreground" />
          ),
          title: t("The computer did not let this phone in"),
          body:
            screen.reason === "revoked"
              ? t(
                  "This phone was removed from the computer. Ask for access again.",
                )
              : screen.reason === "replaced"
                ? t(
                    "Another phone took this place. Ask for access again if it was not you.",
                  )
                : t(
                    "Nothing changed. You can ask again when you are near the computer.",
                  ),
        }
      : screen.kind === "expired"
        ? {
            icon: (
              <IconClock aria-hidden className="size-6 text-muted-foreground" />
            ),
            title: t("The request expired"),
            body: t(
              "Nobody answered on the computer in ten minutes. Ask again.",
            ),
          }
        : {
            icon: (
              <IconShieldExclamation
                aria-hidden
                className="size-6 text-muted-foreground"
              />
            ),
            title: t("This computer changed identity"),
            body: t(
              "The key it presents is not the one this phone saw the first time. If you reinstalled Turno on it, forget the old key and connect again. If you did not, do not continue.",
            ),
          };

  return (
    <Frame title={t("Access to the computer")}>
      <span className="mx-auto grid size-16 place-items-center rounded-full bg-muted">
        {copy.icon}
      </span>
      <h1 className="text-center text-[22px] leading-7 font-semibold text-foreground">
        {copy.title}
      </h1>
      <p className="text-center text-[14px] leading-5 text-muted-foreground">
        {copy.body}
      </p>
      <div className="mt-auto flex flex-col gap-2">
        {screen.kind === "identity-changed" ? (
          <Button className="h-11 w-full" onClick={onForget}>
            {t("Forget this computer and connect again")}
          </Button>
        ) : (
          <Button className="h-11 w-full" onClick={onAskAgain}>
            {t("Ask for access again")}
          </Button>
        )}
        <Button variant="secondary" className="h-11 w-full" onClick={onCancel}>
          {t("Cancel")}
        </Button>
      </div>
    </Frame>
  );
}

function Frame({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-h-dvh flex-col bg-background">
      <header className="flex h-12 items-center justify-center border-b border-border">
        <span className="text-[14px] font-medium text-foreground">{title}</span>
      </header>
      <div className="mx-auto flex w-full max-w-[390px] flex-1 flex-col gap-4 px-4 py-6">
        {children}
      </div>
    </div>
  );
}
