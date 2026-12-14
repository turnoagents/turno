/**
 * Short mobile onboarding for a person who signed in on their phone before pairing a computer (#842).
 *
 * Instead of hitting a dead-end "No computer on this account yet" wall, the person walks through a
 * brief 3–4 screen story (~30s):
 *   1. Team: what Turno does (`TeamClockScene`).
 *   2. Privacy: why the engine lives on their own computer (privacy & local control, not a limitation).
 *   3. Keep Turno on the Home Screen (skipped when already running as an installed PWA).
 *   4. Activate on your computer: Turno waving (`TurnoWave`), 1-tap share (`navigator.share`),
 *      prefilled email (`mailto:`), copy link (`https://turnoagents.com/baixar`), and live unlock.
 */
import {
  IconArrowLeft,
  IconCheck,
  IconCopy,
  IconDeviceLaptop,
  IconFolder,
  IconHandStop,
  IconLock,
  IconMail,
  IconRefresh,
  IconShare2,
} from "@tabler/icons-react";
import { useReducedMotion } from "motion/react";
import * as React from "react";
import { useTranslation } from "react-i18next";
import { TeamClockScene } from "@/components/first-run/tour/scenes";
import { TurnoWave } from "@/components/first-run/tour/turno-wave";
import {
  AndroidInstallSteps,
  IosInstallSteps,
} from "@/components/layout/install-steps";
import { Button, buttonVariants } from "@/components/ui/button";
import { deviceHere } from "@/lib/device";

export const TURNO_DOWNLOAD_URL = "https://turnoagents.com/baixar";

export type MobileOnboardingStep = "team" | "privacy" | "install" | "activate";

function isStandalonePwa(): boolean {
  if (typeof window === "undefined") return false;
  const nav = window.navigator as Navigator & { standalone?: boolean };
  return (
    nav.standalone === true ||
    window.matchMedia?.("(display-mode: standalone)").matches === true
  );
}

export function buildMobileOnboardingSteps(
  standalone: boolean,
): MobileOnboardingStep[] {
  return standalone
    ? ["team", "privacy", "activate"]
    : ["team", "privacy", "install", "activate"];
}

function StepPill({
  icon,
  children,
}: {
  icon?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <span className="mb-3 inline-flex items-center gap-1.5 rounded-full border border-border/80 bg-card/85 px-3 py-1 text-[11px] font-medium tracking-wide text-muted-foreground shadow-2xs">
      {icon}
      {children}
    </span>
  );
}

export function PhoneNoComputerOnboarding({
  email,
  onCheckAgain,
  onSignOut,
  initialStep,
  forceShowInstallStep,
  platformOverride,
}: {
  email: string;
  onCheckAgain: () => void;
  onSignOut?: () => void;
  /** Optional starting step for previews and tests. */
  initialStep?: MobileOnboardingStep;
  /** Override standalone detection for previews and tests. */
  forceShowInstallStep?: boolean;
  /** Override mobile platform for previews and tests. */
  platformOverride?: "ios" | "android";
}) {
  const { t } = useTranslation();
  const reduced = useReducedMotion() === true;
  const detected = deviceHere();
  const standalone =
    forceShowInstallStep !== undefined
      ? !forceShowInstallStep
      : detected.install === "installed" || isStandalonePwa();
  const steps = React.useMemo(
    () => buildMobileOnboardingSteps(standalone),
    [standalone],
  );
  const [index, setIndex] = React.useState(() => {
    if (!initialStep) return 0;
    const found = steps.indexOf(initialStep);
    return found >= 0 ? found : 0;
  });
  const [copied, setCopied] = React.useState(false);
  const [shareCopied, setShareCopied] = React.useState(false);
  const [checking, setChecking] = React.useState(false);

  const step = steps[index] ?? "activate";
  const platform: "ios" | "android" =
    platformOverride ?? (detected.family === "android" ? "android" : "ios");

  const next = () =>
    setIndex((current) => Math.min(current + 1, steps.length - 1));
  const back = () => setIndex((current) => Math.max(current - 1, 0));

  const copyLink = async () => {
    try {
      await navigator.clipboard?.writeText(TURNO_DOWNLOAD_URL);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2_500);
    } catch {
      setCopied(false);
    }
  };

  const shareLink = async () => {
    const shareData = {
      title: "Turno",
      text: t("Install Turno on your computer to activate your phone:"),
      url: TURNO_DOWNLOAD_URL,
    };
    if (
      typeof navigator !== "undefined" &&
      typeof navigator.share === "function"
    ) {
      try {
        await navigator.share(shareData);
        return;
      } catch (error) {
        // User cancelled the native share sheet: stay silent.
        if (error instanceof Error && error.name === "AbortError") return;
      }
    }
    await copyLink();
    setShareCopied(true);
    window.setTimeout(() => setShareCopied(false), 2_500);
  };

  const mailtoHref = React.useMemo(() => {
    const to = encodeURIComponent(email.trim()).replaceAll("%40", "@");
    const subject = encodeURIComponent(t("Install Turno on your computer"));
    const body = encodeURIComponent(
      t(
        "Open this link on your Mac or Windows computer and sign in with {{email}}:\n\n{{url}}",
        { email, url: TURNO_DOWNLOAD_URL },
      ),
    );
    return `mailto:${to}?subject=${subject}&body=${body}`;
  }, [email, t]);

  const handleCheckAgain = () => {
    setChecking(true);
    onCheckAgain();
    window.setTimeout(() => setChecking(false), 1_500);
  };

  const privacyPoints = [
    {
      icon: <IconLock aria-hidden className="size-4" />,
      tone: "bg-foreground/6 text-foreground ring-1 ring-border/70",
      title: t("Your data stays on your computer"),
      body: t(
        "Conversations, files, and memories live on your Mac or Windows — never on our cloud.",
      ),
    },
    {
      icon: <IconFolder aria-hidden className="size-4" />,
      tone: "bg-[#c99520]/14 text-[#9c7212] ring-1 ring-[#c99520]/20 dark:text-[#e0b13a]",
      title: t("Works with your real apps and files"),
      body: t(
        "From your computer, your team runs routines, uses the browser, and reads your folders even when you are out.",
      ),
    },
    {
      icon: <IconHandStop aria-hidden className="size-4" />,
      tone: "bg-emerald-500/12 text-emerald-700 ring-1 ring-emerald-500/20 dark:text-emerald-400",
      title: t("Your phone stays in control"),
      body: t(
        "Once paired, you chat, approve actions, and follow everything right from here.",
      ),
    },
  ];

  return (
    <main className="relative flex min-h-dvh flex-col overflow-x-clip bg-background text-foreground">
      {/* Subtle editorial top halo */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 top-0 h-72 bg-[radial-gradient(ellipse_at_top,color-mix(in_oklch,var(--foreground)_5%,transparent),transparent_70%)]"
      />

      {/* Top bar with back arrow and progress pills */}
      <header className="relative z-10 mx-auto flex w-full max-w-[420px] items-center justify-between gap-3 px-5 pt-[max(1rem,env(safe-area-inset-top))] pb-3">
        <div className="w-9">
          {index > 0 ? (
            <button
              aria-label={t("Back")}
              className="grid size-9 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              onClick={back}
              type="button"
            >
              <IconArrowLeft aria-hidden className="size-5" />
            </button>
          ) : null}
        </div>
        <div
          aria-label={t("Step {{current}} of {{total}}", {
            current: index + 1,
            total: steps.length,
          })}
          aria-valuemax={steps.length}
          aria-valuemin={1}
          aria-valuenow={index + 1}
          className="flex items-center gap-1.5"
          role="progressbar"
        >
          {steps.map((id, i) => (
            <span
              className={
                i === index
                  ? "h-1.5 w-6 rounded-full bg-primary transition-all duration-300"
                  : i < index
                    ? "h-1.5 w-3 rounded-full bg-primary/40 transition-all duration-300"
                    : "h-1.5 w-3 rounded-full bg-border transition-all duration-300"
              }
              key={id}
            />
          ))}
        </div>
        <div className="w-9 text-right text-xs font-medium text-muted-foreground tabular-nums">
          {index + 1}/{steps.length}
        </div>
      </header>

      {/* Main step body */}
      <div className="relative z-10 mx-auto flex w-full max-w-[420px] flex-1 flex-col px-5 pt-1 pb-[max(1.5rem,env(safe-area-inset-bottom))]">
        {step === "team" ? (
          <>
            <div className="mb-4 text-center">
              <StepPill
                icon={
                  <img
                    alt=""
                    aria-hidden
                    className="size-4 rounded-full object-cover"
                    src="/onboarding/turno.webp"
                  />
                }
              >
                {t("Welcome to Turno")}
              </StepPill>
              <h1 className="text-balance text-[26px] leading-[1.15] font-semibold tracking-[-0.025em] text-foreground">
                {t("Your team works with you and for you")}
              </h1>
              <p className="mx-auto mt-2.5 max-w-[34ch] text-pretty text-[14.5px] leading-relaxed text-muted-foreground">
                {t(
                  "They work with you and for you on everything you need — tasks, routines, and research delivered right to your phone.",
                )}
              </p>
            </div>
            <div className="my-auto flex justify-center overflow-hidden py-1">
              <div className="origin-top scale-[0.92]">
                <TeamClockScene />
              </div>
            </div>
            <div className="mt-5 flex flex-col gap-2">
              <Button
                className="h-12 w-full rounded-xl text-[15px] shadow-xs"
                onClick={next}
              >
                {t("Continue")}
              </Button>
            </div>
          </>
        ) : null}

        {step === "privacy" ? (
          <>
            <div className="mb-5 text-center">
              <StepPill icon={<IconLock aria-hidden className="size-3.5" />}>
                {t("Private by design")}
              </StepPill>
              <h1 className="text-balance text-[26px] leading-[1.15] font-semibold tracking-[-0.025em] text-foreground">
                {t("Why Turno runs on your computer")}
              </h1>
              <p className="mx-auto mt-2.5 max-w-[34ch] text-pretty text-[14.5px] leading-relaxed text-muted-foreground">
                {t(
                  "Your computer is your private server. This phone connects straight to it, with no middleman holding your data.",
                )}
              </p>
            </div>
            <ul className="my-auto flex flex-col gap-3">
              {privacyPoints.map((item) => (
                <li
                  className="flex items-start gap-3.5 rounded-2xl border border-border/80 bg-card/95 p-4 shadow-2xs"
                  key={item.title}
                >
                  <span
                    className={`mt-0.5 grid size-9 shrink-0 place-items-center rounded-xl ${item.tone}`}
                  >
                    {item.icon}
                  </span>
                  <div className="min-w-0">
                    <p className="text-[14.5px] leading-snug font-semibold tracking-[-0.01em] text-foreground">
                      {item.title}
                    </p>
                    <p className="mt-1 text-[13px] leading-relaxed text-muted-foreground">
                      {item.body}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
            <div className="mt-6 flex flex-col gap-2">
              <Button
                className="h-12 w-full rounded-xl text-[15px] shadow-xs"
                onClick={next}
              >
                {t("Continue")}
              </Button>
            </div>
          </>
        ) : null}

        {step === "install" ? (
          <>
            <div className="mb-5 text-center">
              <StepPill>{t("Optional")}</StepPill>
              <h1 className="text-balance text-[26px] leading-[1.15] font-semibold tracking-[-0.025em] text-foreground">
                {t("Keep Turno on your Home Screen")}
              </h1>
              <p className="mx-auto mt-2.5 max-w-[34ch] text-pretty text-[14.5px] leading-relaxed text-muted-foreground">
                {t(
                  "Add Turno as an app so it is one tap away — and ready to receive notifications as soon as you pair your computer.",
                )}
              </p>
            </div>
            <div className="my-auto rounded-2xl border border-border/80 bg-card/95 p-4 shadow-2xs">
              {platform === "ios" ? (
                <IosInstallSteps />
              ) : (
                <AndroidInstallSteps />
              )}
            </div>
            <div className="sticky bottom-0 -mx-5 mt-4 flex flex-col gap-1.5 border-t border-border/60 bg-background/95 px-5 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))] backdrop-blur-md">
              <Button
                className="h-12 w-full rounded-xl text-[15px] shadow-xs"
                onClick={next}
              >
                {t("Continue")}
              </Button>
              <Button
                className="h-9 w-full text-[14px] text-muted-foreground"
                onClick={next}
                variant="ghost"
              >
                {t("Skip for now")}
              </Button>
            </div>
          </>
        ) : null}

        {step === "activate" ? (
          <>
            <div className="mb-4 text-center">
              <div className="mx-auto mb-3 flex justify-center">
                <TurnoWave
                  className="size-24"
                  label={t("Turno waving")}
                  reduced={reduced}
                />
              </div>
              <h1 className="text-balance text-[26px] leading-[1.15] font-semibold tracking-[-0.025em] text-foreground">
                {t("Open Turno on your computer to activate")}
              </h1>
              <p className="mx-auto mt-2 max-w-[34ch] text-pretty text-[14.5px] leading-relaxed text-muted-foreground">
                {t(
                  "Install Turno on your Mac or Windows and sign in with the same email. This phone unlocks automatically.",
                )}
              </p>
            </div>

            {/* Account + download link summary */}
            <div className="my-auto rounded-2xl border border-border/80 bg-card/95 p-4 shadow-2xs">
              <div className="flex items-center justify-between gap-2 border-b border-border/70 pb-3">
                <span className="text-xs text-muted-foreground">
                  {t("Your account")}
                </span>
                <span className="truncate text-[13px] font-medium text-foreground">
                  {email}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2 pt-3">
                <div className="flex min-w-0 items-center gap-2.5">
                  <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted text-foreground">
                    <IconDeviceLaptop aria-hidden className="size-4" />
                  </span>
                  <div className="min-w-0">
                    <p className="text-xs text-muted-foreground">
                      {t("Download on your computer")}
                    </p>
                    <p className="truncate font-mono text-[12.5px] font-medium text-foreground">
                      turnoagents.com/baixar
                    </p>
                  </div>
                </div>
                <Button
                  className="h-8 shrink-0 gap-1.5 rounded-lg px-2.5 text-xs"
                  onClick={() => void copyLink()}
                  size="sm"
                  type="button"
                  variant="secondary"
                >
                  {copied ? (
                    <>
                      <IconCheck aria-hidden className="size-3.5" />
                      {t("Copied")}
                    </>
                  ) : (
                    <>
                      <IconCopy aria-hidden className="size-3.5" />
                      {t("Copy")}
                    </>
                  )}
                </Button>
              </div>
            </div>

            <div className="mt-5 flex flex-col gap-2.5">
              <Button
                className="h-12 w-full gap-2 rounded-xl text-[15px] shadow-xs"
                onClick={() => void shareLink()}
                type="button"
              >
                {shareCopied ? (
                  <>
                    <IconCheck aria-hidden className="size-4" />
                    {t("Link copied")}
                  </>
                ) : (
                  <>
                    <IconShare2 aria-hidden className="size-4" />
                    {t("Send link to myself")}
                  </>
                )}
              </Button>
              <a
                className={buttonVariants({
                  variant: "secondary",
                  className: "h-11 w-full gap-2 rounded-xl text-[14px]",
                })}
                href={mailtoHref}
              >
                <IconMail aria-hidden className="size-4" />
                {t("Email me the download link")}
              </a>
              <div className="mt-2 flex items-center justify-center gap-4 text-[13px]">
                <button
                  className="inline-flex items-center gap-1.5 font-medium text-primary transition-opacity hover:opacity-80 disabled:opacity-50"
                  disabled={checking}
                  onClick={handleCheckAgain}
                  type="button"
                >
                  <IconRefresh
                    aria-hidden
                    className={checking ? "size-3.5 animate-spin" : "size-3.5"}
                  />
                  {checking
                    ? t("Checking…")
                    : t("I already opened it on my computer")}
                </button>
              </div>
              {onSignOut ? (
                <button
                  className="mt-1 text-center text-xs text-muted-foreground underline-offset-4 hover:underline"
                  onClick={onSignOut}
                  type="button"
                >
                  {t("Use another account")}
                </button>
              ) : null}
            </div>
          </>
        ) : null}
      </div>
    </main>
  );
}
